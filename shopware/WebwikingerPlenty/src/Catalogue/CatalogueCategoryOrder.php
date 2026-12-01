<?php
// SPDX-License-Identifier: GPL-3.0-only

declare(strict_types=1);

namespace Webwikinger\Plenty\Catalogue;

use Doctrine\DBAL\ArrayParameterType;
use Doctrine\DBAL\Connection;
use Doctrine\DBAL\ParameterType;
use RuntimeException;
use Shopware\Core\Defaults;
use Shopware\Core\Framework\Context;
use Shopware\Core\Framework\DataAbstractionLayer\DefinitionInstanceRegistry;
use Shopware\Core\Framework\Uuid\Uuid;

final class CatalogueCategoryOrder
{
    public const MAX_SIBLINGS = 5000;

    public function __construct(private readonly Connection $database, private readonly DefinitionInstanceRegistry $definitions)
    {
    }

    public function apply(string $parent, string $scope, array $ordered, Context $context): array
    {
        return $this->database->transactional(function () use ($parent, $scope, $ordered, $context): array {
            $owned = $this->database->fetchFirstColumn(
                "SELECT LOWER(HEX(target_id)) FROM webwikinger_plenty_catalogue_reference
                 WHERE kind = 'category' AND target_id IN (?) AND scope = ? ORDER BY target_id FOR UPDATE",
                [array_map(Uuid::fromHexToBytes(...), $ordered), Uuid::fromHexToBytes($scope)],
                [ArrayParameterType::BINARY, ParameterType::BINARY]
            );
            if (count($owned) !== count($ordered)) {
                return ['error' => 'catalogue_category_order_scope_conflict'];
            }
            $siblings = $this->siblings($parent);
            if (count($siblings) > self::MAX_SIBLINGS) {
                return ['error' => 'catalogue_category_order_limit'];
            }
            if (array_diff($ordered, array_keys($siblings)) !== []) {
                return ['error' => 'catalogue_category_order_membership_changed'];
            }
            $desired = self::desiredOrder($siblings, $ordered);
            if ($desired === null) {
                return ['error' => 'catalogue_category_order_ambiguous'];
            }
            $updates = [];
            $after = null;
            $expected = $siblings;
            foreach ($desired as $id) {
                if ($siblings[$id] !== $after) {
                    $updates[] = ['id' => $id, 'afterCategoryId' => $after];
                    $expected[$id] = $after;
                }
                $after = $id;
            }
            if ($updates !== []) {
                $this->definitions->getRepository('category')->update($updates, $context);
                if ($this->siblings($parent) !== $expected) {
                    throw new RuntimeException('catalogue_category_order_unconfirmed');
                }
            }

            return ['id' => $parent, 'scope' => $scope, 'confirmed' => count($ordered), 'changed' => count($updates)];
        });
    }

    public static function desiredOrder(array $siblings, array $ordered): ?array
    {
        $selected = array_fill_keys($ordered, true);
        $existing = self::linearOrder($siblings);
        if ($existing !== null) {
            $index = 0;
            foreach ($existing as $slot => $id) {
                if (isset($selected[$id])) {
                    $existing[$slot] = $ordered[$index++];
                }
            }

            return $existing;
        }

        // A newly created category can have no predecessor. Rebuild a broken chain
        // only if the existing relationship between protected siblings is unambiguous.
        $protected = array_diff_key($siblings, $selected);
        foreach ($protected as $id => $previous) {
            $visited = [];
            while ($previous !== null && isset($selected[$previous])) {
                if (isset($visited[$previous])) {
                    return null;
                }
                $visited[$previous] = true;
                $previous = $siblings[$previous];
            }
            $protected[$id] = $previous;
        }
        $anchors = self::linearOrder($protected);

        return $anchors === null ? null : [...$anchors, ...$ordered];
    }

    private static function linearOrder(array $siblings): ?array
    {
        $successors = [];
        foreach ($siblings as $id => $previous) {
            $key = $previous ?? '';
            if (isset($successors[$key]) || ($previous !== null && !array_key_exists($previous, $siblings))) {
                return null;
            }
            $successors[$key] = $id;
        }
        $ordered = [];
        $cursor = '';
        while (isset($successors[$cursor])) {
            $cursor = $successors[$cursor];
            $ordered[] = $cursor;
        }

        return count($ordered) === count($siblings) ? $ordered : null;
    }

    private function siblings(string $parent): array
    {
        $version = Uuid::fromHexToBytes(Defaults::LIVE_VERSION);

        return $this->database->fetchAllKeyValue(
            'SELECT LOWER(HEX(id)), LOWER(HEX(after_category_id)) FROM category
             WHERE parent_id = ? AND parent_version_id = ? AND version_id = ? ORDER BY id LIMIT 5001 FOR UPDATE',
            [Uuid::fromHexToBytes($parent), $version, $version], [ParameterType::BINARY, ParameterType::BINARY, ParameterType::BINARY]
        );
    }
}

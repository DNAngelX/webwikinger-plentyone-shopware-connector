<?php
// SPDX-License-Identifier: GPL-3.0-only

declare(strict_types=1);

namespace Webwikinger\Plenty\Catalogue;

use Doctrine\DBAL\Connection;
use Doctrine\DBAL\ParameterType;
use RuntimeException;
use Shopware\Core\Framework\Api\Sync\SyncBehavior;
use Shopware\Core\Framework\Api\Sync\SyncOperation;
use Shopware\Core\Framework\Api\Sync\SyncService;
use Shopware\Core\Framework\Context;
use Shopware\Core\Framework\Uuid\Uuid;

final class CrossSelling
{
    public const GROUPS = [
        'Accessory' => [1, 'Zubehör', 'Accessories'],
        'ReplacementPart' => [2, 'Ersatzteile', 'Replacement parts'],
        'Similar' => [3, 'Ähnliche Artikel', 'Similar products'],
        'Bundle' => [4, 'Passende Bundles', 'Bundles'],
    ];

    private const GROUP = 'product_cross_selling';
    private const ASSIGNMENT = 'product_cross_selling_assigned_products';

    public function __construct(private readonly Connection $database, private readonly SyncService $sync)
    {
    }

    public function apply(string $productId, string $productNumber, string $scope, array $groups, Context $context): array
    {
        return $this->database->transactional(function () use ($productId, $productNumber, $scope, $groups, $context): array {
            $version = $context->getVersionId();
            $keys = [Uuid::fromHexToBytes($productId), Uuid::fromHexToBytes($version)];
            $number = $this->database->fetchOne(
                'SELECT product_number FROM product WHERE id = ? AND version_id = ? AND parent_id IS NULL FOR UPDATE',
                $keys, [ParameterType::BINARY, ParameterType::BINARY]
            );
            if ($number === false || $number !== $productNumber) {
                return ['error' => 'cross_selling_product_mismatch'];
            }
            if (!$this->hasTargets($groups, $keys[1])) {
                return ['error' => 'cross_selling_target_missing'];
            }

            $owned = $this->database->fetchAllAssociativeIndexed(
                'SELECT kind, LOWER(HEX(group_id)) AS id, LOWER(HEX(scope)) AS scope
                 FROM webwikinger_plenty_cross_selling WHERE product_id = ? AND product_version_id = ? FOR UPDATE',
                $keys, [ParameterType::BINARY, ParameterType::BINARY]
            );
            $plans = [];
            foreach ($groups as $kind => $desired) {
                $id = $owned[$kind]['id'] ?? null;
                if ($id === null && $desired === []) {
                    continue;
                }
                if ($id !== null && $owned[$kind]['scope'] !== $scope) {
                    return ['error' => 'cross_selling_scope_conflict', 'kind' => $kind];
                }
                $group = $id === null ? false : $this->group($id);
                if ($group !== false && ($group['product_id'] !== $keys[0] || $group['product_version_id'] !== $keys[1]
                    || $group['type'] !== 'productList')) {
                    return ['error' => 'cross_selling_group_conflict', 'kind' => $kind];
                }
                $plans[$kind] = ['id' => $id ?? Uuid::randomHex(), 'exists' => $group !== false, 'owned' => $id !== null, 'desired' => $desired];
            }
            foreach ($plans as $kind => $plan) {
                $this->applyGroup($kind, $plan, $productId, $scope, $keys, $context);
            }

            return ['productId' => $productId, 'scope' => $scope, 'groups' => $groups];
        });
    }

    private function applyGroup(string $kind, array $plan, string $productId, string $scope, array $keys, Context $context): void
    {
        $id = $plan['id'];
        $desired = $plan['desired'];
        $present = $plan['exists'] ? $this->assignments($id, $keys[1]) : [];
        $obsolete = [];
        foreach (array_diff_key($present, array_fill_keys($desired, true)) as $target => $row) {
            if ($row['id'] === self::assignmentId($id, $target)) {
                $obsolete[$target] = $row['id'];
            }
        }
        if ($desired === [] && count($present) === count($obsolete)) {
            if ($plan['exists']) {
                $this->write(self::GROUP, 'delete', [['id' => $id]], $context);
                if ($this->group($id) !== false) {
                    throw new RuntimeException('cross_selling_write_unconfirmed');
                }
            }
            $this->database->delete('webwikinger_plenty_cross_selling', ['group_id' => Uuid::fromHexToBytes($id)], [ParameterType::BINARY]);
            return;
        }
        if (!$plan['exists']) {
            $this->createGroup($kind, $id, $productId, $context);
        }
        if (!$plan['owned']) {
            $this->database->insert('webwikinger_plenty_cross_selling', [
                'product_id' => $keys[0], 'product_version_id' => $keys[1], 'kind' => $kind,
                'group_id' => Uuid::fromHexToBytes($id), 'scope' => hex2bin($scope),
            ], [ParameterType::BINARY, ParameterType::BINARY, ParameterType::STRING, ParameterType::BINARY, ParameterType::BINARY]);
        }
        $version = $context->getVersionId();
        $position = max([0, ...array_column($present, 'position')]);
        $additional = [];
        foreach (array_diff($desired, array_keys($present)) as $target) {
            $additional[] = ['id' => self::assignmentId($id, $target), 'crossSellingId' => $id,
                'productId' => $target, 'productVersionId' => $version, 'position' => ++$position];
        }
        $this->write(self::ASSIGNMENT, 'upsert', $additional, $context);
        $this->write(self::ASSIGNMENT, 'delete', array_map(static fn (string $id): array =>
            ['id' => $id, 'productVersionId' => $version], array_values($obsolete)), $context);

        $confirmed = $this->assignments($id, $keys[1]);
        $expected = array_unique(array_merge($desired, array_diff(array_keys($present), array_keys($obsolete))));
        if ($this->group($id) === false || array_diff($expected, array_keys($confirmed)) !== []
            || array_intersect_key($confirmed, $obsolete) !== []) {
            throw new RuntimeException('cross_selling_write_unconfirmed');
        }
    }

    private function createGroup(string $kind, string $id, string $productId, Context $context): void
    {
        [$position, $german, $english] = self::GROUPS[$kind];
        $translations = [];
        $languages = $this->database->fetchAllKeyValue(
            'SELECT LOWER(HEX(language.id)), locale.code FROM language INNER JOIN locale ON language.locale_id = locale.id
             WHERE locale.code IN (\'de-DE\', \'en-GB\', \'en-US\')'
        );
        foreach ($languages as $language => $locale) {
            $translations[$language] = ['name' => ($locale === 'de-DE' ? $german : $english) . ' (PlentyONE)'];
        }
        $this->write(self::GROUP, 'upsert', [[
            'id' => $id, 'productId' => $productId, 'productVersionId' => $context->getVersionId(), 'type' => 'productList',
            'name' => $translations[$context->getLanguageId()]['name'] ?? $english . ' (PlentyONE)',
            'position' => $position, 'active' => true, 'limit' => 100,
            'translations' => $translations,
        ]], $context);
    }

    private function write(string $entity, string $action, array $payload, Context $context): void
    {
        if ($payload !== []) {
            $this->sync->sync([new SyncOperation('cross_selling_' . $action, $entity, $action, $payload)], $context, new SyncBehavior());
        }
    }

    private function group(string $id): array|false
    {
        return $this->database->fetchAssociative(
            'SELECT product_id, product_version_id, type FROM product_cross_selling WHERE id = ? FOR UPDATE',
            [Uuid::fromHexToBytes($id)], [ParameterType::BINARY]
        );
    }

    private function assignments(string $group, string $version): array
    {
        return $this->database->fetchAllAssociativeIndexed(
            'SELECT LOWER(HEX(product_id)), LOWER(HEX(id)) AS id, position
             FROM product_cross_selling_assigned_products WHERE cross_selling_id = ? AND product_version_id = ? FOR UPDATE',
            [Uuid::fromHexToBytes($group), $version], [ParameterType::BINARY, ParameterType::BINARY]
        );
    }

    private function hasTargets(array $groups, string $version): bool
    {
        $ids = array_values(array_unique(array_merge(...array_values($groups))));
        if ($ids === []) {
            return true;
        }
        $remaining = $this->database->fetchFirstColumn(
            'SELECT id FROM product WHERE version_id = ? AND id IN ('
            . implode(',', array_fill(0, count($ids), '?')) . ')',
            [$version, ...array_map(Uuid::fromHexToBytes(...), $ids)], array_fill(0, count($ids) + 1, ParameterType::BINARY)
        );

        return count($remaining) === count($ids);
    }

    private static function assignmentId(string $group, string $target): string
    {
        return substr(hash('sha256', 'webwikinger-cross-selling:' . $group . ':' . $target), 0, 32);
    }
}

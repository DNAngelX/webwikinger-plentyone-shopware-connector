<?php
// SPDX-License-Identifier: GPL-3.0-only

declare(strict_types=1);

namespace Webwikinger\Plenty\Catalogue;

use Doctrine\DBAL\Connection;
use Doctrine\DBAL\ParameterType;
use RuntimeException;
use Shopware\Core\Content\Product\Aggregate\ProductVisibility\ProductVisibilityDefinition;
use Shopware\Core\Framework\Api\Sync\SyncBehavior;
use Shopware\Core\Framework\Api\Sync\SyncOperation;
use Shopware\Core\Framework\Api\Sync\SyncService;
use Shopware\Core\Framework\Context;
use Shopware\Core\Framework\Uuid\Uuid;

final class ProductAssociations
{
    public const KINDS = [
        'category' => ['product_category', 'category_id', 'categoryId', 'category'],
        'propertyOption' => ['product_property', 'property_group_option_id', 'optionId', 'property_group_option'],
        'tag' => ['product_tag', 'tag_id', 'tagId', 'tag'],
        'salesChannel' => ['product_visibility', 'sales_channel_id', 'salesChannelId', 'sales_channel'],
    ];

    public function __construct(private readonly Connection $database, private readonly SyncService $sync)
    {
    }

    public function apply(string $productId, string $productNumber, string $scope, array $groups, Context $context): array
    {
        return $this->database->transactional(function () use ($productId, $productNumber, $scope, $groups, $context): array {
            $version = $context->getVersionId();
            $keys = [Uuid::fromHexToBytes($productId), Uuid::fromHexToBytes($version)];
            $types = [ParameterType::BINARY, ParameterType::BINARY];
            $number = $this->database->fetchOne(
                'SELECT product_number FROM product WHERE id = ? AND version_id = ? FOR UPDATE', $keys, $types
            );
            if ($number === false || $number !== $productNumber) {
                return ['error' => 'catalogue_association_product_mismatch'];
            }

            $operations = [];
            $changes = [];
            foreach (self::KINDS as $kind => [$entity, $column, $field, $targetTable]) {
                if (!array_key_exists($kind, $groups)) {
                    continue;
                }
                $desired = $groups[$kind];
                if (!$this->hasTargets($targetTable, $desired, $version)) {
                    return ['error' => 'catalogue_association_target_missing', 'kind' => $kind];
                }
                $visibility = $kind === 'salesChannel' ? $this->visibilityRows($keys, $types) : null;
                $present = $visibility === null ? $this->existing($entity, $column, $keys, $types) : array_keys($visibility);
                $ownership = $this->ownership($keys, $types, $kind);
                foreach ($desired as $id) {
                    if (isset($ownership[$id]) && $ownership[$id] !== $scope) {
                        return ['error' => 'catalogue_association_scope_conflict', 'kind' => $kind];
                    }
                }
                $owned = array_keys($ownership, $scope, true);
                $additional = array_values(array_diff($desired, $present));
                $forgotten = array_values(array_diff($owned, $desired));
                $obsolete = array_values(array_intersect($forgotten, $present));
                if ($visibility !== null) {
                    // A manually replaced or narrowed row should survive when the connector releases its assignment.
                    $obsolete = array_values(array_filter($obsolete, static fn (string $channel): bool =>
                        $visibility[$channel]['id'] === self::visibilityId($productId, $channel, $scope)
                        && $visibility[$channel]['visibility'] === ProductVisibilityDefinition::VISIBILITY_ALL));
                }
                foreach (['upsert' => $additional, 'delete' => $obsolete] as $action => $targets) {
                    if ($targets === []) {
                        continue;
                    }
                    $payload = [];
                    foreach ($targets as $id) {
                        $assignment = ['productId' => $productId, 'productVersionId' => $version, $field => $id]
                            + ($kind === 'category' ? ['categoryVersionId' => $version] : []);
                        if ($kind === 'salesChannel') {
                            $rowId = ['id' => self::visibilityId($productId, $id, $scope)];
                            $assignment = $action === 'delete' ? $rowId : $assignment + $rowId
                                + ['visibility' => ProductVisibilityDefinition::VISIBILITY_ALL];
                        }
                        $payload[] = $assignment;
                    }
                    $operations[] = new SyncOperation($kind . '_' . $action, $entity, $action, $payload);
                }
                $changes[$kind] = ['desired' => $desired, 'new' => array_diff($additional, $owned),
                    'additional' => $additional, 'obsolete' => $obsolete, 'forgotten' => $forgotten];
            }
            if ($operations !== []) {
                $this->sync->sync($operations, $context, new SyncBehavior());
            }

            $confirmed = [];
            foreach ($changes as $kind => $change) {
                [$entity, $column] = self::KINDS[$kind];
                $visibility = $kind === 'salesChannel' ? $this->visibilityRows($keys, $types) : null;
                $present = $visibility === null ? $this->existing($entity, $column, $keys, $types) : array_keys($visibility);
                if (array_diff($change['desired'], $present) !== [] || array_intersect($change['obsolete'], $present) !== []) {
                    throw new RuntimeException('catalogue_association_write_unconfirmed');
                }
                if ($visibility !== null) {
                    foreach ($change['additional'] as $channel) {
                        if ($visibility[$channel]['id'] !== self::visibilityId($productId, $channel, $scope)
                            || $visibility[$channel]['visibility'] !== ProductVisibilityDefinition::VISIBILITY_ALL) {
                            throw new RuntimeException('catalogue_association_write_unconfirmed');
                        }
                    }
                }
                foreach ($change['new'] as $id) {
                    $this->database->insert('webwikinger_plenty_product_link', [
                        'product_id' => $keys[0], 'product_version_id' => $keys[1], 'kind' => $kind,
                        'target_id' => Uuid::fromHexToBytes($id), 'scope' => hex2bin($scope),
                    ], [...$types, ParameterType::STRING, ParameterType::BINARY, ParameterType::BINARY]);
                }
                foreach ($change['forgotten'] as $id) {
                    $this->database->executeStatement(
                        'DELETE FROM webwikinger_plenty_product_link
                         WHERE product_id = ? AND product_version_id = ? AND kind = ? AND target_id = ? AND scope = ?',
                        [...$keys, $kind, Uuid::fromHexToBytes($id), hex2bin($scope)],
                        [...$types, ParameterType::STRING, ParameterType::BINARY, ParameterType::BINARY]
                    );
                }
                $confirmed[$kind] = ['ids' => $change['desired'],
                    'added' => count($change['additional']), 'removed' => count($change['obsolete'])];
                if ($visibility !== null) {
                    $confirmed[$kind]['restrictedIds'] = array_values(array_filter($change['desired'], static fn (string $channel): bool =>
                        $visibility[$channel]['visibility'] !== ProductVisibilityDefinition::VISIBILITY_ALL));
                }
            }

            return ['productId' => $productId, 'scope' => $scope, 'groups' => $confirmed];
        });
    }

    private function visibilityRows(array $keys, array $types): array
    {
        $rows = $this->database->fetchAllAssociativeIndexed(
            'SELECT LOWER(HEX(sales_channel_id)) AS channel, LOWER(HEX(id)) AS id, visibility FROM product_visibility
             WHERE product_id = ? AND product_version_id = ? FOR UPDATE', $keys, $types
        );
        foreach ($rows as $channel => $row) {
            $rows[$channel]['visibility'] = (int) $row['visibility'];
        }

        return $rows;
    }

    private static function visibilityId(string $productId, string $channel, string $scope): string
    {
        return substr(hash('sha256', 'webwikinger-visibility:' . $productId . ':' . $channel . ':' . $scope), 0, 32);
    }

    private function existing(string $entity, string $column, array $keys, array $types): array
    {
        $categoryVersion = $entity === 'product_category' ? ' AND category_version_id = ?' : '';
        if ($categoryVersion !== '') {
            $keys[] = $keys[1];
            $types[] = ParameterType::BINARY;
        }

        return $this->database->fetchFirstColumn(
            'SELECT LOWER(HEX(' . $column . ')) FROM ' . $entity
            . ' WHERE product_id = ? AND product_version_id = ?' . $categoryVersion . ' FOR UPDATE', $keys, $types
        );
    }

    private function ownership(array $keys, array $types, string $kind): array
    {
        return $this->database->fetchAllKeyValue(
            'SELECT LOWER(HEX(target_id)), LOWER(HEX(scope)) FROM webwikinger_plenty_product_link
             WHERE product_id = ? AND product_version_id = ? AND kind = ? FOR UPDATE',
            [...$keys, $kind], [...$types, ParameterType::STRING]
        );
    }

    private function hasTargets(string $table, array $ids, string $version): bool
    {
        if ($ids === []) {
            return true;
        }
        $sql = 'SELECT id FROM ' . $table . ' WHERE id IN (' . implode(',', array_fill(0, count($ids), '?')) . ')';
        $keys = array_map(Uuid::fromHexToBytes(...), $ids);
        if ($table === 'category') {
            $sql .= ' AND version_id = ?';
            $keys[] = Uuid::fromHexToBytes($version);
        }
        $found = $this->database->fetchFirstColumn($sql, $keys, array_fill(0, count($keys), ParameterType::BINARY));

        return count($found) === count($ids);
    }
}

<?php
// SPDX-License-Identifier: GPL-3.0-only

declare(strict_types=1);

namespace Webwikinger\Plenty\Catalogue;

use Doctrine\DBAL\Connection;
use Doctrine\DBAL\ParameterType;
use InvalidArgumentException;
use RuntimeException;
use Shopware\Core\Framework\Api\Sync\SyncBehavior;
use Shopware\Core\Framework\Api\Sync\SyncOperation;
use Shopware\Core\Framework\Api\Sync\SyncService;
use Shopware\Core\Framework\Context;
use Shopware\Core\Framework\Uuid\Uuid;

final class AdvancedPrices
{
    private const LINK = 'advancedPrice';

    public function __construct(private readonly Connection $database, private readonly SyncService $sync)
    {
    }

    public function apply(string $productId, string $productNumber, string $scope, array $rows, Context $context): array
    {
        return $this->database->transactional(function () use ($productId, $productNumber, $scope, $rows, $context): array {
            $version = $context->getVersionId();
            $keys = [Uuid::fromHexToBytes($productId), Uuid::fromHexToBytes($version)];
            $binary = [ParameterType::BINARY, ParameterType::BINARY];
            $number = $this->database->fetchOne(
                'SELECT product_number FROM product WHERE id = ? AND version_id = ? FOR UPDATE', $keys, $binary
            );
            if ($number === false || $number !== $productNumber) {
                return ['error' => 'advanced_price_product_mismatch'];
            }
            if (!$this->hasTargets($rows)) {
                return ['error' => 'advanced_price_target_missing'];
            }
            $current = $this->current($keys);
            $owners = $this->database->fetchAllKeyValue(
                'SELECT LOWER(HEX(target_id)), LOWER(HEX(scope)) FROM webwikinger_plenty_product_link
                 WHERE product_id = ? AND product_version_id = ? AND kind = ? FOR UPDATE',
                [...$keys, self::LINK], [...$binary, ParameterType::STRING]
            );
            $owned = array_keys($owners, $scope, true);
            $external = array_diff_key($current, array_fill_keys($owned, true));
            $desired = [];
            $upserts = [];
            foreach ($rows as $row) {
                $id = substr(hash('sha256', $productId . ':' . $version . ':' . $scope . ':' . $row['ruleId'] . ':' . $row['quantityStart']), 0, 32);
                foreach ($external as $outsideId => $outside) {
                    if ($outsideId === $id || self::overlaps($outside, $row)) {
                        return ['error' => isset($owners[$outsideId]) ? 'advanced_price_scope_conflict' : 'advanced_price_manual_conflict'];
                    }
                }
                if (!isset($current[$id]) && ($this->idInUse($id) || (isset($owners[$id]) && $owners[$id] !== $scope))) {
                    return ['error' => 'advanced_price_scope_conflict'];
                }
                $desired[$id] = $row;
                if (!isset($current[$id]) || !self::matches($current[$id], $row)) {
                    $upserts[] = ['id' => $id, 'productId' => $productId, 'productVersionId' => $version] + $row;
                }
            }
            $forgotten = array_diff($owned, array_keys($desired));
            $removed = array_intersect($forgotten, array_keys($current));
            $operations = [];
            if ($removed !== []) {
                $operations[] = new SyncOperation('remove_prices', 'product_price', 'delete',
                    array_values(array_map(static fn (string $id): array => ['id' => $id], $removed)));
            }
            if ($upserts !== []) {
                $operations[] = new SyncOperation('save_prices', 'product_price', 'upsert', $upserts);
            }
            if ($operations !== []) {
                $this->sync->sync($operations, $context, new SyncBehavior());
                $confirmed = $this->current($keys);
                foreach ($desired as $id => $row) {
                    if (!isset($confirmed[$id]) || !self::matches($confirmed[$id], $row)) {
                        throw new RuntimeException('advanced_price_write_unconfirmed');
                    }
                }
                if (array_intersect($removed, array_keys($confirmed)) !== []) {
                    throw new RuntimeException('advanced_price_write_unconfirmed');
                }
            }
            foreach (array_diff(array_keys($desired), $owned) as $id) {
                $this->database->insert('webwikinger_plenty_product_link', [
                    'product_id' => $keys[0], 'product_version_id' => $keys[1], 'kind' => self::LINK,
                    'target_id' => Uuid::fromHexToBytes($id), 'scope' => hex2bin($scope),
                ], [...$binary, ParameterType::STRING, ParameterType::BINARY, ParameterType::BINARY]);
            }
            foreach ($forgotten as $id) {
                $this->database->executeStatement(
                    'DELETE FROM webwikinger_plenty_product_link
                     WHERE product_id = ? AND product_version_id = ? AND kind = ? AND target_id = ? AND scope = ?',
                    [...$keys, self::LINK, Uuid::fromHexToBytes($id), hex2bin($scope)],
                    [...$binary, ParameterType::STRING, ParameterType::BINARY, ParameterType::BINARY]
                );
            }

            return ['productId' => $productId, 'scope' => $scope, 'ids' => array_keys($desired),
                'updated' => count($upserts), 'removed' => count($removed)];
        });
    }

    private function current(array $keys): array
    {
        return $this->database->fetchAllAssociativeIndexed(
            'SELECT LOWER(HEX(id)), LOWER(HEX(rule_id)) AS ruleId, quantity_start AS quantityStart,
                    quantity_end AS quantityEnd, price
             FROM product_price WHERE product_id = ? AND product_version_id = ? FOR UPDATE',
            $keys, [ParameterType::BINARY, ParameterType::BINARY]
        );
    }

    private function idInUse(string $id): bool
    {
        return $this->database->fetchOne('SELECT 1 FROM product_price WHERE id = ? FOR UPDATE',
            [Uuid::fromHexToBytes($id)], [ParameterType::BINARY]) !== false;
    }

    private function hasTargets(array $rows): bool
    {
        $rules = [];
        $currencies = [];
        foreach ($rows as $row) {
            $rules[$row['ruleId']] = true;
            foreach ($row['price'] as $price) {
                $currencies[$price['currencyId']] = true;
            }
        }
        foreach (['rule' => $rules, 'currency' => $currencies] as $entity => $ids) {
            if ($ids === []) {
                continue;
            }
            $keys = array_map(Uuid::fromHexToBytes(...), array_keys($ids));
            $found = $this->database->fetchFirstColumn(
                'SELECT id FROM `' . $entity . '` WHERE id IN (' . implode(',', array_fill(0, count($keys), '?')) . ')',
                $keys, array_fill(0, count($keys), ParameterType::BINARY)
            );
            if (count($found) !== count($keys)) {
                return false;
            }
        }

        return true;
    }

    private static function overlaps(array $left, array $right): bool
    {
        return $left['ruleId'] === $right['ruleId']
            && (int)$left['quantityStart'] <= ($right['quantityEnd'] ?? 2147483647)
            && $right['quantityStart'] <= (int)($left['quantityEnd'] ?? 2147483647);
    }

    private static function matches(array $existing, array $expected): bool
    {
        if ($existing['ruleId'] !== $expected['ruleId'] || (int)$existing['quantityStart'] !== $expected['quantityStart']
            || ($existing['quantityEnd'] === null ? null : (int)$existing['quantityEnd']) !== $expected['quantityEnd']) {
            return false;
        }
        try {
            return AdvancedPriceRows::prices(json_decode($existing['price'], true)) === $expected['price'];
        } catch (InvalidArgumentException $exception) {
            return false;
        }
    }
}

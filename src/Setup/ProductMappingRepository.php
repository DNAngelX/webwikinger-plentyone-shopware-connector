<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace WebwikingerShopware\Setup;

use InvalidArgumentException;
use Plenty\Modules\Plugin\DataBase\Contracts\DataBase;
use RuntimeException;
use WebwikingerShopware\Models\ProductMappingBlock;
use WebwikingerShopware\Models\ProductMappingSet;

class ProductMappingRepository
{
    public const BLOCK_SIZE = 200;
    public const SET_BLOCK_LIMIT = 250;

    private DataBase $database;
    private ConnectionLifecycle $lifecycle;

    public function __construct(DataBase $database, ConnectionLifecycle $lifecycle)
    {
        $this->database = $database;
        $this->lifecycle = $lifecycle;
    }

    public function storeBlock(string $key, string $sort, array $rows): array
    {
        if (!in_array($sort, ['variationId', 'shopwareId'], true) || $rows === [] || count($rows) > self::BLOCK_SIZE) {
            throw new InvalidArgumentException('product_mapping_block_invalid');
        }
        $normalized = [];
        $ids = [];
        $targets = [];
        foreach ($rows as $row) {
            $id = $row['variationId'] ?? null;
            $target = $row['shopwareId'] ?? null;
            if (!is_array($row) || count($row) !== 2 || !array_key_exists('shopwareId', $row)
                || !is_int($id) || $id < 1 || $id > 2147483647 || isset($ids[$id])
                || ($target !== null && (!self::isProductId($target) || isset($targets[$target])))
                || ($sort === 'shopwareId' && $target === null)) {
                throw new InvalidArgumentException('product_mapping_row_invalid');
            }
            $normalized[] = ['variationId' => $id, 'shopwareId' => $target];
            $ids[$id] = true;
            if ($target !== null) {
                $targets[$target] = true;
            }
        }
        usort($normalized, static fn (array $a, array $b): int => self::compare($a[$sort], $b[$sort]));
        $blockId = self::digest([$key, $sort, $normalized]);
        $owner = $this->lifecycle->beginWrite(ConnectionLifecycle::PRODUCT_MAPPINGS, $key);
        try {
            if ($this->blocks($key, [$blockId]) === []) {
                $block = pluginApp(ProductMappingBlock::class);
                $block->blockId = $blockId;
                $block->connectionKey = $key;
                $block->sort = $sort;
                $block->entries = $normalized;
                if (!$this->lifecycle->holds($key, [ConnectionLifecycle::PRODUCT_MAPPINGS], $owner)
                    || !$this->database->save($block) instanceof ProductMappingBlock) {
                    throw new RuntimeException('product_mapping_save_failed');
                }
            }
        } finally {
            $this->lifecycle->release($key, [ConnectionLifecycle::PRODUCT_MAPPINGS], $owner);
        }

        return ['blockId' => $blockId, 'sort' => $sort, 'count' => count($normalized)];
    }

    public function seal(string $key, array $variations, array $products): array
    {
        if ($variations === [] || !self::validBlocks($variations) || !self::validBlocks($products)) {
            throw new InvalidArgumentException('product_mapping_block_list_invalid');
        }
        $setId = self::digest([$key, $variations, $products]);
        $owner = $this->lifecycle->beginWrite(ConnectionLifecycle::PRODUCT_MAPPINGS, $key);
        try {
            $set = $this->find($key, $setId);
            if ($set === null) {
                $pairs = [];
                $count = 0;
                $variationBlocks = $this->index($key, $variations, 'variationId', $pairs, $count);
                $productBlocks = $this->index($key, $products, 'shopwareId', $pairs, $count);
                if ($pairs !== []) {
                    throw new InvalidArgumentException('product_mapping_indexes_differ');
                }
                $set = $this->saveSet($key, $setId, $count, $variationBlocks, $productBlocks, $owner);
            }

            return $this->describe($set);
        } finally {
            $this->lifecycle->release($key, [ConnectionLifecycle::PRODUCT_MAPPINGS], $owner);
        }
    }

    public function page(string $key, string $setId, int $page): array
    {
        $set = $this->get($key, $setId);
        $block = $set->variationBlocks[$page - 1] ?? null;
        $rows = $block === null ? [] : $this->requireBlocks($key, [$block['id']])[$block['id']]->entries;

        return $this->describe($set) + ['page' => $page, 'entries' => $rows];
    }

    public function lookup(string $key, string $setId, string $sort, array $ids): array
    {
        return $this->entries($this->get($key, $setId), $sort, $ids);
    }

    public function withoutVariations(string $key, string $setId, array $variationIds): ?string
    {
        $set = $this->get($key, $setId);
        $removed = $this->entries($set, 'variationId', $variationIds);
        if ($removed === []) {
            return $setId;
        }
        $count = $set->count - count($removed);
        if ($count === 0) {
            return null;
        }
        $productIds = array_filter(array_column($removed, 'shopwareId'));
        $variations = $this->prune($key, $set->variationBlocks, 'variationId', array_column($removed, 'variationId'));
        $products = $this->prune($key, $set->productBlocks, 'shopwareId', array_values($productIds));
        $newId = self::digest([$key, array_column($variations, 'id'), array_column($products, 'id')]);
        $owner = $this->lifecycle->beginWrite(ConnectionLifecycle::PRODUCT_MAPPINGS, $key);
        try {
            if ($this->find($key, $newId) === null) {
                $this->saveSet($key, $newId, $count, $variations, $products, $owner);
            }
        } finally {
            $this->lifecycle->release($key, [ConnectionLifecycle::PRODUCT_MAPPINGS], $owner);
        }

        return $newId;
    }

    public function resolve(array $configuration, array $variationIds): array
    {
        $inline = array_column($configuration['productOverrides'] ?? [], 'shopwareId', 'variationId');
        if (!isset($configuration['productMappingSetId'])) {
            return $inline;
        }
        $entries = $this->lookup($configuration['connectionKey'], $configuration['productMappingSetId'], 'variationId', $variationIds);

        return $inline + array_column($entries, 'shopwareId', 'variationId');
    }

    public function resolveCopies(array $configuration, array $variationIds): array
    {
        if (!isset($configuration['productCopyMappingSetId'])) {
            return [];
        }

        return array_column($this->lookup($configuration['connectionKey'], $configuration['productCopyMappingSetId'],
            'variationId', $variationIds), 'shopwareId', 'variationId');
    }

    public function validateConfiguration(array $configuration): void
    {
        if (isset($configuration['productCopyMappingSetId'])) {
            $copies = $this->get($configuration['connectionKey'], $configuration['productCopyMappingSetId']);
            $main = isset($configuration['productMappingSetId'])
                ? $this->get($configuration['connectionKey'], $configuration['productMappingSetId']) : null;
            $inline = array_column($configuration['productOverrides'] ?? [], 'shopwareId', 'variationId');
            $inlineTargets = array_fill_keys(array_filter(array_values($inline)), true);
            foreach (array_chunk(array_column($copies->variationBlocks, 'id'), 25) as $blockIds) {
                foreach ($this->requireBlocks($copies->connectionKey, $blockIds) as $block) {
                    $copyTargets = array_column($block->entries, 'shopwareId', 'variationId');
                    $mainTargets = $main === null ? [] : array_column($this->entries($main, 'variationId', array_keys($copyTargets)), 'shopwareId', 'variationId');
                    foreach ($copyTargets as $id => $target) {
                        $mainTarget = array_key_exists($id, $inline) ? $inline[$id] : ($mainTargets[$id] ?? null);
                        if ($target === null || $mainTarget === null || isset($inlineTargets[$target])) {
                            throw new InvalidArgumentException('product_copy_mapping_conflict');
                        }
                    }
                    if ($main !== null && $this->entries($main, 'shopwareId', array_values($copyTargets)) !== []) {
                        throw new InvalidArgumentException('product_copy_mapping_conflict');
                    }
                }
            }
        }
        if (!isset($configuration['productMappingSetId'])) {
            return;
        }
        $set = $this->get($configuration['connectionKey'], $configuration['productMappingSetId']);
        $inline = $configuration['productOverrides'] ?? [];
        foreach ($this->entries($set, 'shopwareId', array_filter(array_column($inline, 'shopwareId'))) as $existing) {
            foreach ($inline as $row) {
                if ($existing['shopwareId'] === $row['shopwareId'] && $existing['variationId'] !== $row['variationId']) {
                    throw new InvalidArgumentException('product_mapping_override_conflict');
                }
            }
        }
    }

    private function entries(ProductMappingSet $set, string $sort, array $values): array
    {
        if ($values === []) {
            return [];
        }
        $index = $sort === 'variationId' ? $set->variationBlocks : $set->productBlocks;
        $wanted = array_fill_keys($values, true);
        $result = [];
        foreach (array_chunk($this->matchingBlocks($index, $values), 25) as $ids) {
            foreach ($this->requireBlocks($set->connectionKey, $ids) as $block) {
                foreach ($block->entries as $entry) {
                    if (isset($wanted[$entry[$sort]])) {
                        $result[] = $entry;
                    }
                }
            }
        }

        return $result;
    }

    private function matchingBlocks(array $index, array $values): array
    {
        $blocks = [];
        foreach ($values as $value) {
            $first = 0;
            $last = count($index) - 1;
            while ($first <= $last) {
                $middle = ($first + $last) >> 1;
                $block = $index[$middle];
                if (self::compare($value, $block['first']) < 0) {
                    $last = $middle - 1;
                } elseif (self::compare($value, $block['last']) > 0) {
                    $first = $middle + 1;
                } else {
                    $blocks[$block['id']] = true;
                    break;
                }
            }
        }

        return array_keys($blocks);
    }

    private function prune(string $key, array $index, string $sort, array $values): array
    {
        // The sealed indexes already agree. Removing the same pairs preserves that invariant.
        $changes = [];
        $wanted = array_fill_keys($values, true);
        foreach (array_chunk($this->matchingBlocks($index, $values), 25) as $ids) {
            foreach ($this->requireBlocks($key, $ids) as $block) {
                $entries = [];
                foreach ($block->entries as $entry) {
                    if (isset($wanted[$entry[$sort]])) {
                        unset($wanted[$entry[$sort]]);
                    } else {
                        $entries[] = $entry;
                    }
                }
                $changes[$block->blockId] = $entries === [] ? null : [
                    'id' => $this->storeBlock($key, $sort, $entries)['blockId'],
                    'first' => $entries[0][$sort],
                    'last' => $entries[count($entries) - 1][$sort],
                ];
            }
        }
        if ($wanted !== []) {
            throw new RuntimeException('product_mapping_indexes_differ');
        }
        $pruned = [];
        foreach ($index as $block) {
            $replacement = array_key_exists($block['id'], $changes) ? $changes[$block['id']] : $block;
            if ($replacement !== null) {
                $pruned[] = $replacement;
            }
        }

        return $pruned;
    }

    private function saveSet(string $key, string $id, int $count, array $variations, array $products, string $owner): ProductMappingSet
    {
        $set = pluginApp(ProductMappingSet::class);
        $set->setId = $id;
        $set->connectionKey = $key;
        $set->count = $count;
        $set->variationBlocks = $variations;
        $set->productBlocks = $products;
        if (!$this->lifecycle->holds($key, [ConnectionLifecycle::PRODUCT_MAPPINGS], $owner)
            || !$this->database->save($set) instanceof ProductMappingSet) {
            throw new RuntimeException('product_mapping_save_failed');
        }

        return $set;
    }

    private function index(string $key, array $ids, string $sort, array &$pairs, int &$count): array
    {
        $index = [];
        $last = null;
        foreach (array_chunk($ids, 25) as $batch) {
            $blocks = $this->requireBlocks($key, $batch);
            foreach ($batch as $id) {
                $block = $blocks[$id];
                $rows = $block->entries;
                $first = $rows[0][$sort] ?? null;
                if ($block->sort !== $sort || $first === null || ($last !== null && self::compare($first, $last) <= 0)) {
                    throw new InvalidArgumentException('product_mapping_blocks_overlap');
                }
                foreach ($rows as ['variationId' => $variation, 'shopwareId' => $target]) {
                    if ($sort === 'variationId') {
                        ++$count;
                        if ($target !== null) {
                            $pairs[$variation] = $target;
                        }
                    } else {
                        if (($pairs[$variation] ?? null) !== $target) {
                            throw new InvalidArgumentException('product_mapping_indexes_differ');
                        }
                        unset($pairs[$variation]);
                    }
                }
                $last = $rows[count($rows) - 1][$sort];
                $index[] = ['id' => $id, 'first' => $first, 'last' => $last];
            }
        }

        return $index;
    }

    private function requireBlocks(string $key, array $ids): array
    {
        $blocks = $this->blocks($key, $ids);
        if (count($blocks) !== count($ids)) {
            throw new InvalidArgumentException('product_mapping_block_missing');
        }

        return $blocks;
    }

    private function blocks(string $key, array $ids): array
    {
        $models = $this->database->query(ProductMappingBlock::class)->whereIn('blockId', $ids)->get();
        $blocks = [];
        foreach ($models as $model) {
            if ($model instanceof ProductMappingBlock && $model->connectionKey === $key && in_array($model->blockId, $ids, true)) {
                $blocks[$model->blockId] = $model;
            }
        }

        return $blocks;
    }

    private function find(string $key, string $setId): ?ProductMappingSet
    {
        $set = $this->database->query(ProductMappingSet::class)->where('setId', '=', $setId)->get()[0] ?? null;

        return $set instanceof ProductMappingSet && $set->connectionKey === $key && $set->setId === $setId ? $set : null;
    }

    private function get(string $key, string $setId): ProductMappingSet
    {
        return $this->find($key, $setId) ?? throw new InvalidArgumentException('product_mapping_set_missing');
    }

    private function describe(ProductMappingSet $set): array
    {
        return ['setId' => $set->setId, 'connectionKey' => $set->connectionKey, 'count' => $set->count,
            'pages' => count($set->variationBlocks)];
    }

    private static function validBlocks(array $ids): bool
    {
        if (array_values($ids) !== $ids || count($ids) > self::SET_BLOCK_LIMIT) {
            return false;
        }
        foreach ($ids as $id) {
            if (!self::isHash($id)) {
                return false;
            }
        }

        return count(array_unique($ids)) === count($ids);
    }

    private static function compare($left, $right): int
    {
        return is_int($left) && is_int($right) ? $left <=> $right : strcmp((string)$left, (string)$right);
    }

    public static function isProductId($id): bool
    {
        return is_string($id) && preg_match('/\A[0-9a-f]{32}\z/', $id) === 1;
    }

    public static function isHash($id): bool
    {
        return is_string($id) && preg_match('/\A[0-9a-f]{64}\z/', $id) === 1;
    }

    private static function digest(array $data): string
    {
        return hash('sha256', json_encode($data, JSON_THROW_ON_ERROR));
    }
}

<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace WebwikingerShopware\Catalogue;

use InvalidArgumentException;
use Plenty\Plugin\Http\Request;
use WebwikingerShopware\Setup\CoreAccountApi;
use WebwikingerShopware\Setup\ProductMappingRepository;

class CrossSellingSource
{
    private const RELATIONSHIPS = ['Accessory', 'ReplacementPart', 'Similar', 'Bundle'];
    private CoreAccountApi $api;

    public function __construct(CoreAccountApi $api)
    {
        $this->api = $api;
    }

    public function enrich(Request $request, array $rows, string $sourceKey, array $overrides, ?array $targets = null,
        ?ProductMappingRepository $mappings = null, array $configuration = []): array
    {
        $positions = [];
        foreach ($rows as $index => $row) {
            $id = self::id($row['variationId'] ?? null);
            if ($id !== null && ($targets === null || isset($targets[$id]))
                && !(array_key_exists($id, $overrides) && $overrides[$id] === null)) {
                $positions[$id][] = $index;
            }
        }
        foreach (array_chunk(array_keys($positions), 25) as $ids) {
            try {
                $plans = $this->plans($request, $ids, $sourceKey, $overrides, $mappings, $configuration);
            } catch (InvalidArgumentException $exception) {
                $plans = array_fill_keys($ids, ['issue' => $exception->getMessage()]);
            }
            foreach ($plans as $id => $plan) {
                foreach ($positions[$id] as $index) {
                    $rows[$index]['_crossSelling'] = $plan;
                }
            }
        }

        return $rows;
    }

    private function plans(Request $request, array $ids, string $sourceKey, array $overrides,
        ?ProductMappingRepository $mappings, array $configuration): array
    {
        $plans = [];
        $sources = [];
        $related = [];
        foreach (self::entries($this->api->variationCrossSelling($request, $ids)) as $row) {
            $id = self::id($row['id'] ?? null);
            $itemId = self::id($row['base']['itemId'] ?? null);
            $isMain = $row['base']['isMain'] ?? null;
            if (!in_array($id, $ids, true) || isset($sources[$id]) || $itemId === null || !is_bool($isMain)) {
                throw new InvalidArgumentException('cross_selling_source_unavailable');
            }
            $sources[$id] = true;
            if ($isMain) {
                try {
                    $related[$id] = self::relatedItems($itemId, $row['base']['crossSelling'] ?? null);
                } catch (InvalidArgumentException $exception) {
                    $plans[$id] = ['issue' => $exception->getMessage()];
                }
            }
        }
        foreach (array_diff($ids, array_keys($sources)) as $id) {
            $plans[$id] = ['issue' => 'cross_selling_source_variation_missing'];
        }
        $targetIds = [];
        foreach ($related as $groups) {
            foreach ($groups as $group) {
                foreach ($group as $id) {
                    $targetIds[$id] = true;
                }
            }
        }
        $targetVariations = [];
        foreach (array_chunk(array_keys($targetIds), 100) as $batch) {
            $targetVariations += $this->targetVariations($request, $batch);
        }
        if ($mappings !== null && isset($configuration['productMappingSetId']) && $targetVariations !== []) {
            $overrides += $mappings->resolve($configuration, array_values($targetVariations));
        }
        foreach ($related as $variationId => $groups) {
            $plans[$variationId] = self::resolve($groups, $targetVariations, $sourceKey, $overrides);
        }

        return $plans;
    }

    private static function resolve(array $groups, array $targets, string $sourceKey, array $overrides): array
    {
        $resolved = [];
        foreach ($groups as $kind => $itemIds) {
            $ids = [];
            foreach ($itemIds as $itemId) {
                $target = $targets[$itemId] ?? null;
                if ($target === null) {
                    return ['issue' => 'cross_selling_target_main_variation_missing:' . $itemId];
                }
                if (array_key_exists($target, $overrides) && $overrides[$target] === null) {
                    continue;
                }
                $ids[] = $overrides[$target] ?? ProductPreview::shopwareId($sourceKey, $target);
            }
            $resolved[$kind] = array_values(array_unique($ids));
        }

        return ['groups' => $resolved];
    }

    private function targetVariations(Request $request, array $ids): array
    {
        $rows = self::entries($this->api->mainVariationsForItems($request, $ids));
        $result = [];
        foreach ($rows as $row) {
            $id = self::id($row['id'] ?? null);
            $itemId = self::id($row['itemId'] ?? null);
            if ($id === null || !in_array($itemId, $ids, true) || ($row['isMain'] ?? null) !== true || isset($result[$itemId])) {
                throw new InvalidArgumentException('cross_selling_source_unavailable');
            }
            $result[$itemId] = $id;
        }

        return $result;
    }

    private static function relatedItems(int $itemId, $relations): array
    {
        if (!is_array($relations)) {
            throw new InvalidArgumentException('cross_selling_source_unavailable');
        }
        $groups = array_fill_keys(self::RELATIONSHIPS, []);
        foreach ($relations as $row) {
            $kind = $row['relationship'] ?? '';
            $relatedId = self::id($row['crossItemId'] ?? null);
            if (self::id($row['itemId'] ?? null) !== $itemId || $relatedId === null || !is_string($kind) || !isset($groups[$kind])) {
                throw new InvalidArgumentException('cross_selling_source_unavailable');
            }
            if ($relatedId !== $itemId) {
                $groups[$kind][$relatedId] = $relatedId;
            }
            if (count($groups[$kind]) > 100) {
                throw new InvalidArgumentException('cross_selling_group_limit');
            }
        }
        foreach ($groups as $kind => $group) {
            sort($group, SORT_NUMERIC);
            $groups[$kind] = $group;
        }

        return $groups;
    }

    private static function entries(array $response): array
    {
        $data = $response['data'] ?? [];
        if (!is_array($data['entries'] ?? null) || ($data['isLastPage'] ?? null) !== true) {
            throw new InvalidArgumentException('cross_selling_source_unavailable');
        }

        return $data['entries'];
    }

    private static function id($value): ?int
    {
        $id = filter_var($value, FILTER_VALIDATE_INT);

        return $id !== false && $id > 0 ? $id : null;
    }
}

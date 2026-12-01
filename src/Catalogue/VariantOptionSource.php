<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace WebwikingerShopware\Catalogue;

use InvalidArgumentException;
use Plenty\Plugin\Http\Request;
use WebwikingerShopware\Setup\CoreAccountApi;

class VariantOptionSource
{
    private CoreAccountApi $api;

    public function __construct(CoreAccountApi $api)
    {
        $this->api = $api;
    }

    public function enrich(Request $request, array $rows, array $mappings, array $overrides, ?array $targets = null): array
    {
        if ($mappings === []) {
            return $rows;
        }
        $positions = [];
        foreach ($rows as $index => $row) {
            $id = filter_var($row['variationId'] ?? null, FILTER_VALIDATE_INT);
            $parent = filter_var($row['parentVariationId'] ?? null, FILTER_VALIDATE_INT);
            if ($id === false || $id < 1 || $parent === false || $parent < 1 || $parent === $id
                || !in_array($row['optionIds'] ?? null, [null, '', []], true)
                || ($targets !== null && !isset($targets[$id]))
                || (array_key_exists($id, $overrides) && $overrides[$id] === null)) {
                continue;
            }
            $positions[$id][] = $index;
        }
        foreach (array_chunk(array_keys($positions), 25) as $ids) {
            $data = $this->api->variationAttributeValues($request, $ids)['data'] ?? [];
            if (!is_array($data['entries'] ?? null) || ($data['isLastPage'] ?? null) !== true) {
                throw new InvalidArgumentException('variant_option_source_unavailable');
            }
            $resolved = [];
            foreach ($data['entries'] as $entry) {
                $id = filter_var($entry['id'] ?? null, FILTER_VALIDATE_INT);
                if (!in_array($id, $ids, true) || isset($resolved[$id]) || !is_array($entry['attributeValues'] ?? null)) {
                    throw new InvalidArgumentException('variant_option_source_unavailable');
                }
                $resolved[$id] = self::resolve($entry['attributeValues'], $mappings);
            }
            foreach ($ids as $id) {
                foreach ($positions[$id] as $index) {
                    $rows[$index]['_variantOptions'] = $resolved[$id] ?? ['options' => [], 'issues' => ['variant_option_source_missing']];
                }
            }
        }

        return $rows;
    }

    private static function resolve(array $values, array $mappings): array
    {
        $options = [];
        $attributes = [];
        $issues = [];
        foreach ($values as $row) {
            $value = filter_var($row['valueId'] ?? null, FILTER_VALIDATE_INT);
            $attribute = filter_var($row['attributeId'] ?? null, FILTER_VALIDATE_INT);
            if ($value === false || $value < 1 || $attribute === false || $attribute < 1 || isset($attributes[$attribute])) {
                return ['options' => [], 'issues' => ['variant_option_source_invalid']];
            }
            $attributes[$attribute] = true;
            if (!isset($mappings[$value])) {
                $issues[] = 'variant_option_unmapped:' . $value;
            } elseif (isset($options[$mappings[$value]])) {
                $issues[] = 'variant_option_mapping_conflict:' . $value;
            } else {
                $options[$mappings[$value]] = true;
            }
        }

        return ['options' => array_keys($options), 'issues' => $issues];
    }
}

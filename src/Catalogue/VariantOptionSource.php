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

    public function enrich(Request $request, array $rows, array $mappings, array $overrides, ?array $targets = null,
        array $groups = []): array
    {
        if ($mappings === [] && $groups === []) {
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
        $groups = array_column($groups, null, 'attributeId');
        $descriptors = [];
        $plans = [];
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
                $resolved[$id] = $this->resolve($request, $entry['attributeValues'], $mappings, $groups, $descriptors, $plans);
            }
            foreach ($ids as $id) {
                foreach ($positions[$id] as $index) {
                    $rows[$index]['_variantOptions'] = $resolved[$id] ?? ['options' => [], 'issues' => ['variant_option_source_missing']];
                }
            }
        }

        return $rows;
    }

    public function mainCopies(Request $request, array $rows, array $mappings, array $groups, array $overrides,
        array $copyOverrides, bool $withOptions, ?array $targets): array
    {
        $positions = [];
        foreach ($rows as $index => $row) {
            $id = filter_var($row['variationId'] ?? null, FILTER_VALIDATE_INT);
            $parent = $row['parentVariationId'] ?? null;
            if ($id === false || $id < 1 || ($targets !== null && !isset($targets[$id]))
                || (array_key_exists($id, $overrides) && $overrides[$id] === null)) {
                continue;
            }
            if (in_array($parent, [null, '', 0, '0'], true) || filter_var($parent, FILTER_VALIDATE_INT) === $id) {
                $positions[$id][] = $index;
            } elseif (isset($copyOverrides[$id])) {
                $rows[$index]['_mainCopyIssue'] = 'main_copy_source_changed';
            }
        }
        $groups = array_column($groups, null, 'attributeId');
        $descriptors = [];
        $plans = [];
        foreach (array_chunk(array_keys($positions), 25) as $ids) {
            $response = $this->api->variationsWithBaseAndAttributes($request, $ids)['data'] ?? [];
            if (!is_array($response['entries'] ?? null) || ($response['isLastPage'] ?? null) !== true) {
                throw new InvalidArgumentException('main_copy_source_unavailable');
            }
            $found = [];
            foreach ($response['entries'] as $entry) {
                $id = filter_var($entry['id'] ?? null, FILTER_VALIDATE_INT);
                if (!in_array($id, $ids, true) || isset($found[$id]) || !is_bool($entry['base']['isMain'] ?? null)
                    || !is_array($entry['attributeValues'] ?? null)) {
                    throw new InvalidArgumentException('main_copy_source_unavailable');
                }
                $found[$id] = $entry;
            }
            foreach ($ids as $id) {
                $source = $found[$id] ?? null;
                $eligible = $source !== null && $source['base']['isMain'] && $source['attributeValues'] !== [];
                $issue = $source === null ? 'main_copy_source_unavailable' : (isset($copyOverrides[$id]) && !$eligible ? 'main_copy_source_changed' : null);
                if (!$eligible && $issue === null) {
                    continue;
                }
                $options = $eligible && $withOptions
                    ? $this->resolve($request, $source['attributeValues'], $mappings, $groups, $descriptors, $plans) : [];
                foreach ($positions[$id] as $index) {
                    if ($issue !== null) {
                        $rows[$index]['_mainCopyIssue'] = $issue;
                    } else {
                        $rows[$index]['_mainCopy'] = ['override' => $copyOverrides[$id] ?? null] + $options;
                    }
                }
            }
        }

        return $rows;
    }

    private function resolve(Request $request, array $values, array $mappings, array $groups, array &$descriptors, array &$plans): array
    {
        $options = [];
        $attributes = [];
        $issues = [];
        $pending = [];
        foreach ($values as $row) {
            $value = filter_var($row['valueId'] ?? null, FILTER_VALIDATE_INT);
            $attribute = filter_var($row['attributeId'] ?? null, FILTER_VALIDATE_INT);
            if ($value === false || $value < 1 || $attribute === false || $attribute < 1 || isset($attributes[$attribute])) {
                return ['options' => [], 'issues' => ['variant_option_source_invalid']];
            }
            $attributes[$attribute] = true;
            if (!isset($mappings[$value])) {
                if (!isset($groups[$attribute])) {
                    $issues[] = 'variant_option_unmapped:' . $value;
                    continue;
                }
                $key = $attribute . ':' . $value;
                if (!array_key_exists($key, $plans)) {
                    $plans[$key] = $this->planOption($request, $groups[$attribute], $value, $descriptors);
                }
                if ($plans[$key] === null) {
                    $issues[] = 'variant_option_value_unavailable:' . $value;
                } else {
                    $pending[] = $plans[$key];
                }
            } elseif (isset($options[$mappings[$value]])) {
                $issues[] = 'variant_option_mapping_conflict:' . $value;
            } else {
                $options[$mappings[$value]] = true;
            }
        }

        return ['options' => array_keys($options), 'issues' => $issues, 'pending' => $pending];
    }

    private function planOption(Request $request, array $group, int $valueId, array &$descriptors): ?array
    {
        $attributeId = $group['attributeId'];
        $language = $group['language'];
        $groupLabels = null;
        if ($group['shopwareGroupId'] === null) {
            if (!array_key_exists($attributeId, $descriptors)) {
                $attribute = $this->api->variantAttribute($request, $attributeId)['data'] ?? [];
                $descriptors[$attributeId] = ($attribute['id'] ?? null) === $attributeId
                    ? self::descriptor($attribute, 'attributeNames', $language) : null;
            }
            $groupLabels = $descriptors[$attributeId];
            if ($groupLabels === null) {
                return null;
            }
        }
        $value = $this->api->variantAttributeValue($request, $attributeId, $valueId)['data'] ?? [];
        if (($value['id'] ?? null) !== $valueId || ($value['attributeId'] ?? null) !== $attributeId) {
            return null;
        }
        $option = self::descriptor($value, 'valueNames', $language);

        return $option === null ? null : [
            'attributeId' => $attributeId, 'valueId' => $valueId, 'shopwareGroupId' => $group['shopwareGroupId'],
            'group' => $groupLabels, 'option' => $option,
        ];
    }

    private static function descriptor(array $source, string $field, string $language): ?array
    {
        $names = [];
        foreach ($source[$field] ?? [] as $row) {
            $lang = $row['lang'] ?? null;
            $name = is_string($row['name'] ?? null) ? trim($row['name']) : '';
            if (is_string($lang) && preg_match('/\A[a-z]{2}\z/', $lang) === 1 && $name !== '' && strlen($name) <= 255) {
                $names[$lang] = $name;
            }
        }
        $fallback = is_string($source['backendName'] ?? null) ? trim($source['backendName']) : '';
        $name = $names[$language] ?? ($fallback !== '' ? $fallback : (array_values($names)[0] ?? ''));
        if ($name === '' || strlen($name) > 255) {
            return null;
        }
        ksort($names, SORT_STRING);
        $translations = [];
        foreach ($names as $lang => $label) {
            $translations[] = ['language' => $lang, 'name' => $label];
        }

        return ['name' => $name, 'translations' => $translations];
    }
}

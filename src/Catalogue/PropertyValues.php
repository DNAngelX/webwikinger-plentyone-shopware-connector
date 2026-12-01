<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace WebwikingerShopware\Catalogue;

final class PropertyValues
{
    public static function inspect(array $source, array $rules): array
    {
        $issues = [];
        $options = [];
        $create = [];
        $unmapped = [];
        foreach ($source as $relation) {
            $id = (int)$relation['propertyId'];
            $rule = $rules[$id];
            $values = self::values($relation, $rule['language']);
            if ($values === null) {
                $issues[] = 'product_dynamic_property_value_invalid:' . $id;
                continue;
            }
            $group = ($rule['createShopwareGroup'] ?? false) ? self::group($relation['property'], $rule['language']) : null;
            $translations = self::translations($relation, $values, $rule['language']);
            foreach ($values as $value) {
                $option = $rule['valuesByName'][$value] ?? null;
                if ($option !== null) {
                    $options[$option] = true;
                    continue;
                }
                if ($rule['shopwareGroupId'] !== null) {
                    $key = $rule['shopwareGroupId'] . ':' . $value;
                    $planned = ['shopwareGroupId' => $rule['shopwareGroupId'], 'value' => $value];
                } elseif ($group !== null) {
                    $key = $id . ':' . $value;
                    $planned = ['propertyId' => $id, 'value' => $value, 'group' => $group];
                } elseif ($rule['createShopwareGroup'] ?? false) {
                    $issues[] = 'product_dynamic_property_group_name_missing:' . $id;
                    continue;
                } else {
                    $issues[] = 'product_dynamic_property_unmapped:' . $id;
                    $unmapped[$id . ':' . $value] = ['propertyId' => $id, 'value' => $value];
                    continue;
                }
                $names = array_column($create[$key]['translations'] ?? [], 'name', 'language');
                foreach ($translations as $lang => $label) {
                    if (isset($names[$lang]) && $names[$lang] !== $label) {
                        $issues[] = 'product_dynamic_property_translation_conflict:' . $id;
                    } else {
                        $names[$lang] = $label;
                    }
                }
                if ($names !== []) {
                    ksort($names, SORT_STRING);
                    $planned['translations'] = [];
                    foreach ($names as $lang => $label) {
                        $planned['translations'][] = ['language' => $lang, 'name' => $label];
                    }
                }
                $create[$key] = $planned;
            }
        }
        ksort($create, SORT_STRING);
        ksort($options, SORT_STRING);

        return ['issues' => array_values(array_unique($issues)), 'optionIds' => array_keys($options),
            'create' => array_values($create), 'unmapped' => array_values($unmapped)];
    }

    private static function translations(array $relation, array $values, string $language): array
    {
        if (count($values) !== 1 || !in_array($relation['property']['cast'] ?? null, ['string', 'text'], true)) {
            return [];
        }
        $names = [];
        foreach ($relation['values'] ?? [] as $row) {
            $lang = $row['lang'] ?? null;
            $value = is_string($row['value'] ?? null) ? trim($row['value']) : '';
            if (is_string($lang) && preg_match('/\A[a-z]{2}\z/', $lang) === 1 && $value !== '' && strlen($value) <= 255) {
                $names[$lang][$value] = $value;
            }
        }
        $translations = [];
        $names[$language] = [$values[0]];
        foreach ($names as $lang => $labels) {
            if (count($labels) === 1) {
                $translations[$lang] = array_values($labels)[0];
            }
        }

        return count($translations) > 1 ? $translations : [];
    }

    private static function group(array $property, string $language): ?array
    {
        $names = [];
        foreach ($property['names'] ?? [] as $row) {
            $lang = $row['lang'] ?? null;
            $name = is_string($row['name'] ?? null) ? trim($row['name']) : '';
            if (is_string($lang) && preg_match('/\A[a-z]{2}\z/', $lang) === 1 && $name !== '' && strlen($name) <= 255) {
                $names[$lang] = $name;
            }
        }
        ksort($names, SORT_STRING);
        $name = $names[$language] ?? ($names['de'] ?? ($names['en'] ?? (array_values($names)[0] ?? null)));
        if ($name === null) {
            return null;
        }
        $translations = [];
        foreach ($names as $lang => $label) {
            $translations[] = ['language' => $lang, 'name' => $label];
        }

        return ['name' => $name, 'translations' => $translations];
    }

    private static function values(array $relation, string $language): ?array
    {
        $cast = $relation['property']['cast'] ?? null;
        if (!in_array($cast, ['int', 'float', 'string', 'text'], true)) {
            return null;
        }
        $plain = $relation['value'] ?? null;
        $translated = [];
        $neutral = [];
        foreach ($relation['values'] ?? [] as $value) {
            if (($value['lang'] ?? '') === $language) {
                $translated[] = $value['value'] ?? null;
            } elseif (($value['lang'] ?? '') === '') {
                $neutral[] = $value['value'] ?? null;
            }
        }
        if ($translated !== []) {
            $selected = $translated;
        } elseif ($plain !== null) {
            $selected = [$plain];
        } elseif ($neutral !== []) {
            $selected = $neutral;
        } else {
            return null;
        }

        $values = [];
        foreach ($selected as $value) {
            if (!is_string($value) && !is_int($value) && !is_float($value)) {
                return null;
            }
            $value = trim((string)$value);
            if ($value === '') {
                continue;
            }
            if (strlen($value) > 255) {
                return null;
            }
            $values[] = $value;
        }

        return array_values(array_unique($values, SORT_STRING));
    }
}

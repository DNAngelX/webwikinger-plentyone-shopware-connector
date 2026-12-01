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
            foreach ($values as $value) {
                $option = $rule['valuesByName'][$value] ?? null;
                if ($option !== null) {
                    $options[$option] = true;
                } elseif ($rule['shopwareGroupId'] !== null) {
                    $key = $rule['shopwareGroupId'] . ':' . $value;
                    $create[$key] = ['shopwareGroupId' => $rule['shopwareGroupId'], 'value' => $value];
                } else {
                    $issues[] = 'product_dynamic_property_unmapped:' . $id;
                    $unmapped[$id . ':' . $value] = ['propertyId' => $id, 'value' => $value];
                }
            }
        }
        ksort($create, SORT_STRING);
        ksort($options, SORT_STRING);

        return ['issues' => array_values(array_unique($issues)), 'optionIds' => array_keys($options),
            'create' => array_values($create), 'unmapped' => array_values($unmapped)];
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

        return $values;
    }
}

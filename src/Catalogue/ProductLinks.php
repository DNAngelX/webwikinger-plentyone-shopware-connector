<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace WebwikingerShopware\Catalogue;

final class ProductLinks
{
    public const SOURCES = ['plentyCategoryIds' => 'category', 'plentyPropertySelectionIds' => 'propertyOption', 'plentyTagIds' => 'tag'];

    public static function inspect(array $row, array $references): array
    {
        $groups = [];
        $issues = [];
        foreach (self::SOURCES as $field => $kind) {
            $raw = $row[$field] ?? null;
            if ($raw === null || $raw === [] || (is_string($raw) && trim($raw) === '')) {
                continue;
            }
            $ids = self::ids($raw);
            if ($ids === null) {
                $issues[] = 'product_field_invalid:' . $field;
                continue;
            }
            $targets = [];
            foreach ($ids as $id) {
                $target = $references[$kind][$id] ?? null;
                if (!is_string($target) || preg_match('/\A[a-f0-9]{32}\z/', $target) !== 1) {
                    $issues[] = 'product_reference_unmapped:' . $kind;
                    continue 2;
                }
                $targets[$target] = true;
            }
            $groups[$kind] = array_keys($targets);
            sort($groups[$kind], SORT_STRING);
        }

        return ['groups' => $groups, 'issues' => $issues];
    }

    private static function ids($raw): ?array
    {
        if (is_string($raw)) {
            $raw = trim($raw);
            $list = str_starts_with($raw, '[') ? json_decode($raw, true) : explode(',', $raw);
        } elseif (is_int($raw)) {
            $list = [$raw];
        } else {
            $list = $raw;
        }
        if (!is_array($list) || array_values($list) !== $list || count($list) > 100) {
            return null;
        }
        $ids = [];
        foreach ($list as $value) {
            if (!is_int($value) && !is_string($value)) {
                return null;
            }
            $id = filter_var($value, FILTER_VALIDATE_INT, ['options' => ['min_range' => 1, 'max_range' => 2147483647]]);
            if ($id === false) {
                return null;
            }
            $ids[$id] = true;
        }

        return array_keys($ids);
    }
}

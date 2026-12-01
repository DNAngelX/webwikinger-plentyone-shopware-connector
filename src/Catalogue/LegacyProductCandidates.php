<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace WebwikingerShopware\Catalogue;

final class LegacyProductCandidates
{
    public static function id($value): ?int
    {
        if (!is_int($value) && !is_string($value)) {
            return null;
        }
        $id = filter_var($value, FILTER_VALIDATE_INT, ['options' => ['min_range' => 1, 'max_range' => 2147483647]]);

        return $id === false ? null : $id;
    }

    public static function entries(array $rows, array $native): array
    {
        $seen = [];
        foreach ($rows as $row) {
            $id = self::id($row['variationId'] ?? null);
            if ($id !== null) {
                $seen[$id] = ($seen[$id] ?? 0) + 1;
            }
        }
        $parents = [];
        foreach ($native as $row) {
            $id = self::id($row['id'] ?? null);
            $item = self::id($row['base']['itemId'] ?? null);
            if ($id !== null && isset($seen[$id])) {
                $parents[$id] = array_key_exists($id, $parents) ? null : $item;
            }
        }

        $entries = [];
        foreach ($rows as $row) {
            $id = self::id($row['variationId'] ?? null);
            $number = is_string($row['productNumber'] ?? null) ? trim($row['productNumber']) : '';
            $numberValid = $number !== '' && strlen($number) <= 64 && preg_match('/[\x00-\x1f\x7f]/', $number) === 0;
            $item = $id === null ? null : ($parents[$id] ?? null);
            $issue = match (true) {
                $id === null => 'variation_id_required',
                ($seen[$id] ?? 0) > 1 => 'duplicate_catalogue_variation',
                !$numberValid => 'product_number_invalid',
                $item === null => 'catalogue_variation_unavailable',
                default => null,
            };
            $entries[] = ['itemId' => $item, 'variationId' => $id, 'productNumber' => $numberValid ? $number : null, 'issue' => $issue];
        }

        return $entries;
    }
}

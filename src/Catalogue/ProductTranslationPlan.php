<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace WebwikingerShopware\Catalogue;

final class ProductTranslationPlan
{
    public const SYSTEM_LANGUAGE = '2fbb5fe2e29a4d70aa5854ce7ce3e20b';
    public const TEXT_FIELDS = ['name' => 255, 'description' => 100000, 'metaTitle' => 255, 'metaDescription' => 255,
        'keywords' => 255, 'packUnit' => 255, 'packUnitPlural' => 255];

    public static function languageId($value): bool
    {
        return is_string($value) && $value !== self::SYSTEM_LANGUAGE && preg_match('/\A[a-f0-9]{32}\z/', $value) === 1;
    }

    public static function rows(array $rows, array $overrides, string $sourceKey): array
    {
        $entries = [];
        $targets = [];
        foreach ($rows as $row) {
            $id = self::identifier($row['variationId'] ?? null);
            $parent = self::identifier($row['parentVariationId'] ?? null);
            $number = is_string($row['productNumber'] ?? null) ? trim($row['productNumber']) : '';
            $entry = ['variationId' => $id, 'productNumber' => $number, 'productId' => null, 'fields' => [], 'issues' => [], 'skipped' => false];
            if (self::excluded($id, $overrides) || self::excluded($parent, $overrides)) {
                $entry['skipped'] = true;
            } elseif ($id === null || $number === '' || strlen($number) > 64) {
                $entry['issues'][] = 'translation_product_identity_invalid';
            } else {
                $entry['productId'] = $overrides[$id] ?? ProductPreview::shopwareId($sourceKey, $id);
                self::inspect($row, $entry);
                $targets[$entry['productId']][] = count($entries);
            }
            $entries[] = $entry;
        }
        foreach ($targets as $indices) {
            if (count($indices) > 1) {
                foreach ($indices as $index) {
                    $entries[$index]['issues'][] = 'duplicate_translation_product';
                    $entries[$index]['skipped'] = false;
                }
            }
        }

        return $entries;
    }

    private static function inspect(array $row, array &$entry): void
    {
        $seo = ProductSeoPlan::read($row);
        if (isset($seo['issue'])) {
            $entry['issues'][] = $seo['issue'];
        } elseif ($seo !== null) {
            $entry['seoUrl'] = $seo;
        }
        foreach (self::TEXT_FIELDS as $field => $limit) {
            $raw = $row[$field] ?? null;
            if ($raw === null || (is_string($raw) && trim($raw) === '')) {
                continue;
            }
            if (!is_string($raw) || strlen(trim($raw)) > $limit) {
                $entry['issues'][] = 'translation_field_invalid:' . $field;
            } else {
                $entry['fields'][$field] = trim($raw);
            }
        }
        $words = $row['customSearchKeywords'] ?? null;
        if (is_string($words)) {
            $words = preg_split('/[,\r\n]+/', $words, -1, PREG_SPLIT_NO_EMPTY);
        }
        if ($words !== null) {
            if (!is_array($words) || count($words) > 100) {
                $entry['issues'][] = 'translation_field_invalid:customSearchKeywords';
            } else {
                $keywords = [];
                foreach ($words as $word) {
                    if (!is_string($word) || strlen(trim($word)) > 255) {
                        $entry['issues'][] = 'translation_field_invalid:customSearchKeywords';
                        break;
                    }
                    $word = trim($word);
                    if ($word !== '') {
                        $keywords[] = $word;
                    }
                }
                if ($keywords !== []) {
                    $entry['fields']['customSearchKeywords'] = array_values(array_unique($keywords, SORT_STRING));
                }
            }
        }
        $custom = $row['translationCustomFields'] ?? null;
        if ($custom !== null && $custom !== '') {
            $custom = is_string($custom) && strlen($custom) <= 16384 ? json_decode($custom) : null;
            if (!is_object($custom) || !self::validCustom((array)$custom)) {
                $entry['issues'][] = 'translation_field_invalid:customFields';
            } elseif ((array)$custom !== []) {
                $entry['fields']['customFields'] = (array)$custom;
            }
        }
        $entry['skipped'] = $entry['fields'] === [] && $entry['issues'] === [] && $seo === null;
    }

    private static function validCustom(array $fields): bool
    {
        if (count($fields) > 50) {
            return false;
        }
        foreach ($fields as $key => $value) {
            if (!is_string($key) || preg_match('/\A[a-zA-Z][a-zA-Z0-9_]{0,63}\z/', $key) !== 1) {
                return false;
            }
            $values = is_array($value) ? $value : [$value];
            if (count($values) > 100) {
                return false;
            }
            foreach ($values as $entry) {
                if ($entry !== null && !is_string($entry) && !is_int($entry) && !is_bool($entry)
                    && !(is_float($entry) && $entry >= -PHP_FLOAT_MAX && $entry <= PHP_FLOAT_MAX)) {
                    return false;
                }
            }
        }
        return true;
    }

    private static function excluded(?int $id, array $overrides): bool
    {
        return $id !== null && array_key_exists($id, $overrides) && $overrides[$id] === null;
    }

    private static function identifier($value): ?int
    {
        if (!is_int($value) && !is_string($value)) {
            return null;
        }
        $id = filter_var($value, FILTER_VALIDATE_INT, ['options' => ['min_range' => 1]]);
        return $id === false ? null : $id;
    }
}

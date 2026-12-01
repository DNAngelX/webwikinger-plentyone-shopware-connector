<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace WebwikingerShopware\Catalogue;

use InvalidArgumentException;

final class ProductCustomFields
{
    public const TECHNICAL_DATA = 'plentyTechnicalData';

    public static function values($input): array
    {
        if ($input === null || (is_string($input) && trim($input) === '')) {
            return [];
        }
        $decoded = is_string($input) && strlen($input) <= 16384 ? json_decode($input) : null;
        if (!is_object($decoded) || !self::valid((array)$decoded)) {
            throw new InvalidArgumentException('product_custom_fields_invalid');
        }

        return (array)$decoded;
    }

    public static function withStorefrontFields(array $fields, array $row, bool $translation = false): array
    {
        $sources = [self::TECHNICAL_DATA => 'plentymarkets_technicalData'];
        if (!$translation) {
            $sources += ['plentyItemId' => 'plentymarkets_itemId', 'plentyStorefrontVariationId' => 'plentymarkets_variationId'];
        }
        foreach ($sources as $source => $target) {
            if (!isset($row[$source])) {
                continue;
            }
            $value = $row[$source];
            if ($source === self::TECHNICAL_DATA) {
                if (!is_string($value) || strlen($value) > 100000) {
                    throw new InvalidArgumentException('product_storefront_fields_invalid');
                }
            } else {
                if ($value === '') {
                    continue;
                }
                $value = (is_string($value) || is_int($value))
                    ? filter_var($value, FILTER_VALIDATE_INT, ['options' => ['min_range' => 1, 'max_range' => 2147483647]]) : false;
                if ($value === false || ($source === 'plentyStorefrontVariationId' && (string)$value !== (string)($row['variationId'] ?? ''))) {
                    throw new InvalidArgumentException('product_storefront_fields_invalid');
                }
            }
            if (array_key_exists($target, $fields) && $fields[$target] !== $value) {
                throw new InvalidArgumentException('product_storefront_fields_invalid');
            }
            $fields[$target] = $value;
        }
        if (count($fields) > 50) {
            throw new InvalidArgumentException('product_storefront_fields_invalid');
        }

        return $fields;
    }

    public static function fileSources($input, array $otherFields): array
    {
        try {
            $fields = self::values($input);
        } catch (InvalidArgumentException $exception) {
            throw new InvalidArgumentException('product_file_fields_invalid');
        }
        if (count($fields) > 15 || array_intersect_key($fields, $otherFields) !== []) {
            throw new InvalidArgumentException('product_file_fields_invalid');
        }
        foreach ($fields as $source) {
            if ($source !== null && (!is_string($source) || strlen($source) > 2048
                || preg_match('/\A(?:https:\/\/[^\s?#]+|[0-9]+(?:\/[\p{L}\p{M}\p{N}._()+, -]+)+)\z/u', $source) !== 1)) {
                throw new InvalidArgumentException('product_file_source_invalid');
            }
        }

        return $fields;
    }

    private static function valid(array $fields): bool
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
}

<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace WebwikingerShopware\Catalogue;

use InvalidArgumentException;

final class ProductCustomFields
{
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

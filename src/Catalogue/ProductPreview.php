<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace WebwikingerShopware\Catalogue;

use InvalidArgumentException;

final class ProductPreview
{
    /**
     * Validate the currently mapped fields before creating Shopware work.
     * Returns only identifiers and validation codes to the setup operator.
     */
    public static function check(array $row, array $taxMappings): array
    {
        $issues = [];
        $id = self::identifier($row['variationId'] ?? null);
        $number = is_string($row['productNumber'] ?? null) ? trim($row['productNumber']) : '';
        $name = is_string($row['name'] ?? null) ? trim($row['name']) : '';
        $parent = self::identifier($row['parentVariationId'] ?? null);
        if ($parent === $id) {
            $parent = null;
        }
        $tax = self::nonNegativeIdentifier($row['plentyTaxId'] ?? null);
        if ($id === null) {
            $issues[] = 'variation_id_required';
        }
        if ($number === '' || strlen($number) > 64) {
            $issues[] = 'product_number_invalid';
        }
        if ($name === '') {
            $issues[] = 'name_required';
        }
        if ($tax === null || !isset($taxMappings[$tax]) || !self::isShopwareId($taxMappings[$tax])) {
            $issues[] = 'tax_mapping_required';
        }
        if (!self::nonNegativeNumber($row['priceGross'] ?? null)
            || !self::nonNegativeNumber($row['priceNet'] ?? null)) {
            $issues[] = 'valid_price_required';
        }
        $stock = $row['stock'] ?? null;
        if (self::nonNegativeIdentifier($stock) === null) {
            $issues[] = 'stock_invalid';
        }
        if ($parent !== null && self::options($row['optionIds'] ?? null) === []) {
            $issues[] = 'variant_options_required';
        }

        return [
            'variationId' => $id,
            'parentVariationId' => $parent,
            'productNumber' => $number,
            'issues' => $issues,
        ];
    }

    public static function prepare(array $row, array $taxMappings, string $currencyId, string $sourceKey): array
    {
        $diagnostic = self::check($row, $taxMappings);
        if ($diagnostic['issues'] !== []) {
            throw new InvalidArgumentException(implode(',', $diagnostic['issues']));
        }
        if (!self::isShopwareId($currencyId)) {
            throw new InvalidArgumentException('currency_id_invalid');
        }

        $product = [
            'id' => self::shopwareId($sourceKey, $diagnostic['variationId']),
            'productNumber' => $diagnostic['productNumber'],
            'name' => trim($row['name']),
            'description' => is_string($row['description'] ?? null) ? $row['description'] : null,
            'stock' => (int)($row['stock'] ?? 0),
            'active' => filter_var($row['active'] ?? false, FILTER_VALIDATE_BOOLEAN),
            'taxId' => $taxMappings[(int)$row['plentyTaxId']],
            'price' => [[
                'currencyId' => $currencyId,
                'gross' => (float)$row['priceGross'],
                'net' => (float)$row['priceNet'],
                'linked' => false,
            ]],
            'parentId' => $diagnostic['parentVariationId'] !== null
                ? self::shopwareId($sourceKey, $diagnostic['parentVariationId']) : null,
        ];
        if (is_string($row['ean'] ?? null) && trim($row['ean']) !== '') {
            $product['ean'] = trim($row['ean']);
        }
        if ($product['parentId'] !== null) {
            $product['options'] = array_map(static fn (string $id): array => ['id' => $id], self::options($row['optionIds']));
        }

        return $product;
    }

    private static function shopwareId(string $connectionKey, int $variationId): string
    {
        return substr(hash('sha256', 'webwikinger-shopware-product:' . $connectionKey . ':' . $variationId), 0, 32);
    }

    private static function identifier($value): ?int
    {
        $id = self::nonNegativeIdentifier($value);

        return $id !== null && $id > 0 ? $id : null;
    }

    private static function nonNegativeIdentifier($value): ?int
    {
        if (!is_int($value) && !is_string($value)) {
            return null;
        }
        $id = filter_var($value, FILTER_VALIDATE_INT);

        return $id !== false && $id >= 0 ? $id : null;
    }

    private static function nonNegativeNumber($value): bool
    {
        return is_numeric($value) && (float)$value >= 0 && (float)$value <= PHP_FLOAT_MAX;
    }

    private static function options($value): array
    {
        $options = is_string($value) ? explode(',', $value) : $value;
        if (!is_array($options) || $options === []) {
            return [];
        }
        $normalized = [];
        foreach ($options as $option) {
            if (!is_string($option) || !self::isShopwareId(trim($option))) {
                return [];
            }
            $normalized[trim($option)] = true;
        }

        return array_keys($normalized);
    }

    private static function isShopwareId($value): bool
    {
        return is_string($value) && preg_match('/\A[0-9a-f]{32}\z/', $value) === 1;
    }
}

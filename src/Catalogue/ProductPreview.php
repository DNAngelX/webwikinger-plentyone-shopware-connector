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
    public static function check(array $row, array $taxMappings, ?array $priceStock = null, array $references = []): array
    {
        return self::inspect($row, $taxMappings, $priceStock, $references)[0];
    }

    private static function inspect(array $row, array $taxMappings, ?array $priceStock, array $references): array
    {
        $issues = [];
        $id = self::identifier($row['variationId'] ?? null);
        $number = is_string($row['productNumber'] ?? null) ? trim($row['productNumber']) : '';
        $name = is_string($row['name'] ?? null) ? trim($row['name']) : '';
        $parentValue = $row['parentVariationId'] ?? null;
        $parent = self::identifier($parentValue);
        if ($priceStock === null && $parent === null && !in_array($parentValue, [null, '', 0, '0'], true)) {
            $issues[] = 'parent_variation_id_invalid';
        }
        if ($parent === $id) {
            $parent = null;
        }
        $copy = $row['_mainCopy'] ?? null;
        if (isset($row['_mainCopyIssue'])) {
            $issues[] = $row['_mainCopyIssue'];
        }
        if ($copy !== null) {
            if ($number === '' || strlen($number . '_COPY') > 64) {
                $issues[] = 'main_copy_product_number_invalid';
            }
            $issues = array_merge($issues, $copy['issues'] ?? []);
        }
        $tax = self::nonNegativeIdentifier($row['plentyTaxId'] ?? null);
        if ($id === null) {
            $issues[] = 'variation_id_required';
        }
        if ($number === '' || strlen($number) > 64) {
            $issues[] = 'product_number_invalid';
        }
        if ($priceStock === null && $name === '') {
            $issues[] = 'name_required';
        }
        if ($priceStock === null && ($row['_mainActivationUnavailable'] ?? false)) {
            $issues[] = 'main_variation_activation_source_unavailable';
        }
        if ($priceStock === null && ($tax === null || !isset($taxMappings[$tax]) || !self::isShopwareId($taxMappings[$tax]))) {
            $issues[] = 'tax_mapping_required';
        }
        if ($priceStock === null || $priceStock['prices']) {
            if (isset($row['_contextualPrices'])) {
                $issues = array_merge($issues, $row['_contextualPrices']['issues']);
            } elseif (!self::nonNegativeNumber($row['priceGross'] ?? null)
                || !self::nonNegativeNumber($row['priceNet'] ?? null)) {
                $issues[] = 'valid_price_required';
            }
            if (isset($row['_advancedPrices']['issue'])) {
                $issues[] = $row['_advancedPrices']['issue'];
            }
        }
        $stock = $row['stock'] ?? null;
        if (($priceStock === null || $priceStock['stocks']) && self::stockValue($stock, $priceStock !== null) === null) {
            $issues[] = 'stock_invalid';
        }
        if ($priceStock === null && $parent !== null) {
            if (!empty($row['_variantOptions']['issues'])) {
                $issues = array_merge($issues, $row['_variantOptions']['issues']);
            } elseif (self::rowOptions($row) === [] && empty($row['_variantOptions']['pending'])) {
                $issues[] = 'variant_options_required';
            }
        }

        $details = $priceStock === null ? ProductDetails::inspect($row, $references) : ['fields' => [], 'issues' => [], 'unmapped' => []];
        $purchasePriceIssue = null;
        $seo = null;
        if ($priceStock === null) {
            $seo = ProductSeoPlan::read($row);
            if ($seo !== null) {
                $details['fields']['seoUrl'] = $seo;
            }
            if (array_key_exists('_visibilityChannels', $row)) {
                if (is_array($row['_visibilityChannels'])) {
                    $details['fields']['catalogueAssociations']['salesChannel'] = $row['_visibilityChannels'];
                } else {
                    $issues[] = 'product_visibility_source_unavailable';
                }
            }
            $gross = $row['purchasePriceGross'] ?? null;
            $net = $row['purchasePriceNet'] ?? null;
            $purchaseCurrency = $references['purchasePriceCurrencyId'] ?? null;
            if (!in_array($gross, [null, ''], true) || !in_array($net, [null, ''], true)) {
                if ($purchaseCurrency === null) {
                    $purchasePriceIssue = 'purchase_price_currency_required';
                } elseif (!self::nonNegativeNumber($gross) || !self::nonNegativeNumber($net)) {
                    $issues[] = 'purchase_price_pair_invalid';
                } else {
                    $details['fields']['purchasePrices'] = [[
                        'currencyId' => $purchaseCurrency, 'gross' => (float)$gross, 'net' => (float)$net, 'linked' => false,
                    ]];
                }
            }
        }

        $crossSelling = $priceStock === null ? ($row['_crossSelling'] ?? null) : null;
        if ($crossSelling !== null) {
            $details['fields']['crossSelling'] = $crossSelling;
        }
        $pendingOptions = $priceStock === null ? ($row['_variantOptions']['pending'] ?? []) : [];
        return [[
            'variationId' => $id,
            'parentVariationId' => $parent,
            'productNumber' => $copy === null ? $number : $number . '_COPY',
            'issues' => array_merge($issues, $details['issues']),
        ] + ($details['unmapped'] === [] ? [] : ['unmappedDynamicProperties' => $details['unmapped']])
            + ($priceStock === null && $parent === null && ($row['_activateMainVariation'] ?? false) ? ['mainVariationActivated' => true] : [])
            + (isset($crossSelling['issue']) ? ['crossSellingIssue' => $crossSelling['issue']] : [])
            + (isset($seo['issue']) ? ['seoUrlIssue' => $seo['issue']] : [])
            + ($priceStock === null && isset($row['_visibilityChannels']) ? ['shopwareSalesChannelIds' => $row['_visibilityChannels']] : [])
            + ($pendingOptions === [] ? [] : ['optionProvisioning' => $pendingOptions])
            + ($purchasePriceIssue === null ? [] : ['purchasePriceIssue' => $purchasePriceIssue]), $details['fields']];
    }

    public static function prepare(array $row, array $taxMappings, string $currencyId, string $sourceKey, array $overrides = [], array $references = []): array
    {
        [$diagnostic, $details] = self::inspect($row, $taxMappings, null, $references);
        if ($diagnostic['issues'] !== []) {
            throw new InvalidArgumentException(implode(',', $diagnostic['issues']));
        }
        return self::prepareValidated($row, $diagnostic, $details, $taxMappings, $currencyId, $sourceKey, $overrides);
    }

    private static function prepareValidated(
        array $row,
        array $diagnostic,
        array $details,
        array $taxMappings,
        ?string $currencyId,
        string $sourceKey,
        array $overrides
    ): array {
        $contextPrices = $row['_contextualPrices']['prices'] ?? null;
        if ($contextPrices === null && !self::isShopwareId($currencyId)) {
            throw new InvalidArgumentException('currency_id_invalid');
        }

        $product = [
            'id' => $overrides[$diagnostic['variationId']] ?? self::shopwareId($sourceKey, $diagnostic['variationId']),
            'productNumber' => $diagnostic['productNumber'],
            'name' => trim($row['name']),
            'description' => is_string($row['description'] ?? null) ? $row['description'] : null,
            'stock' => (int)($row['stock'] ?? 0),
            'active' => ($diagnostic['mainVariationActivated'] ?? false) || filter_var($row['active'] ?? false, FILTER_VALIDATE_BOOLEAN),
            'taxId' => $taxMappings[(int)$row['plentyTaxId']],
            'price' => $contextPrices ?? [self::price($row, $currencyId)],
            'parentId' => $diagnostic['parentVariationId'] !== null
                ? ($overrides[$diagnostic['parentVariationId']] ?? self::shopwareId($sourceKey, $diagnostic['parentVariationId'])) : null,
        ];
        if (is_string($row['ean'] ?? null) && trim($row['ean']) !== '') {
            $product['ean'] = trim($row['ean']);
        }
        if (isset($row['_advancedPrices']['rows'])) {
            $product['advancedPrices'] = $row['_advancedPrices']['rows'];
        }
        if ($product['parentId'] !== null) {
            $product['options'] = array_map(static fn (string $id): array => ['id' => $id], self::rowOptions($row));
            if (isset($row['_variantOptions'])) {
                $product['attributeOptions'] = true;
            }
            if (!empty($row['_variantOptions']['pending'])) {
                $product['optionProvisioning'] = $row['_variantOptions']['pending'];
            }
        }

        $copy = self::mainCopy($row, $diagnostic['variationId'], $row['productNumber'] ?? null, $sourceKey);
        if ($copy !== null) {
            $copy['options'] = array_map(static fn (string $id): array => ['id' => $id], $row['_mainCopy']['options'] ?? []);
            $copy['existingOnly'] = isset($row['_mainCopy']['override']);
            $copy['optionProvisioning'] = $row['_mainCopy']['pending'] ?? [];
            $product['mainVariationCopy'] = $copy;
        }

        return $product + $details;
    }

    public static function batch(
        array $rows,
        array $taxMappings,
        ?string $currencyId,
        ?string $sourceKey,
        array $overrides = [],
        ?array $priceStock = null,
        array $references = []
    ): array
    {
        $entries = [];
        $identifiers = [];
        $numbers = [];
        $shopwareIdCounts = [];
        $needsExisting = [];
        $details = [];
        foreach ($rows as $index => $row) {
            [$entry, $details[$index]] = self::inspect($row, $taxMappings, $priceStock, $references);
            $id = $entry['variationId'];
            $parentId = $entry['parentVariationId'];
            if ($id !== null && array_key_exists($id, $overrides) && $overrides[$id] === null) {
                $entry['excluded'] = true;
                $entry['issues'] = [];
                unset($entry['unmappedDynamicProperties'], $entry['crossSellingIssue'], $entry['seoUrlIssue'], $entry['shopwareSalesChannelIds'], $entry['mainVariationActivated'],
                    $entry['purchasePriceIssue'], $entry['optionProvisioning']);
                $entries[$index] = $entry;
                continue;
            }
            if ($parentId !== null && array_key_exists($parentId, $overrides) && $overrides[$parentId] === null) {
                $entry['issues'][] = 'parent_export_excluded';
            }
            if ($id !== null) {
                $identifiers[$id] = ($identifiers[$id] ?? 0) + 1;
                $target = $overrides[$id] ?? ($sourceKey === null ? null : self::shopwareId($sourceKey, $id));
                if ($target !== null) {
                    $entry['shopwareProductId'] = $target;
                    $copy = self::mainCopy($row, $id, $row['productNumber'] ?? null, $sourceKey);
                    if ($copy !== null) {
                        $entry['mainVariationCopy'] = $copy;
                    }
                }
            }
            foreach (self::targetNumbers($entry) as $number) {
                $numbers[$number] = ($numbers[$number] ?? 0) + 1;
            }
            foreach (self::targetIds($entry) as $targetId) {
                $shopwareIdCounts[$targetId] = ($shopwareIdCounts[$targetId] ?? 0) + 1;
            }
            $entries[$index] = $entry;
        }

        $valid = 0;
        $skipped = 0;
        $products = [];
        $parents = [];
        $variants = [];
        foreach ($entries as $index => $entry) {
            if ($entry['excluded'] ?? false) {
                ++$skipped;
                continue;
            }
            $id = $entry['variationId'];
            if (($identifiers[$id] ?? 0) > 1 || self::duplicateTarget($entry, $numbers, $shopwareIdCounts)) {
                $entries[$index]['issues'][] = 'duplicate_catalogue_entry';
            }
            if ($entries[$index]['issues'] !== []) {
                continue;
            }
            ++$valid;
            $row = $rows[$index];
            $contextPrices = $row['_contextualPrices']['prices'] ?? null;
            if ($sourceKey === null || ($currencyId === null && $contextPrices === null
                && ($priceStock === null || $priceStock['prices']))) {
                continue;
            }
            if ($priceStock !== null) {
                $product = ['id' => $entry['shopwareProductId'], 'productNumber' => $entry['productNumber']];
                if (isset($entry['mainVariationCopy'])) {
                    $product['mainVariationCopy'] = $entry['mainVariationCopy'];
                }
                if ($priceStock['stocks']) {
                    $product['stock'] = self::stockValue($row['stock'], true);
                }
                if ($priceStock['prices']) {
                    $product += $contextPrices === null
                        ? ['price' => self::price($row, $currencyId)]
                        : ['prices' => $contextPrices];
                    if (isset($row['_advancedPrices']['rows'])) {
                        $product['advancedPrices'] = $row['_advancedPrices']['rows'];
                    }
                }
                $products[] = $product;
                continue;
            }
            $product = self::prepareValidated($row, $entry, $details[$index], $taxMappings, $currencyId, $sourceKey, $overrides);
            if (isset($overrides[$id])) {
                $needsExisting[] = $product['id'];
            }
            if ($product['parentId'] === null) {
                $parents[$product['id']] = $product;
            } else {
                $variants[] = $product;
            }
        }

        foreach ($variants as $variant) {
            $parentId = $variant['parentId'];
            if (!isset($parents[$parentId])) {
                continue;
            }
            foreach ($variant['options'] as $option) {
                $optionId = $option['id'];
                $parents[$parentId]['configuratorSettings'][$optionId] = [
                    'id' => substr(hash('sha256', $parentId . ':option:' . $optionId), 0, 32),
                    'optionId' => $optionId,
                ];
            }
        }
        foreach ($parents as $id => $parent) {
            if (isset($parent['configuratorSettings'])) {
                $parents[$id]['configuratorSettings'] = array_values($parent['configuratorSettings']);
            }
        }

        return [
            'entries' => array_values($entries),
            'validCount' => $valid,
            'skippedCount' => $skipped,
            'existingProductIds' => $needsExisting,
            'products' => $priceStock === null ? array_merge(array_values($parents), $variants) : $products,
        ];
    }

    public static function shopwareId(string $connectionKey, int $variationId): string
    {
        return substr(hash('sha256', 'webwikinger-shopware-product:' . $connectionKey . ':' . $variationId), 0, 32);
    }

    public static function mainCopy(array $row, int $variationId, $number, ?string $sourceKey): ?array
    {
        if (!isset($row['_mainCopy']) || !is_string($number) || $sourceKey === null) {
            return null;
        }

        return ['id' => $row['_mainCopy']['override'] ?? substr(hash('sha256', 'webwikinger-shopware-main-copy:' . $sourceKey . ':' . $variationId), 0, 32),
            'productNumber' => trim($number)];
    }

    public static function targetNumbers(array $entry): array
    {
        $targets = [];
        foreach ([$entry['productNumber'], $entry['mainVariationCopy']['productNumber'] ?? ''] as $number) {
            if ($number !== '') {
                $targets[] = strtolower($number);
            }
        }

        return $targets;
    }

    public static function targetIds(array $entry): array
    {
        $targets = [];
        foreach ([$entry['shopwareProductId'] ?? null, $entry['mainVariationCopy']['id'] ?? null] as $id) {
            if ($id !== null) {
                $targets[] = $id;
            }
        }

        return $targets;
    }

    public static function duplicateTarget(array $entry, array $numbers, array $ids): bool
    {
        foreach (self::targetNumbers($entry) as $number) {
            if (($numbers[$number] ?? 0) > 1) {
                return true;
            }
        }
        foreach (self::targetIds($entry) as $id) {
            if (($ids[$id] ?? 0) > 1) {
                return true;
            }
        }

        return false;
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

    private static function price(array $row, string $currencyId): array
    {
        return [
            'currencyId' => $currencyId,
            'gross' => (float)$row['priceGross'],
            'net' => (float)$row['priceNet'],
            'linked' => false,
        ];
    }

    private static function stockValue($value, bool $clampNegative): ?int
    {
        if (is_float($value)) {
            if (!($value >= -2147483648 && $value <= 2147483647) || (float)(int)$value !== $value) {
                return null;
            }
            $value = (int)$value;
        } elseif (is_string($value) && preg_match('/\A(-?(?:0|[1-9][0-9]*))\.0+\z/', $value, $whole) === 1) {
            $value = $whole[1];
        }
        if (!is_int($value) && !is_string($value)) {
            return null;
        }
        $stock = filter_var($value, FILTER_VALIDATE_INT);
        if ($stock === false || $stock > 2147483647 || ($stock < 0 && !$clampNegative)) {
            return null;
        }

        return max(0, $stock);
    }

    private static function rowOptions(array $row): array
    {
        return self::options($row['_variantOptions']['options'] ?? $row['optionIds'] ?? null);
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

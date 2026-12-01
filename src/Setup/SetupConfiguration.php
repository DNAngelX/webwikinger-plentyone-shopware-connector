<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace WebwikingerShopware\Setup;

use InvalidArgumentException;
use WebwikingerShopware\Catalogue\ProductTranslationPlan;
use WebwikingerShopware\Jobs\ShipmentOrder;

final class SetupConfiguration
{
    private const MAP_TYPES = ['payment', 'shipping', 'tax', 'mediaFolder', 'customerGroup', 'price'];
    private const PRODUCT_MAP_TYPES = ['manufacturer', 'deliveryTime', 'unit', 'category', 'propertyOption', 'variantOption', 'tag'];
    private const JOBS = ['products', 'images', 'orders', 'stocks', 'prices', 'referenceData'];
    private const CATEGORY_CUSTOM_SOURCES = ['id', 'name', 'description', 'shortDescription', 'metaTitle', 'metaDescription', 'metaKeywords'];

    public static function normalize(array $input): array
    {
        $allowed = ['connectionKey', 'label', 'shopwareUrl', 'transport', 'plentyClientId', 'catalogueId',
            'channelAssignments', 'mappings', 'jobs', 'productOverrides', 'productMappingSetId', 'orderImport', 'orderStatusExports', 'orderDocumentExports', 'priceCurrencyId',
            'dynamicProperties', 'exportCrossSelling', 'exportProductVisibility', 'exportCategoryImages', 'exportCategoryOrder', 'exportShipments', 'priceContexts', 'advancedPrices',
            'purchasePriceCurrencyId', 'shopwareCategoryRootId', 'shopwareCategoryCmsPageId', 'categoryCustomFields', 'variantAttributeGroups', 'incrementalProducts',
            'translationCatalogues', 'activateMainWithActiveVariants', 'exportMainVariationCopies', 'productCopyMappingSetId', 'importOrderAddressChanges',
            'importOrderPaymentMethodChanges', 'exportAmazonPayReference', 'orderCancellationImport',
            'ignoreProductImageAvailability', 'fallbackToAllItemImages', 'exportManufacturerContacts'];
        self::assertKeys($input, $allowed);
        $transport = $input['transport'] ?? 'direct';
        if (!in_array($transport, ['direct', 'lanRelay'], true)) {
            throw new InvalidArgumentException('transport');
        }

        $configuration = [
            'connectionKey' => self::key($input['connectionKey'] ?? null, 'connectionKey'),
            'label' => self::text($input['label'] ?? null, 'label', 120),
            'shopwareUrl' => self::url($input['shopwareUrl'] ?? null, $transport),
            'transport' => $transport,
            'plentyClientId' => self::positiveInteger($input['plentyClientId'] ?? null, 'plentyClientId'),
            'catalogueId' => self::optionalReference($input['catalogueId'] ?? null, 'catalogueId'),
            'channelAssignments' => self::channelAssignments($input['channelAssignments'] ?? []),
            'mappings' => self::mappings($input['mappings'] ?? []),
            'jobs' => self::jobs($input['jobs'] ?? []),
        ];
        $overrides = self::productOverrides($input['productOverrides'] ?? []);
        if ($overrides !== []) {
            $configuration['productOverrides'] = $overrides;
        }
        foreach (['productMappingSetId', 'productCopyMappingSetId'] as $field) {
            if (array_key_exists($field, $input)) {
                if (!is_string($input[$field]) || !preg_match('/\A[0-9a-f]{64}\z/', $input[$field])) {
                    throw new InvalidArgumentException($field);
                }
                $configuration[$field] = $input[$field];
            }
        }
        $dynamic = self::dynamicProperties($input['dynamicProperties'] ?? []);
        if ($dynamic !== []) {
            $configuration['dynamicProperties'] = $dynamic;
        }
        $attributeGroups = self::variantAttributeGroups($input['variantAttributeGroups'] ?? []);
        if ($attributeGroups !== []) {
            $configuration['variantAttributeGroups'] = $attributeGroups;
        }
        $translations = self::translationCatalogues($input['translationCatalogues'] ?? []);
        if ($translations !== []) {
            $configuration['translationCatalogues'] = $translations;
        }
        foreach (['exportCrossSelling', 'exportProductVisibility', 'exportCategoryImages', 'exportCategoryOrder', 'exportShipments',
            'incrementalProducts', 'activateMainWithActiveVariants', 'exportMainVariationCopies', 'importOrderAddressChanges',
            'importOrderPaymentMethodChanges', 'exportAmazonPayReference', 'ignoreProductImageAvailability', 'fallbackToAllItemImages',
            'exportManufacturerContacts'] as $field) {
            $enabled = array_key_exists($field, $input) ? $input[$field] : false;
            if (!is_bool($enabled)) {
                throw new InvalidArgumentException($field);
            }
            if ($enabled) {
                $configuration[$field] = true;
            }
        }
        if (isset($configuration['productCopyMappingSetId']) && !($configuration['exportMainVariationCopies'] ?? false)) {
            throw new InvalidArgumentException('product_copy_mapping_requires_export');
        }
        if ($configuration['exportProductVisibility'] ?? false) {
            foreach ($configuration['channelAssignments'] as $assignment) {
                if (!self::isShopwareId($assignment['shopwareSalesChannelId'])) {
                    throw new InvalidArgumentException('channelAssignments');
                }
            }
        }
        if (array_key_exists('orderImport', $input)) {
            $configuration['orderImport'] = self::orderImport($input['orderImport']);
        }
        $orderStatusExports = self::orderStatusExports($input['orderStatusExports'] ?? []);
        if ($orderStatusExports !== []) {
            $configuration['orderStatusExports'] = $orderStatusExports;
        }
        if (array_key_exists('orderCancellationImport', $input)) {
            $configuration['orderCancellationImport'] = self::orderCancellationImport($input['orderCancellationImport']);
        }
        $documentTypes = self::arrayValue($input['orderDocumentExports'] ?? [], 'orderDocumentExports');
        foreach ($documentTypes as $type) {
            if (!in_array($type, ShipmentOrder::DOCUMENT_TYPES, true)) {
                throw new InvalidArgumentException('orderDocumentExports');
            }
        }
        if ($documentTypes !== []) {
            $configuration['orderDocumentExports'] = array_values(array_intersect(ShipmentOrder::DOCUMENT_TYPES, $documentTypes));
        }
        foreach (['priceCurrencyId', 'purchasePriceCurrencyId', 'shopwareCategoryRootId', 'shopwareCategoryCmsPageId'] as $field) {
            if (isset($input[$field])) {
                if (!self::isShopwareId($input[$field])) {
                    throw new InvalidArgumentException($field);
                }
                $configuration[$field] = $input[$field];
            }
        }
        $categoryFields = self::categoryCustomFields(array_key_exists('categoryCustomFields', $input) ? $input['categoryCustomFields'] : []);
        if ($categoryFields !== []) {
            if (!isset($configuration['shopwareCategoryRootId'])) {
                throw new InvalidArgumentException('shopwareCategoryRootId');
            }
            $configuration['categoryCustomFields'] = $categoryFields;
        }
        $contexts = self::priceContexts($input['priceContexts'] ?? [], $configuration['channelAssignments']);
        if ($contexts !== []) {
            $configuration['priceContexts'] = $contexts;
        }
        if (array_key_exists('advancedPrices', $input)) {
            $configuration['advancedPrices'] = AdvancedPriceConfiguration::normalize($input['advancedPrices']);
        }

        return $configuration;
    }

    private static function categoryCustomFields($input): array
    {
        if (!is_array($input) || count($input) > 16 || array_values($input) !== $input) {
            throw new InvalidArgumentException('categoryCustomFields');
        }
        $mappings = [];
        foreach ($input as $row) {
            $name = $row['field'] ?? null;
            $source = $row['source'] ?? null;
            if (!is_array($row) || count($row) !== 2 || !is_string($name)
                || preg_match('/\A[a-zA-Z_][a-zA-Z0-9_]{0,62}\z/', $name) !== 1 || isset($mappings[$name])
                || !in_array($source, self::CATEGORY_CUSTOM_SOURCES, true)) {
                throw new InvalidArgumentException('categoryCustomFields');
            }
            $mappings[$name] = ['field' => $name, 'source' => $source];
        }
        ksort($mappings, SORT_STRING);

        return array_values($mappings);
    }

    public static function revision(array $configuration): string
    {
        return hash('sha256', json_encode($configuration, JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES));
    }

    public static function warnings(array $configuration): array
    {
        $warnings = [];
        if (($configuration['jobs']['products'] || $configuration['jobs']['stocks'] || $configuration['jobs']['prices']
            || $configuration['jobs']['images'] || $configuration['jobs']['referenceData'])
            && $configuration['catalogueId'] === null) {
            $warnings[] = 'catalogue_required';
        }
        if ($configuration['channelAssignments'] === []) {
            $warnings[] = 'channel_assignment_required';
        }
        if (($configuration['exportProductVisibility'] ?? false) && !$configuration['jobs']['products']) {
            $warnings[] = 'product_visibility_job_required';
        }
        if (($configuration['incrementalProducts'] ?? false) && !$configuration['jobs']['products']) {
            $warnings[] = 'incremental_product_job_required';
        }
        if (($configuration['activateMainWithActiveVariants'] ?? false) && !$configuration['jobs']['products']) {
            $warnings[] = 'main_variation_activation_job_required';
        }
        if (($configuration['exportCategoryImages'] ?? false)
            && (!$configuration['jobs']['referenceData'] || !isset($configuration['shopwareCategoryRootId']))) {
            $warnings[] = 'category_image_setup_required';
        }
        if (($configuration['exportCategoryOrder'] ?? false)
            && (!$configuration['jobs']['referenceData'] || !isset($configuration['shopwareCategoryRootId']))) {
            $warnings[] = 'category_order_setup_required';
        }
        if (isset($configuration['categoryCustomFields']) && !$configuration['jobs']['referenceData']) {
            $warnings[] = 'category_custom_field_job_required';
        }
        if (($configuration['exportManufacturerContacts'] ?? false) && !$configuration['jobs']['referenceData']) {
            $warnings[] = 'manufacturer_contact_job_required';
        }
        if ($configuration['jobs']['images'] && $configuration['mappings']['mediaFolder'] === []) {
            $warnings[] = 'media_folder_mapping_required';
        }
        if ($configuration['jobs']['orders'] && !isset($configuration['orderImport'])) {
            $warnings[] = 'order_import_settings_required';
        }
        if (($configuration['exportShipments'] ?? false) && !$configuration['jobs']['orders']) {
            $warnings[] = 'shipment_order_job_required';
        }
        if (($configuration['importOrderAddressChanges'] ?? false) && !$configuration['jobs']['orders']) {
            $warnings[] = 'order_address_job_required';
        }
        if (($configuration['importOrderPaymentMethodChanges'] ?? false) && !$configuration['jobs']['orders']) {
            $warnings[] = 'order_payment_method_job_required';
        }
        if (($configuration['exportAmazonPayReference'] ?? false)
            && (!$configuration['jobs']['orders'] || !ShipmentOrder::amazonPayReferenceEnabled($configuration))) {
            $warnings[] = 'amazon_pay_reference_setup_required';
        }
        if (isset($configuration['orderStatusExports']) && !$configuration['jobs']['orders']) {
            $warnings[] = 'order_status_job_required';
        }
        if (isset($configuration['orderCancellationImport']) && !$configuration['jobs']['orders']) {
            $warnings[] = 'order_cancellation_job_required';
        }
        if (isset($configuration['orderDocumentExports']) && !$configuration['jobs']['orders']) {
            $warnings[] = 'order_document_job_required';
        }
        if (!$configuration['jobs']['orders'] && ShipmentOrder::paymentStatusEnabled($configuration)) {
            $warnings[] = 'payment_export_order_job_required';
        }
        if ($configuration['jobs']['prices'] && !isset($configuration['priceCurrencyId']) && !isset($configuration['priceContexts'])) {
            $warnings[] = 'price_currency_required';
        }

        return $warnings;
    }

    private static function url($value, string $transport): ?string
    {
        if ($value === null && $transport === 'lanRelay') {
            return null;
        }
        $value = self::text($value, 'shopwareUrl', 250);
        $url = parse_url($value);
        if (!is_array($url) || empty($url['host']) || filter_var($value, FILTER_VALIDATE_URL) === false
            || isset($url['user']) || isset($url['pass']) || isset($url['query']) || isset($url['fragment'])
            || str_contains($value, '\\')) {
            throw new InvalidArgumentException('shopwareUrl');
        }
        $scheme = strtolower($url['scheme'] ?? '');
        $host = strtolower($url['host']);
        $plainLan = $scheme === 'http' && $transport === 'lanRelay' && self::isLanAddress($host);
        if ($scheme !== 'https' && !$plainLan) {
            throw new InvalidArgumentException('shopwareUrl');
        }
        $defaultPort = $plainLan ? 80 : 443;

        return $scheme . '://' . $host
            . (isset($url['port']) && $url['port'] !== $defaultPort ? ':' . $url['port'] : '')
            . rtrim($url['path'] ?? '', '/');
    }

    private static function isLanAddress(string $address): bool
    {
        return filter_var($address, FILTER_VALIDATE_IP, FILTER_FLAG_IPV4) !== false
            && preg_match('/\A(?:10\.|192\.168\.|172\.(?:1[6-9]|2[0-9]|3[01])\.)/', $address) === 1;
    }

    private static function channelAssignments($value): array
    {
        $rows = self::arrayValue($value, 'channelAssignments');
        $assignments = [];
        $referrers = [];
        foreach ($rows as $row) {
            $row = self::arrayValue($row, 'channelAssignments');
            self::assertKeys($row, ['shopwareSalesChannelId', 'plentyReferrerId']);
            $channel = self::key($row['shopwareSalesChannelId'] ?? null, 'shopwareSalesChannelId');
            $referrer = $row['plentyReferrerId'] ?? null;
            if (!(is_int($referrer) || is_float($referrer)) || !($referrer > 0 && $referrer <= PHP_FLOAT_MAX)
                || isset($assignments[$channel]) || isset($referrers[(string)$referrer])) {
                throw new InvalidArgumentException('channelAssignments');
            }

            $assignments[$channel] = [
                'shopwareSalesChannelId' => $channel,
                'plentyReferrerId' => (float)$referrer,
            ];
            $referrers[(string)$referrer] = true;
        }

        ksort($assignments, SORT_STRING);

        return array_values($assignments);
    }

    private static function priceContexts($value, array $assignments): array
    {
        $rows = self::arrayValue($value, 'priceContexts');
        if (count($rows) > 25) {
            throw new InvalidArgumentException('priceContexts');
        }
        $channels = array_column($assignments, 'plentyReferrerId', 'shopwareSalesChannelId');
        $currencyIds = [];
        $currencyCodes = [];
        $seen = [];
        $contexts = [];
        foreach ($rows as $row) {
            $row = self::arrayValue($row, 'priceContexts');
            self::assertKeys($row, ['shopwareSalesChannelId', 'countryCode', 'currencyCode', 'shopwareCurrencyId']);
            $channel = $row['shopwareSalesChannelId'] ?? null;
            $country = $row['countryCode'] ?? null;
            $currency = $row['currencyCode'] ?? null;
            $target = $row['shopwareCurrencyId'] ?? null;
            if (!self::isShopwareId($channel) || !isset($channels[$channel]) || !self::isShopwareId($target)
                || !is_string($country) || preg_match('/\A[A-Z]{2}\z/', $country) !== 1
                || !is_string($currency) || preg_match('/\A[A-Z]{3}\z/', $currency) !== 1
                || (isset($currencyIds[$currency]) && $currencyIds[$currency] !== $target)
                || (isset($currencyCodes[$target]) && $currencyCodes[$target] !== $currency)) {
                throw new InvalidArgumentException('priceContexts');
            }
            $key = $channel . ':' . $country . ':' . $currency;
            if (isset($seen[$key])) {
                throw new InvalidArgumentException('priceContexts');
            }
            $seen[$key] = true;
            $currencyIds[$currency] = $target;
            $currencyCodes[$target] = $currency;
            $contexts[] = ['shopwareSalesChannelId' => $channel, 'countryCode' => $country,
                'currencyCode' => $currency, 'shopwareCurrencyId' => $target];
        }

        return $contexts;
    }

    private static function isShopwareId($value): bool
    {
        return is_string($value) && preg_match('/\A[a-f0-9]{32}\z/', $value) === 1;
    }

    private static function mappings($value): array
    {
        $map = self::arrayValue($value, 'mappings');
        $types = array_merge(self::MAP_TYPES, self::PRODUCT_MAP_TYPES);
        self::assertKeys($map, $types);
        $result = [];
        foreach ($types as $type) {
            $productType = in_array($type, self::PRODUCT_MAP_TYPES, true);
            $entries = [];
            foreach (self::arrayValue($map[$type] ?? [], 'mappings') as $entry) {
                $entry = self::arrayValue($entry, 'mappings');
                self::assertKeys($entry, $type === 'payment'
                    ? ['plentyId', 'shopwareId', 'importPaid', 'importCaptures', 'importRefunds', 'exportPaymentStatus', 'providerReferenceType']
                    : ['plentyId', 'shopwareId']);
                $plenty = self::key($entry['plentyId'] ?? null, 'plentyId');
                $shopware = self::key($entry['shopwareId'] ?? null, 'shopwareId');
                if ($type === 'mediaFolder' && $plenty === 'manufacturer' && !self::isShopwareId($shopware)) {
                    throw new InvalidArgumentException('manufacturer_logo_folder_invalid');
                }
                if ($productType && (filter_var($plenty, FILTER_VALIDATE_INT, ['options' => ['min_range' => 1, 'max_range' => 2147483647]]) === false
                    || preg_match('/\A[a-f0-9]{32}\z/', $shopware) !== 1)) {
                    throw new InvalidArgumentException('mappings');
                }
                if (isset($entries[$plenty])) {
                    throw new InvalidArgumentException('mappings');
                }
                $entries[$plenty] = [
                    'plentyId' => $plenty,
                    'shopwareId' => $shopware,
                ];
                if ($type === 'payment' && array_key_exists('importPaid', $entry)) {
                    if (!is_bool($entry['importPaid']) || ($entry['importPaid'] && (!self::isShopwareId($shopware)
                        || preg_match('/\A[1-9][0-9]{0,9}\z/', $plenty) !== 1 || (float)$plenty > 2147483647))) {
                        throw new InvalidArgumentException('payment_import_mapping_invalid');
                    }
                    if ($entry['importPaid']) {
                        $entries[$plenty]['importPaid'] = true;
                    }
                }
                if ($type === 'payment' && array_key_exists('importCaptures', $entry)) {
                    if (!is_bool($entry['importCaptures']) || ($entry['importCaptures'] && ($entry['importPaid'] ?? false) !== true)) {
                        throw new InvalidArgumentException('payment_import_mapping_invalid');
                    }
                    if ($entry['importCaptures']) {
                        $entries[$plenty]['importCaptures'] = true;
                    }
                }
                if ($type === 'payment' && array_key_exists('importRefunds', $entry)) {
                    if (!is_bool($entry['importRefunds']) || ($entry['importRefunds'] && !isset($entries[$plenty]['importCaptures']))) {
                        throw new InvalidArgumentException('payment_import_mapping_invalid');
                    }
                    if ($entry['importRefunds']) {
                        $entries[$plenty]['importRefunds'] = true;
                    }
                }
                if ($type === 'payment' && array_key_exists('providerReferenceType', $entry)) {
                    if (!isset($entries[$plenty]['importPaid'])
                        || !in_array($entry['providerReferenceType'], ['amazonPay', 'klarna', 'mollie', 'paypal', 'stripe'], true)) {
                        throw new InvalidArgumentException('payment_provider_reference_mapping_invalid');
                    }
                    $entries[$plenty]['providerReferenceType'] = $entry['providerReferenceType'];
                }
                if ($type === 'payment' && array_key_exists('exportPaymentStatus', $entry)) {
                    if (!is_bool($entry['exportPaymentStatus']) || ($entry['exportPaymentStatus'] && (!self::isShopwareId($shopware)
                        || preg_match('/\A[1-9][0-9]{0,9}\z/', $plenty) !== 1 || (float) $plenty > 2147483647))) {
                        throw new InvalidArgumentException('payment_export_mapping_invalid');
                    }
                    if ($entry['exportPaymentStatus']) {
                        $entries[$plenty]['exportPaymentStatus'] = true;
                    }
                }
            }
            if ($type === 'payment') {
                $imports = array_column(array_filter($entries, static fn (array $row): bool => isset($row['importPaid'])), 'shopwareId');
                $exports = array_column(array_filter($entries, static fn (array $row): bool => isset($row['exportPaymentStatus'])), 'shopwareId');
                if (array_intersect($imports, $exports) !== []) {
                    throw new InvalidArgumentException('payment_direction_conflict');
                }
            }
            ksort($entries, SORT_STRING);
            if ($entries !== [] || !$productType) {
                $result[$type] = array_values($entries);
            }
        }

        return $result;
    }

    private static function jobs($value): array
    {
        $jobs = self::arrayValue($value, 'jobs');
        self::assertKeys($jobs, self::JOBS);
        $result = [];
        foreach (self::JOBS as $job) {
            $enabled = $jobs[$job] ?? false;
            if (!is_bool($enabled)) {
                throw new InvalidArgumentException('jobs');
            }
            $result[$job] = $enabled;
        }

        return $result;
    }

    private static function translationCatalogues($value): array
    {
        $rows = self::arrayValue($value, 'translationCatalogues');
        if (count($rows) > 25) {
            throw new InvalidArgumentException('translationCatalogues');
        }
        $result = [];
        foreach ($rows as $row) {
            $row = self::arrayValue($row, 'translationCatalogues');
            self::assertKeys($row, ['shopwareLanguageId', 'catalogueId']);
            $language = $row['shopwareLanguageId'] ?? null;
            if (!ProductTranslationPlan::languageId($language) || isset($result[$language])) {
                throw new InvalidArgumentException('translationCatalogues');
            }
            $result[$language] = ['shopwareLanguageId' => $language, 'catalogueId' => self::key($row['catalogueId'] ?? null, 'translationCatalogues')];
        }
        ksort($result, SORT_STRING);

        return array_values($result);
    }

    private static function variantAttributeGroups($value): array
    {
        $rows = self::arrayValue($value, 'variantAttributeGroups');
        if (array_values($rows) !== $rows || count($rows) > 100) {
            throw new InvalidArgumentException('variantAttributeGroups');
        }
        $groups = [];
        $targets = [];
        foreach ($rows as $row) {
            $row = self::arrayValue($row, 'variantAttributeGroups');
            self::assertKeys($row, ['attributeId', 'shopwareGroupId', 'language']);
            $attributeId = $row['attributeId'] ?? null;
            $group = $row['shopwareGroupId'] ?? null;
            $language = $row['language'] ?? 'de';
            if (!is_int($attributeId) || $attributeId < 1 || $attributeId > 2147483647 || isset($groups[$attributeId])
                || !is_string($language) || preg_match('/\A[a-z]{2}\z/', $language) !== 1
                || ($group !== null && (!self::isShopwareId($group) || isset($targets[$group])))) {
                throw new InvalidArgumentException('variantAttributeGroups');
            }
            if ($group !== null) {
                $targets[$group] = true;
            }
            $groups[$attributeId] = ['attributeId' => $attributeId, 'shopwareGroupId' => $group, 'language' => $language];
        }
        ksort($groups, SORT_NUMERIC);

        return array_values($groups);
    }

    private static function dynamicProperties($value): array
    {
        $rules = self::arrayValue($value, 'dynamicProperties');
        if (count($rules) > 100) {
            throw new InvalidArgumentException('dynamicProperties');
        }
        $result = [];
        $valueCount = 0;
        foreach ($rules as $rule) {
            $rule = self::arrayValue($rule, 'dynamicProperties');
            self::assertKeys($rule, ['propertyId', 'language', 'shopwareGroupId', 'createShopwareGroup', 'values']);
            $id = self::positiveInteger($rule['propertyId'] ?? null, 'dynamicProperties');
            $language = $rule['language'] ?? 'de';
            $group = $rule['shopwareGroupId'] ?? null;
            $create = $rule['createShopwareGroup'] ?? false;
            if ($id > 2147483647 || isset($result[$id]) || !is_string($language) || preg_match('/\A[a-z]{2}\z/', $language) !== 1
                || !is_bool($create) || ($create && $group !== null)
                || ($group !== null && (!is_string($group) || preg_match('/\A[a-f0-9]{32}\z/', $group) !== 1))) {
                throw new InvalidArgumentException('dynamicProperties');
            }
            $mappings = [];
            foreach (self::arrayValue($rule['values'] ?? [], 'dynamicProperties') as $entry) {
                $entry = self::arrayValue($entry, 'dynamicProperties');
                self::assertKeys($entry, ['value', 'shopwareId']);
                $source = self::text($entry['value'] ?? null, 'dynamicProperties', 255);
                $target = $entry['shopwareId'] ?? null;
                if (++$valueCount > 1000 || isset($mappings[$source]) || !is_string($target)
                    || preg_match('/\A[a-f0-9]{32}\z/', $target) !== 1) {
                    throw new InvalidArgumentException('dynamicProperties');
                }
                $mappings[$source] = ['value' => $source, 'shopwareId' => $target];
            }
            ksort($mappings, SORT_STRING);
            $result[$id] = ['propertyId' => $id, 'language' => $language, 'shopwareGroupId' => $group,
                'values' => array_values($mappings)];
            if ($create) {
                $result[$id]['createShopwareGroup'] = true;
            }
        }
        ksort($result, SORT_NUMERIC);

        return array_values($result);
    }

    private static function productOverrides($value): array
    {
        $rows = [];
        $targets = [];
        foreach (self::arrayValue($value, 'productOverrides') as $entry) {
            $entry = self::arrayValue($entry, 'productOverrides');
            self::assertKeys($entry, ['variationId', 'shopwareId']);
            $variationId = self::positiveInteger($entry['variationId'] ?? null, 'productOverrides');
            $shopwareId = $entry['shopwareId'] ?? null;
            if (isset($rows[$variationId]) || !array_key_exists('shopwareId', $entry)
                || ($shopwareId !== null && (!is_string($shopwareId)
                    || preg_match('/\A[0-9a-f]{32}\z/', $shopwareId) !== 1 || isset($targets[$shopwareId])))) {
                throw new InvalidArgumentException('productOverrides');
            }
            if ($shopwareId !== null) {
                $targets[$shopwareId] = true;
            }
            $rows[$variationId] = ['variationId' => $variationId, 'shopwareId' => $shopwareId];
        }
        ksort($rows, SORT_NUMERIC);

        return array_values($rows);
    }

    private static function orderImport($value): array
    {
        $settings = self::arrayValue($value, 'orderImport');
        self::assertKeys($settings, ['locationId', 'warehouseId', 'statusId', 'currency']);
        $status = $settings['statusId'] ?? null;
        $currency = $settings['currency'] ?? null;
        if ((!is_int($status) && !is_float($status)) || !($status > 0 && $status <= PHP_FLOAT_MAX)
            || !is_string($currency) || preg_match('/\A[A-Z]{3}\z/', $currency) !== 1) {
            throw new InvalidArgumentException('orderImport');
        }

        return [
            'locationId' => self::positiveInteger($settings['locationId'] ?? null, 'orderImport'),
            'warehouseId' => self::positiveInteger($settings['warehouseId'] ?? null, 'orderImport'),
            'statusId' => (float) $status,
            'currency' => $currency,
        ];
    }

    private static function orderStatusExports($value): array
    {
        $mapping = self::arrayValue($value, 'orderStatusExports');
        if (array_diff(array_keys($mapping), ShipmentOrder::STATUS_ACTIONS) !== []) {
            throw new InvalidArgumentException('orderStatusExports');
        }
        foreach ($mapping as $status) {
            if ((!is_int($status) && !is_float($status)) || !($status > 0 && $status <= PHP_FLOAT_MAX)) {
                throw new InvalidArgumentException('orderStatusExports');
            }
        }
        $orderStates = array_intersect_key($mapping, ['process' => true, 'complete' => true, 'cancel' => true]);
        if (count($orderStates) !== count(array_unique($orderStates))) {
            throw new InvalidArgumentException('orderStatusExports');
        }
        ksort($mapping, SORT_STRING);

        return array_map(static fn ($status): float => (float) $status, $mapping);
    }

    private static function orderCancellationImport($value): array
    {
        $field = 'orderCancellationImport';
        $input = self::arrayValue($value, $field);
        $keys = ['maxStatusId', 'customerStatusId', 'fallbackStatusId'];
        self::assertKeys($input, $keys);
        $settings = [];
        foreach ($keys as $key) {
            $status = $input[$key] ?? null;
            if ((!is_int($status) && !is_float($status)) || !($status > 0 && $status <= PHP_FLOAT_MAX)) {
                throw new InvalidArgumentException($field);
            }
            $settings[$key] = (float) $status;
        }

        return $settings;
    }

    private static function assertKeys(array $input, array $allowed): void
    {
        if (array_diff(array_keys($input), $allowed) !== []) {
            throw new InvalidArgumentException('unexpected_field');
        }
    }

    private static function arrayValue($value, string $field): array
    {
        if (!is_array($value) || count($value) > 250) {
            throw new InvalidArgumentException($field);
        }

        return $value;
    }

    private static function key($value, string $field): string
    {
        if (!is_string($value) || !preg_match('/\A[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}\z/', $value)) {
            throw new InvalidArgumentException($field);
        }

        return $value;
    }

    private static function positiveInteger($value, string $field): int
    {
        if (!is_int($value) || $value < 1) {
            throw new InvalidArgumentException($field);
        }

        return $value;
    }

    private static function optionalReference($value, string $field): ?string
    {
        return $value === null ? null : self::key($value, $field);
    }

    private static function text($value, string $field, int $maxLength): string
    {
        if (!is_string($value) || strlen(trim($value)) < 1 || strlen(trim($value)) > $maxLength
            || preg_match('/[\x00-\x1f\x7f]/', $value)) {
            throw new InvalidArgumentException($field);
        }

        return trim($value);
    }
}

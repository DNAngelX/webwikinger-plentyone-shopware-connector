<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace WebwikingerShopware\Catalogue;

use InvalidArgumentException;
use WebwikingerShopware\Models\SetupDraft;

final class CatalogueSetupPlan
{
    public static function build(SetupDraft $draft, string $templateId, array $input): array
    {
        if (array_diff(array_keys($input), ['name', 'language', 'warehouseId', 'itemIds', 'marketIds', 'mappings', 'reviewId', 'shopwareLanguageId']) !== []) {
            throw new InvalidArgumentException('catalogue_setup_options_invalid');
        }
        $name = $input['name'] ?? $draft->configuration['label'];
        $language = $input['language'] ?? 'de';
        $warehouse = $input['warehouseId'] ?? 0;
        $targetLanguage = $input['shopwareLanguageId'] ?? null;
        if (!is_string($name) || preg_match('/\A[^\x00-\x1F]{1,120}\z/u', trim($name)) !== 1
            || !is_string($language) || preg_match('/\A[a-z]{2}\z/', $language) !== 1
            || !is_int($warehouse) || $warehouse < 0 || $warehouse > 2147483647
            || ($targetLanguage !== null && !ProductTranslationPlan::languageId($targetLanguage))) {
            throw new InvalidArgumentException('catalogue_setup_options_invalid');
        }
        $translations = $targetLanguage !== null;
        $mappings = self::defaults($language, $warehouse, $translations);
        $allowed = [];
        foreach (ProductTemplate::groups() as $group) {
            $allowed += $group['fields'];
        }
        if ($translations) {
            $allowed = array_intersect_key($allowed, ProductTranslationPlan::TEXT_FIELDS + array_fill_keys([
                'variationId', 'parentVariationId', 'productNumber', 'customSearchKeywords', 'translationCustomFields', 'seoPath', 'plentyTechnicalData',
            ], true));
        }
        $overrides = $input['mappings'] ?? [];
        if (!is_array($overrides) || count($overrides) > count($allowed)) {
            throw new InvalidArgumentException('catalogue_setup_mappings_invalid');
        }
        foreach ($overrides as $key => $sources) {
            if (!is_string($key) || !isset($allowed[$key]) || !is_array($sources) || count($sources) < 1 || count($sources) > 16
                || array_keys($sources) !== range(0, count($sources) - 1)) {
                throw new InvalidArgumentException('catalogue_setup_mappings_invalid');
            }
            $mappings[$key] = [];
            foreach ($sources as $source) {
                $mappings[$key][] = self::source($source);
            }
        }
        ksort($mappings, SORT_STRING);
        $filters = [];
        foreach (['itemIds' => 'itemHasIds', 'marketIds' => 'variationIsVisibleForAtLeastOneMarket'] as $option => $key) {
            $values = self::values($input[$option] ?? [], $option === 'marketIds');
            if ($values !== []) {
                $filters[] = ['key' => $key, 'values' => implode(',', $values)];
            }
        }
        $missing = [];
        if (!$translations && empty($draft->configuration['priceContexts'])) {
            $missing = array_values(array_diff(['priceGross', 'priceNet'], array_keys($mappings)));
        }
        $definition = ['templateId' => $templateId, 'connectionKey' => $draft->connectionKey, 'name' => trim($name),
            'filters' => $filters, 'mappings' => $mappings];
        if ($translations) {
            $definition['shopwareLanguageId'] = $targetLanguage;
        }
        $identity = self::fingerprint($definition);
        preg_match('/\A.{1,104}/us', trim($name), $prefix);
        $report = $definition + ['draftRevision' => $draft->revision, 'targetName' => $prefix[0] . ' · ' . substr($identity, 0, 12),
            'missingRequired' => $missing, 'usesContextualPrices' => !$translations && !empty($draft->configuration['priceContexts'])];

        return $report + ['reviewId' => self::fingerprint($report)];
    }

    private static function defaults(string $language, int $warehouse, bool $translations): array
    {
        $mappings = [];
        $variation = ['variationId' => 'id', 'parentVariationId' => 'mainVariationId', 'productNumber' => 'number'];
        if (!$translations) {
            $variation += ['active' => 'isActive', 'plentyTaxId' => 'vatId'];
        }
        foreach ($variation as $field => $key) {
            $mappings[$field] = [self::source(['fieldId' => 'variation-' . $key, 'type' => 'variation', 'key' => $key])];
        }
        $text = ['name' => 'name1', 'description' => 'description'];
        if ($translations) {
            $text += ['metaTitle' => 'name1', 'metaDescription' => 'metaDescription', 'keywords' => 'metaKeywords',
                'customSearchKeywords' => 'metaKeywords'];
        }
        foreach ($text as $field => $key) {
            $mappings[$field] = [self::source(['fieldId' => 'itemText-' . $key, 'type' => 'text', 'key' => $key, 'lang' => $language])];
        }
        if (!$translations) {
            $mappings['stock'] = [self::source(['fieldId' => 'stock-' . $warehouse, 'type' => 'stock', 'id' => $warehouse])];
        }

        return $mappings;
    }

    private static function source($input): array
    {
        if (!is_array($input) || array_diff(array_keys($input), ['type', 'fieldId', 'key', 'id', 'lang', 'value', 'isCombined', 'fallbackCondition']) !== []) {
            throw new InvalidArgumentException('catalogue_setup_source_invalid');
        }
        $type = $input['type'] ?? null;
        if (!is_string($type) || preg_match('/\A[a-zA-Z][a-zA-Z0-9_-]{0,63}\z/', $type) !== 1
            || (isset($input['isCombined']) && !is_bool($input['isCombined']))) {
            throw new InvalidArgumentException('catalogue_setup_source_invalid');
        }
        $value = $input['value'] ?? null;
        if ($type === 'own-value') {
            if (!is_string($value) || strlen($value) > 8192) {
                throw new InvalidArgumentException('catalogue_setup_source_invalid');
            }
        } elseif (!is_string($input['fieldId'] ?? null) || $input['fieldId'] === '' || !self::identifier($input['fieldId']) || $value !== null) {
            throw new InvalidArgumentException('catalogue_setup_source_invalid');
        }
        $source = ['isCombined' => $input['isCombined'] ?? false, 'type' => $type, 'value' => $value];
        if ($type !== 'own-value') {
            $source += ['fieldId' => $input['fieldId'], 'key' => null, 'id' => null];
        }
        foreach (['key', 'id', 'lang', 'fallbackCondition'] as $key) {
            $entry = $input[$key] ?? null;
            if ($entry === null) {
                continue;
            }
            if (($key === 'id' && is_int($entry) && $entry >= 0) || (is_string($entry) && self::identifier($entry))) {
                $source[$key] = $entry;
                continue;
            }
            throw new InvalidArgumentException('catalogue_setup_source_invalid');
        }
        ksort($source, SORT_STRING);

        return $source;
    }

    private static function identifier(string $value): bool
    {
        return preg_match('/\A[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,199}\z/', $value) === 1;
    }

    private static function values($input, bool $markets): array
    {
        if (!is_array($input) || count($input) > ($markets ? 100 : 5000)) {
            throw new InvalidArgumentException('catalogue_setup_filter_invalid');
        }
        foreach ($input as $value) {
            if ((!is_int($value) && (!$markets || !is_float($value))) || ($markets && ($value < 0 || $value > 1000000000))
                || (!$markets && $value < 1)) {
                throw new InvalidArgumentException('catalogue_setup_filter_invalid');
            }
        }
        $values = array_values(array_unique($input, SORT_NUMERIC));
        sort($values, SORT_NUMERIC);

        return $values;
    }

    private static function fingerprint(array $value): string
    {
        return hash('sha256', json_encode($value, JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES));
    }
}

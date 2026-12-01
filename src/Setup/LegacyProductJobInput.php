<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace WebwikingerShopware\Setup;

use InvalidArgumentException;
use WebwikingerShopware\Catalogue\LegacyProductCandidates;

final class LegacyProductJobInput
{
    private const FLAGS = ['includeVariantOptions', 'includeProductReferences', 'includeMainCopies', 'includeEncodedProductIds'];
    private const KINDS = ['variationIds' => 100, 'copyVariationIds' => 100, 'attributeValueIds' => 250, 'referenceIds' => 250];
    private const REFERENCE_ID = '/\A(?:(?:category|manufacturer|deliveryTime|unit|tag|propertyOption):[1-9][0-9]{0,9}|dynamicProperty:[1-9][0-9]{0,9}:[a-f0-9]{64})\z/';
    private const CODE = '/\A[a-zA-Z0-9_:.]{1,140}\z/';

    public static function selection($value): array
    {
        $market = $value['legacyMarketId'] ?? null;
        $account = $value['legacyAccountId'] ?? null;
        if (!is_array($value)
            || array_diff(array_keys($value), ['legacyMarketId', 'legacyAccountId', 'cataloguePage', 'items', ...self::FLAGS]) !== []
            || (!is_int($market) && !is_float($market)) || $market <= 0 || $market > PHP_FLOAT_MAX
            || !is_int($account) || $account < 0 || $account > 9007199254740991
            || array_key_exists('items', $value) === array_key_exists('cataloguePage', $value)) {
            throw new InvalidArgumentException('invalid_legacy_selection');
        }
        $result = ['legacyMarketId' => $market, 'legacyAccountId' => $account];
        foreach (self::FLAGS as $flag) {
            if (array_key_exists($flag, $value) && !is_bool($value[$flag])) {
                throw new InvalidArgumentException('invalid_legacy_selection');
            }
            if ($value[$flag] ?? false) {
                $result[$flag] = true;
            }
        }
        if (array_key_exists('cataloguePage', $value)) {
            $page = $value['cataloguePage'];
            if (!is_int($page) || $page < 1 || $page > 10000) {
                throw new InvalidArgumentException('invalid_legacy_catalogue_page');
            }

            return $result + ['cataloguePage' => $page];
        }

        $rows = $value['items'];
        if (!self::list($rows, 100) || $rows === []) {
            throw new InvalidArgumentException('invalid_legacy_product_selection');
        }
        $items = [];
        foreach ($rows as $row) {
            $item = $row['itemId'] ?? null;
            $variation = $row['variationId'] ?? null;
            $number = $row['productNumber'] ?? null;
            if (!is_array($row) || count($row) !== 3 || !self::positiveId($item) || !self::positiveId($variation)
                || !is_string($number) || trim($number) !== $number || $number === '' || strlen($number) > 64
                || preg_match('/[\x00-\x1f\x7f]/', $number) !== 0 || isset($items[$variation])) {
                throw new InvalidArgumentException('invalid_legacy_product_selection');
            }
            $items[$variation] = ['itemId' => $item, 'variationId' => $variation, 'productNumber' => $number];
        }

        return $result + ['items' => array_values($items)];
    }

    public static function review(array $input): array
    {
        $result = ['reviewId' => LegacySettingsInput::hash($input['reviewId'] ?? null), 'saveAsMappingSet' => $input['saveAsMappingSet'] ?? true];
        if (!is_bool($result['saveAsMappingSet'])) {
            throw new InvalidArgumentException('invalid_legacy_product_review_selection');
        }
        foreach (self::KINDS as $kind => $limit) {
            $ids = $input[$kind] ?? [];
            if (!self::list($ids, $limit)) {
                throw new InvalidArgumentException('invalid_legacy_product_review_selection');
            }
            foreach ($ids as $id) {
                self::reviewId($kind, $id);
            }
            if (count(array_unique($ids)) !== count($ids)) {
                throw new InvalidArgumentException('invalid_legacy_product_review_selection');
            }
            if ($ids !== []) {
                sort($ids, $kind === 'referenceIds' ? SORT_STRING : SORT_NUMERIC);
                $result[$kind] = $ids;
            }
        }
        if (count($result) === 2) {
            throw new InvalidArgumentException('invalid_legacy_product_review_selection');
        }

        return $result;
    }

    public static function report($value, string $key, string $revision): array
    {
        if (!is_array($value) || count($value) !== 4 || ($value['connectionKey'] ?? null) !== $key
            || ($value['revision'] ?? null) !== $revision || !self::list($value['rows'] ?? null, 3500)) {
            throw new InvalidArgumentException('legacy_product_report_invalid');
        }
        LegacySettingsInput::hash($value['reviewId'] ?? null);
        $seen = [];
        foreach ($value['rows'] as $row) {
            $kind = $row['kind'] ?? null;
            $id = $row['id'] ?? null;
            $status = $row['status'] ?? null;
            if (!is_array($row) || !is_string($kind) || !isset(self::KINDS[$kind])
                || array_diff(array_keys($row), ['kind', 'id', 'status', 'source', 'shopwareId', 'copyId', 'evidence']) !== []
                || !is_string($status) || preg_match(self::CODE, $status) !== 1) {
                throw new InvalidArgumentException('legacy_product_report_invalid');
            }
            self::reviewId($kind, $id);
            $rowId = $kind . ':' . $id;
            if (isset($seen[$rowId]) || (isset($row['source']) && (!is_string($row['source'])
                || strlen($row['source']) > 512 || preg_match('/[\x00-\x1f\x7f]/', $row['source']) !== 0))
                || (array_key_exists('evidence', $row) && $row['evidence'] !== 'encoded_product_id')) {
                throw new InvalidArgumentException('legacy_product_report_invalid');
            }
            foreach (['shopwareId', 'copyId'] as $field) {
                if (isset($row[$field])) {
                    LegacySettingsInput::hash($row[$field], 32);
                }
            }
            $seen[$rowId] = true;
        }

        return $value;
    }

    public static function eligible(array $report, array $review): bool
    {
        $eligible = [];
        foreach ($report['rows'] as $row) {
            $kind = $row['kind'];
            if (($kind === 'copyVariationIds' ? $row['status'] === 'verified_pair' : $row['status'] === 'matched')
                && isset($row['shopwareId']) && ($kind !== 'copyVariationIds' || isset($row['copyId']))) {
                $eligible[$kind][$row['id']] = true;
            }
        }
        foreach (array_keys(self::KINDS) as $kind) {
            foreach ($review[$kind] ?? [] as $id) {
                if (!isset($eligible[$kind][$id])) {
                    return false;
                }
            }
        }

        return true;
    }

    public static function error($value): string
    {
        if (!is_string($value) || preg_match(self::CODE, $value) !== 1) {
            throw new InvalidArgumentException('legacy_product_job_request_invalid');
        }

        return $value;
    }

    private static function positiveId($value): bool
    {
        return is_int($value) && LegacyProductCandidates::id($value) !== null;
    }

    private static function reviewId(string $kind, $id): void
    {
        if ($kind === 'referenceIds' ? !is_string($id) || preg_match(self::REFERENCE_ID, $id) !== 1 : !self::positiveId($id)) {
            throw new InvalidArgumentException('invalid_legacy_product_review_selection');
        }
    }

    private static function list($value, int $limit): bool
    {
        return is_array($value) && count($value) <= $limit && array_values($value) === $value;
    }
}

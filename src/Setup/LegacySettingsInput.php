<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace WebwikingerShopware\Setup;

use InvalidArgumentException;

final class LegacySettingsInput
{
    private const REPORT_KEYS = ['legacyConnectionId', 'connectionKey', 'baseRevision', 'installationId', 'records', 'manualReview', 'reviewId'];
    private const RECORD_KEYS = ['id', 'kind', 'plentyId', 'shopwareId', 'plentyClientId', 'importPaid', 'job', 'option', 'enabled', 'status',
        'context', 'priority', 'channelRecordId', 'shopwareSalesChannelId', 'countryCode', 'currencyCode', 'shopwareCurrencyId', 'tiers', 'ruleId',
        'quantityEnd', 'salesPriceId', 'listPriceId', 'settings', 'maxStatusId', 'customerStatusId', 'fallbackStatusId', 'shopwareLabel'];

    public static function scan($value): array
    {
        if ($value === null) {
            return [];
        }
        if (!is_array($value) || array_diff(array_keys($value), ['kind', 'after']) !== []
            || !in_array($value['kind'] ?? null, ['category', 'manufacturer', 'deliveryTime', 'unit'], true)
            || (array_key_exists('after', $value) && !self::cursor($value['after']))) {
            throw new InvalidArgumentException('legacy_reference_scan_invalid');
        }
        $scan = ['kind' => $value['kind']];
        if (isset($value['after'])) {
            $scan['after'] = $value['after'];
        }

        return $scan;
    }

    public static function hash($value, int $length = 64): string
    {
        if (!is_string($value) || strlen($value) !== $length || preg_match('/\A[a-f0-9]+\z/', $value) !== 1) {
            throw new InvalidArgumentException('legacy_settings_request_invalid');
        }

        return $value;
    }

    public static function sourceId($value): int
    {
        if (!is_int($value) || $value < 1 || $value > 2147483647) {
            throw new InvalidArgumentException('invalid_legacy_settings_selection');
        }

        return $value;
    }

    public static function selection($value): array
    {
        if (!is_array($value) || $value === [] || count($value) > 250 || array_values($value) !== $value) {
            throw new InvalidArgumentException('invalid_legacy_settings_review_selection');
        }
        foreach ($value as $id) {
            self::hash($id);
        }
        if (count(array_unique($value)) !== count($value)) {
            throw new InvalidArgumentException('invalid_legacy_settings_review_selection');
        }
        sort($value, SORT_STRING);

        return $value;
    }

    public static function report($value, string $key, string $revision, int $source, array $scan = []): array
    {
        $keys = $scan === [] ? self::REPORT_KEYS : [...self::REPORT_KEYS, 'shopwareReferences'];
        if (!is_array($value) || count($value) !== count($keys) || array_diff(array_keys($value), $keys) !== []
            || ($value['connectionKey'] ?? null) !== $key || ($value['baseRevision'] ?? null) !== $revision
            || ($value['legacyConnectionId'] ?? null) !== $source || !is_array($value['records'] ?? null)
            || count($value['records']) > 1500 || array_values($value['records']) !== $value['records']
            || !is_array($value['manualReview'] ?? null) || count($value['manualReview']) > 12
            || array_values($value['manualReview']) !== $value['manualReview'] || strlen(json_encode($value, JSON_THROW_ON_ERROR)) > 300000) {
            throw new InvalidArgumentException('legacy_settings_report_invalid');
        }
        self::hash($value['reviewId'] ?? null);
        self::hash($value['installationId'] ?? null, 32);
        if ($scan !== []) {
            $page = $value['shopwareReferences'] ?? null;
            if (!is_array($page) || !array_key_exists('nextCursor', $page)
                || ($page['nextCursor'] !== null && !self::cursor($page['nextCursor']))) {
                throw new InvalidArgumentException('legacy_settings_report_invalid');
            }
            unset($page['nextCursor']);
            if (self::scan($page) !== $scan) {
                throw new InvalidArgumentException('legacy_settings_report_invalid');
            }
        }
        $ids = [];
        foreach ($value['records'] as $record) {
            if (!is_array($record) || !is_string($record['kind'] ?? null) || !is_string($record['status'] ?? null)
                || !self::safeValue($record, 0)) {
                throw new InvalidArgumentException('legacy_settings_report_invalid');
            }
            $id = self::hash($record['id'] ?? null);
            if (isset($ids[$id])) {
                throw new InvalidArgumentException('legacy_settings_report_invalid');
            }
            $ids[$id] = true;
        }
        foreach ($value['manualReview'] as $manual) {
            if (!is_string($manual) || preg_match('/\A[a-z_]{1,60}\z/', $manual) !== 1) {
                throw new InvalidArgumentException('legacy_settings_report_invalid');
            }
        }

        return $value;
    }

    private static function safeValue($value, int $level): bool
    {
        if (is_string($value)) {
            return preg_match('/\A[A-Za-z0-9._-]{1,80}\z/', $value) === 1;
        }
        if (!is_array($value)) {
            return $value === null || is_bool($value) || is_int($value)
                || (is_float($value) && $value >= -PHP_FLOAT_MAX && $value <= PHP_FLOAT_MAX);
        }
        if ($level > 4 || count($value) > 100) {
            return false;
        }
        foreach ($value as $name => $item) {
            if ($name === 'shopwareLabel' && $level === 0) {
                if ($item !== null && (!is_string($item) || trim($item) === '' || strlen($item) > 255 || preg_match('/[\x00-\x1f\x7f]/', $item) !== 0)) {
                    return false;
                }
                continue;
            }
            if ((!is_int($name) && !in_array($name, self::RECORD_KEYS, true)) || !self::safeValue($item, $level + 1)) {
                return false;
            }
        }

        return true;
    }

    private static function cursor($value): bool
    {
        return is_string($value) && preg_match('/\A[0-9]0{21}[0-9]{10}\z/', $value) === 1;
    }
}

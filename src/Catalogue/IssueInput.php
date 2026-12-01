<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace WebwikingerShopware\Catalogue;

use InvalidArgumentException;

final class IssueInput
{
    public const JOBS = ['catalogue', 'price-stock', 'images'];
    public const PHASES = ['validation', 'product', 'media'];

    public static function batch(array $input, int $now): array
    {
        $runKey = $input['runKey'] ?? null;
        $page = $input['page'] ?? null;
        $segment = $input['segment'] ?? 1;
        $observedAt = $input['observedAt'] ?? null;
        $entries = $input['entries'] ?? null;
        if (!is_string($runKey) || preg_match('/\A[a-f0-9]{32}\z/', $runKey) !== 1
            || !is_int($page) || $page < 1 || $page > 10000
            || !is_int($segment) || $segment < 1 || $segment > 100
            || !is_int($observedAt) || $observedAt < $now - 86400 || $observedAt > $now + 300
            || !is_array($entries) || count($entries) > 250) {
            throw new InvalidArgumentException('invalid_issue_observations');
        }
        $subjects = [];
        $normalized = [];
        foreach ($entries as $entry) {
            if (!is_array($entry)) {
                throw new InvalidArgumentException('invalid_issue_observation');
            }
            $current = self::observation($entry);
            $subject = $current['job'] . ':' . $current['phase'] . ':' . $current['subject'];
            if (isset($subjects[$subject])) {
                throw new InvalidArgumentException('duplicate_issue_observation');
            }
            $subjects[$subject] = true;
            $normalized[] = $current;
        }

        return ['runKey' => $runKey, 'page' => $page, 'segment' => $segment, 'observedAt' => $observedAt, 'entries' => $normalized];
    }

    public static function filters(array $input): array
    {
        $values = [
            'state' => ['all', 'open', 'resolved'],
            'job' => self::JOBS,
            'phase' => self::PHASES,
            'severity' => ['warning', 'error'],
        ];
        $filters = [];
        foreach ($input as $key => $value) {
            if ($value === null || $value === '') {
                continue;
            }
            if (isset($values[$key]) && in_array($value, $values[$key], true)) {
                $filters[$key] = $value;
            } elseif (in_array($key, ['variationId', 'since', 'until'], true) && self::positiveInteger($value) !== null) {
                $filters[$key] = self::positiveInteger($value);
            } elseif ($key === 'productNumber' && self::productNumber($value)) {
                $filters[$key] = $value;
            } elseif ($key === 'reason' && self::code($value)) {
                $filters[$key] = $value;
            } else {
                throw new InvalidArgumentException('invalid_issue_filter');
            }
        }
        if (isset($filters['since'], $filters['until']) && $filters['since'] > $filters['until']) {
            throw new InvalidArgumentException('invalid_issue_filter');
        }
        ksort($filters);

        return $filters;
    }

    public static function selection(array $input): array
    {
        $filters = $input['filters'] ?? [];
        $ids = $input['ids'] ?? [];
        if (!is_array($filters) || !is_array($ids) || count($ids) > 500
            || (array_key_exists('ids', $input) ? $ids === [] : !isset($input['filters']))) {
            throw new InvalidArgumentException('invalid_issue_selection');
        }
        foreach ($ids as $id) {
            if (!is_string($id) || preg_match('/\A[a-f0-9]{64}\z/', $id) !== 1) {
                throw new InvalidArgumentException('invalid_issue_selection');
            }
        }
        $ids = array_values(array_unique($ids));
        sort($ids, SORT_STRING);

        return ['filters' => self::filters($filters), 'ids' => $ids];
    }

    private static function observation(array $entry): array
    {
        $job = $entry['job'] ?? null;
        $phase = $entry['phase'] ?? null;
        $variationId = $entry['variationId'] ?? 0;
        $number = $entry['productNumber'] ?? '';
        $shopwareId = $entry['shopwareProductId'] ?? '';
        $row = $entry['row'] ?? null;
        $errors = $entry['errors'] ?? null;
        if (!in_array($job, self::JOBS, true) || !in_array($phase, self::PHASES, true)
            || !is_int($variationId) || $variationId < 0 || !self::productNumber($number)
            || !is_string($shopwareId) || ($shopwareId !== '' && preg_match('/\A[a-f0-9]{32}\z/', $shopwareId) !== 1)
            || !is_int($row) || $row < 1 || $row > 10000 || !is_array($errors) || count($errors) > 50) {
            throw new InvalidArgumentException('invalid_issue_observation');
        }
        $normalized = [];
        foreach ($errors as $error) {
            if (!is_array($error) || !self::code($error['code'] ?? null)) {
                throw new InvalidArgumentException('invalid_issue_error');
            }
            $imageId = $error['imageId'] ?? 0;
            if (!is_int($imageId) || $imageId < 0) {
                throw new InvalidArgumentException('invalid_issue_error');
            }
            $code = $error['code'];
            $normalized[$code . ':' . $imageId] = ['code' => $code, 'imageId' => $imageId];
        }
        ksort($normalized, SORT_STRING);
        $subject = $variationId > 0 ? 'variation:' . $variationId : ($number !== '' ? 'number:' . $number : 'row:' . $row);

        return [
            'job' => $job, 'phase' => $phase, 'variationId' => $variationId,
            'productNumber' => $number, 'shopwareProductId' => $shopwareId,
            'subject' => $subject, 'errors' => array_values($normalized),
        ];
    }

    private static function positiveInteger($value): ?int
    {
        if (!is_int($value) && !is_string($value)) {
            return null;
        }
        $integer = filter_var($value, FILTER_VALIDATE_INT);

        return $integer !== false && $integer > 0 ? $integer : null;
    }

    private static function code($value): bool
    {
        return is_string($value) && preg_match('/\A[a-zA-Z0-9_:.]{1,140}\z/', $value) === 1;
    }

    private static function productNumber($value): bool
    {
        return is_string($value) && strlen($value) <= 64 && preg_match('/[\x00-\x1f]/', $value) === 0;
    }
}

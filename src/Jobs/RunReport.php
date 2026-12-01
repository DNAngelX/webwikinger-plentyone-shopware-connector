<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace WebwikingerShopware\Jobs;

use InvalidArgumentException;

final class RunReport
{
    private const COUNTS = ['scanned', 'valid', 'confirmed', 'failed', 'imagesWaiting', 'imagesConfirmed', 'imagesFailed'];
    private const ORDER_FAILURE_LIMIT = 25;

    public static function normalize(array $input): array
    {
        $job = $input['job'] ?? 'catalogue';
        if (!in_array($job, AutomationSchedule::JOBS, true)) {
            throw new InvalidArgumentException('run_job_invalid');
        }
        $runKey = $input['runKey'] ?? null;
        if (!is_string($runKey) || preg_match('/\A[0-9a-f]{32}\z/', $runKey) !== 1) {
            throw new InvalidArgumentException('run_key_invalid');
        }
        $startedAt = $input['startedAt'] ?? null;
        $finishedAt = $input['finishedAt'] ?? null;
        if (!is_int($startedAt) || !is_int($finishedAt) || $startedAt < 1 || $finishedAt < $startedAt
            || $finishedAt - $startedAt > 86400) {
            throw new InvalidArgumentException('run_duration_invalid');
        }
        $inputCounts = $input['counts'] ?? null;
        if (!is_array($inputCounts)) {
            throw new InvalidArgumentException('run_count_invalid');
        }
        $counts = [];
        foreach (self::COUNTS as $key) {
            $count = $inputCounts[$key] ?? null;
            if (!is_int($count) || $count < 0 || $count > 2147483647) {
                throw new InvalidArgumentException('run_count_invalid');
            }
            $counts[$key] = $count;
        }
        $skipped = $inputCounts['skipped'] ?? 0;
        if (!is_int($skipped) || $skipped < 0 || $counts['valid'] + $skipped > $counts['scanned']
            || $counts['confirmed'] + $counts['failed'] !== $counts['valid']) {
            throw new InvalidArgumentException('run_count_inconsistent');
        }
        if ($skipped > 0) {
            $counts['skipped'] = $skipped;
        }
        $detached = $inputCounts['imagesDetached'] ?? 0;
        if (!is_int($detached) || $detached < 0 || $detached > 2147483647 || ($job === 'price-stock' && $detached > 0)) {
            throw new InvalidArgumentException('run_count_invalid');
        }
        if ($detached > 0) {
            $counts['imagesDetached'] = $detached;
        }
        if ($job === 'price-stock' || $job === 'translations') {
            $unchanged = $inputCounts['unchanged'] ?? null;
            if (!is_int($unchanged) || $unchanged < 0 || $unchanged > $counts['confirmed']
                || $counts['imagesWaiting'] !== 0 || $counts['imagesConfirmed'] !== 0 || $counts['imagesFailed'] !== 0) {
                throw new InvalidArgumentException('run_count_inconsistent');
            }
            $counts['unchanged'] = $unchanged;
        }
        $failed = $counts['scanned'] - $counts['valid'] - $skipped + $counts['failed'] + $counts['imagesFailed'];
        $successful = $counts['confirmed'] + $counts['imagesConfirmed'] + $detached;
        $interruption = $input['interruption'] ?? null;
        if ($interruption !== null && (!is_string($interruption)
            || preg_match('/\A[a-zA-Z0-9_:.]{1,140}\z/', $interruption) !== 1)) {
            throw new InvalidArgumentException('run_interruption_invalid');
        }
        $status = 'completed';
        if ($interruption !== null) {
            $status = 'interrupted';
        } elseif ($counts['scanned'] === $skipped) {
            $status = 'no_work';
        } elseif ($failed > 0) {
            $status = $successful > 0 ? 'partial' : 'failed';
        }

        $report = [
            'runKey' => $runKey,
            'startedAt' => $startedAt,
            'finishedAt' => $finishedAt,
            'status' => $status,
            'counts' => $counts,
        ];
        if ($interruption !== null) {
            $report['interruption'] = $interruption;
        }
        if ($job !== 'catalogue') {
            $report['job'] = $job;
        }
        if (array_key_exists('catalogueIssueSummary', $input)) {
            if (!in_array($job, ['catalogue', 'images', 'price-stock'], true)) {
                throw new InvalidArgumentException('run_catalogue_issues_invalid');
            }
            $report['catalogueIssueSummary'] = self::catalogueIssueSummary($input['catalogueIssueSummary']);
        }
        if (array_key_exists('catalogueSync', $input)) {
            $sync = $input['catalogueSync'];
            $installation = $sync['installationId'] ?? null;
            $fingerprint = $sync['catalogueFingerprint'] ?? null;
            $updatedSince = $sync['updatedSince'] ?? null;
            if ($job !== 'catalogue' || isset($input['retryId']) || !is_array($sync)
                || !is_string($installation) || preg_match('/\A[0-9a-f]{32}\z/', $installation) !== 1
                || !is_string($fingerprint) || preg_match('/\A[0-9a-f]{64}\z/', $fingerprint) !== 1
                || !array_key_exists('updatedSince', $sync)
                || ($updatedSince !== null && (!is_int($updatedSince) || $updatedSince < 1 || $updatedSince >= $startedAt))) {
                throw new InvalidArgumentException('run_catalogue_sync_invalid');
            }
            $report['catalogueSync'] = ['installationId' => $installation, 'catalogueFingerprint' => $fingerprint,
                'updatedSince' => $updatedSince];
        }
        if (array_key_exists('orderFailures', $input)) {
            if ($job !== 'orders') {
                throw new InvalidArgumentException('run_order_failures_invalid');
            }
            $failures = self::orderFailures($input['orderFailures'], $counts['failed']);
            if ($failures !== []) {
                $report['orderFailures'] = $failures;
            }
        }
        if (array_key_exists('referenceFailures', $input)) {
            if ($job !== 'reference-data') {
                throw new InvalidArgumentException('run_reference_failures_invalid');
            }
            $failures = self::referenceFailures($input['referenceFailures'], $counts['failed']);
            if ($failures !== []) {
                $report['referenceFailures'] = $failures;
            }
        }
        if (array_key_exists('translationFailures', $input)) {
            if ($job !== 'translations') {
                throw new InvalidArgumentException('run_translation_failures_invalid');
            }
            $failures = self::translationFailures($input['translationFailures'], $failed);
            if ($failures !== []) {
                $report['translationFailures'] = $failures;
            }
        }
        $retryId = $input['retryId'] ?? null;
        if ($retryId !== null) {
            if (!is_string($retryId) || preg_match('/\A[a-f0-9]{64}\z/', $retryId) !== 1) {
                throw new InvalidArgumentException('retry_id_invalid');
            }
            $report['retryId'] = $retryId;
        }
        $automationId = $input['automationId'] ?? null;
        if ($automationId !== null) {
            if (!is_string($automationId) || preg_match('/\A[a-f0-9]{64}\z/', $automationId) !== 1) {
                throw new InvalidArgumentException('automation_run_invalid');
            }
            $report['automationId'] = $automationId;
        }

        return $report;
    }

    public static function diagnosis(array $report): array
    {
        $job = $report['job'] ?? 'catalogue';
        $counts = $report['counts'] ?? null;
        if (!is_array($counts) || !in_array($job, ['catalogue', 'images', 'price-stock'], true)) {
            return [];
        }
        $signals = [];
        $interruption = $report['interruption'] ?? null;
        $skipped = $counts['skipped'] ?? 0;
        $invalid = $counts['scanned'] - $counts['valid'] - $skipped;
        if ($interruption !== null) {
            $signals[] = ['code' => 'interrupted', 'reason' => $interruption];
        } elseif ($counts['scanned'] === 0) {
            $signals[] = ['code' => isset($report['catalogueSync']['updatedSince']) ? 'no_changed_rows' : 'no_source_rows'];
        } elseif ($counts['scanned'] === $skipped && $counts['imagesWaiting'] === 0) {
            $signals[] = ['code' => 'all_rows_skipped', 'count' => $skipped];
        }
        if ($invalid > 0) {
            $signals[] = ['code' => 'invalid_rows', 'count' => $invalid];
        }
        foreach (['failed' => 'product_transfer_failed', 'imagesWaiting' => 'images_waiting_for_product',
            'imagesFailed' => 'image_transfer_failed'] as $field => $code) {
            if ($counts[$field] > 0) {
                $signals[] = ['code' => $code, 'count' => $counts[$field]];
            }
        }
        if ($job === 'price-stock' && $interruption === null && $counts['scanned'] > 0 && $counts['confirmed'] > 0
            && $invalid === 0 && $counts['failed'] === 0 && ($counts['unchanged'] ?? 0) === $counts['confirmed']) {
            $signals[] = ['code' => 'prices_and_stock_current', 'count' => $counts['unchanged']];
        }

        return $signals;
    }

    private static function catalogueIssueSummary($input): array
    {
        $entries = $input['entries'] ?? null;
        $otherCount = $input['otherCount'] ?? null;
        if (!is_array($input) || !is_array($entries) || $entries === [] || count($entries) > 20 || array_values($entries) !== $entries
            || !is_int($otherCount) || $otherCount < 0 || $otherCount > 2147483647) {
            throw new InvalidArgumentException('run_catalogue_issues_invalid');
        }
        $seen = [];
        foreach ($entries as $entry) {
            $phase = $entry['phase'] ?? null;
            $code = $entry['code'] ?? null;
            $count = $entry['count'] ?? null;
            if (!in_array($phase, ['validation', 'product', 'media'], true) || !is_string($code)
                || preg_match('/\A[a-zA-Z0-9_:.]{1,140}\z/', $code) !== 1
                || !is_int($count) || $count < 1 || $count > 2147483647 || isset($seen[$phase . ':' . $code])) {
                throw new InvalidArgumentException('run_catalogue_issues_invalid');
            }
            $seen[$phase . ':' . $code] = ['phase' => $phase, 'code' => $code, 'count' => $count];
        }

        return ['entries' => array_values($seen), 'otherCount' => $otherCount];
    }

    private static function orderFailures($value, int $failedCount): array
    {
        if (!is_array($value) || array_values($value) !== $value || count($value) > min($failedCount, self::ORDER_FAILURE_LIMIT)) {
            throw new InvalidArgumentException('run_order_failures_invalid');
        }
        $failures = [];
        foreach ($value as $failure) {
            if (!is_array($failure)) {
                throw new InvalidArgumentException('run_order_failures_invalid');
            }
            $orderId = $failure['orderId'] ?? null;
            $code = $failure['code'] ?? null;
            if (!is_string($orderId) || preg_match('/\A[0-9a-f]{32}\z/', $orderId) !== 1 || isset($failures[$orderId])
                || !is_string($code) || preg_match('/\A[a-zA-Z0-9_:.]{1,140}\z/', $code) !== 1) {
                throw new InvalidArgumentException('run_order_failures_invalid');
            }
            $failures[$orderId] = ['orderId' => $orderId, 'code' => $code];
        }

        return array_values($failures);
    }

    private static function referenceFailures($value, int $failedCount): array
    {
        if (!is_array($value) || array_values($value) !== $value || count($value) > min($failedCount, self::ORDER_FAILURE_LIMIT)) {
            throw new InvalidArgumentException('run_reference_failures_invalid');
        }
        $failures = [];
        foreach ($value as $failure) {
            $kind = $failure['kind'] ?? null;
            $id = $failure['plentyId'] ?? null;
            $code = $failure['code'] ?? null;
            if (!in_array($kind, ['manufacturer', 'deliveryTime', 'unit', 'tag', 'category'], true) || !is_int($id) || $id < 1
                || !is_string($code) || preg_match('/\A[a-zA-Z0-9_:.]{1,140}\z/', $code) !== 1
                || isset($failures[$kind . ':' . $id])) {
                throw new InvalidArgumentException('run_reference_failures_invalid');
            }
            $failures[$kind . ':' . $id] = ['kind' => $kind, 'plentyId' => $id, 'code' => $code];
        }

        return array_values($failures);
    }

    private static function translationFailures($value, int $failedCount): array
    {
        if (!is_array($value) || array_values($value) !== $value || count($value) > min($failedCount, self::ORDER_FAILURE_LIMIT)) {
            throw new InvalidArgumentException('run_translation_failures_invalid');
        }
        $failures = [];
        foreach ($value as $failure) {
            $language = $failure['shopwareLanguageId'] ?? null;
            $id = $failure['variationId'] ?? null;
            $code = $failure['code'] ?? null;
            if (!is_string($language) || preg_match('/\A[a-f0-9]{32}\z/', $language) !== 1
                || ($id !== null && (!is_int($id) || $id < 1))
                || !is_string($code) || preg_match('/\A[a-zA-Z0-9_:.]{1,140}\z/', $code) !== 1) {
                throw new InvalidArgumentException('run_translation_failures_invalid');
            }
            $failures[] = ['shopwareLanguageId' => $language, 'variationId' => $id, 'code' => $code];
        }
        return $failures;
    }
}

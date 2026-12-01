<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace WebwikingerShopware\Jobs;

use InvalidArgumentException;

final class RunReport
{
    private const COUNTS = ['scanned', 'valid', 'confirmed', 'failed', 'imagesWaiting', 'imagesConfirmed', 'imagesFailed'];

    public static function normalize(array $input): array
    {
        $key = $input['runKey'] ?? null;
        if (!is_string($key) || preg_match('/\A[0-9a-f]{32}\z/', $key) !== 1) {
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
            if (!is_int($count) || $count < 0 || $count > 50000) {
                throw new InvalidArgumentException('run_count_invalid');
            }
            $counts[$key] = $count;
        }
        if ($counts['scanned'] > 25 || $counts['valid'] > $counts['scanned']
            || $counts['confirmed'] + $counts['failed'] !== $counts['valid']) {
            throw new InvalidArgumentException('run_count_inconsistent');
        }
        $failed = $counts['scanned'] - $counts['valid'] + $counts['failed'] + $counts['imagesFailed'];
        $successful = $counts['confirmed'] + $counts['imagesConfirmed'];
        $status = 'completed';
        if ($counts['scanned'] === 0) {
            $status = 'no_work';
        } elseif ($failed > 0) {
            $status = $successful > 0 ? 'partial' : 'failed';
        }

        return [
            'runKey' => $key,
            'startedAt' => $startedAt,
            'finishedAt' => $finishedAt,
            'status' => $status,
            'counts' => $counts,
        ];
    }
}

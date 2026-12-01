<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace WebwikingerShopware\Jobs;

use InvalidArgumentException;

final class AutomationInput
{
    public static function settings(array $body): array
    {
        $job = self::job($body);
        $interval = $body['intervalMinutes'] ?? null;
        if (!array_key_exists('intervalMinutes', $body)
            || ($interval !== null && (!is_int($interval) || $interval < 1 || $interval > 10080))) {
            throw new InvalidArgumentException('automation_interval_invalid');
        }

        return ['job' => $job, 'version' => self::version($body), 'intervalMinutes' => $interval];
    }

    public static function start(array $body): array
    {
        return ['job' => self::job($body), 'version' => self::version($body), 'requestKey' => self::key($body, 'requestKey')];
    }

    public static function key(array $body, string $field): string
    {
        $key = $body[$field] ?? null;
        if (!is_string($key) || preg_match('/\A[a-f0-9]{32}\z/', $key) !== 1) {
            throw new InvalidArgumentException('automation_key_invalid');
        }

        return $key;
    }

    public static function claimId(array $body): string
    {
        $id = $body['id'] ?? null;
        if (!is_string($id) || preg_match('/\A[a-f0-9]{64}\z/', $id) !== 1) {
            throw new InvalidArgumentException('automation_run_invalid');
        }

        return $id;
    }

    public static function result(array $body): array
    {
        $status = $body['status'] ?? null;
        $error = $body['error'] ?? null;
        $runId = $body['runId'] ?? null;
        $confirmed = $body['confirmed'] ?? null;
        if (!in_array($status, ['completed', 'no_work', 'partial', 'failed', 'interrupted'], true)
            || !is_int($confirmed) || $confirmed < 0 || $confirmed > 2147483647
            || ($runId !== null && (!is_string($runId) || preg_match('/\A[a-f0-9]{64}\z/', $runId) !== 1))
            || ($error !== null && (!is_string($error) || preg_match('/\A[a-zA-Z0-9_:.]{1,140}\z/', $error) !== 1))) {
            throw new InvalidArgumentException('automation_result_invalid');
        }

        return ['status' => $status, 'runId' => $runId, 'error' => $error, 'confirmed' => $confirmed];
    }

    private static function job(array $body): string
    {
        $job = $body['job'] ?? null;
        if (!in_array($job, AutomationSchedule::JOBS, true)) {
            throw new InvalidArgumentException('automation_job_invalid');
        }

        return $job;
    }

    private static function version(array $body): ?string
    {
        $version = $body['expectedVersion'] ?? null;
        if (!array_key_exists('expectedVersion', $body)
            || ($version !== null && (!is_string($version) || preg_match('/\A[a-f0-9]{64}\z/', $version) !== 1))) {
            throw new InvalidArgumentException('automation_version_invalid');
        }

        return $version;
    }
}

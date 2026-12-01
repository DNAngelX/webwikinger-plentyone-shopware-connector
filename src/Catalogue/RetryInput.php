<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace WebwikingerShopware\Catalogue;

use InvalidArgumentException;

final class RetryInput
{
    public const MAX_VARIATIONS = 25;

    public static function issueIds(array $input): array
    {
        $ids = $input['issueIds'] ?? null;
        if (!is_array($ids) || count($ids) < 1 || count($ids) > self::MAX_VARIATIONS) {
            throw new InvalidArgumentException('retry_selection_invalid');
        }
        foreach ($ids as $id) {
            if (!is_string($id) || preg_match('/\A[a-f0-9]{64}\z/', $id) !== 1) {
                throw new InvalidArgumentException('retry_selection_invalid');
            }
        }
        $ids = array_values(array_unique($ids));
        sort($ids, SORT_STRING);

        return $ids;
    }

    public static function variationIds(string $list): array
    {
        $ids = explode(',', $list);
        if (count($ids) > self::MAX_VARIATIONS) {
            throw new InvalidArgumentException('retry_variations_invalid');
        }
        $parsed = [];
        foreach ($ids as $id) {
            $number = filter_var($id, FILTER_VALIDATE_INT);
            if (preg_match('/\A[1-9][0-9]{0,15}\z/', $id) !== 1 || $number === false || $number > 9007199254740991) {
                throw new InvalidArgumentException('retry_variations_invalid');
            }
            $parsed[$number] = $number;
        }

        return array_values($parsed);
    }

    public static function key(array $input, string $field): string
    {
        $key = $input[$field] ?? null;
        if (!is_string($key) || preg_match('/\A[a-f0-9]{32}\z/', $key) !== 1) {
            throw new InvalidArgumentException('retry_key_invalid');
        }

        return $key;
    }

    public static function result(array $input, array $variationIds): array
    {
        $runId = $input['runId'] ?? null;
        $interruption = $input['interruption'] ?? null;
        $outcomes = $input['outcomes'] ?? null;
        if (($runId !== null && (!is_string($runId) || preg_match('/\A[a-f0-9]{64}\z/', $runId) !== 1))
            || ($interruption !== null && !self::code($interruption))
            || !is_array($outcomes) || count($outcomes) > count($variationIds)
            || ($interruption === null && ($runId === null || count($outcomes) !== count($variationIds)))) {
            throw new InvalidArgumentException('retry_result_invalid');
        }
        $rows = [];
        $confirmed = 0;
        foreach ($outcomes as $row) {
            $id = $row['variationId'] ?? null;
            $status = $row['status'] ?? null;
            $code = $row['code'] ?? null;
            if (!in_array($id, $variationIds, true) || isset($rows[$id])
                || !in_array($status, ['confirmed', 'failed', 'waiting', 'excluded', 'missing'], true)
                || ($status === 'failed' ? !self::code($code) : $code !== null)) {
                throw new InvalidArgumentException('retry_outcome_invalid');
            }
            $rows[$id] = ['variationId' => $id, 'status' => $status];
            if ($code !== null) {
                $rows[$id]['code'] = $code;
            }
            if ($status === 'confirmed') {
                ++$confirmed;
            }
        }
        ksort($rows, SORT_NUMERIC);
        $status = $interruption !== null ? 'interrupted'
            : ($confirmed === count($variationIds) ? 'succeeded' : ($confirmed > 0 ? 'partial' : 'failed'));

        return ['status' => $status, 'runId' => $runId, 'interruption' => $interruption, 'outcomes' => array_values($rows)];
    }

    private static function code($value): bool
    {
        return is_string($value) && preg_match('/\A[a-zA-Z0-9_:.]{1,140}\z/', $value) === 1;
    }
}

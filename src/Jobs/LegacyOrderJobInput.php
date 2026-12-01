<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace WebwikingerShopware\Jobs;

use InvalidArgumentException;

final class LegacyOrderJobInput
{
    public static function hex($value, int $length): string
    {
        if (!is_string($value) || strlen($value) !== $length || preg_match('/\A[a-f0-9]+\z/', $value) !== 1) {
            throw new InvalidArgumentException('order_legacy_job_request_invalid');
        }

        return $value;
    }

    public static function ids($value): array
    {
        if (!is_array($value) || $value === [] || count($value) > 100 || array_values($value) !== $value) {
            throw new InvalidArgumentException('order_legacy_selection_invalid');
        }
        foreach ($value as $id) {
            self::hex($id, 32);
        }
        if (count(array_unique($value)) !== count($value)) {
            throw new InvalidArgumentException('order_legacy_selection_invalid');
        }

        return $value;
    }

    public static function entries($value, array $ids, string $action): array
    {
        if (!is_array($value) || count($value) !== count($ids) || array_values($value) !== $value) {
            throw new InvalidArgumentException('order_legacy_job_result_invalid');
        }
        $statuses = $action === 'preview' ? ['verified', 'already_referenced', 'blocked'] : ['migrated', 'blocked'];
        $result = [];
        foreach ($value as $index => $row) {
            $status = $row['status'] ?? null;
            if (!is_array($row) || ($row['orderId'] ?? null) !== $ids[$index] || !in_array($status, $statuses, true)) {
                throw new InvalidArgumentException('order_legacy_job_result_invalid');
            }
            $entry = ['orderId' => $row['orderId'], 'status' => $status];
            if ($status === 'blocked') {
                $entry['issue'] = self::error($row['issue'] ?? null);
            } else {
                $number = $row['orderNumber'] ?? null;
                $currency = $row['currency'] ?? null;
                $gross = $row['grossMinor'] ?? null;
                if (!ShipmentOrder::validId($row['plentyOrderId'] ?? null)
                    || !is_string($number) || strlen($number) > 120 || $number === '' || trim($number) !== $number
                    || preg_match('/[\x00-\x1f\x7f]/', $number) !== 0 || !is_string($currency)
                    || preg_match('/\A[A-Z]{3}\z/', $currency) !== 1
                    || !is_int($gross) || $gross < -9007199254740991 || $gross > 9007199254740991) {
                    throw new InvalidArgumentException('order_legacy_job_result_invalid');
                }
                $entry += ['orderNumber' => $number, 'plentyOrderId' => $row['plentyOrderId'], 'currency' => $currency, 'grossMinor' => $gross];
            }
            $result[] = $entry;
        }

        return $result;
    }

    public static function error($value): string
    {
        if (!is_string($value) || preg_match('/\A[a-zA-Z0-9_:.]{1,140}\z/', $value) !== 1) {
            throw new InvalidArgumentException('order_legacy_job_result_invalid');
        }

        return $value;
    }
}

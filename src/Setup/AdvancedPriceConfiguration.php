<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace WebwikingerShopware\Setup;

use InvalidArgumentException;

final class AdvancedPriceConfiguration
{
    public static function normalize($input): array
    {
        if (!is_array($input) || array_values($input) !== $input || count($input) > 100) {
            throw new InvalidArgumentException('advancedPrices');
        }
        $tiers = [];
        $codes = [];
        $ids = [];
        foreach ($input as $row) {
            if (!is_array($row) || array_diff(array_keys($row), [
                'ruleId', 'quantityEnd', 'salesPriceId', 'listPriceId', 'currencyCode', 'shopwareCurrencyId',
            ]) !== [] || !array_key_exists('quantityEnd', $row)) {
                throw new InvalidArgumentException('advancedPrices');
            }
            $rule = $row['ruleId'] ?? null;
            $currency = $row['shopwareCurrencyId'] ?? null;
            $code = $row['currencyCode'] ?? null;
            $end = $row['quantityEnd'];
            $price = $row['salesPriceId'] ?? null;
            $list = $row['listPriceId'] ?? null;
            if (!self::uuid($rule) || !self::uuid($currency) || !is_string($code) || preg_match('/\A[A-Z]{3}\z/', $code) !== 1
                || ($end !== null && !self::positiveInt($end, 2147483646)) || !self::positiveInt($price, 2147483647)
                || ($list !== null && !self::positiveInt($list, 2147483647))
                || (isset($codes[$currency]) && $codes[$currency] !== $code) || (isset($ids[$code]) && $ids[$code] !== $currency)) {
                throw new InvalidArgumentException('advancedPrices');
            }
            $tier = $end ?? 2147483647;
            if (isset($tiers[$rule][$tier][$currency])) {
                throw new InvalidArgumentException('advancedPrices');
            }
            $tiers[$rule][$tier][$currency] = ['ruleId' => $rule, 'quantityEnd' => $end, 'currencyCode' => $code,
                'shopwareCurrencyId' => $currency, 'salesPriceId' => $price, 'listPriceId' => $list];
            $codes[$currency] = $code;
            $ids[$code] = $currency;
        }
        ksort($tiers, SORT_STRING);
        $result = [];
        foreach ($tiers as $rule) {
            ksort($rule, SORT_NUMERIC);
            foreach ($rule as $prices) {
                ksort($prices, SORT_STRING);
                foreach ($prices as $row) {
                    $result[] = $row;
                }
            }
        }

        return $result;
    }

    private static function uuid($value): bool
    {
        return is_string($value) && preg_match('/\A[a-f0-9]{32}\z/', $value) === 1;
    }

    private static function positiveInt($value, int $max): bool
    {
        return is_int($value) && $value > 0 && $value <= $max;
    }
}

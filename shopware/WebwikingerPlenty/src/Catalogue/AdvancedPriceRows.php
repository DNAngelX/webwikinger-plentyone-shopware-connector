<?php
// SPDX-License-Identifier: GPL-3.0-only

declare(strict_types=1);

namespace Webwikinger\Plenty\Catalogue;

use InvalidArgumentException;
use Shopware\Core\Framework\Uuid\Uuid;

final class AdvancedPriceRows
{
    public static function normalize(mixed $rows): array
    {
        if (!is_array($rows) || !array_is_list($rows) || count($rows) > 100) {
            throw new InvalidArgumentException('advanced_price_input_invalid');
        }
        $grouped = [];
        foreach ($rows as $row) {
            $rule = $row['ruleId'] ?? null;
            $start = $row['quantityStart'] ?? null;
            $end = $row['quantityEnd'] ?? null;
            if (!is_array($row) || !self::uuid($rule) || !self::quantity($start) || !array_key_exists('quantityEnd', $row)
                || ($end !== null && (!self::quantity($end) || $end < $start)) || isset($grouped[$rule][$start])) {
                throw new InvalidArgumentException('advanced_price_input_invalid');
            }
            $grouped[$rule][$start] = ['ruleId' => $rule, 'quantityStart' => $start, 'quantityEnd' => $end,
                'price' => self::prices($row['price'] ?? null)];
        }
        ksort($grouped, SORT_STRING);
        $normalized = [];
        foreach ($grouped as $tiers) {
            ksort($tiers, SORT_NUMERIC);
            $last = 0;
            foreach ($tiers as $row) {
                if ($row['quantityStart'] <= $last) {
                    throw new InvalidArgumentException('advanced_price_input_invalid');
                }
                $last = $row['quantityEnd'] ?? 2147483647;
                $normalized[] = $row;
            }
        }

        return $normalized;
    }

    public static function prices(mixed $input): array
    {
        if (!is_array($input) || $input === [] || count($input) > 100) {
            throw new InvalidArgumentException('advanced_price_input_invalid');
        }
        $prices = [];
        foreach ($input as $price) {
            $currency = $price['currencyId'] ?? null;
            if (!self::uuid($currency) || isset($prices[$currency])) {
                throw new InvalidArgumentException('advanced_price_input_invalid');
            }
            $row = ['currencyId' => $currency] + self::amounts($price);
            foreach (['listPrice', 'regulationPrice'] as $name) {
                if (isset($price[$name])) {
                    $row[$name] = self::amounts($price[$name]);
                }
            }
            $prices[$currency] = $row;
        }
        ksort($prices, SORT_STRING);

        return array_values($prices);
    }

    private static function amounts(mixed $value): array
    {
        $gross = $value['gross'] ?? null;
        $net = $value['net'] ?? null;
        $linked = $value['linked'] ?? null;
        if ((!is_float($gross) && !is_int($gross)) || !is_finite($gross) || $gross < 0
            || (!is_float($net) && !is_int($net)) || !is_finite($net) || $net < 0 || !is_bool($linked)) {
            throw new InvalidArgumentException('advanced_price_input_invalid');
        }

        return ['gross' => (float)$gross, 'net' => (float)$net, 'linked' => $linked];
    }

    private static function uuid(mixed $value): bool
    {
        return is_string($value) && Uuid::isValid($value) && strtolower($value) === $value;
    }

    private static function quantity(mixed $value): bool
    {
        return is_int($value) && $value >= 1 && $value <= 2147483647;
    }
}

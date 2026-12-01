<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace WebwikingerShopware\Catalogue;

use Plenty\Plugin\Http\Request;
use WebwikingerShopware\Setup\CoreAccountApi;

class ProductVisibilitySource
{
    public function __construct(private CoreAccountApi $api)
    {
    }

    public function enrich(Request $request, array $rows, array $assignments, array $overrides, ?array $targets = null, string $field = '_visibilityChannels'): array
    {
        $positions = [];
        foreach ($rows as $index => $row) {
            $id = filter_var($row['variationId'] ?? null, FILTER_VALIDATE_INT);
            if ($id !== false && $id > 0 && ($targets === null || isset($targets[$id]))
                && !(array_key_exists($id, $overrides) && $overrides[$id] === null)) {
                $positions[$id][] = $index;
            }
        }
        foreach (array_chunk(array_keys($positions), 50) as $ids) {
            $response = $this->api->variationMarkets($request, $ids);
            $data = $response['data'] ?? null;
            $channels = is_array($data) ? self::plan($ids, $data, $assignments) : [];
            foreach ($ids as $id) {
                foreach ($positions[$id] as $index) {
                    // Null means the market list was unavailable. An empty list is an explicit removal.
                    $rows[$index][$field] = $channels[$id] ?? null;
                }
            }
        }

        return $rows;
    }

    public static function plan(array $ids, array $data, array $assignments): array
    {
        if (!is_array($data['entries'] ?? null) || ($data['isLastPage'] ?? null) !== true) {
            return [];
        }
        $plans = [];
        foreach ($data['entries'] as $entry) {
            $id = $entry['id'] ?? null;
            if (!in_array($id, $ids, true) || array_key_exists($id, $plans)) {
                return [];
            }
            $markets = $entry['markets'] ?? null;
            $plans[$id] = is_array($markets) ? self::channels($markets, $assignments) : null;
        }

        return $plans;
    }

    private static function channels(array $markets, array $assignments): ?array
    {
        $ids = [];
        foreach ($markets as $market) {
            $id = $market['marketId'] ?? null;
            if (!is_numeric($id) || (float) $id < 0 || (float) $id > PHP_FLOAT_MAX) {
                return null;
            }
            $ids[] = (float) $id;
        }
        $channels = [];
        foreach ($assignments as $assignment) {
            if (in_array((float) $assignment['plentyReferrerId'], $ids, true)) {
                $channels[] = $assignment['shopwareSalesChannelId'];
            }
        }
        sort($channels, SORT_STRING);

        return $channels;
    }
}

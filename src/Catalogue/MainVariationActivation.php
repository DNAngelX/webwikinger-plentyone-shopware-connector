<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace WebwikingerShopware\Catalogue;

use Plenty\Plugin\Http\Request;
use WebwikingerShopware\Setup\CoreAccountApi;

final class MainVariationActivation
{
    public function __construct(private CoreAccountApi $api)
    {
    }

    public function enrich(Request $request, array $rows, array $overrides, ?array $targets = null): array
    {
        $positions = [];
        foreach ($rows as $index => $row) {
            $id = filter_var($row['variationId'] ?? null, FILTER_VALIDATE_INT);
            $parent = $row['parentVariationId'] ?? null;
            if ($id === false || $id < 1 || ($targets !== null && !isset($targets[$id]))
                || (array_key_exists($id, $overrides) && $overrides[$id] === null)
                || filter_var($row['active'] ?? false, FILTER_VALIDATE_BOOLEAN)
                || (!in_array($parent, [null, '', 0, '0'], true) && filter_var($parent, FILTER_VALIDATE_INT) !== $id)) {
                continue;
            }
            $positions[$id][] = $index;
        }
        foreach (array_chunk(array_keys($positions), 50) as $ids) {
            $response = $this->api->mainVariationsWithActiveChildren($request, $ids);
            $matches = self::matches($ids, $response['data'] ?? null);
            foreach ($ids as $id) {
                foreach ($positions[$id] as $index) {
                    if ($matches === null) {
                        $rows[$index]['_mainActivationUnavailable'] = true;
                    } elseif (isset($matches[$id])) {
                        $rows[$index]['_activateMainVariation'] = true;
                    }
                }
            }
        }

        return $rows;
    }

    public static function matches(array $ids, $data): ?array
    {
        if (!is_array($data['entries'] ?? null) || ($data['isLastPage'] ?? null) !== true) {
            return null;
        }
        $matches = [];
        foreach ($data['entries'] as $entry) {
            $id = $entry['id'] ?? null;
            if (!in_array($id, $ids, true) || isset($matches[$id]) || ($entry['base']['isMain'] ?? null) !== true) {
                return null;
            }
            $matches[$id] = true;
        }

        return $matches;
    }
}

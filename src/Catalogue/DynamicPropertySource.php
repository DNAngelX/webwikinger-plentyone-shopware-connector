<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace WebwikingerShopware\Catalogue;

use InvalidArgumentException;
use Plenty\Plugin\Http\Request;
use WebwikingerShopware\Setup\CoreAccountApi;

class DynamicPropertySource
{
    private CoreAccountApi $api;

    public function __construct(CoreAccountApi $api)
    {
        $this->api = $api;
    }

    public function enrich(Request $request, array $rows, array $rules, ?array $targets = null): array
    {
        if ($rules === []) {
            return $rows;
        }
        $propertyIds = array_keys($rules);
        $includeNames = in_array(true, array_column($rules, 'createShopwareGroup'), true);
        $positions = [];
        foreach ($rows as $index => $row) {
            $id = filter_var($row['variationId'] ?? null, FILTER_VALIDATE_INT);
            if ($id !== false && $id > 0 && ($targets === null || isset($targets[$id]))) {
                $positions[$id][] = $index;
                $rows[$index]['_dynamicPropertyRows'] = [];
            }
        }
        foreach (array_chunk(array_keys($positions), 25) as $ids) {
            $relations = $this->relations($request, $ids, $propertyIds, $includeNames);
            foreach ($relations as $id => $items) {
                foreach ($positions[$id] as $index) {
                    $rows[$index]['_dynamicPropertyRows'] = $items;
                }
            }
        }

        return $rows;
    }

    private function relations(Request $request, array $ids, array $propertyIds, bool $includeNames): array
    {
        $found = [];
        $page = 1;
        do {
            $data = $this->api->variationPropertyValues($request, $ids, $propertyIds, $page, $includeNames)['data'] ?? [];
            if (!is_array($data['entries'] ?? null) || (int)($data['page'] ?? 0) !== $page
                || !is_bool($data['isLastPage'] ?? null)) {
                throw new InvalidArgumentException('dynamic_property_data_unavailable');
            }
            foreach ($data['entries'] as $entry) {
                $id = filter_var($entry['targetId'] ?? null, FILTER_VALIDATE_INT);
                $property = filter_var($entry['propertyId'] ?? null, FILTER_VALIDATE_INT);
                if (!in_array($id, $ids, true) || !in_array($property, $propertyIds, true) || ($entry['type'] ?? null) !== 'item') {
                    throw new InvalidArgumentException('dynamic_property_data_unavailable');
                }
                $found[$id][] = $entry;
            }
            ++$page;
        } while (!$data['isLastPage'] && $page <= 20);
        if (!$data['isLastPage']) {
            throw new InvalidArgumentException('dynamic_property_data_unavailable');
        }

        return $found;
    }
}

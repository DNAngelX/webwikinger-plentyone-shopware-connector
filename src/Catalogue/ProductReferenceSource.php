<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace WebwikingerShopware\Catalogue;

use Plenty\Modules\Item\Availability\Contracts\AvailabilityRepositoryContract;
use Plenty\Modules\Item\Manufacturer\Contracts\ManufacturerRepositoryContract;
use Plenty\Modules\Item\Unit\Contracts\UnitRepositoryContract;
use Plenty\Plugin\Http\Request;
use Throwable;
use WebwikingerShopware\Setup\CoreAccountApi;

class ProductReferenceSource
{
    private const FIELDS = ['manufacturer' => 'plentyManufacturerId', 'unit' => 'plentyUnitId',
        'deliveryTime' => 'plentyAvailabilityId', 'tag' => 'plentyTagIds', 'category' => 'plentyCategoryIds'];

    public function __construct(
        private CoreAccountApi $api,
        private AvailabilityRepositoryContract $availabilities,
        private ManufacturerRepositoryContract $manufacturers,
        private UnitRepositoryContract $units,
        private CategoryReferenceSource $categories
    ) {
    }

    public function plan(Request $request, array $rows, string $sourceKey, array $references, array $overrides,
        array $configuration, ?array $targets = null): array
    {
        $used = self::used($rows, $references, $overrides, $targets);
        $entries = [];
        $root = $configuration['shopwareCategoryRootId'] ?? null;
        if ($root !== null && $used['category'] !== []) {
            $categories = $this->categories->plan($used['category'], $references['category'] ?? [],
                $root, $configuration['plentyClientId'], $sourceKey, $configuration['shopwareCategoryCmsPageId'] ?? null,
                $configuration['exportCategoryImages'] ?? false, $configuration['exportCategoryOrder'] ?? false,
                $configuration['categoryCustomFields'] ?? []);
            $entries = $categories['entries'];
            $references['category'] = $categories['references'];
        }
        unset($used['category']);
        $availability = [];
        if ($used['deliveryTime'] !== []) {
            foreach ($this->availabilities->all() as $row) {
                $availability[$row->id] = ['id' => $row->id, 'names' => $row->names, 'averageDays' => $row->averageDays];
            }
        }
        $tags = $used['tag'] === [] ? [] : array_column($this->api->tags($request, '')['data'] ?? [], null, 'id');
        foreach ($used as $kind => $ids) {
            foreach ($ids as $id) {
                try {
                    $source = match ($kind) {
                        'deliveryTime' => $availability[$id] ?? [],
                        'tag' => $tags[$id] ?? [],
                        'manufacturer' => $this->manufacturers->findById($id)?->toArray() ?? [],
                        'unit' => $this->unit($id),
                    };
                } catch (Throwable $exception) {
                    $source = [];
                }
                $target = self::shopwareId($sourceKey, $kind, $id);
                $entry = ['kind' => $kind, 'plentyId' => $id, 'shopwareId' => $target];
                $fields = ($source['id'] ?? null) === $id ? self::fields($kind, $source) : null;
                if ($fields === null) {
                    $entries[] = $entry + ['issue' => 'reference_source_unavailable'];
                    continue;
                }
                $references[$kind][$id] = $target;
                $entries[] = $entry + $fields;
            }
        }

        return ['entries' => $entries, 'references' => $references];
    }

    private function unit(int $id): array
    {
        $unit = $this->units->findById($id);

        return $unit === null ? [] : ['id' => $unit->id, 'unitOfMeasurement' => $unit->unitOfMeasurement, 'names' => $unit->names];
    }

    public static function used(array $rows, array $references, array $overrides, ?array $targets): array
    {
        $used = array_fill_keys(array_keys(self::FIELDS), []);
        foreach ($rows as $row) {
            $id = filter_var($row['variationId'] ?? null, FILTER_VALIDATE_INT);
            $parent = filter_var($row['parentVariationId'] ?? null, FILTER_VALIDATE_INT);
            if ($id === false || $id <= 0 || ($targets !== null && !isset($targets[$id]))
                || (array_key_exists($id, $overrides) && $overrides[$id] === null)
                || ($parent !== false && array_key_exists($parent, $overrides) && $overrides[$parent] === null)) {
                continue;
            }
            foreach (self::FIELDS as $kind => $field) {
                $raw = $row[$field] ?? null;
                $ids = in_array($kind, ['category', 'tag'], true) ? ProductLinks::ids($raw) : ProductLinks::ids([$raw]);
                foreach ($ids ?? [] as $reference) {
                    if (!isset($references[$kind][$reference])) {
                        $used[$kind][$reference] = true;
                    }
                }
            }
        }
        foreach ($used as $kind => $ids) {
            $used[$kind] = array_keys($ids);
            sort($used[$kind], SORT_NUMERIC);
        }

        return $used;
    }

    public static function shopwareId(string $sourceKey, string $kind, int $id): string
    {
        return substr(hash('sha256', $sourceKey . ':reference:' . $kind . ':' . $id), 0, 32);
    }

    public static function fields(string $kind, array $source): ?array
    {
        $names = [];
        if ($kind === 'unit' || $kind === 'deliveryTime') {
            foreach ($source['names'] ?? [] as $row) {
                $lang = is_array($row) ? ($row['lang'] ?? null) : ($row->lang ?? null);
                $name = self::text(is_array($row) ? ($row['name'] ?? null) : ($row->name ?? null), 255);
                if ($name !== null && is_string($lang) && preg_match('/\A[a-z]{2}\z/', $lang) === 1) {
                    $names[$lang] = $name;
                }
            }
            ksort($names, SORT_STRING);
        }
        $name = match ($kind) {
            'manufacturer' => self::text($source['name'] ?? null, 255),
            'tag' => self::text($source['tagName'] ?? null, 255),
            default => $names['de'] ?? $names['en'] ?? (array_values($names)[0] ?? null),
        };
        if ($name === null) {
            return null;
        }
        $translations = [];
        foreach ($names as $language => $translated) {
            $translations[] = ['language' => $language, 'name' => $translated];
        }
        $fields = [];
        if ($kind === 'unit') {
            $code = self::text($source['unitOfMeasurement'] ?? null, 255);
            if ($code === null) {
                return null;
            }
            $fields['shortCode'] = $code;
        } elseif ($kind === 'deliveryTime') {
            $days = filter_var($source['averageDays'] ?? null, FILTER_VALIDATE_INT, ['options' => ['min_range' => 0, 'max_range' => 2147483647]]);
            if ($days === false) {
                return null;
            }
            $fields = ['min' => $days, 'max' => $days, 'unit' => 'day'];
        } elseif ($kind === 'manufacturer') {
            $link = self::text($source['url'] ?? null, 255);
            $url = $link === null ? false : parse_url($link);
            $fields = ['description' => self::text($source['comment'] ?? null, 16000),
                'link' => is_array($url) && in_array(strtolower($url['scheme'] ?? ''), ['http', 'https'], true)
                    && !empty($url['host']) && !isset($url['user']) && !isset($url['pass']) ? $link : null];
        }

        return ['name' => $name, 'translations' => $translations] + ($fields === [] ? [] : ['fields' => $fields]);
    }

    private static function text($value, int $limit): ?string
    {
        if (!is_string($value)) {
            return null;
        }
        $value = trim($value);

        return $value !== '' && strlen($value) <= $limit && preg_match('/[\x00\x7f]/', $value) === 0 ? $value : null;
    }
}

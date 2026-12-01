<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace WebwikingerShopware\Catalogue;

use Plenty\Modules\Category\Contracts\CategoryRepositoryContract;
use Throwable;

class CategoryReferenceSource
{
    public function __construct(private CategoryRepositoryContract $categories)
    {
    }

    public function plan(array $ids, array $manual, string $root, int $clientId, string $sourceKey, ?string $cmsPageId, bool $images, bool $order,
        array $customFields = []): array
    {
        $entries = [];
        $references = $manual;
        $sources = [];
        foreach ($ids as $id) {
            $branch = [];
            $cursor = $id;
            while ($cursor !== null && !isset($references[$cursor])) {
                if (isset($branch[$cursor]) || count($branch) >= 32) {
                    break;
                }
                if (!array_key_exists($cursor, $sources)) {
                    $sources[$cursor] = $this->source($cursor, $clientId, $customFields);
                }
                if ($sources[$cursor] === null) {
                    break;
                }
                $branch[$cursor] = $sources[$cursor];
                $cursor = $branch[$cursor]['parent'];
            }
            if ($cursor !== null && !isset($references[$cursor])) {
                $entries[$id] = self::identity($sourceKey, $id) + ['issue' => 'reference_source_unavailable'];
                continue;
            }

            $parentId = $cursor === null ? $root : $references[$cursor];
            foreach (array_reverse($branch, true) as $sourceId => $source) {
                $entry = self::identity($sourceKey, $sourceId);
                $fields = ['parentId' => $parentId] + ($cmsPageId === null ? [] : ['cmsPageId' => $cmsPageId]);
                $entries[$sourceId] = $entry + ['name' => $source['name'], 'translations' => $source['translations'], 'fields' => $fields];
                if ($images) {
                    $entries[$sourceId]['image'] = $source['image'];
                }
                if ($order) {
                    $entries[$sourceId]['position'] = $source['position'];
                }
                $parentId = $entry['shopwareId'];
                $references[$sourceId] = $parentId;
            }
        }

        return ['entries' => array_values($entries), 'references' => $references];
    }

    private function source(int $id, int $clientId, array $customFields): ?array
    {
        try {
            foreach ($this->categories->search($id, 1, 1, ['details'], ['type' => 'item'])->getResult() as $row) {
                if ($row->id !== $id || $row->type !== 'item') {
                    continue;
                }
                $translations = [];
                $images = [];
                $positions = [];
                foreach ($row->details as $detail) {
                    $name = trim($detail->name ?? '');
                    if ($detail->plentyId === $clientId && preg_match('/\A[a-z]{2}\z/', $detail->lang ?? '') === 1
                        && $name !== '' && strlen($name) <= 255 && preg_match('/[\x00\x7f]/', $name) === 0) {
                        $content = self::content($detail);
                        $translations[$detail->lang] = ['language' => $detail->lang, 'name' => $name] + $content;
                        if ($customFields !== []) {
                            $mapped = self::customFields($customFields, $id, $name, $content, $detail);
                            if ($mapped === null) {
                                return null;
                            }
                            $translations[$detail->lang]['customFields'] = $mapped;
                        }
                        $position = filter_var($detail->position ?? null, FILTER_VALIDATE_INT,
                            ['options' => ['min_range' => -2147483648, 'max_range' => 2147483647]]);
                        if ($position !== false) {
                            $positions[$detail->lang] = $position;
                        }
                        $image = self::image($detail->imagePath ?? null, $detail->image ?? null, $detail->previewUrl ?? null);
                        if ($image !== null) {
                            $images[$detail->lang] = $image;
                        }
                    }
                }
                if ($translations === []) {
                    return null;
                }
                ksort($translations, SORT_STRING);
                ksort($images, SORT_STRING);
                ksort($positions, SORT_STRING);
                $primary = $translations['de'] ?? $translations['en'] ?? array_values($translations)[0];
                $parent = filter_var($row->parentCategoryId, FILTER_VALIDATE_INT);
                if ($row->parentCategoryId !== null && ($parent === false || $parent < 1)) {
                    return null;
                }

                $availableImages = array_filter($images, fn ($image) => isset($image['path']));
                $selectedImages = $availableImages === [] ? $images : $availableImages;

                return ['parent' => $row->parentCategoryId === null ? null : $parent,
                    'name' => $primary['name'], 'translations' => array_values($translations),
                    'position' => $positions['de'] ?? $positions['en'] ?? (array_values($positions)[0] ?? null),
                    'image' => $selectedImages['de'] ?? $selectedImages['en'] ?? (array_values($selectedImages)[0] ?? null)];
            }
        } catch (Throwable $exception) {
            return null;
        }

        return null;
    }

    private static function image($path, $imageId, $previewUrl): ?array
    {
        if ($path === null || $path === '') {
            return empty($imageId) ? null : ['issue' => 'category_image_source_missing'];
        }
        if (!is_string($path) || strlen($path) > 1024) {
            return ['issue' => 'category_image_source_invalid'];
        }
        $segments = [];
        foreach (explode('/', ltrim($path, '/')) as $raw) {
            $segment = rawurldecode($raw);
            if ($segment === '' || $segment === '.' || $segment === '..' || trim($segment) !== $segment
                || preg_match('/%[0-9a-f]{2}/i', $segment) === 1
                || str_contains($segment, '/') || str_contains($segment, '\\') || preg_match('/[\x00-\x1f\x7f]/', $segment) === 1) {
                return ['issue' => 'category_image_source_invalid'];
            }
            $segments[] = $segment;
        }
        $preview = is_string($previewUrl) ? parse_url($previewUrl) : false;
        $host = is_array($preview) ? ($preview['host'] ?? '') : '';
        $image = ['path' => implode('/', $segments)];
        if (is_array($preview) && in_array(strtolower($preview['scheme'] ?? ''), ['http', 'https'], true)
            && !isset($preview['user']) && !isset($preview['pass']) && !isset($preview['port'])
            && preg_match('/\A[a-z0-9][a-z0-9.-]{0,252}\z/i', $host) === 1) {
            $image['origin'] = 'https://' . strtolower($host);
        }

        return $image;
    }

    private static function content($detail): array
    {
        $fields = [];
        $values = ['description' => $detail->description ?? null, 'metaTitle' => $detail->metaTitle ?? null,
            'metaDescription' => $detail->metaDescription ?? null, 'keywords' => $detail->metaKeywords ?? null];
        foreach ($values as $field => $value) {
            $limit = $field === 'description' ? 65535 : 4096;
            if ($value === null || (is_string($value) && strlen($value) <= $limit && preg_match('/[\x00\x7f]/', $value) === 0)) {
                $fields[$field] = $value === null || trim($value) === '' ? null : trim($value);
            }
        }

        return $fields;
    }

    private static function customFields(array $mappings, int $id, string $name, array $content, $detail): ?array
    {
        $values = [];
        $localized = ['description' => 'description', 'metaTitle' => 'metaTitle', 'metaDescription' => 'metaDescription', 'metaKeywords' => 'keywords'];
        foreach ($mappings as ['field' => $field, 'source' => $source]) {
            if (isset($localized[$source]) && !array_key_exists($localized[$source], $content)) {
                return null;
            }
            $value = match ($source) {
                'id' => $id,
                'name' => $name,
                'shortDescription' => $detail->shortDescription ?? null,
                default => $content[$localized[$source]],
            };
            if ($value !== null && !is_int($value)) {
                if (!is_string($value) || strlen($value) > 65535 || preg_match('/[\x00\x7f]/', $value) !== 0) {
                    return null;
                }
                $value = trim($value);
            }
            $values[$field] = $value === '' ? null : $value;
        }

        return $values;
    }

    private static function identity(string $sourceKey, int $id): array
    {
        return ['kind' => 'category', 'plentyId' => $id,
            'shopwareId' => ProductReferenceSource::shopwareId($sourceKey, 'category', $id)];
    }
}

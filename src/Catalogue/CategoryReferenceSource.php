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

    public function plan(array $ids, array $manual, string $root, int $clientId, string $sourceKey, ?string $cmsPageId): array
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
                    $sources[$cursor] = $this->source($cursor, $clientId);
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
                $parentId = $entry['shopwareId'];
                $references[$sourceId] = $parentId;
            }
        }

        return ['entries' => array_values($entries), 'references' => $references];
    }

    private function source(int $id, int $clientId): ?array
    {
        try {
            foreach ($this->categories->search($id, 1, 1, ['details'], ['type' => 'item'])->getResult() as $row) {
                if ($row->id !== $id || $row->type !== 'item') {
                    continue;
                }
                $translations = [];
                foreach ($row->details as $detail) {
                    $name = trim($detail->name ?? '');
                    if ($detail->plentyId === $clientId && preg_match('/\A[a-z]{2}\z/', $detail->lang ?? '') === 1
                        && $name !== '' && strlen($name) <= 255 && preg_match('/[\x00\x7f]/', $name) === 0) {
                        $translations[$detail->lang] = ['language' => $detail->lang, 'name' => $name] + self::content($detail);
                    }
                }
                if ($translations === []) {
                    return null;
                }
                ksort($translations, SORT_STRING);
                $primary = $translations['de'] ?? $translations['en'] ?? array_values($translations)[0];
                $parent = filter_var($row->parentCategoryId, FILTER_VALIDATE_INT);
                if ($row->parentCategoryId !== null && ($parent === false || $parent < 1)) {
                    return null;
                }

                return ['parent' => $row->parentCategoryId === null ? null : $parent,
                    'name' => $primary['name'], 'translations' => array_values($translations)];
            }
        } catch (Throwable $exception) {
            return null;
        }

        return null;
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

    private static function identity(string $sourceKey, int $id): array
    {
        return ['kind' => 'category', 'plentyId' => $id,
            'shopwareId' => ProductReferenceSource::shopwareId($sourceKey, 'category', $id)];
    }
}

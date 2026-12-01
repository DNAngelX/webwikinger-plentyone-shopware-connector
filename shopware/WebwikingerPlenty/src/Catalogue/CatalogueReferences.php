<?php
// SPDX-License-Identifier: GPL-3.0-only

declare(strict_types=1);

namespace Webwikinger\Plenty\Catalogue;

use Doctrine\DBAL\ArrayParameterType;
use Doctrine\DBAL\Connection;
use Doctrine\DBAL\ParameterType;
use RuntimeException;
use Shopware\Core\Defaults;
use Shopware\Core\Framework\Context;
use Shopware\Core\Framework\DataAbstractionLayer\DefinitionInstanceRegistry;
use Shopware\Core\Framework\DataAbstractionLayer\Entity;
use Shopware\Core\Framework\DataAbstractionLayer\Search\Criteria;
use Shopware\Core\Framework\Util\HtmlSanitizer;
use Shopware\Core\Framework\Uuid\Uuid;

final class CatalogueReferences
{
    private const ENTITIES = ['manufacturer' => 'product_manufacturer', 'unit' => 'unit', 'deliveryTime' => 'delivery_time',
        'tag' => 'tag', 'category' => 'category'];
    private const CATEGORY_LOCALIZED = ['name' => true, 'description' => true, 'metaTitle' => true, 'metaDescription' => true,
        'keywords' => true, 'customFields' => true];
    private const LEGACY_REFERENCE_ENTITIES = ['category' => 'category', 'manufacturer' => 'product_manufacturer',
        'deliveryTime' => 'delivery_time', 'unit' => 'unit'];
    private const LEGACY_REFERENCE_PAGE_SIZE = 50;

    public function __construct(
        private readonly Connection $database,
        private readonly DefinitionInstanceRegistry $definitions,
        private readonly HtmlSanitizer $sanitizer
    ) {
    }

    public function apply(string $kind, string $id, string $scope, array $fields, Context $context): array
    {
        return $this->database->transactional(function () use ($kind, $id, $scope, $fields, $context): array {
            $binaryId = Uuid::fromHexToBytes($id);
            $owner = $this->database->fetchOne(
                'SELECT LOWER(HEX(scope)) FROM webwikinger_plenty_catalogue_reference WHERE kind = ? AND target_id = ? FOR UPDATE',
                [$kind, $binaryId], [ParameterType::STRING, ParameterType::BINARY]
            );
            if ($owner !== false && $owner !== $scope) {
                return ['error' => 'catalogue_reference_scope_conflict'];
            }
            $repository = $this->definitions->getRepository(self::ENTITIES[$kind]);
            $criteria = new Criteria([$id]);
            $current = $repository->search($criteria, $context)->first();
            if ($owner === false && $current !== null) {
                return ['error' => 'catalogue_reference_manual_conflict'];
            }
            $expected = $fields;
            if ($kind === 'manufacturer') {
                $expected = $this->normalizedManufacturer($fields);
                if ($expected === null) {
                    return ['error' => 'catalogue_manufacturer_contact_field_invalid'];
                }
            }
            if ($kind === 'category') {
                $parentId = $fields['parentId'];
                $parent = $repository->search(new Criteria([$parentId]), $context)->first();
                if ($parent === null || $parentId === $id || str_contains($parent->get('path') ?? '', '|' . $id . '|')) {
                    return ['error' => 'catalogue_category_parent_invalid'];
                }
                if (isset($fields['cmsPageId'])) {
                    $layout = $this->definitions->getRepository('cms_page')->search(new Criteria([$fields['cmsPageId']]), $context)->first();
                    if ($layout === null || !in_array($layout->get('type'), ['page', 'product_list'], true)) {
                        return ['error' => 'catalogue_category_layout_invalid'];
                    }
                }
                $expected['translations'][Defaults::LANGUAGE_SYSTEM] = array_intersect_key($fields, self::CATEGORY_LOCALIZED);
                $expected = array_diff_key($expected, self::CATEGORY_LOCALIZED);
                $fieldTypes = $this->categoryFieldTypes($expected['translations']);
                foreach ($expected['translations'] as $language => $translation) {
                    if (isset($translation['customFields'])) {
                        $custom = $this->normalizeCategoryCustomFields($translation['customFields'], $fieldTypes);
                        if ($custom === null) {
                            return ['error' => 'catalogue_category_custom_field_invalid'];
                        }
                        $translation['customFields'] = $custom;
                        if ($language === Defaults::LANGUAGE_SYSTEM) {
                            $fields['customFields'] = $custom;
                        } else {
                            $fields['translations'][$language]['customFields'] = $custom;
                        }
                    }
                    $expected['translations'][$language] = $this->normalizedCategoryTranslation($translation);
                }
            }
            $changed = $current === null || !$this->matches($kind, $binaryId, $current, $expected);
            if ($changed) {
                $defaults = $kind === 'category' && $current === null ? ['active' => true, 'type' => 'page'] : [];
                $repository->upsert([['id' => $id] + $fields + $defaults], $context);
                $confirmed = $repository->search($criteria, $context)->first();
                if ($confirmed === null || !$this->matches($kind, $binaryId, $confirmed, $expected)) {
                    throw new RuntimeException('catalogue_reference_unconfirmed');
                }
            }
            if ($owner === false) {
                $this->database->insert('webwikinger_plenty_catalogue_reference',
                    ['kind' => $kind, 'target_id' => $binaryId, 'scope' => hex2bin($scope)],
                    [ParameterType::STRING, ParameterType::BINARY, ParameterType::BINARY]);
            }

            return ['kind' => $kind, 'id' => $id, 'scope' => $scope, 'changed' => $changed];
        });
    }

    public function manufacturerLogo(string $id, string $scope, ?string $mediaId, Context $context): array
    {
        return $this->database->transactional(function () use ($id, $scope, $mediaId, $context): array {
            $binaryId = Uuid::fromHexToBytes($id);
            $owner = $this->database->fetchOne(
                "SELECT LOWER(HEX(scope)) FROM webwikinger_plenty_catalogue_reference WHERE kind = 'manufacturer' AND target_id = ? FOR UPDATE",
                [$binaryId], [ParameterType::BINARY]
            );
            if ($owner !== $scope) {
                return ['error' => 'catalogue_reference_scope_conflict'];
            }
            $current = $this->database->fetchAssociative(
                'SELECT LOWER(HEX(media_id)) AS mediaId FROM product_manufacturer WHERE id = ? AND version_id = ? FOR UPDATE',
                [$binaryId, Uuid::fromHexToBytes(Defaults::LIVE_VERSION)], [ParameterType::BINARY, ParameterType::BINARY]
            );
            if ($current === false) {
                return ['error' => 'catalogue_manufacturer_missing'];
            }
            if ($mediaId === null || $current['mediaId'] !== null) {
                return ['id' => $id, 'scope' => $scope, 'mediaId' => $current['mediaId'], 'changed' => false];
            }

            $media = $this->definitions->getRepository('media')->search(new Criteria([$mediaId]), $context)->first();
            if ($media === null || $media->get('private') || $media->get('fileName') !== 'ww-manufacturer-' . $mediaId
                || !in_array($media->get('mimeType'), ['image/jpeg', 'image/png', 'image/webp', 'image/gif'], true)) {
                return ['error' => 'catalogue_manufacturer_logo_media_invalid'];
            }
            $manufacturers = $this->definitions->getRepository('product_manufacturer');
            $manufacturers->update([['id' => $id, 'mediaId' => $mediaId]], $context);
            $confirmed = $manufacturers->search(new Criteria([$id]), $context)->first();
            if ($confirmed === null || $confirmed->get('mediaId') !== $mediaId) {
                throw new RuntimeException('catalogue_manufacturer_logo_unconfirmed');
            }

            return ['id' => $id, 'scope' => $scope, 'mediaId' => $mediaId, 'changed' => true];
        });
    }

    public function legacyReferencePage(string $kind, ?string $after): array
    {
        $table = self::LEGACY_REFERENCE_ENTITIES[$kind];
        $ranges = [];
        $parameters = [];
        for ($prefix = 0; $prefix <= 9; $prefix++) {
            $part = $prefix . str_repeat('0', 21);
            $ranges[] = 'id BETWEEN ? AND ?';
            $parameters[] = Uuid::fromHexToBytes($part . '0000000001');
            $parameters[] = Uuid::fromHexToBytes($part . '2147483647');
        }
        $where = '(' . implode(' OR ', $ranges) . ") AND CAST(HEX(id) AS CHAR) REGEXP '^[0-9]0{21}[0-9]{10}$'";
        if ($kind === 'category' || $kind === 'manufacturer') {
            $where .= ' AND version_id = ?';
            $parameters[] = Uuid::fromHexToBytes(Defaults::LIVE_VERSION);
        }
        if ($after !== null) {
            $where .= ' AND id > ?';
            $parameters[] = Uuid::fromHexToBytes($after);
        }
        $rows = $this->database->fetchFirstColumn(
            'SELECT LOWER(HEX(id)) FROM ' . $table . ' WHERE ' . $where . ' ORDER BY id ASC LIMIT ' . (self::LEGACY_REFERENCE_PAGE_SIZE + 1),
            $parameters, array_fill(0, count($parameters), ParameterType::BINARY)
        );
        $ids = array_slice($rows, 0, self::LEGACY_REFERENCE_PAGE_SIZE);

        return ['kind' => $kind, 'ids' => $ids, 'nextCursor' => count($rows) > count($ids) ? $ids[count($ids) - 1] : null];
    }

    private function normalizedManufacturer(array $fields): ?array
    {
        $typePrefix = 'product_manufacturer_translation.';
        if (isset($fields['description'])) {
            $description = $this->sanitizer->sanitize($fields['description'], [], false, $typePrefix . 'description');
            $fields['description'] = $description === '' ? null : $description;
        }
        if (isset($fields['link'])) {
            $link = strip_tags($fields['link']);
            $fields['link'] = $link === '' ? null : $link;
        }
        if (!isset($fields['customFields'])) {
            return $fields;
        }
        $types = $this->database->fetchAllKeyValue('SELECT name, type FROM custom_field WHERE active = 1 AND name IN (?)',
            [array_keys($fields['customFields'])], [ArrayParameterType::STRING]);
        foreach ($fields['customFields'] as $name => $html) {
            if (!isset($types[$name])) {
                continue;
            }
            if ($types[$name] !== 'html') {
                return null;
            }
            $fields['customFields'][$name] = $this->sanitizer->sanitize($html, [], false, $typePrefix . $name);
        }

        return $fields;
    }

    private function normalizedCategoryTranslation(array $fields): array
    {
        foreach ($fields as $key => $value) {
            if ($key === 'customFields') {
                continue;
            }
            if ($value !== null) {
                $value = $key === 'description' ? $this->sanitizer->sanitize($value, [], false, 'category_translation.description') : strip_tags($value);
            }
            $fields[$key] = $value === '' ? null : $value;
        }

        return $fields;
    }

    private function categoryFieldTypes(array $translations): array
    {
        $names = [];
        foreach ($translations as $translation) {
            $names += $translation['customFields'] ?? [];
        }

        return $names === [] ? [] : $this->database->fetchAllKeyValue(
            'SELECT f.name, f.type FROM custom_field f
             INNER JOIN custom_field_set_relation r ON r.set_id = f.set_id
             WHERE f.active = 1 AND r.entity_name = ? AND f.name IN (?)',
            ['category', array_keys($names)], [ParameterType::STRING, ArrayParameterType::STRING]
        );
    }

    private function normalizeCategoryCustomFields(array $fields, array $types): ?array
    {
        foreach ($fields as $name => $value) {
            $type = $types[$name] ?? null;
            if (!in_array($type, ['int', 'text', 'html'], true)
                || ($value !== null && (($type === 'int') !== is_int($value)))) {
                return null;
            }
            if (is_string($value)) {
                $text = $type === 'html' ? $this->sanitizer->sanitize($value, [], false, 'category_translation.' . $name) : strip_tags($value);
                $fields[$name] = trim($text) === '' ? null : $text;
            }
        }

        return $fields;
    }

    private function matches(string $kind, string $binaryId, Entity $entity, array $fields): bool
    {
        $translations = $fields['translations'] ?? [];
        unset($fields['translations']);
        foreach ($fields as $field => $expected) {
            if ($kind === 'manufacturer' && $field === 'customFields') {
                $actual = $entity->get($field) ?? [];
                foreach ($expected as $name => $value) {
                    if (($actual[$name] ?? null) !== $value) {
                        return false;
                    }
                }
                continue;
            }
            if ($entity->get($field) !== $expected) {
                return false;
            }
        }
        if ($translations === []) {
            return true;
        }
        // Shopware's hydration context can omit translation rows outside its current language chain.
        if ($kind === 'category') {
            $stored = $this->database->fetchAllAssociativeIndexed(
                'SELECT LOWER(HEX(language_id)), name, description, meta_title AS metaTitle, meta_description AS metaDescription, keywords,
                 custom_fields AS customFields
                 FROM category_translation WHERE category_id = ? AND category_version_id = ?',
                [$binaryId, Uuid::fromHexToBytes(Defaults::LIVE_VERSION)], [ParameterType::BINARY, ParameterType::BINARY]
            );
            foreach ($translations as $language => $translation) {
                if (!isset($stored[$language])) {
                    return false;
                }
                foreach ($translation as $field => $expected) {
                    if ($field === 'customFields') {
                        $actual = json_decode($stored[$language]['customFields'] ?? '{}', true, 512, JSON_THROW_ON_ERROR);
                        foreach ($expected as $name => $value) {
                            if (($actual[$name] ?? null) !== $value) {
                                return false;
                            }
                        }
                        continue;
                    }
                    if ($stored[$language][$field] !== $expected) {
                        return false;
                    }
                }
            }

            return true;
        }
        $table = self::ENTITIES[$kind];
        $stored = $this->database->fetchAllKeyValue(
            'SELECT LOWER(HEX(language_id)), name FROM ' . $table . '_translation WHERE ' . $table . '_id = ?',
            [$binaryId], [ParameterType::BINARY]
        );
        foreach ($translations as $language => $translation) {
            if (($stored[$language] ?? null) !== $translation['name']) {
                return false;
            }
        }

        return true;
    }
}

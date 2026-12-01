<?php
// SPDX-License-Identifier: GPL-3.0-only

declare(strict_types=1);

namespace Webwikinger\Plenty\Catalogue;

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
    private const CATEGORY_LOCALIZED = ['name' => true, 'description' => true, 'metaTitle' => true, 'metaDescription' => true, 'keywords' => true];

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
                foreach ($expected['translations'] as $language => $translation) {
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

    private function normalizedCategoryTranslation(array $fields): array
    {
        foreach ($fields as $key => $value) {
            if ($value !== null) {
                $value = $key === 'description' ? $this->sanitizer->sanitize($value, [], false, 'category_translation.description') : strip_tags($value);
            }
            $fields[$key] = $value === '' ? null : $value;
        }

        return $fields;
    }

    private function matches(string $kind, string $binaryId, Entity $entity, array $fields): bool
    {
        $translations = $fields['translations'] ?? [];
        unset($fields['translations']);
        foreach ($fields as $field => $expected) {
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
                'SELECT LOWER(HEX(language_id)), name, description, meta_title AS metaTitle, meta_description AS metaDescription, keywords
                 FROM category_translation WHERE category_id = ? AND category_version_id = ?',
                [$binaryId, Uuid::fromHexToBytes(Defaults::LIVE_VERSION)], [ParameterType::BINARY, ParameterType::BINARY]
            );
            foreach ($translations as $language => $translation) {
                if (!isset($stored[$language])) {
                    return false;
                }
                foreach ($translation as $field => $expected) {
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

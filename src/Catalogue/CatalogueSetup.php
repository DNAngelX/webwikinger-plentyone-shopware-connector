<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace WebwikingerShopware\Catalogue;

use Plenty\Plugin\CachingRepository;
use Plenty\Plugin\Http\Request;
use RuntimeException;
use stdClass;
use WebwikingerShopware\Models\SetupDraft;
use WebwikingerShopware\Setup\ConnectionLifecycle;
use WebwikingerShopware\Setup\CoreAccountApi;
use WebwikingerShopware\Setup\DraftRepository;
use WebwikingerShopware\Setup\ProductMappingRepository;
use WebwikingerShopware\Setup\SetupConfiguration;

class CatalogueSetup
{
    private CoreAccountApi $api;
    private ConnectionLifecycle $lifecycle;
    private DraftRepository $drafts;
    private ProductMappingRepository $mappings;
    private CachingRepository $cache;

    public function __construct(CoreAccountApi $api, ConnectionLifecycle $lifecycle, DraftRepository $drafts,
        ProductMappingRepository $mappings, CachingRepository $cache)
    {
        $this->api = $api;
        $this->lifecycle = $lifecycle;
        $this->drafts = $drafts;
        $this->mappings = $mappings;
        $this->cache = $cache;
    }

    public function apply(Request $request, SetupDraft $draft, array $plan, string $reviewId): array
    {
        if ($plan['reviewId'] !== $reviewId) {
            throw new RuntimeException('catalogue_setup_review_stale');
        }
        $key = $draft->connectionKey;
        $area = ConnectionLifecycle::CATALOGUES;
        $owner = $this->lifecycle->beginWrite($area, $key);
        $release = true;
        try {
            $this->mappings->validateConfiguration($draft->configuration);
            $receiptKey = 'WebwikingerShopware:catalogue-setup-target:' . hash('sha256', $key . ':' . $plan['targetName']);
            $receipt = $this->cache->get($receiptKey);
            $id = is_string($receipt) ? $receipt : $this->find($request, $plan['targetName']);
            $created = $id === null;
            if ($created) {
                // Leave the short lock in place if creation has an unknown outcome.
                $release = false;
                $catalogue = $this->api->createCatalogue($request, $plan['targetName'], $plan['templateId'])['data'] ?? null;
                if (!is_array($catalogue)) {
                    throw new RuntimeException('catalogue_setup_create_unconfirmed');
                }
                $id = $this->verify($catalogue, $plan);
                // The native list can lag behind a successful create. Retries can find the ID immediately.
                $this->cache->add($receiptKey, $id, 15);
                $release = $this->cache->get($receiptKey) === $id;
            }
            $this->verify($this->target($request, $id), $plan, $id);
            $current = $this->readContent($request, $id);
            $desired = self::content($current, $plan);
            $initial = json_encode($current, JSON_THROW_ON_ERROR);
            $changed = $initial !== json_encode($desired, JSON_THROW_ON_ERROR);
            if ($changed) {
                if (json_encode($this->readContent($request, $id), JSON_THROW_ON_ERROR) !== $initial) {
                    throw new RuntimeException('catalogue_setup_target_changed');
                }
                $this->verify($this->target($request, $id), $plan, $id);
                if (!$this->lifecycle->holds($key, [$area], $owner)) {
                    throw new RuntimeException('connection_update_in_progress');
                }
                $this->api->updateCatalogueContent($request, $id, (array)$desired);
                $confirmed = $this->readContent($request, $id);
                try {
                    $matches = json_encode(self::content($confirmed, $plan), JSON_THROW_ON_ERROR) === json_encode($confirmed, JSON_THROW_ON_ERROR);
                } catch (RuntimeException $exception) {
                    $matches = false;
                }
                if (!$matches) {
                    throw new RuntimeException('catalogue_setup_write_unconfirmed');
                }
            }
            $this->verify($this->target($request, $id), $plan, $id);
            if (!$this->lifecycle->holds($key, [$area], $owner)) {
                throw new RuntimeException('connection_update_in_progress');
            }
            $configuration = $draft->configuration;
            if (isset($plan['shopwareLanguageId'])) {
                $language = $plan['shopwareLanguageId'];
                $translations = array_column($configuration['translationCatalogues'] ?? [], null, 'shopwareLanguageId');
                $translations[$language] = ['shopwareLanguageId' => $language, 'catalogueId' => $id];
                $configuration['translationCatalogues'] = array_values($translations);
            } else {
                $configuration['catalogueId'] = $id;
            }
            $linked = $this->drafts->save(SetupConfiguration::normalize($configuration));

            return $plan + ['catalogueId' => $id, 'active' => false, 'created' => $created, 'changed' => $changed,
                'linkedRevision' => $linked->revision];
        } finally {
            if ($release) {
                $this->lifecycle->release($key, [$area], $owner);
            }
        }
    }

    private function find(Request $request, string $name): ?string
    {
        $id = null;
        for ($page = 1; $page <= 100; ++$page) {
            $result = $this->api->cataloguePage($request, $page)['data'] ?? [];
            if (!is_array($result['entries'] ?? null) || !is_bool($result['isLastPage'] ?? null)) {
                throw new RuntimeException('catalogue_setup_list_unavailable');
            }
            foreach ($result['entries'] as $row) {
                if (($row['name'] ?? null) === $name) {
                    if ($id !== null || !is_string($row['id'] ?? null)) {
                        throw new RuntimeException('catalogue_setup_target_ambiguous');
                    }
                    $id = $row['id'];
                }
            }
            if ($result['isLastPage']) {
                return $id;
            }
        }
        throw new RuntimeException('catalogue_setup_list_incomplete');
    }

    private function target(Request $request, string $id): array
    {
        $target = $this->api->catalogue($request, $id)['data'] ?? null;
        if (!is_array($target)) {
            throw new RuntimeException('catalogue_setup_target_unavailable');
        }
        return $target;
    }

    private function verify(array $catalogue, array $plan, ?string $expected = null): string
    {
        if (($catalogue['name'] ?? null) !== $plan['targetName'] || ($catalogue['template'] ?? null) !== $plan['templateId']
            || ($catalogue['active'] ?? null) !== false || !is_string($catalogue['id'] ?? null)
            || preg_match('/\A[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}\z/', $catalogue['id']) !== 1
            || ($expected !== null && $catalogue['id'] !== $expected)) {
            throw new RuntimeException('catalogue_setup_target_mismatch');
        }
        return $catalogue['id'];
    }

    private function readContent(Request $request, string $id): stdClass
    {
        $content = $this->api->catalogueContent($request, $id)['data'] ?? null;
        if (!$content instanceof stdClass) {
            throw new RuntimeException('catalogue_setup_content_unavailable');
        }
        return $content;
    }

    public static function content(stdClass $existing, array $plan): stdClass
    {
        if (!($existing->mappings ?? null) instanceof stdClass || !is_array($existing->filters ?? null)) {
            throw new RuntimeException('catalogue_setup_content_unavailable');
        }
        $desired = clone $existing;
        $mappings = (array)$existing->mappings;
        $seen = [];
        foreach ($mappings as $groupKey => $group) {
            if (!$group instanceof stdClass || !is_array($group->fields ?? null)) {
                throw new RuntimeException('catalogue_setup_content_unavailable');
            }
            foreach ($group->fields as $index => $field) {
                $key = $field->key ?? null;
                if (!is_string($key) || isset($seen[$key]) || !is_array($field->sources ?? null)) {
                    throw new RuntimeException('catalogue_setup_content_unavailable');
                }
                $seen[$key] = true;
                if (!isset($plan['mappings'][$key]) || self::sameSources($field->sources, $plan['mappings'][$key])) {
                    continue;
                }
                if ($field->sources !== [] || !in_array($field->value ?? null, [null, ''], true)) {
                    throw new RuntimeException('catalogue_setup_field_conflict:' . $key);
                }
                if ($mappings[$groupKey] === $group) {
                    $mappings[$groupKey] = clone $group;
                }
                $copy = clone $field;
                $copy->sources = $plan['mappings'][$key];
                $mappings[$groupKey]->fields[$index] = $copy;
            }
        }
        if (array_diff_key($plan['mappings'], $seen) !== []) {
            throw new RuntimeException('catalogue_setup_content_unavailable');
        }
        if ($existing->filters !== [] && self::rows($existing->filters) !== self::rows($plan['filters'])) {
            throw new RuntimeException('catalogue_setup_filter_conflict');
        }
        if ($existing->filters === []) {
            $desired->filters = $plan['filters'];
        }
        $desired->mappings = (object)$mappings;
        return $desired;
    }

    private static function sameSources(array $current, array $planned): bool
    {
        return self::rows($current) === $planned;
    }

    private static function rows(array $rows): array
    {
        foreach ($rows as $index => $row) {
            $normalized = (array)$row;
            ksort($normalized, SORT_STRING);
            $rows[$index] = $normalized;
        }
        return $rows;
    }
}

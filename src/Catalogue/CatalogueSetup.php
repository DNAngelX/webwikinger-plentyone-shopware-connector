<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace WebwikingerShopware\Catalogue;

use Plenty\Modules\Catalog\Contracts\CatalogContentRepositoryContract;
use Plenty\Modules\Catalog\Contracts\CatalogRepositoryContract;
use Plenty\Modules\Catalog\Models\Catalog;
use Plenty\Plugin\CachingRepository;
use RuntimeException;
use WebwikingerShopware\Models\SetupDraft;
use WebwikingerShopware\Setup\ConnectionLifecycle;
use WebwikingerShopware\Setup\DraftRepository;
use WebwikingerShopware\Setup\ProductMappingRepository;
use WebwikingerShopware\Setup\SetupConfiguration;

class CatalogueSetup
{
    private CatalogRepositoryContract $catalogues;
    private CatalogContentRepositoryContract $contents;
    private ConnectionLifecycle $lifecycle;
    private DraftRepository $drafts;
    private ProductMappingRepository $mappings;
    private CachingRepository $cache;

    public function __construct(CatalogRepositoryContract $catalogues, CatalogContentRepositoryContract $contents,
        ConnectionLifecycle $lifecycle, DraftRepository $drafts, ProductMappingRepository $mappings, CachingRepository $cache)
    {
        $this->catalogues = $catalogues;
        $this->contents = $contents;
        $this->lifecycle = $lifecycle;
        $this->drafts = $drafts;
        $this->mappings = $mappings;
        $this->cache = $cache;
    }

    public function apply(SetupDraft $draft, array $plan, string $reviewId): array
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
            $id = is_string($receipt) ? $receipt : $this->find($plan['targetName']);
            $created = $id === null;
            if ($created) {
                // Leave the short lock in place if creation has an unknown outcome.
                $release = false;
                $catalogue = $this->catalogues->create(['name' => $plan['targetName'], 'template' => $plan['templateId'], 'active' => false]);
                $id = $this->verify($catalogue, $plan);
                // The native list can lag behind a successful create. Retries can find the ID immediately.
                $this->cache->add($receiptKey, $id, 15);
                $release = $this->cache->get($receiptKey) === $id;
            }
            $stored = $this->catalogues->get($id);
            $this->verify($stored, $plan, $id);
            $fingerprint = CatalogueService::fingerprintFor($stored);
            $current = $this->contents->get($id);
            $desired = self::content($current, $plan);
            $changed = $current !== $desired;
            if ($changed) {
                $latest = $this->catalogues->get($id);
                $this->verify($latest, $plan, $id);
                if (CatalogueService::fingerprintFor($latest) !== $fingerprint) {
                    throw new RuntimeException('catalogue_setup_target_changed');
                }
                if (!$this->lifecycle->holds($key, [$area], $owner)) {
                    throw new RuntimeException('connection_update_in_progress');
                }
                $this->contents->update($id, $desired);
                $confirmed = $this->contents->get($id);
                if (self::content($confirmed, $plan) !== $confirmed) {
                    throw new RuntimeException('catalogue_setup_write_unconfirmed');
                }
            }
            $this->verify($this->catalogues->get($id), $plan, $id);
            if (!$this->lifecycle->holds($key, [$area], $owner)) {
                throw new RuntimeException('connection_update_in_progress');
            }
            $configuration = SetupConfiguration::normalize(array_replace($draft->configuration, ['catalogueId' => $id]));
            $linked = $this->drafts->save($configuration);

            return $plan + ['catalogueId' => $id, 'active' => false, 'created' => $created, 'changed' => $changed,
                'linkedRevision' => $linked->revision];
        } finally {
            if ($release) {
                $this->lifecycle->release($key, [$area], $owner);
            }
        }
    }

    private function find(string $name): ?string
    {
        $id = null;
        for ($page = 1; $page <= 100; ++$page) {
            $result = $this->catalogues->all($page, 50);
            foreach ($result->getResult() as $row) {
                $candidateName = is_array($row) ? ($row['name'] ?? null) : ($row->name ?? null);
                $candidateId = is_array($row) ? ($row['id'] ?? null) : ($row->id ?? null);
                if (!is_string($candidateName) || !is_string($candidateId)) {
                    throw new RuntimeException('catalogue_setup_list_unavailable');
                }
                if ($candidateName === $name) {
                    if ($id !== null) {
                        throw new RuntimeException('catalogue_setup_target_ambiguous');
                    }
                    $id = $candidateId;
                }
            }
            if ($result->isLastPage()) {
                return $id;
            }
        }
        throw new RuntimeException('catalogue_setup_list_incomplete');
    }

    private function verify(Catalog $catalogue, array $plan, ?string $expected = null): string
    {
        if ($catalogue->name !== $plan['targetName'] || $catalogue->template !== $plan['templateId'] || $catalogue->active !== false
            || !is_string($catalogue->id) || preg_match('/\A[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}\z/', $catalogue->id) !== 1
            || ($expected !== null && $catalogue->id !== $expected)) {
            throw new RuntimeException('catalogue_setup_target_mismatch');
        }

        return $catalogue->id;
    }

    public static function content(array $existing, array $plan): array
    {
        if (!is_array($existing['mappings'] ?? null) || !is_array($existing['filters'] ?? null)) {
            throw new RuntimeException('catalogue_setup_content_unavailable');
        }
        $seen = [];
        foreach ($existing['mappings'] as $groupKey => $group) {
            if (!is_array($group['fields'] ?? null)) {
                throw new RuntimeException('catalogue_setup_content_unavailable');
            }
            foreach ($group['fields'] as $index => $field) {
                $key = $field['key'] ?? null;
                if (!is_string($key) || isset($seen[$key]) || !is_array($field['sources'] ?? null)) {
                    throw new RuntimeException('catalogue_setup_content_unavailable');
                }
                $seen[$key] = true;
                if (!isset($plan['mappings'][$key])) {
                    continue;
                }
                if (!self::sameSources($field['sources'], $plan['mappings'][$key])) {
                    if ($field['sources'] !== [] || !in_array($field['value'] ?? null, [null, ''], true)) {
                        throw new RuntimeException('catalogue_setup_field_conflict:' . $key);
                    }
                    $existing['mappings'][$groupKey]['fields'][$index]['sources'] = $plan['mappings'][$key];
                }
            }
        }
        if (array_diff_key($plan['mappings'], $seen) !== []) {
            throw new RuntimeException('catalogue_setup_content_unavailable');
        }
        if ($existing['filters'] !== [] && $existing['filters'] != $plan['filters']) {
            throw new RuntimeException('catalogue_setup_filter_conflict');
        }
        if ($existing['filters'] === []) {
            $existing['filters'] = $plan['filters'];
        }

        return $existing;
    }

    private static function sameSources(array $current, array $planned): bool
    {
        foreach ($current as $index => $source) {
            if (!is_array($source)) {
                return false;
            }
            ksort($source, SORT_STRING);
            $current[$index] = $source;
        }

        return $current === $planned;
    }
}

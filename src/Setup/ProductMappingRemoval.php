<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace WebwikingerShopware\Setup;

use InvalidArgumentException;
use RuntimeException;

class ProductMappingRemoval
{
    private ProductMappingRepository $mappings;
    private DraftRepository $drafts;

    public function __construct(ProductMappingRepository $mappings, DraftRepository $drafts)
    {
        $this->mappings = $mappings;
        $this->drafts = $drafts;
    }

    public function preview(string $revision, array $configuration, array $input): array
    {
        $ids = $this->variationIds($input);
        $role = $input['role'] ?? 'main';
        if (!in_array($role, ['main', 'copy'], true)) {
            throw new InvalidArgumentException('product_mapping_removal_role_invalid');
        }
        $resolved = $this->mappings->resolve($configuration, $ids);
        $copies = $this->mappings->resolveCopies($configuration, $ids);
        $entries = [];
        foreach ($ids as $id) {
            if ($role === 'copy' ? !isset($copies[$id]) : !array_key_exists($id, $resolved)) {
                throw new InvalidArgumentException('product_mapping_removal_selection_missing');
            }
            $entry = ['variationId' => $id, 'shopwareId' => $resolved[$id] ?? null];
            if (isset($copies[$id])) {
                $entry['shopwareCopyId'] = $copies[$id];
            }
            $entries[] = $entry;
        }
        $plan = ['baseRevision' => $revision, 'connectionKey' => $configuration['connectionKey'],
            'setId' => $configuration['productMappingSetId'] ?? null, 'entries' => $entries];
        if ($role === 'copy') {
            $plan['role'] = $role;
        }
        if ($copies !== []) {
            $plan['copySetId'] = $configuration['productCopyMappingSetId'];
        }

        return $plan + ['removalId' => hash('sha256', json_encode($plan, JSON_THROW_ON_ERROR))];
    }

    public function apply(string $revision, array $configuration, array $input): array
    {
        $confirmation = $input['removalId'] ?? null;
        if (!ProductMappingRepository::isHash($confirmation)) {
            throw new InvalidArgumentException('product_mapping_removal_confirm_required');
        }
        $plan = $this->preview($revision, $configuration, $input);
        if ($plan['removalId'] !== $confirmation) {
            throw new RuntimeException('product_mapping_removal_stale');
        }

        $ids = array_column($plan['entries'], 'variationId');
        $onlyCopies = ($plan['role'] ?? 'main') === 'copy';
        foreach (['productMappingSetId' => $onlyCopies ? null : $plan['setId'], 'productCopyMappingSetId' => $plan['copySetId'] ?? null] as $field => $setId) {
            if ($setId === null) {
                continue;
            }
            $remaining = $this->mappings->withoutVariations($configuration['connectionKey'], $setId, $ids);
            if ($remaining === null) {
                unset($configuration[$field]);
            } else {
                $configuration[$field] = $remaining;
            }
        }
        if (!$onlyCopies && isset($configuration['productOverrides'])) {
            $wanted = array_fill_keys($ids, true);
            $overrides = array_values(array_filter($configuration['productOverrides'],
                static fn (array $row): bool => !isset($wanted[$row['variationId']])));
            if ($overrides === []) {
                unset($configuration['productOverrides']);
            } else {
                $configuration['productOverrides'] = $overrides;
            }
        }

        $draft = $this->drafts->save($configuration);

        return [
            'baseRevision' => $revision,
            'removalId' => $confirmation,
            'removedVariationIds' => $ids,
            ...($onlyCopies ? ['role' => 'copy'] : []),
            'draft' => ['revision' => $draft->revision, 'state' => 'draft', 'configuration' => $draft->configuration,
                'warnings' => SetupConfiguration::warnings($draft->configuration)],
        ];
    }

    private function variationIds(array $input): array
    {
        $ids = $input['variationIds'] ?? null;
        if (!is_array($ids) || array_values($ids) !== $ids || $ids === [] || count($ids) > ProductMappingRepository::BLOCK_SIZE) {
            throw new InvalidArgumentException('product_mapping_removal_selection_invalid');
        }
        $seen = [];
        foreach ($ids as $id) {
            if (!is_int($id) || $id < 1 || $id > 2147483647 || isset($seen[$id])) {
                throw new InvalidArgumentException('product_mapping_removal_selection_invalid');
            }
            $seen[$id] = true;
        }
        sort($ids, SORT_NUMERIC);

        return $ids;
    }
}

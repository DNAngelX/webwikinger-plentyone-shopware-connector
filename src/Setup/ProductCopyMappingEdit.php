<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace WebwikingerShopware\Setup;

use InvalidArgumentException;
use RuntimeException;

class ProductCopyMappingEdit
{
    public function __construct(private ProductMappingRepository $mappings, private DraftRepository $drafts)
    {
    }

    public function preview(string $revision, array $configuration, array $input): array
    {
        $variationId = $input['variationId'] ?? null;
        $target = $input['shopwareId'] ?? null;
        if (!is_int($variationId) || !is_string($target)) {
            throw new InvalidArgumentException('product_copy_mapping_edit_invalid');
        }
        $change = $this->mappings->inspectCopyTarget($configuration, $variationId, $target);
        $plan = ['baseRevision' => $revision, 'connectionKey' => $configuration['connectionKey'],
            'copySetId' => $configuration['productCopyMappingSetId'] ?? null] + $change;

        return $plan + ['editId' => hash('sha256', json_encode($plan, JSON_THROW_ON_ERROR))];
    }

    public function apply(string $revision, array $configuration, array $input): array
    {
        $confirmation = $input['editId'] ?? null;
        if (!ProductMappingRepository::isHash($confirmation)) {
            throw new InvalidArgumentException('product_copy_mapping_edit_confirm_required');
        }
        $plan = $this->preview($revision, $configuration, $input);
        if ($plan['editId'] !== $confirmation) {
            throw new RuntimeException('product_copy_mapping_edit_stale');
        }
        $configuration['productCopyMappingSetId'] = $this->mappings->withCopyTarget($configuration, $plan['variationId'], $plan['shopwareId']);
        $draft = $this->drafts->save($configuration);

        return ['baseRevision' => $revision, 'editId' => $confirmation, 'variationId' => $plan['variationId'],
            'draft' => ['revision' => $draft->revision, 'state' => 'draft', 'configuration' => $draft->configuration,
                'warnings' => SetupConfiguration::warnings($draft->configuration)]];
    }
}

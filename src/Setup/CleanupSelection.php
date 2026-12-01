<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace WebwikingerShopware\Setup;

use InvalidArgumentException;
use WebwikingerShopware\Models\AutomationState;
use WebwikingerShopware\Models\CatalogueIssue;
use WebwikingerShopware\Models\CatalogueIssueReceipt;
use WebwikingerShopware\Models\CatalogueRetry;
use WebwikingerShopware\Models\ImageQueueProduct;
use WebwikingerShopware\Models\LegacyOrderJob;
use WebwikingerShopware\Models\LegacyOrderReference;
use WebwikingerShopware\Models\LegacyProductJob;
use WebwikingerShopware\Models\LegacySettingsJob;
use WebwikingerShopware\Models\OrderDocumentExport;
use WebwikingerShopware\Models\OrderStatusExport;
use WebwikingerShopware\Models\ProductMappingBlock;
use WebwikingerShopware\Models\ProductMappingSet;
use WebwikingerShopware\Models\SetupDraft;
use WebwikingerShopware\Models\ShipmentExport;
use WebwikingerShopware\Models\SyncRun;

final class CleanupSelection
{
    public const GROUPS = [
        'catalogueErrors' => ['catalogueIssues' => CatalogueIssue::class, 'catalogueReceipts' => CatalogueIssueReceipt::class],
        'configuration' => ['drafts' => SetupDraft::class, 'automation' => AutomationState::class,
            'legacyOrderReferences' => LegacyOrderReference::class, 'legacySettingsJob' => LegacySettingsJob::class,
            'legacyProductJob' => LegacyProductJob::class,
            'legacyOrderJob' => LegacyOrderJob::class,
            'productMappingSets' => ProductMappingSet::class, 'productMappingBlocks' => ProductMappingBlock::class],
        'retryQueue' => ['retries' => CatalogueRetry::class, 'shipments' => ShipmentExport::class,
            'orderStatuses' => OrderStatusExport::class, 'orderDocuments' => OrderDocumentExport::class],
        'imageQueue' => ['imageQueue' => ImageQueueProduct::class],
        'runHistory' => ['runs' => SyncRun::class],
    ];

    public static function groups(array $input): array
    {
        $groups = $input['groups'] ?? null;
        if (!is_array($groups) || $groups === [] || count($groups) > count(self::GROUPS)) {
            throw new InvalidArgumentException('cleanup_selection_invalid');
        }
        foreach ($groups as $group) {
            if (!is_string($group) || !isset(self::GROUPS[$group])) {
                throw new InvalidArgumentException('cleanup_selection_invalid');
            }
        }
        $groups = array_values(array_unique($groups));
        sort($groups, SORT_STRING);

        return $groups;
    }

    public static function tables(array $groups): array
    {
        $tables = [];
        foreach ($groups as $group) {
            foreach (self::GROUPS[$group] as $kind => $model) {
                $tables[$kind] = $model;
            }
        }

        return $tables;
    }

    public static function hash(array $input, string $field): string
    {
        $hash = $input[$field] ?? null;
        if (!is_string($hash) || preg_match('/\A[a-f0-9]{64}\z/', $hash) !== 1) {
            throw new InvalidArgumentException('cleanup_request_invalid');
        }

        return $hash;
    }
}

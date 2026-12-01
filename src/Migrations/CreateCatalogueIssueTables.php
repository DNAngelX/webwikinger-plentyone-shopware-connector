<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace WebwikingerShopware\Migrations;

use Plenty\Modules\Plugin\DataBase\Contracts\Migrate;
use WebwikingerShopware\Models\CatalogueIssue;
use WebwikingerShopware\Models\CatalogueIssueReceipt;

class CreateCatalogueIssueTables
{
    public function run(Migrate $migrate): void
    {
        $migrate->createTable(CatalogueIssue::class);
        $migrate->createTable(CatalogueIssueReceipt::class);
    }
}

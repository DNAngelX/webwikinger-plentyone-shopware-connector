<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace WebwikingerShopware\Migrations;

use Plenty\Modules\Plugin\DataBase\Contracts\Migrate;
use WebwikingerShopware\Models\ProductMappingBlock;
use WebwikingerShopware\Models\ProductMappingSet;

class CreateProductMappingTables
{
    public function run(Migrate $migrate): void
    {
        $migrate->createTable(ProductMappingBlock::class);
        $migrate->createTable(ProductMappingSet::class);
    }
}

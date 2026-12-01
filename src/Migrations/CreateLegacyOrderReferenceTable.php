<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace WebwikingerShopware\Migrations;

use Plenty\Modules\Plugin\DataBase\Contracts\Migrate;
use WebwikingerShopware\Models\LegacyOrderReference;

class CreateLegacyOrderReferenceTable
{
    public function run(Migrate $migrate): void
    {
        $migrate->createTable(LegacyOrderReference::class);
    }
}

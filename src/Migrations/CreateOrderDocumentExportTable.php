<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace WebwikingerShopware\Migrations;

use Plenty\Modules\Plugin\DataBase\Contracts\Migrate;
use WebwikingerShopware\Models\OrderDocumentExport;

class CreateOrderDocumentExportTable
{
    public function run(Migrate $migrate): void
    {
        $migrate->createTable(OrderDocumentExport::class);
    }
}

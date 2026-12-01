<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace WebwikingerShopware\Migrations;

use Plenty\Modules\Plugin\DataBase\Contracts\Migrate;
use WebwikingerShopware\Models\ConnectionState;

class CreateConnectionStateTable
{
    public function run(Migrate $migrate): void
    {
        $migrate->createTable(ConnectionState::class);
    }
}

<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace WebwikingerShopware\Models;

class OrderStatusExport extends ShipmentExport
{
    public $action = '';
    public $sourceStatus = '';

    public function getTableName(): string
    {
        return 'WebwikingerShopware::OrderStatusExport';
    }
}

<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace WebwikingerShopware\Models;

use Plenty\Modules\Plugin\DataBase\Contracts\Model;

class ShipmentExport extends Model
{
    public $id = '';
    public $connectionKey = '';
    public $salesChannelId = '';
    public $shopwareOrderId = '';
    public $plentyOrderId = 0;
    public $sourceOrderId = 0;
    public $createdAt = 0;
    public $confirmedAt = 0;

    protected $primaryKeyFieldName = 'id';
    protected $primaryKeyFieldType = 'string';
    protected $autoIncrementPrimaryKey = false;

    public function getTableName(): string
    {
        return 'WebwikingerShopware::ShipmentExport';
    }
}

<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace WebwikingerShopware\Models;

use Plenty\Modules\Plugin\DataBase\Contracts\Model;

class LegacyOrderReference extends Model
{
    public $id = '';
    public $connectionKey = '';
    public $installationId = '';
    public $salesChannelId = '';
    public $shopwareOrderId = '';
    public $plentyOrderId = 0;
    public $orderNumber = '';

    protected $primaryKeyFieldName = 'id';
    protected $primaryKeyFieldType = 'string';
    protected $autoIncrementPrimaryKey = false;

    public function getTableName(): string
    {
        return 'WebwikingerShopware::LegacyOrderReference';
    }

    public function receipt(): array
    {
        return ['connectionKey' => $this->connectionKey, 'installationId' => $this->installationId,
            'salesChannelId' => $this->salesChannelId, 'shopwareOrderId' => $this->shopwareOrderId,
            'orderNumber' => $this->orderNumber, 'plentyOrderId' => $this->plentyOrderId];
    }
}

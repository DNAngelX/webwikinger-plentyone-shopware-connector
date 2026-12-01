<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace WebwikingerShopware\Models;

use Plenty\Modules\Plugin\DataBase\Contracts\Model;

class ImageQueueProduct extends Model
{
    public $id = '';
    public $connectionKey = '';
    public $revision = '';
    public $variationId = 0;
    public $productId = '';
    public $productNumber = '';
    public $observed = '';
    public $entries = [];
    public $entryCount = 0;
    public $waitingCount = 0;
    public $readyCount = 0;
    public $failedCount = 0;
    public $confirmedCount = 0;
    public $detachCount = 0;

    protected $primaryKeyFieldName = 'id';
    protected $primaryKeyFieldType = 'string';
    protected $autoIncrementPrimaryKey = false;

    public function getTableName(): string
    {
        return 'WebwikingerShopware::ImageQueueProduct';
    }
}

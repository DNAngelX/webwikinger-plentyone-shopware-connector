<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace WebwikingerShopware\Models;

use Plenty\Modules\Plugin\DataBase\Contracts\Model;

class LegacyOrderJob extends Model
{
    public $connectionKey = '';
    public $jobId = '';
    public $action = '';
    public $status = '';
    public $scope = [];
    public $salesChannelId = '';
    public $orderIds = [];
    public $selectedIds = [];
    public $preview = [];
    public $result = [];
    public $leaseKey = '';
    public $leaseUntil = 0;
    public $errorCode = '';

    protected $primaryKeyFieldName = 'connectionKey';
    protected $primaryKeyFieldType = 'string';
    protected $autoIncrementPrimaryKey = false;

    public function getTableName(): string
    {
        return 'WebwikingerShopware::LegacyOrderJob';
    }
}

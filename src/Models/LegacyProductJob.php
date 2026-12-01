<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace WebwikingerShopware\Models;

use Plenty\Modules\Plugin\DataBase\Contracts\Model;

class LegacyProductJob extends Model
{
    public $connectionKey = '';
    public $jobId = '';
    public $baseRevision = '';
    public $action = '';
    public $status = '';
    public $leaseKey = '';
    public $leaseUntil = 0;
    public $selection = [];
    public $report = [];
    public $review = [];
    public $draftRevision = '';
    public $errorCode = '';

    protected $primaryKeyFieldName = 'connectionKey';
    protected $primaryKeyFieldType = 'string';
    protected $autoIncrementPrimaryKey = false;

    public function getTableName(): string
    {
        return 'WebwikingerShopware::LegacyProductJob';
    }
}

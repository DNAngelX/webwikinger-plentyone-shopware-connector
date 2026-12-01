<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace WebwikingerShopware\Models;

use Plenty\Modules\Plugin\DataBase\Contracts\Model;

class LegacySettingsJob extends Model
{
    public $connectionKey = '';
    public $jobId = '';
    public $revision = '';
    public $sourceId = 0;
    public $action = '';
    public $status = '';
    public $leaseKey = '';
    public $leaseUntil = 0;
    public $report = [];
    public $scan = [];
    public $selectedIds = [];
    public $draftRevision = '';
    public $errorCode = '';

    protected $primaryKeyFieldName = 'connectionKey';
    protected $primaryKeyFieldType = 'string';
    protected $autoIncrementPrimaryKey = false;

    public function getTableName(): string
    {
        return 'WebwikingerShopware::LegacySettingsJob';
    }
}

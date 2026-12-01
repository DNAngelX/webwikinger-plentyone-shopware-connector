<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace WebwikingerShopware\Models;

use Plenty\Modules\Plugin\DataBase\Contracts\Model;

class SyncRun extends Model
{
    public $runId = '';
    public $connectionKey = '';
    public $revision = '';
    public $finishedAt = 0;
    public $report = [];

    protected $primaryKeyFieldName = 'runId';
    protected $primaryKeyFieldType = 'string';
    protected $autoIncrementPrimaryKey = false;

    public function getTableName(): string
    {
        return 'WebwikingerShopware::SyncRun';
    }
}

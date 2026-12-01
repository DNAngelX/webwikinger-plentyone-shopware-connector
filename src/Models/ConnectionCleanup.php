<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace WebwikingerShopware\Models;

use Plenty\Modules\Plugin\DataBase\Contracts\Model;

class ConnectionCleanup extends Model
{
    public $connectionKey = '';
    public $plan = [];

    protected $primaryKeyFieldName = 'connectionKey';
    protected $primaryKeyFieldType = 'string';
    protected $autoIncrementPrimaryKey = false;

    public function getTableName(): string
    {
        return 'WebwikingerShopware::ConnectionCleanup';
    }
}

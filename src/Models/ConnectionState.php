<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace WebwikingerShopware\Models;

use Plenty\Modules\Plugin\DataBase\Contracts\Model;

class ConnectionState extends Model
{
    public $connectionKey = '';
    public $revision = '';
    public $stateVersion = '';
    public $status = '';
    public $updatedAt = 0;
    public $targetIdentity = '';
    public $mediaScopeOrigin = '';
    public $domainChange = [];

    protected $primaryKeyFieldName = 'connectionKey';
    protected $primaryKeyFieldType = 'string';
    protected $autoIncrementPrimaryKey = false;

    public function getTableName(): string
    {
        return 'WebwikingerShopware::ConnectionState';
    }
}

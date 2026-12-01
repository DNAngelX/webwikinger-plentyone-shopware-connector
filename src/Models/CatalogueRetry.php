<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace WebwikingerShopware\Models;

use Plenty\Modules\Plugin\DataBase\Contracts\Model;

class CatalogueRetry extends Model
{
    public $id = '';
    public $connectionKey = '';
    public $revision = '';
    public $stateVersion = '';
    public $job = '';
    public $issueIds = [];
    public $variationIds = [];
    public $status = 'queued';
    public $createdAt = 0;
    public $updatedAt = 0;
    public $leaseUntil = 0;
    public $leaseKey = '';
    public $result = [];

    protected $primaryKeyFieldName = 'id';
    protected $primaryKeyFieldType = 'string';
    protected $autoIncrementPrimaryKey = false;

    public function getTableName(): string
    {
        return 'WebwikingerShopware::CatalogueRetry';
    }
}

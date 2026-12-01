<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace WebwikingerShopware\Models;

use Plenty\Modules\Plugin\DataBase\Contracts\Model;

class ProductMappingBlock extends Model
{
    public $blockId = '';
    public $connectionKey = '';
    public $sort = '';
    public $entries = [];

    protected $primaryKeyFieldName = 'blockId';
    protected $primaryKeyFieldType = 'string';
    protected $autoIncrementPrimaryKey = false;

    public function getTableName(): string
    {
        return 'WebwikingerShopware::ProductMappingBlock';
    }
}

<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace WebwikingerShopware\Models;

use Plenty\Modules\Plugin\DataBase\Contracts\Model;

class ProductMappingSet extends Model
{
    public $setId = '';
    public $connectionKey = '';
    public $count = 0;
    public $variationBlocks = [];
    public $productBlocks = [];

    protected $primaryKeyFieldName = 'setId';
    protected $primaryKeyFieldType = 'string';
    protected $autoIncrementPrimaryKey = false;

    public function getTableName(): string
    {
        return 'WebwikingerShopware::ProductMappingSet';
    }
}

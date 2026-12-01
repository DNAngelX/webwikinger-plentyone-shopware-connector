<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace WebwikingerShopware\Models;

use Plenty\Modules\Plugin\DataBase\Contracts\Model;

class CatalogueIssueReceipt extends Model
{
    public $receiptId = '';
    public $connectionKey = '';
    public $payloadHash = '';
    public $receivedAt = 0;

    protected $primaryKeyFieldName = 'receiptId';
    protected $primaryKeyFieldType = 'string';
    protected $autoIncrementPrimaryKey = false;

    public function getTableName(): string
    {
        return 'WebwikingerShopware::CatalogueIssueReceipt';
    }
}

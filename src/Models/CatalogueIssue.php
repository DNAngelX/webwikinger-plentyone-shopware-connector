<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace WebwikingerShopware\Models;

use Plenty\Modules\Plugin\DataBase\Contracts\Model;

class CatalogueIssue extends Model
{
    public $issueId = '';
    public $connectionKey = '';
    public $job = '';
    public $phase = '';
    public $variationId = 0;
    public $productNumber = '';
    public $shopwareProductId = '';
    public $state = 'open';
    public $severity = 'error';
    public $reason = '';
    public $errors = [];
    public $firstSeenAt = 0;
    public $lastSeenAt = 0;
    public $observedAt = 0;
    public $revision = '';
    public $runKey = '';
    public $version = '';

    protected $primaryKeyFieldName = 'issueId';
    protected $primaryKeyFieldType = 'string';
    protected $autoIncrementPrimaryKey = false;

    public function getTableName(): string
    {
        return 'WebwikingerShopware::CatalogueIssue';
    }
}

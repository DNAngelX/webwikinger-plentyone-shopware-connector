<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace WebwikingerShopware\Models;

use Plenty\Modules\Plugin\DataBase\Contracts\Model;

/**
 * @property string $revision
 * @property string $connectionKey
 * @property array $configuration
 */
class SetupDraft extends Model
{
    public $revision = '';
    public $connectionKey = '';
    public $configuration = [];

    protected $primaryKeyFieldName = 'revision';
    protected $primaryKeyFieldType = 'string';
    protected $autoIncrementPrimaryKey = false;

    public function getTableName(): string
    {
        return 'WebwikingerShopware::SetupDraft';
    }
}

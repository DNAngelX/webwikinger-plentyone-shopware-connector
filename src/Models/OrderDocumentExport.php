<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace WebwikingerShopware\Models;

class OrderDocumentExport extends ShipmentExport
{
    public $documentId = 0;
    public $documentType = '';

    public function getTableName(): string
    {
        return 'WebwikingerShopware::OrderDocumentExport';
    }
}

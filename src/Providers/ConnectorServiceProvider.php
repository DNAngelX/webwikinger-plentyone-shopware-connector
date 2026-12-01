<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace WebwikingerShopware\Providers;

use Plenty\Modules\Catalog\Contracts\TemplateContainerContract;
use Plenty\Modules\EventProcedures\Services\Entries\ProcedureEntry;
use Plenty\Modules\EventProcedures\Services\EventProceduresService;
use Plenty\Plugin\ServiceProvider;
use WebwikingerShopware\Catalogue\ProductTemplate;
use WebwikingerShopware\Jobs\ShipmentProcedure;

class ConnectorServiceProvider extends ServiceProvider
{
    public function register(): void
    {
        $this->getApplication()->register(ConnectorRouteServiceProvider::class);
        $templates = pluginApp(TemplateContainerContract::class);
        ProductTemplate::register($templates);
    }

    public function boot(EventProceduresService $procedures): void
    {
        $procedures->registerProcedure('WebwikingerShopware', ProcedureEntry::EVENT_TYPE_ORDER,
            ['de' => 'Versand an Shopware übertragen', 'en' => 'Transfer shipment to Shopware'], ShipmentProcedure::class . '@queue');
    }
}

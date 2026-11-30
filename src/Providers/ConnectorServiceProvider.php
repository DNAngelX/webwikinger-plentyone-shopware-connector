<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace WebwikingerShopware\Providers;

use Plenty\Modules\Catalog\Contracts\TemplateContainerContract;
use Plenty\Plugin\ServiceProvider;
use WebwikingerShopware\Catalogue\ProductTemplate;

class ConnectorServiceProvider extends ServiceProvider
{
    public function register(): void
    {
        $this->getApplication()->register(ConnectorRouteServiceProvider::class);
        $templates = pluginApp(TemplateContainerContract::class);
        $templates->register(ProductTemplate::NAME, ProductTemplate::TYPE, ProductTemplate::class);
    }
}

<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace WebwikingerShopware\Providers;

use Plenty\Plugin\ServiceProvider;

class ConnectorServiceProvider extends ServiceProvider
{
    public function register(): void
    {
        $this->getApplication()->register(ConnectorRouteServiceProvider::class);
    }
}

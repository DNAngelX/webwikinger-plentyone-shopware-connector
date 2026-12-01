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
        $actions = [
            'queue' => ['de' => 'Versand an Shopware übertragen', 'en' => 'Transfer shipment to Shopware'],
            'processOrder' => ['de' => 'Shopware-Bestellung in Bearbeitung setzen', 'en' => 'Mark Shopware order in progress'],
            'completeOrder' => ['de' => 'Shopware-Bestellung abschließen', 'en' => 'Complete Shopware order'],
            'cancelOrder' => ['de' => 'Shopware-Bestellung stornieren', 'en' => 'Cancel Shopware order'],
            'cancelDelivery' => ['de' => 'Shopware-Lieferung stornieren', 'en' => 'Cancel Shopware delivery'],
            'returnDelivery' => ['de' => 'Shopware-Lieferung als retourniert melden', 'en' => 'Mark Shopware delivery returned'],
            'paymentStatus' => ['de' => 'Zahlungsstatus an Shopware übertragen', 'en' => 'Transfer payment status to Shopware'],
            'amazonPayReference' => ['de' => 'Amazon-Pay-Referenz übermitteln', 'en' => 'Send Amazon Pay reference'],
            'invoice' => ['de' => 'Rechnungs-PDF an Shopware übertragen', 'en' => 'Copy invoice PDF to Shopware'],
            'deliveryNote' => ['de' => 'Lieferschein-PDF an Shopware übertragen', 'en' => 'Copy delivery note PDF to Shopware'],
            'creditNote' => ['de' => 'Gutschrift-PDF an Shopware übertragen', 'en' => 'Copy credit note PDF to Shopware'],
            'reversalDocument' => ['de' => 'Stornobeleg-PDF an Shopware übertragen', 'en' => 'Copy cancellation invoice PDF to Shopware'],
        ];
        foreach ($actions as $method => $labels) {
            $procedures->registerProcedure('WebwikingerShopware', ProcedureEntry::EVENT_TYPE_ORDER, $labels, ShipmentProcedure::class . '@' . $method);
        }
    }
}

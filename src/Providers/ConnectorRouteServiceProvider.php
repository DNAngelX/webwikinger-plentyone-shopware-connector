<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace WebwikingerShopware\Providers;

use Plenty\Plugin\RouteServiceProvider;
use Plenty\Plugin\Routing\ApiRouter;

class ConnectorRouteServiceProvider extends RouteServiceProvider
{
    public function map(ApiRouter $apiRouter): void
    {
        $apiRouter->version(
            ['v1'],
            ['namespace' => 'WebwikingerShopware\\Controllers', 'middleware' => ['oauth']],
            function ($router) {
                $base = 'webwikinger-shopware/v1';
                $router->get($base . '/health', 'SetupController@health');
                $router->get($base . '/catalogue/template', 'SetupController@catalogueTemplate');
                $router->get($base . '/legacy-settings/sources', 'LegacySettingsJobController@sources');
                $router->get($base . '/connections/{connectionKey}/legacy-settings', 'LegacySettingsJobController@show')
                    ->where('connectionKey', '[A-Za-z0-9][A-Za-z0-9._-]{0,79}');
                $router->post($base . '/connections/{connectionKey}/legacy-settings/{action}', 'LegacySettingsJobController@update')
                    ->where('connectionKey', '[A-Za-z0-9][A-Za-z0-9._-]{0,79}')->where('action', 'preview|apply|claim|finish');
                $router->get($base . '/connections/{connectionKey}/legacy-products', 'LegacyProductJobController@show')
                    ->where('connectionKey', '[A-Za-z0-9][A-Za-z0-9._-]{0,79}');
                $router->post($base . '/connections/{connectionKey}/legacy-products/{action}', 'LegacyProductJobController@update')
                    ->where('connectionKey', '[A-Za-z0-9][A-Za-z0-9._-]{0,79}')->where('action', 'preview|apply|claim|renew|finish');
                $router->get($base . '/reference/{kind}', 'SetupController@referenceData')
                    ->where('kind', 'client|referrer|payment|shipping|customerGroup|price|manufacturer|deliveryTime|unit|category|propertyOption|variantOption|dynamicProperty|tag|orderStatus');
                $router->post($base . '/setup/preview', 'SetupController@preview');
                $router->get($base . '/setup/drafts', 'SetupController@listDrafts');
                $router->post($base . '/setup/drafts', 'SetupController@saveDraft');
                $router->post($base . '/setup/drafts/{revision}/catalogue-setup/{action}', 'CatalogueSetupController@setup')
                    ->where('revision', '[0-9a-f]{64}')->where('action', 'preview|apply');
                $router->get($base . '/setup/drafts/{revision}/translation-preview', 'SetupController@translationPreview')
                    ->where('revision', '[0-9a-f]{64}');
                $router->post($base . '/setup/drafts/{revision}/product-mapping-blocks', 'ProductMappingController@storeBlock')
                    ->where('revision', '[0-9a-f]{64}');
                $router->post($base . '/setup/drafts/{revision}/product-mapping-sets', 'ProductMappingController@seal')
                    ->where('revision', '[0-9a-f]{64}');
                $router->get($base . '/setup/drafts/{revision}/product-mapping', 'ProductMappingController@lookup')
                    ->where('revision', '[0-9a-f]{64}');
                $router->post($base . '/setup/drafts/{revision}/product-mapping-removal-preview', 'ProductMappingController@removalPreview')
                    ->where('revision', '[0-9a-f]{64}');
                $router->post($base . '/setup/drafts/{revision}/product-mapping-removals', 'ProductMappingController@removeMappings')
                    ->where('revision', '[0-9a-f]{64}');
                $router->post($base . '/setup/drafts/{revision}/product-copy-mapping/{action}', 'ProductMappingController@copyEdit')
                    ->where('revision', '[0-9a-f]{64}')->where('action', 'preview|apply');
                $router->get($base . '/connections/{connectionKey}/product-mapping-sets/{setId}', 'ProductMappingController@page')
                    ->where('connectionKey', '[A-Za-z0-9][A-Za-z0-9._-]{0,79}')->where('setId', '[0-9a-f]{64}');
                $router->post($base . '/setup/drafts/{revision}/runs', 'SetupController@saveRun')
                    ->where('revision', '[0-9a-f]{64}');
                $router->post($base . '/setup/drafts/{revision}/catalogue-diagnostics', 'CatalogueIssueController@observe')
                    ->where('revision', '[0-9a-f]{64}');
                $router->post($base . '/setup/drafts/{revision}/image-queue', 'ImageQueueController@observe')
                    ->where('revision', '[0-9a-f]{64}');
                $router->get($base . '/connections/{connectionKey}/image-queue', 'ImageQueueController@list')
                    ->where('connectionKey', '[A-Za-z0-9][A-Za-z0-9._-]{0,79}');
                $router->post($base . '/connections/{connectionKey}/image-queue/retries', 'ImageQueueController@retry')
                    ->where('connectionKey', '[A-Za-z0-9][A-Za-z0-9._-]{0,79}');
                $router->get($base . '/connections/{connectionKey}/issues', 'CatalogueIssueController@list')
                    ->where('connectionKey', '[A-Za-z0-9][A-Za-z0-9._-]{0,79}');
                $router->post($base . '/connections/{connectionKey}/issues/delete-preview', 'CatalogueIssueController@previewDelete')
                    ->where('connectionKey', '[A-Za-z0-9][A-Za-z0-9._-]{0,79}');
                $router->post($base . '/connections/{connectionKey}/issues/delete', 'CatalogueIssueController@delete')
                    ->where('connectionKey', '[A-Za-z0-9][A-Za-z0-9._-]{0,79}');
                $router->get($base . '/connections/{connectionKey}/catalogue-retries', 'CatalogueRetryController@list')
                    ->where('connectionKey', '[A-Za-z0-9][A-Za-z0-9._-]{0,79}');
                $router->post($base . '/connections/{connectionKey}/catalogue-retries', 'CatalogueRetryController@enqueue')
                    ->where('connectionKey', '[A-Za-z0-9][A-Za-z0-9._-]{0,79}');
                $router->post($base . '/connections/{connectionKey}/catalogue-retries/claim', 'CatalogueRetryController@claim')
                    ->where('connectionKey', '[A-Za-z0-9][A-Za-z0-9._-]{0,79}');
                $router->post($base . '/connections/{connectionKey}/catalogue-retries/{retryId}/renew', 'CatalogueRetryController@renew')
                    ->where('connectionKey', '[A-Za-z0-9][A-Za-z0-9._-]{0,79}')->where('retryId', '[0-9a-f]{64}');
                $router->post($base . '/connections/{connectionKey}/catalogue-retries/{retryId}/finish', 'CatalogueRetryController@finish')
                    ->where('connectionKey', '[A-Za-z0-9][A-Za-z0-9._-]{0,79}')->where('retryId', '[0-9a-f]{64}');
                $router->get($base . '/connections/{connectionKey}/runs', 'SetupController@listRuns')
                    ->where('connectionKey', '[A-Za-z0-9][A-Za-z0-9._-]{0,79}');
                $router->get($base . '/connections/{connectionKey}/runs/{runId}', 'SetupController@getRun')
                    ->where('connectionKey', '[A-Za-z0-9][A-Za-z0-9._-]{0,79}')->where('runId', '[0-9a-f]{64}');
                $router->get($base . '/connections/{connectionKey}/automation', 'AutomationController@show')
                    ->where('connectionKey', '[A-Za-z0-9][A-Za-z0-9._-]{0,79}');
                $router->get($base . '/connections/{connectionKey}/shipments', 'ShipmentController@list')
                    ->where('connectionKey', '[A-Za-z0-9][A-Za-z0-9._-]{0,79}');
                $router->post($base . '/connections/{connectionKey}/legacy-orders', 'ShipmentController@adoptLegacy')
                    ->where('connectionKey', '[A-Za-z0-9][A-Za-z0-9._-]{0,79}');
                $router->get($base . '/connections/{connectionKey}/legacy-order-review', 'LegacyOrderJobController@show')
                    ->where('connectionKey', '[A-Za-z0-9][A-Za-z0-9._-]{0,79}');
                $router->post($base . '/connections/{connectionKey}/legacy-order-review/{action}', 'LegacyOrderJobController@update')
                    ->where('connectionKey', '[A-Za-z0-9][A-Za-z0-9._-]{0,79}')->where('action', 'preview|apply|claim|bind|renew|finish');
                $router->post($base . '/connections/{connectionKey}/shipments', 'ShipmentController@queue')
                    ->where('connectionKey', '[A-Za-z0-9][A-Za-z0-9._-]{0,79}');
                $router->post($base . '/connections/{connectionKey}/shipments/{shipmentId}/confirm', 'ShipmentController@confirm')
                    ->where('connectionKey', '[A-Za-z0-9][A-Za-z0-9._-]{0,79}')->where('shipmentId', '[0-9a-f]{64}');
                $router->get($base . '/connections/{connectionKey}/order-status-updates', 'ShipmentController@listStatuses')
                    ->where('connectionKey', '[A-Za-z0-9][A-Za-z0-9._-]{0,79}');
                $router->post($base . '/connections/{connectionKey}/order-status-updates', 'ShipmentController@queueStatus')
                    ->where('connectionKey', '[A-Za-z0-9][A-Za-z0-9._-]{0,79}');
                $router->post($base . '/connections/{connectionKey}/order-status-updates/{statusId}/confirm', 'ShipmentController@confirmStatus')
                    ->where('connectionKey', '[A-Za-z0-9][A-Za-z0-9._-]{0,79}')->where('statusId', '[0-9a-f]{64}');
                $router->get($base . '/connections/{connectionKey}/order-documents', 'OrderDocumentController@list')
                    ->where('connectionKey', '[A-Za-z0-9][A-Za-z0-9._-]{0,79}');
                $router->post($base . '/connections/{connectionKey}/order-documents', 'OrderDocumentController@enqueue')
                    ->where('connectionKey', '[A-Za-z0-9][A-Za-z0-9._-]{0,79}');
                $router->get($base . '/connections/{connectionKey}/order-documents/{jobId}/content', 'OrderDocumentController@content')
                    ->where('connectionKey', '[A-Za-z0-9][A-Za-z0-9._-]{0,79}')->where('jobId', '[0-9a-f]{64}');
                $router->post($base . '/connections/{connectionKey}/order-documents/{jobId}/confirm', 'OrderDocumentController@confirm')
                    ->where('connectionKey', '[A-Za-z0-9][A-Za-z0-9._-]{0,79}')->where('jobId', '[0-9a-f]{64}');
                $router->post($base . '/connections/{connectionKey}/automation/{action}', 'AutomationController@update')
                    ->where('connectionKey', '[A-Za-z0-9][A-Za-z0-9._-]{0,79}')->where('action', 'settings|start|claim|renew|finish');
                $router->get($base . '/connections/{connectionKey}/state', 'SetupController@connectionState')
                    ->where('connectionKey', '[A-Za-z0-9][A-Za-z0-9._-]{0,79}');
                $router->post($base . '/connections/{connectionKey}/state', 'SetupController@changeConnectionState')
                    ->where('connectionKey', '[A-Za-z0-9][A-Za-z0-9._-]{0,79}');
                $router->get($base . '/connections/{connectionKey}/domain-change', 'DomainChangeController@show')
                    ->where('connectionKey', '[A-Za-z0-9][A-Za-z0-9._-]{0,79}');
                $router->post($base . '/connections/{connectionKey}/domain-change/{action}', 'DomainChangeController@update')
                    ->where('connectionKey', '[A-Za-z0-9][A-Za-z0-9._-]{0,79}')->where('action', 'plan|observe|apply');
                $router->get($base . '/connections/{connectionKey}/maintenance', 'CleanupController@show')
                    ->where('connectionKey', '[A-Za-z0-9][A-Za-z0-9._-]{0,79}');
                $router->post($base . '/connections/{connectionKey}/maintenance/{action}', 'CleanupController@update')
                    ->where('connectionKey', '[A-Za-z0-9][A-Za-z0-9._-]{0,79}')->where('action', 'detach|restore|plan|purge');
                $router->get($base . '/setup/drafts/{revision}/catalogue-preview', 'SetupController@cataloguePreview')
                    ->where('revision', '[0-9a-f]{64}');
                $router->get($base . '/setup/drafts/{revision}/legacy-product-candidates', 'SetupController@legacyProductCandidates')
                    ->where('revision', '[0-9a-f]{64}');
                $router->get($base . '/setup/drafts/{revision}/catalogue-checkpoint', 'SetupController@catalogueCheckpoint')
                    ->where('revision', '[0-9a-f]{64}');
                $router->get($base . '/setup/drafts/{revision}/reference-data-preview', 'SetupController@referenceDataPreview')
                    ->where('revision', '[0-9a-f]{64}');
                $router->get($base . '/setup/drafts/{revision}', 'SetupController@draft')
                    ->where('revision', '[0-9a-f]{64}');
            }
        );
    }
}

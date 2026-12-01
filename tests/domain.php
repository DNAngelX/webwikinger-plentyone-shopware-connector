<?php

// SPDX-License-Identifier: GPL-3.0-only

use WebwikingerShopware\Media\ImageWork;
use WebwikingerShopware\Jobs\RunReport;
use WebwikingerShopware\Setup\SetupConfiguration;
use WebwikingerShopware\Setup\DomainChange;
use WebwikingerShopware\Catalogue\ProductPreview;
use WebwikingerShopware\Catalogue\ProductSeoPlan;
use WebwikingerShopware\Catalogue\ProductTranslationPlan;
use WebwikingerShopware\Catalogue\ProductVisibilitySource;
use WebwikingerShopware\Catalogue\ProductReferenceSource;
use WebwikingerShopware\Catalogue\LegacyProductCandidates;
use WebwikingerShopware\Catalogue\IssueInput;
use WebwikingerShopware\Catalogue\RetryInput;
use WebwikingerShopware\Jobs\AutomationInput;
use WebwikingerShopware\Jobs\AutomationSchedule;
use WebwikingerShopware\Jobs\ShipmentOrder;
use Webwikinger\Plenty\Catalogue\ManufacturerContacts;

require __DIR__ . '/../src/Setup/SetupConfiguration.php';
require __DIR__ . '/../src/Setup/DomainChange.php';
require __DIR__ . '/../src/Media/ImageWork.php';
require __DIR__ . '/../src/Catalogue/ProductPreview.php';
require __DIR__ . '/../src/Catalogue/MainVariationActivation.php';
require __DIR__ . '/../src/Catalogue/ProductCustomFields.php';
require __DIR__ . '/../src/Catalogue/ProductSeoPlan.php';
require __DIR__ . '/../src/Catalogue/ProductTranslationPlan.php';
require __DIR__ . '/../src/Catalogue/ProductVisibilitySource.php';
require __DIR__ . '/../src/Catalogue/ProductReferenceSource.php';
require __DIR__ . '/../src/Catalogue/LegacyProductCandidates.php';
require __DIR__ . '/../src/Catalogue/ProductDetails.php';
require __DIR__ . '/../src/Catalogue/ProductLinks.php';
require __DIR__ . '/../src/Catalogue/PropertyValues.php';
require __DIR__ . '/../src/Catalogue/IssueInput.php';
require __DIR__ . '/../src/Catalogue/RetryInput.php';
require __DIR__ . '/../src/Jobs/AutomationInput.php';
require __DIR__ . '/../src/Jobs/AutomationSchedule.php';
require __DIR__ . '/../src/Jobs/RunReport.php';
require __DIR__ . '/../src/Jobs/ShipmentOrder.php';
require __DIR__ . '/../shopware/WebwikingerPlenty/src/Catalogue/ManufacturerContacts.php';

function same($expected, $actual, string $test): void
{
    if ($expected !== $actual) {
        throw new RuntimeException($test);
    }
}

$migrationCandidates = LegacyProductCandidates::entries([
    ['variationId' => '20', 'productNumber' => ' SHOP-20 '],
    ['variationId' => 21, 'productNumber' => 'SHOP-21'],
    ['variationId' => 21, 'productNumber' => 'SHOP-21-ALT'],
    ['variationId' => 22, 'productNumber' => 'SHOP-22'],
    ['variationId' => 23, 'productNumber' => ''],
    ['variationId' => true, 'productNumber' => 'UNKNOWN'],
], [
    ['id' => 20, 'base' => ['itemId' => 7]],
    ['id' => 21, 'base' => ['itemId' => 7]],
]);
same(['itemId' => 7, 'variationId' => 20, 'productNumber' => 'SHOP-20', 'issue' => null], $migrationCandidates[0],
    'Reuse the catalogue article number and the verified item ID');
same([null, 'duplicate_catalogue_variation', 'duplicate_catalogue_variation', 'catalogue_variation_unavailable',
    'product_number_invalid', 'variation_id_required'], array_column($migrationCandidates, 'issue'), 'Explain unusable candidate rows');

function rejected(callable $run, string $field): void
{
    try {
        $run();
    } catch (InvalidArgumentException $exception) {
        same($field, $exception->getMessage(), 'Wrong error field');

        return;
    }

    throw new RuntimeException('Unexpected acceptance of ' . $field);
}

$seoChannel = str_repeat('b', 32);
same(['path' => 'technik/geräte', 'salesChannelIds' => [$seoChannel]],
    ProductSeoPlan::read(['seoPath' => '/technik/geräte', '_seoChannels' => [$seoChannel]]), 'Canonical SEO is scoped to an assigned PlentyONE market');
same(['issue' => 'product_seo_path_invalid'], ProductSeoPlan::read(['seoPath' => 'https://other.invalid/path']), 'Absolute SEO URLs are rejected');
same(['issue' => 'product_seo_path_invalid'], ProductSeoPlan::read(['seoPath' => 'other/../path']), 'SEO path cannot traverse segments');
same(['issue' => 'product_seo_source_unavailable'], ProductSeoPlan::read(['seoPath' => 'valid']), 'SEO requires reviewed channel membership');
same(null, ProductSeoPlan::read(['seoPath' => 'valid', '_seoChannels' => []]), 'No eligible market means no SEO work');
$seoOnly = ProductTranslationPlan::rows([['variationId' => 42, 'productNumber' => 'SEO-42',
    'seoPath' => 'localized/path', '_seoChannels' => [$seoChannel]]], [], 'fixture');
same(false, $seoOnly[0]['skipped'], 'A translated SEO path can be exported independently of product texts');
same(['path' => 'localized/path', 'salesChannelIds' => [$seoChannel]], $seoOnly[0]['seoUrl'], 'Localized SEO plan retains matching channels');
$customProduct = \WebwikingerShopware\Catalogue\ProductDetails::inspect([
    'productCustomFields' => '{"fabric":"linen","count":0,"eco":false,"colors":["blue","black"]}',
], []);
same(['fabric' => 'linen', 'count' => 0, 'eco' => false, 'colors' => ['blue', 'black']], $customProduct['fields']['productCustomFields'],
    'Base custom fields preserve typed values including zero and false');
same(['product_custom_fields_invalid'], \WebwikingerShopware\Catalogue\ProductDetails::inspect([
    'productCustomFields' => '{"fabric":{"invalid":true}}',
], [])['issues'], 'Objects nested within base custom fields are rejected');
$storefrontSource = ['variationId' => 80, 'plentyItemId' => '79', 'plentyStorefrontVariationId' => '80',
    'plentyTechnicalData' => '<p>Technical details</p>', 'productCustomFields' => '{"fabric":"linen"}'];
$storefrontFields = \WebwikingerShopware\Catalogue\ProductDetails::inspect($storefrontSource, []);
same(['fabric' => 'linen', 'plentymarkets_technicalData' => '<p>Technical details</p>', 'plentymarkets_itemId' => 79,
    'plentymarkets_variationId' => 80], $storefrontFields['fields']['productCustomFields'], 'Direct catalogue sources use the original Shopware field names');
foreach ([['plentyStorefrontVariationId' => 81], ['productCustomFields' => '{"plentymarkets_itemId":80}']] as $invalid) {
    same(['product_storefront_fields_invalid'], \WebwikingerShopware\Catalogue\ProductDetails::inspect(
        array_replace($storefrontSource, $invalid), [])['issues'], 'Inconsistent product identity or conflicting custom fields are rejected');
}
same([], \WebwikingerShopware\Catalogue\ProductDetails::inspect(['plentyTechnicalData' => null], [])['fields'],
    'An unset direct catalogue field leaves existing Shopware product values alone');
$productFiles = \WebwikingerShopware\Catalogue\ProductDetails::inspect([
    'productFileFields' => '{"manual":"123/Anleitung.pdf","previous":null}',
], []);
same(['manual' => '123/Anleitung.pdf', 'previous' => null], $productFiles['fields']['productFileFields'], 'Media references support a PlentyONE relative file path and explicit clearing');
same(['product_file_fields_invalid'], \WebwikingerShopware\Catalogue\ProductDetails::inspect([
    'productFileFields' => '{"manual":"123/Anleitung.pdf"}', 'productCustomFields' => '{"manual":"text"}',
], [])['issues'], 'One Shopware field cannot be mapped as both media and a scalar');
$activation = \WebwikingerShopware\Catalogue\MainVariationActivation::matches([11, 12], [
    'entries' => [['id' => 11, 'base' => ['isMain' => true]]], 'isLastPage' => true,
]);
same([11 => true], $activation, 'Only returned main variations with an active child are selected');
same(null, \WebwikingerShopware\Catalogue\MainVariationActivation::matches([11, 12], [
    'entries' => [['id' => 13, 'base' => ['isMain' => true]]], 'isLastPage' => true,
]), 'An unexpected variant cannot activate a product');
same(null, \WebwikingerShopware\Catalogue\MainVariationActivation::matches([11, 12], ['entries' => [], 'isLastPage' => false]),
    'An incomplete main activation lookup cannot turn products off');

$draft = [
    'connectionKey' => 'demo',
    'label' => ' Demo ',
    'shopwareUrl' => 'https://SHOPWARE.example.org:443/',
    'plentyClientId' => 1,
    'jobs' => ['products' => true, 'images' => true],
];
$normalized = SetupConfiguration::normalize($draft);
same('https://shopware.example.org', $normalized['shopwareUrl'], 'Normalize shop URL');
same('Demo', $normalized['label'], 'Normalize shop name');
same('direct', $normalized['transport'], 'Default is a direct connection');
same(['catalogue_required', 'channel_assignment_required', 'media_folder_mapping_required'],
    SetupConfiguration::warnings($normalized), 'Produce setup warnings');
same(SetupConfiguration::revision($normalized),
    SetupConfiguration::revision(SetupConfiguration::normalize(array_reverse($draft, true))),
    'Canonical revision stable across reordered keys');
same($normalized, SetupConfiguration::normalize($normalized), 'Round trip');
same($normalized, SetupConfiguration::normalize($draft + ['activateMainWithActiveVariants' => false]), 'False leaves previous draft identity stable');
same(true, SetupConfiguration::normalize($draft + ['activateMainWithActiveVariants' => true])['activateMainWithActiveVariants'],
    'Preserve the opt-in main variation activation');
$shipmentChannel = str_repeat('b', 32);
$shipmentShopwareOrder = str_repeat('d', 32);
$shipmentDraft = SetupConfiguration::normalize(array_replace($draft, [
    'exportShipments' => true, 'jobs' => ['orders' => true], 'channelAssignments' => [
        ['shopwareSalesChannelId' => $shipmentChannel, 'plentyReferrerId' => 6.1],
    ],
]));
$shipmentSale = ['id' => 4, 'typeId' => 1, 'plentyId' => 1, 'referrerId' => 6.1,
    'properties' => [['typeId' => 7, 'value' => 'ww-sw-' . $shipmentShopwareOrder]]];
$shipmentDelivery = ['id' => 5, 'typeId' => 2, 'plentyId' => 1,
    'orderReferences' => [['referenceType' => 'parent', 'orderId' => 5, 'originOrderId' => 4]]];
$shipmentScope = ShipmentOrder::scope($shipmentDelivery, $shipmentSale);
same($shipmentChannel, ShipmentOrder::channel($shipmentScope, $shipmentDraft), 'Route a shipment to the assigned channel');
same(null, ShipmentOrder::channel($shipmentScope, $normalized), 'Shipment export is opt-in');
same($normalized, SetupConfiguration::normalize($draft + ['exportShipments' => false]), 'False preserves existing revision');
same($normalized, SetupConfiguration::normalize($draft + ['importOrderAddressChanges' => false]),
    'Disabling the address check preserves existing revisions');
$addressDraft = SetupConfiguration::normalize($draft + ['importOrderAddressChanges' => true]);
same(true, in_array('order_address_job_required', SetupConfiguration::warnings($addressDraft), true),
    'Address automation requires the order job');
same(false, in_array('order_address_job_required', SetupConfiguration::warnings(
    SetupConfiguration::normalize($shipmentDraft + ['importOrderAddressChanges' => true])), true),
    'The order job enables the address automation option');
same($normalized, SetupConfiguration::normalize($draft + ['importOrderPaymentMethodChanges' => false]),
    'Disabling payment-method changes preserves existing revisions');
same(true, in_array('order_payment_method_job_required', SetupConfiguration::warnings(
    SetupConfiguration::normalize($draft + ['importOrderPaymentMethodChanges' => true])), true),
    'Automatic payment-method changes require the order job');
rejected(fn () => ShipmentOrder::scope(array_replace($shipmentDelivery, ['plentyId' => 2]), $shipmentSale), 'shipment_source_unverified');
$statusDraft = SetupConfiguration::normalize($shipmentDraft + ['orderStatusExports' => ['returnDelivery' => 9.1, 'process' => 6]]);
same(['process' => 6.0, 'returnDelivery' => 9.1], $statusDraft['orderStatusExports'], 'Normalize status mappings and revisions');
rejected(fn () => SetupConfiguration::normalize($shipmentDraft + ['orderStatusExports' => ['process' => 7, 'cancel' => 7]]), 'orderStatusExports');
$cancellation = ['maxStatusId' => 6.1, 'customerStatusId' => 8, 'fallbackStatusId' => 8.2];
$cancellationDraft = SetupConfiguration::normalize($draft + ['orderCancellationImport' => $cancellation]);
same(['maxStatusId' => 6.1, 'customerStatusId' => 8.0, 'fallbackStatusId' => 8.2], $cancellationDraft['orderCancellationImport'],
    'Normalize the status limit and both cancellation targets');
same(true, in_array('order_cancellation_job_required', SetupConfiguration::warnings($cancellationDraft), true),
    'Cancellation import requires the order job');
rejected(fn () => SetupConfiguration::normalize($draft + ['orderCancellationImport' => ['maxStatusId' => 6]]), 'orderCancellationImport');
rejected(fn () => SetupConfiguration::normalize($draft + ['orderCancellationImport' => array_replace($cancellation, ['fallbackStatusId' => 0])]), 'orderCancellationImport');
$returnOrder = array_replace($shipmentDelivery, ['typeId' => 3, 'statusId' => 9.1]);
$returnScope = ShipmentOrder::scope($returnOrder, $shipmentSale, 'returnDelivery');
same($shipmentChannel, ShipmentOrder::channel($returnScope, $statusDraft, 'returnDelivery'), 'Match a return order to the configured status');
same(null, ShipmentOrder::channel(array_replace($returnScope, ['sourceStatus' => 9]), $statusDraft, 'returnDelivery'), 'Ignore a different return status');
rejected(fn () => ShipmentOrder::scope($shipmentSale, $shipmentSale, 'returnDelivery'), 'shipment_source_invalid');
$documentDraft = SetupConfiguration::normalize($shipmentDraft + ['orderDocumentExports' => ['credit_note', 'invoice', 'invoice']]);
same(['invoice', 'credit_note'], $documentDraft['orderDocumentExports'], 'Document options are deduplicated and ordered');
rejected(fn () => SetupConfiguration::normalize($shipmentDraft + ['orderDocumentExports' => ['shipping_label']]), 'orderDocumentExports');
$creditOrder = array_replace($shipmentDelivery, ['typeId' => 4]);
$creditScope = ShipmentOrder::scope($creditOrder, $shipmentSale, 'credit_note');
same($shipmentChannel, ShipmentOrder::channel($creditScope, $documentDraft, 'credit_note'), 'Credit copy resolves its original sale');
same(null, ShipmentOrder::channel($creditScope, $documentDraft, 'delivery_note'), 'Disabled document kinds cannot queue');
$paymentExportMapping = ['plentyId' => '4', 'shopwareId' => $shipmentChannel, 'exportPaymentStatus' => true];
$paymentExportDraft = $shipmentDraft;
$paymentExportDraft['mappings']['payment'] = [$paymentExportMapping];
$paymentExportConfig = SetupConfiguration::normalize($paymentExportDraft);
same(true, ShipmentOrder::paymentStatusEnabled($paymentExportConfig), 'The configured payment return path is available');
$shipmentSale['properties'][] = ['typeId' => 3, 'value' => '4'];
$paymentScope = ShipmentOrder::scope($creditOrder, $shipmentSale, 'payment');
same($shipmentChannel, ShipmentOrder::channel($paymentScope, $paymentExportConfig, 'payment'), 'Route a credit note only via its sale payment mapping');
$paymentExportDraft['mappings']['payment'][] = ['plentyId' => '5', 'shopwareId' => $shipmentChannel, 'importPaid' => true];
rejected(fn () => SetupConfiguration::normalize($paymentExportDraft), 'payment_direction_conflict');
$purchaseCurrency = str_repeat('b', 32);
same($purchaseCurrency, SetupConfiguration::normalize($draft + ['purchasePriceCurrencyId' => $purchaseCurrency])['purchasePriceCurrencyId'],
    'Accept an explicit purchase currency');
rejected(fn () => SetupConfiguration::normalize($draft + ['purchasePriceCurrencyId' => 'EUR']), 'purchasePriceCurrencyId');
same($purchaseCurrency, SetupConfiguration::normalize($draft + ['shopwareCategoryRootId' => $purchaseCurrency])['shopwareCategoryRootId'],
    'Accept an existing Shopware category as configuration target');
rejected(fn () => SetupConfiguration::normalize($draft + ['shopwareCategoryRootId' => '5']), 'shopwareCategoryRootId');
same($purchaseCurrency, SetupConfiguration::normalize($draft + ['shopwareCategoryCmsPageId' => $purchaseCurrency])['shopwareCategoryCmsPageId'],
    'Accept an optional Shopware category layout');
rejected(fn () => SetupConfiguration::normalize($draft + ['shopwareCategoryCmsPageId' => '../cms']), 'shopwareCategoryCmsPageId');
$categoryFields = [['field' => 'ww_summary', 'source' => 'shortDescription'], ['field' => 'ww_plenty_id', 'source' => 'id']];
$categoryDraft = $draft + ['shopwareCategoryRootId' => $purchaseCurrency];
same(array_reverse($categoryFields), SetupConfiguration::normalize($categoryDraft + ['categoryCustomFields' => $categoryFields])['categoryCustomFields'],
    'Category custom field revisions use canonical field order');
same($normalized, SetupConfiguration::normalize($draft + ['categoryCustomFields' => []]), 'An empty mapping preserves the old revision');
rejected(fn () => SetupConfiguration::normalize($draft + ['categoryCustomFields' => $categoryFields]), 'shopwareCategoryRootId');
rejected(fn () => SetupConfiguration::normalize($categoryDraft + ['categoryCustomFields' => [$categoryFields[0], $categoryFields[0]]]), 'categoryCustomFields');
rejected(fn () => SetupConfiguration::normalize($categoryDraft + ['categoryCustomFields' => [['field' => 'ww_summary', 'source' => 'previewUrl']]]),
    'categoryCustomFields');
same($normalized, SetupConfiguration::normalize($draft + ['exportCategoryImages' => false]), 'False preserves the existing setup revision');
foreach (['ignoreProductImageAvailability', 'fallbackToAllItemImages'] as $imageOption) {
    same($normalized, SetupConfiguration::normalize($draft + [$imageOption => false]), 'Existing image settings are the default');
    same(true, SetupConfiguration::normalize($draft + [$imageOption => true])[$imageOption], 'Enable an explicit image option');
    rejected(fn () => SetupConfiguration::normalize($draft + [$imageOption => 'true']), $imageOption);
}
same(true, in_array('category_image_setup_required', SetupConfiguration::warnings(SetupConfiguration::normalize($draft + ['exportCategoryImages' => true])), true),
    'Category image synchronization needs both reference data and a root');
$contactDraft = SetupConfiguration::normalize($draft + ['exportManufacturerContacts' => true]);
same(true, in_array('manufacturer_contact_job_required', SetupConfiguration::warnings($contactDraft), true), 'Contact export requires reference data');
same($normalized, SetupConfiguration::normalize($draft + ['exportManufacturerContacts' => false]), 'False preserves old manufacturer behaviour');
$contact = ['role' => 'manufacturer', 'name' => 'Example & Co', 'street' => 'Example street', 'houseNumber' => '0',
    'postcode' => '00001', 'city' => 'Example', 'country' => 'Deutschland', 'email' => 'office@example.invalid',
    'url' => 'https://example.invalid/?type=contact&lang=de'];
$person = array_replace($contact, ['role' => 'responsible', 'name' => '<Contact>', 'url' => 'ftp://example.invalid']);
$custom = ManufacturerContacts::customFields([$contact, $person]);
same('<div><strong>Example &amp; Co</strong><br>Example street 0<br>00001 Example<br>Deutschland<br>E-Mail: <a href="mailto:office@example.invalid">office@example.invalid</a><br>Kontakt: <a href="https://example.invalid/?type=contact&amp;lang=de">https://example.invalid/?type=contact&amp;lang=de</a></div>',
    $custom['custom_manufacturer_address'], 'Company contact fields preserve address data and escape link parameters');
same(true, str_contains($custom['custom_manufacturer_gpsr'], '&lt;Contact&gt;') && !str_contains($custom['custom_manufacturer_gpsr'], 'ftp:'),
    'The responsible person name stays text and unsupported contact URLs are skipped');
same([], ManufacturerContacts::customFields([]), 'No complete contacts leaves existing custom fields untouched');
same(null, ManufacturerContacts::customFields([$contact, $contact]), 'Reject duplicate contact roles');
same(null, ManufacturerContacts::customFields([array_diff_key($person, ['city' => true])]), 'Reject incomplete structured contacts');
same(null, ProductReferenceSource::manufacturerLogo(' '), 'An empty manufacturer logo is an ordinary empty source');
same('https://media.example.invalid/brands/logo.gif', ProductReferenceSource::manufacturerLogo('http://media.example.invalid/brands/logo.gif'),
    'Legacy URLs are carried over through HTTPS');
same(['issue' => 'manufacturer_logo_source_invalid'], ProductReferenceSource::manufacturerLogo('/brands/logo.svg'),
    'Reject a logo path without an HTTPS origin');
same(['issue' => 'manufacturer_logo_source_invalid'], ProductReferenceSource::manufacturerLogo('https://media.example.invalid/logo.png#image'),
    'Reject fragments in logo sources');
rejected(fn () => SetupConfiguration::normalize(array_replace($draft, ['mappings' => ['mediaFolder' => [['plentyId' => 'manufacturer',
    'shopwareId' => 'not-a-folder-id']]]])), 'manufacturer_logo_folder_invalid');
$costRow = ['variationId' => 91, 'productNumber' => 'COST-91', 'name' => 'Fixture cost', 'plentyTaxId' => 1,
    'priceGross' => '14.00', 'priceNet' => '12.00', 'purchasePriceGross' => '4.20', 'purchasePriceNet' => '3.50', 'stock' => 0];
$costTaxes = [1 => str_repeat('a', 32)];
$costReferences = ['purchasePriceCurrencyId' => $purchaseCurrency];
$referenceRows = [
    $costRow + ['plentyUnitId' => 3, 'plentyManufacturerId' => 8, 'plentyAvailabilityId' => 1, 'plentyTagIds' => '[4, 17]',
        'plentyCategoryIds' => '[19, 20]'],
    ['variationId' => 92, 'plentyManufacturerId' => 77],
    ['variationId' => 93, 'parentVariationId' => 92, 'plentyManufacturerId' => 99],
];
same(['manufacturer' => [], 'unit' => [3], 'deliveryTime' => [1], 'tag' => [4], 'category' => [19]],
    ProductReferenceSource::used($referenceRows, ['manufacturer' => [8 => str_repeat('a', 32)], 'tag' => [17 => str_repeat('b', 32)],
        'category' => [20 => str_repeat('b', 32)]], [92 => null], null),
    'Use only unmapped references from eligible catalogue rows');
same(['name' => 'Stück', 'translations' => [['language' => 'de', 'name' => 'Stück'], ['language' => 'en', 'name' => 'Pieces']],
    'fields' => ['shortCode' => 'PCE']], ProductReferenceSource::fields('unit', ['unitOfMeasurement' => 'PCE', 'names' => [
        ['lang' => 'en', 'name' => 'Pieces'], ['lang' => 'de', 'name' => 'Stück'],
    ]]), 'Preserve unit code and translated names');
same(['name' => 'Sofort', 'translations' => [['language' => 'de', 'name' => 'Sofort']],
    'fields' => ['min' => 0, 'max' => 0, 'unit' => 'day']], ProductReferenceSource::fields('deliveryTime',
    ['averageDays' => 0, 'names' => [(object) ['lang' => 'de', 'name' => 'Sofort']]]), 'Allow immediate availability and SDK name objects');
same(null, ProductReferenceSource::fields('manufacturer', ['name' => '']), 'A missing manufacturer name cannot generate a reference');
same(['description' => 'Fixture', 'link' => null], ProductReferenceSource::fields('manufacturer',
    ['name' => 'Fixture', 'comment' => 'Fixture', 'url' => 'https://user:password@example.invalid'])['fields'], 'Skip credentials in a manufacturer URL');
$visibilityAssignments = [
    ['plentyReferrerId' => 6.1, 'shopwareSalesChannelId' => $shipmentChannel],
    ['plentyReferrerId' => 8, 'shopwareSalesChannelId' => str_repeat('c', 32)],
];
$visibilityInput = ['isLastPage' => true, 'entries' => [
    ['id' => 91, 'markets' => [['marketId' => '6.10'], ['marketId' => 0], ['marketId' => 17]]],
    ['id' => 92, 'markets' => []], ['id' => 93, 'markets' => [['marketId' => null]]],
]];
$visibility = ProductVisibilitySource::plan([91, 92, 93, 94], $visibilityInput, $visibilityAssignments);
same([91 => [$shipmentChannel], 92 => [], 93 => null], $visibility, 'Separate assigned, explicitly empty and unverified variation markets');
same([], ProductVisibilitySource::plan([91, 92, 93], array_replace($visibilityInput, ['isLastPage' => false]), $visibilityAssignments),
    'Incomplete pages cannot remove product visibility');
same([], ProductVisibilitySource::plan([91], $visibilityInput, $visibilityAssignments), 'Reject extraneous variation market records');
$visibilityPlan = ProductPreview::batch([$costRow + ['_visibilityChannels' => $visibility[91]]], $costTaxes, $purchaseCurrency, 'visibility-probe');
same(['salesChannel' => [$shipmentChannel]], $visibilityPlan['products'][0]['catalogueAssociations'], 'Send selected sales channels in a product plan');
$visibilityEmpty = ProductPreview::batch([$costRow + ['_visibilityChannels' => []]], $costTaxes, $purchaseCurrency, 'visibility-probe');
same(['salesChannel' => []], $visibilityEmpty['products'][0]['catalogueAssociations'], 'An empty source explicitly clears connector-owned visibilities');
same(['product_visibility_source_unavailable'], ProductPreview::check($costRow + ['_visibilityChannels' => null], $costTaxes)['issues'],
    'Unreadable visibility source blocks that product instead of clearing its channels');
same($normalized, SetupConfiguration::normalize($draft + ['exportProductVisibility' => false]), 'Visibility opt-out preserves existing draft revision');
same(true, SetupConfiguration::normalize($draft + ['exportProductVisibility' => true, 'channelAssignments' => $visibilityAssignments])['exportProductVisibility'],
    'Visibility is part of the normalized draft');
$cost = ProductPreview::batch([$costRow], $costTaxes, $purchaseCurrency, 'purchase-probe', [], null, $costReferences);
same([['currencyId' => $purchaseCurrency, 'gross' => 4.2, 'net' => 3.5, 'linked' => false]], $cost['products'][0]['purchasePrices'],
    'Map purchase prices separately from retail');
$partialCost = ProductPreview::check(array_diff_key($costRow, ['purchasePriceNet' => true]), $costTaxes, null, $costReferences);
same(['purchase_price_pair_invalid'], $partialCost['issues'], 'Require both purchase amounts when enabled');
same('purchase_price_currency_required', ProductPreview::check($costRow, $costTaxes)['purchasePriceIssue'],
    'Show why costs without a currency are left untouched');
$retailOnly = ProductPreview::batch([$costRow], [], $purchaseCurrency, 'purchase-probe', [], ['prices' => true, 'stocks' => false], $costReferences);
same(false, isset($retailOnly['products'][0]['purchasePrices']), 'Keep purchase amounts out of targeted retail updates');
$emptyProductMappings = $draft + ['mappings' => ['manufacturer' => [], 'deliveryTime' => [], 'unit' => []]];
same($normalized, SetupConfiguration::normalize($emptyProductMappings), 'Empty product mappings preserve existing draft revisions');
$manufacturerId = str_repeat('b', 32);
$deliveryTimeId = str_repeat('c', 32);
$unitId = str_repeat('d', 32);
$productMappings = ['manufacturer' => [['plentyId' => '5', 'shopwareId' => $manufacturerId]],
    'deliveryTime' => [['plentyId' => '2', 'shopwareId' => $deliveryTimeId]],
    'unit' => [['plentyId' => '4', 'shopwareId' => $unitId]]];
$mappedDraft = SetupConfiguration::normalize($draft + ['mappings' => $productMappings]);
same($productMappings, array_intersect_key($mappedDraft['mappings'], $productMappings), 'Product references survive normalization');
same($mappedDraft, SetupConfiguration::normalize($mappedDraft), 'Product references survive a saved-draft round trip');
rejected(fn () => SetupConfiguration::normalize($draft + ['mappings' => ['unit' => [['plentyId' => '4', 'shopwareId' => 'not-a-uuid']]]]), 'mappings');
$orderedDraft = array_replace($draft, [
    'channelAssignments' => [
        ['shopwareSalesChannelId' => 'b', 'plentyReferrerId' => 2.45],
        ['shopwareSalesChannelId' => 'a', 'plentyReferrerId' => 2.46],
    ],
    'mappings' => ['tax' => [['plentyId' => 'a', 'shopwareId' => 'c'], ['plentyId' => 'b', 'shopwareId' => 'd']]],
]);
$shuffled = $orderedDraft;
$shuffled['channelAssignments'] = array_reverse($shuffled['channelAssignments']);
$shuffled['mappings']['tax'] = array_reverse($shuffled['mappings']['tax']);
same(SetupConfiguration::normalize($orderedDraft), SetupConfiguration::normalize($shuffled), 'Canonical mapping order');
rejected(fn () => SetupConfiguration::normalize($draft + ['clientSecret' => 'placeholder']), 'unexpected_field');
rejected(fn () => SetupConfiguration::normalize(array_replace($draft, ['shopwareUrl' => 'https://user:pass@shopware.example.org'])), 'shopwareUrl');
rejected(fn () => SetupConfiguration::normalize(array_replace($draft, ['shopwareUrl' => 'http://192.168.10.2'])), 'shopwareUrl');
$relay = SetupConfiguration::normalize(array_replace($draft, ['shopwareUrl' => 'http://192.168.10.2:80/', 'transport' => 'lanRelay']));
same('http://192.168.10.2', $relay['shopwareUrl'], 'LAN relay URL');
$localRelay = SetupConfiguration::normalize(array_replace($draft, ['shopwareUrl' => null, 'transport' => 'lanRelay']));
same(null, $localRelay['shopwareUrl'], 'The LAN relay can keep its target address locally');
same($localRelay, SetupConfiguration::normalize($localRelay), 'Locally configured relay round trip');
rejected(fn () => SetupConfiguration::normalize(array_replace($draft, ['shopwareUrl' => null])), 'shopwareUrl');
rejected(fn () => SetupConfiguration::normalize(array_replace($draft, ['shopwareUrl' => 'http://localhost', 'transport' => 'lanRelay'])), 'shopwareUrl');
rejected(fn () => SetupConfiguration::normalize(array_replace($draft, ['jobs' => ['images' => 'false']])), 'jobs');
rejected(fn () => SetupConfiguration::normalize(array_replace($draft, ['plentyClientId' => 0])), 'plentyClientId');
same($normalized, SetupConfiguration::normalize($draft + ['productOverrides' => []]), 'An empty override list preserves old revisions');
$orderDraft = $draft;
$orderDraft['jobs']['orders'] = true;
$orderWithoutSettings = SetupConfiguration::normalize($orderDraft);
same(true, in_array('order_import_settings_required', SetupConfiguration::warnings($orderWithoutSettings), true),
    'An order job needs explicit destination settings before release');
$orderDraft['orderImport'] = ['locationId' => 4, 'warehouseId' => 3, 'statusId' => 3, 'currency' => 'EUR'];
$orderConfigured = SetupConfiguration::normalize($orderDraft);
same(3.0, $orderConfigured['orderImport']['statusId'], 'Canonical order status');
same($orderConfigured, SetupConfiguration::normalize($orderConfigured), 'Order destination settings round trip');
$paymentDraft = $orderDraft;
$paymentDraft['mappings']['payment'] = [['plentyId' => '4', 'shopwareId' => str_repeat('f', 32), 'importPaid' => true]];
$paidConfiguration = SetupConfiguration::normalize($paymentDraft);
same(true, $paidConfiguration['mappings']['payment'][0]['importPaid'], 'The booking flag belongs to a payment mapping');
$providerDraft = $paymentDraft;
$providerDraft['mappings']['payment'][0]['providerReferenceType'] = 'stripe';
same('stripe', SetupConfiguration::normalize($providerDraft)['mappings']['payment'][0]['providerReferenceType'],
    'Keep the selected provider reference profile');
$providerDraft['mappings']['payment'][0]['providerReferenceType'] = 'unlisted';
rejected(fn () => SetupConfiguration::normalize($providerDraft), 'payment_provider_reference_mapping_invalid');
$providerDraft['mappings']['payment'][0]['providerReferenceType'] = 'paypal';
$providerDraft['mappings']['payment'][0]['importPaid'] = false;
rejected(fn () => SetupConfiguration::normalize($providerDraft), 'payment_provider_reference_mapping_invalid');
$amazonDraft = $shipmentDraft + ['exportAmazonPayReference' => true];
$amazonDraft['mappings']['payment'] = [['plentyId' => '4', 'shopwareId' => $shipmentChannel, 'importPaid' => true, 'providerReferenceType' => 'amazonPay']];
$amazonDraft = SetupConfiguration::normalize($amazonDraft);
$amazonSale = $shipmentSale;
$amazonSale['properties'] = array_values(array_filter($amazonSale['properties'], static fn (array $property): bool => $property['typeId'] !== 3));
$amazonSale['properties'][] = ['typeId' => 3, 'value' => '4'];
$amazonScope = ShipmentOrder::scope($amazonSale, $amazonSale, 'amazonPayReference');
same($shipmentChannel, ShipmentOrder::channel($amazonScope, $amazonDraft, 'amazonPayReference'), 'Scope the Amazon Pay event to its configured payment method and channel');
same(null, ShipmentOrder::channel(array_replace($amazonScope, ['paymentMethod' => '6']), $amazonDraft, 'amazonPayReference'),
    'Ignore other payment methods for the Amazon Pay event');
same(true, in_array('amazon_pay_reference_setup_required', SetupConfiguration::warnings(SetupConfiguration::normalize(
    $shipmentDraft + ['exportAmazonPayReference' => true])), true), 'Amazon Pay forwarding needs the provider mapping');
same($paidConfiguration, SetupConfiguration::normalize($paidConfiguration), 'The booking flag survives storing a draft');
$paymentDraft['mappings']['payment'][0]['importCaptures'] = true;
same(true, SetupConfiguration::normalize($paymentDraft)['mappings']['payment'][0]['importCaptures'],
    'An opted-in payment mapping can transfer individual captures');
$paymentDraft['mappings']['payment'][0]['importRefunds'] = true;
same(true, SetupConfiguration::normalize($paymentDraft)['mappings']['payment'][0]['importRefunds'],
    'A capture-enabled mapping can book refunds');
$paymentDraft['mappings']['payment'][0]['importCaptures'] = false;
rejected(fn () => SetupConfiguration::normalize($paymentDraft), 'payment_import_mapping_invalid');
unset($paymentDraft['mappings']['payment'][0]['importRefunds']);
$paymentDraft['mappings']['payment'][0]['importCaptures'] = true;
$paymentDraft['mappings']['payment'][0]['importPaid'] = false;
rejected(fn () => SetupConfiguration::normalize($paymentDraft), 'payment_import_mapping_invalid');
unset($paymentDraft['mappings']['payment'][0]['importCaptures']);
$paymentDraft['mappings']['payment'][0]['importPaid'] = false;
same(false, isset(SetupConfiguration::normalize($paymentDraft)['mappings']['payment'][0]['importPaid']), 'Disabled is compatible with older drafts');
$paymentDraft['mappings']['payment'][0]['importPaid'] = 'true';
rejected(fn () => SetupConfiguration::normalize($paymentDraft), 'payment_import_mapping_invalid');
$overrideId = str_repeat('5', 32);
$overrides = SetupConfiguration::normalize($draft + ['productOverrides' => [
    ['variationId' => 91, 'shopwareId' => null], ['variationId' => 90, 'shopwareId' => $overrideId],
]])['productOverrides'];
same(90, $overrides[0]['variationId'], 'Canonical product override order');
rejected(fn () => SetupConfiguration::normalize($draft + ['productOverrides' => [
    ['variationId' => 90, 'shopwareId' => $overrideId], ['variationId' => 91, 'shopwareId' => $overrideId],
]]), 'productOverrides');

$image = ['id' => 4, 'source' => 'https://assets.example.org/1.jpg', 'sourceVersion' => 'r1',
    'position' => 0, 'isCover' => true, 'title' => 'Front view', 'alt' => 'Product from the front'];
$waiting = ImageWork::reconcile([], [$image], null);
same('waiting_for_product', $waiting[4]['state'], 'Remember image before product exists');
same([], ImageWork::reconcile($waiting, [], null), 'Drop never attached image that is no longer needed');
$ready = ImageWork::reconcile($waiting, [$image], 'product-id');
same('ready', $ready[4]['state'], 'Release only after product confirmation');
same($ready, ImageWork::reconcile($ready, [$image], 'product-id'), 'Do not duplicate image work');
rejected(fn () => ImageWork::confirm($ready[4], 'stale-revision', 'attachment-id', 'media-id'), 'stale_image_work');
$confirmed = [4 => ImageWork::confirm($ready[4], $ready[4]['revision'], 'attachment-id', 'media-id')];
same($confirmed, ImageWork::reconcile($confirmed, [$image], 'product-id'), 'Reconcile confirmed attachment');
same('detach_ready', ImageWork::reconcile($confirmed, [], 'product-id')[4]['state'], 'Detach previously owned attachment');
same('ready', ImageWork::reconcile($confirmed, [$image], 'replacement-id')[4]['state'], 'Refresh attachment after target changes');

$taxes = ['4' => str_repeat('2', 32)];
$currency = str_repeat('a', 32);
$variant = ['variationId' => '90', 'productNumber' => 'WW-90', 'name' => 'Test product',
    'plentyTaxId' => '4', 'stock' => '3', 'priceGross' => '12.00', 'priceNet' => '10.00'];
$firstProduct = ProductPreview::prepare($variant, $taxes, $currency, '1:demo');
$secondProduct = ProductPreview::prepare($variant, $taxes, $currency, '1:demo');
same($firstProduct, $secondProduct, 'Same catalogue data yields the same Shopware product ID');
same(3, $firstProduct['stock'], 'Numeric stock from catalogue');
same(null, $firstProduct['parentId'], 'Standalone product');
same(false, $firstProduct['active'], 'New catalogue product defaults to inactive');
$detailReferences = ['manufacturer' => [5 => $manufacturerId], 'deliveryTime' => [2 => $deliveryTimeId], 'unit' => [4 => $unitId]];
$extended = $variant + ['plentyManufacturerId' => '5', 'manufacturerNumber' => 'REF-90', 'plentyAvailabilityId' => 2,
    'plentyUnitId' => '4', 'weightGrams' => '1650', 'height' => 55, 'width' => 100, 'length' => 160, 'restockTime' => '0',
    'referenceUnit' => '1', 'purchaseUnit' => '0.5', 'isCloseout' => '0', 'purchaseSteps' => '0', 'maxPurchase' => '0',
    'metaTitle' => 'Produkt im Shop', 'metaDescription' => 'Optionaler Shoptext', 'keywords' => 'test, produkt',
    'packUnit' => 'Packung', 'packUnitPlural' => 'Packungen', 'releaseDate' => '2028-02-29T11:30:00+02:00'];
$payload = ProductPreview::batch([$extended], $taxes, $currency, '1:demo', [], null, $detailReferences)['products'][0];
same(1.65, $payload['weight'], 'Convert PlentyONE grams to Shopware kilograms');
same(55.0, $payload['height'], 'Dimensions remain in millimetres');
same($manufacturerId, $payload['manufacturerId'], 'Manufacturer comes from the connection mapping');
same($deliveryTimeId, $payload['deliveryTimeId'], 'Availability resolves to the mapped Shopware delivery time');
same($unitId, $payload['unitId'], 'Keep the Shopware unit separate from quantity fields');
same(0.5, $payload['purchaseUnit'], 'Keep fractional packaging quantities');
same(false, $payload['isCloseout'], 'Explicit false is passed through');
same(0, $payload['restockTime'], 'Explicit zero is passed through');
same(1, $payload['purchaseSteps'], 'A zero purchase step becomes the default of one');
same(true, array_key_exists('maxPurchase', $payload), 'A mapped zero can remove the purchase limit');
same(null, $payload['maxPurchase'], 'Zero maximum purchase is unlimited');
same('2028-02-29T09:30:00Z', $payload['releaseDate'], 'Normalize release timestamp to UTC');
same('Packungen', $payload['packUnitPlural'], 'Packaging label survives preparation');
same('Produkt im Shop', $payload['metaTitle'], 'SEO text survives preparation');
same($firstProduct, ProductPreview::prepare($variant + ['metaTitle' => '', 'plentyUnitId' => '0', 'height' => null],
    $taxes, $currency, '1:demo'), 'Empty catalogue detail fields preserve existing Shopware values');
same(['product_reference_unmapped:manufacturer', 'product_reference_unmapped:deliveryTime', 'product_reference_unmapped:unit'],
    ProductPreview::check($extended, $taxes)['issues'], 'Identify each missing product reference without an attempted write');
same(['product_field_invalid:height', 'product_field_invalid:releaseDate', 'product_purchase_range_invalid'],
    ProductPreview::check($variant + ['height' => '-1', 'releaseDate' => '2027-02-29', 'minPurchase' => '3', 'maxPurchase' => '2'], $taxes)['issues'],
    'Reject malformed physical values and incompatible purchase limits');
same([], ProductPreview::check($extended, $taxes, ['stocks' => true, 'prices' => false])['issues'],
    'Price and stock runs ignore independently maintained product details');
$links = ['category' => [1 => '1' . str_repeat('a', 31), 2 => '2' . str_repeat('a', 31)],
    'propertyOption' => [3 => '3' . str_repeat('a', 31)], 'tag' => [4 => '4' . str_repeat('a', 31)]];
$extendedLinks = $variant + ['plentyCategoryIds' => '2, 1, 2', 'plentyPropertySelectionIds' => '[3]', 'plentyTagIds' => [4]];
$linkPayload = ProductPreview::batch([$extendedLinks], $taxes, $currency, '1:demo', [], null, $links)['products'][0];
same(['category' => array_values($links['category']), 'propertyOption' => array_values($links['propertyOption']),
    'tag' => array_values($links['tag'])], $linkPayload['catalogueAssociations'], 'Catalogue links resolve native IDs, deduplicate and sort');
same(['tag' => []], ProductPreview::prepare($variant + ['plentyTagIds' => '[]', 'plentyCategoryIds' => [],
    'plentyPropertySelectionIds' => ''], $taxes, $currency, '1:demo')['catalogueAssociations'],
    'Only the explicitly empty group is eligible for removal');
same(['product_reference_unmapped:category', 'product_field_invalid:plentyTagIds'], ProductPreview::check(
    $variant + ['plentyCategoryIds' => '1,9', 'plentyTagIds' => '[false]'], $taxes, null, $links)['issues'],
    'One unmapped or malformed element cannot trim a partially configured association group');
same([], ProductPreview::check($extendedLinks, $taxes, ['stocks' => true, 'prices' => false])['issues'],
    'Stock runs do not depend on category, property or tag mappings');
$freeRules = [
    ['propertyId' => 78, 'values' => [['value' => ' Steel ', 'shopwareId' => $manufacturerId]]],
    ['propertyId' => 74, 'shopwareGroupId' => $unitId],
];
$freeDraft = SetupConfiguration::normalize($draft + ['dynamicProperties' => $freeRules]);
same($normalized, SetupConfiguration::normalize($draft + ['dynamicProperties' => []]), 'An empty dynamic property section preserves the old revision');
same($normalized, SetupConfiguration::normalize($draft + ['exportCrossSelling' => false]), 'Opting out preserves the old revision');
same(true, SetupConfiguration::normalize($draft + ['exportCrossSelling' => true])['exportCrossSelling'], 'Explicitly opt into cross-selling');
rejected(fn () => SetupConfiguration::normalize($draft + ['exportCrossSelling' => 'false']), 'exportCrossSelling');
same($freeDraft, SetupConfiguration::normalize($freeDraft), 'Dynamic property rules survive a draft round trip');
same($freeDraft, SetupConfiguration::normalize($draft + ['dynamicProperties' => array_reverse($freeRules)]), 'Dynamic property rules are canonical');
rejected(fn () => SetupConfiguration::normalize($draft + ['dynamicProperties' => [$freeRules[0], $freeRules[0]]]), 'dynamicProperties');
$autoGroupDraft = SetupConfiguration::normalize($draft + ['dynamicProperties' => [['propertyId' => 78, 'createShopwareGroup' => true]]]);
same(true, $autoGroupDraft['dynamicProperties'][0]['createShopwareGroup'], 'Automatic groups require an explicit choice');
same($autoGroupDraft, SetupConfiguration::normalize($autoGroupDraft), 'Automatic group rules survive a draft round trip');
rejected(fn () => SetupConfiguration::normalize($draft + ['dynamicProperties' => [$freeRules[1] + ['createShopwareGroup' => true]]]), 'dynamicProperties');
$freeReferences = $links + ['dynamicPropertyRules' => [
    78 => ['language' => 'de', 'valuesByName' => ['Steel' => $manufacturerId], 'shopwareGroupId' => null],
    74 => ['language' => 'de', 'valuesByName' => [], 'shopwareGroupId' => $unitId],
]];
$freeRow = $variant + ['_dynamicPropertyRows' => [
    ['propertyId' => 78, 'property' => ['cast' => 'text'], 'value' => null, 'values' => [
        ['lang' => 'en', 'value' => 'Steel EN'], ['lang' => 'de', 'value' => ' Steel '],
    ]],
    ['propertyId' => 74, 'property' => ['cast' => 'float'], 'value' => 0],
]];
same(['product_property_selection_scope_required'], ProductPreview::check($freeRow, $taxes, null, $freeReferences)['issues'],
    'Dynamic options require an explicit complete property scope');
$freeRow['plentyPropertySelectionIds'] = '[3]';
$freePreview = ProductPreview::batch([$freeRow], $taxes, $currency, '1:demo', [], null, $freeReferences);
same([$links['propertyOption'][3], $manufacturerId], $freePreview['products'][0]['catalogueAssociations']['propertyOption'],
    'Merge explicit free-value mappings with native selection mappings');
same([['shopwareGroupId' => $unitId, 'value' => '0']], $freePreview['products'][0]['dynamicPropertyOptions'],
    'Preserve numeric zero as a valid automatic Shopware option');
$freeRow['_dynamicPropertyRows'][0]['values'][1]['value'] = 'Wood';
$freePreview = ProductPreview::batch([$freeRow], $taxes, $currency, '1:demo', [], null, $freeReferences);
same([], $freePreview['products'], 'Block product writes on unmapped free values');
same(['product_dynamic_property_unmapped:78'], $freePreview['entries'][0]['issues'], 'Name the property with an unmapped value');
same([['propertyId' => 78, 'value' => 'Wood']], $freePreview['entries'][0]['unmappedDynamicProperties'], 'Show the exact unmapped value in the preview');
$freeReferences['dynamicPropertyRules'][78]['createShopwareGroup'] = true;
same(['product_dynamic_property_group_name_missing:78'], ProductPreview::check($freeRow, $taxes, null, $freeReferences)['issues'],
    'Require a real source label before provisioning a group');
$freeRow['_dynamicPropertyRows'][0]['property']['names'] = [['lang' => 'en', 'name' => 'Material'], ['lang' => 'de', 'name' => 'Werkstoff']];
$autoPreview = ProductPreview::batch([$freeRow], $taxes, $currency, '1:demo', [], null, $freeReferences);
same(['name' => 'Werkstoff', 'translations' => [['language' => 'de', 'name' => 'Werkstoff'], ['language' => 'en', 'name' => 'Material']]],
    $autoPreview['products'][0]['dynamicPropertyOptions'][0]['group'], 'A free value can provision a translated property group');
$freeRow['_dynamicPropertyRows'][0]['values'][0]['value'] = 'Wood EN';
$autoPreview = ProductPreview::batch([$freeRow], $taxes, $currency, '1:demo', [], null, $freeReferences);
same([['language' => 'de', 'name' => 'Wood'], ['language' => 'en', 'name' => 'Wood EN']],
    $autoPreview['products'][0]['dynamicPropertyOptions'][0]['translations'], 'Copy only identifiable names for the same free option');
$freeRow['_dynamicPropertyRows'][0]['values'][] = ['lang' => 'en', 'value' => 'Another option'];
$ambiguous = ProductPreview::batch([$freeRow], $taxes, $currency, '1:demo', [], null, $freeReferences);
same(false, isset($ambiguous['products'][0]['dynamicPropertyOptions'][0]['translations']), 'Do not pair ambiguous localized values by position');
array_pop($freeRow['_dynamicPropertyRows'][0]['values']);
$freeRow['_dynamicPropertyRows'][0]['values'][1]['value'] = ' Steel ';
$manualPreview = ProductPreview::batch([$freeRow], $taxes, $currency, '1:demo', [], null, $freeReferences);
same([['shopwareGroupId' => $unitId, 'value' => '0']], $manualPreview['products'][0]['dynamicPropertyOptions'],
    'Explicit value mappings take priority over automatic group creation');
$child = array_replace($variant, ['variationId' => '91', 'parentVariationId' => '90', 'productNumber' => 'WW-91']);
same(['variant_options_required'], ProductPreview::check($child, $taxes)['issues'], 'Reject variant without target options');
$child['optionIds'] = [str_repeat('b', 32)];
$childProduct = ProductPreview::prepare($child, $taxes, $currency, '1:demo');
same($firstProduct['id'], $childProduct['parentId'], 'Link variant with its deterministic parent ID');
same([['id' => str_repeat('b', 32)]], $childProduct['options'], 'Transfer known option references');
same(['tax_mapping_required'], ProductPreview::check($variant, [])['issues'], 'Reject unmapped tax');
$invalidParent = array_replace($variant, ['parentVariationId' => 'unknown']);
same(['parent_variation_id_invalid'], ProductPreview::check($invalidParent, $taxes)['issues'],
    'An invalid parent cannot turn a variation into a standalone product');
$duplicate = array_replace($variant, ['variationId' => '92', 'productNumber' => 'ww-90', 'plentyTaxId' => '7']);
$duplicatePlan = ProductPreview::batch([$variant, $duplicate], $taxes, $currency, '1:demo');
same([], $duplicatePlan['products'], 'Both ambiguous product numbers are withheld');
same(['duplicate_catalogue_entry'], $duplicatePlan['entries'][0]['issues'], 'Report the first duplicate as well');
$reorderedPlan = ProductPreview::batch([$child, $variant], $taxes, $currency, '1:demo');
same($firstProduct['id'], $reorderedPlan['products'][0]['id'], 'Prepare the main product before its variants');
same($childProduct['options'][0]['id'], $reorderedPlan['products'][0]['configuratorSettings'][0]['optionId'],
    'Prepare the main product with its child option');
$overridePlan = ProductPreview::batch([$child, $variant], $taxes, $currency, '1:demo', [90 => $overrideId]);
same($overrideId, $overridePlan['products'][0]['id'], 'A manually mapped existing product replaces the generated target');
same($overrideId, $overridePlan['products'][1]['parentId'], 'Variants reference the manually mapped parent');
same([$overrideId], $overridePlan['existingProductIds'], 'The relay must confirm the explicitly mapped product already exists');
$copyRow = $variant + ['_mainCopy' => ['override' => str_repeat('9', 32), 'options' => [str_repeat('c', 32)]]];
$copyPlan = ProductPreview::batch([$child, $copyRow], $taxes, $currency, '1:demo', [90 => $overrideId]);
same('WW-90_COPY', $copyPlan['products'][0]['productNumber'], 'Keep the legacy suffix on the main Shopware record');
same(['id' => str_repeat('9', 32), 'productNumber' => 'WW-90', 'options' => [['id' => str_repeat('c', 32)]],
    'existingOnly' => true, 'optionProvisioning' => []], $copyPlan['products'][0]['mainVariationCopy'], 'Keep the selected copy identity and source option');
same($overrideId, $copyPlan['products'][1]['parentId'], 'Other variants still reference the parent');
same(2, $copyPlan['validCount'], 'A copy and its parent share one source-variation result');
$copyPrices = ProductPreview::batch([$copyRow], [], null, '1:demo', [90 => $overrideId], ['stocks' => true, 'prices' => false]);
same(['id' => str_repeat('9', 32), 'productNumber' => 'WW-90'], $copyPrices['products'][0]['mainVariationCopy'], 'Stock has the same copy identity');
$collidingCopy = ProductPreview::batch([$copyRow, $duplicate], $taxes, $currency, '1:demo');
same([], $collidingCopy['products'], 'A copy number cannot collide with another catalogue row');
$longCopyNumber = ProductPreview::check(array_replace($copyRow, ['productNumber' => str_repeat('a', 60)]), $taxes);
same(['main_copy_product_number_invalid'], $longCopyNumber['issues'], 'Count the parent suffix towards the SKU length');
$excludedPlan = ProductPreview::batch([$variant, $child], $taxes, $currency, '1:demo', [90 => null]);
same(1, $excludedPlan['skippedCount'], 'A manually excluded product is counted separately');
same([], $excludedPlan['products'], 'An excluded parent and its dependent variant are withheld');
same(['parent_export_excluded'], $excludedPlan['entries'][1]['issues'], 'Explain the missing parent to the operator');
$stockOnly = ProductPreview::batch([['variationId' => '90', 'productNumber' => 'WW-90', 'stock' => '-2']],
    [], null, '1:demo', [], ['stocks' => true, 'prices' => false]);
same([['id' => $firstProduct['id'], 'productNumber' => 'WW-90', 'stock' => 0]], $stockOnly['products'],
    'A stock-only job sends sellable stock without requiring price, name or tax');
foreach ([0.0, '0.0000'] as $zeroStock) {
    $builtInStock = ProductPreview::batch([array_replace($variant, ['stock' => $zeroStock])], $taxes, $currency, '1:demo');
    same(0, $builtInStock['products'][0]['stock'], 'A whole native warehouse result is a valid Shopware quantity');
}
same(['stock_invalid'], ProductPreview::check(array_replace($variant, ['stock' => 1.5]), $taxes)['issues'],
    'Fractional stock may not be silently sent as a smaller Shopware quantity');
$english = str_repeat('b', 32);
$localeConfig = [['shopwareLanguageId' => $english, 'catalogueId' => 'catalogue-en']];
same($normalized, SetupConfiguration::normalize($draft + ['translationCatalogues' => []]), 'Existing draft revisions keep their prior shape');
same($localeConfig, SetupConfiguration::normalize($draft + ['translationCatalogues' => $localeConfig])['translationCatalogues'],
    'The translation catalogue is explicitly scoped to a Shopware language');
rejected(fn () => SetupConfiguration::normalize($draft + ['translationCatalogues' => [['shopwareLanguageId' => ProductTranslationPlan::SYSTEM_LANGUAGE,
    'catalogueId' => 'catalogue-de']]]), 'translationCatalogues');
$translationEntries = ProductTranslationPlan::rows([array_replace($variant, ['name' => ' English name ', 'description' => '',
    'customSearchKeywords' => "Keyword, Second\nKeyword", 'translationCustomFields' => '{"foo":null,"bar":[true,1]}'])], [90 => $overrideId], '1:demo');
same($overrideId, $translationEntries[0]['productId'], 'Locate the existing Shopware product through the regular product override');
same(['name' => 'English name', 'customSearchKeywords' => ['Keyword', 'Second'], 'customFields' => ['foo' => null, 'bar' => [true, 1]]],
    $translationEntries[0]['fields'], 'Normalize locale data without clearing unmapped translated fields');
$storefrontTranslation = ProductTranslationPlan::rows([array_replace($variant, ['plentyTechnicalData' => '<em>English specification</em>'])], [], '1:demo');
same(['plentymarkets_technicalData' => '<em>English specification</em>'], $storefrontTranslation[0]['fields']['customFields'],
    'Send technical data in the language selected for the translation catalogue');
same(true, ProductTranslationPlan::rows([$child], [90 => null], '1:demo')[0]['skipped'], 'An excluded main product also excludes its translated variant');
same(['duplicate_translation_product'], ProductTranslationPlan::rows([$variant, $variant], [], '1:demo')[0]['issues'],
    'A page of translations cannot write conflicting rows for the same product');
$priceOnlyRow = ['variationId' => '90', 'productNumber' => 'WW-90', 'priceGross' => '11.50', 'priceNet' => '9.66'];
$priceOnly = ProductPreview::batch([$priceOnlyRow], [], $currency, '1:demo', [90 => $overrideId],
    ['stocks' => false, 'prices' => true]);
same([['id' => $overrideId, 'productNumber' => 'WW-90', 'price' => [
    'currencyId' => $currency, 'gross' => 11.5, 'net' => 9.66, 'linked' => false,
]]], $priceOnly['products'], 'Prices use the same explicit product IDs without modifying stock or catalogue data');
$priceDraft = $draft;
$priceDraft['jobs']['prices'] = true;
same(true, in_array('price_currency_required', SetupConfiguration::warnings(SetupConfiguration::normalize($priceDraft)), true),
    'The price job requires a declared Shopware currency');

$run = ['runKey' => str_repeat('c', 32), 'startedAt' => 100, 'finishedAt' => 101,
    'counts' => ['scanned' => 2, 'valid' => 1, 'confirmed' => 1, 'failed' => 0,
        'imagesWaiting' => 0, 'imagesConfirmed' => 1, 'imagesFailed' => 0]];
same('partial', RunReport::normalize($run)['status'], 'A rejected row remains visible in a partial run');
same($run['runKey'], RunReport::normalize($run)['runKey'], 'The external run key survives normalization');
$complete = $run;
$complete['counts']['scanned'] = 1;
same('completed', RunReport::normalize($complete)['status'], 'All products and images confirmed');
$window = ['installationId' => str_repeat('a', 32), 'catalogueFingerprint' => str_repeat('b', 64), 'updatedSince' => 80];
same($window, RunReport::normalize($complete + ['catalogueSync' => $window])['catalogueSync'], 'Keep the product export window on a run');
rejected(fn () => RunReport::normalize($complete + ['catalogueSync' => array_replace($window, ['updatedSince' => 100])]),
    'run_catalogue_sync_invalid');
rejected(fn () => RunReport::normalize($complete + ['catalogueSync' => $window, 'retryId' => str_repeat('a', 64)]),
    'run_catalogue_sync_invalid');
$imagesRun = $complete + ['job' => 'images'];
$imagesRun['counts']['imagesDetached'] = 1;
same('images', RunReport::normalize($imagesRun)['job'], 'Distinguish a stand-alone image run from the catalogue');
same(1, RunReport::normalize($imagesRun)['counts']['imagesDetached'], 'Report detached image assignments');
$priceRun = $complete + ['job' => 'price-stock'];
$priceRun['counts']['imagesConfirmed'] = 0;
$priceRun['counts']['unchanged'] = 1;
same('price-stock', RunReport::normalize($priceRun)['job'], 'Distinguish price and stock runs from full catalogue runs');
same(1, RunReport::normalize($priceRun)['counts']['unchanged'], 'Count confirmed products that did not require a write');
$incomplete = $complete;
$incomplete['counts']['confirmed'] = 0;
rejected(fn () => RunReport::normalize($incomplete), 'run_count_inconsistent');
$empty = $complete;
$empty['counts'] = array_fill_keys(array_keys($complete['counts']), 0);
same('no_work', RunReport::normalize($empty)['status'], 'An empty catalogue is visible in the run history');
same([['code' => 'no_source_rows']], RunReport::diagnosis(RunReport::normalize($empty)), 'A full catalogue with zero rows is diagnosed');
same([['code' => 'no_changed_rows']], RunReport::diagnosis(RunReport::normalize($empty + ['catalogueSync' => $window])),
    'An empty delta explains the absence of changed rows');
$excludedRun = $empty;
$excludedRun['counts']['scanned'] = $excludedRun['counts']['skipped'] = 1;
same('no_work', RunReport::normalize($excludedRun)['status'], 'An intentionally excluded row is not a failure');
same([['code' => 'all_rows_skipped', 'count' => 1]], RunReport::diagnosis(RunReport::normalize($excludedRun)), 'Skipped variants receive their own diagnosis');
$waitingImages = $excludedRun + ['job' => 'images'];
$waitingImages['counts']['imagesWaiting'] = 3;
same([['code' => 'images_waiting_for_product', 'count' => 3]], RunReport::diagnosis(RunReport::normalize($waitingImages)),
    'Images waiting on product creation can be visible even when the run has no work');
$issueSummary = ['entries' => [['phase' => 'validation', 'code' => 'name_required', 'count' => 1]], 'otherCount' => 0];
$withIssueSummary = RunReport::normalize($run + ['catalogueIssueSummary' => $issueSummary]);
same($issueSummary, $withIssueSummary['catalogueIssueSummary'], 'Persist catalogue observations without product identifiers');
same([['code' => 'invalid_rows', 'count' => 1]], RunReport::diagnosis($withIssueSummary), 'Distinguish source validation from transfer failures');
rejected(fn () => RunReport::normalize($run + ['catalogueIssueSummary' => ['entries' => array_merge($issueSummary['entries'], $issueSummary['entries']), 'otherCount' => 0]]),
    'run_catalogue_issues_invalid');
$interrupted = $complete + ['interruption' => 'catalogue_page_repeated'];
same('interrupted', RunReport::normalize($interrupted)['status'], 'Interrupted multi-page runs retain actual counters');
same([['code' => 'interrupted', 'reason' => 'catalogue_page_repeated']], RunReport::diagnosis(RunReport::normalize($interrupted)),
    'An interruption carries its own reason without guessing why a run was empty');
$blockedOrders = $empty + ['job' => 'orders'];
$blockedOrders['counts']['scanned'] = $blockedOrders['counts']['valid'] = $blockedOrders['counts']['failed'] = 2;
$failure = ['orderId' => str_repeat('a', 32), 'code' => 'order_coupon_tax_allocation_unsupported'];
$report = RunReport::normalize($blockedOrders + ['orderFailures' => [$failure + ['extra' => 'ignored']]]);
same('failed', $report['status'], 'An order run can fail without a worker interruption');
same([$failure], $report['orderFailures'], 'Retain the diagnostic and order ID, dropping additional fields');
rejected(fn () => RunReport::normalize($blockedOrders + ['orderFailures' => [$failure, $failure]]), 'run_order_failures_invalid');
rejected(fn () => RunReport::normalize($blockedOrders + ['orderFailures' => [['orderId' => 'bad', 'code' => 'error']]]),
    'run_order_failures_invalid');
rejected(fn () => RunReport::normalize($empty + ['orderFailures' => []]), 'run_order_failures_invalid');
same(false, array_key_exists('orderFailures', RunReport::normalize($blockedOrders)), 'Previous order reports remain readable');
$blockedReferences = $empty + ['job' => 'reference-data'];
$blockedReferences['counts']['scanned'] = $blockedReferences['counts']['valid'] = $blockedReferences['counts']['failed'] = 1;
$referenceFailure = ['kind' => 'unit', 'plentyId' => 3, 'code' => 'reference_source_unavailable'];
$referenceReport = RunReport::normalize($blockedReferences + ['referenceFailures' => [$referenceFailure]]);
same('failed', $referenceReport['status'], 'Reference data runs record a failed source without an interruption');
same([$referenceFailure], $referenceReport['referenceFailures'], 'Reference data failures retain the kind and PlentyONE ID');
rejected(fn () => RunReport::normalize($empty + ['referenceFailures' => []]), 'run_reference_failures_invalid');

$issueObservation = [
    'runKey' => str_repeat('d', 32), 'page' => 1, 'observedAt' => 110,
    'entries' => [[
        'job' => 'images', 'phase' => 'media', 'variationId' => 13623, 'productNumber' => 'TEST-DIAGNOSTIC',
        'row' => 1, 'errors' => [
            ['code' => 'shopware_http_503', 'imageId' => 24],
            ['code' => 'image_assignment_conflict', 'imageId' => 15],
            ['code' => 'shopware_http_503', 'imageId' => 24],
        ],
    ]],
];
$observed = IssueInput::batch($issueObservation, 111);
same('variation:13623', $observed['entries'][0]['subject'], 'Variation ID anchors the observation across runs');
same([['code' => 'image_assignment_conflict', 'imageId' => 15], ['code' => 'shopware_http_503', 'imageId' => 24]],
    $observed['entries'][0]['errors'], 'Issue errors are deduplicated and have a stable order');
$issueObservation['entries'][0]['errors'][0]['code'] = 'https://example.test/shopware/raw';
rejected(fn () => IssueInput::batch($issueObservation, 111), 'invalid_issue_error');
same(['state' => 'open', 'variationId' => 13623], IssueInput::filters(['variationId' => '13623', 'state' => 'open']),
    'Query filters normalize numeric IDs');
rejected(fn () => IssueInput::filters(['since' => 100, 'until' => 50]), 'invalid_issue_filter');
rejected(fn () => IssueInput::selection([]), 'invalid_issue_selection');
rejected(fn () => IssueInput::selection(['ids' => [], 'filters' => []]), 'invalid_issue_selection');
same(['filters' => [], 'ids' => []], IssueInput::selection(['filters' => []]), 'All records requires explicit empty filters');

same([8, 4], RetryInput::variationIds('8,4,8'), 'Target identifiers retain selection order while removing duplicates');
rejected(fn () => RetryInput::variationIds('0,8'), 'retry_variations_invalid');
rejected(fn () => RetryInput::variationIds('9007199254740992'), 'retry_variations_invalid');
$result = ['runId' => str_repeat('a', 64), 'outcomes' => [
    ['variationId' => 8, 'status' => 'confirmed'], ['variationId' => 4, 'status' => 'missing'],
]];
same('partial', RetryInput::result($result, [4, 8])['status'], 'A missing catalogue variation is not confirmed');
rejected(fn () => RetryInput::result($result, [8, 11]), 'retry_outcome_invalid');
same('interrupted', RetryInput::result(['interruption' => 'retry_connection_changed', 'outcomes' => []], [4, 8])['status'],
    'An interruption can lack a report and unfinished outcomes');
$complete['retryId'] = str_repeat('b', 64);
same($complete['retryId'], RunReport::normalize($complete)['retryId'], 'Run history links back to a retry');

$schedule = new AutomationSchedule([]);
$automationConnection = ['status' => 'active', 'revision' => str_repeat('c', 64), 'stateVersion' => str_repeat('d', 64)];
$available = ['catalogue' => true, 'price-stock' => true, 'images' => true, 'orders' => true, 'reference-data' => true];
$w1 = str_repeat('a', 32);
$w2 = str_repeat('b', 32);
same('not_seen', $schedule->status($automationConnection, $available, 100)['relayContact']['status'], 'A connection without a relay contact has its own status');
$interval = AutomationInput::settings(['job' => 'catalogue', 'intervalMinutes' => 1, 'expectedVersion' => null]);
same(null, $schedule->configure($interval, 100), 'Saving an interval schedules the first run in the future');
same(null, $schedule->claim('test', $w1, $automationConnection, $available, false, false, 159), 'Claim only when due');
$timed = $schedule->claim('test', $w1, $automationConnection, $available, false, false, 160);
same('schedule', $timed['trigger'], 'Scheduled trigger is recorded');
same($timed, $schedule->claim('test', $w1, $automationConnection, $available, false, false, 161), 'Repeated claim returns the same lease');
same(null, $schedule->claim('test', $w2, $automationConnection, $available, false, false, 161), 'One job per connection');
$manual = AutomationInput::start(['job' => 'images', 'requestKey' => str_repeat('e', 32), 'expectedVersion' => null]);
same(null, $schedule->start($manual, $automationConnection, $available, 162), 'Manual request queues during another run');
same(null, $schedule->start($manual, $automationConnection, $available, 163), 'Manual request can be retried after a lost response');
$completion = AutomationInput::result(['status' => 'completed', 'runId' => str_repeat('c', 64), 'confirmed' => 3]);
$finished = $schedule->finish($timed['id'], $w1, $automationConnection, $completion, 170);
same($finished, $schedule->finish($timed['id'], $w1, $automationConnection, $completion, 171), 'Finish is idempotent');
same(170, $schedule->status($automationConnection, $available, 171)['jobs'][0]['lastConfirmedAt'], 'Confirmed work has a separate time');
same(['status' => 'delayed', 'ageSeconds' => 181, 'recentWindowSeconds' => 180],
    $schedule->status($automationConnection, $available, 351)['relayContact'], 'A delayed relay displays its measured contact age');
$once = $schedule->claim('test', $w2, $automationConnection, $available, false, false, 172);
same('images', $once['job'], 'A manual start takes precedence');
same(['error' => 'automation_lease_lost'], $schedule->renew($once['id'], $w1, $automationConnection, 173), 'Other workers cannot renew');
$newRelease = ['stateVersion' => str_repeat('f', 64)] + $automationConnection;
same(['error' => 'automation_release_changed'], $schedule->renew($once['id'], $w2, $newRelease, 174), 'Resuming the same revision invalidates the old lease');
$autonomous = $schedule->claim('test', $w1, $newRelease, $available, false, false, 353);
$jobs = $schedule->status($newRelease, $available, 353)['jobs'];
same('automation_lease_expired', $jobs[2]['lastAttempt']['error'], 'Expired work is reported as interrupted');
same('catalogue', $autonomous['job'], 'A due job can proceed after a dead lease');
same('automation_settings_changed', $schedule->configure($interval, 354), 'Settings use an optimistic version');
rejected(fn () => AutomationInput::settings(['job' => 'orders', 'intervalMinutes' => 0, 'expectedVersion' => null]), 'automation_interval_invalid');
$orderSchedule = new AutomationSchedule([]);
$orderStart = AutomationInput::start(['job' => 'orders', 'requestKey' => str_repeat('f', 32), 'expectedVersion' => null]);
same(null, $orderSchedule->start($orderStart, $automationConnection, $available, 200), 'An order start can be queued');
same(null, $orderSchedule->claim('test', $w1, $automationConnection, $available, false, false, 201),
    'A relay without order writes cannot claim order work');
same('orders', $orderSchedule->claim('test', $w2, $automationConnection, $available, true, false, 202)['job'],
    'An order-capable relay can claim the held request');
$referenceSchedule = new AutomationSchedule([]);
$referenceStart = AutomationInput::start(['job' => 'reference-data', 'requestKey' => str_repeat('f', 32), 'expectedVersion' => null]);
same(null, $referenceSchedule->start($referenceStart, $automationConnection, $available, 200), 'A reference data job can be queued');
same('reference-data', $referenceSchedule->claim('test', $w1, $automationConnection, $available, false, false, 201)['job'],
    'Reference data can run with order writes disabled');

$originalDomain = SetupConfiguration::normalize($draft);
$newDomain = DomainChange::proposal($originalDomain, 'https://new-shop.example.test/');
same(array_replace($originalDomain, ['shopwareUrl' => 'https://new-shop.example.test']), $newDomain,
    'A domain change preserves the full configuration except the Shopware address');
rejected(fn () => DomainChange::proposal($originalDomain, $originalDomain['shopwareUrl']), 'domain_target_unchanged');
$install = str_repeat('a', 32);
$nonce = str_repeat('b', 32);
$observation = [
    'sourceUrl' => $originalDomain['shopwareUrl'], 'targetUrl' => $newDomain['shopwareUrl'],
    'sourceInstallation' => $install, 'targetInstallation' => $install, 'sourceProof' => $nonce, 'targetProof' => $nonce,
    'missing' => [],
];
$plan = ['targetUrl' => $newDomain['shopwareUrl']];
same('verified', DomainChange::observation($observation, $originalDomain, $plan, '', 100)['status'],
    'The same Shopware installation and live database proof verify');
$clone = array_replace($observation, ['targetProof' => null]);
same(['domain_database_mismatch'], DomainChange::observation($clone, $originalDomain, $plan, $install, 101)['issues'],
    'A cloned installation ID does not replace live database proof');
$missing = array_replace($observation, ['missing' => [['kind' => 'tax', 'id' => str_repeat('c', 32)]]]);
same(['domain_missing_targets'], DomainChange::observation($missing, $originalDomain, $plan, $install, 102)['issues'],
    'A missing mapped entity blocks switching to the verified database');
same(['domain_source_identity_changed'],
    DomainChange::observation($observation, $originalDomain, $plan, str_repeat('d', 32), 103)['issues'],
    'A previously pinned installation cannot be silently replaced');

echo "Setup, catalogue and image domain tests passed.\n";

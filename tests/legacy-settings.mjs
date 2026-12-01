// SPDX-License-Identifier: GPL-3.0-only

import assert from 'node:assert/strict';
import { inspectLegacySettings, listLegacySettings, withReviewedLegacySettings } from '../relay/legacy-settings.mjs';

const uid = n => n.toString(16).padStart(32, '0');
const revision = 'a'.repeat(64);
const target = 'https://shop.example.invalid';
const tax = { plentyId: '0', shopwareId: uid(20) };
const draft = { revision, configuration: {
    connectionKey: 'fixture', plentyClientId: 99, catalogueId: 'new-native-catalogue',
    channelAssignments: [], jobs: { products: false, stocks: true, orders: false },
    mappings: { tax: [tax], customerGroup: [{ plentyId: '7', shopwareId: uid(60) }] },
    productOverrides: [{ variationId: 11, shopwareId: null }],
} };
const source = {
    configuration_id: '13',
    channels: [
        { channelValue: uid(1), referrerValue: '8.02', webstoreValue: 99 },
        { channelValue: uid(3), referrerValue: '8.03', webstoreValue: 120 },
        { channelValue: uid(4), referrerValue: '-1', webstoreValue: 99 },
    ],
    match_tax: [{ taxId: 0, swTaxId: tax.shopwareId }],
    match_pm: [
        { paymentMethodId: 4, swPaymentMethodId: uid(7), paymentAllow: true, payment_filter: ['open'] },
        { paymentMethodId: 5, swPaymentMethodId: uid(8), paymentAllow: true, payment_filter: ['paid'] },
        { paymentMethodId: 6, swPaymentMethodId: uid(9), paymentAllow: false, payment_filter: ['open'] },
    ],
    match_sm: [
        { shippingMethodId: 8, swShippingMethodId: uid(10) },
        { shippingMethodId: 9, swShippingMethodId: uid(10) },
        { shippingMethodId: 10, swShippingMethodId: uid(11) },
    ],
    match_media: [{ mediaType: 'product', swMediaId: uid(21) }, { mediaType: 'category', swMediaId: uid(22) },
        { mediaType: 'manufacturer', swMediaId: uid(24) },
        { mediaType: 'file_type_properties', swMediaId: uid(23) }],
    match_class: [{ classId: 7, swClassId: uid(70) }, { classId: 8, swClassId: uid(80) }],
    match_rules: [
        { rule_id: uid(51), rule_quantity: null, sale_price_id: '22' },
        { rule_id: uid(51), rule_quantity: '4', sale_price_id: '21', sale_price_list_id: '23' },
        { independentlyReviewed: true },
    ],
    catalog_controls: { toggle: true },
    stock_controls: { toggle: true },
    order_controls: { toggle: true },
    cancellation_status_block: 6.1,
    cancellation_status_by_customer: '8.1000',
    cancellation_status_fallback: 8.2,
    item_cross_selling: 'true',
    variation_overwrite: true,
    import_all_images: '1',
    import_all_no_active_images: true,
    manufacturers_controls: { contact_fields: true },
    client_secret: 'fixture-not-to-be-exported',
};
const refs = { referrer: ['8.0200'], payment: ['4', '5', '6'], shipping: ['8', '9'], customerGroup: ['7', '8'],
    orderStatus: ['6.1000', '8.1', '8.20'] };
const read = async path => {
    if (path === 'wizards/psc-configuration-assistant/data') {
        return { wizardKey: 'psc-configuration-assistant', data: { 'https://legacy.example.invalid': source } };
    }
    if (path === 'items/sales_prices?itemsPerPage=100&page=1') {
        return { page: 1, isLastPage: true, entries: [21, 22, 23].map(id =>
            ({ id, type: id === 23 ? 'rrp' : 'default', currencies: [{ currency: 'EUR' }] })) };
    }
    const url = new URL(path, 'https://plenty.example.invalid');
    const kind = url.pathname.split('/').at(-1);
    if (!refs[kind]) throw new Error('unexpected_test_request');
    const page = Number(url.searchParams.get('page'));
    if (kind === 'referrer' && page === 1) return { kind, page, entries: [{ id: '8.03' }], hasNextPage: true };
    return { kind, page, entries: refs[kind].map(id => ({ id, label: 'Ignored name' })), hasNextPage: false };
};
let missing = new Set([uid(80)]);
let defaults = { countryCode: 'DE', currencyCode: 'EUR', shopwareCurrencyId: uid(305) };
const shop = {
    installationId: async () => uid(300),
    missingReferences: async (_kind, ids) => ids.filter(id => missing.has(id)),
    salesChannelPriceDefaults: async ids => new Map(ids.map(id => [id, defaults])),
};

assert.deepEqual(await listLegacySettings(read), [{ legacyConnectionId: 13, status: 'available' }]);
const preview = await inspectLegacySettings(draft, 13, target, read, shop);
assert.ok(!JSON.stringify(preview).includes('fixture-not-to-be-exported'));
assert.ok(!JSON.stringify(preview).includes('legacy.example.invalid'));
const numeric = (id, prefix = '8') => prefix + String(id).padStart(31, '0');
const scanKind = { kind: 'manufacturer' };
const scanShop = { ...shop,
    legacyNumericReferences: async kind => ({ kind, ids: [41, 42, 43, 44, 45].map(id => numeric(id)), nextCursor: null }),
    productReferenceNames: async (_kind, ids) => new Map(ids.flatMap(id => {
        if (id === numeric(43, '9')) return [[id, ['Existing 43']]];
        if (!id.startsWith('8')) return [];
        const label = id === numeric(42) ? 'Different name' : 'Existing ' + Number(id.slice(1));
        return [[id, [label]]];
    })),
};
const readScan = async path => {
    if (!path.startsWith('items/manufacturers/')) return read(path);
    const id = Number(path.split('/').at(-1));
    if (id === 41) throw new Error('not_found');
    return { id, name: 'Existing ' + id };
};
const scanDraft = structuredClone(draft);
scanDraft.configuration.mappings.manufacturer = [{ plentyId: '44', shopwareId: uid(44) }];
const reviewedScan = await inspectLegacySettings(scanDraft, 13, target, readScan, scanShop, scanKind);
assert.deepEqual(reviewedScan.shopwareReferences, { ...scanKind, nextCursor: null });
const scanRows = reviewedScan.records.filter(row => row.kind === 'manufacturer');
assert.deepEqual(scanRows.map(row => row.status), ['plenty_reference_missing', 'legacy_reference_name_mismatch',
    'legacy_mapping_ambiguous', 'existing_mapping_conflict', 'matched']);
assert.equal(scanRows[4].shopwareLabel, 'Existing 45');
const recovered = withReviewedLegacySettings(scanDraft, reviewedScan, { reviewId: reviewedScan.reviewId, ids: [scanRows[4].id] });
assert.deepEqual(recovered.mappings.manufacturer, [{ plentyId: '44', shopwareId: uid(44) }, { plentyId: '45', shopwareId: numeric(45) }]);
assert.throws(() => withReviewedLegacySettings(scanDraft, reviewedScan, { reviewId: reviewedScan.reviewId, ids: [scanRows[2].id] }),
    /legacy_settings_selection_unverified/);
assert.deepEqual(preview.manualReview, ['catalogue', 'order_import_rules', 'job_schedules', 'advanced_prices', 'non_product_media']);
const cancellation = preview.records.find(row => row.kind === 'orderCancellationImport');
assert.equal(cancellation.status, 'matched');
assert.deepEqual(cancellation.settings, { maxStatusId: 6.1, customerStatusId: 8.1, fallbackStatusId: 8.2 });
const cancellationSelection = { reviewId: preview.reviewId, ids: [cancellation.id] };
const withCancellation = withReviewedLegacySettings(draft, preview, cancellationSelection);
assert.deepEqual(withCancellation.orderCancellationImport, cancellation.settings);
assert.equal(withCancellation.jobs.orders, false);
const alreadyAssigned = await inspectLegacySettings({ revision, configuration: withCancellation }, 13, target, read, shop);
assert.equal(alreadyAssigned.records.find(row => row.kind === 'orderCancellationImport').status, 'already_assigned');
const manuallyAssigned = structuredClone(withCancellation);
manuallyAssigned.orderCancellationImport.fallbackStatusId = 8.3;
const conflict = await inspectLegacySettings({ revision, configuration: manuallyAssigned }, 13, target, read, shop);
assert.equal(conflict.records.find(row => row.kind === 'orderCancellationImport').status, 'existing_mapping_conflict');
const oldFallback = source.cancellation_status_fallback;
try {
    source.cancellation_status_fallback = 8.7;
    const missingStatus = await inspectLegacySettings(draft, 13, target, read, shop);
    assert.equal(missingStatus.records.find(row => row.kind === 'orderCancellationImport').status, 'plenty_reference_missing');
    assert.throws(() => withReviewedLegacySettings(draft, missingStatus, cancellationSelection), /legacy_settings_review_stale/);
    delete source.cancellation_status_fallback;
    const incomplete = await inspectLegacySettings(draft, 13, target, read, shop);
    assert.equal(incomplete.records.find(row => row.kind === 'orderCancellationImport').status, 'legacy_cancellation_status_invalid');
} finally {
    source.cancellation_status_fallback = oldFallback;
}
const status = (kind, id) => preview.records.find(row => row.kind === kind && (row.plentyId ?? row.job ?? row.option) === id)?.status;
const id = (kind, key) => preview.records.find(row => row.kind === kind && (row.plentyId ?? row.job ?? row.option) === key).id;
assert.equal(status('channel', '8.02'), 'matched');
assert.equal(status('channel', '8.03'), 'legacy_plenty_client_mismatch');
assert.ok(preview.records.some(row => row.status === 'legacy_referrer_requires_review'));
assert.equal(status('tax', '0'), 'already_assigned');
assert.equal(status('payment', '4'), 'matched');
assert.equal(status('payment', '5'), 'matched');
assert.equal(status('payment', '6'), 'matched');
const paymentReview = withReviewedLegacySettings(draft, preview, {
    reviewId: preview.reviewId, ids: ['4', '5', '6'].map(key => id('payment', key)),
});
assert.deepEqual(paymentReview.mappings.payment.sort((a, b) => a.plentyId.localeCompare(b.plentyId)), [
    { plentyId: '4', shopwareId: uid(7) }, { plentyId: '5', shopwareId: uid(8), importPaid: true },
    { plentyId: '6', shopwareId: uid(9) },
]);
const existingPaymentDraft = structuredClone(draft);
existingPaymentDraft.configuration.mappings.payment = [{ plentyId: '5', shopwareId: uid(8) }];
const existingPaymentReview = await inspectLegacySettings(existingPaymentDraft, 13, target, read, shop);
const paymentOption = existingPaymentReview.records.find(row => row.kind === 'payment' && row.plentyId === '5');
assert.equal(paymentOption.status, 'matched');
const enabledPayment = withReviewedLegacySettings(existingPaymentDraft, existingPaymentReview,
    { reviewId: existingPaymentReview.reviewId, ids: [paymentOption.id] });
assert.deepEqual(enabledPayment.mappings.payment, [{ plentyId: '5', shopwareId: uid(8), importPaid: true }]);
assert.equal(status('shipping', '8'), 'legacy_mapping_ambiguous');
assert.equal(status('shipping', '9'), 'legacy_mapping_ambiguous');
assert.equal(status('shipping', '10'), 'plenty_reference_missing');
assert.equal(status('customerGroup', '7'), 'existing_mapping_conflict');
assert.equal(status('customerGroup', '8'), 'shopware_reference_missing');
assert.equal(status('option', 'exportCrossSelling'), 'matched');
assert.equal(status('option', 'activateMainWithActiveVariants'), 'matched');
assert.equal(status('mediaFolder', 'productFiles'), 'matched');
const activationReview = withReviewedLegacySettings(draft, preview, { reviewId: preview.reviewId,
    ids: [id('option', 'activateMainWithActiveVariants'), id('mediaFolder', 'productFiles')] });
assert.equal(activationReview.activateMainWithActiveVariants, true);
assert.deepEqual(activationReview.mappings.mediaFolder, [{ plentyId: 'productFiles', shopwareId: uid(23) }]);
const imageOptions = ['ignoreProductImageAvailability', 'fallbackToAllItemImages'];
const imageReview = withReviewedLegacySettings(draft, preview, { reviewId: preview.reviewId,
    ids: imageOptions.map(option => id('option', option)) });
for (const option of imageOptions) {
    assert.equal(status('option', option), 'matched');
    assert.equal(imageReview[option], true);
    assert.equal(activationReview[option], undefined);
}
const manufacturerReview = withReviewedLegacySettings(draft, preview, { reviewId: preview.reviewId,
    ids: [id('option', 'exportManufacturerContacts'), id('mediaFolder', 'manufacturer')] });
assert.equal(manufacturerReview.exportManufacturerContacts, true);
assert.deepEqual(manufacturerReview.mappings.mediaFolder, [{ plentyId: 'manufacturer', shopwareId: uid(24) }]);
assert.equal(status('priceContext', '8.02'), 'matched');
assert.equal(preview.records.find(row => row.kind === 'priceContext' && row.shopwareId === uid(4)).status,
    'legacy_price_channel_unverified');
assert.ok(!preview.records.some(row => row.job === 'orders'));
const reviewed = { reviewId: preview.reviewId, ids: [id('job', 'products'), id('channel', '8.02'), id('mediaFolder', 'default')] };
const candidate = withReviewedLegacySettings(draft, preview, reviewed);
assert.deepEqual(candidate.channelAssignments, [{ shopwareSalesChannelId: uid(1), plentyReferrerId: 8.02 }]);
assert.deepEqual(candidate.mappings.mediaFolder, [{ plentyId: 'default', shopwareId: uid(21) }]);
assert.deepEqual(candidate.productOverrides, draft.configuration.productOverrides);
assert.deepEqual(candidate.mappings.customerGroup, draft.configuration.mappings.customerGroup);
assert.equal(candidate.catalogueId, draft.configuration.catalogueId);
assert.equal(candidate.jobs.orders, false);
assert.equal(candidate.jobs.products, true);
assert.equal(draft.configuration.jobs.products, false);
assert.equal(candidate.priceContexts, undefined);
const priceRecord = id('priceContext', '8.02');
assert.throws(() => withReviewedLegacySettings(draft, preview, { ...reviewed, ids: [priceRecord] }),
    /legacy_price_channel_requires_selection/);
const priceReview = { ...reviewed, ids: [priceRecord, ...reviewed.ids] };
assert.deepEqual(withReviewedLegacySettings(draft, preview, priceReview).priceContexts,
    [{ shopwareSalesChannelId: uid(1), ...defaults }]);
const advanced = preview.records.find(row => row.kind === 'advancedPriceRule' && row.shopwareId === uid(51));
assert.equal(advanced.status, 'legacy_price_rule_currency_requires_review');
const existing = { ...draft, configuration: { ...draft.configuration, channelAssignments: candidate.channelAssignments } };
const refreshed = await inspectLegacySettings(existing, 13, target, read, shop);
const standalone = refreshed.records.find(row => row.kind === 'priceContext' && row.plentyId === '8.02');
assert.deepEqual(withReviewedLegacySettings(existing, refreshed, { reviewId: refreshed.reviewId, ids: [standalone.id] }).priceContexts,
    [{ shopwareSalesChannelId: uid(1), ...defaults }]);
defaults = { ...defaults, countryCode: 'AT' };
const changedCountry = await inspectLegacySettings(draft, 13, target, read, shop);
assert.throws(() => withReviewedLegacySettings(draft, changedCountry, priceReview), /stale/);
assert.throws(() => withReviewedLegacySettings(draft, preview, { ...reviewed, ids: [id('shipping', '8')] }), /unverified/);
source.channels.unshift({ channelValue: uid(15), referrerValue: '8.05', webstoreValue: 99 });
refs.referrer.push('8.05');
const twoChannels = await inspectLegacySettings(draft, 13, target, read, shop);
const matchedChannels = twoChannels.records.filter(row => row.status === 'matched' && ['channel', 'priceContext'].includes(row.kind));
const selectedChannels = { reviewId: twoChannels.reviewId, ids: matchedChannels.map(row => row.id).reverse() };
assert.deepEqual(withReviewedLegacySettings(draft, twoChannels, selectedChannels).priceContexts.map(row => row.shopwareSalesChannelId),
    [uid(15), uid(1)]);
const invalidChannel = source.channels.pop();
const reviewedRules = await inspectLegacySettings(draft, 13, target, read, shop);
const ready = reviewedRules.records.find(row => row.kind === 'advancedPriceRule' && row.shopwareId === uid(51));
assert.equal(ready.status, 'matched');
assert.deepEqual(ready.tiers.map(row => [row.quantityEnd, row.salesPriceId, row.listPriceId]), [[4, 21, 23], [null, 22, null]]);
const migrated = withReviewedLegacySettings(draft, reviewedRules, { reviewId: reviewedRules.reviewId, ids: [ready.id] });
assert.deepEqual(migrated.advancedPrices, ready.tiers);
assert.equal(draft.configuration.advancedPrices, undefined);
const secondReview = await inspectLegacySettings({ ...draft, configuration: migrated }, 13, target, read, shop);
assert.equal(secondReview.records.find(row => row.kind === 'advancedPriceRule' && row.shopwareId === uid(51)).status, 'already_assigned');
source.channels.push(invalidChannel);
missing = new Set([uid(1)]);
const changed = await inspectLegacySettings(draft, 13, target, read, shop);
assert.throws(() => withReviewedLegacySettings(draft, changed, reviewed), /stale/);
await assert.rejects(inspectLegacySettings(draft, 14, target, read, shop), /source_missing/);
console.log('Legacy assistant settings verify both sites, preserve the current draft and reject stale or unverified proposals.');

// SPDX-License-Identifier: GPL-3.0-only

import assert from 'node:assert/strict';
import { inspectLegacyProducts, withReviewedOverrides } from '../relay/legacy-product-preflight.mjs';

const origin = 'https://shop.example.invalid';
const mapped = '1'.repeat(32);
const target = '2'.repeat(32);
const draft = { revision: 'a'.repeat(64), configuration: {
    connectionKey: 'legacy-test', label: 'Preserve settings', jobs: { products: false },
    productOverrides: [{ variationId: 12, shopwareId: mapped }, { variationId: 15, shopwareId: null }],
} };
const selection = { legacyMarketId: 7.25, legacyAccountId: 4, items: [
    { itemId: 10, variationId: 13, productNumber: 'LEGACY-13' },
    { itemId: 10, variationId: 14, productNumber: 'LEGACY-14' },
    { itemId: 10, variationId: 15, productNumber: 'LEGACY-15' },
] };
const sku = (variationId, value) => ({ variationId, marketId: 7.25, accountId: 4, sku: value });
const skus = { 13: [sku(13, target)], 14: [sku(14, mapped)], 15: [sku(15, target)] };
const plentyRead = async path => skus[path.split('/')[3]];
const shopware = { productNumberById: async id => id === target ? 'LEGACY-13' : null };
const report = await inspectLegacyProducts(draft, selection, origin, plentyRead, shopware);
assert.deepEqual(report.entries.map(row => row.status), ['matched', 'draft_override_conflict', 'draft_override_conflict']);
assert.match(report.reviewId, /^[a-f0-9]{64}$/);
assert.equal(report.reviewId, (await inspectLegacyProducts(draft, selection, origin, plentyRead, shopware)).reviewId);

const review = { reviewId: report.reviewId, variationIds: [13] };
const next = withReviewedOverrides(draft, report, review);
assert.deepEqual(next, { ...draft.configuration, productOverrides: [
    ...draft.configuration.productOverrides, { variationId: 13, shopwareId: target },
] });
assert.equal(draft.configuration.productOverrides.length, 2);
assert.throws(() => withReviewedOverrides(draft, report, { ...review, variationIds: [14] }), /selection_unverified/);
assert.throws(() => withReviewedOverrides(draft, report, { ...review, variationIds: [13, 13] }), /invalid_legacy_product_review_selection/);

const changed = await inspectLegacyProducts(draft, selection, origin, plentyRead, { productNumberById: async () => null });
assert.equal(changed.entries[0].status, 'target_missing');
assert.throws(() => withReviewedOverrides(draft, changed, review), /review_stale/);
const otherTarget = await inspectLegacyProducts(draft, selection, 'https://other.example.invalid', plentyRead, shopware);
assert.throws(() => withReviewedOverrides(draft, otherTarget, review), /review_stale/);

const id = value => String(value).padStart(32, '0');
const products = [
    { itemId: 10, variationId: 21, productNumber: 'MAIN' },
    { itemId: 10, variationId: 22, productNumber: 'RED' },
    { itemId: 10, variationId: 23, productNumber: 'BLUE' },
    { itemId: 10, variationId: 24, productNumber: 'OTHER-PARENT' },
];
const configurations = { ...draft, configuration: {
    ...draft.configuration, mappings: { tax: [{ plentyId: '4', shopwareId: id(10) }] },
} };
const variantSelection = { ...selection, items: products, includeVariantOptions: true };
const targetProducts = new Map([
    [id(121), { parentId: null, productNumber: 'MAIN', optionIds: [] }],
    [id(122), { parentId: id(121), productNumber: 'RED', optionIds: [id(31), id(41)] }],
    [id(123), { parentId: id(121), productNumber: 'BLUE', optionIds: [id(32), id(41)] }],
    [id(124), { parentId: id(125), productNumber: 'OTHER-PARENT', optionIds: [id(31)] }],
]);
const options = new Map([
    [id(31), { groupId: id(3), groupNames: ['FARBE'], names: ['Rötlich'] }],
    [id(32), { groupId: id(3), groupNames: ['Farbe'], names: ['Blau'] }],
    [id(41), { groupId: id(4), groupNames: ['Größe'], names: ['M'] }],
]);
const sourceNames = new Map([[3, 'Farbe'], [4, 'Größe'], [31, 'Rötlich '], [32, 'Blau'], [41, 'M']]);
const sourceVariants = new Map(products.map(({ variationId }) => [variationId, {
    id: variationId,
    base: { itemId: 10, mainVariationId: variationId === 21 ? null : 21 },
    attributeValues: variationId === 21 ? [] : [
        { attributeId: 3, valueId: variationId === 23 ? 32 : 31 }, { attributeId: 4, valueId: 41 },
    ],
}]));
const attributeRead = async path => {
    const url = new URL(path, 'https://plenty.example.invalid');
    const parts = url.pathname.split('/');
    if (path.endsWith('/variation_skus')) {
        const variation = Number(parts[4]);
        return [sku(variation, id(100 + variation))];
    }
    if (url.pathname === '/pim/variations') {
        return { isLastPage: true, entries: url.searchParams.get('ids').split(',').map(value => sourceVariants.get(Number(value))) };
    }
    const attributeId = Number(parts[3]);
    if (parts[4] === 'values') {
        const valueId = Number(parts[5]);
        return { id: valueId, attributeId, valueNames: [{ name: sourceNames.get(valueId) }] };
    }
    assert.equal(parts[2], 'attributes');
    return { id: attributeId, attributeNames: [{ name: sourceNames.get(attributeId) }] };
};
const variantShopware = {
    productNumberById: async id => targetProducts.get(id)?.productNumber ?? null,
    productVariantById: async id => targetProducts.get(id) ?? null,
    variantOptionDescriptors: async ids => new Map(ids.filter(id => options.has(id)).map(id => [id, options.get(id)])),
};
const variantReport = await inspectLegacyProducts(configurations, variantSelection, origin, attributeRead, variantShopware);
assert.deepEqual(variantReport.variantOptions.variants.map(row => row.status),
    ['source_main_variation', 'confirmed', 'confirmed', 'target_parent_unverified']);
assert.deepEqual(variantReport.variantOptions.proposedMappings, [31, 32, 41].map(valueId => ({
    plentyId: String(valueId), shopwareId: id(valueId),
})));
assert.deepEqual(variantReport.variantOptions.entries.find(row => row.valueId === 41).evidenceVariationIds, [22, 23]);
assert.deepEqual((await inspectLegacyProducts(configurations, variantSelection, origin, attributeRead, variantShopware)).reviewId,
    variantReport.reviewId);
const variantReview = { reviewId: variantReport.reviewId, variationIds: [21, 22], attributeValueIds: [31, 41] };
const assembled = withReviewedOverrides(configurations, variantReport, variantReview);
assert.deepEqual(assembled.mappings, { ...configurations.configuration.mappings,
    variantOption: variantReport.variantOptions.proposedMappings.filter(row => row.plentyId !== '32') });
assert.deepEqual(assembled.productOverrides.slice(-2), [{ variationId: 21, shopwareId: id(121) }, { variationId: 22, shopwareId: id(122) }]);
assert.throws(() => withReviewedOverrides(configurations, variantReport, { ...variantReview, variationIds: [22] }),
    /legacy_parent_override_required/);
assert.throws(() => withReviewedOverrides(configurations, variantReport, { ...variantReview, attributeValueIds: [99] }),
    /legacy_product_review_selection_unverified/);
const optionsOnly = withReviewedOverrides(configurations, variantReport, { ...variantReview, variationIds: [] });
assert.deepEqual(optionsOnly.productOverrides, configurations.configuration.productOverrides);
const conflictingDraft = { ...configurations, configuration: { ...configurations.configuration, mappings: {
    variantOption: [{ plentyId: '31', shopwareId: id(33) }, { plentyId: '41', shopwareId: id(41) }],
} } };
const conflicting = await inspectLegacyProducts(conflictingDraft, variantSelection, origin, attributeRead, variantShopware);
assert.deepEqual(conflicting.variantOptions.entries.map(row => row.status), ['existing_mapping_conflict', 'matched', 'already_assigned']);
options.get(id(32)).groupId = id(5);
const conflictingGroups = await inspectLegacyProducts(configurations, variantSelection, origin, attributeRead, variantShopware);
assert.deepEqual(conflictingGroups.variantOptions.entries.map(row => row.status),
    ['attribute_mapping_ambiguous', 'attribute_mapping_ambiguous', 'matched']);
assert.throws(() => withReviewedOverrides(configurations, conflictingGroups, variantReview), /legacy_product_review_stale/);
options.get(id(32)).groupId = id(3);
options.get(id(32)).names = ['Another color'];
const changedOption = await inspectLegacyProducts(configurations, variantSelection, origin, attributeRead, variantShopware);
assert.equal(changedOption.variantOptions.entries.find(row => row.valueId === 32).status, 'option_unconfirmed');
assert.throws(() => withReviewedOverrides(configurations, changedOption, variantReview), /legacy_product_review_stale/);
options.delete(id(32));
const incompleteOptions = await inspectLegacyProducts(configurations, variantSelection, origin, attributeRead, variantShopware);
assert.deepEqual(incompleteOptions.variantOptions.entries.map(row => row.status),
    ['matched', 'target_option_data_incomplete', 'target_option_data_incomplete']);

console.log('Legacy review copies only verified selections and preserves existing settings and exclusions.');

// SPDX-License-Identifier: GPL-3.0-only

import assert from 'node:assert/strict';
import { catalogueLegacyProductCandidates, inspectLegacyProducts, withReviewedOverrides } from '../relay/legacy-product-preflight.mjs';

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
const candidatePage = { revision: draft.revision, catalogueId: 'native', page: 2, nextPage: 3,
    entries: [{ ...selection.items[0], issue: null }, { itemId: null, variationId: 16, productNumber: 'MISSING', issue: 'catalogue_variation_unavailable' }] };
assert.deepEqual(await catalogueLegacyProductCandidates(draft.revision, 2, async path => {
    assert.match(path, /legacy-product-candidates\?page=2$/);
    return candidatePage;
}), candidatePage);
await assert.rejects(() => catalogueLegacyProductCandidates(draft.revision, 2, async () => ({ ...candidatePage, nextPage: 4 })),
    /legacy_catalogue_candidates_unconfirmed/);
const occupiedSet = 'e'.repeat(64);
const copyMappedDraft = { ...draft, configuration: { ...draft.configuration, productCopyMappingSetId: occupiedSet } };
function copyLookup(path, mappings) {
    const url = new URL(path, origin);
    assert.equal(url.searchParams.get('role'), 'copy');
    const item = Number(url.searchParams.get('variationId'));
    const target = url.searchParams.get('shopwareId');
    return { setId: occupiedSet, entry: mappings.find(row => row.variationId === item || row.shopwareId === target) ?? null };
}
const roleConflict = await inspectLegacyProducts(copyMappedDraft, selection, origin,
    async path => path.includes('/product-mapping?') ? copyLookup(path, [{ variationId: 26, shopwareId: target }]) : plentyRead(path), shopware);
assert.equal(roleConflict.entries[0].status, 'draft_override_conflict');
assert.deepEqual(roleConflict.proposedOverrides, []);
const copySelection = { ...selection, items: [{ itemId: 10, variationId: 25, productNumber: 'LEGACY-MAIN' }], includeMainCopies: true };
const copyReads = [];
const copyRead = async path => {
    copyReads.push(path);
    if (path.endsWith('/variation_skus')) return [{ ...sku(25, id(125)), parentSku: id(225) },
        { ...sku(25, id(325)), parentSku: id(425), accountId: 3 }];
    return { isLastPage: true, entries: [{ id: 25, base: { isMain: true, itemId: 10 },
        attributeValues: [{ attributeId: 3, valueId: 5 }] }] };
};
const copyShop = { productVariantById: async productId => productId === id(125)
    ? { parentId: null, productNumber: 'LEGACY-MAIN_COPY', optionIds: [] }
    : { parentId: id(125), productNumber: 'LEGACY-MAIN', optionIds: [id(6)] } };
const copyReport = await inspectLegacyProducts(draft, copySelection, origin, copyRead, copyShop);
assert.deepEqual(copyReads, ['items/10/variations/25/variation_skus', 'pim/variations?itemsPerPage=1&with=base,attributeValues&ids=25']);
assert.equal(copyReport.entries[0].status, 'legacy_main_copy_requires_review');
assert.deepEqual(copyReport.proposedOverrides, []);
assert.deepEqual(copyReport.mainCopies, [{ variationId: 25, status: 'verified_pair', shopwareMainId: id(125), shopwareCopyId: id(225),
    mainNumber: 'LEGACY-MAIN_COPY', productNumber: 'LEGACY-MAIN', sourceOptions: [{ attributeId: 3, valueId: 5 }], optionIds: [id(6)] }]);
const brokenCopy = await inspectLegacyProducts(draft, copySelection, origin, copyRead, { productVariantById: async productId => productId === id(225)
    ? { parentId: id(126), productNumber: 'LEGACY-MAIN', optionIds: [id(6)] } : await copyShop.productVariantById(productId) });
assert.equal(brokenCopy.mainCopies[0].status, 'legacy_main_copy_variant_unverified');
for (const mapped of [[{ variationId: 25, shopwareId: id(325) }], [{ variationId: 26, shopwareId: id(225) }],
    [{ variationId: 26, shopwareId: id(125) }]]) {
    const conflict = await inspectLegacyProducts(copyMappedDraft, copySelection, origin,
        async path => path.includes('/product-mapping?') ? copyLookup(path, mapped) : copyRead(path), copyShop);
    assert.equal(conflict.mainCopies[0].status, 'legacy_main_copy_mapping_conflict');
    assert.throws(() => withReviewedOverrides(copyMappedDraft, conflict, { reviewId: conflict.reviewId, copyVariationIds: [25] }), /selection_unverified/);
}
const sameCopy = await inspectLegacyProducts(copyMappedDraft, copySelection, origin,
    async path => path.includes('/product-mapping?') ? copyLookup(path, [{ variationId: 25, shopwareId: id(225) }]) : copyRead(path), copyShop);
assert.equal(sameCopy.mainCopies[0].status, 'verified_pair');
assert.throws(() => withReviewedOverrides(draft, copyReport, { reviewId: copyReport.reviewId, variationIds: [25] }), /selection_unverified/);
const adoptedMain = withReviewedOverrides(draft, copyReport, { reviewId: copyReport.reviewId, copyVariationIds: [25] });
assert.equal(adoptedMain.exportMainVariationCopies, true);
assert.deepEqual(adoptedMain.productOverrides.at(-1), { variationId: 25, shopwareId: id(125) });
assert.throws(() => withReviewedOverrides(draft, brokenCopy, { reviewId: brokenCopy.reviewId, copyVariationIds: [25] }), /selection_unverified/);

const encodedItem = { itemId: 10, variationId: 41, productNumber: 'LEGACY-41' };
const encodedSelection = { ...selection, items: [encodedItem], includeEncodedProductIds: true };
const encodedId = prefix => prefix + String(encodedItem.variationId).padStart(31, '0');
const encodedProduct = { id: encodedId(2), parentId: null, productNumber: encodedItem.productNumber };
const encodedSource = { id: 41, base: { itemId: 10, number: 'LEGACY-41', isMain: true, mainVariationId: null } };
async function encodedReport({ rows = [], source = [encodedSource], targets = [encodedProduct], input = encodedSelection } = {}) {
    return inspectLegacyProducts(draft, input, origin,
        async path => path.endsWith('/variation_skus') ? rows : source, {
            productNumberById: async () => input.items[0].productNumber,
            productsByIds: async ids => {
                assert.deepEqual(ids, Array.from({ length: 10 }, (_, prefix) => encodedId(prefix)));
                return targets;
            },
        });
}
const recovered = await encodedReport();
assert.deepEqual(recovered.entries, [{ variationId: 41, shopwareId: encodedProduct.id, status: 'matched', evidence: 'encoded_product_id' }]);
assert.deepEqual(withReviewedOverrides(draft, recovered, { reviewId: recovered.reviewId, variationIds: [41] }).productOverrides.at(-1),
    { variationId: 41, shopwareId: encodedProduct.id });
const incomingSku = await encodedReport({ rows: [sku(41, target)] });
assert.deepEqual(incomingSku.entries, [{ variationId: 41, shopwareId: target, status: 'matched' }]);
assert.throws(() => withReviewedOverrides(draft, incomingSku, { reviewId: recovered.reviewId, variationIds: [41] }), /review_stale/);
for (const [options, expected] of [
    [{ rows: [sku(41, target), sku(41, mapped)] }, 'legacy_sku_ambiguous'],
    [{ rows: [{ ...sku(41, target), status: 'INACTIVE' }] }, 'encoded_product_scoped_sku_exists'],
    [{ rows: [{ ...sku(41, target), deletedAt: '2026-01-01' }] }, 'encoded_product_scoped_sku_exists'],
    [{ rows: [{ ...sku(41, target), parentSku: encodedProduct.id, accountId: 12 }] }, 'encoded_product_sku_scope_conflict'],
    [{ source: [{ ...encodedSource, base: { ...encodedSource.base, number: 'OTHER' } }] }, 'encoded_product_source_unverified'],
    [{ source: [{ ...encodedSource, base: { ...encodedSource.base, isMain: false, mainVariationId: 43 } }] }, 'encoded_product_requires_variant_review'],
    [{ targets: [] }, 'encoded_product_missing'],
    [{ targets: [encodedProduct, { ...encodedProduct, id: encodedId(3), productNumber: 'OTHER' }] }, 'encoded_product_ambiguous'],
    [{ targets: [{ ...encodedProduct, parentId: target }] }, 'encoded_product_requires_variant_review'],
    [{ targets: [{ ...encodedProduct, productNumber: 'OTHER' }] }, 'target_number_mismatch'],
    [{ input: { ...encodedSelection, includeEncodedProductIds: false } }, 'no_legacy_sku'],
]) {
    const report = await encodedReport(options);
    assert.equal(report.entries[0].status, expected);
    assert.deepEqual(report.proposedOverrides, []);
}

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

const referenceDraft = { ...configurations, configuration: {
    ...configurations.configuration, plentyClientId: 123,
    mappings: { ...configurations.configuration.mappings, category: [{ plentyId: '51', shopwareId: id(51) }] },
} };
const referenceSelection = { ...selection, items: products.slice(0, 2), includeProductReferences: true };
const referenceTargets = new Map([
    [id(121), { productNumber: 'MAIN', references: { category: [id(51), id(52)], manufacturer: [id(7)], unit: [id(81)],
        deliveryTime: [id(12)], tag: [id(79)], propertyOption: [id(90), id(91), id(92)] } }],
    [id(122), { productNumber: 'RED', references: { category: [id(51), id(53)], manufacturer: [id(7)], unit: [id(81)],
        deliveryTime: [id(12)], tag: [id(79)], propertyOption: [id(90), id(91)] } }],
]);
const referenceNames = new Map([
    [id(51), ['Kopfhörer']], [id(52), ['Kabellos']], [id(53), ['Kabellos']], [id(54), ['Kabellos']],
    [id(7), ['TEST BRAND']], [id(81), ['piece']], [id(12), ['ab Lager']], [id(79), ['Angebot']],
]);
const propertyOptions = new Map([
    [id(90), { names: ['Matte'], groupNames: ['Finish'], groupId: id(93) }],
    [id(91), { names: ['Matte'], groupNames: ['Andere Eigenschaft'], groupId: id(94) }],
    [id(92), { names: ['Polished'], groupNames: ['Finish text'], groupId: id(95) }],
]);
const referenceRead = async path => {
    const url = new URL(path, 'https://plenty.example.invalid');
    const tail = url.pathname.split('/').at(-1);
    if (tail === 'variation_skus') {
        const variation = Number(url.pathname.split('/')[4]);
        return [sku(variation, id(100 + variation))];
    }
    if (url.pathname === '/pim/variations') {
        return { isLastPage: true, entries: [21, 22].map(variationId => ({
            id: variationId, base: { itemId: 10, availabilityId: 5 }, unit: { unitId: 1 },
            categories: [51, variationId === 21 ? 52 : 53].map(categoryId => ({ categoryId })),
            tags: [{ tagId: 19 }],
            properties: [{ propertyId: 20, selectionValues: [{ selectionId: 60 }], values: [] },
                ...(variationId === 21 ? [{ propertyId: 21, selectionValues: [], value: 'ignored',
                    values: [{ lang: 'de', value: ' Polished ' }, { lang: 'en', value: 'Text' }] }] : [])],
        })) };
    }
    if (url.pathname.startsWith('/categories/')) {
        return { entries: [{ id: Number(tail), type: 'item', details: [
            { plentyId: 444, name: 'Other client' }, { plentyId: 123, name: tail === '51' ? 'Kopfhörer' : 'Kabellos' },
        ] }] };
    }
    if (path === 'items/10') return { id: 10, manufacturerId: 7 };
    if (path === 'items/manufacturers/7') return { id: 7, name: ' Test Brand ' };
    if (path === 'items/units/1') return { id: 1, names: [{ name: 'Stück' }, { name: 'piece' }] };
    if (path === 'tags?with=names&tagLang=de') return [{ id: 19, tagName: 'Sale', names: [{ tagName: 'Angebot' }] }];
    if (path === 'v2/properties/20?with=names') return { id: 20, cast: 'selection', names: [{ name: 'Finish' }] };
    if (path === 'v2/properties/21?with=names') return { id: 21, cast: 'text', names: [{ name: 'Finish text' }] };
    if (url.pathname === '/v2/properties/20/selections') return { page: 1, isLastPage: true,
        entries: [{ id: 60, propertyId: 20, names: [{ name: 'Matte' }] }] };
    assert.equal(url.pathname, '/webwikinger-shopware/v1/reference/deliveryTime');
    return { kind: 'deliveryTime', page: 1, entries: [{ id: '5', label: 'ab Lager' }], hasNextPage: false };
};
const referenceShopware = {
    productNumberById: async id => referenceTargets.get(id)?.productNumber ?? null,
    productReferenceIdsById: async id => referenceTargets.get(id) ?? null,
    productReferenceNames: async (kind, ids) => new Map(ids.filter(id => referenceNames.has(id)).map(id => [id, referenceNames.get(id)])),
    variantOptionDescriptors: async ids => new Map(ids.filter(id => propertyOptions.has(id)).map(id => [id, propertyOptions.get(id)])),
};
const productReferences = await inspectLegacyProducts(referenceDraft, referenceSelection, origin, referenceRead, referenceShopware);
assert.deepEqual(productReferences.productReferences.products.map(row => row.status), ['confirmed', 'confirmed']);
const freeValue = productReferences.productReferences.proposedMappings.find(row => row.kind === 'dynamicProperty');
assert.match(freeValue.id, /^dynamicProperty:21:[a-f0-9]{64}$/);
assert.equal(freeValue.value, 'Polished');
assert.deepEqual(productReferences.productReferences.proposedMappings.map(row => [row.id, row.shopwareId]), [
    ['category:52', id(52)], ['category:53', id(53)], ['manufacturer:7', id(7)], ['deliveryTime:5', id(12)], ['unit:1', id(81)],
    ['tag:19', id(79)], ['propertyOption:60', id(90)], [freeValue.id, id(92)],
]);
assert.equal(productReferences.productReferences.entries.find(row => row.id === 'category:51').status, 'already_assigned');
const referenceReview = { reviewId: productReferences.reviewId, referenceIds: ['category:52', 'deliveryTime:5', 'tag:19', 'propertyOption:60', freeValue.id] };
const withReferences = withReviewedOverrides(referenceDraft, productReferences, referenceReview);
assert.deepEqual(withReferences.mappings, { ...referenceDraft.configuration.mappings,
    category: [{ plentyId: '51', shopwareId: id(51) }, { plentyId: '52', shopwareId: id(52) }],
    deliveryTime: [{ plentyId: '5', shopwareId: id(12) }],
    tag: [{ plentyId: '19', shopwareId: id(79) }],
    propertyOption: [{ plentyId: '60', shopwareId: id(90) }],
});
assert.deepEqual(withReferences.dynamicProperties, [{ propertyId: 21, language: 'de', values: [{ value: 'Polished', shopwareId: id(92) }] }]);
assert.deepEqual(withReferences.productOverrides, referenceDraft.configuration.productOverrides);
assert.throws(() => withReviewedOverrides(referenceDraft, productReferences, { ...referenceReview, referenceIds: ['unit:99'] }),
    /legacy_product_review_selection_unverified/);
referenceTargets.get(id(121)).references.category.push(id(54));
const ambiguousReferences = await inspectLegacyProducts(referenceDraft, referenceSelection, origin, referenceRead, referenceShopware);
assert.equal(ambiguousReferences.productReferences.entries.find(row => row.id === 'category:52').status, 'reference_ambiguous');
assert.throws(() => withReviewedOverrides(referenceDraft, ambiguousReferences, referenceReview), /legacy_product_review_stale/);
propertyOptions.set(id(91), { names: ['Matte'], groupNames: ['Finish'], groupId: id(94) });
const ambiguousProperty = await inspectLegacyProducts(referenceDraft, referenceSelection, origin, referenceRead, referenceShopware);
assert.equal(ambiguousProperty.productReferences.entries.find(row => row.id === 'propertyOption:60').status, 'reference_ambiguous');
assert.ok(!ambiguousProperty.productReferences.proposedMappings.some(row => row.id === 'propertyOption:60'));
const wrongGroup = { ...referenceDraft, configuration: { ...referenceDraft.configuration,
    dynamicProperties: [{ propertyId: 21, language: 'de', shopwareGroupId: id(96), values: [] }] } };
const conflictingProperty = await inspectLegacyProducts(wrongGroup, referenceSelection, origin, referenceRead, referenceShopware);
assert.equal(conflictingProperty.productReferences.entries.find(row => row.id === freeValue.id).status, 'existing_mapping_conflict');
const reservedReferences = { ...referenceDraft, configuration: { ...referenceDraft.configuration,
    mappings: { ...referenceDraft.configuration.mappings, unit: [{ plentyId: '3', shopwareId: id(81) }] } } };
const reservedReview = await inspectLegacyProducts(reservedReferences, referenceSelection, origin, referenceRead, referenceShopware);
assert.equal(reservedReview.productReferences.entries.find(row => row.id === 'unit:1').status, 'existing_mapping_conflict');

console.log('Legacy review copies only verified selections and preserves existing settings and exclusions.');

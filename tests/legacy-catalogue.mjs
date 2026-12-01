// SPDX-License-Identifier: GPL-3.0-only

import assert from 'node:assert/strict';
import { captureLegacyCatalogueFilters, catalogueMigrationPlan, listLegacyCatalogues, migrateLegacyCatalogue, previewLegacyCatalogue } from '../ui/legacy-catalogue.js';

const sourceId = 'legacy-source';
const targetId = 'new-catalogue';
const draftRevision = 'a'.repeat(64);
const linked = 'c'.repeat(64);
const catalogues = 'catalogs/catalogs';
const draftPath = 'webwikinger-shopware/v1/setup/drafts';
const fallback = [
    { type: 'property-value', fieldId: 'property-12-312', isCombined: false, key: null, id: 312, lang: 'de', value: null },
    { type: 'text', fieldId: 'itemText-name1', isCombined: false, key: 'name1', id: null, lang: 'en', fallbackCondition: 'empty', value: null },
];
const own = value => ({ type: 'own-value', isCombined: false, value });
const legacyContent = ({ buffered = false, filters = [{ key: 'itemHasIds', values: '9,8,7' }] } = {}) => ({
    mappings: { product: { fields: [
        { key: 'general_title', sources: fallback },
        { key: 'general_description', sources: [own('fixture description')] },
        { key: 'general_productNumber', sources: [own('FIXTURE-01')] },
        { key: 'seo_canonical_url', sources: [own('sample/canonical-path')] },
        { key: 'plentymarkets_itemId', sources: [{ type: 'item', key: 'id', fieldId: 'item-id' }] },
        { key: 'plentymarkets_variationId', sources: [{ type: 'variation', key: 'id', fieldId: 'variation-id' }] },
        { key: 'plentymarkets_technicalData', sources: [{ type: 'text', key: 'technicalData', fieldId: 'itemText-technicalData', lang: 'de' }] },
        { key: 'prices_gross', sources: [own('4.19')] },
        { key: 'prices_net', sources: [own('3.50')] },
        { key: 'deliverability_stock', sources: [own('3')] },
        { key: 'deliverability_stock_buffer', sources: buffered ? [own('2')] : [] },
        { key: 'custom_product_documents_manual', sources: [own('private fixture document')] },
    ] } },
    filters, customMappings: [], sections: [],
});

const independent = catalogueMigrationPlan(legacyContent({ buffered: true }), [8, 10]);
assert.deepEqual(independent.filters, [{ key: 'itemHasIds', values: '8' }]);
assert.ok(independent.missingRequired.includes('stock'));
assert.ok(independent.manual.some(row => row.reason === 'stock_buffer'));
assert.ok(independent.manual.some(row => row.reason === 'purchase_prices'));
assert.deepEqual(independent.mappings.filter(row => row.to.startsWith('purchasePrice')).map(row => row.to),
    ['purchasePriceGross', 'purchasePriceNet']);
const incompletePurchase = legacyContent();
incompletePurchase.mappings.product.fields.find(row => row.key === 'prices_gross').sources = [];
assert.ok(catalogueMigrationPlan(incompletePurchase, []).manual.some(row => row.reason === 'purchase_price_pair'));
assert.ok(independent.missingRequired.includes('priceGross'));
assert.ok(independent.missingRequired.includes('priceNet'));
assert.throws(() => catalogueMigrationPlan(legacyContent(), [16]), /outside_source/);

function setup({ data = legacyContent(), targetActive = false, existing = false, oldTemplateAvailable = true } = {}) {
    let target;
    let content;
    const calls = [];
    const source = { id: sourceId, name: 'Previous Shopware catalogue', active: true, templateType: 'PlentymarketsShopwareCore',
        template: 'legacy-template-ref', templateName: 'legacy.example.invalid' };
    const newFields = ['variationId', 'parentVariationId', 'plentyTaxId', 'productNumber', 'name',
        'description', 'seoPath', 'stock', 'priceGross', 'priceNet', 'purchasePriceGross', 'purchasePriceNet',
        'plentyItemId', 'plentyStorefrontVariationId', 'plentyTechnicalData'];
    const empty = { mappings: { product: { fields: newFields.map(key => ({ key, sources: [], value: null })) } },
        filters: [], customMappings: [] };
    const configuration = { connectionKey: 'fixture', catalogueId: 'prior-id', jobs: { products: false } };
    const request = async (path, body, method = body === undefined ? 'GET' : 'POST', responseType) => {
        calls.push([method, path]);
        if (path === 'webwikinger-shopware/v1/catalogue/template') {
            return { id: 'template-ref', type: 'WebwikingerShopware', name: 'shopware-products' };
        }
        if (path === 'PlentymarketsShopwareCore/catalog/template?alias=legacy.example.invalid') {
            if (!oldTemplateAvailable) throw new Error('plenty_http_503');
            return { alias: 'legacy.example.invalid', template: { catalogFilters: [
                { name: 'variationMarket.isVisibleForAtLeastOneMarket', params: { marketIds: ['12.1', 17] } },
            ] } };
        }
        if (path === draftPath + '/' + draftRevision) return { state: 'draft', revision: draftRevision, configuration };
        if (path === 'webwikinger-shopware/v1/setup/preview' || path === draftPath) {
            assert.deepEqual(body, { ...configuration, catalogueId: targetId });
            return { state: 'draft', revision: linked, configuration: body };
        }
        if (path.startsWith(catalogues + '?')) return { isLastPage: true, entries: target ? [source, target] : [source] };
        if (path === catalogues + '/' + sourceId + '/content') return structuredClone(data);
        if (path === catalogues + '/' + targetId) return target;
        if (path === catalogues + '/' + targetId + '/preview') {
            assert.equal(responseType, 'status');
            return true;
        }
        if (path === catalogues && method === 'POST') {
            assert.equal(body.active, false);
            assert.equal(body.template, 'template-ref');
            target = { ...body, id: targetId, active: targetActive };
            content = structuredClone(empty);
            return target;
        }
        if (path === catalogues + '/' + targetId + '/content') {
            if (method === 'PUT') content = structuredClone(body);
            return structuredClone(content);
        }
        throw new Error('unexpected_test_request');
    };
    return { request, calls, state: () => structuredClone(content), prepare: async options => {
        const { report } = await previewLegacyCatalogue(request, sourceId, options);
        if (existing) {
            target = { id: targetId, template: 'template-ref', name: report.targetName, active: targetActive };
            content = structuredClone(empty);
            content.mappings.product.fields.find(row => row.key === 'name').sources = [own('Manual product name')];
        }
        return report;
    } };
}

const options = { name: 'New catalogue', itemIds: [8], draftRevision };
const test = setup();
assert.deepEqual(await listLegacyCatalogues(test.request), [{ id: sourceId, name: 'Previous Shopware catalogue', active: true }]);
const plan = await test.prepare(options);
assert.ok(plan.mappings.some(row => row.to === 'name' && row.sourceCount === 2));
assert.ok(!JSON.stringify(plan).includes('fixture description'));
await assert.rejects(migrateLegacyCatalogue(test.request, sourceId, options, 'b'.repeat(64)), /review_stale/);
assert.ok(test.calls.every(([method]) => method === 'GET'));
const first = await migrateLegacyCatalogue(test.request, sourceId, options, plan.reviewId);
assert.equal(first.targetId, targetId);
assert.equal(first.linkedDraft, linked);
assert.equal(first.active, false);
assert.equal(first.changed, true);
const applied = test.state();
const transferred = key => applied.mappings.product.fields.find(row => row.key === key)?.sources;
assert.deepEqual(transferred('name'), fallback);
assert.deepEqual(transferred('seoPath'), [own('sample/canonical-path')]);
assert.equal(transferred('plentyItemId')[0].fieldId, 'item-id');
assert.equal(transferred('plentyStorefrontVariationId')[0].fieldId, 'variation-id');
assert.equal(transferred('plentyTechnicalData')[0].fieldId, 'itemText-technicalData');
assert.deepEqual(transferred('priceNet'), []);
assert.equal(transferred('parentVariationId')[0].key, 'mainVariationId');
assert.equal(transferred('plentyTaxId')[0].key, 'vatId');
assert.deepEqual(applied.filters, [{ key: 'variationIsVisibleForAtLeastOneMarket', values: '12.1,17' }, { key: 'itemHasIds', values: '8' }]);
const retry = await migrateLegacyCatalogue(test.request, sourceId, options, plan.reviewId);
assert.equal(retry.targetId, first.targetId);
assert.equal(retry.linkedDraft, first.linkedDraft);
assert.equal(retry.changed, false);
assert.deepEqual(test.calls.filter(([method]) => method === 'PUT'), [['PUT', catalogues + '/' + targetId + '/content']]);
assert.equal(test.calls.filter(([method, path]) => method === 'POST' && path === catalogues).length, 1);
const unsupported = setup({ data: legacyContent({ filters: [{ key: 'legacyUnsupportedFilter', values: 'all' }] }) });
const unsupportedPlan = await unsupported.prepare({});
await assert.rejects(migrateLegacyCatalogue(unsupported.request, sourceId, {}, unsupportedPlan.reviewId), /filters_require_review/);
assert.ok(unsupported.calls.every(([method]) => method === 'GET'));
const conflict = setup({ existing: true });
const conflictPlan = await conflict.prepare({});
await assert.rejects(migrateLegacyCatalogue(conflict.request, sourceId, {}, conflictPlan.reviewId), /target_field_conflict:name/);
assert.ok(conflict.calls.every(([method]) => method === 'GET'));
const active = setup({ existing: true, targetActive: true });
const activePlan = await active.prepare({});
await assert.rejects(migrateLegacyCatalogue(active.request, sourceId, {}, activePlan.reviewId), /target_mismatch/);
assert.ok(active.calls.every(([method]) => method === 'GET'));
const snapshot = await captureLegacyCatalogueFilters(test.request, sourceId);
const isolated = setup({ oldTemplateAvailable: false });
const unavailablePlan = await isolated.prepare(options);
assert.deepEqual(unavailablePlan.unsupportedFilters, ['legacy_template_scope']);
await assert.rejects(migrateLegacyCatalogue(isolated.request, sourceId, options, unavailablePlan.reviewId), /filters_require_review/);
const captured = { ...options, filterSnapshot: snapshot };
const capturedPlan = await isolated.prepare(captured);
assert.deepEqual(capturedPlan, plan);
const isolatedResult = await migrateLegacyCatalogue(isolated.request, sourceId, captured, capturedPlan.reviewId);
assert.equal(isolatedResult.active, false);
await assert.rejects(previewLegacyCatalogue(test.request, sourceId, { ...options,
    filterSnapshot: { ...snapshot, filters: [{ key: 'variationIsVisibleForAtLeastOneMarket', values: [44] }] } }), /snapshot_stale/);
console.log('Catalogue migration preserves source chains and scope, and refuses stale plans, unsupported filters and conflicting targets.');

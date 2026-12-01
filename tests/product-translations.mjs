// SPDX-License-Identifier: GPL-3.0-only

import assert from 'node:assert/strict';
import { ShopwareAdmin } from '../relay/shopware.mjs';

const origin = 'https://shop.example.invalid';
const productId = 'c'.repeat(32);
const languageId = 'd'.repeat(32);
const productNumber = 'WW-TEST';
const shop = new ShopwareAdmin(origin, 'test-token');
const originalFetch = globalThis.fetch;
const guardEvents = [];
let confirmedNumber = productNumber;
let result = { productId, languageId, name: 'Old name', metaTitle: 'Manual title', customFields: { manual_marker: 'keep' } };
let writes = 0;
let guard = async () => { guardEvents.push('guard'); };
const sourceDescription = '<div>Product text<br></div>';
const shopwareDescription = '<div>Product text</div>';
const plan = { productId, productNumber, languageId, fields: { name: 'First translation', description: sourceDescription, customSearchKeywords: ['one', 'two'],
    customFields: { imported_count: 7, imported_flag: true } } };
const salesChannelId = 'a'.repeat(32);
const seoPath = 'translated/product';
const seoScope = 'b'.repeat(64);
let seoWrites = 0;

globalThis.fetch = async (target, options) => {
    if (target === origin + '/api/product/' + productId) {
        return confirmedNumber === null ? new Response(null, { status: 404 }) : Response.json({ data: { id: productId, productNumber: confirmedNumber } });
    }
    if (target === origin + '/api/search/product-translation') {
        const body = JSON.parse(options.body);
        assert.deepEqual(body.filter, [{ type: 'equals', field: 'productId', value: productId }, { type: 'equals', field: 'languageId', value: languageId }]);
        return Response.json({ data: result === null ? [] : [result] });
    }
    if (target === origin + '/api/_admin/sanitize-html') {
        assert.deepEqual(JSON.parse(options.body), { html: sourceDescription, field: 'product_translation.description' });
        return Response.json({ preview: shopwareDescription });
    }
    if (target === origin + '/api/_action/webwikinger-plenty/v1/products/' + productId + '/seo-url') {
        assert.equal(guardEvents.pop(), 'guard');
        assert.equal(options.headers['sw-language-id'], languageId);
        assert.deepEqual(JSON.parse(options.body), { productNumber, scope: seoScope, languageId, salesChannelId, path: seoPath });
        seoWrites++;
        return Response.json({ id: productId, salesChannelId, languageId, path: seoPath, changed: false });
    }
    assert.equal(target, origin + '/api/_action/sync');
    const { entity, payload: [row] } = JSON.parse(options.body).webwikinger;
    assert.equal(entity, 'product_translation');
    assert.equal(guardEvents.pop(), 'guard');
    assert.equal(row.productId, productId);
    assert.equal(row.languageId, languageId);
    assert.equal(row.metaTitle, undefined);
    assert.equal(row.description, sourceDescription);
    result = { ...result, ...row, description: shopwareDescription };
    writes++;
    return new Response(null, { status: 204 });
};

try {
    assert.equal(await shop.syncProductTranslation(plan, guard), true);
    assert.equal(result.metaTitle, 'Manual title');
    assert.equal(result.description, shopwareDescription);
    assert.deepEqual(result.customFields, { manual_marker: 'keep', imported_count: 7, imported_flag: true });
    assert.equal(await shop.syncProductTranslation(plan, guard), false);
    assert.equal(writes, 1);
    const seoTarget = { productId, productNumber, languageId, scope: seoScope };
    const seoPlan = { path: seoPath, salesChannelIds: [salesChannelId] };
    assert.equal(await shop.syncProductSeo(seoTarget, seoPlan, new Set([salesChannelId]), guard), false);
    await assert.rejects(() => shop.syncProductSeo(seoTarget, seoPlan, new Set(), guard), /product_seo_plan_invalid/);
    assert.equal(seoWrites, 1);
    await assert.rejects(() => shop.syncProductTranslation({ ...plan, languageId: '2fbb5fe2e29a4d70aa5854ce7ce3e20b' }, guard), /product_translation_plan_invalid/);
    confirmedNumber = 'WRONG-SKU';
    await assert.rejects(() => shop.syncProductTranslation(plan, guard), /translation_product_number_mismatch/);
    confirmedNumber = null;
    await assert.rejects(() => shop.syncProductTranslation(plan, guard), /translation_waiting_for_product/);
    confirmedNumber = productNumber;
    guard = async () => { throw new Error('connection_revision_not_active'); };
    await assert.rejects(() => shop.syncProductTranslation({ ...plan, fields: { name: 'Changed source' } }, guard), /connection_revision_not_active/);
    assert.equal(writes, 1);
} finally {
    globalThis.fetch = originalFetch;
}

console.log('A product translation verifies its SKU and locale, preserves manual fields, and skips unchanged writes.');

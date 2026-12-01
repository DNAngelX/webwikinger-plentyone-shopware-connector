// SPDX-License-Identifier: GPL-3.0-only

import assert from 'node:assert/strict';
import { ShopwareAdmin } from '../relay/shopware.mjs';

const origin = 'https://shop.example.invalid';
const id = '1'.repeat(32);
const unitId = '2'.repeat(32);
const admin = new ShopwareAdmin(origin, 'test-access-token');
const payload = { id, productNumber: 'DETAIL-1', name: 'Detail probe', weight: 1.65, metaTitle: 'Title', maxPurchase: null,
    releaseDate: '2032-02-29T00:00:00Z', unitId };
const saved = { ...payload, weight: 1.650000000001, releaseDate: '2032-02-29T00:00:00.000+00:00' };
let actual = saved;
const fetchOriginal = globalThis.fetch;
globalThis.fetch = async (target, options) => {
    const url = new URL(target);
    if (url.pathname === '/api/search/product') return Response.json({ data: [] });
    if (url.pathname === '/api/_action/sync') {
        const { webwikinger } = JSON.parse(options.body);
        assert.deepEqual(webwikinger, { entity: 'product', action: 'upsert', payload: [payload] });
        return Response.json({});
    }
    assert.equal(url.pathname, '/api/product/' + id);
    return Response.json({ data: { id, attributes: actual } });
};

try {
    assert.deepEqual(await admin.upsertProduct(payload), { id, productNumber: payload.productNumber });
    actual = { ...saved, metaTitle: 'Old title' };
    await assert.rejects(admin.upsertProduct(payload), /product_detail_write_mismatch:metaTitle/);
    const { maxPurchase, ...noLimitReported } = saved;
    actual = noLimitReported;
    await assert.rejects(admin.upsertProduct(payload), /product_detail_write_mismatch:maxPurchase/);
} finally {
    globalThis.fetch = fetchOriginal;
}

console.log('Shopware catalogue writes confirm optional details and reject missing or divergent values.');

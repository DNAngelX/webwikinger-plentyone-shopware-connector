// SPDX-License-Identifier: GPL-3.0-only

import assert from 'node:assert/strict';
import { ShopwareAdmin } from '../relay/shopware.mjs';

const id = 'a'.repeat(32);
const euro = 'b'.repeat(32);
const zloty = 'c'.repeat(32);
const productNumber = 'WWW-42';
const product = { id, productNumber, stock: 5, name: 'Existing fixture', active: false, price: [
    { currencyId: euro, net: 9, gross: 10, linked: false, listPrice: { gross: 15, net: 12, linked: false } },
    { currencyId: zloty, net: 39, gross: 45, linked: true },
] };
const requests = [];
const shop = new ShopwareAdmin('https://shop.example.invalid', 'test-token');
const read = () => Response.json({ data: {
    ...product,
    ...(product.purchasePrices ? { purchasePrices: [...product.purchasePrices].reverse()
        .map(row => ({ listPrice: null, regulationPrice: null, ...row })) } : {}),
} });
globalThis.fetch = async (target, options) => {
    const path = new URL(target).pathname;
    requests.push({ path, method: options.method, body: options.body ? JSON.parse(options.body) : null });
    if (path === '/api/product/' + id && options.method === 'GET') return read();
    if (path === '/api/product/' + id && options.method === 'PATCH') {
        Object.assign(product, requests.at(-1).body);
        return new Response(null, { status: 204 });
    }
    if (path === '/api/search/product') return Response.json({ data: [product] });
    if (path === '/api/_action/sync') {
        Object.assign(product, requests.at(-1).body.webwikinger.payload[0]);
        return Response.json({});
    }
    if (path === '/api/product/' + 'd'.repeat(32)) return Response.json({}, { status: 404 });
    throw new Error('unexpected_test_request');
};

assert.deepEqual(await shop.updatePriceStock({ id, productNumber, stock: 0 }), { id, productNumber, changed: true });
assert.deepEqual(requests[1].body, { stock: 0 });
const euroPrice = { currencyId: euro, net: 10, gross: 12, linked: false };
assert.equal((await shop.updatePriceStock({ id, productNumber, price: euroPrice })).changed, true);
assert.deepEqual(requests[4].body.price, [
    { ...euroPrice, listPrice: { gross: 15, net: 12, linked: false } },
    { currencyId: zloty, net: 39, gross: 45, linked: true },
]);
assert.equal(product.stock, 0);
assert.equal(product.name, 'Existing fixture');
assert.equal(product.active, false);
assert.equal((await shop.updatePriceStock({ id, productNumber, price: euroPrice, stock: 0 })).changed, false);
assert.equal(requests.filter(request => request.method === 'PATCH').length, 2);
await assert.rejects(() => shop.updatePriceStock({ id, productNumber: 'OTHER', stock: 7 }), /price_stock_product_number_mismatch/);
await assert.rejects(() => shop.updatePriceStock({ id: 'd'.repeat(32), productNumber, stock: 7 }), /price_stock_product_missing/);
product.price = null;
await assert.rejects(() => shop.updatePriceStock({ id, productNumber, price: euroPrice }), /price_stock_price_inherited/);
assert.equal(requests.filter(request => request.method === 'PATCH').length, 2);
const foreignPrice = { currencyId: zloty, net: 39, gross: 45, linked: true };
product.price = [euroPrice, foreignPrice];
await shop.upsertProduct({ id, productNumber, name: 'Updated fixture', price: [{ ...euroPrice, gross: 12.5 }] });
assert.deepEqual(product.price, [{ ...euroPrice, gross: 12.5 }, foreignPrice]);

const franc = 'e'.repeat(32);
const regulationPrice = { net: 8, gross: 9, linked: false };
product.price[0].listPrice = { net: 19, gross: 21, linked: false };
product.price[0].regulationPrice = regulationPrice;
const managed = [
    { ...euroPrice, listPrice: null },
    { currencyId: franc, net: 10, gross: 11, linked: false, listPrice: { net: 14, gross: 15, linked: false } },
];
assert.equal((await shop.updatePriceStock({ id, productNumber, prices: managed })).changed, true);
assert.deepEqual(product.price, [{ ...managed[0], regulationPrice }, foreignPrice, managed[1]]);
assert.equal((await shop.updatePriceStock({ id, productNumber, prices: managed })).changed, false);
await assert.rejects(() => shop.updatePriceStock({ id, productNumber, prices: [managed[0], managed[0]] }),
    /invalid_product_price_currency/);
await assert.rejects(() => shop.updatePriceStock({ id, productNumber, prices: managed, price: euroPrice }),
    /invalid_price_stock_payload/);
await shop.upsertProduct({ id, productNumber, name: 'Updated fixture', price: managed }, { contextualPrices: true });
assert.deepEqual(product.price.find(price => price.currencyId === zloty), foreignPrice);
const originalRetail = structuredClone(product.price);
const manualPurchase = { currencyId: zloty, net: 11, gross: 14, linked: false };
const desiredPurchase = { currencyId: euro, net: 5, gross: 6, linked: false };
product.purchasePrices = [manualPurchase];
await shop.upsertProduct({ id, productNumber, name: 'Updated fixture', purchasePrices: [desiredPurchase] });
assert.deepEqual(product.purchasePrices, [manualPurchase, desiredPurchase]);
assert.deepEqual(product.price, originalRetail);
await shop.updatePriceStock({ id, productNumber, price: { ...managed[0], gross: 16 } });
assert.deepEqual(product.purchasePrices, [manualPurchase, desiredPurchase]);

console.log('Stock and price update only the selected fields, preserve other prices, and skip unchanged writes.');

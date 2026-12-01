// SPDX-License-Identifier: GPL-3.0-only

import assert from 'node:assert/strict';
import test from 'node:test';
import { assertNoLegacyOrder, inspectLegacyOrder } from '../relay/legacy-orders.mjs';
import { ShopwareAdmin } from '../relay/shopware.mjs';

const id = 'a'.repeat(32);
const channelId = 'c'.repeat(32);
const clientId = 123;
const assignment = { shopwareSalesChannelId: channelId, plentyReferrerId: 7.25 };
const source = { id, salesChannelId: channelId, orderNumber: 'CT-71001', amountTotal: 13.15, currency: { isoCode: 'EUR' } };
const native = { id: 21, typeId: 1, plentyId: clientId, referrerId: assignment.plentyReferrerId,
    properties: [{ typeId: 7, value: source.orderNumber }],
    amounts: [{ currency: 'EUR', isSystemCurrency: true, grossTotal: source.amountTotal }] };
const shop = { orderLegacyMetadata: async () => source,
    legacyOrderReference: async () => ({ plentyId: clientId, plentyOrderId: native.id }), orderShipmentReference: async () => null };

function nativeRequest({ order = native, historical = [order], current = [] } = {}) {
    return async (path, body) => {
        assert.equal(body, undefined);
        const url = new URL(path, 'https://mock.invalid/');
        if (url.pathname === '/orders/21') {
            assert.deepEqual(url.searchParams.getAll('with[]'), ['properties', 'amounts']);
            return order;
        }
        assert.equal(url.pathname, '/orders');
        assert.equal(url.searchParams.get('clientId'), String(clientId));
        assert.deepEqual(url.searchParams.getAll('with[]'), ['properties']);
        if (url.searchParams.get('externalOrderId') === source.orderNumber) return { entries: historical, isLastPage: true };
        assert.equal(url.searchParams.get('externalOrderId'), 'ww-sw-' + id);
        return { entries: current, isLastPage: true };
    };
}

test('legacy order detection blocks duplicates in the same scope before a write', async () => {
    await assert.rejects(() => assertNoLegacyOrder(source, assignment, clientId, nativeRequest()), /order_legacy_reference_requires_review/);
    const unrelated = [{ ...native, plentyId: 987 }, { ...native, referrerId: 7.26 }, { ...native, typeId: 4 }];
    await assertNoLegacyOrder(source, assignment, clientId, nativeRequest({ historical: unrelated }));
    await assert.rejects(() => assertNoLegacyOrder(source, assignment, clientId, nativeRequest({ order: { ...native, properties: null } })),
        /order_legacy_reference_unavailable/);
    await assert.rejects(() => assertNoLegacyOrder({ ...source, orderNumber: undefined }, assignment, clientId, nativeRequest()),
        /order_legacy_reference_unavailable/);
    await assert.rejects(() => assertNoLegacyOrder(source, assignment, clientId, async () => ({ entries: [], isLastPage: false })),
        /plenty_lookup_incomplete/);
});

test('legacy order review requires a unique and independently confirmed order in both systems', async () => {
    const review = (request = nativeRequest(), target = shop) => inspectLegacyOrder(id, assignment, clientId, request, target);
    const expected = { orderId: id, orderNumber: source.orderNumber, plentyOrderId: native.id, status: 'verified' };
    assert.deepEqual(await review(), expected);
    assert.deepEqual(await review(nativeRequest(), { ...shop,
        orderShipmentReference: async () => ({ salesChannelId: channelId, plentyOrderId: '21' }) }),
    { ...expected, status: 'already_referenced' });
    await assert.rejects(() => review(nativeRequest(), { ...shop, legacyOrderReference: async () => null }), /order_legacy_receipt_missing/);
    await assert.rejects(() => review(nativeRequest({ historical: [native, { ...native, id: 22 }] })), /order_legacy_receipt_conflict/);
    await assert.rejects(() => review(nativeRequest({ current: [{ ...native, id: 22, properties: [{ typeId: 7, value: 'ww-sw-' + id }] }] })),
        /order_legacy_receipt_conflict/);
    await assert.rejects(() => review(nativeRequest(), { ...shop,
        orderShipmentReference: async () => ({ salesChannelId: channelId, plentyOrderId: '900' }) }), /order_legacy_receipt_conflict/);
    const wrongAmount = { ...native, amounts: [{ ...native.amounts[0], grossTotal: 13.25 }] };
    await assert.rejects(() => review(nativeRequest({ order: wrongAmount })), /order_legacy_plenty_order_unverified/);
});

test('legacy Shopware receipt accepts the original contract and treats an absent legacy plugin as no receipt', async () => {
    const originalFetch = globalThis.fetch;
    const admin = new ShopwareAdmin('https://shop.invalid', 'test');
    try {
        for (const [response, expected] of [
            [Response.json({ shopwareOrderId: id, plentyId: clientId, plentymarketsOrderId: native.id }),
                { plentyId: clientId, plentyOrderId: native.id }],
            [new Response(null, { status: 204 }), null],
            [new Response(null, { status: 404 }), null],
        ]) {
            globalThis.fetch = async (url, opts) => {
                assert.equal(opts.method, 'GET');
                assert.equal(url, 'https://shop.invalid/api/hashtagesplentyconnector/check/' + id);
                return response;
            };
            assert.deepEqual(await admin.legacyOrderReference(id), expected);
        }
        globalThis.fetch = async () => Response.json({ shopwareOrderId: channelId, plentyId: clientId, plentymarketsOrderId: native.id });
        await assert.rejects(() => admin.legacyOrderReference(id), /order_legacy_receipt_invalid/);
    } finally {
        globalThis.fetch = originalFetch;
    }
});

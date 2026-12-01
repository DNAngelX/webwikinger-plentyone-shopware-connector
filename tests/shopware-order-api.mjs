// SPDX-License-Identifier: GPL-3.0-only

import assert from 'node:assert/strict';
import { ShopwareAdmin } from '../relay/shopware.mjs';

const origin = 'https://shop.example.invalid';
const channel = 'a'.repeat(32);
const order = 'b'.repeat(32);
const cursor = '9007199254740993';
const entries = [{ orderId: order }];
const report = { salesChannelId: channel, enabled: true, entries, counts: { pending: 1, confirmed: 0 }, nextCursor: cursor };
const reference = { orderId: order, salesChannelId: channel, queuedAt: '2026-12-01 03:15:00.000' };
const admin = new ShopwareAdmin(origin, 'test-access-token');

const requests = [];
const fetchOriginal = globalThis.fetch;
let response = Response.json(report);
globalThis.fetch = async (target, options) => {
    requests.push({ path: new URL(target).pathname, query: new URL(target).searchParams, method: options.method });
    return typeof response === 'function' ? response(new URL(target), options) : response;
};

try {
    assert.deepEqual(await admin.orderOverview(channel, { status: 'pending', limit: 1, before: cursor }), report);
    assert.deepEqual(requests[0], {
        path: '/api/_action/webwikinger-plenty/v1/channels/' + channel + '/order-overview',
        query: new URLSearchParams({ status: 'pending', limit: '1', before: cursor }), method: 'GET',
    });
    await assert.rejects(admin.orderOverview(channel, { before: '0' }), /invalid_order_overview_query/);
    await assert.rejects(admin.queueOrder(order, 'wrong channel'), /invalid_order_queue_scope/);
    assert.equal(requests.length, 1);

    response = Response.json(reference);
    assert.deepEqual(await admin.queueOrder(order, channel), reference);
    assert.deepEqual(requests[1], {
        path: '/api/_action/webwikinger-plenty/v1/orders/' + order + '/queue',
        query: new URLSearchParams({ salesChannelId: channel }), method: 'POST',
    });
    response = Response.json({ error: 'order_sales_channel_mismatch' }, { status: 409 });
    await assert.rejects(admin.queueOrder(order, channel), /shopware_http_409:order_sales_channel_mismatch/);
    response = Response.json({ ...reference, salesChannelId: 'c'.repeat(32) });
    await assert.rejects(admin.queueOrder(order, channel), /shopware_order_queue_mismatch/);
    response = Response.json({ ...report, nextCursor: '' });
    await assert.rejects(admin.orderOverview(channel), /invalid_order_overview_response/);

    const olderOrder = 'a'.repeat(32);
    const candidate = { orderId: order, orderNumber: '10010', orderedAt: '2026-03-01 03:15:00.000',
        plentyClientId: 123, plentyOrderId: 456, status: 'candidate' };
    const conflict = { ...candidate, orderId: olderOrder, plentyClientId: null, plentyOrderId: null, status: 'conflict' };
    const candidates = { salesChannelId: channel, sourceAvailable: true, entries: [candidate, conflict], nextCursor: olderOrder };
    response = Response.json(candidates);
    assert.deepEqual(await admin.legacyOrderCandidates(channel, { limit: 2, before: 'c'.repeat(32) }), candidates);
    assert.deepEqual(requests.at(-1), {
        path: '/api/_action/webwikinger-plenty/v1/channels/' + channel + '/legacy-order-candidates',
        query: new URLSearchParams({ limit: '2', before: 'c'.repeat(32) }), method: 'GET',
    });
    for (const unexpected of [
        { ...candidates, entries: [candidate, candidate] },
        { ...candidates, entries: [conflict, candidate] },
        { ...candidates, entries: [{ ...candidate, plentyOrderId: null }, conflict] },
        { ...candidates, nextCursor: order },
        { ...candidates, sourceAvailable: false },
        { ...candidates, salesChannelId: 'd'.repeat(32) },
    ]) {
        response = Response.json(unexpected);
        await assert.rejects(admin.legacyOrderCandidates(channel, { limit: 2 }), /invalid_legacy_order_candidates_response/);
    }
    const missing = { salesChannelId: channel, sourceAvailable: false, entries: [], nextCursor: null };
    response = Response.json(missing);
    assert.deepEqual(await admin.legacyOrderCandidates(channel), missing);
    await assert.rejects(admin.legacyOrderCandidates(channel, { before: '50' }), /invalid_legacy_order_candidates/);

    const transactionId = 'c'.repeat(32);
    const method = 'd'.repeat(32);
    const paymentEntry = { orderId: order, transactionId, plentyOrderId: '501' };
    response = Response.json({ salesChannelId: channel, enabled: true, entries: [paymentEntry], nextCursor: null });
    assert.deepEqual((await admin.pendingOrderPayments(channel, [method], 1, cursor)).entries, [paymentEntry]);
    assert.deepEqual(requests.at(-1), {
        path: '/api/_action/webwikinger-plenty/v1/channels/' + channel + '/pending-payments',
        query: new URLSearchParams({ limit: '1', after: cursor, methods: method }), method: 'GET',
    });
    response = Response.json({ ...paymentEntry, confirmedAt: '2026-12-01 03:15:00.000' });
    assert.equal((await admin.confirmTransferredPayment(order, transactionId, 501)).plentyOrderId, '501');
    assert.equal(requests.at(-1).method, 'PUT');
    await assert.rejects(() => admin.confirmTransferredPayment(order, transactionId, 502), /shopware_payment_confirmation_mismatch/);

    const addressEntry = { orderId: order, plentyOrderId: '501', sourceVersion: 'a'.repeat(64) };
    response = Response.json({ protocol: 1, orderAddressChanges: true });
    assert.equal(await admin.supportsOrderAddressChanges(), true);
    response = Response.json({ salesChannelId: channel, enabled: true, entries: [addressEntry], nextCursor: null });
    assert.deepEqual((await admin.pendingOrderAddressChanges(channel, 1, cursor)).entries, [addressEntry]);
    assert.deepEqual(requests.at(-1), {
        path: '/api/_action/webwikinger-plenty/v1/channels/' + channel + '/pending-address-changes',
        query: new URLSearchParams({ limit: '1', after: cursor }), method: 'GET',
    });
    response = Response.json({ salesChannelId: channel, enabled: true, entries: [{ ...addressEntry, sourceVersion: 'bad' }], nextCursor: null });
    await assert.rejects(() => admin.pendingOrderAddressChanges(channel), /invalid_order_address_queue_response/);
    response = Response.json({ ...addressEntry, salesChannelId: channel });
    assert.deepEqual(await admin.confirmOrderAddressChange(addressEntry, channel), { ...addressEntry, salesChannelId: channel });
    assert.equal(requests.at(-1).method, 'PUT');
    response = Response.json({ ...addressEntry, salesChannelId: channel, sourceVersion: 'b'.repeat(64) });
    await assert.rejects(() => admin.confirmOrderAddressChange(addressEntry, channel), /order_address_confirmation_mismatch/);

    const captureState = 'e'.repeat(32);
    const refundState = 'f'.repeat(32);
    response = (url, options) => {
        if (url.pathname === '/api/search/order') return Response.json({ data: [{ id: order, transactions: [{
            id: transactionId, captures: [{ stateId: captureState, stateMachineState: null, refunds: [{ stateId: refundState, stateMachineState: null }] }],
        }] }] });
        assert.equal(url.pathname, '/api/search/state-machine-state');
        assert.deepEqual(JSON.parse(options.body).filter[0].value, [captureState, refundState]);
        return Response.json({ data: [{ id: captureState, technicalName: 'completed' }, { id: refundState, technicalName: 'failed' }] });
    };
    const capture = (await admin.orderPaymentMetadata(order)).transactions[0].captures[0];
    assert.equal(capture.stateMachineState.technicalName, 'completed');
    assert.equal(capture.refunds[0].stateMachineState.technicalName, 'failed');
} finally {
    globalThis.fetch = fetchOriginal;
}

console.log('Shopware order queries preserve large cursors, scope manual queueing and report rejected channels.');

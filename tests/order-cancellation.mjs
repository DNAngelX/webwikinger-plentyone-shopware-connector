// SPDX-License-Identifier: GPL-3.0-only

import assert from 'node:assert/strict';
import { syncOrderCancellation } from '../relay/order-cancellation.mjs';

const orderId = 'a'.repeat(32);
const channel = 'b'.repeat(32);
const version = 'c'.repeat(64);
const assignment = { shopwareSalesChannelId: channel, plentyReferrerId: 7.25 };
const configuration = { plentyClientId: 12, jobs: { orders: true }, orderStatusExports: { cancel: 8.3 },
    orderCancellationImport: { maxStatusId: 6.1, customerStatusId: 8, fallbackStatusId: 8.2 } };
const initialSale = { id: 23, typeId: 1, plentyId: 12, referrerId: 7.25, statusId: 4.1,
    lockStatus: 'unlocked', updatedAt: '2026-01-01T10:00:00Z', dates: [], properties: [{ typeId: 7, value: 'ww-sw-' + orderId }] };
const initialReceipt = { plentyOrderId: '23', salesChannelId: channel, confirmedAt: '2026-01-01T10:00:00Z' };
let sale = { ...initialSale };
let receipt = { ...initialReceipt };
let currentVersion = version;
let writes = 0;
let deliveries = [];
const request = async (path, body, method, response) => {
    if (path.startsWith('orders/23?')) return sale;
    if (path.startsWith('orders?')) {
        const query = new URLSearchParams(path.split('?')[1]);
        assert.equal(query.get('parentOrderId'), '23');
        assert.equal(query.get('orderType'), '2,13');
        return { page: 1, isLastPage: true, entries: deliveries };
    }
    assert.equal(path, 'orders/23');
    assert.equal(method, 'PUT');
    assert.equal(response, 'status');
    assert.deepEqual(Object.keys(body), ['statusId']);
    writes++;
    sale = { ...sale, statusId: body.statusId, lockStatus: 'locked' };
};
const shop = {
    orderShipmentReference: async id => { assert.equal(id, orderId); return receipt; },
    orderCancellationSource: async (target, id) => { assert.equal(target, channel); assert.equal(id, orderId); return currentVersion; },
};
const run = (apply, overrides = {}) => syncOrderCancellation(orderId, assignment, configuration, {
    apply, request, shop, expectedOrderId: '23', sourceVersion: version, beforeWrite: async () => {}, ...overrides,
});

assert.deepEqual(await run(false), { plentyOrderId: 23, changed: true, fromStatusId: 4.1, toStatusId: 8 });
assert.equal(writes, 0);
assert.equal((await run(true)).toStatusId, 8);
assert.deepEqual(await run(true), { plentyOrderId: 23, changed: false, fromStatusId: 8 });
assert.equal(writes, 1);
sale = { ...initialSale, statusId: 5 };
assert.equal((await run(false)).toStatusId, 8.2);
sale = { ...initialSale, statusId: 6.1 };
assert.equal((await run(true)).toStatusId, 8.2);
sale = { ...initialSale, statusId: 8.3, lockStatus: 'locked' };
assert.deepEqual(await run(true), { plentyOrderId: 23, changed: false, fromStatusId: 8.3 });
sale = { ...initialSale, statusId: 6.2 };
assert.equal((await run(true)).reason, 'order_status_above_limit');
sale = { ...initialSale, dates: [{ typeId: 5, date: initialSale.updatedAt }] };
assert.equal((await run(true)).reason, 'order_dispatched');
sale = { ...initialSale };
const delivery = { id: 24, plentyId: 12, typeId: 2, dates: [{ typeId: 5, date: initialSale.updatedAt }],
    orderReferences: [{ referenceType: 'parent', orderId: 24, originOrderId: 23 }] };
deliveries = [delivery];
assert.equal((await run(true)).reason, 'order_dispatched');
deliveries = [{ ...delivery, plentyId: 13 }];
await assert.rejects(() => run(true), /order_cancellation_shipments_unverified/);
deliveries = [];
await assert.rejects(() => run(true, { beforeWrite: async () => { deliveries = [delivery]; } }), /order_cancellation_state_changed/);
deliveries = [];
sale = { ...initialSale, lockStatus: 'locked' };
await assert.rejects(() => run(true), /order_cancellation_target_unsupported/);
sale = { ...initialSale };
await assert.rejects(() => run(true, { beforeWrite: async () => { sale.statusId = 7; } }), /order_cancellation_state_changed/);
sale = { ...initialSale };
await assert.rejects(() => run(true, { beforeWrite: async () => { currentVersion = 'd'.repeat(64); } }), /order_cancellation_state_changed/);
currentVersion = version;
await assert.rejects(() => run(true, { expectedOrderId: '24' }), /order_cancellation_destination_unverified/);
sale.properties = [{ typeId: 7, value: 'legacy-sale-123' }];
await assert.rejects(() => run(true), /order_cancellation_source_unverified/);
receipt = { ...initialReceipt, legacyExternalOrderId: 'legacy-sale-123' };
assert.equal((await run(false)).toStatusId, 8);
await assert.rejects(() => run(true, { request: async (path, ...args) => path === 'orders/23' ? true : request(path, ...args) }),
    /order_cancellation_confirmation_mismatch/);
assert.equal(writes, 2);

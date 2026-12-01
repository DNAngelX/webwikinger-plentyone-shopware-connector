// SPDX-License-Identifier: GPL-3.0-only

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { syncOrderPaymentMethod } from '../relay/order-payment-method.mjs';

const id = digit => digit.repeat(32);
const orderId = id('a');
const channel = id('b');
const assignment = { shopwareSalesChannelId: channel, plentyReferrerId: 7.25 };
const configuration = { plentyClientId: 12, jobs: { orders: true }, orderImport: { locationId: 17, currency: 'EUR' },
    mappings: { payment: [{ plentyId: '4', shopwareId: id('c') }, { plentyId: '5', shopwareId: id('d') }] } };
const source = { id: orderId, salesChannelId: channel, stateMachineState: { technicalName: 'open' }, currency: { isoCode: 'EUR' },
    amountTotal: 12.34, currencyFactor: 1, createdAt: '2021-01-01T10:00:00.000Z', primaryOrderTransactionId: id('f'), transactions: [
        { id: id('e'), paymentMethodId: id('c'), stateMachineState: { technicalName: 'cancelled' }, captures: [] },
        { id: id('f'), paymentMethodId: id('d'), stateMachineState: { technicalName: 'open' }, captures: [], createdAt: '2021-01-01T11:00:00.000Z' },
    ] };
const target = { id: 23, typeId: 1, plentyId: 12, referrerId: assignment.plentyReferrerId, locationId: 17, lockStatus: 'unlocked',
    updatedAt: '2021-01-01T12:00:00Z', dates: [], documents: [], properties: [
        { typeId: 3, value: '4' }, { typeId: 7, value: 'ww-sw-' + orderId }, { typeId: 15, value: 'manual' },
    ], amounts: [{ currency: 'EUR', isSystemCurrency: true, grossTotal: 12.34, paidAmount: '0.0000' }] };
const shops = { orderShipmentReference: async () => ({ salesChannelId: channel, plentyOrderId: '23', confirmedAt: '2021-01-01T12:00:00Z' }),
    orderPaymentMetadata: async (_, limit) => { assert.equal(limit, 11); return structuredClone(source); } };
let payments = [];
const writes = [];
const request = async (path, body, method) => {
    if (path.startsWith('orders/23?')) return structuredClone(target);
    if (path.startsWith('payments/orders/23?')) return payments;
    assert.equal(path, 'orders/23/properties/3');
    assert.equal(method, 'PUT');
    assert.deepEqual(body, { orderId: 23, typeId: 3, value: '5' });
    target.properties[0].value = body.value;
    writes.push(path);
    throw new Error('test_lost_payment_method_response');
};
const run = (apply, beforeWrite = async () => {}, expected = {}) => syncOrderPaymentMethod(orderId, assignment, configuration,
    { request, shop: shops, beforeWrite, apply, ...expected });
assert.deepEqual(await run(false), { plentyOrderId: 23, changed: true, fromPaymentMethodId: 4, toPaymentMethodId: 5 });
const sourceVersion = createHash('sha256').update([id('f'), id('d'), source.createdAt, source.transactions[1].createdAt].join(':')).digest('hex');
assert.equal((await run(false, undefined, { expectedOrderId: '23', sourceVersion })).changed, true);
await assert.rejects(() => run(true, undefined, { expectedOrderId: '32', sourceVersion }), /order_payment_method_destination_unverified/);
source.transactions[1].updatedAt = '2021-01-01T11:01:00.000Z';
await assert.rejects(() => run(true, undefined, { expectedOrderId: '23', sourceVersion }), /order_payment_method_state_changed/);
assert.deepEqual(writes, []);
payments = [{ id: 1 }];
await assert.rejects(() => run(true), /order_payment_method_has_payments/);
payments = [];
source.transactions[0].stateMachineState.technicalName = 'open';
await assert.rejects(() => run(true), /order_payment_method_source_unsupported/);
source.transactions[0].stateMachineState.technicalName = 'cancelled';
await assert.rejects(() => run(true, async () => { target.updatedAt = '2021-01-01T12:01:00Z'; }), /order_payment_method_state_changed/);
assert.deepEqual(writes, []);
await assert.rejects(() => run(true), /test_lost_payment_method_response/);
assert.deepEqual(await run(true), { plentyOrderId: 23, changed: false, fromPaymentMethodId: 5, toPaymentMethodId: 5 });
assert.deepEqual(writes, ['orders/23/properties/3']);
assert.deepEqual(target.properties[2], { typeId: 15, value: 'manual' });

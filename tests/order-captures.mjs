// SPDX-License-Identifier: GPL-3.0-only

import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { OrderJournal } from '../relay/order-journal.mjs';
import { inspectPaymentCaptures, planOrderCaptures } from '../relay/order-plan.mjs';
import { syncOrderCaptures } from '../relay/order-payment.mjs';

const id = digit => digit.repeat(32);
const entry = { orderId: id('a'), transactionId: id('b'), plentyOrderId: '51' };
const assignment = { shopwareSalesChannelId: id('c'), plentyReferrerId: 7.25 };
const config = { plentyClientId: 123, orderImport: { currency: 'EUR' }, mappings: { payment: [
    { plentyId: '4', shopwareId: id('d'), importPaid: true, importCaptures: true },
] } };
const state = technicalName => ({ technicalName });
const capture = (id, totalPrice, status = 'completed', refunds = []) => ({ id, amount: { totalPrice }, stateMachineState: state(status), refunds });
const first = capture(id('1'), 5);
const second = capture(id('2'), 7.5);
const input = (status, captures) => ({
    id: entry.orderId, salesChannelId: assignment.shopwareSalesChannelId, amountTotal: 12.5, currencyFactor: 1,
    currency: { isoCode: 'EUR', totalRounding: { decimals: 2 } }, stateMachineState: state('open'),
    transactions: [{ id: entry.transactionId, paymentMethodId: id('d'), stateMachineState: state(status), amount: { totalPrice: 12.5 }, captures }],
});
let liveOrder = input('paid_partially', [first, capture(id('3'), 0, 'pending')]);
const fullOrder = input('paid', [second, first]);
const partial = planOrderCaptures(liveOrder, entry, assignment, config);
const full = planOrderCaptures(fullOrder, entry, assignment, config);
assert.equal(partial.paid, 500);
assert.equal(full.paid, 1250);
assert.equal(full.payments[0].reference, partial.payments[0].reference);
assert.notEqual(full.payments[0].reference, full.payments[1].reference);
assert.throws(() => planOrderCaptures(input('paid', [first]), entry, assignment, config), /order_capture_amount_mismatch/);
assert.throws(() => planOrderCaptures(input('paid_partially', [first, second]), entry, assignment, config), /order_capture_amount_mismatch/);
assert.throws(() => planOrderCaptures(input('paid_partially', [first, first]), entry, assignment, config), /order_capture_history_incomplete/);
const refund = { id: id('5'), stateMachineState: state('completed'), amount: { totalPrice: 2 } };
const refunded = input('paid', [capture(first.id, 5, 'completed', [refund]), second]);
assert.deepEqual(inspectPaymentCaptures(refunded).captures[0].refunds, [{ id: refund.id, amount: 200 }]);
assert.throws(() => planOrderCaptures(refunded, entry, assignment, config), /order_captured_payment_has_refunds/);

const directory = await mkdtemp(join(tmpdir(), 'webwikinger-capture-test-'));
const journal = new OrderJournal(join(directory, 'orders.sqlite'));
const payments = new Map();
const properties = new Map();
const relations = new Set();
const writes = [];
const nativeOrder = {
    id: 51, plentyId: 123, typeId: 1, referrerId: assignment.plentyReferrerId,
    properties: [{ typeId: 7, value: 'ww-sw-' + entry.orderId }, { typeId: 3, value: '4' }],
};
async function request(path, body) {
    const url = new URL(path, 'https://test.example.invalid');
    const [entity, key, relation] = url.pathname.slice(1).split('/');
    if (body === undefined) {
        if (entity === 'orders' && key === '51') return { ...nativeOrder, amounts: [{ currency: 'EUR', isSystemCurrency: true,
            grossTotal: 12.5, paidAmount: [...relations].reduce((sum, id) => sum + payments.get(id).amount, 0) }] };
        if (entity === 'payments' && key === 'orders') return [...relations].map(id => payments.get(id));
        if (entity === 'payments' && key === 'property') return [...properties.values()]
            .filter(row => path.split('/').at(-1).split('?')[0] === row.value).map(row => payments.get(row.paymentId));
        if (entity === 'payments' && relation === 'properties') return properties.has(Number(key)) ? [properties.get(Number(key))] : [];
        if (entity === 'payments' && payments.has(Number(key))) return payments.get(Number(key));
        throw new Error('test_unexpected_read');
    }
    writes.push(path);
    if (path === 'payments') {
        const id = 100 + payments.size;
        payments.set(id, { ...body, id });
        return { id };
    }
    if (path === 'payments/properties') {
        const id = 200 + properties.size;
        properties.set(body.paymentId, { ...body, id });
        return { id };
    }
    if (path === 'payment/' + key + '/order/51') {
        assert.ok(properties.has(Number(key)));
        relations.add(Number(key));
        return { id: 300 + relations.size, paymentId: Number(key), orderId: 51 };
    }
    throw new Error('test_unexpected_write');
}
const settle = context => syncOrderCaptures(entry, assignment, config, { instance: 'https://test.example.invalid', journal,
    request, beforeWrite: async () => {}, readSource: async () => liveOrder, ...context });

try {
    assert.deepEqual(await settle({ journal: null }), { orderId: 51, captureIds: [first.id] });
    assert.deepEqual(writes, []);
    assert.deepEqual(await settle(), { orderId: 51, captureIds: [first.id] });
    assert.deepEqual(writes, ['payments', 'payments/properties', 'payment/100/order/51']);
    liveOrder = fullOrder;
    assert.deepEqual(await settle(), { orderId: 51, captureIds: [first.id, second.id] });
    assert.deepEqual(writes.slice(3), ['payments', 'payments/properties', 'payment/101/order/51']);
    assert.equal(payments.get(100).amount, 5);
    assert.equal(payments.get(101).amount, 7.5);
    await settle();
    assert.equal(writes.length, 6);
    liveOrder = refunded;
    await assert.rejects(() => settle(), /order_captured_payment_has_refunds/);
    liveOrder = fullOrder;
    relations.clear();
    payments.set(999, { ...payments.get(100), id: 999, amount: 12.5 });
    properties.set(999, { id: 999, paymentId: 999, typeId: 1, value: full.originalReference });
    relations.add(999);
    assert.deepEqual(await settle(), { orderId: 51, captureIds: [first.id, second.id] });
    assert.equal(writes.length, 6);
    properties.get(999).value = 'unrelated-bank-transfer';
    await assert.rejects(() => settle(), /order_existing_payment_conflict/);
    assert.equal(writes.length, 6);
} finally {
    journal.close();
    await rm(directory, { recursive: true, force: true });
}

console.log('Partial capture transfer, final balance, historical aggregate and unsafe refunds verified.');

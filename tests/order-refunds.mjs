// SPDX-License-Identifier: GPL-3.0-only

import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { OrderJournal } from '../relay/order-journal.mjs';
import { planOrderCaptures } from '../relay/order-plan.mjs';
import { prepareOrderRefunds } from '../relay/order-refund.mjs';

const id = digit => digit.repeat(32);
const entry = { orderId: id('a'), transactionId: id('b'), plentyOrderId: '51' };
const assignment = { shopwareSalesChannelId: id('c'), plentyReferrerId: 7.25 };
const configuration = { plentyClientId: 123, orderImport: { currency: 'EUR' }, mappings: { payment: [
    { plentyId: '4', shopwareId: id('d'), importPaid: true, importCaptures: true, importRefunds: true },
] } };
const state = technicalName => ({ technicalName });
const source = { id: entry.orderId, salesChannelId: assignment.shopwareSalesChannelId, amountTotal: 12, currencyFactor: 1,
    currency: { isoCode: 'EUR', totalRounding: { decimals: 2 } }, stateMachineState: state('completed'),
    transactions: [{ id: entry.transactionId, paymentMethodId: id('d'), stateMachineState: state('refunded_partially'),
        amount: { totalPrice: 12 }, captures: [{ id: id('1'), amount: { totalPrice: 12 }, stateMachineState: state('completed'),
            refunds: [{ id: id('2'), amount: { totalPrice: 3 }, stateMachineState: state('completed') }] }] }] };

const plan = planOrderCaptures(source, entry, assignment, configuration);
const refund = plan.refunds[0];
assert.equal(refund.reference, 'ww-sw-refund-' + id('2'));
assert.deepEqual({ ...refund, reference: '' }, { reference: '', currency: 'EUR', methodId: 4, gross: 300, id: id('2'), captureId: id('1'), type: 'debit' });
const inconsistent = structuredClone(source);
inconsistent.transactions[0].stateMachineState = state('refunded');
assert.throws(() => planOrderCaptures(inconsistent, entry, assignment, configuration), /order_capture_amount_mismatch/);

const directory = await mkdtemp(join(tmpdir(), 'webwikinger-refund-test-'));
const journal = new OrderJournal(join(directory, 'orders.sqlite'));
const writes = [];
let creditNoteFound = true;
let wrongOrigin = false;
let sourceCaptured = true;
let fakePaidBalance = false;
let payment;
let linked = false;
let referenceProperties = [];
const paidCapture = { id: 71, mopId: 4, currency: 'EUR', type: 'credit', amount: 12, transactionType: 2, status: 3 };
async function request(path, body) {
    const url = new URL(path, 'https://test.example.invalid');
    if (body === undefined) {
        if (url.pathname === '/orders/search') {
            assert.deepEqual(Object.fromEntries(url.searchParams), { plentyId: '123', orderTypeId: '4', orderProperty_7: refund.reference, itemsPerPage: '2' });
            return { entries: creditNoteFound ? [{ id: 60 }] : [], isLastPage: true };
        }
        if (url.pathname === '/orders/51') return { id: 51, typeId: 1, plentyId: 123, referrerId: 7.25,
            amounts: [{ currency: 'EUR', isSystemCurrency: true, grossTotal: 12, paidAmount: sourceCaptured ? 12 : 0 }],
            properties: [{ typeId: 7, value: 'ww-sw-' + entry.orderId }, { typeId: 3, value: '4' }] };
        if (url.pathname === '/orders/60') return { id: 60, typeId: 4, plentyId: 123,
            amounts: [{ currency: 'EUR', isSystemCurrency: true, grossTotal: '-3.0000', paidAmount: linked || fakePaidBalance ? '-3.0000' : 0 }],
            properties: [{ typeId: 7, value: refund.reference }],
            orderReferences: [{ orderId: 60, originOrderId: wrongOrigin ? 49 : 51, referenceOrderId: 59, referenceType: 'parent' }] };
        if (url.pathname === '/payments/orders/51') return sourceCaptured ? [paidCapture] : [];
        if (url.pathname === '/payments/71/properties') return [{ id: 91, typeId: 1, paymentId: 71, value: plan.payments[0].reference }];
        if (url.pathname === '/payments/orders/60') return linked ? [payment] : [];
        if (url.pathname === '/payments/property/1/' + refund.reference) return referenceProperties.length ? [payment] : [];
        if (url.pathname === '/payments/72') return payment;
        if (url.pathname === '/payments/72/properties') return referenceProperties;
        throw new Error('test_unexpected_read');
    }
    writes.push(path);
    if (path === 'payments') {
        assert.deepEqual(body, { mopId: 4, amount: 3, exchangeRatio: 1, currency: 'EUR', type: 'debit', status: 3, transactionType: 2 });
        payment = { ...body, amount: '-3.0000', id: 72 };
        return { id: 72 };
    }
    if (path === 'payments/properties') {
        const id = 92 + referenceProperties.length;
        referenceProperties.push({ ...body, id });
        return { id };
    }
    if (path === 'payment/72/order/60') {
        assert.deepEqual(referenceProperties.map(row => [row.typeId, row.value]), [[1, refund.reference], [2, plan.payments[0].reference]]);
        linked = true;
        throw new Error('network_interrupted_after_refund_link');
    }
    throw new Error('test_unexpected_write');
}
const prepare = (options = {}) => prepareOrderRefunds(entry, assignment, configuration, {
    instance: 'https://test.example.invalid', journal, request, beforeWrite: async () => {}, readSource: async () => source, ...options,
});
const settle = async options => {
    const job = await prepare(options);
    return job.sync(job.refunds[0]);
};

try {
    assert.equal(await settle({ journal: null }), 60);
    assert.deepEqual(writes, []);
    creditNoteFound = false;
    await assert.rejects(() => settle(), /order_refund_credit_note_missing/);
    creditNoteFound = true;
    wrongOrigin = true;
    await assert.rejects(() => settle(), /order_refund_credit_note_unverified/);
    wrongOrigin = false;
    sourceCaptured = false;
    await assert.rejects(() => settle(), /order_refund_capture_unverified/);
    sourceCaptured = true;
    fakePaidBalance = true;
    await assert.rejects(() => settle(), /order_refund_credit_note_balance_conflict/);
    fakePaidBalance = false;
    assert.deepEqual(writes, []);
    await assert.rejects(() => settle(), /network_interrupted_after_refund_link/);
    assert.deepEqual(writes, ['payments', 'payments/properties', 'payments/properties', 'payment/72/order/60']);
    assert.equal(await settle(), 60);
    assert.equal(await settle({ journal: null }), 60);
    assert.equal(writes.length, 4);
    referenceProperties = referenceProperties.filter(row => row.typeId === 1);
    await assert.rejects(() => settle(), /order_payment_reference_unverified/);
    assert.equal(writes.length, 4);
} finally {
    journal.close();
    await rm(directory, { recursive: true, force: true });
}

console.log('Verified refund-to-credit-note matching, original payment reference and replay after link interruption.');

// SPDX-License-Identifier: GPL-3.0-only

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyPaymentStatus } from '../relay/payment-status.mjs';

const shopwareOrderId = 'a'.repeat(32);
const channel = 'b'.repeat(32);
const paymentMethodId = 'c'.repeat(32);
const transactionId = 'd'.repeat(32);
const assignment = { shopwareSalesChannelId: channel, plentyReferrerId: 6 };
const optIn = { plentyId: '4', shopwareId: paymentMethodId, exportPaymentStatus: true };
const config = { plentyClientId: 17, orderImport: { currency: 'EUR' }, mappings: { payment: [optIn] } };
const amounts = (grossTotal, paidAmount) => [{ isSystemCurrency: true, currency: 'EUR', grossTotal, paidAmount }];
const booking = (id, amount, type = 'credit', status = 3) => ({ id, amount, type, status, mopId: 4, currency: 'EUR', transactionType: 2 });

function fixture() {
    const sale = { id: 21, typeId: 1, plentyId: 17, referrerId: 6, amounts: amounts(10, 4),
        properties: [{ typeId: 7, value: 'ww-sw-' + shopwareOrderId }, { typeId: 3, value: '4' }] };
    const notes = new Map();
    const directory = new Map();
    const ledger = new Map([[21, [booking(31, 4)]]]);
    const txn = { id: transactionId, paymentMethodId, captures: [], amount: { totalPrice: 10 }, stateMachineState: { technicalName: 'open' } };
    const order = { id: shopwareOrderId, salesChannelId: channel, currencyFactor: 1, amountTotal: 10,
        currency: { isoCode: 'EUR', totalRounding: { decimals: 2 } }, primaryOrderTransactionId: transactionId, transactions: [txn] };
    const job = { action: 'payment', shopwareOrderId, salesChannelId: channel, plentyOrderId: 21, sourceOrderId: 21 };
    const calls = [];
    const request = async path => {
        const [route, query] = path.split('?');
        const filter = new URLSearchParams(query);
        if (route === 'orders/search') return { entries: directory.get(filter.get('orderReference_parent') + ':' + filter.get('orderTypeId')) ?? [], isLastPage: true };
        const id = Number(route.split('/').at(-1));
        if (route.startsWith('payments/orders/')) return { entries: ledger.get(id) ?? [], isLastPage: true };
        return id === 21 ? sale : notes.get(id);
    };
    const context = {
        apply: true, request, beforeWrite: async () => calls.push('guard'),
        shop: {
            orderShipmentReference: async () => ({ salesChannelId: channel, plentyOrderId: '21' }),
            orderPaymentMetadata: async () => order,
            applyPaymentStatus: async (target, body) => {
                assert.equal(target, shopwareOrderId);
                assert.deepEqual({ ...body, state: null }, { transactionId, paymentMethodId, grossMinor: 1000, currency: 'EUR',
                    plentyOrderId: '21', salesChannelId: channel, state: null });
                calls.push(body.state);
                txn.stateMachineState.technicalName = body.state;
                return { entityId: transactionId, changed: true };
            },
        },
    };
    const creditNote = (id, parent, refund) => {
        notes.set(id, { id, typeId: 4, plentyId: 17, amounts: amounts(-refund, -refund),
            orderReferences: [{ orderId: id, originOrderId: 21, referenceOrderId: parent, referenceType: 'parent' }] });
        directory.set(parent + ':4', [...(directory.get(parent + ':4') ?? []), { id }]);
        ledger.set(id, [booking(id + 100, -refund, 'debit')]);
    };

    return { job, sale, directory, ledger, txn, calls, context, creditNote };
}

test('booked amounts produce partial and full payment and refunds from linked credit notes', async () => {
    const { job, sale, directory, ledger, context, calls, creditNote } = fixture();
    assert.deepEqual(await applyPaymentStatus(job, assignment, config, context), { changed: true });
    ledger.set(21, [booking(31, 4), booking(32, 6)]);
    sale.amounts = amounts(10, 10);
    await applyPaymentStatus(job, assignment, config, context);
    creditNote(25, 21, 3);
    await applyPaymentStatus({ ...job, sourceOrderId: 25 }, assignment, config, context);
    directory.set('21:3', [{ id: 24 }]);
    creditNote(26, 24, 7);
    ledger.set(21, [booking(31, 4, 'credit', 9), booking(32, 6)]);
    sale.amounts = amounts(10, 0);
    await applyPaymentStatus({ ...job, sourceOrderId: 26 }, assignment, config, context);
    assert.deepEqual(await applyPaymentStatus(job, assignment, config, context), { changed: false });
    assert.deepEqual(calls, ['guard', 'paid_partially', 'guard', 'paid', 'guard', 'refunded_partially', 'guard', 'refunded']);
});

test('pending payments are skipped and a changed booking cannot be written with stale evidence', async () => {
    const { job, sale, ledger, context, calls } = fixture();
    assert.deepEqual(await applyPaymentStatus(job, assignment, config, { ...context, apply: false }), { changed: true });
    assert.deepEqual(calls, []);
    context.beforeWrite = async () => {
        ledger.set(21, [booking(31, 10)]);
        sale.amounts = amounts(10, 10);
    };
    await assert.rejects(applyPaymentStatus(job, assignment, config, context), /payment_status_source_changed/);
    ledger.set(21, [booking(31, 10, 'credit', 2)]);
    sale.amounts = amounts(10, 0);
    assert.deepEqual(await applyPaymentStatus(job, assignment, config, context), { superseded: true });
    assert.deepEqual(calls, []);
});

test('unknown refunds, conflicting mappings and provider-managed captures stay out of the return path', async () => {
    const first = fixture();
    first.ledger.set(21, [booking(31, 4, 'credit', 10)]);
    await assert.rejects(applyPaymentStatus(first.job, assignment, config, first.context), /payment_status_refunds_unverified/);
    const second = fixture();
    const twoDirections = { ...config, mappings: { payment: [optIn, { plentyId: '5', shopwareId: paymentMethodId, importPaid: true }] } };
    await assert.rejects(applyPaymentStatus(second.job, assignment, twoDirections, second.context), /payment_status_method_unverified/);
    second.txn.captures.push({ id: 'existing' });
    await assert.rejects(applyPaymentStatus(second.job, assignment, config, second.context), /payment_status_provider_owned/);
    assert.deepEqual([...first.calls, ...second.calls], []);
});

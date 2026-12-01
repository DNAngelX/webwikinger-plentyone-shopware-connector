// SPDX-License-Identifier: GPL-3.0-only

import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { OrderJournal } from '../relay/order-journal.mjs';
import { writeOrderPayment } from '../relay/order-payment.mjs';
import { providerPaymentReference } from '../relay/order-payment-reference.mjs';

const paypal = 'PAYPAL-TEST-ORDER';
const field = value => ({ customFields: { swag_paypal_order_id: value } });
assert.equal(providerPaymentReference({}, {}, undefined), null);
assert.equal(providerPaymentReference({}, field(paypal), 'paypal'), paypal);
assert.equal(providerPaymentReference(field(paypal), field(paypal), 'paypal'), paypal);
assert.equal(providerPaymentReference({ customFields: { mollie_payments: { payment_id: 'tr_test' } } }, {}, 'mollie'), 'tr_test');
assert.equal(providerPaymentReference({}, { customFields: { stripe_payment_context: { payment: { payment_intent_id: 'pi_test' } } } }, 'stripe'), 'pi_test');
assert.throws(() => providerPaymentReference(field(paypal), field('DIFFERENT-ORDER'), 'paypal'), /order_provider_reference_conflict/);
assert.throws(() => providerPaymentReference({}, field('file.txt\ninvalid'), 'paypal'), /order_provider_reference_invalid/);
assert.throws(() => providerPaymentReference({}, field(paypal), '__proto__'), /order_provider_reference_type_invalid/);
assert.throws(() => providerPaymentReference({}, {}, 'paypal'), /order_provider_reference_missing/);

const directory = await mkdtemp(join(tmpdir(), 'webwikinger-payment-reference-test-'));
const journal = new OrderJournal(join(directory, 'orders.sqlite'));
const plan = { reference: 'ww-sw-pay-' + 'a'.repeat(40), providerReference: paypal, methodId: 4, currency: 'EUR', gross: 1234 };
const payment = { id: 21, mopId: 4, currency: 'EUR', amount: 12.34, type: 'credit', transactionType: 2, status: 3 };
const properties = new Map([[1, { id: 12, paymentId: 21, typeId: 1, value: plan.reference }]]);
const writes = [];
let loseResponse = true;
async function request(path, body) {
    if (path === 'payments/orders/15?itemsPerPage=100') return [payment];
    if (path === 'payments/property/1/' + plan.reference + '?itemsPerPage=2') return [payment];
    if (path === 'payments/21/properties?itemsPerPage=50') return [...properties.values()];
    assert.equal(path, 'payments/properties');
    assert.ok(!properties.has(body.typeId));
    assert.equal(body.paymentId, 21);
    const saved = { id: 20 + body.typeId, ...body };
    properties.set(body.typeId, saved);
    writes.push(body.typeId);
    if (loseResponse) {
        loseResponse = false;
        throw new Error('test_lost_provider_reference_response');
    }
    return saved;
}
const write = () => writeOrderPayment(plan, 15, 'connector-order-15', journal, request, async () => {});
try {
    await assert.rejects(write, /test_lost_provider_reference_response/);
    assert.deepEqual(writes, [2]);
    assert.equal(await write(), 21);
    assert.equal(await write(), 21);
    assert.deepEqual(writes, [2, 3]);
    assert.deepEqual([...properties.values()].map(row => row.value), [plan.reference, paypal, paypal]);
    properties.get(3).value = 'existing-manual-reference';
    await assert.rejects(write, /order_payment_reference_conflict/);
    assert.equal(properties.get(3).value, 'existing-manual-reference');
    assert.deepEqual(writes, [2, 3]);
} finally {
    journal.close();
    await rm(directory, { recursive: true, force: true });
}

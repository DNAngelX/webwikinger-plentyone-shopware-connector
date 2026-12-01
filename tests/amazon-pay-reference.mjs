// SPDX-License-Identifier: GPL-3.0-only

import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sendAmazonPayReference } from '../relay/amazon-pay-reference.mjs';
import { OrderJournal } from '../relay/order-journal.mjs';

const id = digit => digit.repeat(32);
const channel = id('a');
const order = id('b');
const providerReference = 'TEST-AMAZON-CHARGE-PERMISSION';
const assignment = { shopwareSalesChannelId: channel, plentyReferrerId: 7.25 };
const configuration = { connectionKey: 'fixture', plentyClientId: 12, jobs: { orders: true }, exportAmazonPayReference: true,
    orderImport: { currency: 'EUR' }, mappings: { payment: [{ plentyId: '4', shopwareId: id('c'), importPaid: true, providerReferenceType: 'amazonPay' }] } };
const job = { action: 'amazonPayReference', shopwareOrderId: order, salesChannelId: channel, plentyOrderId: 23, sourceOrderId: 23 };
const sale = { id: 23, typeId: 1, plentyId: 12, referrerId: assignment.plentyReferrerId,
    properties: [{ typeId: 3, value: '4' }, { typeId: 7, value: 'ww-sw-' + order }],
    amounts: [{ currency: 'EUR', isSystemCurrency: true, grossTotal: 12.34, paidAmount: '12.3400' }] };
const source = { id: order, salesChannelId: channel, currency: { isoCode: 'EUR' }, amountTotal: 12.34, currencyFactor: 1,
    transactions: [{ id: id('d'), paymentMethodId: id('c'), stateMachineState: { technicalName: 'paid' },
        customFields: { swag_amazon_pay_charge_permission_id: providerReference } }] };
const payments = [{ id: 37, mopId: 4, currency: 'EUR', amount: 12.34, type: 'credit', transactionType: 2, status: 3 }];
let reference = providerReference;
const request = async path => {
    if (path.startsWith('orders/23?')) return sale;
    if (path === 'payments/orders/23?itemsPerPage=100') return payments;
    if (path === 'payments/37/properties?itemsPerPage=50') return [{ id: 9, paymentId: 37, typeId: 2, value: reference }];
    assert.fail('Unexpected receiver test route');
};
const shop = { orderShipmentReference: async () => ({ salesChannelId: channel, plentyOrderId: '23' }), orderPaymentMetadata: async () => source };
const environment = { PLENTY_AMAZON_PAY_CALLBACK_URL: 'https://receiver.example.invalid/amazon-shopware-connect',
    PLENTY_AMAZON_PAY_CALLBACK_KEY: 'synthetic-key' };
const directory = await mkdtemp(join(tmpdir(), 'webwikinger-amazon-pay-test-'));
const journal = new OrderJournal(join(directory, 'orders.sqlite'));
let deliveries = 0;
const run = (apply, overrides = {}) => sendAmazonPayReference(job, assignment, configuration, {
    apply, request, shop, environment, journal, instance: 'https://plenty.example.invalid', beforeWrite: async () => {},
    send: async (url, options) => {
        deliveries++;
        assert.equal(url.href, environment.PLENTY_AMAZON_PAY_CALLBACK_URL);
        assert.equal(options.redirect, 'error');
        assert.match(options.headers['Idempotency-Key'], /^[a-f0-9]{64}$/);
        assert.deepEqual(JSON.parse(options.body), { key: 'synthetic-key', order_id: 23,
            order_reference: providerReference, order_reference_id: providerReference });
        return new Response(null, { status: 204 });
    }, ...overrides,
});

try {
    assert.deepEqual(await run(false), { orderId: 23 });
    assert.equal(deliveries, 0);
    reference = 'UNRELATED-REFERENCE';
    await assert.rejects(() => run(true), /amazon_pay_payment_unverified/);
    reference = providerReference;
    await assert.rejects(() => run(true, { environment: { ...environment, PLENTY_AMAZON_PAY_CALLBACK_URL: 'http://receiver.example.invalid/amazon-shopware-connect' } }),
        /amazon_pay_callback_not_configured/);
    await assert.rejects(() => run(true, { beforeWrite: async () => { source.transactions[0].id = id('e'); } }), /amazon_pay_reference_changed/);
    assert.equal(deliveries, 0);
    await run(true);
    await run(true);
    assert.equal(deliveries, 1);

    const lost = { instance: 'https://other-plenty.example.invalid', send: async () => {
        deliveries++;
        throw new Error('test_callback_response_lost');
    } };
    await assert.rejects(() => run(true, lost), /test_callback_response_lost/);
    await assert.rejects(() => run(true, lost), /order_step_uncertain_amazon_pay_callback/);
    assert.equal(deliveries, 2);
} finally {
    journal.close();
    await rm(directory, { recursive: true, force: true });
}

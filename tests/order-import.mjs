// SPDX-License-Identifier: GPL-3.0-only

import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { OrderJournal } from '../relay/order-journal.mjs';
import { planOrder } from '../relay/order-plan.mjs';
import { writeOrder } from '../relay/order-write.mjs';

const uuid = digit => digit.repeat(32);
const assignment = { shopwareSalesChannelId: uuid('a'), plentyReferrerId: 7.25 };
const settings = { locationId: 4, warehouseId: 3, statusId: 3, currency: 'EUR' };
const config = {
    plentyClientId: 123,
    orderImport: settings,
    mappings: {
        payment: [{ plentyId: '4', shopwareId: uuid('b') }],
        shipping: [{ plentyId: '5', shopwareId: uuid('c') }],
    },
};
const billing = { id: uuid('d'), firstName: 'Test', lastName: 'Person', street: 'Testweg 1', zipcode: '10115',
    city: 'Berlin', country: { iso: 'DE' } };
const price = (gross, vat, quantity = 1) => ({
    unitPrice: gross, totalPrice: gross * quantity, quantity, calculatedTaxes: [{ taxRate: 19, tax: vat }],
});
const source = {
    id: uuid('1'), salesChannelId: assignment.shopwareSalesChannelId,
    currencyId: uuid('2'), currencyFactor: 1, taxStatus: 'gross', amountTotal: 28.5,
    currency: { isoCode: 'EUR', itemRounding: { decimals: 2 }, totalRounding: { decimals: 2 } },
    stateMachineState: { technicalName: 'open' },
    orderDateTime: '2026-11-30T12:30:00Z',
    orderCustomer: { id: uuid('e'), customerId: uuid('f'), email: 'checkout@example.invalid',
        firstName: 'Test', lastName: 'Person', vatIds: [] },
    billingAddressId: billing.id, billingAddress: billing,
    transactions: [{ id: uuid('3'), paymentMethodId: uuid('b'), stateMachineState: { technicalName: 'open' } }],
    deliveries: [{ id: uuid('4'), shippingMethodId: uuid('c'), shippingOrderAddressId: billing.id,
        shippingOrderAddress: billing }],
    shippingCosts: price(4.5, 0.72),
    lineItems: [{ id: uuid('5'), productId: uuid('6'), label: 'Testartikel', type: 'product', parentId: null,
        quantity: 2, position: 1, price: price(12, 3.83, 2), payload: { productNumber: 'SKU-1' } }],
};
async function read(path) {
    if (path === 'orders/shipping/countries') return [{ id: 1, isoCode2: 'DE' }];
    if (path === 'accounting/stores/123/locations') return [{ id: 4, plentyId: 123, countryId: 1 }];
    if (path === 'vat/locations/4/countries/1') return [{
        id: 8, startedAt: '2021-01-01T00:00:00Z', marginScheme: 'vat3',
        vatRates: [{ id: 0, vatRate: '19.00' }],
    }];
    if (path === 'items/variations?numberExact=SKU-1&plentyId=123&itemsPerPage=2') {
        return { isLastPage: true, entries: [{ id: 33, number: 'SKU-1', vatId: 0 }] };
    }
    throw new Error('unexpected_test_read');
}

const plan = await planOrder(source, assignment, config, read);
assert.equal(plan.gross, 2850);
assert.equal(plan.contact.options[0].value, source.orderCustomer.email);
assert.deepEqual(plan.order.orderItems.map(({ typeId, itemVariationId, vatField, amounts }) =>
    [typeId, itemVariationId, vatField, amounts[0].priceOriginalGross]), [[1, 33, 0, 12], [6, undefined, 0, 4.5]]);
assert.equal(plan.billing.payload.options[0].typeId, 2);
assert.notEqual(plan.billing.externalId, plan.shipping.externalId);
await assert.rejects(() => planOrder({ ...source, amountTotal: 28.51 }, assignment, config, read), /order_gross_total_mismatch/);
await assert.rejects(() => planOrder({ ...source,
    transactions: [{ ...source.transactions[0], stateMachineState: { technicalName: 'paid' } }],
}, assignment, config, read), /order_or_payment_state_unsupported/);

const directory = await mkdtemp(join(tmpdir(), 'webwikinger-order-test-'));
const journalPath = join(directory, 'orders.sqlite');
const writes = [];
let remoteOrder;
let acceptedButHidden = true;
let journal;
async function request(path, body) {
    if (body === undefined) {
        if (path.startsWith('orders?')) return { entries: remoteOrder && !acceptedButHidden ? [remoteOrder] : [], isLastPage: true };
        if (path.startsWith('orders/21?')) return remoteOrder;
        if (path.startsWith('accounts/')) return [];
        throw new Error('unexpected_test_read');
    }
    writes.push(path);
    if (path === 'accounts/contacts') return { id: 11 };
    if (path.includes('/addresses?typeId=1')) return { id: 12 };
    if (path.includes('/addresses?typeId=2')) return { id: 13 };
    if (path === 'orders') {
        assert.deepEqual(body.addressRelations, [{ typeId: 1, addressId: 12 }, { typeId: 2, addressId: 13 }]);
        assert.equal(body.relations[1].referenceId, 11);
        remoteOrder = { ...body, id: 21, amounts: [{ currency: 'EUR', isSystemCurrency: true, grossTotal: 28.5 }] };
        throw new Error('network_interrupted_after_order_create');
    }
    throw new Error('unexpected_test_write');
}

try {
    journal = new OrderJournal(journalPath);
    await assert.rejects(() => writeOrder(plan, 'https://test.example.invalid', journal, request, () => {
        throw new Error('order_revision_not_active');
    }), /order_revision_not_active/);
    assert.deepEqual(writes, []);
    const active = () => Promise.resolve();
    await assert.rejects(() => writeOrder(plan, 'https://test.example.invalid', journal, request, active),
        /network_interrupted_after_order_create/);
    assert.equal(writes.length, 4);
    journal.close();
    journal = new OrderJournal(journalPath);
    await assert.rejects(() => writeOrder(plan, 'https://test.example.invalid', journal, request, active), /order_step_uncertain_order/);
    acceptedButHidden = false;
    assert.equal(await writeOrder(plan, 'https://test.example.invalid', journal, request, active), 21);
    assert.equal(writes.length, 4);
    remoteOrder.amounts[0].grossTotal = 1;
    await assert.rejects(() => writeOrder(plan, 'https://test.example.invalid', journal, request, active),
        /plenty_order_confirmation_mismatch/);
} finally {
    journal?.close();
    await rm(directory, { recursive: true, force: true });
}

console.log('Order planning, paused writes, interrupted order recovery and readback verification passed.');

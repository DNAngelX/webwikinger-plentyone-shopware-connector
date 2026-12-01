// SPDX-License-Identifier: GPL-3.0-only

import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { OrderJournal } from '../relay/order-journal.mjs';
import { planOrder } from '../relay/order-plan.mjs';
import { writeOrder } from '../relay/order-write.mjs';
import { syncLateOrderPayment } from '../relay/order-payment.mjs';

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
const mappedConfiguration = { ...config, productMappingSetId: '4'.repeat(64) };
const mappedLine = { variationId: 602, shopwareId: source.lineItems[0].productId };
const mappedOrder = await planOrder(source, assignment, mappedConfiguration, path => {
    if (path.startsWith('items/variations?id=602&')) {
        return { isLastPage: true, entries: [{ id: 602, number: 'OLD-SKU', vatId: 0 }] };
    }
    return read(path);
}, async (field, id) => {
    assert.equal(field, 'shopwareId');
    assert.equal(id, mappedLine.shopwareId);
    return mappedLine;
});
assert.equal(mappedOrder.order.orderItems[0].itemVariationId, 602);
await assert.rejects(() => planOrder(source, assignment, mappedConfiguration, read), /order_product_mapping_set_unavailable/);
await assert.rejects(() => planOrder(source, assignment, mappedConfiguration, read,
    async field => field === 'variationId' ? { variationId: 33, shopwareId: null } : null), /order_variation_missing_or_ambiguous/);
const pairedConfiguration = { ...mappedConfiguration, productCopyMappingSetId: '5'.repeat(64) };
const storedCopy = { variationId: 602, shopwareId: uuid('7') };
const storedParent = async (field, value) => (field === 'shopwareId' ? value === mappedLine.shopwareId : value === 602) ? mappedLine : null;
const storedChild = async (field, value) => (field === 'shopwareId' ? value === storedCopy.shopwareId : value === 602) ? storedCopy : null;
const copyOrder = { ...source, lineItems: [{ ...source.lineItems[0], productId: storedCopy.shopwareId }] };
const readStoredVariation = path => path.startsWith('items/variations?id=602&')
    ? { isLastPage: true, entries: [{ id: 602, number: 'OLD-SKU', vatId: 0 }] } : read(path);
const pairedOrder = await planOrder(copyOrder, assignment, pairedConfiguration, readStoredVariation, storedParent, storedChild);
assert.equal(pairedOrder.order.orderItems[0].itemVariationId, 602);
await assert.rejects(() => planOrder(copyOrder, assignment, pairedConfiguration, readStoredVariation, storedParent), /order_product_mapping_set_unavailable/);
await assert.rejects(() => planOrder(copyOrder, assignment, pairedConfiguration, readStoredVariation, storedChild, storedChild),
    /order_variation_missing_or_ambiguous/);
await assert.rejects(() => planOrder({ ...source, amountTotal: 28.51 }, assignment, config, read), /order_gross_total_mismatch/);
await assert.rejects(() => planOrder({ ...source,
    transactions: [{ ...source.transactions[0], stateMachineState: { technicalName: 'paid' } }],
}, assignment, config, read), /order_paid_mapping_disabled/);

const coupon = { id: uuid('7'), label: 'Willkommensrabatt', type: 'promotion', parentId: null,
    quantity: 1, position: 2, price: price(-4.76, -0.76) };
const discountedSource = { ...source, amountTotal: 23.74, lineItems: [...source.lineItems, coupon] };
const discountedPlan = await planOrder(discountedSource, assignment, config, read);
assert.equal(discountedPlan.gross, 2374);
assert.deepEqual(discountedPlan.order.orderItems.map(({ typeId }) => typeId), [1, 4, 6]);
assert.deepEqual(discountedPlan.order.orderItems[1], {
    typeId: 4, quantity: 1, orderItemName: 'Willkommensrabatt', referrerId: 7.25, countryVatId: 8, vatField: 0, vatRate: 19,
    amounts: [{ currency: 'EUR', isSystemCurrency: true, exchangeRate: 1, priceOriginalGross: -4.76 }],
});
for (const [change, error] of [
    [{ price: price(4.76, 0.76) }, /order_coupon_invalid/],
    [{ price: price(-4.76, 0.76) }, /order_price_or_tax_unsupported/],
    [{ price: { ...coupon.price, calculatedTaxes: [...coupon.price.calculatedTaxes, { taxRate: 7, tax: -0.07 }] } },
        /order_coupon_tax_allocation_unsupported/],
    [{ id: source.lineItems[0].id }, /order_item_id_invalid/],
    [{ parentId: source.lineItems[0].id }, /order_has_special_line_items/],
]) {
    await assert.rejects(() => planOrder({ ...discountedSource, lineItems: [...source.lineItems, { ...coupon, ...change }] },
        assignment, config, read), error);
}
const externalCoupon = await planOrder({ ...discountedSource, lineItems: [...source.lineItems, { ...coupon, type: 'easy-coupon' }] },
    assignment, config, read);
assert.deepEqual(externalCoupon, discountedPlan);
const paidTransaction = { ...source.transactions[0], stateMachineState: { technicalName: 'paid' }, amount: { totalPrice: 23.74 } };
const paidSource = { ...discountedSource, transactions: [paidTransaction] };
const paidConfiguration = { ...config, mappings: { ...config.mappings,
    payment: [{ ...config.mappings.payment[0], importPaid: true }] } };
const paidPlan = await planOrder(paidSource, assignment, paidConfiguration, read);
const referencedConfiguration = { ...paidConfiguration, mappings: { ...paidConfiguration.mappings,
    payment: [{ ...paidConfiguration.mappings.payment[0], providerReferenceType: 'paypal' }] } };
await assert.rejects(() => planOrder(paidSource, assignment, referencedConfiguration, read), /order_provider_reference_missing/);
const referencedPlan = await planOrder({ ...paidSource, customFields: { swag_paypal_order_id: 'PAYPAL-TEST-ORDER' } },
    assignment, referencedConfiguration, read);
assert.deepEqual(referencedPlan.payment, { ...paidPlan.payment, providerReference: 'PAYPAL-TEST-ORDER' });
const partialSource = { ...paidSource, transactions: [{ ...paidTransaction, stateMachineState: { technicalName: 'paid_partially' },
    captures: [{ id: uuid('9'), stateMachineState: { technicalName: 'completed' }, amount: { totalPrice: 5 }, refunds: [] }] }] };
const captureConfiguration = { ...paidConfiguration, mappings: { ...paidConfiguration.mappings,
    payment: [{ ...paidConfiguration.mappings.payment[0], importCaptures: true }] } };
const partialPlan = await planOrder(partialSource, assignment, captureConfiguration, read);
assert.equal(partialPlan.payment, undefined);
assert.equal(partialPlan.captures.paid, 500);
assert.equal(partialPlan.gross, 2374);
await assert.rejects(() => planOrder(partialSource, assignment, paidConfiguration, read), /order_or_payment_state_unsupported/);
assert.deepEqual({ ...paidPlan.payment, reference: null }, {
    reference: null, shopwareTransactionId: paidTransaction.id, methodId: 4, currency: 'EUR', gross: 2374,
});
assert.match(paidPlan.payment.reference, /^ww-sw-pay-[a-f0-9]{40}$/);
assert.equal((await planOrder(paidSource, assignment, paidConfiguration, read)).payment.reference, paidPlan.payment.reference);
await assert.rejects(() => planOrder({ ...paidSource, transactions: [{ ...paidTransaction, amount: { totalPrice: 23.739 } }] },
    assignment, paidConfiguration, read), /order_payment_amount_mismatch/);
await assert.rejects(() => planOrder({ ...paidSource, primaryOrderTransactionId: paidTransaction.id,
    transactions: [paidTransaction, { ...paidTransaction, id: uuid('8') }] }, assignment, paidConfiguration, read),
    /order_payment_transactions_unsupported/);

const directory = await mkdtemp(join(tmpdir(), 'webwikinger-order-test-'));
const journalPath = join(directory, 'orders.sqlite');
const writes = [];
let remoteOrder;
let remotePayment;
let remoteReference;
let paymentLinked = false;
let lostCreation = false;
let lostLink = true;
let acceptedButHidden = true;
let journal;
async function request(path, body) {
    if (body === undefined) {
        if (path.startsWith('orders?')) {
            const query = new URL(path, 'https://plenty.example.invalid/').searchParams;
            assert.equal(query.has('clientId'), false);
            assert.equal(query.get('externalOrderId'), plan.externalId);
            return { entries: remoteOrder && !acceptedButHidden ? [remoteOrder] : [], isLastPage: true };
        }
        if (path.startsWith('orders/21?')) return remoteOrder;
        if (path.startsWith('accounts/')) return [];
        if (path.startsWith('payments/orders/21?')) return paymentLinked ? [remotePayment] : [];
        if (path.startsWith('payments/property/1/')) return remoteReference ? [remotePayment] : [];
        if (path.startsWith('payments/41/properties?')) return remoteReference ? [remoteReference] : [];
        if (path === 'payments/41') return remotePayment;
        throw new Error('unexpected_test_read');
    }
    writes.push(path);
    if (path === 'accounts/contacts') return { id: 11 };
    if (path.includes('/addresses?typeId=1')) return { id: 12 };
    if (path.includes('/addresses?typeId=2')) return { id: 13 };
    if (path === 'orders') {
        assert.deepEqual(body.addressRelations, [{ typeId: 1, addressId: 12 }, { typeId: 2, addressId: 13 }]);
        assert.equal(body.relations[1].referenceId, 11);
        remoteOrder = { ...body, id: 21, amounts: [{ currency: 'EUR', isSystemCurrency: true, grossTotal: 23.74 }],
            orderItems: body.orderItems.map(item => ({ ...item, amounts: item.amounts.map(amount => ({ ...amount,
                priceGross: amount.priceOriginalGross })) })) };
        throw new Error('network_interrupted_after_order_create');
    }
    if (path === 'payments') {
        assert.deepEqual(body, { mopId: 4, amount: 23.74, exchangeRatio: 1, currency: 'EUR',
            type: 'credit', status: 3, transactionType: 2 });
        remotePayment = { ...body, id: 41 };
        if (lostCreation) throw new Error('network_interrupted_after_payment_create');
        return { id: 41 };
    }
    if (path === 'payments/properties') {
        remoteReference = { ...body, id: 42 };
        return { id: 42 };
    }
    if (path === 'payment/41/order/21/validation') {
        paymentLinked = true;
        if (lostLink) throw new Error('network_interrupted_after_payment_link');
        remoteOrder.amounts[0].paidAmount = '23.7400';
        return { id: 43, paymentId: 41, orderId: 21 };
    }
    throw new Error('unexpected_test_write');
}

try {
    journal = new OrderJournal(journalPath);
    await assert.rejects(() => writeOrder(discountedPlan, 'https://test.example.invalid', journal, request, () => {
        throw new Error('order_revision_not_active');
    }), /order_revision_not_active/);
    assert.deepEqual(writes, []);
    const active = () => Promise.resolve();
    await assert.rejects(() => writeOrder(discountedPlan, 'https://test.example.invalid', journal, request, active),
        /network_interrupted_after_order_create/);
    assert.equal(writes.length, 4);
    journal.close();
    journal = new OrderJournal(journalPath);
    await assert.rejects(() => writeOrder(discountedPlan, 'https://test.example.invalid', journal, request, active), /order_step_uncertain_order/);
    acceptedButHidden = false;
    assert.equal(await writeOrder(discountedPlan, 'https://test.example.invalid', journal, request, active), 21);
    assert.equal(writes.length, 4);
    remoteOrder.orderItems[1].amounts[0].priceGross = -4;
    await assert.rejects(() => writeOrder(discountedPlan, 'https://test.example.invalid', journal, request, active),
        /plenty_order_coupons_confirmation_mismatch/);
    remoteOrder.amounts[0].grossTotal = 1;
    await assert.rejects(() => writeOrder(discountedPlan, 'https://test.example.invalid', journal, request, active),
        /plenty_order_confirmation_mismatch/);
    remoteOrder.orderItems[1].amounts[0].priceGross = -4.76;
    remoteOrder.amounts[0].grossTotal = 23.74;

    const target = 'https://test.example.invalid';
    await assert.rejects(() => writeOrder(paidPlan, target, journal, request, active,
        () => { throw new Error('order_payment_source_changed'); }), /order_payment_source_changed/);
    assert.equal(writes.length, 4);
    await assert.rejects(() => writeOrder(paidPlan, target, journal, request, active), /network_interrupted_after_payment_link/);
    assert.deepEqual(writes.slice(4), ['payments', 'payments/properties', 'payment/41/order/21/validation']);
    await assert.rejects(() => writeOrder(paidPlan, target, journal, request, active), /order_paid_amount_unverified/);
    remoteOrder.amounts[0].paidAmount = '23.7400';
    assert.equal(await writeOrder(paidPlan, target, journal, request, active), 21);
    assert.equal(writes.length, 7);

    const lateEntry = { orderId: source.id, transactionId: paidTransaction.id, plentyOrderId: '21' };
    const lateSource = { ...paidSource, stateMachineState: { technicalName: 'in_progress' }, lineItems: undefined };
    const settle = options => syncLateOrderPayment(lateEntry, assignment, paidConfiguration, {
        instance: target, journal, request, beforeWrite: active, readSource: async () => lateSource, ...options,
    });
    assert.equal(await settle({ journal: null }), 21);
    assert.equal(await settle(), 21);
    assert.equal(writes.length, 7);
    await assert.rejects(() => settle({ readSource: async () => ({ ...lateSource, transactions: source.transactions }) }),
        /order_payment_source_changed/);
    const originalProperties = remoteOrder.properties;
    remoteOrder.properties = originalProperties.filter(property => property.typeId !== 7);
    await assert.rejects(() => settle(), /order_payment_target_unverified/);
    assert.equal(writes.length, 7);
    remoteOrder.properties = originalProperties;

    remoteReference = null;
    await assert.rejects(() => writeOrder(paidPlan, target, journal, request, active), /order_existing_payment_conflict/);
    paymentLinked = false;
    remotePayment = null;
    lostCreation = true;
    const separateJournalScope = 'https://isolated-example.invalid';
    await assert.rejects(() => writeOrder(paidPlan, separateJournalScope, journal, request, active), /network_interrupted_after_payment_create/);
    await assert.rejects(() => writeOrder(paidPlan, separateJournalScope, journal, request, active), /order_step_uncertain_payment/);
    assert.equal(writes.filter(path => path === 'payments').length, 2);

    lostCreation = false;
    lostLink = false;
    const newScope = 'https://late-test.example.invalid';
    const beforeLate = writes.length;
    assert.equal(await settle({ instance: newScope }), 21);
    assert.deepEqual(writes.slice(beforeLate), ['payments', 'payments/properties', 'payment/41/order/21/validation']);
    assert.equal(await settle({ instance: newScope }), 21);
    assert.equal(writes.length, beforeLate + 3);
} finally {
    journal?.close();
    await rm(directory, { recursive: true, force: true });
}

console.log('Order and payment planning, guarded writes, interrupted responses and readback verification passed.');

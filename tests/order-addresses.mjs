// SPDX-License-Identifier: GPL-3.0-only

import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { OrderJournal } from '../relay/order-journal.mjs';
import { syncOrderAddresses } from '../relay/order-address-change.mjs';
import { addressPlan, orderContactReference } from '../relay/order-plan.mjs';

const id = digit => digit.repeat(32);
const orderId = id('a');
const assignment = { shopwareSalesChannelId: id('b'), plentyReferrerId: 7.25 };
const config = { plentyClientId: 12, jobs: { orders: true }, orderImport: { locationId: 17 } };
const customer = { customerId: id('c'), email: 'fixture@example.invalid', customer: { id: id('c'), guest: false } };
const country = { id: 1, isoCode2: 'DE' };
const original = { id: id('d'), firstName: 'Test', lastName: 'Person', street: 'Testweg 1', zipcode: '10115',
    city: 'Berlin', country: { iso: 'DE' } };
const shipping = { ...original, id: id('e'), street: 'Versandweg 1' };
const edited = { ...original, street: 'Testweg 2' };
const external = 'ww-sw-' + orderId;
const createFixture = () => ({ id: orderId, salesChannelId: assignment.shopwareSalesChannelId,
    orderCustomer: structuredClone(customer), billingAddress: { ...edited }, billingAddressId: edited.id,
    stateMachineState: { technicalName: 'open' }, deliveries: [{ shippingOrderAddress: shipping,
        shippingOrderAddressId: shipping.id, stateMachineState: { technicalName: 'open' } }] });
const target = () => ({ id: 23, typeId: 1, plentyId: 12, referrerId: assignment.plentyReferrerId, locationId: 17,
    lockStatus: 'unlocked', createdAt: '2021-01-01T00:00:00Z', updatedAt: '2021-01-01T13:00:00Z',
    dates: [], documents: [], properties: [{ typeId: 7, value: external }],
    relations: [{ referenceType: 'contact', relation: 'receiver', referenceId: 16 }],
    addressRelations: [{ typeId: 1, addressId: 101 }, { typeId: 2, addressId: 102 }],
    addresses: [{ id: 101, ...addressPlan(original, original.id, [country], customer.email, external + '-b').payload },
        { id: 102, ...addressPlan(shipping, shipping.id, [country], null, external + '-s').payload }],
});

const space = await mkdtemp(join(tmpdir(), 'webwikinger-address-test-'));
let journal;
try {
    journal = new OrderJournal(join(space, 'orders.sqlite'));
    let order = target();
    let source = createFixture();
    const saved = new Map();
    const writes = [];
    let loseResponse = false;
    const request = async (path, body, method) => {
        if (path === 'orders/shipping/countries') return [country];
        if (path === 'accounting/stores/12/locations') return [{ id: 17, plentyId: 12, countryId: 1 }];
        if (path.startsWith('orders/23?')) return structuredClone(order);
        if (path === 'accounts/contacts/16') return { id: 16, plentyId: 12,
            externalId: orderContactReference(customer, 12, assignment.shopwareSalesChannelId) };
        if (path.startsWith('accounts/contacts/16/addresses/')) return [...saved.values()];
        if (path.startsWith('accounts/contacts/16/addresses?')) {
            const id = 200 + saved.size;
            saved.set(id, { id, ...body });
            writes.push(path);
            return { id };
        }
        if (path === 'orders/23' && method === 'PUT') {
            assert.deepEqual(body.addressRelations, [{ typeId: 1, addressId: 200 }, { typeId: 2, addressId: 102 }]);
            order.addressRelations = body.addressRelations;
            order.addresses.splice(0, 1, saved.get(200));
            writes.push(path);
            if (loseResponse) throw new Error('test_response_lost');
            return true;
        }
        return assert.fail('Unexpected address test request ' + path);
    };
    const shop = { orderShipmentReference: async () => ({ orderId, salesChannelId: assignment.shopwareSalesChannelId,
        plentyOrderId: '23', confirmedAt: '2021-01-01T12:00:00Z' }), orderAddressMetadata: async () => structuredClone(source) };
    const beforeWrite = async () => {};
    const run = (apply = false, overrides) => syncOrderAddresses(orderId, assignment, config,
        { instance: 'https://fixture.invalid', request, shop, journal, beforeWrite, apply, ...overrides });
    assert.deepEqual(await run(), { plentyOrderId: 23, changed: ['billing'] });
    assert.deepEqual(writes, []);
    source.orderCustomer.customer.guest = true;
    await assert.rejects(() => run(true), /order_address_customer_unverified/);
    source = createFixture();
    order.documents = [{ id: 1 }];
    await assert.rejects(() => run(true), /order_address_change_unsupported/);
    order = target();
    await assert.rejects(() => run(true, { beforeWrite: async () => { source.billingAddress.street = 'Inzwischen geändert'; } }),
        /order_address_state_changed/);
    assert.deepEqual(writes, []);
    source = createFixture();
    loseResponse = true;
    await assert.rejects(() => run(true), /test_response_lost/);
    assert.deepEqual(await run(true), { plentyOrderId: 23, changed: [] });
    assert.deepEqual(writes, ['accounts/contacts/16/addresses?typeId=1&isPrimary=false', 'orders/23']);
    assert.equal(order.addresses[0].address1, edited.street);
    assert.equal(order.addresses[1].address1, shipping.street);
} finally {
    journal?.close();
    await rm(space, { recursive: true, force: true });
}

// SPDX-License-Identifier: GPL-3.0-only

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyOrderShipment, planOrderShipment } from '../relay/order-shipment.mjs';
import { feedbackPage } from '../relay/order-feedback-source.mjs';

const job = { id: 'f'.repeat(64), shopwareOrderId: 'a'.repeat(32), salesChannelId: 'b'.repeat(32), plentyOrderId: 102, sourceOrderId: 103 };
const assignment = { shopwareSalesChannelId: job.salesChannelId, plentyReferrerId: 6.1 };
const configuration = { plentyClientId: 42 };
const completed = [{ typeId: 5, date: '2025-01-01T10:00:00+00:00' }];

function fixture() {
    const sale = { id: 102, typeId: 1, plentyId: 42, referrerId: 6.1, dates: [],
        properties: [{ typeId: 7, value: 'ww-sw-' + job.shopwareOrderId }] };
    const child = { id: 103, typeId: 2, plentyId: 42, dates: completed,
        orderReferences: [{ referenceType: 'parent', orderId: 103, originOrderId: 102 }] };
    const packages = { 102: [{ orderId: 102, packageNumber: null }],
        103: [{ orderId: 103, packageNumber: ' 001 ' }, { orderId: 103, packageNumber: '001' }] };
    const delivery = { id: 'c'.repeat(32), stateMachineState: { technicalName: 'open' }, trackingCodes: ['MANUAL'] };
    const destination = { id: job.shopwareOrderId, salesChannelId: job.salesChannelId, deliveries: [delivery],
        stateMachineState: { technicalName: 'in_progress' } };
    const reference = { salesChannelId: job.salesChannelId, plentyOrderId: '102' };
    const calls = [];
    const context = {
        request: async path => {
            const [route, query] = path.split('?');
            const id = Number(route.split('/')[1]);
            if (route.endsWith('/shipping/packages')) {
                assert.deepEqual(new URLSearchParams(query).getAll('columns[]'), ['orderId', 'packageNumber']);
                return packages[id];
            }
            assert.deepEqual(new URLSearchParams(query).getAll('with[]'), ['properties', 'orderReferences', 'dates']);
            assert.equal(new URLSearchParams(query).get('addOrderItems'), 'false');
            return id === 102 ? sale : child;
        },
        beforeWrite: async () => calls.push('guard'),
        shop: {
            orderShipmentReference: async () => reference,
            orderShipmentMetadata: async () => destination,
            applyOrderShipment: async (id, body) => {
                assert.equal(id, job.shopwareOrderId);
                assert.equal(body.deliveryId, delivery.id);
                assert.equal(body.plentyOrderId, '102');
                assert.equal(body.salesChannelId, job.salesChannelId);
                calls.push('shopware');
                delivery.stateMachineState.technicalName = body.deliveryState;
                delivery.trackingCodes = [...new Set([...delivery.trackingCodes, ...body.trackingCodes])];
                return { deliveryId: delivery.id, changed: true };
            },
        },
    };
    return { sale, child, packages, delivery, destination, reference, context, calls };
}

test('a delivery order can ship partially and a completed sale can ship fully, retaining manual tracking', async () => {
    const { sale, packages, delivery, context, calls } = fixture();
    assert.deepEqual(await planOrderShipment(job, assignment, configuration, context), {
        deliveryId: delivery.id, deliveryState: 'shipped_partially', trackingCodes: ['001'], changed: true,
    });
    assert.deepEqual(await applyOrderShipment(job, assignment, configuration, context), { changed: true, trackingCount: 1 });
    assert.deepEqual(calls, []);
    context.apply = true;
    await applyOrderShipment(job, assignment, configuration, context);
    assert.deepEqual(delivery.trackingCodes, ['MANUAL', '001']);
    assert.equal(delivery.stateMachineState.technicalName, 'shipped_partially');
    sale.dates = completed;
    packages[102][0].packageNumber = '002';
    const saleJob = { ...job, sourceOrderId: 102 };
    await applyOrderShipment(saleJob, assignment, configuration, context);
    assert.equal(delivery.stateMachineState.technicalName, 'shipped');
    assert.deepEqual(delivery.trackingCodes, ['MANUAL', '001', '002']);
    assert.deepEqual(await applyOrderShipment(job, assignment, configuration, context), { changed: false, trackingCount: 2 });
    assert.deepEqual(calls, ['guard', 'shopware', 'guard', 'shopware']);
});

test('ambiguous orders, missing dispatch, and inconsistent tracking cannot write to Shopware', async () => {
    const cases = [
        [f => { f.sale.referrerId = 7; }, 'shipment_source_unverified'],
        [f => { f.child.orderReferences.push({ referenceType: 'parent', orderId: 103, originOrderId: 105 }); }, 'shipment_source_unverified'],
        [f => { f.child.dates = []; }, 'shipment_not_dispatched'],
        [f => { f.reference.plentyOrderId = '104'; }, 'shipment_destination_unverified'],
        [f => { f.destination.deliveries.push({ ...f.delivery }); }, 'shipment_delivery_not_unique'],
        [f => { f.delivery.stateMachineState.technicalName = 'cancelled'; }, 'shipment_delivery_state_conflict'],
        [f => { f.packages[102][0].orderId = 104; }, 'shipment_packages_unverified'],
    ];
    for (const [modify, issue] of cases) {
        const f = fixture();
        modify(f);
        f.context.apply = true;
        await assert.rejects(applyOrderShipment(job, assignment, configuration, f.context), new RegExp(issue));
        assert.deepEqual(f.calls, []);
    }
});

test('a lost Shopware response is reconciled by reading the delivery on retry', async () => {
    const { delivery, context, calls } = fixture();
    context.apply = true;
    const apply = context.shop.applyOrderShipment;
    context.shop.applyOrderShipment = async (...args) => {
        await apply(...args);
        throw new Error('test_connection_interrupted');
    };
    await assert.rejects(applyOrderShipment(job, assignment, configuration, context), /test_connection_interrupted/);
    assert.equal(delivery.stateMachineState.technicalName, 'shipped_partially');
    assert.deepEqual(await applyOrderShipment(job, assignment, configuration, context), { changed: false, trackingCount: 1 });
    assert.deepEqual(calls, ['guard', 'shopware']);
});

test('shipment queue validates scope and cursor progression', async () => {
    const expected = { connectionKey: 'demo', salesChannelId: job.salesChannelId, entries: [job], nextCursor: null };
    const cursor = 'a'.repeat(64);
    assert.deepEqual(await feedbackPage(async path => {
        assert.equal(path, 'webwikinger-shopware/v1/connections/demo/shipments?salesChannelId=' + job.salesChannelId + '&after=' + cursor);
        return expected;
    }, 'demo', job.salesChannelId, cursor, 'shipments'), expected);
    await assert.rejects(feedbackPage(async () => ({ ...expected, nextCursor: cursor }), 'demo', job.salesChannelId, cursor, 'shipments'),
        /shipment_queue_response_invalid/);
});

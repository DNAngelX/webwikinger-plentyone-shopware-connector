// SPDX-License-Identifier: GPL-3.0-only

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyOrderStatus } from '../relay/order-status.mjs';

const id = 'a'.repeat(32);
const channel = 'b'.repeat(32);
const deliveryId = 'c'.repeat(32);
const assignment = { shopwareSalesChannelId: channel, plentyReferrerId: 3.2 };
const configuration = { plentyClientId: 101, orderStatusExports: { process: 5.2, complete: 7, cancel: 8, cancelDelivery: 8, returnDelivery: 9.1 } };

function fixture(action, sourceType = 1) {
    const sourceStatus = configuration.orderStatusExports[action];
    const sale = { id: 21, typeId: 1, plentyId: 101, referrerId: 3.2, statusId: sourceStatus,
        properties: [{ typeId: 7, value: 'ww-sw-' + id }] };
    const source = sourceType === 1 ? sale : { id: 22, typeId: sourceType, plentyId: 101, statusId: sourceStatus,
        orderReferences: [{ referenceType: 'parent', orderId: 22, originOrderId: 21 }] };
    const job = { shopwareOrderId: id, salesChannelId: channel, plentyOrderId: 21, sourceOrderId: source.id, action, sourceStatus };
    const delivery = { id: deliveryId, stateMachineState: { technicalName: 'shipped' } };
    const destination = { id, salesChannelId: channel, stateMachineState: { technicalName: 'open' }, deliveries: [delivery] };
    const receipt = { plentyOrderId: '21', salesChannelId: channel };
    const writes = [];
    const context = {
        request: async path => path.startsWith('orders/21?') ? sale : source,
        apply: true,
        beforeWrite: async () => {},
        shop: {
            orderShipmentReference: async () => receipt,
            orderShipmentMetadata: async () => destination,
            applyOrderStatus: async (target, payload) => {
                assert.equal(target, id);
                assert.equal(payload.salesChannelId, channel);
                assert.equal(payload.plentyOrderId, '21');
                writes.push(payload);
                (payload.deliveryId ? delivery : destination).stateMachineState.technicalName = payload.state;
                return { entityId: payload.deliveryId ?? id, changed: true };
            },
        },
    };
    return { job, source, delivery, destination, receipt, writes, context };
}

test('all supported order actions target the order or its sole delivery and replay cleanly', async () => {
    for (const [action, sourceType, expected, isDelivery] of [
        ['process', 1, 'in_progress'], ['complete', 1, 'completed'], ['cancel', 1, 'cancelled'],
        ['cancelDelivery', 13, 'cancelled', true], ['returnDelivery', 3, 'returned', true],
    ]) {
        const { job, context, writes, destination, delivery } = fixture(action, sourceType);
        assert.deepEqual(await applyOrderStatus(job, assignment, configuration, context), { changed: true });
        assert.equal((isDelivery ? delivery : destination).stateMachineState.technicalName, expected);
        assert.equal(writes[0].deliveryId, isDelivery ? deliveryId : undefined);
        assert.deepEqual(await applyOrderStatus(job, assignment, configuration, context), { changed: false });
        assert.equal(writes.length, 1);
    }
});

test('a stale event and a source that changes after the release guard cannot change Shopware', async () => {
    const { job, context, writes, source } = fixture('cancel');
    context.beforeWrite = async () => { source.statusId = 5.2; };
    assert.deepEqual(await applyOrderStatus(job, assignment, configuration, context), { superseded: true });
    assert.deepEqual(await applyOrderStatus(job, assignment, configuration, context), { superseded: true });
    assert.deepEqual(writes, []);
});

test('changed mapping, wrong parent, mismatched receipt and multiple deliveries are rejected', async () => {
    const cases = [
        [f => { f.job.sourceStatus = 8; }, 'order_status_mapping_changed'],
        [f => { f.source.orderReferences[0].originOrderId = 20; }, 'order_status_source_unverified'],
        [f => { f.receipt.plentyOrderId = '20'; }, 'order_status_destination_unverified'],
        [f => { f.destination.deliveries.push({ ...f.delivery }); }, 'shipment_delivery_not_unique'],
    ];
    for (const [change, issue] of cases) {
        const f = fixture('returnDelivery', 3);
        change(f);
        await assert.rejects(applyOrderStatus(f.job, assignment, configuration, f.context), new RegExp(issue));
        assert.deepEqual(f.writes, []);
    }
});

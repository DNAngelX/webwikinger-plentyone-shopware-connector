// SPDX-License-Identifier: GPL-3.0-only

import { readFeedbackOrders, verifyFeedbackReceipt } from './order-feedback-source.mjs';
import { applyPaymentStatus } from './payment-status.mjs';

const actions = new Map([
    ['process', { state: 'in_progress', types: [1] }],
    ['complete', { state: 'completed', types: [1] }],
    ['cancel', { state: 'cancelled', types: [1] }],
    ['cancelDelivery', { state: 'cancelled', types: [1, 2, 13], delivery: true }],
    ['returnDelivery', { state: 'returned', types: [3], delivery: true }],
]);

export const orderStatusActions = [...actions.keys()];

function destinationState(destination, job, delivery) {
    if (destination?.id !== job.shopwareOrderId || destination.salesChannelId !== job.salesChannelId) {
        throw new Error('order_status_destination_unverified');
    }
    if (!delivery) return { id: destination.id, state: destination.stateMachineState?.technicalName };
    const target = destination.deliveries?.[0];
    if (destination.deliveries?.length !== 1 || !/^[a-f0-9]{32}$/.test(target?.id ?? '')) {
        throw new Error('shipment_delivery_not_unique');
    }
    return { id: target.id, state: target.stateMachineState?.technicalName };
}

export async function applyOrderStatus(job, assignment, configuration, context) {
    if (job.action === 'payment') return applyPaymentStatus(job, assignment, configuration, context);
    const update = actions.get(job.action);
    if (!update || !Number.isFinite(job.sourceStatus) || job.sourceStatus <= 0) throw new Error('order_status_request_invalid');
    const mapped = configuration.orderStatusExports?.[job.action];
    if (mapped !== job.sourceStatus) throw new Error('order_status_mapping_changed');

    const verifySource = async () => {
        const { source } = await readFeedbackOrders(job, assignment, configuration, context.request, update.types, 'order_status', [], context.shop);
        if (typeof source.statusId !== 'number' || !Number.isFinite(source.statusId)) throw new Error('order_status_source_unverified');
        return source.statusId === mapped;
    };
    const currentSource = await verifySource();
    await verifyFeedbackReceipt(job, context.shop, 'order_status');
    if (!currentSource) return { superseded: true };

    const readDestination = async () => destinationState(await context.shop.orderShipmentMetadata(job.shopwareOrderId), job, update.delivery);
    const target = await readDestination();
    if (target.state === update.state || !context.apply) return { changed: target.state !== update.state };
    await context.beforeWrite();
    if (!await verifySource()) return { superseded: true };
    const body = { salesChannelId: job.salesChannelId, plentyOrderId: String(job.plentyOrderId), state: update.state,
        ...(update.delivery ? { deliveryId: target.id } : {}) };
    const result = await context.shop.applyOrderStatus(job.shopwareOrderId, body);
    const confirmed = await readDestination();
    if (confirmed.id !== target.id || confirmed.id !== result.entityId || confirmed.state !== update.state) {
        throw new Error('order_status_confirmation_mismatch');
    }
    return { changed: result.changed };
}

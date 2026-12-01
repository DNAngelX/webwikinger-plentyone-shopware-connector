// SPDX-License-Identifier: GPL-3.0-only

import { readFeedbackOrders, verifyFeedbackReceipt } from './order-feedback-source.mjs';

const uuid = /^[a-f0-9]{32}$/;
const orderStates = new Set(['open', 'in_progress', 'completed']);
const deliveryStates = new Set(['open', 'shipped_partially', 'shipped']);
const validTracking = value => typeof value === 'string' && /^[^\u0000-\u001f\u007f]{1,128}$/u.test(value);

function dispatched(order) {
    return order.dates?.some(row => row.typeId === 5 && Date.parse(row.date) <= Date.now()) === true;
}

function verifyUpdate(destination, job) {
    const delivery = destination?.deliveries?.[0];
    const current = delivery?.stateMachineState?.technicalName;
    if (destination?.id !== job.shopwareOrderId || destination.salesChannelId !== job.salesChannelId
        || !orderStates.has(destination.stateMachineState?.technicalName)) throw new Error('shipment_destination_unverified');
    if (destination.deliveries?.length !== 1 || !uuid.test(delivery?.id ?? '')) throw new Error('shipment_delivery_not_unique');
    if (!deliveryStates.has(current)) throw new Error('shipment_delivery_state_conflict');
    if (!Array.isArray(delivery.trackingCodes ?? [])) throw new Error('shipment_tracking_invalid');
    return { delivery, current };
}

export async function planOrderShipment(job, assignment, configuration, { request, shop }) {
    const { sale, source, sameOrder } = await readFeedbackOrders(job, assignment, configuration, request, [1, 2, 13], 'shipment', ['dates'], shop);
    if (!dispatched(source)) throw new Error('shipment_not_dispatched');
    await verifyFeedbackReceipt(job, shop, 'shipment');
    const destination = await shop.orderShipmentMetadata(job.shopwareOrderId);
    const { delivery, current } = verifyUpdate(destination, job);
    const readPackages = async id => {
        const selection = new URLSearchParams();
        for (const column of ['orderId', 'packageNumber']) selection.append('columns[]', column);
        const rows = await request('orders/' + id + '/shipping/packages?' + selection);
        if (!Array.isArray(rows) || rows.some(row => row.orderId !== id)) throw new Error('shipment_packages_unverified');
        return rows.map(row => row.packageNumber);
    };
    const numbers = (await Promise.all((sameOrder ? [sale.id] : [sale.id, source.id]).map(readPackages))).flat();
    const trackingCodes = [...new Set(numbers.filter(value => value != null && value !== '').map(value =>
        typeof value === 'string' ? value.trim() : value).filter(value => value !== ''))];
    if (trackingCodes.length > 100 || !trackingCodes.every(validTracking)) throw new Error('shipment_tracking_invalid');
    const deliveryState = dispatched(sale) ? 'shipped' : 'shipped_partially';
    return { deliveryId: delivery.id, deliveryState, trackingCodes,
        changed: (current !== deliveryState && current !== 'shipped') || trackingCodes.some(code => !delivery.trackingCodes?.includes(code)) };
}

export async function applyOrderShipment(job, assignment, configuration, context) {
    const plan = await planOrderShipment(job, assignment, configuration, context);
    if (!context.apply || !plan.changed) return { changed: plan.changed, trackingCount: plan.trackingCodes.length };
    await context.beforeWrite();
    const applied = await context.shop.applyOrderShipment(job.shopwareOrderId, { salesChannelId: job.salesChannelId, deliveryId: plan.deliveryId,
        plentyOrderId: String(job.plentyOrderId), deliveryState: plan.deliveryState, trackingCodes: plan.trackingCodes });
    const { delivery, current } = verifyUpdate(await context.shop.orderShipmentMetadata(job.shopwareOrderId), job);
    if (delivery.id !== plan.deliveryId || delivery.id !== applied.deliveryId || (current !== plan.deliveryState && current !== 'shipped')
        || plan.trackingCodes.some(code => !delivery.trackingCodes?.includes(code))) throw new Error('shipment_confirmation_mismatch');
    return { changed: applied.changed, trackingCount: plan.trackingCodes.length };
}

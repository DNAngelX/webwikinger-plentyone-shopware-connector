// SPDX-License-Identifier: GPL-3.0-only

const uuid = /^[a-f0-9]{32}$/;
const hash = /^[a-f0-9]{64}$/;
const orderStates = new Set(['open', 'in_progress', 'completed']);
const deliveryStates = new Set(['open', 'shipped_partially', 'shipped']);
const nativeId = value => Number.isSafeInteger(value) && value > 0;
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
    if (!uuid.test(job.shopwareOrderId ?? '') || job.salesChannelId !== assignment.shopwareSalesChannelId
        || ![job.plentyOrderId, job.sourceOrderId].every(nativeId)) throw new Error('shipment_request_invalid');
    const query = new URLSearchParams({ addOrderItems: 'false' });
    for (const field of ['properties', 'orderReferences', 'dates']) query.append('with[]', field);
    const readOrder = id => request('orders/' + id + '?' + query);
    const sameOrder = job.sourceOrderId === job.plentyOrderId;
    const [sale, child, reference, destination] = await Promise.all([
        readOrder(job.plentyOrderId), sameOrder ? null : readOrder(job.sourceOrderId),
        shop.orderShipmentReference(job.shopwareOrderId), shop.orderShipmentMetadata(job.shopwareOrderId),
    ]);
    const source = child ?? sale;
    const marker = sale?.properties?.filter(row => row.typeId === 7);
    const parents = child?.orderReferences?.filter(ref => ref.referenceType === 'parent' && ref.orderId === job.sourceOrderId);
    if (sale?.id !== job.plentyOrderId || sale.typeId !== 1 || sale.plentyId !== configuration.plentyClientId
        || sale.referrerId !== assignment.plentyReferrerId || marker?.length !== 1 || marker[0].value !== 'ww-sw-' + job.shopwareOrderId
        || source?.id !== job.sourceOrderId || source.plentyId !== configuration.plentyClientId
        || (!sameOrder && (source.typeId !== 2 || parents?.length !== 1 || parents[0].originOrderId !== sale.id))) {
        throw new Error('shipment_source_unverified');
    }
    if (!dispatched(source)) throw new Error('shipment_not_dispatched');
    if (reference?.plentyOrderId !== String(job.plentyOrderId) || reference.salesChannelId !== job.salesChannelId) {
        throw new Error('shipment_destination_unverified');
    }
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

export async function shipmentPage(request, connection, channel, cursor) {
    const query = new URLSearchParams({ salesChannelId: channel, ...(cursor ? { after: cursor } : {}) });
    const result = await request('webwikinger-shopware/v1/connections/' + encodeURIComponent(connection) + '/shipments?' + query);
    if (result?.connectionKey !== connection || result.salesChannelId !== channel || !Array.isArray(result.entries)
        || result.entries.length > 25 || (result.nextCursor !== null && result.nextCursor !== result.entries.at(-1)?.id)
        || result.entries.some((row, index) => !hash.test(row?.id ?? '') || row.salesChannelId !== channel
            || !uuid.test(row.shopwareOrderId ?? '') || row.id <= (result.entries[index - 1]?.id ?? cursor ?? ''))) {
        throw new Error('shipment_queue_response_invalid');
    }
    return result;
}

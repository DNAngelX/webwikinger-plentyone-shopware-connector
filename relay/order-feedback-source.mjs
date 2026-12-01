// SPDX-License-Identifier: GPL-3.0-only

const uuid = /^[a-f0-9]{32}$/;
const hash = /^[a-f0-9]{64}$/;
const nativeId = value => Number.isSafeInteger(value) && value > 0;

export async function readFeedbackOrders(job, assignment, configuration, request, types, errorPrefix, extraRelations = [], shop) {
    if (!uuid.test(job.shopwareOrderId ?? '') || job.salesChannelId !== assignment.shopwareSalesChannelId
        || ![job.plentyOrderId, job.sourceOrderId].every(nativeId)) throw new Error(errorPrefix + '_request_invalid');
    const query = new URLSearchParams({ addOrderItems: 'false' });
    for (const field of ['properties', 'orderReferences', ...extraRelations]) query.append('with[]', field);
    const readOrder = id => request('orders/' + id + '?' + query);
    const sameOrder = job.sourceOrderId === job.plentyOrderId;
    const [sale, child] = await Promise.all([readOrder(job.plentyOrderId), sameOrder ? null : readOrder(job.sourceOrderId)]);
    const source = sameOrder ? sale : child;
    const marker = sale?.properties?.filter(row => row.typeId === 7);
    const parents = child?.orderReferences?.filter(ref => ref.referenceType === 'parent' && ref.orderId === job.sourceOrderId);
    if (sale?.id !== job.plentyOrderId || sale.typeId !== 1 || sale.plentyId !== configuration.plentyClientId
        || sale.referrerId !== assignment.plentyReferrerId || marker?.length !== 1
        || source?.id !== job.sourceOrderId || source.plentyId !== configuration.plentyClientId || !types.includes(source.typeId)
        || (!sameOrder && (source.typeId === 1 || parents?.length !== 1 || parents[0].originOrderId !== sale.id))) {
        throw new Error(errorPrefix + '_source_unverified');
    }
    if (marker[0].value !== 'ww-sw-' + job.shopwareOrderId) {
        const receipt = shop && await verifyFeedbackReceipt(job, shop, errorPrefix);
        if (typeof receipt?.legacyExternalOrderId !== 'string' || receipt.legacyExternalOrderId !== marker[0].value) {
            throw new Error(errorPrefix + '_source_unverified');
        }
    }
    return { sale, source, sameOrder };
}

export async function verifyFeedbackReceipt(job, shop, errorPrefix) {
    const reference = await shop.orderShipmentReference(job.shopwareOrderId);
    if (reference?.plentyOrderId !== String(job.plentyOrderId) || reference.salesChannelId !== job.salesChannelId) {
        throw new Error(errorPrefix + '_destination_unverified');
    }
    return reference;
}

export async function feedbackPage(request, connection, channel, cursor, queue) {
    const query = new URLSearchParams({ salesChannelId: channel, ...(cursor ? { after: cursor } : {}) });
    const path = 'webwikinger-shopware/v1/connections/' + encodeURIComponent(connection) + '/' + queue;
    const result = await request(path + '?' + query);
    if (result?.connectionKey !== connection || result.salesChannelId !== channel || !Array.isArray(result.entries)
        || result.entries.length > 25 || (result.nextCursor !== null && result.nextCursor !== result.entries.at(-1)?.id)
        || result.entries.some((row, index) => !hash.test(row?.id ?? '') || row.salesChannelId !== channel
            || !uuid.test(row.shopwareOrderId ?? '') || row.id <= (result.entries[index - 1]?.id ?? cursor ?? ''))) {
        const reason = { shipments: 'shipment', 'order-status-updates': 'order_status', 'order-documents': 'document' }[queue];
        throw new Error(reason + '_queue_response_invalid');
    }
    return result;
}

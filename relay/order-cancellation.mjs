// SPDX-License-Identifier: GPL-3.0-only

import { activeOrderContext } from './order-connection.mjs';
import { readFeedbackOrders, verifyFeedbackReceipt } from './order-feedback-source.mjs';
import { shopwareOrderId } from './order-plan.mjs';

const errorPrefix = 'order_cancellation';
const dispatched = order => order.dates.some(row => row?.typeId === 5 && row.date);

async function childWasDispatched(request, clientId, parentOrderId) {
    const query = new URLSearchParams({ parentOrderId, orderType: '2,13', addOrderItems: 'false', itemsPerPage: '50' });
    for (const field of ['dates', 'orderReferences']) query.append('with[]', field);
    for (let page = 1; page <= 20; page++) {
        query.set('page', String(page));
        const result = await request('orders?' + query);
        if (result?.page !== page || typeof result.isLastPage !== 'boolean' || !Array.isArray(result.entries) || result.entries.length > 50
            || result.entries.some(row => row?.plentyId !== clientId || ![2, 13].includes(row.typeId) || !Array.isArray(row.dates)
                || !row.orderReferences?.some(ref => ref?.referenceType === 'parent' && ref.orderId === row.id && ref.originOrderId === parentOrderId))) {
            throw new Error('order_cancellation_shipments_unverified');
        }
        if (result.entries.some(dispatched)) return true;
        if (result.isLastPage) return false;
    }
    throw new Error('order_cancellation_shipments_unverified');
}

export async function syncOrderCancellation(orderId, assignment, configuration, { request, shop, beforeWrite, apply, expectedOrderId, sourceVersion }) {
    const channel = assignment.shopwareSalesChannelId;
    const settings = configuration.orderCancellationImport;
    if (configuration.jobs?.orders !== true || !shopwareOrderId.test(orderId ?? '') || !settings
        || ![settings.maxStatusId, settings.customerStatusId, settings.fallbackStatusId].every(value => Number.isFinite(value) && value > 0)) {
        throw new Error('order_cancellation_request_invalid');
    }
    const receipt = await shop.orderShipmentReference(orderId);
    const plentyOrderId = Number(receipt?.plentyOrderId);
    if (!Number.isSafeInteger(plentyOrderId) || plentyOrderId < 1 || !receipt.confirmedAt || receipt.salesChannelId !== channel
        || (expectedOrderId !== undefined && receipt.plentyOrderId !== expectedOrderId)) {
        throw new Error('order_cancellation_destination_unverified');
    }
    const job = { shopwareOrderId: orderId, salesChannelId: channel, plentyOrderId, sourceOrderId: plentyOrderId };
    const readSource = () => shop.orderCancellationSource(channel, orderId);
    const readTarget = async () => {
        const { sale } = await readFeedbackOrders(job, assignment, configuration, request, [1], errorPrefix, ['dates'], shop);
        if (!Number.isFinite(sale.statusId) || sale.statusId <= 0 || !Array.isArray(sale.dates)) {
            throw new Error('order_cancellation_target_unsupported');
        }
        return { statusId: sale.statusId, dispatched: dispatched(sale),
            lockStatus: sale.lockStatus, updatedAt: sale.updatedAt };
    };
    const version = await readSource();
    if (!version || (sourceVersion !== undefined && sourceVersion !== version)) throw new Error('order_cancellation_state_changed');
    const target = await readTarget();
    const unchanged = { plentyOrderId, changed: false, fromStatusId: target.statusId };
    if ([settings.customerStatusId, settings.fallbackStatusId, configuration.orderStatusExports?.cancel].includes(target.statusId)) {
        return unchanged;
    }
    if (target.statusId > settings.maxStatusId) {
        return { ...unchanged, superseded: true, reason: 'order_status_above_limit' };
    }
    const childDispatched = () => childWasDispatched(request, configuration.plentyClientId, plentyOrderId);
    if (target.dispatched || await childDispatched()) {
        return { ...unchanged, superseded: true, reason: 'order_dispatched' };
    }
    if (target.lockStatus !== 'unlocked' || !Number.isFinite(Date.parse(target.updatedAt))) {
        throw new Error('order_cancellation_target_unsupported');
    }
    const toStatusId = target.statusId >= 5 ? settings.fallbackStatusId : settings.customerStatusId;
    const plan = { ...unchanged, changed: true, toStatusId };
    if (!apply) return plan;

    await beforeWrite();
    await verifyFeedbackReceipt(job, shop, errorPrefix);
    const [currentVersion, current, dispatchedChild] = await Promise.all([readSource(), readTarget(), childDispatched()]);
    if (currentVersion !== version || current.statusId !== target.statusId || current.updatedAt !== target.updatedAt
        || current.lockStatus !== 'unlocked' || current.dispatched || dispatchedChild) throw new Error('order_cancellation_state_changed');
    await request('orders/' + plentyOrderId, { statusId: toStatusId }, 'PUT', 'status');
    if ((await readTarget()).statusId !== toStatusId) throw new Error('order_cancellation_confirmation_mismatch');
    return plan;
}

export async function previewActiveOrderCancellation(selection, environment) {
    const { connection, channel, orderId } = selection;
    const { revision, configuration, assignment, ...context } = await activeOrderContext(selection, environment);
    const result = await syncOrderCancellation(orderId, assignment, configuration, { ...context, apply: false });
    return { connection, revision, channel, orderId, ...result };
}

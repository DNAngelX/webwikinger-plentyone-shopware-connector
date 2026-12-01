// SPDX-License-Identifier: GPL-3.0-only

import { activeOrderContext } from './order-connection.mjs';
import { orderBackendSystemId } from './order-backend-link.mjs';
import { readFeedbackOrders } from './order-feedback-source.mjs';

export async function verifyActiveOrderBackendLink(selection, environment) {
    const { connection, channel, orderId, apply } = selection;
    const { revision, configuration, assignment, shop, request, beforeWrite } = await activeOrderContext(selection, environment);
    const receipt = await shop.orderShipmentReference(orderId);
    const plentyOrderId = Number(receipt?.plentyOrderId);
    if (!Number.isSafeInteger(plentyOrderId) || plentyOrderId < 1 || receipt.salesChannelId !== channel || !receipt.confirmedAt) {
        throw new Error('order_backend_destination_unverified');
    }
    const plentySystemId = await orderBackendSystemId(shop, request);
    if (plentySystemId === undefined) throw new Error('order_backend_system_unverified');
    if (receipt.plentySystemId !== undefined && receipt.plentySystemId !== plentySystemId) {
        throw new Error('order_backend_system_conflict');
    }
    const job = { shopwareOrderId: orderId, salesChannelId: channel, plentyOrderId, sourceOrderId: plentyOrderId };
    await readFeedbackOrders(job, assignment, configuration, request, [1], 'order_backend', [], shop);
    const changed = apply && receipt.plentySystemId === undefined;
    if (changed) {
        await beforeWrite();
        await shop.confirmTransferredOrder(orderId, plentyOrderId, channel, plentySystemId);
    }
    return { connection, channel, revision, orderId, plentyOrderId, plentySystemId, linked: changed || receipt.plentySystemId !== undefined, changed };
}

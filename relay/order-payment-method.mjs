// SPDX-License-Identifier: GPL-3.0-only

import { createHash } from 'node:crypto';
import { activeOrderContext } from './order-connection.mjs';
import { readFeedbackOrders, verifyFeedbackReceipt } from './order-feedback-source.mjs';
import { cents, restRows, shopwareOrderId } from './order-plan.mjs';

const methodId = /^[1-9][0-9]{0,9}$/;
const positiveInt = id => Number.isSafeInteger(id) && id > 0;
const allowedOrderStates = new Set(['open', 'in_progress']);
const obsoleteTransactions = new Set(['cancelled', 'failed']);

function methodFromShopware(source, orderId, channel, configuration) {
    const transactions = source.transactions;
    if (!Array.isArray(transactions) || transactions.length > 10 || new Set(transactions.map(row => row?.id)).size !== transactions.length) {
        throw new Error('order_payment_method_source_unsupported');
    }
    const primary = source.primaryOrderTransactionId
        ? transactions.find(row => row?.id === source.primaryOrderTransactionId) : transactions.length === 1 ? transactions[0] : null;
    const currency = source.currency?.isoCode;
    const gross = cents(source.amountTotal);
    if (source.id !== orderId || source.salesChannelId !== channel || !allowedOrderStates.has(source.stateMachineState?.technicalName)
        || primary?.stateMachineState?.technicalName !== 'open' || !shopwareOrderId.test(primary.paymentMethodId ?? '')
        || transactions.some(transaction => !shopwareOrderId.test(transaction?.id ?? '') || !Array.isArray(transaction.captures) || transaction.captures.length > 0
            || (transaction !== primary && !obsoleteTransactions.has(transaction.stateMachineState?.technicalName)))
        || currency !== configuration.orderImport?.currency || source.currencyFactor !== 1 || !Number.isFinite(source.amountTotal)
        || source.amountTotal < 0 || !Number.isSafeInteger(gross)) {
        throw new Error('order_payment_method_source_unsupported');
    }
    const assignments = configuration.mappings.payment.filter(row => row.shopwareId === primary.paymentMethodId);
    if (assignments.length !== 1 || !methodId.test(assignments[0].plentyId)) throw new Error('payment_mapping_missing_or_ambiguous');
    const updated = [source, primary].map(row => Date.parse(row.updatedAt ?? row.createdAt));
    if (updated.some(value => !Number.isFinite(value))) throw new Error('order_payment_method_source_unsupported');
    const versionFields = [primary.id, primary.paymentMethodId, ...updated.map(value => new Date(value).toISOString())];
    const sourceVersion = createHash('sha256').update(versionFields.join(':')).digest('hex');
    return { sourceVersion, currency, gross, paymentMethod: assignments[0].plentyId };
}

export async function syncOrderPaymentMethod(orderId, assignment, configuration, { request, shop, beforeWrite, apply, expectedOrderId, sourceVersion }) {
    const channel = assignment.shopwareSalesChannelId;
    if (configuration.jobs?.orders !== true || !shopwareOrderId.test(orderId ?? '')) throw new Error('order_payment_method_request_invalid');
    const reference = await shop.orderShipmentReference(orderId);
    const plentyOrderId = Number(reference?.plentyOrderId);
    if (!positiveInt(plentyOrderId) || (expectedOrderId !== undefined && reference.plentyOrderId !== expectedOrderId)
        || reference.salesChannelId !== channel || !reference.confirmedAt || reference.legacyExternalOrderId) {
        throw new Error('order_payment_method_destination_unverified');
    }
    const job = { shopwareOrderId: orderId, salesChannelId: channel, plentyOrderId, sourceOrderId: plentyOrderId };
    const readSource = async () => methodFromShopware(await shop.orderPaymentMetadata(orderId, 11), orderId, channel, configuration);
    const readTarget = async ({ currency, gross }) => {
        const { sale } = await readFeedbackOrders(job, assignment, configuration, request, [1],
            'order_payment_method', ['amounts', 'dates', 'documents']);
        const amount = sale.amounts?.filter(row => row.isSystemCurrency === true && row.currency === currency);
        const methods = sale.properties?.filter(row => row.typeId === 3);
        const paymentMethod = methods?.[0]?.value;
        if (sale.lockStatus !== 'unlocked' || sale.locationId !== configuration.orderImport?.locationId || !Number.isFinite(Date.parse(sale.updatedAt))
            || !Array.isArray(sale.dates) || sale.dates.some(row => row.typeId === 5 && row.date) || !Array.isArray(sale.documents) || sale.documents.length > 0
            || amount?.length !== 1 || !Number.isFinite(amount[0].grossTotal) || cents(amount[0].grossTotal) !== gross
            || (amount[0].paidAmount !== 0 && !/^0(?:\.0+)?$/.test(amount[0].paidAmount ?? ''))
            || methods?.length !== 1 || !methodId.test(paymentMethod ?? '') || !configuration.mappings.payment.some(row => row.plentyId === paymentMethod)) {
            throw new Error('order_payment_method_target_unsupported');
        }
        return { paymentMethod, updatedAt: sale.updatedAt };
    };
    const source = await readSource();
    if (sourceVersion !== undefined && source.sourceVersion !== sourceVersion) throw new Error('order_payment_method_state_changed');
    const target = await readTarget(source);
    const changed = target.paymentMethod !== source.paymentMethod;
    const plan = { plentyOrderId, changed, fromPaymentMethodId: Number(target.paymentMethod), toPaymentMethodId: Number(source.paymentMethod) };
    if (!changed) return plan;

    const ensureNoPayments = async () => {
        if (restRows(await request('payments/orders/' + plentyOrderId + '?itemsPerPage=2')).length !== 0) {
            throw new Error('order_payment_method_has_payments');
        }
    };
    await ensureNoPayments();
    if (!apply) return plan;

    await beforeWrite();
    await verifyFeedbackReceipt(job, shop, 'order_payment_method');
    const [current, destination] = await Promise.all([readSource(), readTarget(source), ensureNoPayments()]);
    if (current.sourceVersion !== source.sourceVersion || current.paymentMethod !== source.paymentMethod || current.currency !== source.currency
        || current.gross !== source.gross || destination.paymentMethod !== target.paymentMethod || destination.updatedAt !== target.updatedAt) {
        throw new Error('order_payment_method_state_changed');
    }
    await request('orders/' + plentyOrderId + '/properties/3', { orderId: plentyOrderId, typeId: 3, value: source.paymentMethod }, 'PUT', 'status');
    if ((await readTarget(source)).paymentMethod !== source.paymentMethod) throw new Error('order_payment_method_confirmation_mismatch');
    return plan;
}

export async function syncActiveOrderPaymentMethod(selection, environment) {
    const { connection, channel, orderId, apply } = selection;
    const { revision, configuration, assignment, ...context } = await activeOrderContext(selection, environment);
    const result = await syncOrderPaymentMethod(orderId, assignment, configuration, { ...context, apply });
    return { connection, revision, channel, orderId, applied: apply && result.changed, ...result };
}

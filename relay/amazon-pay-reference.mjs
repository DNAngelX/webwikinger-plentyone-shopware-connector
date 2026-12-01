// SPDX-License-Identifier: GPL-3.0-only

import { createHash } from 'node:crypto';
import { readFeedbackOrders, verifyFeedbackReceipt } from './order-feedback-source.mjs';
import { exactAmount, existingPayments } from './order-payment.mjs';
import { providerPaymentReference } from './order-payment-reference.mjs';
import { cents, restRows, shopwareOrderId } from './order-plan.mjs';

function callbackConfiguration(environment) {
    const url = URL.canParse(environment.PLENTY_AMAZON_PAY_CALLBACK_URL)
        ? new URL(environment.PLENTY_AMAZON_PAY_CALLBACK_URL) : null;
    const key = environment.PLENTY_AMAZON_PAY_CALLBACK_KEY;
    if (url?.protocol !== 'https:' || url.username || url.password || url.search || url.hash
        || url.pathname !== '/amazon-shopware-connect' || !/^[\x21-\x7e]{1,256}$/.test(key ?? '')) {
        throw new Error('amazon_pay_callback_not_configured');
    }
    return { url, key };
}

async function confirmedAmazonPayReference(job, assignment, configuration, { request, shop }) {
    if (job.action !== 'amazonPayReference' || configuration.exportAmazonPayReference !== true
        || configuration.jobs?.orders !== true || job.plentyOrderId !== job.sourceOrderId) {
        throw new Error('amazon_pay_reference_not_enabled');
    }
    const { sale } = await readFeedbackOrders(job, assignment, configuration, request, [1], 'amazon_pay', ['amounts'], shop);
    await verifyFeedbackReceipt(job, shop, 'amazon_pay');
    const methodRows = sale.properties.filter(row => row.typeId === 3);
    const method = methodRows[0]?.value;
    const mapping = configuration.mappings.payment.find(row => row.plentyId === method);
    const currency = configuration.orderImport?.currency;
    const amount = sale.amounts?.filter(row => row.isSystemCurrency === true && row.currency === currency);
    if (methodRows.length !== 1 || mapping?.providerReferenceType !== 'amazonPay' || mapping.importPaid !== true
        || amount?.length !== 1 || !Number.isFinite(amount[0].grossTotal) || !currency) {
        throw new Error('amazon_pay_payment_unverified');
    }

    const source = await shop.orderPaymentMetadata(job.shopwareOrderId, 11);
    const transactions = source.transactions;
    const transaction = Array.isArray(transactions) && (source.primaryOrderTransactionId
        ? transactions.find(row => row.id === source.primaryOrderTransactionId) : transactions.length === 1 ? transactions[0] : null);
    if (source.id !== job.shopwareOrderId || source.salesChannelId !== job.salesChannelId || transactions?.length > 10
        || !shopwareOrderId.test(transaction?.id ?? '') || transaction.paymentMethodId !== mapping.shopwareId
        || !['paid', 'paid_partially'].includes(transaction.stateMachineState?.technicalName) || source.currency?.isoCode !== currency
        || source.currencyFactor !== 1 || !exactAmount(source.amountTotal, cents(amount[0].grossTotal))) {
        throw new Error('amazon_pay_payment_unverified');
    }
    const reference = providerPaymentReference(source, transaction, 'amazonPay');
    const payments = await existingPayments(sale.id, request);
    if (payments.length === 0 || payments.some(row => !Number.isSafeInteger(row?.id) || row.id < 1
            || row.mopId !== Number(method) || row.currency !== currency || row.type !== 'credit'
            || row.transactionType !== 2 || row.status !== 3 || (row.deleted && row.deleted !== '0')
            || Number(row.amount) <= 0 || !exactAmount(row.amount, cents(Number(row.amount))))) {
        throw new Error('amazon_pay_payment_unverified');
    }
    const paymentIds = payments.map(row => row.id).sort((a, b) => a - b);
    const booked = payments.reduce((total, row) => total + cents(Number(row.amount)), 0);
    if (new Set(paymentIds).size !== paymentIds.length || !Number.isSafeInteger(booked)
        || !exactAmount(amount[0].paidAmount, booked) || booked > cents(amount[0].grossTotal)) {
        throw new Error('amazon_pay_payment_unverified');
    }
    for (const payment of payments) {
        const properties = restRows(await request('payments/' + payment.id + '/properties?itemsPerPage=50')).filter(row => row.typeId === 2);
        if (properties.length !== 1 || properties[0].paymentId !== payment.id || properties[0].value !== reference) {
            throw new Error('amazon_pay_payment_unverified');
        }
    }

    return { reference, orderId: sale.id, transactionId: transaction.id, paymentIds };
}

export async function sendAmazonPayReference(job, assignment, configuration, context) {
    const evidence = await confirmedAmazonPayReference(job, assignment, configuration, context);
    if (!context.apply) return { orderId: evidence.orderId };

    const { url, key } = callbackConfiguration(context.environment ?? process.env);
    const scope = context.instance + '/' + configuration.connectionKey + '/amazon-pay/' + evidence.orderId;
    await context.journal.ensure(scope, 'amazon_pay_callback', async () => null, async () => {
        const delivery = await (context.send ?? fetch)(url, {
            method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000),
            headers: { 'Content-Type': 'application/json', 'Idempotency-Key': createHash('sha256').update(scope).digest('hex') },
            body: JSON.stringify({ key, order_id: evidence.orderId, order_reference: evidence.reference, order_reference_id: evidence.reference }),
        });
        await delivery.body?.cancel();
        if (!delivery.ok) throw new Error('amazon_pay_callback_http_' + delivery.status);
        return evidence.orderId;
    }, async () => {
        await context.beforeWrite();
        if (JSON.stringify(await confirmedAmazonPayReference(job, assignment, configuration, context)) !== JSON.stringify(evidence)) {
            throw new Error('amazon_pay_reference_changed');
        }
    });
    return { orderId: evidence.orderId };
}

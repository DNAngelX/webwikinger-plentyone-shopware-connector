// SPDX-License-Identifier: GPL-3.0-only

import { readFeedbackOrders, verifyFeedbackReceipt } from './order-feedback-source.mjs';
import { exactAmount, existingPayments } from './order-payment.mjs';
import { restRows } from './order-plan.mjs';

const uuid = /^[a-f0-9]{32}$/;
const maxMinor = 99999999999;
const positiveInt = value => Number.isSafeInteger(value) && value > 0;

function minorUnits(value) {
    const minor = Math.round(Number(value) * 100);
    if (!Number.isSafeInteger(minor) || Math.abs(minor) > maxMinor || !exactAmount(value, minor)) {
        throw new Error('payment_status_amount_unverified');
    }
    return minor;
}

function totalAmount(order, currency) {
    const amounts = order.amounts?.filter(row => row.isSystemCurrency === true && row.currency === currency);
    if (amounts?.length !== 1) throw new Error('payment_status_amount_unverified');
    return { gross: minorUnits(amounts[0].grossTotal), paid: minorUnits(amounts[0].paidAmount) };
}

async function ledger(orderId, methodId, currency, seen, request) {
    const payments = await existingPayments(orderId, request);
    let credit = 0;
    let debit = 0;
    let refundReported = false;
    for (const payment of payments) {
        if (payment.deleted === true || payment.deleted === 1 || payment.transactionType === 1
            || ![3, 4, 9, 10].includes(payment.status)) continue;
        if (!positiveInt(payment.id) || ![2, 3].includes(payment.transactionType) || !['credit', 'debit'].includes(payment.type)
            || payment.mopId !== methodId || payment.currency !== currency || seen.has(payment.id)) {
            throw new Error('payment_status_ledger_unverified');
        }
        seen.add(payment.id);
        const amount = minorUnits(payment.amount);
        if (payment.type === 'credit') {
            if (amount <= 0) throw new Error('payment_status_ledger_unverified');
            credit += amount;
            refundReported ||= [9, 10].includes(payment.status);
        } else {
            if (amount === 0 || payment.status === 4) throw new Error('payment_status_ledger_unverified');
            debit += Math.abs(amount);
        }
    }
    return { credit, debit, refundReported };
}

async function children(parent, type, request) {
    const filter = new URLSearchParams({ orderReference_parent: String(parent), orderTypeId: String(type), itemsPerPage: '50' });
    const rows = restRows(await request('orders/search?' + filter));
    const ids = rows.map(row => row.id);
    if (ids.length > 50 || !ids.every(positiveInt) || new Set(ids).size !== ids.length) {
        throw new Error('payment_status_refunds_unverified');
    }
    return ids;
}

async function nativeBalance(job, assignment, configuration, { request, shop }) {
    const { sale, source } = await readFeedbackOrders(job, assignment, configuration, request, [1, 4], 'payment_status', ['amounts'], shop);
    const properties = sale.properties.filter(row => row.typeId === 3);
    const method = properties[0]?.value;
    const mapping = configuration.mappings.payment.find(row => row.plentyId === method && row.exportPaymentStatus === true);
    if (properties.length !== 1 || !/^[1-9][0-9]{0,9}$/.test(method ?? '') || Number(method) > 2147483647
        || !mapping || !uuid.test(mapping.shopwareId ?? '') || configuration.mappings.payment.some(row => row.shopwareId === mapping.shopwareId && row.importPaid)) {
        throw new Error('payment_status_method_unverified');
    }
    const currency = configuration.orderImport?.currency;
    if (!/^[A-Z]{3}$/.test(currency ?? '')) throw new Error('payment_status_amount_unverified');
    const saleAmount = totalAmount(sale, currency);
    const candidates = new Map();
    const [directNotes, returns] = await Promise.all([children(sale.id, 4, request), children(sale.id, 3, request)]);
    for (const id of directNotes) candidates.set(id, sale.id);
    for (let offset = 0; offset < returns.length; offset += 6) {
        const page = await Promise.all(returns.slice(offset, offset + 6).map(async parent => ({ parent, ids: await children(parent, 4, request) })));
        for (const { parent, ids } of page) {
            for (const id of ids) {
                if (candidates.has(id) || candidates.size >= 100) throw new Error('payment_status_refunds_unverified');
                candidates.set(id, parent);
            }
        }
    }
    if (source.typeId === 4 && !candidates.has(source.id)) throw new Error('payment_status_refunds_unverified');

    const seen = new Set();
    const salePayments = await ledger(sale.id, Number(method), currency, seen, request);
    if (saleAmount.gross <= 0 || salePayments.credit > saleAmount.gross) {
        throw new Error('payment_status_ledger_unverified');
    }
    let refunded = salePayments.debit;
    const selection = new URLSearchParams({ addOrderItems: 'false' });
    for (const field of ['orderReferences', 'amounts']) selection.append('with[]', field);
    const readCredit = async ([creditId, parentId]) => {
        const note = await request('orders/' + creditId + '?' + selection);
        const parents = note?.orderReferences?.filter(ref => ref.referenceType === 'parent' && ref.orderId === creditId);
        if (note?.id !== creditId || note.typeId !== 4 || note.plentyId !== configuration.plentyClientId
            || parents?.length !== 1 || parents[0].originOrderId !== sale.id || parents[0].referenceOrderId !== parentId) {
            throw new Error('payment_status_refunds_unverified');
        }
        const amounts = totalAmount(note, currency);
        const payments = await ledger(creditId, Number(method), currency, seen, request);
        if (amounts.gross >= 0 || payments.credit !== 0 || Math.abs(amounts.paid) !== payments.debit || payments.debit > -amounts.gross) {
            throw new Error('payment_status_refunds_unverified');
        }
        return payments.debit;
    };
    const credits = [...candidates];
    for (let offset = 0; offset < credits.length; offset += 6) {
        const debits = await Promise.all(credits.slice(offset, offset + 6).map(readCredit));
        refunded += debits.reduce((sum, debit) => sum + debit, 0);
    }
    const paid = salePayments.credit;
    if (refunded > paid || (salePayments.refundReported && refunded === 0)) throw new Error('payment_status_refunds_unverified');
    if (![paid - salePayments.debit, paid - refunded].includes(saleAmount.paid)) throw new Error('payment_status_ledger_unverified');
    const state = refunded > 0 ? (refunded === paid ? 'refunded' : 'refunded_partially')
        : paid > 0 ? (paid === saleAmount.gross ? 'paid' : 'paid_partially') : null;
    return { state, paid, refunded, grossMinor: saleAmount.gross, currency, paymentMethodId: mapping.shopwareId };
}

function shopwareTransaction(order, job, expected) {
    const transaction = order?.transactions?.[0];
    if (order?.id !== job.shopwareOrderId || order.salesChannelId !== job.salesChannelId
        || order.currency?.isoCode !== expected.currency || order.currency?.totalRounding?.decimals !== 2 || order.currencyFactor !== 1
        || !exactAmount(order.amountTotal, expected.grossMinor)) throw new Error('payment_status_destination_unverified');
    if (order.transactions?.length !== 1 || !uuid.test(transaction?.id ?? '')
        || (order.primaryOrderTransactionId && order.primaryOrderTransactionId !== transaction.id)) {
        throw new Error('payment_status_transaction_not_unique');
    }
    if (!Array.isArray(transaction.captures) || transaction.captures.length !== 0) throw new Error('payment_status_provider_owned');
    if (transaction.paymentMethodId !== expected.paymentMethodId || !exactAmount(transaction.amount?.totalPrice, expected.grossMinor)
        || typeof transaction.stateMachineState?.technicalName !== 'string') throw new Error('payment_status_destination_unverified');
    return transaction;
}

export async function applyPaymentStatus(job, assignment, configuration, context) {
    const verify = () => nativeBalance(job, assignment, configuration, context);
    const balance = await verify();
    await verifyFeedbackReceipt(job, context.shop, 'payment_status');
    if (balance.state === null) return { superseded: true };
    const read = async () => shopwareTransaction(await context.shop.orderPaymentMetadata(job.shopwareOrderId), job, balance);
    const target = await read();
    if (target.stateMachineState.technicalName === balance.state || !context.apply) {
        return { changed: target.stateMachineState.technicalName !== balance.state };
    }
    await context.beforeWrite();
    if (JSON.stringify(await verify()) !== JSON.stringify(balance)) throw new Error('payment_status_source_changed');
    const updated = await context.shop.applyPaymentStatus(job.shopwareOrderId, { salesChannelId: job.salesChannelId,
        plentyOrderId: String(job.plentyOrderId), transactionId: target.id, state: balance.state, currency: balance.currency,
        grossMinor: balance.grossMinor, paymentMethodId: balance.paymentMethodId });
    const confirmed = await read();
    if (confirmed.id !== target.id || confirmed.id !== updated.entityId || confirmed.stateMachineState.technicalName !== balance.state) {
        throw new Error('payment_status_confirmation_mismatch');
    }
    return { changed: updated.changed };
}

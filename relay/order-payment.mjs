// SPDX-License-Identifier: GPL-3.0-only

import { restRows } from './order-plan.mjs';

const transactionProperty = 1;
const bookedPayment = 2;
const captured = 3;
const positiveInt = value => Number.isSafeInteger(value) && value > 0;
const exactAmount = (value, minor) => (typeof value === 'number'
    || (typeof value === 'string' && /^\d{1,9}(?:\.\d{1,4})?$/.test(value)))
    && Math.abs(Number(value) * 100 - minor) <= 0.0001;

function matchesPayment(row, plan) {
    return positiveInt(row?.id) && row.mopId === plan.methodId && row.currency === plan.currency
        && row.type === 'credit' && row.transactionType === bookedPayment && row.status === captured
        && (row.deleted === undefined || row.deleted === 0 || row.deleted === false)
        && exactAmount(row.amount, plan.gross);
}

export async function writeOrderPayment(plan, orderId, scope, journal, request, beforeWrite) {
    const linked = () => request('payments/orders/' + orderId + '?itemsPerPage=2').then(restRows);
    const byReference = async () => {
        const rows = restRows(await request('payments/property/' + transactionProperty + '/' + plan.reference + '?itemsPerPage=2'));
        if (rows.length === 0) return null;
        if (rows.length !== 1 || !matchesPayment(rows[0], plan)) throw new Error('order_payment_reference_conflict');
        return rows[0].id;
    };
    const linkedBeforeWrite = await linked();
    const identifiedPayment = await byReference();
    if (linkedBeforeWrite.length > 0) {
        if (linkedBeforeWrite.length === 1 && linkedBeforeWrite[0].id === identifiedPayment
            && matchesPayment(linkedBeforeWrite[0], plan)) return;
        throw new Error('order_existing_payment_conflict');
    }

    const paymentId = await journal.ensure(scope, 'payment', byReference, async () => {
        if ((await linked()).length > 0) throw new Error('order_existing_payment_conflict');
        const response = await request('payments', {
            mopId: plan.methodId, amount: plan.gross / 100, exchangeRatio: 1, currency: plan.currency,
            type: 'credit', status: captured, transactionType: bookedPayment,
        });
        return response?.id;
    }, beforeWrite);
    const payment = await request('payments/' + paymentId);
    if (payment.id !== paymentId || !matchesPayment(payment, plan)) throw new Error('order_payment_confirmation_mismatch');

    const confirmedProperty = async () => {
        const rows = restRows(await request('payments/' + paymentId + '/properties?itemsPerPage=50'));
        const references = rows.filter(row => row.typeId === transactionProperty);
        if (references.length === 0) return null;
        const [reference] = references;
        if (references.length !== 1 || reference.paymentId !== paymentId || reference.value !== plan.reference
            || !positiveInt(reference.id)) throw new Error('order_payment_reference_conflict');
        return reference.id;
    };
    await journal.ensure(scope, 'payment_reference', confirmedProperty, async () => {
        const response = await request('payments/properties', { paymentId, typeId: transactionProperty, value: plan.reference });
        return response?.id;
    }, beforeWrite);
    if (await confirmedProperty() === null || await byReference() !== paymentId) throw new Error('order_payment_reference_unverified');

    const confirmedLink = async () => {
        const rows = await linked();
        if (rows.length === 0) return null;
        if (rows.length !== 1 || rows[0].id !== paymentId || !matchesPayment(rows[0], plan)) {
            throw new Error('order_existing_payment_conflict');
        }
        return paymentId;
    };
    await journal.ensure(scope, 'payment_link', confirmedLink, async () => {
        if (await confirmedLink() !== null) return paymentId;
        await request('payment/' + paymentId + '/order/' + orderId + '/validation', {});
        return paymentId;
    }, beforeWrite);
    if (await confirmedLink() !== paymentId) throw new Error('order_payment_link_unverified');
}

export function verifyOrderPaidAmount(amount, plan) {
    if (!exactAmount(amount?.paidAmount, plan.gross)) throw new Error('order_paid_amount_unverified');
}

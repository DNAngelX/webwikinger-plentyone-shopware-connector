// SPDX-License-Identifier: GPL-3.0-only

import { planLateOrderPayment, planOrderCaptures, restRows } from './order-plan.mjs';

const transactionProperty = 1;
const paymentReferenceProperty = 2;
const bookingTextProperty = 3;
const bookedPayment = 2;
const captured = 3;
const positiveInt = value => Number.isSafeInteger(value) && value > 0;
export const exactAmount = (value, minor) => (typeof value === 'number'
    || (typeof value === 'string' && /^-?\d{1,9}(?:\.\d{1,4})?$/.test(value)))
    && Math.abs(Number(value) * 100 - minor) <= 0.0001;

function matchesPayment(row, plan) {
    return positiveInt(row?.id) && row.mopId === plan.methodId && row.currency === plan.currency
        && row.type === (plan.type ?? 'credit') && row.transactionType === bookedPayment && row.status === captured
        && (row.deleted === undefined || row.deleted === 0 || row.deleted === false)
        && (exactAmount(row.amount, plan.gross) || (plan.type === 'debit' && exactAmount(row.amount, -plan.gross)));
}

export function existingPayments(orderId, request) {
    return request('payments/orders/' + orderId + '?itemsPerPage=100').then(restRows);
}

async function ensurePaymentProperty(paymentId, typeId, value, step, scope, journal, request, beforeWrite) {
    const confirmedProperty = () => readMatchingPaymentProperty(paymentId, typeId, value, request);
    await journal.ensure(scope, step, confirmedProperty, async () => {
        const response = await request('payments/properties', { paymentId, typeId, value });
        return response?.id;
    }, beforeWrite);
    if (await confirmedProperty() === null) throw new Error('order_payment_reference_unverified');
}

async function ensureProviderReference(plan, paymentId, scope, journal, request, beforeWrite) {
    if (!plan.providerReference) return;
    // Both fields identify the provider's source while property 1 identifies this connector's booking.
    await ensurePaymentProperty(paymentId, paymentReferenceProperty, plan.providerReference, 'provider_reference', scope, journal, request, beforeWrite);
    await ensurePaymentProperty(paymentId, bookingTextProperty, plan.providerReference, 'provider_booking_text', scope, journal, request, beforeWrite);
}

export async function writeOrderPayment(plan, orderId, scope, journal, request, beforeWrite, otherPayments = null) {
    const linked = async () => {
        const rows = await existingPayments(orderId, request);
        if (!otherPayments) return rows;
        if ([...otherPayments].some(id => rows.filter(row => row.id === id).length !== 1)) {
            throw new Error('order_existing_payment_conflict');
        }
        return rows.filter(row => !otherPayments.has(row.id));
    };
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
            && matchesPayment(linkedBeforeWrite[0], plan)) {
            await ensureProviderReference(plan, identifiedPayment, scope, journal, request, beforeWrite);
            return identifiedPayment;
        }
        throw new Error('order_existing_payment_conflict');
    }
    if (plan.requireExisting) throw new Error('order_refund_credit_note_balance_conflict');

    const paymentId = await journal.ensure(scope, 'payment', byReference, async () => {
        if ((await linked()).length > 0) throw new Error('order_existing_payment_conflict');
        const response = await request('payments', {
            mopId: plan.methodId, amount: plan.gross / 100, exchangeRatio: 1, currency: plan.currency,
            type: plan.type ?? 'credit', status: captured, transactionType: bookedPayment,
        });
        return response?.id;
    }, beforeWrite);
    const payment = await request('payments/' + paymentId);
    if (payment.id !== paymentId || !matchesPayment(payment, plan)) throw new Error('order_payment_confirmation_mismatch');

    await ensurePaymentProperty(paymentId, transactionProperty, plan.reference, 'payment_reference', scope, journal, request, beforeWrite);
    if (await byReference() !== paymentId) throw new Error('order_payment_reference_unverified');
    if (plan.sourceReference) await ensurePaymentProperty(paymentId, paymentReferenceProperty, plan.sourceReference,
        'payment_source_reference', scope, journal, request, beforeWrite);
    await ensureProviderReference(plan, paymentId, scope, journal, request, beforeWrite);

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
        // The relay verifies every linked capture and the outstanding balance before using the explicit association route.
        await request('payment/' + paymentId + '/order/' + orderId + (otherPayments || plan.type === 'debit' ? '' : '/validation'), {});
        return paymentId;
    }, beforeWrite);
    if (await confirmedLink() !== paymentId) throw new Error('order_payment_link_unverified');
    return paymentId;
}

async function readMatchingPaymentProperty(paymentId, typeId, value, request) {
    const rows = restRows(await request('payments/' + paymentId + '/properties?itemsPerPage=50'));
    const references = rows.filter(row => row.typeId === typeId);
    if (references.length === 0) return null;
    const [reference] = references;
    if (references.length !== 1 || reference.paymentId !== paymentId || reference.value !== value
        || !positiveInt(reference.id)) throw new Error('order_payment_reference_conflict');
    return reference.id;
}

export async function verifyRefundSourceReference(paymentId, plan, request) {
    if (await readMatchingPaymentProperty(paymentId, paymentReferenceProperty, plan.sourceReference, request) === null) {
        throw new Error('order_payment_reference_unverified');
    }
}

export async function inspectRefundCreditNotePayments(orderId, plan, amount, request) {
    const linked = await existingPayments(orderId, request);
    if (!linked.length && exactAmount(amount.paidAmount, 0)) return;
    if (linked.length !== 1 || !matchesPayment(linked[0], plan)) throw new Error('order_refund_credit_note_balance_conflict');
    const paymentId = linked[0].id;
    if (await readMatchingPaymentProperty(paymentId, transactionProperty, plan.reference, request) === null) {
        throw new Error('order_refund_credit_note_balance_conflict');
    }
    await verifyRefundSourceReference(paymentId, plan, request);
}

export function verifyOrderPaidAmount(amount, plan) {
    if (!exactAmount(amount?.paidAmount, plan.gross)) throw new Error('order_paid_amount_unverified');
}

export async function readLatePaymentOrder(plan, entry, assignment, configuration, request) {
    const orderId = Number(entry.plentyOrderId);
    if (!positiveInt(orderId) || String(orderId) !== entry.plentyOrderId) throw new Error('order_payment_target_unverified');
    const query = new URLSearchParams();
    for (const field of ['properties', 'amounts']) query.append('with[]', field);
    const order = await request('orders/' + orderId + '?' + query).catch(error => {
        if (error?.message === 'plenty_http_404') throw new Error('order_payment_target_unverified');
        throw error;
    });
    const amount = order?.amounts?.find(row => row.currency === plan.currency && row.isSystemCurrency === true);
    const hasProperty = (typeId, value) => order?.properties?.filter(row => row.typeId === typeId).length === 1
        && order.properties.some(row => row.typeId === typeId && row.value === value);
    if (order?.id !== orderId || order.plentyId !== configuration.plentyClientId || order.typeId !== 1
        || order.referrerId !== assignment.plentyReferrerId || !hasProperty(7, 'ww-sw-' + entry.orderId)
        || !hasProperty(3, String(plan.methodId)) || !exactAmount(amount?.grossTotal, plan.gross)) {
        throw new Error('order_payment_target_unverified');
    }
    return { orderId, amount };
}

export async function syncLateOrderPayment(entry, assignment, configuration, { instance, journal, request, beforeWrite, readSource }) {
    const sourcePlan = async () => planLateOrderPayment(await readSource(entry.orderId), entry, assignment, configuration);
    const plan = await sourcePlan();
    const { orderId } = await readLatePaymentOrder(plan, entry, assignment, configuration, request);
    if (!journal) return orderId;

    const guard = async () => {
        await beforeWrite();
        if (JSON.stringify(await sourcePlan()) !== JSON.stringify(plan)) throw new Error('order_payment_source_changed');
    };
    const scope = instance + '/' + configuration.plentyClientId + '/ww-sw-' + entry.orderId;
    await writeOrderPayment(plan, orderId, scope, journal, request, guard);
    const { amount } = await readLatePaymentOrder(plan, entry, assignment, configuration, request);
    verifyOrderPaidAmount(amount, plan);
    await guard();
    return orderId;
}

export async function linkedCaptureEvidence(plan, orderId, amount, request) {
    const entries = await existingPayments(orderId, request);
    if (entries.length > plan.payments.length || new Set(entries.map(row => row.id)).size !== entries.length) {
        throw new Error('order_existing_payment_conflict');
    }
    const known = new Map(plan.payments.map(payment => [payment.reference, payment]));
    const observed = new Map();
    let gross = 0;
    let aggregate = false;
    for (const row of entries) {
        if (!positiveInt(row.id)) throw new Error('order_existing_payment_conflict');
        const properties = restRows(await request('payments/' + row.id + '/properties?itemsPerPage=50'));
        const references = properties.filter(property => property.typeId === transactionProperty);
        if (references.length !== 1 || references[0].paymentId !== row.id) throw new Error('order_existing_payment_conflict');
        const reference = references[0].value;
        if (reference === plan.originalReference && entries.length === 1 && plan.paid === plan.gross && matchesPayment(row, plan)) {
            gross = plan.gross;
            aggregate = true;
            break;
        }
        const payment = known.get(reference);
        if (!payment || observed.has(reference) || !matchesPayment(row, payment)) throw new Error('order_existing_payment_conflict');
        observed.set(reference, row.id);
        gross += payment.gross;
    }
    if (!exactAmount(amount?.paidAmount, gross)) throw new Error('order_paid_amount_unverified');
    return { aggregate, observed };
}

export async function syncOrderCaptures(entry, assignment, configuration, { instance, journal, request, beforeWrite, readSource }) {
    const sourcePlan = async () => planOrderCaptures(await readSource(entry.orderId), entry, assignment, configuration);
    const plan = await sourcePlan();
    const { orderId, amount } = await readLatePaymentOrder(plan, entry, assignment, configuration, request);
    const existing = await linkedCaptureEvidence(plan, orderId, amount, request);
    const captureIds = plan.payments.map(payment => payment.id);
    if (!journal) return { orderId, captureIds };

    const guard = async () => {
        await beforeWrite();
        if (JSON.stringify(await sourcePlan()) !== JSON.stringify(plan)) throw new Error('order_payment_source_changed');
    };
    if (!existing.aggregate) {
        const others = new Set(existing.observed.values());
        const scope = instance + '/' + configuration.plentyClientId + '/ww-sw-' + entry.orderId;
        for (const payment of plan.payments) {
            const paymentScope = scope + '/capture/' + payment.id;
            if (existing.observed.has(payment.reference)) {
                await ensureProviderReference(payment, existing.observed.get(payment.reference), paymentScope, journal, request, guard);
                continue;
            }
            const id = await writeOrderPayment(payment, orderId, paymentScope, journal, request, guard, others);
            others.add(id);
        }
    }
    const confirmed = await readLatePaymentOrder(plan, entry, assignment, configuration, request);
    const evidence = await linkedCaptureEvidence(plan, orderId, confirmed.amount, request);
    if (!evidence.aggregate && evidence.observed.size !== plan.payments.length) throw new Error('order_payment_link_unverified');
    await guard();
    return { orderId, captureIds };
}

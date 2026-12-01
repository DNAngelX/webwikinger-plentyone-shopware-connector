// SPDX-License-Identifier: GPL-3.0-only

import { planOrderCaptures, restRows } from './order-plan.mjs';
import { exactAmount, inspectRefundCreditNotePayments, linkedCaptureEvidence, readLatePaymentOrder,
    verifyRefundSourceReference, writeOrderPayment } from './order-payment.mjs';

const positiveInt = value => Number.isSafeInteger(value) && value > 0;
const exactMagnitude = (value, minor) => exactAmount(value, minor) || exactAmount(value, -minor);

async function readCreditNote(creditNoteId, refund, saleId, configuration, request) {
    const query = new URLSearchParams();
    for (const field of ['properties', 'orderReferences', 'amounts']) query.append('with[]', field);
    const note = await request('orders/' + creditNoteId + '?' + query);
    const marker = note?.properties?.filter(row => row.typeId === 7);
    const parents = note?.orderReferences?.filter(row => row.referenceType === 'parent');
    const amounts = note?.amounts?.filter(row => row.currency === refund.currency && row.isSystemCurrency === true);
    if (note?.id !== creditNoteId || note.plentyId !== configuration.plentyClientId || note.typeId !== 4
        || marker?.length !== 1 || marker[0].value !== refund.reference
        || parents?.length !== 1 || parents[0].orderId !== creditNoteId || parents[0].originOrderId !== saleId
        || amounts?.length !== 1 || !exactMagnitude(amounts[0].grossTotal, refund.gross)) {
        throw new Error('order_refund_credit_note_unverified');
    }
    return amounts[0];
}

async function findCreditNote(refund, configuration, request) {
    const query = new URLSearchParams({ plentyId: String(configuration.plentyClientId), orderTypeId: '4',
        orderProperty_7: refund.reference, itemsPerPage: '2' });
    const notes = restRows(await request('orders/search?' + query));
    if (notes.length === 0) throw new Error('order_refund_credit_note_missing');
    if (notes.length !== 1 || !positiveInt(notes[0]?.id)) throw new Error('order_refund_credit_note_unverified');
    return notes[0].id;
}

export async function prepareOrderRefunds(entry, assignment, configuration, { instance, journal, request, beforeWrite, readSource }) {
    const sourcePlan = async () => planOrderCaptures(await readSource(entry.orderId), entry, assignment, configuration);
    const plan = await sourcePlan();
    if (!plan.refunds?.length) throw new Error('order_refund_source_changed');
    const { orderId, amount } = await readLatePaymentOrder(plan, entry, assignment, configuration, request);
    const existing = await linkedCaptureEvidence(plan, orderId, amount, request);
    const captures = new Map(plan.payments.map(capture => [capture.id, capture.reference]));
    const refunds = plan.refunds.map(refund => ({ ...refund,
        sourceReference: existing.aggregate ? plan.originalReference : captures.get(refund.captureId),
        captureVerified: existing.aggregate || existing.observed.has(captures.get(refund.captureId)),
    }));
    const scope = instance + '/' + configuration.plentyClientId + '/ww-sw-' + entry.orderId;
    const sync = async refund => {
        if (!refund.captureVerified) throw new Error('order_refund_capture_unverified');
        const creditNoteId = await findCreditNote(refund, configuration, request);
        const note = () => readCreditNote(creditNoteId, refund, orderId, configuration, request);
        const initial = await note();
        if (!exactAmount(initial.paidAmount, 0) && !exactMagnitude(initial.paidAmount, refund.gross)) {
            throw new Error('order_refund_credit_note_balance_conflict');
        }
        if (!journal) {
            await inspectRefundCreditNotePayments(creditNoteId, refund, initial, request);
            return creditNoteId;
        }

        const guard = async () => {
            await beforeWrite();
            if (JSON.stringify(await sourcePlan()) !== JSON.stringify(plan)) throw new Error('order_refund_source_changed');
            await note();
        };
        const posting = { ...refund, requireExisting: !exactAmount(initial.paidAmount, 0) };
        const paymentId = await writeOrderPayment(posting, creditNoteId, scope + '/refund/' + refund.id, journal, request, guard);
        await verifyRefundSourceReference(paymentId, refund, request);
        if (!exactMagnitude((await note()).paidAmount, refund.gross)) throw new Error('order_refund_payment_unverified');
        await guard();
        return creditNoteId;
    };
    return { orderId, refunds, sync };
}

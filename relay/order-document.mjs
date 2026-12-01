// SPDX-License-Identifier: GPL-3.0-only

import { createHash } from 'node:crypto';
import { readFeedbackOrders, verifyFeedbackReceipt } from './order-feedback-source.mjs';

const types = new Map([
    ['invoice', { target: 'invoice', orderTypes: [1] }],
    ['delivery_note', { target: 'delivery_note', orderTypes: [1, 2, 13] }],
    ['credit_note', { target: 'credit_note', orderTypes: [1, 4] }],
    ['reversal_document', { target: 'storno', orderTypes: [1] }],
]);

export const orderDocumentTypes = [...types.keys()];
const maxBytes = 10 * 1024 * 1024;
const maxEncoded = 4 * Math.ceil(maxBytes / 3);
const nativeId = value => Number.isSafeInteger(value) && value >= 1 && value <= 2147483647;

function displayDate(value) {
    if (typeof value !== 'string') throw new Error('document_date_invalid');
    const date = /^\d{4}-\d{2}-\d{2}$/.test(value) ? value + 'T00:00:00+00:00'
        : value.replace(/\.\d+(?=Z$|[+-]\d{2}:\d{2}$)/, '').replace(/Z$/, '+00:00');
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}$/.test(date) || !Number.isFinite(Date.parse(date))) {
        throw new Error('document_date_invalid');
    }
    return date;
}

function originalPdf(encoded) {
    if (typeof encoded !== 'string' || encoded.length > maxEncoded) throw new Error('document_pdf_unavailable');
    const pdf = Buffer.from(encoded, 'base64');
    if (pdf.length > maxBytes || encoded !== pdf.toString('base64') || !pdf.subarray(0, 5).equals(Buffer.from('%PDF-'))
        || !pdf.subarray(-1024).includes('%%EOF')) {
        throw new Error('document_pdf_invalid');
    }
    return pdf;
}

export async function applyOrderDocument(job, assignment, configuration, context) {
    const type = types.get(job.documentType);
    if (!type || !nativeId(job.documentId) || !/^[a-f0-9]{64}$/.test(job.id ?? '')) throw new Error('document_request_invalid');
    if (!configuration.orderDocumentExports?.includes(job.documentType)) throw new Error('document_type_disabled');
    await readFeedbackOrders(job, assignment, configuration, context.request, type.orderTypes, 'document', [], context.shop);
    await verifyFeedbackReceipt(job, context.shop, 'document');
    const path = 'webwikinger-shopware/v1/connections/' + encodeURIComponent(configuration.connectionKey) + '/order-documents/' + job.id + '/content';
    const source = await context.request(path);
    if (source?.documentId !== job.documentId || source.sourceOrderId !== job.sourceOrderId || source.documentType !== job.documentType) {
        throw new Error('document_source_unverified');
    }
    const originalInvoice = source.invoiceDocumentId;
    if (type.target === 'storno' ? !nativeId(originalInvoice) || originalInvoice === job.documentId : originalInvoice !== null) {
        throw new Error('document_invoice_source_missing');
    }
    const params = { salesChannelId: job.salesChannelId, plentyOrderId: String(job.plentyOrderId) };
    const pdf = originalPdf(source.pdf);
    const sha256 = createHash('sha256').update(pdf).digest('hex');
    const date = displayDate(source.date);
    const invoiceSourceId = originalInvoice === null ? null : String(originalInvoice);
    const matches = receipt => receipt !== null && receipt.type === type.target && receipt.date === date
        && receipt.sha256 === sha256 && receipt.invoiceSourceId === invoiceSourceId;
    const read = () => context.shop.orderDocument(job.shopwareOrderId, job.documentId, params);
    const prior = await read();
    if (prior !== null && !matches(prior)) throw new Error('document_receipt_conflict');
    if (prior !== null || !context.apply) return { changed: prior === null };
    if (invoiceSourceId !== null) {
        const invoice = await context.shop.orderDocument(job.shopwareOrderId, originalInvoice, params);
        if (invoice?.type !== 'invoice') throw new Error('document_invoice_missing');
    }
    await context.beforeWrite();
    const added = await context.shop.attachOrderDocument(job.shopwareOrderId, job.documentId, pdf,
        { ...params, type: type.target, date, ...(invoiceSourceId === null ? {} : { invoiceSourceId }) });
    const confirmed = await read();
    if (!matches(confirmed) || confirmed.documentId !== added.documentId) throw new Error('document_confirmation_mismatch');
    return { changed: added.changed };
}

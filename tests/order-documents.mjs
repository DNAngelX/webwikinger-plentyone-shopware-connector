// SPDX-License-Identifier: GPL-3.0-only

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { applyOrderDocument } from '../relay/order-document.mjs';

const pdf = Buffer.from('%PDF-1.4\n%%EOF\n');
const sha256 = createHash('sha256').update(pdf).digest('hex');
const shopwareOrderId = 'c'.repeat(32);
const salesChannelId = 'a'.repeat(32);
const assignment = { shopwareSalesChannelId: salesChannelId, plentyReferrerId: 2 };
const configuration = { connectionKey: 'example', plentyClientId: 9, orderDocumentExports: ['invoice', 'reversal_document', 'credit_note'] };

function fixture(documentType = 'invoice', sourceType = 1) {
    const id = 'a'.repeat(64);
    const sale = { id: 11, typeId: 1, plentyId: 9, referrerId: 2, properties: [{ typeId: 7, value: 'ww-sw-' + shopwareOrderId }] };
    const source = sourceType === 1 ? sale : { id: 12, typeId: sourceType, plentyId: 9,
        orderReferences: [{ referenceType: 'parent', orderId: 12, originOrderId: 11 }] };
    const job = { id, documentType, sourceOrderId: source.id, plentyOrderId: sale.id, documentId: 103, salesChannelId, shopwareOrderId };
    const original = { documentType, sourceOrderId: source.id, documentId: job.documentId, date: '2025-01-02T03:04:05+01:00',
        pdf: pdf.toString('base64'), invoiceDocumentId: documentType === 'reversal_document' ? 101 : null };
    const receipts = new Map();
    const calls = [];
    const context = {
        apply: true,
        beforeWrite: async () => calls.push('guard'),
        request: async path => {
            if (path.startsWith('orders/11?')) return sale;
            if (path.startsWith('orders/12?')) return source;
            assert.equal(path, 'webwikinger-shopware/v1/connections/example/order-documents/' + id + '/content');
            return original;
        },
        shop: {
            orderShipmentReference: async () => ({ salesChannelId, plentyOrderId: '11' }),
            orderDocument: async (target, docId) => {
                assert.equal(target, shopwareOrderId);
                calls.push('read:' + docId);
                return receipts.get(docId) ?? null;
            },
            attachOrderDocument: async (target, docId, content, options) => {
                assert.equal(target, shopwareOrderId);
                assert.deepEqual(content, pdf);
                assert.equal(options.salesChannelId, salesChannelId);
                assert.equal(options.plentyOrderId, '11');
                calls.push('attach');
                const receipt = { documentId: 'a'.repeat(32), sha256, type: options.type, date: options.date,
                    invoiceSourceId: options.invoiceSourceId ?? null };
                receipts.set(docId, receipt);
                return { ...receipt, changed: true };
            },
        },
    };
    return { job, source, original, receipts, calls, context };
}

test('previews do not upload, and retries reconcile the exact existing PDF', async () => {
    const { job, calls, context } = fixture();
    assert.deepEqual(await applyOrderDocument(job, assignment, configuration, { ...context, apply: false }), { changed: true });
    assert.deepEqual(calls.splice(0), ['read:103']);
    const original = context.shop.attachOrderDocument;
    context.shop.attachOrderDocument = async (...args) => {
        await original(...args);
        throw new Error('test_connection_interrupted');
    };
    await assert.rejects(applyOrderDocument(job, assignment, configuration, context), /test_connection_interrupted/);
    assert.deepEqual(await applyOrderDocument(job, assignment, configuration, context), { changed: false });
    assert.deepEqual(calls, ['read:103', 'guard', 'attach', 'read:103']);
});

test('a cancellation requires the exact copied invoice and is stored with its relation', async () => {
    const { job, context, receipts } = fixture('reversal_document');
    await assert.rejects(applyOrderDocument(job, assignment, configuration, context), /document_invoice_missing/);
    receipts.set(101, { type: 'invoice' });
    assert.deepEqual(await applyOrderDocument(job, assignment, configuration, context), { changed: true });
    assert.equal(receipts.get(103).type, 'storno');
    assert.equal(receipts.get(103).invoiceSourceId, '101');
});

test('a credit note needs the verified sale and bad source data cannot produce a document', async () => {
    const f = fixture('credit_note', 4);
    assert.deepEqual(await applyOrderDocument(f.job, assignment, configuration, f.context), { changed: true });
    const cases = [
        [t => { t.source.plentyId = 8; }, 'document_source_unverified'],
        [t => { t.original.sourceOrderId = 13; }, 'document_source_unverified'],
        [t => { t.original.pdf = 'AAAA'; }, 'document_pdf_invalid'],
        [t => { t.receipts.set(103, { type: 'credit_note', sha256: 'b'.repeat(64) }); }, 'document_receipt_conflict'],
    ];
    for (const [modify, issue] of cases) {
        const t = fixture('credit_note', 4);
        modify(t);
        await assert.rejects(applyOrderDocument(t.job, assignment, configuration, t.context), new RegExp(issue));
        assert.ok(!t.calls.includes('attach'));
    }
});

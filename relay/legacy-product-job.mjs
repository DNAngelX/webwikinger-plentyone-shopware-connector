// SPDX-License-Identifier: GPL-3.0-only

import { randomUUID } from 'node:crypto';
import { reviewLegacyProducts } from './legacy-product-preflight.mjs';

const hash = /^[a-f0-9]{64}$/;
const code = /^[a-zA-Z0-9_:.]{1,140}$/;
const label = value => value ? Array.from(value.replace(/[\x00-\x1f\x7f]/g, ' ')).slice(0, 120).join('') : undefined;

function jobReport(report, selection) {
    const numbers = new Map((selection.items ?? []).map(row => [row.variationId, row.productNumber]));
    const rows = [
        ...report.entries.map(({ variationId, shopwareId, status, evidence }) => ({
            kind: 'variationIds', id: variationId, shopwareId, status, evidence, source: numbers.get(variationId),
        })),
        ...(report.mainCopies ?? []).map(({ variationId, shopwareMainId, shopwareCopyId, status }) => ({
            kind: 'copyVariationIds', id: variationId, shopwareId: shopwareMainId, copyId: shopwareCopyId,
            status, source: numbers.get(variationId),
        })),
        ...(report.variantOptions?.entries ?? []).map(({ valueId, label: name, shopwareId, status }) => ({
            kind: 'attributeValueIds', id: valueId, shopwareId, status, source: label(name),
        })),
        ...(report.productReferences?.entries ?? []).map(({ id, label: name, value, shopwareId, status }) => ({
            kind: 'referenceIds', id, shopwareId, status, source: label(name ?? value),
        })),
    ];
    const { reviewId, connectionKey, revision } = report;
    const result = { reviewId, connectionKey, revision, rows };
    if (rows.length > 3500 || Buffer.byteLength(JSON.stringify(result)) > 320000) throw new Error('legacy_product_report_limit');
    return result;
}

export async function workLegacyProducts(key, request, read, environment) {
    const path = 'webwikinger-shopware/v1/connections/' + encodeURIComponent(key) + '/legacy-products/';
    const workerKey = randomUUID().replaceAll('-', '');
    const { job } = await request(path + 'claim', { workerKey });
    if (job === null) return null;
    if (job?.connectionKey !== key || job.status !== 'running' || !hash.test(job.id ?? '') || !hash.test(job.baseRevision ?? '')
        || !['preview', 'apply'].includes(job.action) || !job.selection
        || (job.action === 'apply' && !hash.test(job.review?.reviewId ?? ''))) {
        throw new Error('legacy_product_job_invalid');
    }

    const lease = { jobId: job.id, workerKey };
    let renewedAt = 0;
    const fencedRequest = async (target, body) => {
        if (body === undefined) return read(target);
        const now = Date.now();
        if (now - renewedAt >= 30000) {
            const renewed = await request(path + 'renew', lease);
            if (renewed.job?.id !== job.id || renewed.job.status !== 'running') throw new Error('legacy_product_lease_changed');
            renewedAt = now;
        }
        return request(target, body);
    };
    let result;
    try {
        const value = await reviewLegacyProducts(job.baseRevision, job.selection, fencedRequest, environment,
            job.action === 'apply' ? job.review : null);
        result = job.action === 'preview' ? { report: jobReport(value, job.selection) }
            : { draftRevision: value.draftRevision, reviewId: value.reviewId };
    } catch (error) {
        result = { error: code.test(error.message ?? '') ? error.message : 'legacy_product_preflight_failed' };
    }
    let reply;
    try {
        reply = await request(path + 'finish', { ...lease, ...result });
    } catch (error) {
        if (!['legacy_product_report_invalid', 'legacy_product_draft_not_confirmed', 'invalid_legacy_product_review_selection',
            'legacy_settings_request_invalid'].includes(error.message)) throw error;
        reply = await request(path + 'finish', { ...lease, error: error.message });
    }
    const finished = reply.job;
    if (finished?.id !== job.id || !['reviewed', 'saved', 'failed'].includes(finished.status)) {
        throw new Error('legacy_product_job_unconfirmed');
    }

    return { id: finished.id, status: finished.status, draftRevision: finished.draftRevision, error: finished.error };
}

// SPDX-License-Identifier: GPL-3.0-only

import { randomUUID } from 'node:crypto';
import { reviewLegacySettings } from './legacy-settings.mjs';

const hash = /^[a-f0-9]{64}$/;
const code = /^[a-zA-Z0-9_:.]{1,140}$/;

export async function workLegacySettings(key, request, read, environment) {
    const path = 'webwikinger-shopware/v1/connections/' + encodeURIComponent(key) + '/legacy-settings/';
    const workerKey = randomUUID().replaceAll('-', '');
    const { job } = await request(path + 'claim', { workerKey });
    if (job === null) return null;
    if (job?.connectionKey !== key || job.status !== 'running' || !hash.test(job.id ?? '') || !hash.test(job.baseRevision ?? '')
        || !Number.isSafeInteger(job.legacyConnectionId) || job.legacyConnectionId < 1 || !['preview', 'apply'].includes(job.action)) {
        throw new Error('legacy_settings_job_invalid');
    }
    let result;
    try {
        const review = job.action === 'apply' ? { reviewId: job.report?.reviewId, ids: job.ids } : undefined;
        const value = await reviewLegacySettings(job.baseRevision, job.legacyConnectionId, read, environment, review, job.scan ?? undefined);
        result = job.action === 'preview' ? { report: value } : { draftRevision: value.draftRevision, reviewId: value.reviewId };
    } catch (error) {
        result = { error: code.test(error.message ?? '') ? error.message : 'legacy_settings_review_failed' };
    }
    let reply;
    try {
        reply = await request(path + 'finish', { jobId: job.id, workerKey, ...result });
    } catch (error) {
        if (!['legacy_settings_request_invalid', 'legacy_settings_report_invalid', 'legacy_settings_draft_not_confirmed'].includes(error.message)) throw error;
        reply = await request(path + 'finish', { jobId: job.id, workerKey, error: error.message });
    }
    const finished = reply.job;
    if (finished?.id !== job.id || !['reviewed', 'saved', 'failed'].includes(finished.status)) {
        throw new Error('legacy_settings_job_unconfirmed');
    }

    return { id: finished.id, status: finished.status, draftRevision: finished.draftRevision, error: finished.error };
}

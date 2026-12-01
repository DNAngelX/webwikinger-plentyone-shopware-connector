// SPDX-License-Identifier: GPL-3.0-only

import { randomUUID } from 'node:crypto';
import { inspectLegacyOrderInstallation, legacyOrderReviewId, reviewLegacyOrders } from './legacy-orders.mjs';
import { shopwareOrderId } from './order-plan.mjs';

const hash = /^[a-f0-9]{64}$/;
const code = /^[a-zA-Z0-9_:.]{1,140}$/;

export async function workLegacyOrders(key, request, read, environment) {
    const path = 'webwikinger-shopware/v1/connections/' + encodeURIComponent(key) + '/legacy-order-review/';
    const workerKey = randomUUID().replaceAll('-', '');
    const { job } = await request(path + 'claim', { workerKey });
    if (job === null) return null;
    if (job?.connectionKey !== key || job.status !== 'running' || !hash.test(job.id ?? '')
        || !hash.test(job.scope?.revision ?? '') || !hash.test(job.scope.stateVersion ?? '')
        || (!shopwareOrderId.test(job.scope.targetIdentity ?? '') && job.scope.targetIdentity !== '')
        || !shopwareOrderId.test(job.salesChannelId ?? '')
        || !['preview', 'apply'].includes(job.action)) {
        throw new Error('order_legacy_job_invalid');
    }

    const lease = { jobId: job.id, workerKey };
    const verifyLease = async () => {
        const renewed = await request(path + 'renew', lease);
        if (renewed.job?.id !== job.id || renewed.job.status !== 'running') throw new Error('order_legacy_job_lease_changed');
    };
    const gateway = (target, body) => body === undefined ? read(target) : request(target, body);
    let result;
    try {
        let scope = job.scope;
        if (job.action === 'preview' && scope.targetIdentity === '' && scope.status === 'paused') {
            const targetIdentity = await inspectLegacyOrderInstallation(key, job.salesChannelId, scope.revision, read, environment);
            const { job: binding } = await request(path + 'bind', { ...lease, targetIdentity });
            if (binding?.id !== job.id || binding.status !== 'running' || binding.scope?.targetIdentity !== targetIdentity
                || binding.scope.revision !== scope.revision || !hash.test(binding.scope.stateVersion ?? '')) {
                throw new Error('order_legacy_job_unconfirmed');
            }
            scope = binding.scope;
        }
        const ids = job.action === 'apply' ? job.selectedIds : job.orderIds;
        let approval;
        if (job.action === 'apply') {
            const preview = new Map(job.preview.filter(row => row.status !== 'blocked').map(row => [row.orderId, row]));
            if (job.scope.status !== 'paused' || ids.some(id => !preview.has(id))) {
                throw new Error('order_legacy_selection_unverified');
            }
            approval = legacyOrderReviewId(key, scope, job.salesChannelId, ids.map(id => preview.get(id)));
        }
        const report = await reviewLegacyOrders(key, job.salesChannelId, ids, gateway, environment, approval,
            { stateVersion: scope.stateVersion, beforeWrite: verifyLease });
        result = { entries: report.entries };
    } catch (error) {
        result = { error: code.test(error.message ?? '') ? error.message : 'order_legacy_review_failed' };
    }
    let reply;
    try {
        reply = await request(path + 'finish', { ...lease, ...result });
    } catch (error) {
        if (!['order_legacy_job_result_invalid', 'order_legacy_connection_unverified'].includes(error.message)) throw error;
        reply = await request(path + 'finish', { ...lease, error: error.message });
    }
    const finished = reply.job;
    if (finished?.id !== job.id || !['reviewed', 'applied', 'partial', 'failed'].includes(finished.status)) {
        throw new Error('order_legacy_job_unconfirmed');
    }

    return { id: finished.id, status: finished.status, error: finished.error };
}

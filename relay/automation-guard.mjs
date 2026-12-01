// SPDX-License-Identifier: GPL-3.0-only

const idPattern = /^[a-f0-9]{64}$/;
const workerPattern = /^[a-f0-9]{32}$/;

export function automationGuard(request, prefix, connectionKey, revision, job, environment = process.env) {
    const id = environment.PLENTY_AUTOMATION_ID;
    const workerKey = environment.PLENTY_AUTOMATION_WORKER;
    if (id === undefined && workerKey === undefined) return null;
    if (!idPattern.test(id ?? '') || !workerPattern.test(workerKey ?? '')) {
        throw new Error('automation_worker_invalid');
    }

    return async () => {
        const path = prefix + 'connections/' + encodeURIComponent(connectionKey) + '/automation/renew';
        const response = await request(path, { id, workerKey });
        const claim = response?.claim;
        if (claim?.id !== id || claim.revision !== revision || claim.job !== job) {
            throw new Error('automation_lease_lost');
        }
    };
}

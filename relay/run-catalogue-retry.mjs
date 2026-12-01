// SPDX-License-Identifier: GPL-3.0-only

import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { plentyAccessToken } from './plenty-session.mjs';

const hash = /^[a-f0-9]{64}$/;
const safeCode = /^[a-zA-Z0-9_:.]{1,140}$/;
const jobs = { catalogue: null, 'price-stock': '--price-stock', images: '--images-only' };
const run = promisify(execFile);
const runner = fileURLToPath(new URL('./run-plan.mjs', import.meta.url));

function code(error) {
    const message = error instanceof Error ? error.message : '';
    return safeCode.test(message) ? message : 'catalogue_retry_interrupted';
}

async function apply(retry, token, leaseKey) {
    const args = [runner, retry.revision, '--apply', '--record-run', '--require-active',
        '--retry-id=' + retry.id, '--variations=' + retry.variationIds.join(',')];
    if (jobs[retry.job]) args.push(jobs[retry.job]);
    const env = { ...process.env, PLENTY_CONNECTOR_TOKEN: token, PLENTY_CATALOGUE_RETRY_LEASE: leaseKey };
    delete env.PLENTY_CONNECTOR_PASSWORD;
    delete env.PLENTY_CONNECTOR_USERNAME;
    let result;
    try {
        result = await run(process.execPath, args, { env, maxBuffer: 2_000_000 });
    } catch (error) {
        result = error;
    }
    if (!result.stdout?.trim()) {
        const stderr = result.stderr?.trim() ?? '';
        return { interruption: safeCode.test(stderr) ? stderr : 'catalogue_retry_no_response', outcomes: [] };
    }
    const response = JSON.parse(result.stdout);
    if (!Array.isArray(response.outcomes) || response.outcomes.length !== retry.variationIds.length) {
        throw new Error('catalogue_retry_result_invalid');
    }
    const runId = hash.test(response.runId ?? '') ? response.runId : null;
    const interruption = response.diagnostics?.failed ? 'catalogue_diagnostic_reporting_failed'
        : response.imageQueue?.failed ? 'image_queue_reporting_failed' : runId === null ? 'catalogue_retry_report_unavailable' : null;
    return { runId, interruption, outcomes: response.outcomes };
}

try {
    const origin = new URL(process.env.PLENTY_CONNECTOR_URL ?? '');
    const connectionKey = process.env.SHOPWARE_CONNECTOR_CONNECTION_KEY;
    if (process.argv.slice(2).join(' ') !== '--apply' || origin.protocol !== 'https:' || origin.username
        || origin.password || origin.search || origin.hash || origin.pathname !== '/'
        || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(connectionKey ?? '')) {
        throw new Error('invalid_catalogue_retry_configuration');
    }
    const token = await plentyAccessToken(origin);
    const queue = new URL('/rest/webwikinger-shopware/v1/connections/' + encodeURIComponent(connectionKey) + '/catalogue-retries/', origin);
    const request = async (path, body) => {
        for (let attempt = 0; attempt < 3; attempt++) {
            try {
                const response = await fetch(new URL(path, queue), {
                    method: 'POST', headers: { Accept: 'application/json', 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
                    body: JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(20000),
                });
                const result = await response.json().catch(() => null);
                if (response.ok && result) return result;
                const reason = safeCode.test(result?.error ?? '') ? result.error : 'plenty_http_' + response.status;
                if (![502, 503, 504].includes(response.status) && reason !== 'retry_update_in_progress') {
                    throw new Error(reason);
                }
                if (attempt === 2) throw new Error(reason);
            } catch (error) {
                if (attempt === 2 || (safeCode.test(error.message) && !/^plenty_http_50[234]$|^retry_update_in_progress$/.test(error.message))) {
                    throw error;
                }
            }
            await new Promise(resolve => setTimeout(resolve, 750 * (attempt + 1)));
        }
    };

    const leaseKey = randomUUID().replaceAll('-', '');
    const { retry } = await request('claim', { leaseKey });
    if (retry === null) {
        console.log(JSON.stringify({ connectionKey, retry: null }));
    } else {
        if (!hash.test(retry?.id ?? '') || !hash.test(retry.revision ?? '') || retry.connectionKey !== connectionKey
            || retry.status !== 'running' || !Object.hasOwn(jobs, retry.job) || !Array.isArray(retry.variationIds)
            || retry.variationIds.length === 0 || retry.variationIds.length > 25
            || retry.variationIds.some(id => !Number.isSafeInteger(id) || id < 1)) {
            throw new Error('catalogue_retry_claim_invalid');
        }
        let report;
        try {
            report = await apply(retry, token, leaseKey);
        } catch (error) {
            report = { interruption: code(error), outcomes: [] };
        }
        const finished = await request(retry.id + '/finish', { leaseKey, ...report });
        if (finished.id !== retry.id || !['succeeded', 'partial', 'failed', 'interrupted'].includes(finished.status)) {
            throw new Error('catalogue_retry_result_invalid');
        }
        console.log(JSON.stringify(finished));
        if (finished.status !== 'succeeded') process.exitCode = 1;
    }
} catch (error) {
    process.stderr.write(code(error) + '\n');
    process.exitCode = 1;
}

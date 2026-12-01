// SPDX-License-Identifier: GPL-3.0-only

import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { plentyAccessToken, plentyApi } from './plenty-session.mjs';
import { automationGuard } from './automation-guard.mjs';
import { workLegacySettings } from './legacy-settings-job.mjs';
import { workLegacyProducts } from './legacy-product-job.mjs';
import { workLegacyOrders } from './legacy-order-job.mjs';

const execute = promisify(execFile);
const hash = /^[a-f0-9]{64}$/;
const code = /^[a-zA-Z0-9_:.]{1,140}$/;
const modes = { catalogue: '--products-only', 'price-stock': '--price-stock', images: '--images-only' };
const independentWorkers = { 'reference-data': './run-reference-data.mjs', translations: './run-translations.mjs' };
const outcomes = ['completed', 'no_work', 'partial', 'failed', 'interrupted'];
const prefix = 'webwikinger-shopware/v1/';
const orderFailureLimit = 25;

function message(error) {
    return error instanceof Error && code.test(error.message) ? error.message : 'automation_worker_failed';
}

async function child(filename, args, env) {
    const script = fileURLToPath(new URL(filename, import.meta.url));
    const result = await execute(process.execPath, [script, ...args], { env, maxBuffer: 8_000_000 }).catch(error => error);
    if (!result.stdout?.trim()) {
        const stderr = result.stderr?.trim() ?? '';
        throw new Error(code.test(stderr) ? stderr : 'automation_worker_no_response');
    }

    try {
        return JSON.parse(result.stdout);
    } catch {
        throw new Error('automation_worker_output_invalid');
    }
}

async function runOrderJob(claim, key, request, guard, env) {
    const path = prefix + 'setup/drafts/' + claim.revision;
    const draft = await request(path);
    const configuration = draft.configuration;
    if (draft.revision !== claim.revision || configuration?.connectionKey !== key || configuration.jobs.orders !== true) {
        throw new Error('released_job_disabled');
    }
    const channels = [...new Set(configuration.channelAssignments.map(row => row.shopwareSalesChannelId))];
    if (channels.length === 0 || channels.some(id => !/^[a-f0-9]{32}$/.test(id))) {
        throw new Error('order_channel_not_configured');
    }
    const counts = { scanned: 0, valid: 0, confirmed: 0, failed: 0, skipped: 0, imagesWaiting: 0, imagesConfirmed: 0, imagesFailed: 0 };
    const orderFailures = [];
    let interruption = null;
    try {
        for (const channel of channels) {
            await guard();
            const result = await child('./order-import.mjs', [claim.revision, channel, '--apply'], env);
            if (result.revision !== claim.revision || result.channel !== channel || !Array.isArray(result.entries)
                || result.entries.some(row => !['confirmed', 'blocked'].includes(row.status)
                    || !/^[a-f0-9]{32}$/.test(row.orderId ?? '') || (row.status === 'blocked' && !code.test(row.issue ?? ''))
                    || (row.superseded !== undefined && (row.status !== 'confirmed' || row.superseded !== true)))) {
                throw new Error('automation_order_result_invalid');
            }
            const blocked = result.entries.filter(row => row.status === 'blocked');
            const superseded = result.entries.filter(row => row.superseded === true).length;
            counts.scanned += result.entries.length;
            counts.valid += result.entries.length - superseded;
            counts.confirmed += result.entries.length - superseded - blocked.length;
            counts.failed += blocked.length;
            counts.skipped += superseded;
            for (const { orderId, issue } of blocked.slice(0, orderFailureLimit - orderFailures.length)) {
                orderFailures.push({ orderId, code: issue });
            }
        }
    } catch (error) {
        interruption = message(error);
    }
    return request(path + '/runs', {
        job: 'orders', runKey: claim.id.slice(0, 32), automationId: claim.id, counts, interruption,
        orderFailures,
        startedAt: claim.startedAt, finishedAt: Math.floor(Date.now() / 1000),
    });
}

async function completeJob(claim, key, request, env) {
    const guard = automationGuard(request, prefix, key, claim.revision, claim.job, env);
    await guard();
    if (claim.job === 'catalogue-retry') {
        const retry = await child('./run-catalogue-retry.mjs', ['--apply'], env);
        if (retry.retry === null) return { status: 'no_work', runId: null, error: null, confirmed: 0 };
        const status = retry.status === 'succeeded' ? 'completed' : retry.status;
        if (!outcomes.includes(status)) throw new Error('automation_retry_result_invalid');
        return {
            status, runId: retry.result.runId ?? null, error: retry.result.interruption ?? null,
            confirmed: retry.result.outcomes.filter(row => row.status === 'confirmed').length,
        };
    }

    const report = claim.job === 'orders' ? await runOrderJob(claim, key, request, guard, env)
        : Object.hasOwn(independentWorkers, claim.job) ? await child(independentWorkers[claim.job], ['--apply'], env)
            : await child('./run-released.mjs', ['--apply', modes[claim.job]], env);
    const expectedJob = claim.job === 'catalogue' ? undefined : claim.job;
    if (!outcomes.includes(report.status) || !hash.test(report.runId ?? '') || report.job !== expectedJob
        || report.automationId !== claim.id || !report.counts) {
        throw new Error('automation_report_unavailable');
    }
    const confirmed = claim.job === 'images' ? report.counts.imagesConfirmed + (report.counts.imagesDetached ?? 0)
        : report.counts.confirmed;
    return { status: report.status, runId: report.runId, error: report.interruption ?? null, confirmed };
}

try {
    const origin = new URL(process.env.PLENTY_CONNECTOR_URL ?? '');
    const key = process.env.SHOPWARE_CONNECTOR_CONNECTION_KEY;
    if (process.argv.slice(2).join(' ') !== '--apply' || origin.protocol !== 'https:' || origin.username || origin.password
        || origin.search || origin.hash || origin.pathname !== '/' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(key ?? '')) {
        throw new Error('automation_configuration_invalid');
    }
    const token = await plentyAccessToken(origin);
    const rest = new URL('/rest/', origin);
    const request = async (path, body) => {
        const headers = { Accept: 'application/json', Authorization: 'Bearer ' + token };
        if (body !== undefined) headers['Content-Type'] = 'application/json';
        for (let attempt = 0; ; attempt++) {
            const response = await fetch(new URL(path, rest), {
                headers, redirect: 'error', signal: AbortSignal.timeout(20000),
                ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }),
            }).catch(() => null);
            const result = await response?.json().catch(() => null);
            if (response?.ok && result != null) return result;
            const error = code.test(result?.error ?? '') ? result.error
                : response ? 'plenty_http_' + response.status : 'automation_plenty_network_error';
            const transient = response === null || [502, 503, 504].includes(response.status)
                || ['automation_update_in_progress', 'connection_update_in_progress'].includes(error);
            if (attempt === 2 || !transient) {
                throw new Error(error);
            }
            await new Promise(resolve => setTimeout(resolve, 750 * (attempt + 1)));
        }
    };
    const health = await request(prefix + 'health');
    const read = plentyApi(origin, token);
    const migrations = [
        ['legacy.settings-jobs', 'legacySettings', workLegacySettings],
        ['legacy.product-jobs', 'legacyProducts', workLegacyProducts],
        ['legacy.order-jobs', 'legacyOrders', workLegacyOrders],
    ];
    let migration = null;
    for (const [operation, label, work] of migrations) {
        if (!health.operations?.includes(operation)) continue;
        migration = await work(key, request, read, process.env);
        if (migration === null) continue;
        console.log(JSON.stringify({ connectionKey: key, [label]: migration }));
        if (['failed', 'partial'].includes(migration.status)) process.exitCode = 1;
        break;
    }
    if (migration === null) {
        const automation = prefix + 'connections/' + encodeURIComponent(key) + '/automation/';
        const workerKey = randomUUID().replaceAll('-', '');
        const orderWrites = process.env.PLENTY_SCHEDULE_ORDER_WRITES === '1' && Boolean(process.env.PLENTY_ORDER_JOURNAL);
        const { claim } = await request(automation + 'claim', { workerKey, orderWrites });
        if (claim === null) {
            console.log(JSON.stringify({ connectionKey: key, claim: null }));
        } else {
            if (!hash.test(claim?.id ?? '') || !hash.test(claim.revision ?? '') || !Number.isInteger(claim.startedAt)
                || (!Object.hasOwn(modes, claim.job) && !Object.hasOwn(independentWorkers, claim.job) && !['orders', 'catalogue-retry'].includes(claim.job))
                || (claim.job === 'orders' && !orderWrites)) {
                throw new Error('automation_claim_invalid');
            }
            const env = { ...process.env, PLENTY_CONNECTOR_TOKEN: token, PLENTY_AUTOMATION_ID: claim.id, PLENTY_AUTOMATION_WORKER: workerKey };
            delete env.PLENTY_CONNECTOR_PASSWORD;
            delete env.PLENTY_CONNECTOR_USERNAME;

            let result;
            try {
                result = await completeJob(claim, key, request, env);
            } catch (error) {
                result = { status: 'interrupted', runId: null, error: message(error), confirmed: 0 };
            }
            const { attempt } = await request(automation + 'finish', { id: claim.id, workerKey, ...result });
            if (attempt?.id !== claim.id) throw new Error('automation_result_unavailable');
            console.log(JSON.stringify({ connectionKey: key, ...attempt }));
            if (!['completed', 'no_work'].includes(attempt.status)) process.exitCode = 1;
        }
    }
} catch (error) {
    process.stderr.write(message(error) + '\n');
    process.exitCode = 1;
}

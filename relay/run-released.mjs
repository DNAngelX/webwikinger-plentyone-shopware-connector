// SPDX-License-Identifier: GPL-3.0-only

import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { plentyAccessToken } from './plenty-session.mjs';

const keyPattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;
const revisionPattern = /^[0-9a-f]{64}$/;
const [action, ...extra] = process.argv.slice(2);
const priceStock = extra.length === 1 && extra[0] === '--price-stock';
const imagesOnly = extra.length === 1 && extra[0] === '--images-only';
const productsOnly = extra.length === 1 && extra[0] === '--products-only';
const job = priceStock ? 'price-stock' : imagesOnly ? 'images' : null;
if (action !== '--apply' || (extra.length > 0 && !job && !productsOnly)) {
    process.stderr.write('Usage: node relay/run-released.mjs --apply [--products-only | --price-stock | --images-only]\n');
    process.exit(2);
}

const connectionKey = process.env.SHOPWARE_CONNECTOR_CONNECTION_KEY;
const runner = fileURLToPath(new URL('./run-plan.mjs', import.meta.url));

function safeError(error) {
    return error instanceof Error && /^[a-zA-Z0-9_:.]{1,140}$/.test(error.message)
        ? error.message : 'released_run_failed';
}

function runPage(revision, page, withImages, token, runKey) {
    const args = [runner, revision, '--apply', '--require-active', '--page=' + page, '--diagnostic-run=' + runKey];
    if (priceStock) args.push('--price-stock');
    else if (imagesOnly) args.push('--images-only');
    else if (withImages) args.push('--images');
    return new Promise((resolve, reject) => {
        const env = { ...process.env, PLENTY_CONNECTOR_TOKEN: token };
        delete env.PLENTY_CONNECTOR_PASSWORD;
        delete env.PLENTY_CONNECTOR_USERNAME;
        execFile(process.execPath, args, { env, maxBuffer: 2_000_000 }, (_error, stdout, stderr) => {
            if (stdout.trim() === '') {
                const code = stderr.trim();
                reject(new Error(/^[a-zA-Z0-9_:.]{1,140}$/.test(code) ? code : 'batch_did_not_return_results'));
                return;
            }
            try {
                const result = JSON.parse(stdout);
                if (result.page !== page || !revisionPattern.test(result.pageFingerprint ?? '')
                    || (job && result.job !== job)
                    || (result.nextPage !== null && result.nextPage !== page + 1)) {
                    throw new Error('invalid_catalogue_batch');
                }
                resolve(result);
            } catch (exception) {
                reject(exception);
            }
        });
    });
}

try {
    const origin = new URL(process.env.PLENTY_CONNECTOR_URL ?? '');
    if (origin.protocol !== 'https:' || origin.username || origin.password || origin.search || origin.hash
        || origin.pathname !== '/' || !keyPattern.test(connectionKey ?? '')) {
        throw new Error('invalid_released_run_configuration');
    }
    const token = await plentyAccessToken(origin);
    const api = new URL('/rest/webwikinger-shopware/v1/', origin);
    const request = async (path, body) => {
        const headers = { Accept: 'application/json', Authorization: 'Bearer ' + token };
        if (body) headers['Content-Type'] = 'application/json';
        const response = await fetch(new URL(path, api), {
            headers, redirect: 'error', signal: AbortSignal.timeout(20000),
            ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
        });
        if (!response.ok) throw new Error('plenty_http_' + response.status);
        return response.json();
    };

    const state = await request('connections/' + encodeURIComponent(connectionKey) + '/state');
    if (state.status !== 'active') {
        console.log(JSON.stringify({ connectionKey, state: state.status, applied: false }));
    } else {
        const revision = state.revision;
        if (!revisionPattern.test(revision)) throw new Error('invalid_released_revision');
        const draftPath = 'setup/drafts/' + revision;
        const draft = await request(draftPath);
        const jobs = draft.configuration?.jobs;
        const enabled = priceStock ? jobs?.stocks || jobs?.prices : imagesOnly ? jobs?.images : jobs?.products;
        if (draft.configuration?.connectionKey !== connectionKey || !enabled) {
            throw new Error('released_job_disabled');
        }

        const startedAt = Math.floor(Date.now() / 1000);
        const runKey = randomUUID().replaceAll('-', '');
        const seen = new Set();
        const counts = { scanned: 0, valid: 0, skipped: 0, confirmed: 0, failed: 0, imagesWaiting: 0, imagesConfirmed: 0, imagesFailed: 0 };
        if (priceStock) counts.unchanged = 0;
        let page = 1;
        let pages = 0;
        let interruption = null;
        try {
            while (page !== null) {
                const batch = await runPage(revision, page, !productsOnly && jobs.images === true, token, runKey);
                if (batch.scanned > 0 && seen.has(batch.pageFingerprint)) throw new Error('catalogue_page_repeated');
                seen.add(batch.pageFingerprint);
                if (batch.scanned > 0) pages++;
                counts.scanned += batch.scanned;
                counts.valid += batch.valid;
                counts.skipped += batch.skipped ?? 0;
                counts.confirmed += batch.confirmed.length;
                counts.failed += batch.failed.length;
                counts.imagesWaiting += batch.images?.waitingForProduct ?? 0;
                counts.imagesConfirmed += batch.images?.confirmed ?? 0;
                counts.imagesFailed += batch.images?.failed.length ?? 0;
                if (batch.images?.detached) counts.imagesDetached = (counts.imagesDetached ?? 0) + batch.images.detached;
                if (priceStock) counts.unchanged += batch.unchanged;
                if (batch.diagnostics?.failed) throw new Error('catalogue_diagnostic_reporting_failed');
                page = batch.nextPage;
            }
        } catch (error) {
            interruption = safeError(error);
        }

        const report = { runKey, startedAt, finishedAt: Math.floor(Date.now() / 1000), counts, interruption,
            ...(job ? { job } : {}), ...(process.env.PLENTY_AUTOMATION_ID ? { automationId: process.env.PLENTY_AUTOMATION_ID } : {}) };
        let stored;
        try {
            stored = await request(draftPath + '/runs', report);
            if (job && stored.job !== job) throw new Error('invalid_run_report');
        } catch (error) {
            console.log(JSON.stringify({ connectionKey, revision, pages, ...report, reporting: safeError(error) }));
            throw error;
        }
        console.log(JSON.stringify({ connectionKey, revision, pages, ...stored }));
        if (interruption || !['completed', 'no_work'].includes(stored.status)) process.exitCode = 1;
    }
} catch (error) {
    process.stderr.write(safeError(error) + '\n');
    process.exitCode = 1;
}

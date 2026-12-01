// SPDX-License-Identifier: GPL-3.0-only

import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const keyPattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;
const revisionPattern = /^[0-9a-f]{64}$/;
const [action, ...extra] = process.argv.slice(2);
if (action !== '--apply' || extra.length > 0) {
    process.stderr.write('Usage: node relay/run-released.mjs --apply\n');
    process.exit(2);
}

const connectionKey = process.env.SHOPWARE_CONNECTOR_CONNECTION_KEY;
const runner = fileURLToPath(new URL('./run-plan.mjs', import.meta.url));

function safeError(error) {
    return error instanceof Error && /^[a-zA-Z0-9_:.]{1,140}$/.test(error.message)
        ? error.message : 'released_run_failed';
}

function runPage(revision, page, withImages, token) {
    const args = [runner, revision, '--apply', '--require-active', '--page=' + page];
    if (withImages) args.push('--images');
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

async function plentyAccessToken(origin) {
    if (process.env.PLENTY_CONNECTOR_TOKEN) return process.env.PLENTY_CONNECTOR_TOKEN;
    const username = process.env.PLENTY_CONNECTOR_USERNAME;
    const password = process.env.PLENTY_CONNECTOR_PASSWORD;
    if (!username || !password) throw new Error('missing_plenty_credentials');
    const response = await fetch(new URL('/rest/login', origin), {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(20000),
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password }),
    });
    if (!response.ok) throw new Error('plenty_login_http_' + response.status);
    const token = (await response.json()).access_token;
    if (typeof token !== 'string' || token === '') throw new Error('invalid_plenty_token');
    return token;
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
        if (draft.configuration?.connectionKey !== connectionKey || draft.configuration.jobs.products !== true) {
            throw new Error('released_product_job_disabled');
        }

        const startedAt = Math.floor(Date.now() / 1000);
        const runKey = randomUUID().replaceAll('-', '');
        const seen = new Set();
        const counts = { scanned: 0, valid: 0, skipped: 0, confirmed: 0, failed: 0, imagesWaiting: 0, imagesConfirmed: 0, imagesFailed: 0 };
        let page = 1;
        let pages = 0;
        let interruption = null;
        try {
            while (page !== null) {
                const batch = await runPage(revision, page, draft.configuration.jobs.images === true, token);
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
                page = batch.nextPage;
            }
        } catch (error) {
            interruption = safeError(error);
        }

        const report = { runKey, startedAt, finishedAt: Math.floor(Date.now() / 1000), counts, interruption };
        let stored;
        try {
            stored = await request(draftPath + '/runs', report);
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

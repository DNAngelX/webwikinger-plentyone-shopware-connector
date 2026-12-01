// SPDX-License-Identifier: GPL-3.0-only

import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdtemp, open, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { plentyAccessToken } from './plenty-session.mjs';
import { ShopwareAdmin, shopwareOrigin, shopwareAccessToken, assertShopwareInstallation } from './shopware.mjs';
import { automationGuard } from './automation-guard.mjs';
import { catalogueReadAheadEnabled, validCatalogueRead } from './catalogue-read.mjs';
import { catalogueIssueCounts, catalogueObservations, collectRunIssues, publishObservations } from './catalogue-diagnostics.mjs';
import { applyCrossSelling, catalogueOwnershipScope } from './cross-selling.mjs';

const keyPattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;
const revisionPattern = /^[0-9a-f]{64}$/;
const [action, ...extra] = process.argv.slice(2);
const full = extra.includes('--full');
const priceStock = extra.length === 1 && extra[0] === '--price-stock';
const imagesOnly = extra.length === 1 && extra[0] === '--images-only';
const productsOnly = extra.includes('--products-only') && extra.length === (full ? 2 : 1);
const job = priceStock ? 'price-stock' : imagesOnly ? 'images' : null;
if (action !== '--apply' || (extra.length > 0 && !job && !productsOnly)) {
    process.stderr.write('Usage: node relay/run-released.mjs --apply [--products-only [--full] | --price-stock | --images-only]\n');
    process.exit(2);
}

const connectionKey = process.env.SHOPWARE_CONNECTOR_CONNECTION_KEY;
const runner = fileURLToPath(new URL('./run-plan.mjs', import.meta.url));

function safeError(error) {
    return error instanceof Error && /^[a-zA-Z0-9_:.]{1,140}$/.test(error.message)
        ? error.message : 'released_run_failed';
}

function runPage(revision, page, withImages, token, runKey, crossSelling, catalogueSync, paging, readFingerprint) {
    const args = [runner, revision, '--apply', '--require-active', '--page=' + page, '--diagnostic-run=' + runKey];
    if (priceStock) args.push('--price-stock');
    else if (imagesOnly) args.push('--images-only');
    else if (withImages) args.push('--images');
    if (crossSelling) args.push('--defer-cross-selling');
    if (catalogueSync) args.push('--catalogue-window=' + [
        catalogueSync.catalogueFingerprint, catalogueSync.updatedSince ?? 0, catalogueSync.installationId,
    ].join(':'));
    if (paging) {
        args.push('--prefetch-catalogue');
        if (readFingerprint) args.push('--catalogue-read-fingerprint=' + readFingerprint);
    }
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
                    || (crossSelling && !Array.isArray(result.crossSelling))
                    || (paging && !validCatalogueRead(result.catalogueRead, runKey, readFingerprint))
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

function shopwareTarget(config) {
    const options = { allowPrivateHttp: config.transport === 'lanRelay' };
    const target = shopwareOrigin(process.env.SHOPWARE_CONNECTOR_URL, options);
    if (!(options.allowPrivateHttp && config.shopwareUrl === null) && config.shopwareUrl !== target) {
        throw new Error('unexpected_shopware_target');
    }
    return { target, options };
}

async function catalogueCheckpoint(draft, state, request) {
    const { target, options } = shopwareTarget(draft.configuration);
    const token = await shopwareAccessToken(target, process.env, options);
    const installationId = await new ShopwareAdmin(target, token, options).installationId();
    if (state.targetIdentity && state.targetIdentity !== installationId) throw new Error('shopware_installation_mismatch');
    const checkpoint = await request('setup/drafts/' + draft.revision + '/catalogue-checkpoint?installationId=' + installationId);
    const { catalogueFingerprint, updatedSince, startedAt } = checkpoint;
    if (!revisionPattern.test(catalogueFingerprint ?? '') || !Number.isSafeInteger(startedAt) || startedAt < 1
        || (updatedSince !== null && (!Number.isSafeInteger(updatedSince) || updatedSince < 1 || updatedSince >= startedAt))) {
        throw new Error('invalid_catalogue_checkpoint');
    }
    return { startedAt, catalogueSync: { catalogueFingerprint, installationId, updatedSince: full ? null : updatedSince } };
}

async function finishCrossSelling(path, draft, state, origin, request, runKey, counts, catalogueSync, issues) {
    const { target, options } = shopwareTarget(draft.configuration);
    const prefix = 'connections/' + encodeURIComponent(connectionKey) + '/state';
    const scheduledGuard = automationGuard(request, '', connectionKey, draft.revision, 'catalogue');
    const beforeWrite = async () => {
        if (scheduledGuard) await scheduledGuard();
        const latest = await request(prefix);
        if (latest.status !== 'active' || latest.revision !== draft.revision || latest.stateVersion !== state.stateVersion) {
            throw new Error('connection_revision_not_active');
        }
    };
    let shopwarePromise;
    const shopware = () => shopwarePromise ??= shopwareAccessToken(target, process.env, options).then(async token => {
        const client = new ShopwareAdmin(target, token, options);
        await assertShopwareInstallation(client, catalogueSync?.installationId ?? state.targetIdentity);
        return client;
    });
    const scope = catalogueOwnershipScope(origin, connectionKey);
    const stream = createReadStream(path);
    const lines = createInterface({ input: stream, crlfDelay: Infinity });
    try {
        for await (const line of lines) {
            const { page, plans } = JSON.parse(line);
            const result = await applyCrossSelling(plans, shopware, scope, beforeWrite);
            counts.confirmed += result.confirmed.length;
            counts.failed += result.failed.length;
            const candidates = plans.map(({ id, variationId, productNumber }) =>
                ({ shopwareProductId: id, variationId, productNumber, issues: [] }));
            const entries = catalogueObservations(candidates, result, new Set()).filter(entry => entry.phase === 'product');
            issues.add(catalogueIssueCounts(entries));
            await publishObservations(request, 'setup/drafts/' + draft.revision + '/catalogue-diagnostics', {
                runKey, page, observedAt: Math.floor(Date.now() / 1000), entries, segmentOffset: 50,
            });
        }
    } finally {
        lines.close();
        stream.destroy();
    }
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
        for (let attempt = 0; ; ++attempt) {
            const response = await fetch(new URL(path, api), {
                headers, redirect: 'error', signal: AbortSignal.timeout(20000),
                ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
            });
            if (response.ok) return response.json();
            const transient = [502, 503, 504].includes(response.status)
                || (response.status === 404 && path.includes('/catalogue-checkpoint?'));
            if (!transient || attempt === 3) throw new Error('plenty_http_' + response.status);
            await response.body?.cancel();
            await new Promise(resolve => setTimeout(resolve, 750 * (attempt + 1)));
        }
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

        let startedAt = Math.floor(Date.now() / 1000);
        const runKey = randomUUID().replaceAll('-', '');
        const seen = new Set();
        const counts = { scanned: 0, valid: 0, skipped: 0, confirmed: 0, failed: 0, imagesWaiting: 0, imagesConfirmed: 0, imagesFailed: 0 };
        const issues = collectRunIssues();
        if (priceStock) counts.unchanged = 0;
        let page = 1;
        let pages = 0;
        let interruption = null;
        let imageQueueFailed = false;
        let catalogueSync;
        let paging;
        let readFingerprint;
        const crossSelling = !job && draft.configuration.exportCrossSelling === true;
        let spool;
        let spoolPath;
        let spoolFile;
        try {
            if (await catalogueReadAheadEnabled(request, 'health')) {
                paging = { nativePagesRead: 0, cachedPages: 0 };
            }
            if (productsOnly && draft.configuration.incrementalProducts === true && draft.configuration.activateMainWithActiveVariants !== true) {
                ({ startedAt, catalogueSync } = await catalogueCheckpoint(draft, state, request));
                readFingerprint = catalogueSync.catalogueFingerprint;
            }
            if (crossSelling) {
                spool = await mkdtemp(join(tmpdir(), 'webwikinger-cross-selling-'));
                spoolPath = join(spool, 'plans.ndjson');
                spoolFile = await open(spoolPath, 'w', 0o600);
            }
            while (page !== null) {
                const batch = await runPage(revision, page, !productsOnly && jobs.images === true, token, runKey, crossSelling,
                    catalogueSync, paging, readFingerprint);
                if (paging) {
                    readFingerprint = batch.catalogueRead.fingerprint;
                    paging.nativePagesRead += batch.catalogueRead.nativePagesRead;
                    if (batch.catalogueRead.cacheHit) paging.cachedPages++;
                }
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
                issues.add(batch.issueCounts);
                if (batch.images?.detached) counts.imagesDetached = (counts.imagesDetached ?? 0) + batch.images.detached;
                if (priceStock) counts.unchanged += batch.unchanged;
                if (batch.diagnostics?.failed) throw new Error('catalogue_diagnostic_reporting_failed');
                imageQueueFailed ||= batch.imageQueue?.failed === true;
                if (crossSelling && batch.crossSelling.length) {
                    await spoolFile.writeFile(JSON.stringify({ page, plans: batch.crossSelling }) + '\n');
                }
                page = batch.nextPage;
            }
            if (spoolFile) {
                await spoolFile.close();
                spoolFile = null;
                await finishCrossSelling(spoolPath, draft, state, origin, request, runKey, counts, catalogueSync, issues);
            }
        } catch (error) {
            interruption = safeError(error);
        } finally {
            try {
                await spoolFile?.close();
                if (spool) await rm(spool, { recursive: true, force: true });
            } catch (error) {
                interruption ??= safeError(error);
            }
        }

        if (imageQueueFailed) interruption ??= 'image_queue_reporting_failed';
        const catalogueIssueSummary = issues.report();
        const report = { runKey, startedAt, finishedAt: Math.max(startedAt, Math.floor(Date.now() / 1000)), counts, interruption,
            ...(catalogueIssueSummary ? { catalogueIssueSummary } : {}),
            ...(job ? { job } : {}), ...(catalogueSync ? { catalogueSync } : {}),
            ...(process.env.PLENTY_AUTOMATION_ID ? { automationId: process.env.PLENTY_AUTOMATION_ID } : {}) };
        let stored;
        try {
            stored = await request(draftPath + '/runs', report);
            if ((job && stored.job !== job) || (catalogueSync && Object.entries(catalogueSync)
                .some(([field, value]) => stored.catalogueSync?.[field] !== value))) {
                throw new Error('invalid_run_report');
            }
        } catch (error) {
            console.log(JSON.stringify({ connectionKey, revision, pages, ...report, reporting: safeError(error),
                ...(paging ? { cataloguePaging: paging } : {}) }));
            throw error;
        }
        console.log(JSON.stringify({ connectionKey, revision, pages, ...stored, ...(paging ? { cataloguePaging: paging } : {}) }));
        if (interruption || !['completed', 'no_work'].includes(stored.status)) process.exitCode = 1;
    }
} catch (error) {
    process.stderr.write(safeError(error) + '\n');
    process.exitCode = 1;
}

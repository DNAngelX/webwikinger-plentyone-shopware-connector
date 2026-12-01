// SPDX-License-Identifier: GPL-3.0-only

import { createHash, randomUUID } from 'node:crypto';
import { automationGuard } from './automation-guard.mjs';
import { catalogueReadQuery, validCatalogueRead } from './catalogue-read.mjs';
import { catalogueOwnershipScope } from './cross-selling.mjs';
import { plentyAccessToken } from './plenty-session.mjs';
import { ShopwareAdmin, assertShopwareInstallation, shopwareAccessToken, shopwareOrigin } from './shopware.mjs';

const prefix = 'webwikinger-shopware/v1/';
const keyPattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;
const revisionPattern = /^[a-f0-9]{64}$/;
const targetPattern = /^[a-f0-9]{32}$/;
const codePattern = /^[a-zA-Z0-9_:.]{1,140}$/;
const failureLimit = 25;
const safeError = error => codePattern.test(error?.message ?? '') ? error.message : 'translation_job_failed';

function checkPage(data, page, catalogue, runKey, fingerprint, config) {
    if (data?.page !== page || data.catalogueId !== catalogue.catalogueId || data.shopwareLanguageId !== catalogue.shopwareLanguageId
        || (data.nextPage !== null && (data.nextPage !== page + 1 || page >= 10000)) || !Array.isArray(data.entries)
        || (config.productMappingSetId && config.productMappingSetId !== data.productMappingSetId)
        || (config.exportMainVariationCopies === true && data.mainVariationCopies !== true)
        || !validCatalogueRead(data.catalogueRead, runKey, fingerprint)
        || data.entries.some(row => typeof row?.skipped !== 'boolean' || !Array.isArray(row.issues) || row.issues.some(code => !codePattern.test(code))
            || (row.variationId !== null && (!Number.isSafeInteger(row.variationId) || row.variationId < 1))
            || (!row.skipped && !row.issues.length && (!targetPattern.test(row.productId ?? '') || !Number.isSafeInteger(row.variationId)
                || typeof row.productNumber !== 'string' || Buffer.byteLength(row.productNumber) < 1 || Buffer.byteLength(row.productNumber) > 64
                || !row.fields || typeof row.fields !== 'object'
                || (Array.isArray(row.fields) && (row.fields.length || !row.seoUrl)))))) {
        throw new Error('translation_catalogue_plan_invalid');
    }
}

async function runTranslations(request, key, state, config, draftPath, origin) {
    const statePath = prefix + 'connections/' + encodeURIComponent(key) + '/state';
    const claimed = automationGuard(request, prefix, key, state.revision, 'translations');
    const guard = async () => {
        if (claimed) await claimed();
        const latest = await request(statePath);
        if (latest.status !== 'active' || latest.revision !== state.revision || latest.stateVersion !== state.stateVersion) {
            throw new Error('connection_revision_not_active');
        }
    };
    const runKey = randomUUID().replaceAll('-', '');
    const startedAt = Math.floor(Date.now() / 1000);
    const counts = { scanned: 0, valid: 0, confirmed: 0, failed: 0, skipped: 0, unchanged: 0, imagesWaiting: 0, imagesConfirmed: 0, imagesFailed: 0 };
    const translationFailures = [];
    const assignedChannels = new Set((config.channelAssignments ?? []).map(row => row.shopwareSalesChannelId));
    const scope = catalogueOwnershipScope(origin, key);
    const paging = { nativePagesRead: 0, cachedPages: 0 };
    let interruption = null;
    const record = (catalogue, row, code) => {
        if (translationFailures.length < failureLimit) {
            translationFailures.push({ shopwareLanguageId: catalogue.shopwareLanguageId, variationId: row.variationId, code });
        }
    };
    try {
        const options = { allowPrivateHttp: config.transport === 'lanRelay' };
        const target = shopwareOrigin(process.env.SHOPWARE_CONNECTOR_URL, options);
        if (config.shopwareUrl === null ? !options.allowPrivateHttp : config.shopwareUrl !== target) throw new Error('unexpected_shopware_target');
        const shopware = new ShopwareAdmin(target, await shopwareAccessToken(target, process.env, options), options);
        await guard();
        await assertShopwareInstallation(shopware, state.targetIdentity);
        if ((await shopware.missingReferences('language', config.translationCatalogues.map(catalogue => catalogue.shopwareLanguageId))).length) {
            throw new Error('translation_language_missing');
        }
        for (const catalogue of config.translationCatalogues) {
            const seenPages = new Set();
            const seenProducts = new Set();
            let page = 1;
            let fingerprint;
            while (page !== null) {
                await guard();
                const query = new URLSearchParams({ page: String(page), shopwareLanguageId: catalogue.shopwareLanguageId });
                catalogueReadQuery(query, runKey, fingerprint);
                if (process.env.PLENTY_CATALOGUE_READ_AHEAD === '0') query.set('readAhead', '0');
                const data = await request(draftPath + '/translation-preview?' + query);
                checkPage(data, page, catalogue, runKey, fingerprint, config);
                fingerprint = data.catalogueRead.fingerprint;
                paging.nativePagesRead += data.catalogueRead.nativePagesRead;
                if (data.catalogueRead.cacheHit) paging.cachedPages++;
                const pageKey = createHash('sha256').update(JSON.stringify(data.entries.map(row => [row.variationId, row.productId]))).digest('hex');
                if (data.entries.length && seenPages.has(pageKey)) throw new Error('catalogue_page_repeated');
                seenPages.add(pageKey);
                for (const row of data.entries) {
                    counts.scanned++;
                    if (row.issues.length) {
                        record(catalogue, row, row.issues[0]);
                    } else if (row.skipped) {
                        counts.skipped++;
                    } else if (seenProducts.has(row.productId) || (row.mainVariationCopy && seenProducts.has(row.mainVariationCopy.id))) {
                        record(catalogue, row, 'duplicate_translation_product');
                    } else {
                        seenProducts.add(row.productId);
                        if (row.mainVariationCopy) seenProducts.add(row.mainVariationCopy.id);
                        counts.valid++;
                        try {
                            const target = { productId: row.productId, productNumber: row.productNumber, languageId: catalogue.shopwareLanguageId };
                            const copy = row.mainVariationCopy;
                            if (copy) await shopware.verifyMainVariationCopy({ id: row.productId, productNumber: row.productNumber }, copy);
                            const hasText = Object.keys(row.fields).length > 0;
                            const textChanged = hasText && await shopware.syncProductTranslation({ ...target, fields: row.fields }, guard);
                            const copyChanged = copy && hasText && await shopware.syncProductTranslation({ ...target, productId: copy.id,
                                productNumber: copy.productNumber, fields: row.fields }, guard);
                            const seoChanged = row.seoUrl !== undefined && await shopware.syncProductSeo({ ...target, scope }, row.seoUrl, assignedChannels, guard);
                            counts.confirmed++;
                            if (!textChanged && !copyChanged && !seoChanged) counts.unchanged++;
                        } catch (error) {
                            counts.failed++;
                            const code = safeError(error);
                            record(catalogue, row, code);
                            if (/^(connection_revision_|automation_)/.test(code)) throw error;
                        }
                    }
                }
                page = data.nextPage;
            }
        }
    } catch (error) {
        interruption = safeError(error);
    }
    const stored = await request(draftPath + '/runs', { job: 'translations', runKey, startedAt,
        finishedAt: Math.max(startedAt, Math.floor(Date.now() / 1000)), counts, translationFailures, interruption,
        ...(process.env.PLENTY_AUTOMATION_ID ? { automationId: process.env.PLENTY_AUTOMATION_ID } : {}) });
    if (stored.job !== 'translations' || !revisionPattern.test(stored.runId ?? '')) throw new Error('automation_report_unavailable');
    console.log(JSON.stringify({ connectionKey: key, revision: state.revision, ...stored, cataloguePaging: paging }));
    if (!['completed', 'no_work'].includes(stored.status)) process.exitCode = 1;
}

try {
    const origin = new URL(process.env.PLENTY_CONNECTOR_URL ?? '');
    const key = process.env.SHOPWARE_CONNECTOR_CONNECTION_KEY;
    if (process.argv.slice(2).join(' ') !== '--apply' || origin.protocol !== 'https:' || origin.username || origin.password
        || origin.pathname !== '/' || origin.search || origin.hash || !keyPattern.test(key ?? '')) throw new Error('translation_job_configuration_invalid');
    const token = await plentyAccessToken(origin);
    const request = async (path, body) => {
        const headers = { Accept: 'application/json', Authorization: 'Bearer ' + token };
        if (body !== undefined) headers['Content-Type'] = 'application/json';
        const response = await fetch(new URL('/rest/' + path, origin), { headers, redirect: 'error', signal: AbortSignal.timeout(20000),
            ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }) });
        if (!response.ok) {
            const error = (await response.json().catch(() => null))?.error;
            throw new Error(codePattern.test(error ?? '') ? error : 'plenty_http_' + response.status);
        }
        return response.json();
    };
    const state = await request(prefix + 'connections/' + encodeURIComponent(key) + '/state');
    if (state.status !== 'active') {
        console.log(JSON.stringify({ connectionKey: key, state: state.status, applied: false }));
    } else {
        if (!revisionPattern.test(state.revision ?? '') || state.connectionKey !== key) throw new Error('translation_job_configuration_invalid');
        const draftPath = prefix + 'setup/drafts/' + state.revision;
        const { revision, configuration } = await request(draftPath);
        if (revision !== state.revision || configuration?.connectionKey !== key || !Array.isArray(configuration.translationCatalogues)
            || !configuration.translationCatalogues.length || configuration.translationCatalogues.some(row =>
                !targetPattern.test(row?.shopwareLanguageId ?? '') || !keyPattern.test(row?.catalogueId ?? ''))) throw new Error('translation_job_disabled');
        await runTranslations(request, key, state, configuration, draftPath, origin.origin);
    }
} catch (error) {
    process.stderr.write(safeError(error) + '\n');
    process.exitCode = 1;
}

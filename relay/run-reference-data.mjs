// SPDX-License-Identifier: GPL-3.0-only

import { randomUUID } from 'node:crypto';
import { automationGuard } from './automation-guard.mjs';
import { catalogueReadAheadEnabled, catalogueReadQuery, validCatalogueRead } from './catalogue-read.mjs';
import { syncCategoryImage } from './category-image.mjs';
import { CategoryOrderPlans } from './category-order.mjs';
import { catalogueOwnershipScope } from './cross-selling.mjs';
import { syncManufacturerLogo } from './manufacturer-logo.mjs';
import { plentyAccessToken } from './plenty-session.mjs';
import { manufacturerLogoFolder, referenceCategoryCustomFieldsMissing, referenceCategoryImagesMissing, referenceCategoryOrderMissing, referenceDataPlans,
    referenceLayoutMissing, referenceManufacturerContactsMissing, referenceManufacturerLogosMissing } from './reference-data.mjs';
import { ShopwareAdmin, assertShopwareInstallation, shopwareAccessToken, shopwareOrigin } from './shopware.mjs';

const prefix = 'webwikinger-shopware/v1/';
const failureLimit = 25;
const safeError = error => /^[a-zA-Z0-9_:.]{1,140}$/.test(error?.message ?? '') ? error.message : 'reference_job_failed';

async function runReferences(request, origin, key, state, config, draftPath) {
    const statePath = prefix + 'connections/' + encodeURIComponent(key) + '/state';
    const claim = automationGuard(request, prefix, key, state.revision, 'reference-data');
    const guard = async () => {
        if (claim) await claim();
        const latest = await request(statePath);
        if (latest.status !== 'active' || latest.revision !== state.revision || latest.stateVersion !== state.stateVersion) {
            throw new Error('connection_revision_not_active');
        }
    };
    const options = { allowPrivateHttp: config.transport === 'lanRelay' };
    const target = shopwareOrigin(process.env.SHOPWARE_CONNECTOR_URL, options);
    if (config.shopwareUrl === null ? !options.allowPrivateHttp : config.shopwareUrl !== target) {
        throw new Error('unexpected_shopware_target');
    }
    const scope = catalogueOwnershipScope(origin.origin, key);
    const logoFolder = manufacturerLogoFolder(config);
    const counts = { scanned: 0, valid: 0, confirmed: 0, failed: 0, imagesWaiting: 0, imagesConfirmed: 0, imagesFailed: 0 };
    const referenceFailures = [];
    const failedCategories = new Set();
    const seen = new Map();
    const ordering = config.exportCategoryOrder ? new CategoryOrderPlans() : null;
    const recordFailure = (plan, code, wasConfirmed = false) => {
        if (plan.kind === 'category') {
            if (failedCategories.has(plan.shopwareId)) return;
            failedCategories.add(plan.shopwareId);
        }
        counts.failed++;
        if (wasConfirmed) counts.confirmed--;
        if (referenceFailures.length < failureLimit) referenceFailures.push({ kind: plan.kind, plentyId: plan.plentyId, code });
    };
    const startedAt = Math.floor(Date.now() / 1000);
    const runKey = randomUUID().replaceAll('-', '');
    let interruption = null;
    let page = 1;
    let client;
    let paging;
    let readFingerprint;
    try {
        if (await catalogueReadAheadEnabled(request, prefix + 'health')) {
            paging = { nativePagesRead: 0, cachedPages: 0 };
        }
        while (page !== null) {
            await guard();
            const query = new URLSearchParams({ page: String(page) });
            if (paging) catalogueReadQuery(query, runKey, readFingerprint);
            let preview;
            for (let attempt = 0; ; attempt++) {
                preview = await request(draftPath + '/reference-data-preview?' + query);
                const imagesMissing = referenceCategoryImagesMissing(preview, config);
                const orderMissing = referenceCategoryOrderMissing(preview, config);
                const categoryFieldsMissing = referenceCategoryCustomFieldsMissing(preview, config);
                const manufacturerContactsMissing = referenceManufacturerContactsMissing(preview, config);
                const manufacturerLogosMissing = referenceManufacturerLogosMissing(preview, config);
                const mappingMissing = config.productMappingSetId && preview.productMappingSetId !== config.productMappingSetId;
                const readMissing = paging && !validCatalogueRead(preview.catalogueRead, runKey, readFingerprint);
                if (!imagesMissing && !orderMissing && !categoryFieldsMissing && !manufacturerContactsMissing && !manufacturerLogosMissing
                    && !mappingMissing && !readMissing && !referenceLayoutMissing(preview, config)) break;
                if (attempt === 2) {
                    if (readMissing) throw new Error('catalogue_read_unavailable');
                    if (mappingMissing) throw new Error('catalogue_product_mapping_set_unavailable');
                    if (imagesMissing) throw new Error('category_image_source_unavailable');
                    if (orderMissing) throw new Error('catalogue_category_order_source_unavailable');
                    if (categoryFieldsMissing) throw new Error('catalogue_category_custom_field_source_unavailable');
                    if (manufacturerContactsMissing) throw new Error('catalogue_manufacturer_contacts_source_unavailable');
                    if (manufacturerLogosMissing) throw new Error('manufacturer_logo_source_unavailable');
                    throw new Error('catalogue_category_layout_source_unavailable');
                }
                await new Promise(resolve => setTimeout(resolve, 750 * (attempt + 1)));
            }
            if (preview.page !== page || (preview.nextPage !== null && (preview.nextPage !== page + 1 || page >= 10000))) {
                throw new Error('catalogue_pagination_unavailable');
            }
            if (paging) {
                readFingerprint = preview.catalogueRead.fingerprint;
                paging.nativePagesRead += preview.catalogueRead.nativePagesRead;
                if (preview.catalogueRead.cacheHit) paging.cachedPages++;
            }
            const plans = referenceDataPlans(preview, config);
            for (const [id, plan] of plans) {
                ordering?.observe(plan);
                if (seen.has(id)) continue;
                let issue = plan.issue;
                if (!issue && plan.kind === 'category' && seen.get(plan.fields.parentId)) {
                    issue = 'catalogue_category_parent_failed';
                }
                if (!issue) {
                    if (!client) {
                        client = new ShopwareAdmin(target, await shopwareAccessToken(target, process.env, options), options);
                        await assertShopwareInstallation(client, state.targetIdentity);
                    }
                    try {
                        await client.syncCatalogueReference(plan, scope, guard);
                        if (logoFolder && plan.kind === 'manufacturer') {
                            await syncManufacturerLogo(plan, logoFolder, process.env, client, scope, guard);
                        }
                    } catch (error) {
                        issue = safeError(error);
                        if (/^(connection_revision_|automation_)/.test(issue)) throw error;
                    }
                }
                seen.set(id, issue ?? null);
                if (!issue && plan.kind === 'category' && config.exportCategoryImages === true) {
                    try {
                        await syncCategoryImage(plan, config, process.env, client, scope, guard);
                    } catch (error) {
                        issue = safeError(error);
                        if (/^(connection_revision_|automation_)/.test(issue)) throw error;
                    }
                }
                counts.scanned++;
                counts.valid++;
                if (issue) recordFailure(plan, issue);
                else counts.confirmed++;
            }
            page = preview.nextPage;
        }
        for (const group of ordering?.groups(seen) ?? []) {
            let issue = group.issue;
            if (!issue) {
                try {
                    await guard();
                    await client.syncCategoryOrder(group.parentId, scope, group.categories.map(row => row.shopwareId));
                } catch (error) {
                    issue = safeError(error);
                    if (/^(connection_revision_|automation_)/.test(issue)) throw error;
                }
            }
            if (issue) {
                for (const plan of group.categories) recordFailure(plan, issue, true);
            }
        }
    } catch (error) {
        interruption = safeError(error);
    }

    const run = { job: 'reference-data', runKey, counts, referenceFailures, interruption,
        startedAt, finishedAt: Math.floor(Date.now() / 1000),
        ...(process.env.PLENTY_AUTOMATION_ID ? { automationId: process.env.PLENTY_AUTOMATION_ID } : {}) };
    const stored = await request(draftPath + '/runs', run);
    if (stored.job !== run.job || !/^[a-f0-9]{64}$/.test(stored.runId ?? '')) throw new Error('automation_report_unavailable');
    console.log(JSON.stringify({ connectionKey: key, revision: state.revision, ...stored, ...(paging ? { cataloguePaging: paging } : {}) }));
    if (!['completed', 'no_work'].includes(stored.status)) process.exitCode = 1;
}

try {
    const origin = new URL(process.env.PLENTY_CONNECTOR_URL ?? '');
    const key = process.env.SHOPWARE_CONNECTOR_CONNECTION_KEY;
    if (process.argv.slice(2).join(' ') !== '--apply' || origin.protocol !== 'https:' || origin.username || origin.password
        || origin.pathname !== '/' || origin.search || origin.hash || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(key ?? '')) {
        throw new Error('reference_job_configuration_invalid');
    }
    const token = await plentyAccessToken(origin);
    const request = async (path, body) => {
        const headers = { Accept: 'application/json', Authorization: 'Bearer ' + token };
        if (body !== undefined) headers['Content-Type'] = 'application/json';
        const response = await fetch(new URL('/rest/' + path, origin), { headers, redirect: 'error', signal: AbortSignal.timeout(20000),
            ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }) });
        if (response.status === 422 && path.includes('/reference-data-preview?')) {
            const error = (await response.json().catch(() => null))?.error;
            if (error === 'catalogue_definition_changed') throw new Error(error);
        }
        if (!response.ok) throw new Error('plenty_http_' + response.status);
        return response.json();
    };
    const state = await request(prefix + 'connections/' + encodeURIComponent(key) + '/state');
    if (state.status !== 'active') {
        console.log(JSON.stringify({ connectionKey: key, state: state.status, applied: false }));
    } else {
        if (!/^[a-f0-9]{64}$/.test(state.revision ?? '') || state.connectionKey !== key) throw new Error('reference_job_configuration_invalid');
        const draftPath = prefix + 'setup/drafts/' + state.revision;
        const draft = await request(draftPath);
        if (draft.revision !== state.revision || draft.configuration?.connectionKey !== key || draft.configuration.jobs.referenceData !== true) {
            throw new Error('reference_job_disabled');
        }
        await runReferences(request, origin, key, state, draft.configuration, draftPath);
    }
} catch (error) {
    process.stderr.write(safeError(error) + '\n');
    process.exitCode = 1;
}

// SPDX-License-Identifier: GPL-3.0-only

import { createHash, randomUUID } from 'node:crypto';
import { ShopwareAdmin, shopwareOrigin, shopwareAccessToken, assertShopwareInstallation } from './shopware.mjs';
import { collectImagePlans, mediaOrigins } from './plenty-media.mjs';
import { imageFailure, imageScope, syncImages } from './image-sync.mjs';
import { catalogueIssueCounts, catalogueObservations, collectRunIssues, publishObservations } from './catalogue-diagnostics.mjs';
import { retryOutcomes } from './catalogue-retry-outcomes.mjs';
import { automationGuard } from './automation-guard.mjs';
import { catalogueReadQuery, validCatalogueRead } from './catalogue-read.mjs';
import { applyCrossSelling, catalogueOwnershipScope } from './cross-selling.mjs';
import { resolveProductFiles } from './product-files.mjs';
import { referenceCategoryCustomFieldsMissing, referenceDataPlans, referenceLayoutMissing, referenceManufacturerContactsMissing, referencesForProduct } from './reference-data.mjs';

const revisionPattern = /^[a-f0-9]{64}$/;
const shopwareId = /^[a-f0-9]{32}$/;
const [revision, ...options] = process.argv.slice(2);
const flags = new Set(options);
const pages = options.filter(option => option.startsWith('--page='));
const page = pages.length === 1 ? Number(pages[0].slice(7)) : null;
const apply = flags.has('--apply');
const imagesOnly = flags.has('--images-only');
const images = flags.has('--images') || imagesOnly;
const priceStock = flags.has('--price-stock');
const record = flags.has('--record-run');
const requireActive = flags.has('--require-active');
const deferCrossSelling = flags.has('--defer-cross-selling');
const diagnosticOptions = options.filter(option => option.startsWith('--diagnostic-run='));
const diagnosticRun = diagnosticOptions[0]?.slice(17);
const retryOptions = options.filter(option => option.startsWith('--retry-id='));
const retryId = retryOptions[0]?.slice(11);
const variationOptions = options.filter(option => option.startsWith('--variations='));
const variationIds = variationOptions[0]?.slice(13).split(',').map(Number) ?? [];
const targeted = retryId !== undefined;
const windowOptions = options.filter(option => option.startsWith('--catalogue-window='));
const catalogueWindow = /^--catalogue-window=([a-f0-9]{64}):(0|[1-9][0-9]{0,11}):([a-f0-9]{32})$/.exec(windowOptions[0] ?? '');
const windowStart = catalogueWindow ? Number(catalogueWindow[2]) || null : null;
const prefetch = flags.has('--prefetch-catalogue');
const readOptions = options.filter(option => option.startsWith('--catalogue-read-fingerprint='));
const readFingerprint = readOptions[0]?.split('=')[1];
if (!revisionPattern.test(revision ?? '') || flags.size !== options.length
    || ((record || requireActive) && !apply)
    || (priceStock && images)
    || (imagesOnly && flags.has('--images'))
    || (deferCrossSelling && (!apply || !requireActive || page === null || !diagnosticRun || priceStock || imagesOnly))
    || diagnosticOptions.length > 1 || (diagnosticRun !== undefined && (!/^[a-f0-9]{32}$/.test(diagnosticRun) || !apply || record))
    || pages.length > 1 || (page !== null && (!/^[1-9][0-9]{0,4}$/.test(pages[0].slice(7)) || page > 10000))
    || (windowOptions.length && (windowOptions.length !== 1 || !catalogueWindow || priceStock || images || targeted
        || page === null || !apply || !requireActive || !diagnosticRun))
    || (prefetch && (!apply || !requireActive || !diagnosticRun || page === null || targeted))
    || (readOptions.length && (!prefetch || readOptions.length !== 1 || readOptions[0] !== '--catalogue-read-fingerprint=' + readFingerprint
        || !revisionPattern.test(readFingerprint ?? ''))) || (prefetch && page > 1 && !readFingerprint)
    || retryOptions.length > 1 || variationOptions.length > 1 || targeted !== (variationOptions.length === 1)
    || (targeted && (!revisionPattern.test(retryId) || !apply || !record || !requireActive || page !== null
        || flags.has('--images') || variationIds.length > 25
        || !/^--variations=[1-9][0-9]*(?:,[1-9][0-9]*)*$/.test(variationOptions[0])
        || variationIds.some(id => !Number.isSafeInteger(id)) || new Set(variationIds).size !== variationIds.length))
    || options.some(option => !option.startsWith('--page=')
        && !option.startsWith('--diagnostic-run=')
        && !option.startsWith('--catalogue-window=')
        && !option.startsWith('--catalogue-read-fingerprint=')
        && !option.startsWith('--retry-id=') && !option.startsWith('--variations=')
        && !['--apply', '--images', '--images-only', '--price-stock', '--record-run', '--require-active',
            '--defer-cross-selling', '--prefetch-catalogue'].includes(option))) {
    process.stderr.write('Usage: node relay/run-plan.mjs <draft-revision> [--apply [--record-run] [--require-active]] [--images | --images-only | --price-stock] [--page=N]\n');
    process.exit(2);
}

function required(name) {
    const value = process.env[name];
    if (!value) throw new Error('missing_' + name);
    return value;
}

function origin(name) {
    const url = new URL(required(name));
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
        throw new Error('invalid_' + name);
    }
    return url.href.replace(/\/$/, '');
}

async function plenty(base, token, path, body) {
    const r = await fetch(base + '/rest/' + path, {
        headers: { Accept: 'application/json', Authorization: 'Bearer ' + token,
            ...(body ? { 'Content-Type': 'application/json' } : {}) },
        ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
        redirect: 'error',
        signal: AbortSignal.timeout(20000),
    });
    if (!r.ok) {
        if (r.status === 422 && (catalogueWindow || prefetch) && path.includes('/catalogue-preview?')) {
            const result = await r.json().catch(() => null);
            if (result?.error === 'catalogue_definition_changed') throw new Error(result.error);
        }
        if (r.status === 409 && path.endsWith('/renew')) {
            const result = await r.json().catch(() => null);
            if (['retry_update_in_progress', 'retry_connection_changed', 'retry_lease_lost',
                'automation_update_in_progress', 'automation_release_changed', 'automation_lease_lost'].includes(result?.error)) {
                throw new Error(result.error);
            }
        }
        if (r.status === 409 && path.endsWith('/image-queue')) {
            const result = await r.json().catch(() => null);
            if (['connection_update_in_progress', 'image_queue_revision_changed', 'image_queue_observation_failed'].includes(result?.error)) {
                throw new Error(result.error);
            }
        }
        throw new Error('plenty_http_' + r.status);
    }
    return r.json();
}

async function retryCatalogueRequest(request, path, body) {
    for (let attempt = 0; ; attempt++) {
        try {
            return await request(path, body);
        } catch (error) {
            if (attempt === 2 || !/^(?:plenty_http_50[234]|plenty_http_429|retry_update_in_progress|automation_update_in_progress|connection_update_in_progress)$/.test(error.message)) throw error;
            await new Promise(resolve => setTimeout(resolve, 750 * (attempt + 1)));
        }
    }
}

let imageJournal;
try {
    const startedAt = Math.floor(Date.now() / 1000);
    const runKey = record ? randomUUID().replaceAll('-', '') : diagnosticRun;
    const plentyBase = origin('PLENTY_CONNECTOR_URL');
    const plentyAccess = required('PLENTY_CONNECTOR_TOKEN');
    const rawRequest = (path, body) => plenty(plentyBase, plentyAccess, path, body);
    const request = targeted || catalogueWindow || prefetch || process.env.PLENTY_AUTOMATION_ID
        ? (path, body) => retryCatalogueRequest(rawRequest, path, body) : rawRequest;
    const api = 'webwikinger-shopware/v1/';
    let diagnostics = false;
    let imageQueue = false;
    const journalPath = apply && images ? process.env.PLENTY_IMAGE_JOURNAL : null;
    if (runKey || journalPath) {
        const { operations } = await request(api + 'health');
        if (record && !operations.includes('run.report')) throw new Error('run_reporting_unavailable');
        if (targeted && !operations.includes('catalogue.retry')) throw new Error('catalogue_retry_unavailable');
        diagnostics = Boolean(runKey) && operations.includes('catalogue.issues');
        imageQueue = Boolean(journalPath) && operations.includes('catalogue.image-queue');
    }
    const draft = await request(api + 'setup/drafts/' + revision);
    const jobs = draft.configuration?.jobs;
    if (draft.revision !== revision || (apply && !priceStock && !imagesOnly && jobs?.products !== true)) {
        throw new Error('product_job_not_configured');
    }
    if (priceStock && !jobs?.prices && !jobs?.stocks) throw new Error('price_stock_job_disabled');
    if (apply && imagesOnly && !journalPath) throw new Error('missing_PLENTY_IMAGE_JOURNAL');
    const connectionPath = api + 'connections/' + encodeURIComponent(draft.configuration.connectionKey);
    const connectionState = apply ? await request(connectionPath + '/state') : null;
    if (['detached', 'purged'].includes(connectionState?.status)) throw new Error('connection_detached');
    let guard = requireActive || Boolean(journalPath) || Boolean(connectionState?.targetIdentity);
    if (connectionState?.targetIdentity && (connectionState.status !== 'active' || connectionState.revision !== revision)) {
        throw new Error('connection_revision_not_active');
    }
    const leaseKey = targeted ? required('PLENTY_CATALOGUE_RETRY_LEASE') : null;
    const scheduledGuard = automationGuard(request, api, draft.configuration.connectionKey, revision,
        targeted ? 'catalogue-retry' : priceStock ? 'price-stock' : imagesOnly ? 'images' : 'catalogue');
    const beforeWrite = async () => {
        if (!apply) return;
        if (scheduledGuard) await scheduledGuard();
        if (targeted) {
            const result = await request(connectionPath + '/catalogue-retries/' + retryId + '/renew', { leaseKey });
            if (result.retry?.status !== 'running' || result.retry.id !== retryId || result.retry.revision !== revision
                || result.retry.job !== (priceStock ? 'price-stock' : imagesOnly ? 'images' : 'catalogue')
                || JSON.stringify(result.retry.variationIds) !== JSON.stringify(variationIds)) {
                throw new Error('retry_lease_lost');
            }
            return;
        }
        if (!scheduledGuard) {
            const state = await request(connectionPath + '/state');
            if (['detached', 'purged'].includes(state.status)) throw new Error('connection_detached');
            if ((guard || state.targetIdentity) && (state.status !== 'active' || state.revision !== revision)) {
                throw new Error('connection_revision_not_active');
            }
        }
    };
    await beforeWrite();
    const allowPrivateHttp = draft.configuration?.transport === 'lanRelay';
    const shopwareBase = shopwareOrigin(required('SHOPWARE_CONNECTOR_URL'), { allowPrivateHttp });
    const mediaScopeOrigin = connectionState?.mediaScopeOrigin || shopwareBase;
    if (allowPrivateHttp && draft.configuration.shopwareUrl === null) {
        if (required('SHOPWARE_CONNECTOR_CONNECTION_KEY') !== draft.configuration.connectionKey) {
            throw new Error('unexpected_relay_connection');
        }
    } else if (shopwareBase !== draft.configuration?.shopwareUrl) {
        throw new Error('unexpected_shopware_target');
    }
    const query = new URLSearchParams();
    const priceContexts = draft.configuration.priceContexts ?? [];
    const contextual = priceContexts.length > 0 && !imagesOnly && (!priceStock || jobs.prices);
    const advancedPrices = draft.configuration.advancedPrices;
    const advanced = Array.isArray(advancedPrices) && !imagesOnly && (!priceStock || jobs.prices);
    const purchaseCurrency = draft.configuration.purchasePriceCurrencyId;
    const purchasePrices = !priceStock && !imagesOnly && shopwareId.test(purchaseCurrency ?? '');
    if (!priceStock && !imagesOnly && !contextual) {
        const currency = required('SHOPWARE_CURRENCY_ID');
        if (!shopwareId.test(currency)) throw new Error('invalid_SHOPWARE_CURRENCY_ID');
        query.set('currencyId', currency);
    }
    if (priceStock && jobs.prices && !contextual && !shopwareId.test(draft.configuration.priceCurrencyId ?? '')) {
        throw new Error('price_currency_required');
    }
    if (priceStock) query.set('job', 'price-stock');
    const exportCrossSelling = draft.configuration.exportCrossSelling === true;
    const exportMainCopies = draft.configuration.exportMainVariationCopies === true;
    const exportVisibility = !priceStock && !imagesOnly && draft.configuration.exportProductVisibility === true;
    const provisionReferences = !priceStock && !imagesOnly && jobs.referenceData === true;
    const attributeGroups = new Map((draft.configuration.variantAttributeGroups ?? []).map(row => [row.attributeId, row.shopwareGroupId]));
    const automaticPropertyGroups = new Set((draft.configuration.dynamicProperties ?? [])
        .filter(row => row.createShopwareGroup === true).map(row => row.propertyId));
    const nativeOptions = draft.configuration.mappings?.variantOption?.length > 0 || attributeGroups.size > 0;
    const provisionOptions = !priceStock && !imagesOnly && attributeGroups.size > 0;
    if (imagesOnly && (prefetch || draft.configuration.dynamicProperties?.length || exportCrossSelling || exportMainCopies || draft.configuration.exportProductVisibility || priceContexts.length
        || nativeOptions || Array.isArray(advancedPrices) || purchaseCurrency || jobs.referenceData)) {
        query.set('job', 'images');
    }
    if (targeted) query.set('variationIds', variationIds.join(','));
    if (page !== null) query.set('page', String(page));
    if (prefetch) catalogueReadQuery(query, diagnosticRun, readFingerprint);
    if (catalogueWindow) {
        query.set('catalogueFingerprint', catalogueWindow[1]);
        if (windowStart !== null) query.set('updatedSince', String(windowStart));
    }
    const previewPath = api + 'setup/drafts/' + revision + '/catalogue-preview?' + query;
    const expectedSources = [
        ...(draft.configuration.productMappingSetId
            ? [['productMappingSetId', draft.configuration.productMappingSetId, 'catalogue_product_mapping_set_unavailable']] : []),
        ...(exportMainCopies ? [['mainVariationCopies', true, 'main_copy_source_unavailable']] : []),
        ...(catalogueWindow ? [
            ['catalogueFingerprint', catalogueWindow[1], 'catalogue_window_unavailable'],
            ['updatedSince', windowStart, 'catalogue_window_unavailable'],
        ] : []),
        ...(provisionReferences ? [['referenceDataSource', 'catalogue', 'catalogue_reference_source_unavailable']] : []),
        ...(exportVisibility ? [['productVisibilitySource', 'variationMarkets', 'product_visibility_source_unavailable']] : []),
        ...(!priceStock && !imagesOnly && exportCrossSelling ? [['exportCrossSelling', true, 'cross_selling_source_unavailable']] : []),
        ...(!priceStock && !imagesOnly && nativeOptions ? [['variantOptionSource', 'attributes', 'variant_option_source_unavailable']] : []),
        ...(provisionOptions ? [['variantOptionProvisioning', true, 'variant_option_source_unavailable']] : []),
        ...(contextual ? [['priceSource', 'contextual', 'contextual_prices_source_unavailable']] : []),
        ...(advanced ? [['advancedPriceSource', 'salesPriceIds', 'advanced_price_source_unavailable']] : []),
        ...(purchasePrices ? [['purchasePriceSource', 'catalogue', 'purchase_price_source_unavailable']] : []),
    ];
    let preview;
    for (let attempt = 0; ; attempt++) {
        preview = await request(previewPath);
        const missing = expectedSources.find(([field, value]) => preview[field] !== value);
        const layoutMissing = provisionReferences && referenceLayoutMissing(preview, draft.configuration);
        const categoryFieldsMissing = provisionReferences && referenceCategoryCustomFieldsMissing(preview, draft.configuration);
        const manufacturerContactsMissing = provisionReferences && referenceManufacturerContactsMissing(preview, draft.configuration);
        const readMissing = prefetch && !validCatalogueRead(preview.catalogueRead, diagnosticRun, readFingerprint);
        if (!missing && !layoutMissing && !categoryFieldsMissing && !manufacturerContactsMissing && !readMissing) break;
        if (attempt === 2) {
            if (missing) throw new Error(missing[2]);
            if (readMissing) throw new Error('catalogue_read_unavailable');
            if (categoryFieldsMissing) throw new Error('catalogue_category_custom_field_source_unavailable');
            if (manufacturerContactsMissing) throw new Error('catalogue_manufacturer_contacts_source_unavailable');
            throw new Error('catalogue_category_layout_source_unavailable');
        }
        await new Promise(resolve => setTimeout(resolve, 750 * (attempt + 1)));
    }
    if (contextual) {
        const currencyIds = new Set(priceContexts.map(context => context.shopwareCurrencyId));
        if (preview.products.length !== preview.validCount
            || preview.products.some(product => {
                const prices = priceStock ? product.prices : product.price;
                return !Array.isArray(prices) || prices.length !== currencyIds.size
                    || new Set(prices.map(price => price?.currencyId)).size !== currencyIds.size
                    || prices.some(price => !currencyIds.has(price?.currencyId) || !Object.hasOwn(price, 'listPrice'));
            })) {
            throw new Error('contextual_prices_source_unavailable');
        }
    }
    if (advanced && (preview.products.length !== preview.validCount
        || preview.products.some(product => !Array.isArray(product.advancedPrices)))) {
        throw new Error('advanced_price_source_unavailable');
    }
    if (exportVisibility) {
        const assignments = new Set(draft.configuration.channelAssignments.map(row => row.shopwareSalesChannelId));
        if (preview.products.length !== preview.validCount || preview.products.some(product => {
            const channels = product.catalogueAssociations?.salesChannel;
            return !Array.isArray(channels) || channels.some(id => !assignments.has(id));
        })) throw new Error('product_visibility_plan_invalid');
    }
    if (!imagesOnly && preview.products.some(product => product.purchasePrices !== undefined
        && (!purchasePrices || !Array.isArray(product.purchasePrices) || product.purchasePrices.length !== 1
            || product.purchasePrices[0]?.currencyId !== purchaseCurrency))) {
        throw new Error('purchase_price_source_unavailable');
    }
    const referencePlans = provisionReferences ? referenceDataPlans(preview, draft.configuration) : new Map();
    if (apply && (contextual || advanced || exportMainCopies || purchasePrices || provisionOptions || provisionReferences || (!priceStock && !imagesOnly && (exportCrossSelling
        || preview.products.some(product => product.catalogueAssociations !== undefined || product.seoUrl !== undefined
            || product.productCustomFields !== undefined || product.productFileFields !== undefined))))) {
        guard = true;
        await beforeWrite();
    }
    if (targeted) {
        const allowed = new Set(variationIds);
        const targets = new Map(preview.entries.filter(entry => !entry.excluded && entry.issues.length === 0)
            .map(entry => [entry.shopwareProductId, entry.productNumber]));
        if (JSON.stringify(preview.targeted) !== JSON.stringify(variationIds)
            || preview.entries.some(entry => !allowed.has(entry.variationId))
            || preview.products.some(product => targets.get(product.id) !== product.productNumber)
            || (preview.products.length !== preview.validCount && !imagesOnly)) {
            throw new Error('catalogue_retry_plan_invalid');
        }
    }
    if (priceStock && (preview.job !== 'price-stock' || preview.selected?.prices !== jobs.prices
        || preview.selected?.stocks !== jobs.stocks || preview.products.length !== preview.validCount)) {
        throw new Error('catalogue_price_stock_unavailable');
    }
    if (page !== null && (preview.page !== page || (preview.nextPage !== null && preview.nextPage !== page + 1))) {
        throw new Error('catalogue_pagination_unavailable');
    }
    const inline = draft.configuration.productOverrides ?? [];
    const resolved = preview.resolvedProductOverrides ?? [];
    const indices = new Set(preview.entries.flatMap(row => [row.variationId, row.parentVariationId]));
    if (draft.configuration.productMappingSetId && (!Array.isArray(preview.resolvedProductOverrides)
        || !Array.isArray(preview.existingProductIds) || !Number.isInteger(preview.skippedCount)
        || resolved.some(row => !Number.isSafeInteger(row?.variationId) || !indices.has(row.variationId)
            || (row.shopwareId !== null && !shopwareId.test(row.shopwareId ?? '')))
        || new Set(resolved.map(row => row.variationId)).size !== resolved.length)) {
        throw new Error('catalogue_product_mapping_set_unavailable');
    }
    const overrides = new Map([...resolved, ...inline].map(row => [row.variationId, row.shopwareId]));
    if (overrides.size > 0 && (!Number.isInteger(preview.skippedCount) || !Array.isArray(preview.existingProductIds)
        || preview.entries.some(entry => {
            if (!overrides.has(entry.variationId)) return false;
            const target = overrides.get(entry.variationId);
            return target === null ? entry.excluded !== true : entry.shopwareProductId !== target;
        }))) {
        throw new Error('catalogue_product_override_unavailable');
    }
    if (draft.configuration.productMappingSetId && !priceStock && !imagesOnly) {
        const current = new Map(preview.entries.map(row => [row.shopwareProductId, row]));
        const existing = new Set(preview.existingProductIds);
        if (preview.products.some(product => {
            const entry = current.get(product.id);
            return !entry || existing.has(product.id) !== Boolean(overrides.get(entry.variationId))
                || (overrides.get(entry.parentVariationId) && overrides.get(entry.parentVariationId) !== product.parentId);
        })) throw new Error('catalogue_product_mapping_set_unavailable');
    }

    const summary = { scanned: preview.entries.length, valid: preview.validCount,
        skipped: preview.skippedCount ?? 0, confirmed: [], failed: [] };
    if (prefetch) summary.catalogueRead = preview.catalogueRead;
    if (deferCrossSelling) summary.crossSelling = [];
    if (page !== null) {
        summary.page = page;
        summary.nextPage = preview.nextPage;
        summary.pageFingerprint = createHash('sha256')
            .update(JSON.stringify(preview.entries.map(entry => [entry.variationId, entry.productNumber])))
            .digest('hex');
    }
    let origins;
    const mediaObserved = new Set();
    const waitingForProduct = new Set();
    const queueProducts = [];
    let plans = new Map();
    let mediaFolderId;
    if (images) {
        if (!draft.configuration.jobs.images) throw new Error('image_job_disabled');
        mediaFolderId = draft.configuration.mappings.mediaFolder.find(item => item.plentyId === 'default')?.shopwareId;
        if (mediaFolderId !== undefined && !shopwareId.test(mediaFolderId)) throw new Error('media_folder_id_invalid');
        origins = mediaOrigins(required('PLENTY_MEDIA_ORIGINS'));
        plans = await collectImagePlans(preview.entries, draft.configuration, request);
        summary.images = {
            waitingForProduct: [...plans.values()].reduce((total, plan) => total + (plan.images?.length ?? 0) * (plan.mainVariationCopy ? 2 : 1), 0),
            confirmed: 0, detached: 0, failed: [],
        };
        if (imagesOnly) {
            summary.valid = plans.size;
            summary.job = 'images';
        }
        if (journalPath) {
            const { ImageJournal } = await import('./image-journal.mjs');
            imageJournal = new ImageJournal(journalPath);
        }
    }
    if (apply && (preview.products.length > 0 || plans.size > 0)) {
        const connection = { allowPrivateHttp };
        const associationScope = catalogueOwnershipScope(plentyBase, draft.configuration.connectionKey);
        const assignedChannels = new Set((draft.configuration.channelAssignments ?? []).map(row => row.shopwareSalesChannelId));
        const mappedIds = new Set([...overrides.values()].filter(Boolean));
        const propertyOptions = new Map();
        const propertyGroups = new Map();
        const variantOptions = new Map();
        const referenceWrites = new Map();
        const uploadedProductFiles = new Map();
        const products = new Map(preview.products.map(product => [product.id, product]));
        const targets = new Set([...products.keys(), ...plans.keys()]);
        const crossSellingPlans = [];
        const sourceVariations = new Map(preview.entries.map(entry => [entry.shopwareProductId, entry.variationId]));
        let shopwarePromise;
        const shopwareClient = () => shopwarePromise ??= shopwareAccessToken(shopwareBase, process.env, connection)
            .then(async token => {
                const shopware = new ShopwareAdmin(shopwareBase, token, connection);
                await assertShopwareInstallation(shopware, catalogueWindow?.[3] ?? connectionState?.targetIdentity);
                if (contextual) await shopware.verifyPriceContexts(priceContexts);
                if (advanced) await shopware.verifyAdvancedPriceTargets(advancedPrices);
                if (purchasePrices && (await shopware.missingReferences('currency', [purchaseCurrency])).length) {
                    throw new Error('purchase_price_shopware_currency_missing');
                }
                if (provisionOptions && (await shopware.missingReferences('propertyGroup', [...attributeGroups.values()].filter(Boolean))).length) {
                    throw new Error('variant_option_shopware_group_missing');
                }
                return shopware;
            });
        const resolveOptions = async (shopware, options, pending, allowChanges) => {
            if (!provisionOptions || !Array.isArray(options) || !Array.isArray(pending) || pending.length > 100
                || pending.some(option => !attributeGroups.has(option?.attributeId)
                    || attributeGroups.get(option.attributeId) !== option.shopwareGroupId)) {
                throw new Error('variant_option_provisioning_invalid');
            }
            for (const option of pending) {
                const key = JSON.stringify([option.attributeId, option.valueId, allowChanges]);
                if (!variantOptions.has(key)) {
                    await beforeWrite();
                    variantOptions.set(key, await shopware.resolveVariantAttributeOption(option, associationScope, allowChanges));
                }
                options.push({ id: variantOptions.get(key) });
            }
        };
        for (const id of targets) {
            const product = products.get(id);
            const plan = plans.get(id);
            const productNumber = product?.productNumber ?? plan.productNumber;
            const copy = product?.mainVariationCopy ?? plan?.mainVariationCopy;
            const copyPlan = plan?.mainVariationCopy ? { ...plan, ...plan.mainVariationCopy } : null;
            const writeProduct = imagesOnly ? Boolean(plan) : Boolean(product);
            let confirmed = false;
            const observed = new Set();
            const observe = (target, progress) => {
                if (!progress || !target?.images) return;
                progress.observe(target.images);
                if (imageQueue) observed.add(target.id);
            };
            const sync = async (progress, copyProgress) => {
                observe(plan, progress);
                observe(copyPlan, copyProgress);
                if (plan?.sourceError) summary.images.failed.push({ productNumber, productId: id, code: plan.sourceError });
                if (!writeProduct) return;
                const shopware = await shopwareClient();
                await beforeWrite();
                let existingCopy;
                if (copy) {
                    if (!exportMainCopies) throw new Error('main_copy_plan_invalid');
                    existingCopy = await shopware.verifyMainVariationCopy({ id, productNumber }, copy, {
                        requireMain: priceStock || imagesOnly || mappedIds.has(id), requireCopy: priceStock || imagesOnly || copy.existingOnly === true,
                    });
                }
                if (priceStock) {
                    if (Object.hasOwn(product, 'price') !== (jobs.prices && !contextual)
                        || Object.hasOwn(product, 'prices') !== contextual || Object.hasOwn(product, 'stock') !== jobs.stocks
                        || (jobs.prices && !contextual && product.price?.currencyId !== draft.configuration.priceCurrencyId)) {
                        throw new Error('unexpected_price_stock_fields');
                    }
                    const update = async target => {
                        await beforeWrite();
                        const saved = await shopware.updatePriceStock({ ...product, ...target });
                        if (advanced) {
                            await beforeWrite();
                            const changed = await shopware.syncAdvancedPrices(saved, associationScope, product.advancedPrices);
                            saved.changed = saved.changed || changed;
                        }
                        return saved;
                    };
                    const saved = await update({ id, productNumber });
                    if (copy) saved.changed = (await update({ id: copy.id, productNumber: copy.productNumber })).changed || saved.changed;
                    summary.confirmed.push(saved);
                } else if (imagesOnly) {
                    await shopware.confirmImageProduct(id, productNumber);
                    summary.confirmed.push({ id, productNumber });
                } else {
                    for (const target of referencesForProduct(product, referencePlans)) {
                        if (!referenceWrites.has(target)) {
                            const plan = referencePlans.get(target);
                            referenceWrites.set(target, plan.issue ? Promise.reject(new Error(plan.issue + ':' + plan.kind))
                                : shopware.syncCatalogueReference(plan, associationScope, beforeWrite));
                        }
                        await referenceWrites.get(target);
                    }
                    const { catalogueAssociations, dynamicPropertyOptions, crossSelling, attributeOptions, optionProvisioning, seoUrl,
                        productCustomFields, productFileFields,
                        advancedPrices: priceTiers, mainVariationCopy, ...shopwareProduct } = product;
                    if (nativeOptions && mappedIds.has(product.id)) delete shopwareProduct.configuratorSettings;
                    if (dynamicPropertyOptions !== undefined && (!Array.isArray(dynamicPropertyOptions)
                        || dynamicPropertyOptions.length > 100 || !Array.isArray(catalogueAssociations?.propertyOption)
                        || dynamicPropertyOptions.some(option => !option || (option.propertyId !== undefined
                            && (!automaticPropertyGroups.has(option.propertyId) || option.shopwareGroupId !== undefined || !option.group))))) {
                        throw new Error('dynamic_property_plan_invalid');
                    }
                    if (optionProvisioning !== undefined) {
                        if (attributeOptions !== true || !shopwareProduct.parentId) {
                            throw new Error('variant_option_provisioning_invalid');
                        }
                        await resolveOptions(shopware, shopwareProduct.options, optionProvisioning,
                            !mappedIds.has(product.id) && !mappedIds.has(product.parentId));
                    }
                    let copyOptions;
                    if (mainVariationCopy) {
                        if (!Array.isArray(mainVariationCopy.options) || !Array.isArray(mainVariationCopy.optionProvisioning)
                            || typeof mainVariationCopy.existingOnly !== 'boolean') throw new Error('main_copy_plan_invalid');
                        copyOptions = [...mainVariationCopy.options];
                        if (mainVariationCopy.optionProvisioning.length) {
                            await resolveOptions(shopware, copyOptions, mainVariationCopy.optionProvisioning,
                                !mainVariationCopy.existingOnly && !mappedIds.has(id));
                        }
                        if (!copyOptions.length) throw new Error('invalid_variant_options');
                        if (mainVariationCopy.existingOnly && JSON.stringify(existingCopy.optionIds) !== JSON.stringify(copyOptions.map(option => option.id).sort())) {
                            throw new Error('mapped_variant_option_conflict');
                        }
                    }
                    const saved = await shopware.upsertProduct(shopwareProduct, {
                        existingOnly: mappedIds.has(product.id), changeParentOptions: !mappedIds.has(product.parentId),
                        contextualPrices: contextual,
                        attributeOptions: nativeOptions && attributeOptions === true,
                    });
                    let savedCopy;
                    if (mainVariationCopy) {
                        const { configuratorSettings, ...copyFields } = shopwareProduct;
                        await beforeWrite();
                        savedCopy = await shopware.upsertProduct({ ...copyFields, id: mainVariationCopy.id,
                            productNumber: mainVariationCopy.productNumber, parentId: id, options: copyOptions }, {
                            existingOnly: mainVariationCopy.existingOnly, changeParentOptions: !mappedIds.has(id), contextualPrices: contextual, attributeOptions: true,
                        });
                    }
                    if (advanced) {
                        await beforeWrite();
                        await shopware.syncAdvancedPrices(saved, associationScope, priceTiers);
                        if (savedCopy) {
                            await beforeWrite();
                            await shopware.syncAdvancedPrices(savedCopy, associationScope, priceTiers);
                        }
                    }
                    if (productCustomFields !== undefined || productFileFields !== undefined) {
                        const files = productFileFields === undefined ? {} : await resolveProductFiles(productFileFields,
                            draft.configuration, process.env, shopware, associationScope, beforeWrite, uploadedProductFiles);
                        await shopware.syncBaseProductCustomFields(saved, { ...productCustomFields, ...files }, beforeWrite);
                        if (savedCopy) await shopware.syncBaseProductCustomFields(savedCopy, { ...productCustomFields, ...files }, beforeWrite);
                    }
                    if (catalogueAssociations !== undefined) {
                        if (dynamicPropertyOptions?.length) {
                            const options = new Set(catalogueAssociations.propertyOption);
                            for (const option of dynamicPropertyOptions) {
                                let { shopwareGroupId, propertyId, value, translations } = option;
                                if (propertyId !== undefined) {
                                    if (!propertyGroups.has(propertyId)) {
                                        await beforeWrite();
                                        propertyGroups.set(propertyId, await shopware.resolveDynamicPropertyGroup(propertyId, option.group, associationScope));
                                    }
                                    shopwareGroupId = propertyGroups.get(propertyId);
                                }
                                const key = JSON.stringify([shopwareGroupId, value, translations]);
                                if (!propertyOptions.has(key)) {
                                    await beforeWrite();
                                    propertyOptions.set(key, await shopware.resolvePropertyOption({ shopwareGroupId, value, translations }));
                                }
                                options.add(propertyOptions.get(key));
                            }
                            catalogueAssociations.propertyOption = [...options];
                        }
                        await beforeWrite();
                        const applied = await shopware.syncCatalogueAssociations(saved, associationScope, catalogueAssociations);
                        if (applied.salesChannel?.restrictedIds.length) saved.visibilityRestricted = true;
                    }
                    if (seoUrl !== undefined) {
                        await shopware.syncProductSeo({ productId: saved.id, productNumber: saved.productNumber, scope: associationScope },
                            seoUrl, assignedChannels, beforeWrite);
                    }
                    if (exportCrossSelling && crossSelling !== undefined) {
                        crossSellingPlans.push({ ...saved, variationId: sourceVariations.get(id), plan: crossSelling });
                    } else {
                        summary.confirmed.push(saved);
                    }
                }
                confirmed = true;
                if (!plan?.images) return;
                const syncMedia = async (target, journal) => {
                    journal?.productConfirmed();
                    summary.images.waitingForProduct -= target.images.length;
                    const result = await syncImages({ plan: target, progress: journal, shopware, origins, mediaFolderId, beforeWrite });
                    summary.images.confirmed += result.confirmed;
                    summary.images.detached += result.detached;
                    summary.images.failed.push(...result.failed.map(error => ({ ...error, productId: id })));
                };
                await syncMedia(plan, progress);
                if (copyPlan) await syncMedia(copyPlan, copyProgress);
                mediaObserved.add(id);
            };
            try {
                if (imageJournal && plan?.images) {
                    const scope = imageScope(plentyBase, mediaScopeOrigin, draft.configuration.connectionKey, plan);
                    const copyScope = copyPlan && imageScope(plentyBase, mediaScopeOrigin, draft.configuration.connectionKey, copyPlan);
                    const inspect = (target, targetScope) => {
                        if (!target || !observed.has(target.id)) return;
                        queueProducts.push({ variationId: target.variationId, productId: target.id, productNumber: target.productNumber,
                            observed: Date.now() + ':' + randomUUID().replaceAll('-', '').slice(0, 16), entries: imageJournal.queueEntries(targetScope) });
                    };
                    const syncAndInspect = async (progress, copyProgress) => {
                        try {
                            await sync(progress, copyProgress);
                        } finally {
                            inspect(plan, scope);
                            inspect(copyPlan, copyScope);
                        }
                    };
                    await imageJournal.withProduct(scope, progress => copyPlan
                        ? imageJournal.withProduct(copyScope, copyProgress => syncAndInspect(progress, copyProgress))
                        : syncAndInspect(progress));
                } else {
                    await sync();
                }
            } catch (error) {
                const failure = { productNumber, id, code: imageFailure(error) };
                if (imagesOnly && ['image_product_missing', 'main_copy_target_missing'].includes(failure.code)) {
                    summary.valid--;
                    summary.skipped++;
                    waitingForProduct.add(id);
                } else if (writeProduct && !confirmed) {
                    summary.failed.push(failure);
                } else if (plan) {
                    summary.images.failed.push({ productNumber, productId: id, code: failure.code });
                }
            }
        }
        if (deferCrossSelling) {
            summary.crossSelling = crossSellingPlans;
        } else if (crossSellingPlans.length) {
            const result = await applyCrossSelling(crossSellingPlans, shopwareClient, associationScope, beforeWrite);
            summary.confirmed.push(...result.confirmed);
            summary.failed.push(...result.failed);
        }
    }
    if (priceStock) {
        summary.job = 'price-stock';
        summary.unchanged = summary.confirmed.filter(product => !product.changed).length;
    }
    if (queueProducts.length) {
        try {
            let products = [];
            let bytes = 0;
            const send = async () => {
                const receipt = await retryCatalogueRequest(rawRequest, api + 'setup/drafts/' + revision + '/image-queue', {
                    products, stateVersion: connectionState.stateVersion,
                });
                if (receipt.revision !== revision || receipt.connectionKey !== draft.configuration.connectionKey || receipt.accepted !== products.length) {
                    throw new Error('image_queue_observation_unconfirmed');
                }
                products = [];
                bytes = 0;
            };
            for (const product of queueProducts) {
                const size = Buffer.byteLength(JSON.stringify(product)) + 1;
                if (products.length === 25 || (products.length > 0 && bytes + size > 400_000)) await send();
                products.push(product);
                bytes += size;
            }
            if (products.length) await send();
            summary.imageQueue = { observed: queueProducts.length };
        } catch (error) {
            summary.imageQueue = { failed: true, code: imageFailure(error) };
            process.exitCode = 1;
        }
    }
    const observations = (diagnostics || record) ? catalogueObservations(preview.entries, summary, mediaObserved) : [];
    if (observations.length) summary.issueCounts = catalogueIssueCounts(observations);
    if (diagnostics) {
        try {
            summary.diagnostics = await publishObservations(rawRequest, api + 'setup/drafts/' + revision + '/catalogue-diagnostics', {
                runKey, page: page ?? 1, observedAt: startedAt, entries: observations,
            });
        } catch {
            summary.diagnostics = { failed: true };
            process.exitCode = 1;
        }
    }
    if (targeted) {
        summary.outcomes = retryOutcomes(variationIds, preview.entries, summary, mediaObserved, waitingForProduct);
    }
    if (apply && (summary.valid + summary.skipped < summary.scanned || summary.failed.length > 0 || summary.images?.failed.length)) {
        process.exitCode = 1;
    }
    if (record) {
        try {
            const issues = collectRunIssues();
            issues.add(summary.issueCounts);
            const catalogueIssueSummary = issues.report();
            const report = await request(api + 'setup/drafts/' + revision + '/runs', {
                runKey, startedAt, finishedAt: Math.floor(Date.now() / 1000),
                ...(catalogueIssueSummary ? { catalogueIssueSummary } : {}),
                ...(summary.job ? { job: summary.job } : {}),
                ...(targeted ? { retryId } : {}),
                ...(process.env.PLENTY_AUTOMATION_ID ? { automationId: process.env.PLENTY_AUTOMATION_ID } : {}),
                ...(summary.diagnostics?.failed ? { interruption: 'catalogue_diagnostic_reporting_failed' }
                    : summary.imageQueue?.failed ? { interruption: 'image_queue_reporting_failed' } : {}),
                counts: {
                    scanned: summary.scanned, valid: summary.valid, skipped: summary.skipped, confirmed: summary.confirmed.length,
                    failed: summary.failed.length, imagesWaiting: summary.images?.waitingForProduct ?? 0,
                    imagesConfirmed: summary.images?.confirmed ?? 0, imagesFailed: summary.images?.failed.length ?? 0,
                    ...(summary.images ? { imagesDetached: summary.images.detached } : {}),
                    ...(priceStock ? { unchanged: summary.unchanged } : {}),
                },
            });
            if (!revisionPattern.test(report.runId ?? '') || (summary.job && report.job !== summary.job)) {
                throw new Error('invalid_run_report');
            }
            summary.runId = report.runId;
        } catch {
            summary.reportingFailed = true;
            process.exitCode = 1;
        }
    }
    console.log(JSON.stringify({ mode: apply ? 'apply' : 'preview', ...summary }));
} catch (error) {
    const code = error instanceof Error && /^[a-zA-Z0-9_:.]{1,140}$/.test(error.message)
        ? error.message : 'request_failed';
    process.stderr.write(code + '\n');
    process.exitCode = 1;
} finally {
    imageJournal?.close();
}

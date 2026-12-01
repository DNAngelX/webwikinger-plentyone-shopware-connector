// SPDX-License-Identifier: GPL-3.0-only

import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { legacySettingsApi } from './legacy-settings.mjs';
import { inspectLegacyProductReferences, legacyReferenceId } from './legacy-product-references.mjs';
import { inspectLegacyVariantOptions } from './legacy-variant-options.mjs';
import { ShopwareAdmin, shopwareOrigin, shopwareAccessToken } from './shopware.mjs';
import { mappingPages, productMappingLookup, uploadProductMappings } from './product-mappings.mjs';

const shopwareId = /^[a-f0-9]{32}$/;
const revisionPattern = /^[a-f0-9]{64}$/;
const positiveInt = value => Number.isInteger(value) && value > 0 && value <= 2147483647;
const root = 'webwikinger-shopware/v1/';
const candidateIssues = new Set(['variation_id_required', 'duplicate_catalogue_variation', 'product_number_invalid', 'catalogue_variation_unavailable']);
const productNumberValid = value => typeof value === 'string' && value === value.trim() && value !== ''
    && Buffer.byteLength(value) <= 64 && !/[\x00-\x1f\x7f]/.test(value);

function readPlan(input, allowEmpty = false) {
    const { legacyMarketId, legacyAccountId, items, includeVariantOptions = false, includeProductReferences = false,
        includeMainCopies = false, includeEncodedProductIds = false } = input ?? {};
    if (typeof legacyMarketId !== 'number' || !Number.isFinite(legacyMarketId) || legacyMarketId <= 0
        || !Number.isSafeInteger(legacyAccountId) || legacyAccountId < 0
        || !Array.isArray(items) || (!allowEmpty && items.length < 1) || items.length > 100
        || typeof includeVariantOptions !== 'boolean' || typeof includeProductReferences !== 'boolean'
        || typeof includeMainCopies !== 'boolean' || typeof includeEncodedProductIds !== 'boolean') {
        throw new Error('invalid_legacy_selection');
    }
    const variations = new Set();
    for (const item of items) {
        const { itemId, variationId, productNumber } = item ?? {};
        if (!positiveInt(itemId) || !positiveInt(variationId) || variations.has(variationId)
            || !productNumberValid(productNumber)) {
            throw new Error('invalid_legacy_product_selection');
        }
        variations.add(variationId);
    }
    return { legacyMarketId, legacyAccountId, items, ...(includeVariantOptions ? { includeVariantOptions } : {}),
        ...(includeProductReferences ? { includeProductReferences } : {}), ...(includeMainCopies ? { includeMainCopies } : {}),
        ...(includeEncodedProductIds ? { includeEncodedProductIds } : {}) };
}

export async function catalogueLegacyProductCandidates(revision, page, request) {
    if (!revisionPattern.test(revision ?? '') || !Number.isInteger(page) || page < 1 || page > 10000) {
        throw new Error('invalid_legacy_catalogue_page');
    }
    const result = await request(root + 'setup/drafts/' + revision + '/legacy-product-candidates?page=' + page);
    if (result.revision !== revision || result.page !== page || typeof result.catalogueId !== 'string'
        || (result.nextPage !== null && (result.nextPage !== page + 1 || page === 10000))
        || !Array.isArray(result.entries) || result.entries.length > 25) {
        throw new Error('legacy_catalogue_candidates_unconfirmed');
    }
    const seen = new Set();
    for (const row of result.entries) {
        if (!row || (row.itemId !== null && !positiveInt(row.itemId)) || (row.variationId !== null && !positiveInt(row.variationId))
            || (row.productNumber !== null && !productNumberValid(row.productNumber))
            || (row.issue === null ? (!row.itemId || !row.variationId || !row.productNumber || seen.has(row.variationId)) : !candidateIssues.has(row.issue))) {
            throw new Error('legacy_catalogue_candidates_unconfirmed');
        }
        if (row.issue === null) seen.add(row.variationId);
    }
    return result;
}

function list(data) {
    if (Array.isArray(data)) return data;
    if (!Array.isArray(data?.entries) || data.isLastPage === false) throw new Error('incomplete_legacy_sku_list');
    return data.entries;
}

async function legacySkuLinks(itemId, variationId, plan, plentyRead) {
    const rows = list(await plentyRead('items/' + itemId + '/variations/' + variationId + '/variation_skus'));
    const scoped = rows.filter(row => Number(row.variationId) === variationId
        && row.marketId != null && Number(row.marketId) === plan.legacyMarketId
        && row.accountId != null && Number(row.accountId) === plan.legacyAccountId);
    const links = scoped.filter(row => !row.deletedAt && String(row.status ?? '').toUpperCase() !== 'INACTIVE'
        && shopwareId.test(row.sku ?? ''));
    return { rows, scoped, links };
}

function distinctSkuIds(links) {
    return [...new Set(links.map(row => row.sku))];
}

async function check(item, skuRecords, assignments, reserved, shopware, lookup, lookupCopy, encodedTarget) {
    const { variationId, productNumber } = item;
    const { links } = skuRecords;
    const candidates = distinctSkuIds(links);
    if (candidates.length > 1) return { variationId, status: 'legacy_sku_ambiguous' };
    const recovered = candidates.length === 0 && encodedTarget ? await encodedTarget(item, skuRecords) : null;
    if (recovered?.status) return recovered;
    const target = candidates[0] ?? recovered?.shopwareId;
    if (!target) return { variationId, status: 'no_legacy_sku' };
    if (links.some(link => shopwareId.test(link.parentSku ?? ''))) {
        return { variationId, shopwareId: target, status: 'legacy_main_copy_requires_review' };
    }
    if (lookup) {
        const mapped = await lookup('variationId', variationId);
        const owner = await lookup('shopwareId', target);
        if ((mapped && mapped.shopwareId !== target) || (owner && owner.variationId !== variationId)) {
            return { variationId, shopwareId: target, status: 'draft_override_conflict' };
        }
        if (mapped) assignments.set(variationId, mapped.shopwareId);
    }
    if ((assignments.has(variationId) && assignments.get(variationId) !== target)
        || (reserved.has(target) && reserved.get(target) !== variationId) || (lookupCopy && await lookupCopy('shopwareId', target))) {
        return { variationId, shopwareId: target, status: 'draft_override_conflict' };
    }
    const actual = recovered ? recovered.productNumber : await shopware.productNumberById(target);
    if (actual === null) return { variationId, shopwareId: target, status: 'target_missing' };
    if (actual !== productNumber) return { variationId, shopwareId: target, status: 'target_number_mismatch' };
    return { variationId, shopwareId: target, status: assignments.has(variationId) ? 'already_assigned' : 'matched',
        ...(recovered ? { evidence: 'encoded_product_id' } : {}) };
}

async function recoverEncodedTarget(item, skuRecords, plentyRead, shopware, lookupCopy) {
    const { itemId, variationId, productNumber } = item;
    const status = code => ({ variationId, status: code });
    if (skuRecords.scoped.length) return status('encoded_product_scoped_sku_exists');

    const source = list(await plentyRead('pim/variations?itemsPerPage=1&with=base&ids=' + variationId));
    const base = source[0]?.base;
    if (source.length !== 1 || source[0].id !== variationId || base?.itemId !== itemId || base.number !== productNumber) {
        return status('encoded_product_source_unverified');
    }
    if (base.isMain !== true || base.mainVariationId !== null || productNumber.endsWith('_COPY')
        || (lookupCopy && await lookupCopy('variationId', variationId))) {
        return status('encoded_product_requires_variant_review');
    }

    const suffix = String(variationId).padStart(31, '0');
    const ids = Array.from({ length: 10 }, (_, prefix) => prefix + suffix);
    const products = await shopware.productsByIds(ids);
    if (products.length === 0) return status('encoded_product_missing');
    if (products.length !== 1) return status('encoded_product_ambiguous');
    const [product] = products;
    if (skuRecords.rows.some(row => row.sku === product.id || row.parentSku === product.id)) {
        return status('encoded_product_sku_scope_conflict');
    }
    if (product.parentId !== null) return status('encoded_product_requires_variant_review');
    return { shopwareId: product.id, productNumber: product.productNumber };
}

async function checkMainCopy(item, links, assignments, reserved, plentyRead, shopware, lookup, lookupCopy) {
    const { itemId, variationId, productNumber } = item;
    const pairs = new Map(links.filter(row => shopwareId.test(row.parentSku ?? ''))
        .map(row => [row.sku + ':' + row.parentSku, [row.sku, row.parentSku]]));
    const status = code => ({ variationId, status: code });
    if (!pairs.size) return status('no_legacy_main_copy');
    if (pairs.size !== 1 || distinctSkuIds(links).length !== 1) return status('legacy_main_copy_ambiguous');
    const [mainId, copyId] = pairs.values().next().value;
    const mainNumber = productNumber + '_COPY';
    if (mainId === copyId || Buffer.byteLength(mainNumber) > 64) return status('legacy_main_copy_identity_invalid');
    if ((assignments.has(variationId) && assignments.get(variationId) !== mainId)
        || [mainId, copyId].some(id => reserved.has(id) && (id === copyId || reserved.get(id) !== variationId))) {
        return status('draft_override_conflict');
    }
    if (lookup) {
        const [mapped, mainOwner, copyOwner] = await Promise.all([
            lookup('variationId', variationId), lookup('shopwareId', mainId), lookup('shopwareId', copyId),
        ]);
        if ((mapped && mapped.shopwareId !== mainId) || (mainOwner && mainOwner.variationId !== variationId) || copyOwner) {
            return status('draft_override_conflict');
        }
    }
    if (lookupCopy) {
        const [mapped, mainOwner, copyOwner] = await Promise.all([
            lookupCopy('variationId', variationId), lookupCopy('shopwareId', mainId), lookupCopy('shopwareId', copyId),
        ]);
        if ((mapped && mapped.shopwareId !== copyId) || mainOwner || (copyOwner && copyOwner.variationId !== variationId)) {
            return status('legacy_main_copy_mapping_conflict');
        }
    }
    const [source, main, copy] = await Promise.all([
        plentyRead('pim/variations?itemsPerPage=1&with=base,attributeValues&ids=' + variationId),
        shopware.productVariantById(mainId), shopware.productVariantById(copyId),
    ]);
    const [sourceRow] = list(source);
    if (sourceRow?.id !== variationId || sourceRow.base?.itemId !== itemId || sourceRow.base?.isMain !== true
        || !Array.isArray(sourceRow.attributeValues) || !sourceRow.attributeValues.length
        || sourceRow.attributeValues.some(row => !positiveInt(row?.attributeId) || !positiveInt(row?.valueId))
        || new Set(sourceRow.attributeValues.map(row => row.attributeId)).size !== sourceRow.attributeValues.length) {
        return status('legacy_main_copy_source_unverified');
    }
    if (!main || main.parentId !== null || main.productNumber !== mainNumber) return status('legacy_main_copy_parent_unverified');
    if (!copy || copy.parentId !== mainId || copy.productNumber !== productNumber || !Array.isArray(copy.optionIds)
        || copy.optionIds.length !== sourceRow.attributeValues.length || copy.optionIds.some(id => !shopwareId.test(id ?? ''))) {
        return status('legacy_main_copy_variant_unverified');
    }
    return { variationId, status: 'verified_pair', shopwareMainId: mainId, shopwareCopyId: copyId, mainNumber, productNumber,
        sourceOptions: sourceRow.attributeValues.map(({ attributeId, valueId }) => ({ attributeId, valueId }))
            .sort((left, right) => left.attributeId - right.attributeId), optionIds: copy.optionIds };
}

export async function inspectLegacyProducts(draft, input, origin, plentyRead, shopware, catalogueSelection = null) {
    const plan = readPlan(input, catalogueSelection !== null);
    const { revision, configuration: config } = draft;
    const assignments = new Map((config.productOverrides ?? []).map(row => [row.variationId, row.shopwareId]));
    const reserved = new Map([...assignments].filter(([, target]) => target !== null).map(([id, target]) => [target, id]));
    const lookup = productMappingLookup(plentyRead, revision, config.productMappingSetId);
    const lookupCopy = productMappingLookup(plentyRead, revision, config.productCopyMappingSetId, 'copy');
    const skuLookups = new Map();
    const loadLinks = (itemId, variationId) => {
        const key = itemId + ':' + variationId;
        if (!skuLookups.has(key)) skuLookups.set(key, legacySkuLinks(itemId, variationId, plan, plentyRead));
        return skuLookups.get(key);
    };
    const encodedTarget = plan.includeEncodedProductIds
        ? (item, records) => recoverEncodedTarget(item, records, plentyRead, shopware, lookupCopy) : null;
    const entries = [];
    const mainCopies = [];
    for (let offset = 0; offset < plan.items.length; offset += 8) {
        const items = plan.items.slice(offset, offset + 8);
        const errorRow = (item, error) => ({ variationId: item.variationId, status: safeError(error) });
        entries.push(...await Promise.all(items.map(async item => {
            try {
                return await check(item, await loadLinks(item.itemId, item.variationId), assignments, reserved, shopware, lookup, lookupCopy, encodedTarget);
            } catch (error) {
                return errorRow(item, error);
            }
        })));
        if (plan.includeMainCopies) {
            mainCopies.push(...await Promise.all(items.map(async item => {
                try {
                    return await checkMainCopy(item, (await loadLinks(item.itemId, item.variationId)).links,
                        assignments, reserved, plentyRead, shopware, lookup, lookupCopy);
                } catch (error) {
                    return errorRow(item, error);
                }
            })));
        }
    }
    const claims = new Map();
    const claimedBy = [...entries.filter(entry => entry.status === 'matched').map(entry => entry.shopwareId),
        ...mainCopies.filter(pair => pair.status === 'verified_pair').flatMap(pair => [pair.shopwareMainId, pair.shopwareCopyId])];
    for (const target of claimedBy) claims.set(target, (claims.get(target) ?? 0) + 1);
    for (const pair of mainCopies) {
        if (pair.status === 'verified_pair' && [pair.shopwareMainId, pair.shopwareCopyId].some(target => claims.get(target) > 1)) {
            pair.status = 'target_matched_to_multiple_variations';
        }
    }
    const proposedOverrides = [];
    for (const entry of entries) {
        if (entry.status !== 'matched') continue;
        if (claims.get(entry.shopwareId) > 1) {
            entry.status = 'target_matched_to_multiple_variations';
        } else {
            proposedOverrides.push({ variationId: entry.variationId, shopwareId: entry.shopwareId });
        }
    }
    const variantOptions = plan.includeVariantOptions
        ? await inspectLegacyVariantOptions(plan.items, entries, config, plentyRead, shopware,
            async (itemId, variationId) => distinctSkuIds((await loadLinks(itemId, variationId)).links), mainCopies)
        : null;
    const productReferences = plan.includeProductReferences
        ? await inspectLegacyProductReferences(plan.items, entries, config, plentyRead, shopware) : null;
    const report = { revision, connectionKey: config.connectionKey, entries, proposedOverrides,
        ...(catalogueSelection === null ? {} : { catalogueSelection }),
        ...(variantOptions === null ? {} : { variantOptions }), ...(productReferences === null ? {} : { productReferences }),
        ...(plan.includeMainCopies ? { mainCopies } : {}) };
    const reviewId = createHash('sha256').update(JSON.stringify([origin, plan, report])).digest('hex');
    return { ...report, reviewId };
}

export function withReviewedOverrides(draft, report, review) {
    if (report.reviewId !== review?.reviewId || report.revision !== draft.revision) throw new Error('legacy_product_review_stale');
    const selected = review.variationIds ?? [];
    const selectedCopies = review.copyVariationIds ?? [];
    const selectedValues = review.attributeValueIds ?? [];
    const selectedReferences = review.referenceIds ?? [];
    if ((review.saveAsMappingSet !== undefined && typeof review.saveAsMappingSet !== 'boolean')
        || !validSelection(selected, 100) || !validSelection(selectedCopies, 100) || !validSelection(selectedValues, 250) || !Array.isArray(selectedReferences)
        || selectedReferences.length > 250 || new Set(selectedReferences).size !== selectedReferences.length
        || selectedReferences.some(id => typeof id !== 'string' || !legacyReferenceId.test(id))
        || selected.length + selectedCopies.length + selectedValues.length + selectedReferences.length === 0) {
        throw new Error('invalid_legacy_product_review_selection');
    }
    const proposals = new Map(report.proposedOverrides.map(row => [row.variationId, row]));
    const pairs = new Map((report.mainCopies ?? []).filter(row => row.status === 'verified_pair').map(row => [row.variationId, row]));
    const optionProposals = new Map((report.variantOptions?.proposedMappings ?? []).map(row => [Number(row.plentyId), row]));
    const referenceProposals = new Map((report.productReferences?.proposedMappings ?? []).map(row => [row.id, row]));
    if (selected.some(id => !proposals.has(id)) || selectedCopies.some(id => !pairs.has(id)) || selectedValues.some(id => !optionProposals.has(id))
        || selectedReferences.some(id => !referenceProposals.has(id))) {
        throw new Error('legacy_product_review_selection_unverified');
    }
    const config = draft.configuration;
    const overrides = new Map([...(config.productOverrides ?? []), ...selected.map(id => proposals.get(id))]
        .map(row => [row.variationId, row]));
    for (const id of selectedCopies) overrides.set(id, { variationId: id, shopwareId: pairs.get(id).shopwareMainId });
    const productOverrides = [...overrides.values()];
    const variantOption = [...(config.mappings?.variantOption ?? []), ...selectedValues.map(id => optionProposals.get(id))];
    if ((productOverrides.length > 250 && !review.saveAsMappingSet && !selectedCopies.length) || variantOption.length > 250) {
        throw new Error('legacy_product_review_limit');
    }
    const mappings = { ...config.mappings, ...(selectedValues.length ? { variantOption } : {}) };
    const rules = new Map((config.dynamicProperties ?? []).map(row => [row.propertyId, { ...row, values: [...row.values] }]));
    let updatedRules = false;
    let updatedReferences = false;
    for (const id of selectedReferences) {
        const { kind, plentyId, shopwareId, propertyId, language, value } = referenceProposals.get(id);
        if (kind === 'dynamicProperty') {
            const rule = rules.get(propertyId) ?? { propertyId, language, values: [] };
            rule.values.push({ value, shopwareId });
            rules.set(propertyId, rule);
            updatedRules = true;
            continue;
        }
        const rows = [...(mappings[kind] ?? []), { plentyId, shopwareId }];
        if (rows.length > 250) throw new Error('legacy_product_review_limit');
        mappings[kind] = rows;
        updatedReferences = true;
    }
    if (rules.size > 100 || [...rules.values()].reduce((total, rule) => total + rule.values.length, 0) > 1000) {
        throw new Error('legacy_product_review_limit');
    }
    const destinations = new Map([...report.entries.filter(row => row.status === 'already_assigned'), ...productOverrides]
        .map(row => [row.variationId, row.shopwareId]));
    for (const row of report.variantOptions?.variants ?? []) {
        if (row.status === 'confirmed' && selected.includes(row.variationId)
            && destinations.get(row.parentVariationId) !== row.shopwareParentId) {
            throw new Error('legacy_parent_override_required');
        }
    }
    return {
        ...config,
        ...(selected.length || selectedCopies.length ? { productOverrides } : {}),
        ...(selectedCopies.length ? { exportMainVariationCopies: true } : {}),
        ...(selectedValues.length || updatedReferences ? { mappings } : {}),
        ...(updatedRules ? { dynamicProperties: [...rules.values()] } : {}),
    };
}

function validSelection(ids, limit) {
    return Array.isArray(ids) && ids.length <= limit && ids.every(positiveInt) && new Set(ids).size === ids.length;
}

export async function legacyProductReviewTarget(revision, request, environment) {
    if (!revisionPattern.test(revision ?? '')) throw new Error('unexpected_connector_revision');
    const drafts = root + 'setup/drafts';
    const draft = await request(drafts + '/' + revision);
    const config = draft.configuration;
    if (draft.revision !== revision || !config) throw new Error('unexpected_connector_revision');
    const options = { allowPrivateHttp: config.transport === 'lanRelay' };
    const origin = shopwareOrigin(environment.SHOPWARE_CONNECTOR_URL, options);
    if (config.shopwareUrl === null
        ? environment.SHOPWARE_CONNECTOR_CONNECTION_KEY !== config.connectionKey
        : origin !== config.shopwareUrl) throw new Error('unexpected_shopware_target');
    const shopware = new ShopwareAdmin(origin, await shopwareAccessToken(origin, environment, options), options);
    const state = await request(root + 'connections/' + encodeURIComponent(config.connectionKey) + '/state');
    if (state.targetIdentity && await shopware.installationId() !== state.targetIdentity) {
        throw new Error('unexpected_shopware_installation');
    }
    return { draft, origin, shopware, state };
}

export async function reviewLegacyProducts(revision, input, request, environment, review = null) {
    const { draft, origin, shopware } = await legacyProductReviewTarget(revision, request, environment);
    const config = draft.configuration;
    const drafts = root + 'setup/drafts';
    let catalogueSelection = null;
    if (input?.cataloguePage !== undefined) {
        if (input.items !== undefined) throw new Error('invalid_legacy_selection');
        const { catalogueId, page, nextPage, entries } = await catalogueLegacyProductCandidates(revision, input.cataloguePage, request);
        if (catalogueId !== config.catalogueId) throw new Error('legacy_catalogue_candidates_unconfirmed');
        catalogueSelection = { catalogueId, page, nextPage, excluded: entries.filter(row => row.issue !== null) };
        input = { ...input, items: entries.filter(row => row.issue === null).map(({ itemId, variationId, productNumber }) => ({ itemId, variationId, productNumber })) };
    }
    const report = await inspectLegacyProducts(draft, input, origin, request, shopware, catalogueSelection);
    if (review === null) return report;

    const candidate = withReviewedOverrides(draft, report, review);
    if ((review.saveAsMappingSet && review.variationIds?.length) || review.copyVariationIds?.length) {
        const rowMap = new Map();
        for await (const entries of mappingPages(request, config)) {
            for (const row of entries) rowMap.set(row.variationId, row);
        }
        for (const row of candidate.productOverrides) rowMap.set(row.variationId, row);
        const set = await uploadProductMappings(revision, config.connectionKey, [...rowMap.values()], request);
        candidate.productMappingSetId = set.setId;
        delete candidate.productOverrides;
    }
    if (review.copyVariationIds?.length) {
        const copies = new Map();
        for await (const entries of mappingPages(request, { ...config, productMappingSetId: config.productCopyMappingSetId })) {
            for (const row of entries) copies.set(row.variationId, row);
        }
        const selected = new Set(review.copyVariationIds);
        for (const row of report.mainCopies) {
            if (selected.has(row.variationId)) {
                const current = copies.get(row.variationId);
                if (current && current.shopwareId !== row.shopwareCopyId) throw new Error('legacy_main_copy_mapping_conflict');
                copies.set(row.variationId, { variationId: row.variationId, shopwareId: row.shopwareCopyId });
            }
        }
        candidate.productCopyMappingSetId = (await uploadProductMappings(revision, config.connectionKey, [...copies.values()], request)).setId;
    }
    const expected = await request(root + 'setup/preview', candidate);
    if (!revisionPattern.test(expected.revision ?? '') || expected.state !== 'draft'
        || expected.configuration?.connectionKey !== config.connectionKey) throw new Error('legacy_product_draft_not_confirmed');
    const saved = await request(drafts, expected.configuration);
    if (saved.revision !== expected.revision || saved.state !== 'draft'
        || JSON.stringify(saved.configuration) !== JSON.stringify(expected.configuration)) {
        throw new Error('legacy_product_draft_not_confirmed');
    }
    return { connectionKey: config.connectionKey, baseRevision: revision, draftRevision: saved.revision,
        reviewId: report.reviewId, ...(review.variationIds ? { variationIds: review.variationIds } : {}),
        ...(review.copyVariationIds ? { copyVariationIds: review.copyVariationIds } : {}),
        ...(review.attributeValueIds ? { attributeValueIds: review.attributeValueIds } : {}),
        ...(review.referenceIds ? { referenceIds: review.referenceIds } : {}), released: false };
}

async function main(args) {
    const [revision, sourceFile, action, reviewFile, ...extra] = args;
    if (!revisionPattern.test(revision ?? '') || !sourceFile || extra.length > 0
        || (action !== undefined && (action !== '--apply-review' || !reviewFile))) {
        throw new Error('usage_legacy_product_preflight_requires_revision_and_input');
    }
    const input = JSON.parse(await readFile(sourceFile, 'utf8'));
    const review = reviewFile === undefined ? null : JSON.parse(await readFile(reviewFile, 'utf8'));
    if (reviewFile !== undefined && review === null) throw new Error('invalid_legacy_product_review_selection');
    const request = legacySettingsApi(process.env.PLENTY_CONNECTOR_URL ?? '', process.env.PLENTY_CONNECTOR_TOKEN);
    console.log(JSON.stringify(await reviewLegacyProducts(revision, input, request, process.env, review)));
}

function safeError(error) {
    return error instanceof Error && /^[a-zA-Z0-9_:.]{1,140}$/.test(error.message)
        ? error.message : 'legacy_product_preflight_failed';
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    try {
        await main(process.argv.slice(2));
    } catch (error) {
        process.stderr.write(safeError(error) + '\n');
        process.exitCode = 1;
    }
}

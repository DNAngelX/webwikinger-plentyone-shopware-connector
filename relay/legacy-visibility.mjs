// SPDX-License-Identifier: GPL-3.0-only

import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { catalogueOwnershipScope } from './cross-selling.mjs';
import { inspectLegacyProducts, legacyProductReviewTarget } from './legacy-product-preflight.mjs';
import { legacySettingsApi } from './legacy-settings.mjs';
import { productMappingLookup } from './product-mappings.mjs';

const root = 'webwikinger-shopware/v1/';
const uuid = /^[a-f0-9]{32}$/;
const revisionPattern = /^[a-f0-9]{64}$/;
const adoptionStatuses = ['ready', 'already_managed'];
const safeError = error => /^[a-zA-Z0-9_:.]{1,140}$/.test(error?.message ?? '') ? error.message : 'legacy_visibility_review_failed';

async function productMarkets(items, request) {
    const markets = new Map();
    for (let offset = 0; offset < items.length; offset += 50) {
        const batch = new Map(items.slice(offset, offset + 50).map(row => [row.variationId, row.itemId]));
        const data = await request('pim/variations?itemsPerPage=50&with=base,markets&ids=' + [...batch.keys()].join(','));
        if (!Array.isArray(data?.entries) || data.isLastPage !== true) throw new Error('legacy_visibility_market_data_unavailable');
        for (const row of data.entries) {
            if (!batch.has(row.id) || markets.has(row.id) || row.base?.itemId !== batch.get(row.id)) {
                throw new Error('legacy_visibility_market_data_unavailable');
            }
            const ids = Array.isArray(row.markets) ? row.markets.map(value => {
                const id = value?.marketId;
                return typeof id === 'number' || (typeof id === 'string' && /^\d+(?:\.\d+)?$/.test(id)) ? Number(id) : NaN;
            }) : null;
            markets.set(row.id, ids?.every(id => Number.isFinite(id) && id >= 0) ? new Set(ids) : null);
        }
    }
    return markets;
}

export function compareLegacyVisibility(product, channels, markets, snapshot, confirmedOverride) {
    const entries = [];
    const present = new Map(snapshot.entries.map(row => [row.salesChannelId, row]));
    for (const [salesChannelId, plentyReferrerId] of channels) {
        const record = present.get(salesChannelId);
        const inPlenty = markets.has(plentyReferrerId);
        if (!record && !inPlenty) continue;
        const base = { ...product, salesChannelId, plentyReferrerId, inPlenty };
        if (!record) {
            entries.push({ ...base, status: snapshot.parentId && present.size === 0 ? 'inherited_visibility_unverified' : 'plenty_only' });
        } else {
            const { visibilityId, visibility, ownership } = record;
            const status = matchVisibility(visibility, ownership, inPlenty, confirmedOverride);
            entries.push({ ...base, visibilityId, visibility, status });
        }
    }
    for (const record of snapshot.entries) {
        if (!channels.has(record.salesChannelId)) {
            const { salesChannelId, visibilityId, visibility } = record;
            entries.push({ ...product, salesChannelId, visibilityId, visibility, status: 'unmapped_shopware_channel' });
        }
    }
    return entries.sort((a, b) => a.salesChannelId.localeCompare(b.salesChannelId));
}

function matchVisibility(visibility, ownership, inPlenty, confirmedOverride) {
    if (visibility !== 30) return 'restricted_visibility';
    if (ownership === 'foreign' || ownership === 'changed') return 'visibility_ownership_conflict';
    if (!inPlenty) return 'shopware_only';
    if (!confirmedOverride) return 'product_override_required';
    return ownership === 'managed' ? 'already_managed' : 'ready';
}

export async function inspectLegacyVisibility(draft, productReport, input, scope, request, shopware) {
    const confirmed = new Map(productReport.entries.filter(row => ['matched', 'already_assigned'].includes(row.status))
        .map(row => [row.variationId, row.shopwareId]));
    const selected = input.items.filter(row => confirmed.has(row.variationId)).sort((a, b) => a.variationId - b.variationId);
    const { channelAssignments, productOverrides } = draft.configuration;
    const channels = new Map(channelAssignments.map(row => [row.shopwareSalesChannelId, row.plentyReferrerId]));
    if ([...channels.keys()].some(id => !uuid.test(id))) throw new Error('legacy_visibility_channel_invalid');
    const overrides = new Map((productOverrides ?? []).map(row => [row.variationId, row.shopwareId]));
    const lookup = productMappingLookup(request, draft.revision, draft.configuration.productMappingSetId);
    const source = await productMarkets(selected, request);
    const products = [];
    const entries = [];
    for (let offset = 0; offset < selected.length; offset += 8) {
        const checked = await Promise.all(selected.slice(offset, offset + 8).map(async ({ variationId, productNumber }) => {
            const productId = confirmed.get(variationId);
            const item = { variationId, productId, productNumber };
            const markets = source.get(variationId);
            if (!markets) return { ...item, status: 'legacy_visibility_market_data_unavailable' };
            try {
                const snapshot = await shopware.legacyProductVisibility(productId, productNumber, scope);
                const target = lookup ? (await lookup('variationId', variationId))?.shopwareId : overrides.get(variationId);
                return { ...item, status: 'checked', rows: compareLegacyVisibility(item, channels, markets, snapshot, target === productId) };
            } catch (error) {
                return { ...item, status: safeError(error) };
            }
        }));
        for (const { rows, ...item } of checked) {
            products.push(item);
            entries.push(...(rows ?? []));
        }
    }
    return { products, entries };
}

function verifyApproval(report, approval) {
    if (approval?.reviewId !== report.reviewId) throw new Error('legacy_visibility_review_stale');
    if (report.adoptionBlocker) throw new Error(report.adoptionBlocker);
    const selected = approval.visibilityIds;
    if (!Array.isArray(selected) || selected.length < 1 || selected.length > 250
        || selected.some(id => typeof id !== 'string' || !uuid.test(id)) || new Set(selected).size !== selected.length) {
        throw new Error('legacy_visibility_selection_invalid');
    }
    const available = report.entries.filter(row => adoptionStatuses.includes(row.status));
    const byId = new Map(available.map(row => [row.visibilityId, row]));
    if (byId.size !== available.length || selected.some(id => !byId.has(id))) {
        throw new Error('legacy_visibility_selection_unverified');
    }
    return selected.map(id => byId.get(id));
}

export async function reviewLegacyVisibility(revision, input, request, environment, approval = null) {
    const { draft, origin, shopware, state } = await legacyProductReviewTarget(revision, request, environment);
    const config = draft.configuration;
    const selection = { items: input?.items, legacyMarketId: input?.legacyMarketId, legacyAccountId: input?.legacyAccountId };
    const proof = await inspectLegacyProducts(draft, selection, origin, request, shopware);
    const installationId = await shopware.installationId();
    if (state.targetIdentity && state.targetIdentity !== installationId) throw new Error('unexpected_shopware_installation');
    const scope = catalogueOwnershipScope(new URL(environment.PLENTY_CONNECTOR_URL).origin, config.connectionKey);
    const { products, entries } = await inspectLegacyVisibility(draft, proof, selection, scope, request, shopware);
    const paused = state.connectionKey === config.connectionKey && state.status === 'paused' && state.revision === revision
        && revisionPattern.test(state.stateVersion ?? '');
    const enabled = config.jobs.products === true && config.exportProductVisibility === true && config.channelAssignments.length > 0;
    const adoptionBlocker = !paused ? 'legacy_visibility_paused_revision_required' : !enabled ? 'legacy_visibility_export_required' : null;
    const report = { revision, connectionKey: config.connectionKey, installationId, canAdopt: adoptionBlocker === null,
        ...(adoptionBlocker ? { adoptionBlocker } : {}), products, entries };
    // Recording ownership leaves the visibility unchanged, so the same reviewed selection can be retried.
    const fingerprint = entries.map(row => row.status === 'already_managed' ? { ...row, status: 'ready' } : row);
    report.reviewId = createHash('sha256').update(JSON.stringify([proof.reviewId, state.stateVersion, installationId, products, fingerprint])).digest('hex');
    if (approval === null) return report;

    const selected = verifyApproval(report, approval);
    const byProduct = new Map();
    for (const row of selected) {
        if (!byProduct.has(row.productId)) byProduct.set(row.productId, []);
        byProduct.get(row.productId).push(row);
    }
    const adopted = [];
    for (const [productId, rows] of byProduct) {
        const item = selection.items.find(row => row.variationId === rows[0].variationId);
        const markets = (await productMarkets([item], request)).get(item.variationId);
        if (rows.some(row => !markets?.has(row.plentyReferrerId))) throw new Error('legacy_visibility_review_stale');
        const current = await request(root + 'connections/' + encodeURIComponent(config.connectionKey) + '/state');
        if (current.connectionKey !== config.connectionKey || current.status !== 'paused' || current.revision !== revision
            || current.stateVersion !== state.stateVersion
            || current.targetIdentity !== state.targetIdentity || await shopware.installationId() !== installationId) {
            throw new Error('legacy_visibility_connection_changed');
        }
        const checked = rows.map(({ salesChannelId, visibilityId }) => ({ salesChannelId, visibilityId }));
        const result = await shopware.legacyProductVisibility(productId, rows[0].productNumber, scope, checked);
        adopted.push(...result.adopted.map(row => ({ productId, ...row })));
    }
    return { connectionKey: config.connectionKey, revision, reviewId: report.reviewId, adopted };
}

async function main(args) {
    const [revision, sourceFile, action, reviewFile, ...extra] = args;
    if (!revisionPattern.test(revision ?? '') || !sourceFile || extra.length
        || (action !== undefined && (action !== '--adopt-review' || !reviewFile))) {
        throw new Error('usage_legacy_visibility_requires_revision_and_input');
    }
    const selection = JSON.parse(await readFile(sourceFile, 'utf8'));
    const approval = reviewFile === undefined ? null : JSON.parse(await readFile(reviewFile, 'utf8'));
    if (reviewFile && approval === null) throw new Error('legacy_visibility_selection_invalid');
    const request = legacySettingsApi(process.env.PLENTY_CONNECTOR_URL ?? '', process.env.PLENTY_CONNECTOR_TOKEN);
    console.log(JSON.stringify(await reviewLegacyVisibility(revision, selection, request, process.env, approval)));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    try {
        await main(process.argv.slice(2));
    } catch (error) {
        process.stderr.write(safeError(error) + '\n');
        process.exitCode = 1;
    }
}

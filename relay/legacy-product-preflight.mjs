// SPDX-License-Identifier: GPL-3.0-only

import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { ShopwareAdmin, shopwareOrigin, shopwareAccessToken } from './shopware.mjs';

const shopwareId = /^[a-f0-9]{32}$/;
const positiveInt = value => Number.isSafeInteger(value) && value > 0;

function readPlan(input) {
    const { legacyMarketId, legacyAccountId, items } = input;
    if (typeof legacyMarketId !== 'number' || !Number.isFinite(legacyMarketId) || legacyMarketId <= 0
        || !Number.isSafeInteger(legacyAccountId) || legacyAccountId < 0
        || !Array.isArray(items) || items.length < 1 || items.length > 100) {
        throw new Error('invalid_legacy_selection');
    }
    const variations = new Set();
    for (const { itemId, variationId, productNumber } of items) {
        if (!positiveInt(itemId) || !positiveInt(variationId) || variations.has(variationId)
            || typeof productNumber !== 'string' || productNumber.trim() !== productNumber
            || productNumber === '' || Buffer.byteLength(productNumber) > 64) {
            throw new Error('invalid_legacy_product_selection');
        }
        variations.add(variationId);
    }
    return { legacyMarketId, legacyAccountId, items };
}

function list(data) {
    if (Array.isArray(data)) return data;
    if (!Array.isArray(data?.entries) || data.isLastPage === false) throw new Error('incomplete_legacy_sku_list');
    return data.entries;
}

async function check(item, plan, assignments, reserved, plentyRead, shopware) {
    const { itemId, variationId, productNumber } = item;
    const rows = list(await plentyRead('items/' + itemId + '/variations/' + variationId + '/variation_skus'));
    const candidates = [...new Set(rows.filter(row => Number(row.variationId) === variationId
        && !row.deletedAt && String(row.status ?? '').toUpperCase() !== 'INACTIVE'
        && row.marketId != null && Number(row.marketId) === plan.legacyMarketId
        && row.accountId != null && Number(row.accountId) === plan.legacyAccountId
        && shopwareId.test(row.sku ?? '')).map(row => row.sku))];
    if (candidates.length === 0) return { variationId, status: 'no_legacy_sku' };
    if (candidates.length > 1) return { variationId, status: 'legacy_sku_ambiguous' };
    const [target] = candidates;
    if ((assignments.has(variationId) && assignments.get(variationId) !== target)
        || (reserved.has(target) && reserved.get(target) !== variationId)) {
        return { variationId, shopwareId: target, status: 'draft_override_conflict' };
    }
    const actual = await shopware.productNumberById(target);
    if (actual === null) return { variationId, shopwareId: target, status: 'target_missing' };
    if (actual !== productNumber) return { variationId, shopwareId: target, status: 'target_number_mismatch' };
    return { variationId, shopwareId: target, status: assignments.has(variationId) ? 'already_assigned' : 'matched' };
}

export async function inspectLegacyProducts(draft, input, origin, plentyRead, shopware) {
    const plan = readPlan(input);
    const { revision, configuration: config } = draft;
    const assignments = new Map((config.productOverrides ?? []).map(row => [row.variationId, row.shopwareId]));
    const reserved = new Map([...assignments].filter(([, target]) => target !== null).map(([id, target]) => [target, id]));
    const entries = [];
    for (const item of plan.items) {
        try {
            entries.push(await check(item, plan, assignments, reserved, plentyRead, shopware));
        } catch (error) {
            entries.push({ variationId: item.variationId, status: safeError(error) });
        }
    }
    const claims = new Map();
    for (const entry of entries) {
        if (entry.status === 'matched') {
            claims.set(entry.shopwareId, (claims.get(entry.shopwareId) ?? 0) + 1);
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
    const report = { revision, connectionKey: config.connectionKey, entries, proposedOverrides };
    const reviewId = createHash('sha256').update(JSON.stringify([origin, plan, report])).digest('hex');
    return { ...report, reviewId };
}

export function withReviewedOverrides(draft, report, review) {
    if (report.reviewId !== review?.reviewId) throw new Error('legacy_product_review_stale');
    const selected = review.variationIds;
    if (!Array.isArray(selected) || selected.length < 1 || selected.length > 100
        || !selected.every(positiveInt) || new Set(selected).size !== selected.length) {
        throw new Error('invalid_legacy_product_review_selection');
    }
    const proposals = new Map(report.proposedOverrides.map(row => [row.variationId, row]));
    if (selected.some(id => !proposals.has(id))) throw new Error('legacy_product_review_selection_unverified');
    return {
        ...draft.configuration,
        productOverrides: [...(draft.configuration.productOverrides ?? []), ...selected.map(id => proposals.get(id))],
    };
}

async function main(args) {
    const [revision, sourceFile, action, reviewFile, ...extra] = args;
    if (!/^[a-f0-9]{64}$/.test(revision ?? '') || !sourceFile || extra.length > 0
        || (action !== undefined && (action !== '--apply-review' || !reviewFile))) {
        throw new Error('usage_legacy_product_preflight_requires_revision_and_input');
    }
    const input = JSON.parse(await readFile(sourceFile, 'utf8'));
    const review = reviewFile === undefined ? null : JSON.parse(await readFile(reviewFile, 'utf8'));
    const plenty = new URL(process.env.PLENTY_CONNECTOR_URL ?? '');
    const token = process.env.PLENTY_CONNECTOR_TOKEN;
    if (plenty.protocol !== 'https:' || plenty.username || plenty.password || plenty.hash || plenty.search
        || plenty.pathname !== '/' || !token) throw new Error('invalid_plenty_configuration');
    const request = async (path, body) => {
        const headers = { Accept: 'application/json', Authorization: 'Bearer ' + token };
        const options = { headers, redirect: 'error', signal: AbortSignal.timeout(20000) };
        if (body !== undefined) {
            headers['Content-Type'] = 'application/json';
            options.method = 'POST';
            options.body = JSON.stringify(body);
        }
        const response = await fetch(new URL('/rest/' + path, plenty), options);
        if (!response.ok) throw new Error('plenty_http_' + response.status);
        return response.json();
    };
    const drafts = 'webwikinger-shopware/v1/setup/drafts';
    const draft = await request(drafts + '/' + revision);
    const config = draft.configuration;
    if (draft.revision !== revision || !config) throw new Error('unexpected_connector_revision');
    const options = { allowPrivateHttp: config.transport === 'lanRelay' };
    const origin = shopwareOrigin(process.env.SHOPWARE_CONNECTOR_URL, options);
    if (config.shopwareUrl === null
        ? process.env.SHOPWARE_CONNECTOR_CONNECTION_KEY !== config.connectionKey
        : origin !== config.shopwareUrl) throw new Error('unexpected_shopware_target');
    const shopware = new ShopwareAdmin(origin, await shopwareAccessToken(origin, process.env, options), options);
    const report = await inspectLegacyProducts(draft, input, origin, request, shopware);
    if (reviewFile === undefined) {
        console.log(JSON.stringify(report));
        return;
    }

    const candidate = withReviewedOverrides(draft, report, review);
    const saved = await request(drafts, candidate);
    const savedOverrides = new Map((saved.configuration?.productOverrides ?? []).map(row => [row.variationId, row.shopwareId]));
    if (!/^[a-f0-9]{64}$/.test(saved.revision ?? '') || saved.state !== 'draft'
        || saved.configuration?.connectionKey !== config.connectionKey || savedOverrides.size !== candidate.productOverrides.length
        || candidate.productOverrides.some(row => savedOverrides.get(row.variationId) !== row.shopwareId)) {
        throw new Error('legacy_product_draft_not_confirmed');
    }
    console.log(JSON.stringify({ connectionKey: config.connectionKey, baseRevision: revision, draftRevision: saved.revision,
        reviewId: report.reviewId, variationIds: review.variationIds, released: false }));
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

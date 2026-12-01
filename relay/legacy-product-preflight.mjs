// SPDX-License-Identifier: GPL-3.0-only

import { readFile } from 'node:fs/promises';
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

try {
    const [revision, sourceFile, ...extra] = process.argv.slice(2);
    if (!/^[a-f0-9]{64}$/.test(revision ?? '') || !sourceFile || extra.length > 0) {
        throw new Error('usage_legacy_product_preflight_requires_revision_and_input');
    }
    const plan = readPlan(JSON.parse(await readFile(sourceFile, 'utf8')));
    const plenty = new URL(process.env.PLENTY_CONNECTOR_URL ?? '');
    const token = process.env.PLENTY_CONNECTOR_TOKEN;
    if (plenty.protocol !== 'https:' || plenty.username || plenty.password || plenty.hash || plenty.search
        || plenty.pathname !== '/' || !token) throw new Error('invalid_plenty_configuration');
    const plentyRead = async path => {
        const response = await fetch(new URL('/rest/' + path, plenty), {
            headers: { Accept: 'application/json', Authorization: 'Bearer ' + token },
            redirect: 'error', signal: AbortSignal.timeout(20000),
        });
        if (!response.ok) throw new Error('plenty_http_' + response.status);
        return response.json();
    };
    const draft = await plentyRead('webwikinger-shopware/v1/setup/drafts/' + revision);
    const config = draft.configuration;
    if (draft.revision !== revision || !config) throw new Error('unexpected_connector_revision');
    const options = { allowPrivateHttp: config.transport === 'lanRelay' };
    const origin = shopwareOrigin(process.env.SHOPWARE_CONNECTOR_URL, options);
    if (config.shopwareUrl === null
        ? process.env.SHOPWARE_CONNECTOR_CONNECTION_KEY !== config.connectionKey
        : origin !== config.shopwareUrl) throw new Error('unexpected_shopware_target');
    const client = new ShopwareAdmin(origin, await shopwareAccessToken(origin, process.env, options), options);

    const assignments = new Map((config.productOverrides ?? []).map(row => [row.variationId, row.shopwareId]));
    const reserved = new Map([...assignments].filter(([, target]) => target !== null).map(([id, target]) => [target, id]));
    const entries = [];
    for (const item of plan.items) {
        try {
            entries.push(await check(item, plan, assignments, reserved, plentyRead, client));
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
    console.log(JSON.stringify({ revision, connectionKey: config.connectionKey, entries, proposedOverrides }));
} catch (error) {
    process.stderr.write(safeError(error) + '\n');
    process.exitCode = 1;
}

function safeError(error) {
    return error instanceof Error && /^[a-zA-Z0-9_:.]{1,140}$/.test(error.message)
        ? error.message : 'legacy_product_preflight_failed';
}

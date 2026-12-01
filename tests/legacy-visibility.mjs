// SPDX-License-Identifier: GPL-3.0-only

import assert from 'node:assert/strict';
import test from 'node:test';
import { compareLegacyVisibility, reviewLegacyVisibility } from '../relay/legacy-visibility.mjs';

const hex = n => n.toString(16).padStart(32, '0');
const product = { variationId: 17, productId: hex(50), productNumber: 'LEGACY-17' };
const configured = new Map(Array.from({ length: 5 }, (_, i) => [hex(i + 1), i + 1]));
const record = (channel, level = 30, ownership = 'unclaimed') => ({
    salesChannelId: hex(channel), visibilityId: hex(channel + 20), visibility: level, ownership,
});

test('only mapped full visibility with a corresponding PlentyONE market and product override can be adopted', () => {
    const snapshot = { parentId: null, entries: [record(1), record(2, 20), record(3), record(4, 30, 'foreign'), record(8)] };
    const markets = new Set([1, 2, 4, 5]);
    const rows = compareLegacyVisibility(product, configured, markets, snapshot, true);
    assert.deepEqual(rows.map(row => row.status), ['ready', 'restricted_visibility', 'shopware_only',
        'visibility_ownership_conflict', 'plenty_only', 'unmapped_shopware_channel']);
    assert.equal(compareLegacyVisibility(product, configured, markets, snapshot, false)[0].status, 'product_override_required');
    assert.equal(compareLegacyVisibility(product, configured, new Set([1]), { parentId: hex(11), entries: [] }, true)[0].status,
        'inherited_visibility_unverified');
});

test('a paused review can be repeated after adoption and rejects changed markets or unselected visibility', async () => {
    const revision = 'a'.repeat(64), origin = 'https://shop.invalid', key = 'legacy-visibility';
    const installationId = hex(80);
    const configuration = { connectionKey: key, transport: 'direct', shopwareUrl: origin,
        channelAssignments: [{ shopwareSalesChannelId: hex(1), plentyReferrerId: 6.1 },
            { shopwareSalesChannelId: hex(2), plentyReferrerId: 8 }],
        productOverrides: [{ variationId: product.variationId, shopwareId: product.productId }],
        exportProductVisibility: true, jobs: { products: true } };
    const environment = { SHOPWARE_CONNECTOR_URL: origin, SHOPWARE_ACCESS_TOKEN: 'test',
        PLENTY_CONNECTOR_URL: 'https://plenty.invalid' };
    const input = { legacyMarketId: 12.5, legacyAccountId: 1,
        items: [{ itemId: 5, variationId: product.variationId, productNumber: product.productNumber }] };
    let active = false, markets = [{ marketId: '6.10' }], ledger = 'unclaimed', writes = 0;
    const plenty = async path => {
        if (path.endsWith('/' + revision)) return { revision, configuration };
        if (path.endsWith('/state')) return { connectionKey: key, revision, stateVersion: 'b'.repeat(64),
            status: active ? 'active' : 'paused', targetIdentity: installationId };
        if (path.startsWith('pim/variations?')) return { isLastPage: true,
            entries: [{ id: product.variationId, base: { itemId: 5 }, markets }] };
        assert.ok(path.endsWith('/variation_skus'));
        return [{ sku: product.productId, variationId: product.variationId, marketId: 12.5, accountId: 1 }];
    };
    const fetchImpl = globalThis.fetch;
    try {
        globalThis.fetch = async (target, options) => {
            const url = new URL(target);
            assert.equal(url.origin, origin);
            if (url.pathname.endsWith('/installation')) return Response.json({ installationId });
            if (url.pathname === '/api/product/' + product.productId) return Response.json({ data: {
                id: product.productId, productNumber: product.productNumber,
            } });
            assert.ok(url.pathname.endsWith('/legacy-visibility'));
            if (options.method === 'PUT') {
                const { entries, productNumber } = JSON.parse(options.body);
                assert.equal(productNumber, product.productNumber);
                assert.deepEqual(entries, [{ salesChannelId: hex(1), visibilityId: hex(21) }]);
                writes++;
                ledger = 'managed';
                return Response.json({ productId: product.productId, scope: JSON.parse(options.body).scope, parentId: null, adopted: entries });
            }
            return Response.json({ productId: product.productId, scope: url.searchParams.get('scope'), parentId: null,
                entries: [record(1, 30, ledger), record(2, 20)] });
        };
        const run = review => reviewLegacyVisibility(revision, input, plenty, environment, review);
        const report = await run();
        assert.equal(report.canAdopt, true);
        const approval = { reviewId: report.reviewId, visibilityIds: [hex(21)] };
        await assert.rejects(() => run({ ...approval, visibilityIds: [hex(22)] }), /legacy_visibility_selection_unverified/);
        assert.equal(writes, 0);
        const applied = await run(approval);
        assert.equal((await run()).entries[0].status, 'already_managed');
        assert.deepEqual(await run(approval), applied);
        active = true;
        await assert.rejects(() => run(approval), /legacy_visibility_paused_revision_required/);
        active = false;
        markets = [];
        await assert.rejects(() => run(approval), /legacy_visibility_review_stale/);
        assert.equal(writes, 2);
    } finally {
        globalThis.fetch = fetchImpl;
    }
});

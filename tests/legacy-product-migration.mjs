// SPDX-License-Identifier: GPL-3.0-only

import assert from 'node:assert/strict';
import { inspectLegacyProducts, withReviewedOverrides } from '../relay/legacy-product-preflight.mjs';

const origin = 'https://shop.example.invalid';
const mapped = '1'.repeat(32);
const target = '2'.repeat(32);
const draft = { revision: 'a'.repeat(64), configuration: {
    connectionKey: 'legacy-test', label: 'Preserve settings', jobs: { products: false },
    productOverrides: [{ variationId: 12, shopwareId: mapped }, { variationId: 15, shopwareId: null }],
} };
const selection = { legacyMarketId: 7.25, legacyAccountId: 4, items: [
    { itemId: 10, variationId: 13, productNumber: 'LEGACY-13' },
    { itemId: 10, variationId: 14, productNumber: 'LEGACY-14' },
    { itemId: 10, variationId: 15, productNumber: 'LEGACY-15' },
] };
const sku = (variationId, value) => ({ variationId, marketId: 7.25, accountId: 4, sku: value });
const skus = { 13: [sku(13, target)], 14: [sku(14, mapped)], 15: [sku(15, target)] };
const plentyRead = async path => skus[path.split('/')[3]];
const shopware = { productNumberById: async id => id === target ? 'LEGACY-13' : null };
const report = await inspectLegacyProducts(draft, selection, origin, plentyRead, shopware);
assert.deepEqual(report.entries.map(row => row.status), ['matched', 'draft_override_conflict', 'draft_override_conflict']);
assert.match(report.reviewId, /^[a-f0-9]{64}$/);
assert.equal(report.reviewId, (await inspectLegacyProducts(draft, selection, origin, plentyRead, shopware)).reviewId);

const review = { reviewId: report.reviewId, variationIds: [13] };
const next = withReviewedOverrides(draft, report, review);
assert.deepEqual(next, { ...draft.configuration, productOverrides: [
    ...draft.configuration.productOverrides, { variationId: 13, shopwareId: target },
] });
assert.equal(draft.configuration.productOverrides.length, 2);
assert.throws(() => withReviewedOverrides(draft, report, { ...review, variationIds: [14] }), /selection_unverified/);
assert.throws(() => withReviewedOverrides(draft, report, { ...review, variationIds: [13, 13] }), /invalid_legacy_product_review_selection/);

const changed = await inspectLegacyProducts(draft, selection, origin, plentyRead, { productNumberById: async () => null });
assert.equal(changed.entries[0].status, 'target_missing');
assert.throws(() => withReviewedOverrides(draft, changed, review), /review_stale/);
const otherTarget = await inspectLegacyProducts(draft, selection, 'https://other.example.invalid', plentyRead, shopware);
assert.throws(() => withReviewedOverrides(draft, otherTarget, review), /review_stale/);

console.log('Legacy review copies only verified selections and preserves existing settings and exclusions.');

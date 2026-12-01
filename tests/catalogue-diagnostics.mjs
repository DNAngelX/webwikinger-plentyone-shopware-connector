// SPDX-License-Identifier: GPL-3.0-only

import assert from 'node:assert/strict';
import { catalogueObservations, publishObservations } from '../relay/catalogue-diagnostics.mjs';

const row = { variationId: 7, productNumber: 'TEST-7', shopwareProductId: '2'.repeat(32), issues: [] };
const invalid = { ...row, variationId: 8, productNumber: undefined, shopwareProductId: undefined, issues: ['name_required'] };
const excluded = { ...row, variationId: 9, excluded: true };
const productFailed = catalogueObservations([row, invalid, excluded], {
    job: 'catalogue', confirmed: [], failed: [{ id: row.shopwareProductId, code: 'mapped_product_number_mismatch' }],
}, new Set());
assert.deepEqual(productFailed.map(({ variationId, phase, errors }) => [variationId, phase, errors.map(item => item.code)]), [
    [7, 'validation', []], [7, 'product', ['mapped_product_number_mismatch']], [8, 'validation', ['name_required']],
]);
assert.equal(productFailed[2].productNumber, '');

const mediaWaiting = catalogueObservations([row], { job: 'images', confirmed: [], failed: [], images: { failed: [] } }, new Set());
assert.deepEqual(mediaWaiting.map(result => result.phase), ['validation']);
const mediaFailed = catalogueObservations([row], { job: 'images', confirmed: [], failed: [],
    images: { failed: [{ productId: row.shopwareProductId, code: 'plenty_image_http_503', imageId: 22 }] },
}, new Set());
assert.deepEqual(mediaFailed[1].errors, [{ code: 'plenty_image_http_503', imageId: 22 }]);
const mediaConfirmed = catalogueObservations([row], { job: 'images', confirmed: [{ id: row.shopwareProductId }], failed: [],
    images: { failed: [] },
}, new Set([row.shopwareProductId]));
assert.deepEqual(mediaConfirmed.map(({ phase, errors }) => [phase, errors]), [['validation', []], ['media', []]]);

const posted = [];
const result = await publishObservations(async (_path, body) => {
    posted.push(body);
    if (posted.length === 1) throw new Error('plenty_http_409');
    return { updated: body.entries.length };
}, '/catalogue-diagnostics', { runKey: '2'.repeat(32), page: 1, observedAt: 123, entries: Array(126).fill(productFailed[0]) });
assert.deepEqual(posted[0], posted[1], 'A retry sends the identical segment');
assert.deepEqual(posted.map(body => body.segment), [1, 1, 2]);
assert.deepEqual(result, { updated: 126 });
console.log('Catalogue diagnostics tests passed.');

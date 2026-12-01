// SPDX-License-Identifier: GPL-3.0-only

import assert from 'node:assert/strict';
import { catalogueIssueCounts, catalogueObservations, collectRunIssues, publishObservations } from '../relay/catalogue-diagnostics.mjs';
import { retryOutcomes } from '../relay/catalogue-retry-outcomes.mjs';
import { automationGuard } from '../relay/automation-guard.mjs';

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
const visibilityWarning = catalogueObservations([row], { confirmed: [{ id: row.shopwareProductId, visibilityRestricted: true }], failed: [] }, new Set());
assert.deepEqual(visibilityWarning.find(entry => entry.phase === 'product').errors, [{ code: 'product_visibility_manually_restricted' }]);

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

const counts = catalogueIssueCounts([...productFailed, ...mediaFailed, { phase: 'validation',
    errors: [{ code: 'name_required' }, { code: 'name_required' }, { code: 'untrusted message' }] }]);
assert.deepEqual(counts, [
    { phase: 'product', code: 'mapped_product_number_mismatch', count: 1 },
    { phase: 'validation', code: 'name_required', count: 2 },
    { phase: 'media', code: 'plenty_image_http_503', count: 1 },
]);
const issues = collectRunIssues();
issues.add(counts);
issues.add([{ phase: 'media', code: 'plenty_image_http_503', count: 3 }]);
assert.deepEqual(issues.report(), { entries: [{ phase: 'media', code: 'plenty_image_http_503', count: 4 }, counts[1], counts[0]], otherCount: 0 });
issues.add(Array.from({ length: 19 }, (_, index) => ({ phase: 'product', code: 'issue_' + index, count: 1 })));
assert.equal(issues.report().entries.length, 20);
assert.equal(issues.report().otherCount, 2);

const posted = [];
const result = await publishObservations(async (_path, body) => {
    posted.push(body);
    if (posted.length === 1) throw new Error('plenty_http_409');
    return { updated: body.entries.length };
}, '/catalogue-diagnostics', { runKey: '2'.repeat(32), page: 1, observedAt: 123, entries: Array(126).fill(productFailed[0]) });
assert.deepEqual(posted[0], posted[1], 'A retry sends the identical segment');
assert.deepEqual(posted.map(body => body.segment), [1, 1, 2]);
assert.deepEqual(result, { updated: 126 });
const rows = [
    row, invalid, excluded,
    { ...row, variationId: 10, shopwareProductId: '4'.repeat(32) },
    { ...row, variationId: 11, shopwareProductId: '5'.repeat(32) },
];
const outcomes = retryOutcomes([7, 8, 9, 10, 11, 12], rows, {
    job: 'images',
    failed: [],
    confirmed: [{ id: row.shopwareProductId }, { id: '5'.repeat(32) }],
    images: { failed: [{ productId: '4'.repeat(32), code: 'plenty_image_http_503' }] },
}, new Set(['5'.repeat(32)]), new Set([row.shopwareProductId]));
assert.deepEqual(outcomes, [
    { variationId: 7, status: 'waiting' },
    { variationId: 8, status: 'failed', code: 'name_required' },
    { variationId: 9, status: 'excluded' },
    { variationId: 10, status: 'failed', code: 'plenty_image_http_503' },
    { variationId: 11, status: 'confirmed' },
    { variationId: 12, status: 'missing' },
]);
const claim = { id: 'a'.repeat(64), revision: 'b'.repeat(64), job: 'images' };
const workerKey = 'c'.repeat(32);
const env = { PLENTY_AUTOMATION_ID: claim.id, PLENTY_AUTOMATION_WORKER: workerKey };
const guard = automationGuard(async (path, body) => {
    assert.equal(path, 'plugin/connections/test/automation/renew');
    assert.deepEqual(body, { id: claim.id, workerKey });
    return { claim };
}, 'plugin/', 'test', claim.revision, claim.job, env);
await guard();
const wrongClaim = automationGuard(async () => ({ claim: { ...claim, job: 'orders' } }),
    'plugin/', 'test', claim.revision, claim.job, env);
await assert.rejects(wrongClaim, /automation_lease_lost/);
console.log('Catalogue diagnostics tests passed.');

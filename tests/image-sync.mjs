// SPDX-License-Identifier: GPL-3.0-only

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ImageJournal } from '../relay/image-journal.mjs';
import { imageScope, syncImages } from '../relay/image-sync.mjs';
import { collectImagePlans, downloadImage } from '../relay/plenty-media.mjs';

const plenty = 'https://plenty.example.invalid';
const shop = 'https://shop.example.invalid';
const source = 'https://images.example.invalid/';
const connection = 'test';
const product = { id: 'a'.repeat(32), variationId: 90, productNumber: 'SKU-90' };
const newImage = (id, suffix = '') => ({ id, source: source + id + suffix + '.jpg', cover: id === 1,
    title: 'Image ' + id, position: id - 1 });
const legacyUrl = newImage(1).source;
const candidate = {
    variationId: product.variationId, productNumber: product.productNumber,
    shopwareProductId: product.id, parentVariationId: null, issues: ['name_required'],
};
const config = { plentyClientId: 123, channelAssignments: [] };
const productSource = { entries: [{ id: 90, base: { itemId: 9 } }] };
const mediaSource = { id: 1, url: legacyUrl, availabilities: [{ type: 'mandant', value: 123 }] };
const discovered = await collectImagePlans([candidate], config, async path => path.startsWith('pim/')
    ? productSource : [mediaSource]);
assert.equal(discovered.get(product.id).images.length, 1, 'Image need is known even if a product description is invalid');
const incomplete = await collectImagePlans([candidate], config, async path => path.startsWith('pim/')
    ? productSource : { entries: [mediaSource], isLastPage: false });
assert.equal(incomplete.get(product.id).sourceError, 'incomplete_plenty_image_list');
assert.equal(incomplete.get(product.id).images, undefined);

const child = { ...candidate, variationId: 91, shopwareProductId: 'b'.repeat(32), parentVariationId: 90 };
const sibling = { ...child, variationId: 92, shopwareProductId: 'c'.repeat(32) };
const thirdVariant = { ...child, variationId: 93, shopwareProductId: 'd'.repeat(32) };
const itemImages = [
    { ...mediaSource, hasVariationLink: 0 },
    { ...mediaSource, id: 2, position: 2, hasLinkedVariations: true },
    { ...mediaSource, id: 3, position: 1, hasVariationLink: '1', availabilities: [{ type: 'mandant', value: 456 }] },
];
let itemReads = 0;
const readImages = async path => {
    if (path.startsWith('pim/')) {
        return { entries: [candidate, child, sibling, thirdVariant].map(row => ({ id: row.variationId, base: { itemId: 9 } })) };
    }
    if (path === 'items/9/images') {
        itemReads++;
        return itemImages;
    }
    if (path.endsWith('/92/images')) return [itemImages[1]];
    if (path.endsWith('/93/images')) return [itemImages[2]];
    return [];
};
async function selectedImages(options) {
    itemReads = 0;
    const plans = await collectImagePlans([candidate, child, sibling, thirdVariant], { ...config, ...options }, readImages);
    assert.equal(itemReads, 1, 'Image fallback reuses the loaded image list for sibling variations');
    return [...plans.values()].map(plan => plan.images.map(image => image.id));
}
assert.deepEqual(await selectedImages({}), [[1], [], [2], []]);
assert.deepEqual(await selectedImages({ fallbackToAllItemImages: true }), [[1, 2], [1, 2], [2], []]);
assert.deepEqual(await selectedImages({ ignoreProductImageAvailability: true }), [[1], [], [2], [3]]);
assert.deepEqual(await selectedImages({ ignoreProductImageAvailability: true, fallbackToAllItemImages: true }),
    [[1, 3, 2], [1, 3, 2], [2], [3]]);

const redirectOrigin = 'https://storage.example.invalid';
const allowed = new Set([new URL(source).origin, redirectOrigin]);
const redirectHistory = [];
const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
globalThis.fetch = async (url, options) => {
    assert.equal(options.redirect, 'manual');
    assert.equal(options.headers, undefined);
    redirectHistory.push(url.href);
    if (url.href === legacyUrl) return new Response(null, { status: 307, headers: { Location: redirectOrigin + '/temporary' } });
    if (url.href === redirectOrigin + '/temporary') return new Response(null, { status: 302, headers: { Location: '/original.jpg' } });
    assert.equal(url.href, redirectOrigin + '/original.jpg');
    return new Response(jpeg, { headers: { 'Content-Type': 'image/jpeg' } });
};
await assert.rejects(() => downloadImage(legacyUrl, new Set([new URL(source).origin])), /image_origin_not_allowed/);
assert.deepEqual(redirectHistory.splice(0), [legacyUrl]);
assert.deepEqual(await downloadImage(legacyUrl, allowed), { bytes: jpeg, extension: 'jpg' });
assert.deepEqual(redirectHistory, [legacyUrl, redirectOrigin + '/temporary', redirectOrigin + '/original.jpg']);
globalThis.fetch = async () => new Response(null, { status: 307, headers: { Location: legacyUrl } });
await assert.rejects(() => downloadImage(legacyUrl, allowed), /image_redirect_limit/);

const manualCover = 'b'.repeat(32);
const digest = value => createHash('sha256').update(value).digest('hex').slice(0, 32);
const assignments = new Map([[manualCover, 'c'.repeat(32)]]);
const files = new Set(assignments.values());
const detached = [];
let currentCover = manualCover;
let failAfterWrite = true;
let downloadUnavailable = false;
let requests = 0;
const api = {
    imageReference: (id, key, bytes) => ({ productMediaId: digest(id + key), mediaId: digest(bytes) }),
    async attachImage(options) {
        const refs = this.imageReference(options.productId, options.sourceKey, options.bytes);
        const former = assignments.get(refs.productMediaId);
        if (former && former !== refs.mediaId && !options.previousMediaIds.includes(former)) {
            throw new Error('image_assignment_conflict');
        }
        assignments.set(refs.productMediaId, refs.mediaId);
        files.add(refs.mediaId);
        if (failAfterWrite) throw new Error('interruption_after_attachment');
        return refs;
    },
    async updateManagedCover(id, number, choice, managed) {
        if (currentCover === null || managed.get(currentCover)?.has(assignments.get(currentCover))) currentCover = choice;
    },
    async detachImage(id, number, attachment, possibleMediaIds) {
        if (!assignments.has(attachment)) return false;
        if (!possibleMediaIds.includes(assignments.get(attachment)) || currentCover === attachment) {
            throw new Error('image_assignment_conflict');
        }
        assignments.delete(attachment);
        detached.push(attachment);
        return true;
    },
};
globalThis.fetch = async url => {
    if (downloadUnavailable) return new Response('', { status: 503 });
    const bytes = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.from(String(url))]);
    return new Response(bytes, { headers: { 'Content-Type': 'image/jpeg' } });
};

const temp = await mkdtemp(join(tmpdir(), 'webwikinger-images-'));
const db = join(temp, 'images.sqlite');
const scope = imageScope(plenty, shop, connection, product);
let journal;
try {
    journal = new ImageJournal(db);
    await journal.withProduct(scope, async work => {
        work.observe([newImage(1), newImage(2)]);
        assert.deepEqual(work.records().map(row => row.productConfirmed), [false, false]);
        const other = new ImageJournal(db);
        try {
            await assert.rejects(() => other.withProduct(scope, () => assert.fail('product already leased')), /image_product_busy/);
        } finally {
            other.close();
        }
    });
    assert.deepEqual(journal.list(plenty, shop, connection, 1).entries.map(row => row.state),
        ['waiting_for_product', 'waiting_for_product']);
    const run = async images => journal.withProduct(scope, async progress => {
        progress.observe(images);
        progress.productConfirmed();
        return syncImages({ plan: { ...product, images }, progress, shopware: api, origins: new Set([new URL(source).origin]),
            beforeWrite: async () => { requests++; } });
    });
    const lostResponse = await run([newImage(1)]);
    assert.equal(lostResponse.failed[0].code, 'interruption_after_attachment');
    assert.equal(assignments.size, 2);
    assert.deepEqual(journal.list(plenty, shop, connection, 1).entries.map(row => row.state), ['failed']);
    assert.equal(journal.list(plenty, shop, connection, 1).entries[0].error, 'interruption_after_attachment');
    assert.deepEqual(journal.queueEntries(scope), [{ imageId: 1, state: 'failed', error: 'interruption_after_attachment' }]);
    await journal.withProduct(scope, progress => {
        progress.observe([newImage(1, '-changed')]);
        progress.productConfirmed();
    });
    assert.deepEqual(journal.queueEntries(scope), [{ imageId: 1, state: 'ready' }]);

    journal.close();
    journal = new ImageJournal(db);
    failAfterWrite = false;
    assert.equal((await run([newImage(1, '-changed'), newImage(2)])).confirmed, 2);
    assert.equal(assignments.size, 3, 'Recovery can update an earlier successful but unconfirmed reference');
    assert.equal(currentCover, manualCover);
    assert.deepEqual(journal.list(plenty, shop, connection, 1).entries.map(row => row.state), ['confirmed', 'confirmed']);
    assert.ok(journal.list(plenty, shop, connection, 1).entries.every(row => !row.error));

    downloadUnavailable = true;
    assert.equal((await run([newImage(2)])).failed.length, 1);
    assert.equal(assignments.size, 3, 'Wait for the desired replacements before removing old attachments');
    downloadUnavailable = false;
    assert.equal((await run([newImage(2)])).detached, 1);
    assert.equal((await run([newImage(2)])).detached, 0);
    assert.equal(assignments.size, 2);
    assert.equal(currentCover, manualCover);
    assert.equal(detached.length, 1);
    assert.equal(files.size, 4, 'All Shopware media files remain available');
    assert.ok(requests > 0);
} finally {
    journal?.close();
    await rm(temp, { recursive: true, force: true });
}

console.log('Image work recovers across restarts, serializes per product, and preserves a manual cover and media files.');

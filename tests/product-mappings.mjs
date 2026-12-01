// SPDX-License-Identifier: GPL-3.0-only

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mappingPages, productMappingLookup, uploadProductMappings } from '../relay/product-mappings.mjs';

const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const revision = 'a'.repeat(64);
const key = 'fixture';
const ids = Array.from({ length: 401 }, (_, offset) => ({
    variationId: offset + 1,
    shopwareId: offset === 399 ? null : (850 - offset).toString(16).padStart(32, '0'),
}));
const blocks = new Map();
let sealed;
const request = async (path, body) => {
    if (path.endsWith('/product-mapping-blocks')) {
        const blockId = digest([key, body.sort, body.entries]);
        blocks.set(blockId, body);
        return { blockId, sort: body.sort, count: body.entries.length };
    }
    if (path.endsWith('/product-mapping-sets')) {
        const setId = digest([key, body.variationBlocks, body.productBlocks]);
        sealed = body;
        return { setId, connectionKey: key, count: ids.length, pages: body.variationBlocks.length };
    }
    const page = Number(new URLSearchParams(path.split('?')[1]).get('page'));
    return { setId: path.split('/').at(-1).split('?')[0], connectionKey: key, page, pages: sealed.variationBlocks.length,
        count: ids.length, entries: blocks.get(sealed.variationBlocks[page - 1]).entries };
};
const uploaded = await uploadProductMappings(revision, key, [...ids].reverse(), request);
assert.equal(blocks.size, 5);
assert.equal(uploaded.count, 401);
assert.equal(uploaded.pages, 3);
assert.deepEqual(sealed.variationBlocks.flatMap(id => blocks.get(id).entries), ids);
assert.deepEqual(sealed.productBlocks.flatMap(id => blocks.get(id).entries).map(row => row.shopwareId),
    ids.map(row => row.shopwareId).filter(Boolean).sort());
assert.deepEqual(await uploadProductMappings(revision, key, ids, request), uploaded);
const downloaded = [];
for await (const page of mappingPages(request, { connectionKey: key, productMappingSetId: uploaded.setId })) downloaded.push(...page);
assert.deepEqual(downloaded, ids);
await assert.rejects(uploadProductMappings(revision, key, [...ids, { variationId: 402, shopwareId: ids[0].shopwareId }], request),
    /product_mapping_duplicate_shopware_id/);
const lookup = productMappingLookup(async path => {
    assert.ok(path.endsWith('?shopwareId=' + ids[400].shopwareId));
    return { setId: uploaded.setId, entry: ids[400] };
}, revision, uploaded.setId);
assert.deepEqual(await lookup('shopwareId', ids[400].shopwareId), ids[400]);
console.log('Bulk mapping stages both indexes, round-trips 401 records and verifies the returned set and lookup.');

// SPDX-License-Identifier: GPL-3.0-only

import assert from 'node:assert/strict';
import { ShopwareAdmin } from '../relay/shopware.mjs';

const origin = 'https://shop.example.invalid';
const scope = 'a'.repeat(64);
const product = { id: 'b'.repeat(32), productNumber: 'LINK-01' };
const tag = 'c'.repeat(32);
const admin = new ShopwareAdmin(origin, 'test-access-token');
const groups = { category: [], tag: [tag, tag] };
const confirmed = { category: { ids: [], added: 0, removed: 1 }, tag: { ids: [tag], added: 1, removed: 0 } };
const originalFetch = globalThis.fetch;
let response = Response.json({ productId: product.id, scope, groups: confirmed });
let calls = 0;
globalThis.fetch = async (target, options) => {
    assert.equal(target, origin + '/api/_action/webwikinger-plenty/v1/products/' + product.id + '/catalogue-associations');
    assert.equal(options.method, 'PUT');
    assert.deepEqual(JSON.parse(options.body), { productNumber: product.productNumber, scope, groups });
    calls++;
    return response;
};

try {
    assert.deepEqual(await admin.syncCatalogueAssociations(product, scope, groups), confirmed);
    await assert.rejects(admin.syncCatalogueAssociations(product, scope, { propertyOption: ['not-an-option'] }), /input_invalid/);
    await assert.rejects(admin.syncCatalogueAssociations(product, scope, {}), /input_invalid/);
    assert.equal(calls, 1);
    response = Response.json({ error: 'catalogue_association_scope_conflict', kind: 'tag' }, { status: 409 });
    await assert.rejects(admin.syncCatalogueAssociations(product, scope, groups), /409:catalogue_association_scope_conflict:tag/);
    response = Response.json({ productId: product.id, scope, groups: { category: { ids: [] } } });
    await assert.rejects(admin.syncCatalogueAssociations(product, scope, groups), /catalogue_association_write_unconfirmed/);
} finally {
    globalThis.fetch = originalFetch;
}

console.log('Catalogue association requests preserve explicit clearing and check the confirmed product, scope and groups.');

const groupId = 'd'.repeat(32);
const manualId = 'e'.repeat(32);
const lookup = { shopwareGroupId: groupId, value: 'Brushed steel' };
const option = id => ({ id, attributes: { groupId, name: lookup.value } });
let persisted;
let writes = 0;
let search = [];
globalThis.fetch = async (target, options) => {
    if (target === origin + '/api/search/property-group-option') {
        assert.deepEqual(JSON.parse(options.body).filter, [
            { type: 'equals', field: 'groupId', value: groupId }, { type: 'equals', field: 'name', value: lookup.value },
        ]);
        return Response.json({ data: search });
    }
    if (target === origin + '/api/_action/sync') {
        const { entity, payload } = JSON.parse(options.body).webwikinger;
        assert.equal(entity, 'property_group_option');
        assert.equal(payload[0].groupId, groupId);
        assert.equal(payload[0].name, lookup.value);
        persisted = option(payload[0].id);
        writes++;
        return new Response(null, { status: 204 });
    }
    assert.match(target, /\/api\/property-group-option\/[a-f0-9]{32}$/);
    if (!persisted) return new Response(null, { status: 404 });
    assert.ok(target.endsWith(persisted.id));
    return Response.json({ data: persisted });
};

try {
    search = [option(manualId)];
    assert.equal(await admin.resolvePropertyOption(lookup), manualId);
    assert.equal(writes, 0);
    search = [option(manualId), option('f'.repeat(32))];
    await assert.rejects(admin.resolvePropertyOption(lookup), /dynamic_property_option_ambiguous/);
    assert.equal(writes, 0);
    search = [];
    const newId = await admin.resolvePropertyOption(lookup);
    assert.notEqual(newId, manualId);
    assert.equal(await admin.resolvePropertyOption(lookup), newId);
    assert.equal(writes, 1);
    persisted.attributes.name = 'Changed by an administrator';
    await assert.rejects(admin.resolvePropertyOption(lookup), /dynamic_property_option_conflict/);
    assert.equal(writes, 1);
} finally {
    globalThis.fetch = originalFetch;
}

console.log('Dynamic property lookup reuses unique options, reports conflicts, and creates a stable option once.');

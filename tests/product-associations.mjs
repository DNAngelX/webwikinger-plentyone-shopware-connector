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

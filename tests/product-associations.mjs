// SPDX-License-Identifier: GPL-3.0-only

import assert from 'node:assert/strict';
import { ShopwareAdmin } from '../relay/shopware.mjs';

const origin = 'https://shop.example.invalid';
const scope = 'a'.repeat(64);
const product = { id: 'b'.repeat(32), productNumber: 'LINK-01' };
const tag = 'c'.repeat(32);
const admin = new ShopwareAdmin(origin, 'test-access-token');
const channel = 'f'.repeat(32);
const groups = { category: [], tag: [tag, tag], salesChannel: [channel] };
const confirmed = { category: { ids: [], added: 0, removed: 1 }, tag: { ids: [tag], added: 1, removed: 0 },
    salesChannel: { ids: [channel], added: 0, removed: 0, restrictedIds: [channel] } };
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
    response = Response.json({ productId: product.id, scope, groups: { ...confirmed,
        salesChannel: { ...confirmed.salesChannel, restrictedIds: [tag] } } });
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

const systemLanguage = '2fbb5fe2e29a4d70aa5854ce7ce3e20b';
const german = '1'.repeat(32);
const references = new Map();
let referenceWrites = 0;
const attributes = {
    attributeId: 7, valueId: 81, shopwareGroupId: null,
    group: { name: 'Farbe', translations: [{ language: 'en', name: 'Color' }, { language: 'de', name: 'Farbe' }] },
    option: { name: 'Rot', translations: [{ language: 'en', name: 'Red' }, { language: 'de', name: 'Rot' }] },
};
globalThis.fetch = async (target, options) => {
    const path = new URL(target).pathname;
    if (/^\/api\/property-group-option\/[a-f0-9]{32}$/.test(path)) {
        const row = references.get('property_group_option:' + path.split('/').at(-1));
        return row ? Response.json({ data: row }) : new Response(null, { status: 404 });
    }
    const data = JSON.parse(options.body);
    if (path === '/api/search/language') {
        return Response.json({ data: [{ id: systemLanguage, locale: { code: 'en-GB' } }, { id: german, locale: { code: 'de-DE' } }] });
    }
    if (path === '/api/_action/sync') {
        const { entity, payload: [row] } = data.webwikinger;
        const translations = Object.entries(row.translations).map(([languageId, { name }]) => ({ languageId, name }));
        references.set(entity + ':' + row.id, { ...row, translations });
        referenceWrites++;
        return new Response(null, { status: 204 });
    }
    const entity = path.split('/').at(-1).replaceAll('-', '_');
    const { field, value } = data.filter[0];
    if (field === 'id') {
        const match = references.get(entity + ':' + value);
        return Response.json({ data: match ? [match] : [] });
    }
    return Response.json({ data: [...references.values()].filter(row => row.groupId === value && row.name === data.filter[1].value) });
};
try {
    await assert.rejects(() => admin.resolveVariantAttributeOption(attributes, scope, false), /mapped_variant_option_conflict/);
    assert.equal(referenceWrites, 0);
    const provisioned = await admin.resolveVariantAttributeOption(attributes, scope);
    assert.equal(referenceWrites, 2);
    const existing = references.get('property_group_option:' + provisioned);
    assert.equal(existing.name, 'Red');
    assert.deepEqual(existing.translations, [{ languageId: german, name: 'Rot' }]);
    assert.equal(await admin.resolveVariantAttributeOption(attributes, scope), provisioned);
    assert.equal(referenceWrites, 2);
    const renamed = { ...attributes, option: { name: 'Rubin', translations: [{ language: 'en', name: 'Ruby' }] } };
    assert.equal(await admin.resolveVariantAttributeOption(renamed, scope), provisioned);
    assert.equal(references.get('property_group_option:' + provisioned).name, 'Ruby');
    assert.equal(referenceWrites, 3);
    const reuse = { ...renamed, shopwareGroupId: existing.groupId, group: null };
    assert.equal(await admin.resolveVariantAttributeOption(reuse, '2'.repeat(64), false), provisioned);
    assert.equal(referenceWrites, 3);
    const dynamicGroup = await admin.resolveDynamicPropertyGroup(attributes.attributeId, attributes.group, scope);
    assert.notEqual(dynamicGroup, existing.groupId);
    assert.equal(references.get('property_group:' + dynamicGroup).name, 'Color');
    assert.equal(referenceWrites, 4);
    assert.equal(await admin.resolveDynamicPropertyGroup(attributes.attributeId, attributes.group, scope), dynamicGroup);
    assert.equal(referenceWrites, 4);
    assert.notEqual(await admin.resolveDynamicPropertyGroup(attributes.attributeId, attributes.group, '2'.repeat(64)), dynamicGroup);
    assert.equal(referenceWrites, 5);
    const translated = { shopwareGroupId: dynamicGroup, value: 'Mahogany', translations: [
        { language: 'en', name: 'Mahogany' }, { language: 'de', name: 'Mahagoni' },
    ] };
    const translatedId = await admin.resolvePropertyOption(translated);
    const translatedOption = references.get('property_group_option:' + translatedId);
    assert.deepEqual(translatedOption.translations, [{ languageId: german, name: 'Mahagoni' }]);
    assert.equal(await admin.resolvePropertyOption(translated), translatedId);
    assert.equal(referenceWrites, 6);
    await assert.rejects(() => admin.resolvePropertyOption({ ...translated, translations: [{ language: 'de', name: 'Abweichung' }] }),
        /dynamic_property_option_translation_conflict/);
    assert.equal(referenceWrites, 6);
} finally {
    globalThis.fetch = originalFetch;
}

console.log('Native attributes provision translated references, reuse stable IDs and preserve selected Shopware groups.');

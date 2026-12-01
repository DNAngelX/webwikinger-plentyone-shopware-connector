// SPDX-License-Identifier: GPL-3.0-only

import assert from 'node:assert/strict';
import test from 'node:test';
import { referenceCategoryCustomFieldsMissing, referenceCategoryImagesMissing, referenceCategoryOrderMissing, referenceDataPlans,
    referenceLayoutMissing, referenceManufacturerContactsMissing, referenceManufacturerLogosMissing, referencesForProduct } from '../relay/reference-data.mjs';
import { syncCategoryImage } from '../relay/category-image.mjs';
import { syncManufacturerLogo } from '../relay/manufacturer-logo.mjs';
import { CategoryOrderPlans } from '../relay/category-order.mjs';
import { ShopwareAdmin } from '../relay/shopware.mjs';

const config = { catalogueId: 'native', mappings: { unit: [{ plentyId: '7', shopwareId: 'c'.repeat(32) }] } };
const tag = { kind: 'tag', plentyId: 7, shopwareId: 'a'.repeat(32), name: 'Example', translations: [] };
const unit = { kind: 'unit', plentyId: 8, shopwareId: 'b'.repeat(32), name: 'Pieces', translations: [], fields: { shortCode: 'PCE' } };
const preview = referenceData => ({ catalogueId: config.catalogueId, referenceDataSource: 'catalogue', referenceData });

test('reference plans protect manual mappings and match each product only to relevant generated IDs', () => {
    const plans = referenceDataPlans(preview([tag, unit]), config);
    assert.deepEqual(referencesForProduct({ unitId: unit.shopwareId, catalogueAssociations: { tag: [tag.shopwareId, tag.shopwareId] },
        manufacturerId: 'c'.repeat(32) }, plans), [unit.shopwareId, tag.shopwareId]);
    assert.throws(() => referenceDataPlans(preview([{ ...unit, plentyId: 7 }]), config), /catalogue_reference_plan_invalid/);
    assert.throws(() => referenceDataPlans(preview([tag, { ...tag, shopwareId: 'd'.repeat(32) }]), config), /catalogue_reference_plan_invalid/);
    assert.throws(() => referenceDataPlans(preview([{ ...unit, fields: { shortCode: 'PCE', mediaId: 'e'.repeat(32) } }]), config), /catalogue_reference_plan_invalid/);
    assert.equal(referenceDataPlans(preview([{ ...tag, issue: 'reference_source_unavailable' }]), config).size, 1);
});

test('manufacturer contacts require the enabled source contract and remain scoped to generated references', () => {
    const manufacturer = { kind: 'manufacturer', plentyId: 3, shopwareId: 'd'.repeat(32), name: 'Example',
        translations: [], fields: { description: null, link: null } };
    const enabled = { ...config, exportManufacturerContacts: true };
    const contact = { role: 'manufacturer', name: 'Example', street: 'Example street', postcode: '01234', city: 'Example', country: 'DE' };
    const withContacts = contacts => ({ ...manufacturer, fields: { ...manufacturer.fields, contacts } });
    assert.equal(referenceManufacturerContactsMissing(preview([manufacturer]), enabled), true);
    assert.equal(referenceManufacturerContactsMissing(preview([withContacts([])]), enabled), false);
    assert.equal(referenceDataPlans(preview([withContacts([])]), enabled).size, 1);
    assert.equal(referenceDataPlans(preview([withContacts([contact])]), enabled).size, 1);
    assert.throws(() => referenceDataPlans(preview([withContacts([contact])]), config), /catalogue_reference_plan_invalid/);
    assert.throws(() => referenceDataPlans(preview([withContacts([contact, contact])]), enabled), /catalogue_reference_plan_invalid/);
    assert.throws(() => referenceDataPlans(preview([withContacts([{ ...contact, postalCode: contact.postcode }])]), enabled), /catalogue_reference_plan_invalid/);
    const mapped = { ...enabled, mappings: { manufacturer: [{ plentyId: '3', shopwareId: 'a'.repeat(32) }] } };
    assert.throws(() => referenceDataPlans(preview([withContacts([contact])]), mapped), /catalogue_reference_plan_invalid/);
});

test('manufacturer logos are opt-in and only fill empty Shopware assignments', async mockContext => {
    const folder = 'f'.repeat(32);
    const logo = 'https://media.example.invalid/logo.gif';
    const plan = { kind: 'manufacturer', plentyId: 3, shopwareId: 'd'.repeat(32), name: 'Example',
        translations: [], fields: { description: null, link: null }, logo };
    const configuration = { ...config, mappings: { ...config.mappings, mediaFolder: [{ plentyId: 'manufacturer', shopwareId: folder }] } };
    assert.equal(referenceManufacturerLogosMissing(preview([{ ...plan, logo: null }]), configuration), false);
    const { logo: _logo, ...oldPlan } = plan;
    assert.equal(referenceManufacturerLogosMissing(preview([oldPlan]), configuration), true);
    assert.equal(referenceDataPlans(preview([plan]), configuration).get(plan.shopwareId).logo, logo);
    assert.throws(() => referenceDataPlans(preview([plan]), config), /catalogue_reference_plan_invalid/);
    assert.throws(() => referenceDataPlans(preview([{ ...plan, logo: 'http://media.example.invalid/logo.gif' }]), configuration),
        /catalogue_reference_plan_invalid/);

    const bytes = Buffer.from('GIF89a-test');
    const fetchLogo = mockContext.mock.method(globalThis, 'fetch', async () => new Response(bytes, { headers: { 'Content-Type': 'image/gif' } }));
    const logoId = 'c'.repeat(32);
    const scope = 'b'.repeat(64);
    let current = null;
    const calls = [];
    const shop = {
        async manufacturerLogo(id, owner, mediaId) {
            assert.equal(id, plan.shopwareId); assert.equal(owner, scope);
            if (mediaId !== undefined) { current = mediaId; calls.push('attach'); }
            return { mediaId: current };
        },
        async ensureManufacturerLogoMedia(id, owner, received, extension, targetFolder, guard) {
            assert.equal(id, plan.shopwareId); assert.equal(owner, scope);
            assert.deepEqual(received, bytes); assert.equal(extension, 'gif'); assert.equal(targetFolder, folder);
            await guard(); calls.push('upload'); return logoId;
        },
    };
    const environment = { PLENTY_MEDIA_ORIGINS: 'https://media.example.invalid' };
    const guard = async () => { calls.push('guard'); };
    await syncManufacturerLogo(plan, folder, environment, shop, scope, guard);
    await syncManufacturerLogo(plan, folder, environment, shop, scope, guard);
    assert.deepEqual(calls, ['guard', 'upload', 'guard', 'attach']);
    assert.equal(fetchLogo.mock.callCount(), 1);
    current = null;
    await assert.rejects(() => syncManufacturerLogo(plan, folder, { PLENTY_MEDIA_ORIGINS: 'https://other.example.invalid' }, shop, scope, guard),
        /image_origin_not_allowed/);
    assert.equal(fetchLogo.mock.callCount(), 1);
});

test('category plans order ancestors, preserve explicit anchors and reject malformed trees', () => {
    const root = 'b'.repeat(32);
    const manual = 'c'.repeat(32);
    const parent = { kind: 'category', plentyId: 23, shopwareId: 'd'.repeat(32), name: 'Root branch',
        translations: [], fields: { parentId: root } };
    const child = { ...parent, plentyId: 24, shopwareId: 'e'.repeat(32), fields: { parentId: parent.shopwareId } };
    const mappedBranch = { ...parent, plentyId: 25, shopwareId: 'f'.repeat(32), fields: { parentId: manual } };
    const mapping = { ...config, shopwareCategoryRootId: root, mappings: { category: [{ plentyId: '7', shopwareId: manual }] } };
    const plans = referenceDataPlans(preview([child, mappedBranch, parent]), mapping);
    assert.deepEqual([...plans.keys()], [parent.shopwareId, child.shopwareId, mappedBranch.shopwareId]);
    assert.deepEqual(referencesForProduct({ catalogueAssociations: { category: [manual, child.shopwareId] } }, plans),
        [parent.shopwareId, child.shopwareId]);
    assert.throws(() => referenceDataPlans(preview([child]), mapping), /catalogue_reference_plan_invalid/);
    assert.throws(() => referenceDataPlans(preview([parent]), config), /catalogue_reference_plan_invalid/);
    assert.throws(() => referenceDataPlans(preview([child, { ...parent, fields: { parentId: child.shopwareId } }]), mapping),
        /catalogue_reference_plan_invalid/);
});

test('category plans carry localized content and only the configured layout', () => {
    const root = 'b'.repeat(32);
    const layout = 'c'.repeat(32);
    const plan = { kind: 'category', plentyId: 23, shopwareId: 'd'.repeat(32), name: 'Root branch',
        fields: { parentId: root, cmsPageId: layout }, translations: [
            { language: 'de', name: 'Kategorie', description: '<p>Beispiel</p>', metaTitle: null },
            { language: 'en', name: 'Category', metaTitle: 'Title' },
        ] };
    const configuration = { ...config, shopwareCategoryRootId: root, shopwareCategoryCmsPageId: layout };
    assert.deepEqual(referenceDataPlans(preview([plan]), configuration).get(plan.shopwareId), plan);
    assert.equal(referenceLayoutMissing(preview([plan]), configuration), false);
    assert.equal(referenceLayoutMissing(preview([{ ...plan, fields: { parentId: root } }]), configuration), true);
    assert.equal(referenceLayoutMissing(preview([{ ...plan, fields: { parentId: root, cmsPageId: root } }]), configuration), false);
    assert.equal(referenceLayoutMissing(preview([{ ...plan, issue: 'reference_source_unavailable', fields: undefined }]), configuration), false);
    assert.throws(() => referenceDataPlans(preview([plan]), { ...configuration, shopwareCategoryCmsPageId: root }), /catalogue_reference_plan_invalid/);
    assert.throws(() => referenceDataPlans(preview([{ ...plan, translations: [{ ...plan.translations[0], mediaId: layout }] }]),
        configuration), /catalogue_reference_plan_invalid/);
});

test('category custom fields accept only configured targets and preserve the source ID type', () => {
    const root = 'b'.repeat(32);
    const configuration = { ...config, shopwareCategoryRootId: root,
        categoryCustomFields: [{ field: 'plenty_category_id', source: 'id' }, { field: 'summary', source: 'shortDescription' }] };
    const translation = { language: 'de', name: 'Kategorie' };
    const plan = { kind: 'category', plentyId: 23, shopwareId: 'd'.repeat(32), name: 'Kategorie',
        fields: { parentId: root }, translations: [translation] };
    const mapped = customFields => ({ ...plan, translations: [{ ...translation, customFields }] });
    const fields = { plenty_category_id: 23, summary: null };
    assert.equal(referenceCategoryCustomFieldsMissing(preview([plan]), configuration), true);
    assert.equal(referenceCategoryCustomFieldsMissing(preview([mapped(fields)]), configuration), false);
    assert.deepEqual(referenceDataPlans(preview([mapped(fields)]), configuration).get(plan.shopwareId), mapped(fields));
    assert.throws(() => referenceDataPlans(preview([mapped({ ...fields, plenty_category_id: 24 })]), configuration),
        /catalogue_reference_plan_invalid/);
    assert.throws(() => referenceDataPlans(preview([mapped({ ...fields, unrelated: 'manual' })]), configuration),
        /catalogue_reference_plan_invalid/);
    assert.throws(() => referenceDataPlans(preview([mapped(fields)]), { ...configuration, categoryCustomFields: [] }),
        /catalogue_reference_plan_invalid/);
});

test('category image plans distinguish missing metadata from an absent image', () => {
    const root = 'b'.repeat(32);
    const configuration = { ...config, shopwareCategoryRootId: root, exportCategoryImages: true };
    const plan = { kind: 'category', plentyId: 23, shopwareId: 'd'.repeat(32), name: 'Root branch',
        fields: { parentId: root }, translations: [] };
    assert.equal(referenceCategoryImagesMissing(preview([plan]), configuration), true);
    assert.equal(referenceCategoryImagesMissing(preview([{ ...plan, image: null }]), configuration), false);
    assert.equal(referenceDataPlans(preview([{ ...plan, image: null }]), configuration).get(plan.shopwareId).image, null);
    assert.throws(() => referenceDataPlans(preview([{ ...plan, image: { path: 'category/../image.png' } }]), configuration),
        /catalogue_reference_plan_invalid/);
});

test('category positions reconcile across pages without sorting stale sibling groups', () => {
    const root = 'b'.repeat(32);
    const target = 'c'.repeat(32);
    const other = 'd'.repeat(32);
    const configuration = { ...config, shopwareCategoryRootId: root, exportCategoryOrder: true };
    const plan = { kind: 'category', plentyId: 23, shopwareId: target, name: 'Root branch',
        fields: { parentId: root }, translations: [], position: 0 };
    assert.equal(referenceCategoryOrderMissing(preview([{ ...plan, position: null }]), configuration), false);
    const { position, ...withoutPosition } = plan;
    assert.equal(referenceCategoryOrderMissing(preview([withoutPosition]), configuration), true);
    assert.throws(() => referenceDataPlans(preview([{ ...plan, position: 1.5 }]), configuration), /catalogue_reference_plan_invalid/);
    assert.equal(referenceDataPlans(preview([plan]), configuration).get(target).position, 0);
    const orders = new CategoryOrderPlans();
    const second = { ...plan, plentyId: 20, shopwareId: other };
    orders.observe(plan);
    orders.observe(second);
    orders.observe(plan);
    assert.deepEqual([...orders.groups(new Map())], [{ parentId: root, categories: [second, plan], issue: null }]);
    assert.equal([...orders.groups(new Map([[target, 'shopware_http_503']]))][0].issue, 'catalogue_category_order_membership_changed');
    orders.observe({ ...plan, position: 3 });
    assert.equal([...orders.groups(new Map())][0].issue, 'catalogue_category_order_source_changed');
});

test('category image sync skips manual targets and validates all image reads before a guarded assignment', async () => {
    const scope = '5'.repeat(64), target = '6'.repeat(32), mediaId = '7'.repeat(32);
    const plan = { shopwareId: target, image: { path: 'categories/Test Bild.png', origin: 'https://plenty.invalid' } };
    const calls = [];
    let media = null, manual = true;
    const shop = {
        async categoryImage(id, writeScope, change) {
            assert.equal(id, target);
            assert.equal(writeScope, scope);
            if (change) {
                assert.equal(change.expectedMediaId, media);
                media = change.mediaId;
                calls.push(media);
            }
            return { manual, mediaId: media };
        },
        async ensureCategoryMedia(id, writeScope, bytes, extension, folder, beforeWrite) {
            assert.equal(extension, 'png');
            assert.equal(folder, undefined);
            assert.equal(bytes.length, 8);
            await beforeWrite();
            return mediaId;
        },
    };
    const savedFetch = globalThis.fetch;
    const environment = { PLENTY_MEDIA_ORIGINS: 'https://plenty.invalid' };
    let downloads = 0, guards = 0;
    const guard = async () => { guards++; };
    try {
        globalThis.fetch = async url => {
            assert.equal(url.href, 'https://plenty.invalid/documents/categories/Test%20Bild.png');
            downloads++;
            return new Response(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), { headers: { 'Content-Type': 'image/png' } });
        };
        await syncCategoryImage(plan, config, environment, shop, scope, guard);
        assert.equal(downloads, 0);
        manual = false;
        await assert.rejects(() => syncCategoryImage(plan, config, { PLENTY_MEDIA_ORIGINS: 'https://other.invalid' }, shop, scope, guard),
            /category_image_origin_not_allowed/);
        await syncCategoryImage(plan, config, environment, shop, scope, guard);
        await syncCategoryImage(plan, config, environment, shop, scope, guard);
        await syncCategoryImage({ ...plan, image: null }, config, {}, shop, scope, guard);
        assert.equal(downloads, 2);
        assert.equal(guards, 4);
        assert.deepEqual(calls, [mediaId, null]);
    } finally {
        globalThis.fetch = savedFetch;
    }
});

test('Shopware reference writes obey the final guard and require a scoped confirmation', async () => {
    const origin = 'https://shop.invalid';
    const scope = 'd'.repeat(64);
    const savedFetch = globalThis.fetch;
    const shop = new ShopwareAdmin(origin, 'test');
    let writes = 0;
    let badReceipt = false;
    try {
        globalThis.fetch = async (target, options) => {
            assert.equal(target, origin + '/api/_action/webwikinger-plenty/v1/catalogue-references/unit/' + unit.shopwareId);
            assert.equal(options.method, 'PUT');
            assert.deepEqual(JSON.parse(options.body), { scope, fields: { name: unit.name, shortCode: 'PCE' } });
            writes++;
            return Response.json({ kind: unit.kind, id: unit.shopwareId, scope: badReceipt ? 'e'.repeat(64) : scope, changed: false });
        };
        await assert.rejects(() => shop.syncCatalogueReference(unit, scope, async () => { throw new Error('connection_revision_not_active'); }),
            /connection_revision_not_active/);
        assert.equal(writes, 0);
        assert.equal((await shop.syncCatalogueReference(unit, scope, async () => {})).changed, false);
        badReceipt = true;
        await assert.rejects(() => shop.syncCatalogueReference(unit, scope, async () => {}), /catalogue_reference_unconfirmed:unit/);
    } finally {
        globalThis.fetch = savedFetch;
    }
});

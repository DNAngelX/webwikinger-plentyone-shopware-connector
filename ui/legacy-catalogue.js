// SPDX-License-Identifier: GPL-3.0-only

const cataloguesPath = 'catalogs/catalogs';
const newTemplatePath = 'webwikinger-shopware/v1/catalogue/template';
const legacyTemplatePath = 'PlentymarketsShopwareCore/catalog/template?alias=';
const legacyType = 'PlentymarketsShopwareCore';
const newType = 'WebwikingerShopware';
const idPattern = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/;
const revisionPattern = /^[a-f0-9]{64}$/;
const draftsPath = 'webwikinger-shopware/v1/setup/drafts';
const reviewedFields = {
    general_active: 'active', general_title: 'name', general_description: 'description', general_productNumber: 'productNumber',
    deliverability_stock: 'stock', deliverability_clearanceSale: 'isCloseout', deliverability_restockTime: 'restockTime',
    deliverability_orderMin: 'minPurchase', deliverability_orderMax: 'maxPurchase', deliverability_purchaseSteps: 'purchaseSteps',
    labelling_ean: 'ean', labelling_releaseDate: 'releaseDate', labelling_manufacturerProductNumber: 'manufacturerNumber',
    seo_title: 'metaTitle', seo_description: 'metaDescription', seo_keywords: 'keywords', seo_canonical_url: 'seoPath',
    map_width: 'width', map_height: 'height', map_length: 'length', map_weight: 'weightGrams',
    map_sellingUnit: 'purchaseUnit', map_packagingUnit: 'packUnit', map_packagingUnitPlural: 'packUnitPlural', map_basicUnit: 'referenceUnit',
    prices_gross: 'purchasePriceGross', prices_net: 'purchasePriceNet',
    plentymarkets_itemId: 'plentyItemId', plentymarkets_variationId: 'plentyStorefrontVariationId', plentymarkets_technicalData: 'plentyTechnicalData',
};
const supportedFilters = new Set(['itemHasIds', 'variationIsActive', 'variationIsVisibleForAtLeastOneMarket']);
const requiredMappings = ['variationId', 'productNumber', 'name', 'plentyTaxId', 'priceGross', 'priceNet', 'stock'];
const nativeSources = { variationId: 'id', parentVariationId: 'mainVariationId', plentyTaxId: 'vatId' };

function stable(value) {
    if (Array.isArray(value)) return value.map(stable);
    if (value && typeof value === 'object') {
        return Object.fromEntries(Object.keys(value).sort().map(key => [key, stable(value[key])]));
    }
    return value;
}

const canonical = value => JSON.stringify(stable(value));
const same = (left, right) => canonical(left) === canonical(right);

async function digest(value) {
    const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical(value)));
    return [...new Uint8Array(bytes)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

function path(id) {
    if (typeof id !== 'string' || !idPattern.test(id)) throw new Error('catalogue_migration_id_invalid');
    return cataloguesPath + '/' + encodeURIComponent(id);
}

async function catalogueList(request) {
    const rows = [];
    for (let page = 1; page <= 100; page++) {
        const reply = await request(cataloguesPath + '?itemsPerPage=50&page=' + page);
        if (!Array.isArray(reply?.entries) || typeof reply.isLastPage !== 'boolean') {
            throw new Error('catalogue_migration_list_unavailable');
        }
        rows.push(...reply.entries);
        if (reply.isLastPage) return rows;
    }
    throw new Error('catalogue_migration_list_incomplete');
}

export async function listLegacyCatalogues(request) {
    const rows = await catalogueList(request);
    return rows.filter(row => row.templateType === legacyType && typeof row.name === 'string'
        && typeof row.id === 'string' && idPattern.test(row.id))
        .map(row => ({ id: row.id, name: row.name, active: row.active === true }));
}

function fields(content) {
    if (!content?.mappings || typeof content.mappings !== 'object' || Array.isArray(content.mappings)
        || !Array.isArray(content.filters)) throw new Error('catalogue_migration_content_unavailable');
    return Object.values(content.mappings).flatMap(group => {
        if (!Array.isArray(group?.fields)) throw new Error('catalogue_migration_content_unavailable');
        return group.fields;
    });
}

function definition(field) {
    return { sources: field.sources, value: field.value ?? null };
}

function itemValues(value) {
    const parts = typeof value === 'string' ? value.split(',').map(part => part.trim()) : value;
    if (!Array.isArray(parts) || !parts.length || parts.some(id =>
        !/^[1-9][0-9]*$/.test(String(id)) || !Number.isSafeInteger(Number(id)))) {
        throw new Error('catalogue_migration_items_invalid');
    }
    return [...new Set(parts.map(Number))].sort((a, b) => a - b);
}

function marketValues(value) {
    const parts = typeof value === 'string' ? value.split(',').map(part => part.trim()) : value;
    if (!Array.isArray(parts) || !parts.length || parts.some(id =>
        !/^\d{1,12}(?:\.\d{1,6})?$/.test(String(id)))) {
        throw new Error('catalogue_migration_markets_invalid');
    }
    return [...new Set(parts.map(Number))].sort((a, b) => a - b);
}

function filterDefinition(filter) {
    if (filter.key === 'itemHasIds') return { ...filter, values: itemValues(filter.values).join(',') };
    if (filter.key === 'variationIsVisibleForAtLeastOneMarket') return { ...filter, values: marketValues(filter.values).join(',') };
    return filter;
}

async function templateFilters(request, source) {
    if (typeof source.templateName !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9.-]{0,251}[a-zA-Z0-9]$/.test(source.templateName)
        || !idPattern.test(source.template ?? '')) throw new Error('catalogue_migration_legacy_template_unavailable');
    const data = await request(legacyTemplatePath + encodeURIComponent(source.templateName));
    if (data?.alias !== source.templateName || !Array.isArray(data.template?.catalogFilters)) {
        throw new Error('catalogue_migration_legacy_template_unavailable');
    }
    const filters = [];
    const unsupportedFilters = [];
    for (const filter of data.template.catalogFilters) {
        if (filter.name === 'variationMarket.isVisibleForAtLeastOneMarket') {
            filters.push({ key: 'variationIsVisibleForAtLeastOneMarket', values: marketValues(filter.params?.marketIds) });
        } else {
            unsupportedFilters.push(typeof filter.name === 'string' && idPattern.test(filter.name) ? filter.name : 'unknown');
        }
    }
    return { sourceId: source.id, legacyTemplateId: source.template, filters, unsupportedFilters: [...new Set(unsupportedFilters)].sort() };
}

export async function captureLegacyCatalogueFilters(request, sourceId) {
    path(sourceId);
    const source = (await catalogueList(request)).find(row => row.id === sourceId && row.templateType === legacyType);
    if (!source) throw new Error('catalogue_migration_source_mismatch');
    return templateFilters(request, source);
}

function normalizeSnapshot(snapshot, source) {
    if (!idPattern.test(source.template ?? '') || snapshot?.sourceId !== source.id || snapshot.legacyTemplateId !== source.template
        || !Array.isArray(snapshot.filters) || !Array.isArray(snapshot.unsupportedFilters)
        || snapshot.filters.some(row => row?.key !== 'variationIsVisibleForAtLeastOneMarket' || Object.keys(row).length !== 2)
        || snapshot.unsupportedFilters.some(key => typeof key !== 'string' || !idPattern.test(key))) {
        throw new Error('catalogue_migration_filter_snapshot_invalid');
    }
    return { sourceId: source.id, legacyTemplateId: source.template,
        filters: snapshot.filters.map(row => ({ key: row.key, values: marketValues(row.values) })),
        unsupportedFilters: [...new Set(snapshot.unsupportedFilters)].sort() };
}

async function sourceScope(request, source, snapshot) {
    const supplied = snapshot === undefined ? null : normalizeSnapshot(snapshot, source);
    let live;
    try {
        live = await templateFilters(request, source);
    } catch (error) {
        if (!['plenty_http_404', 'plenty_http_503', 'catalogue_migration_legacy_template_unavailable'].includes(error?.message)) throw error;
        return supplied ?? { filters: [], unsupportedFilters: ['legacy_template_scope'] };
    }
    if (supplied && !same(live, supplied)) throw new Error('catalogue_migration_filter_snapshot_stale');
    return live;
}

function migrationFilters(filters, requestedItems) {
    const approved = new Map();
    const unsupported = [];
    for (const filter of filters) {
        const key = filter?.key;
        if (!supportedFilters.has(key)) {
            unsupported.push(typeof key === 'string' && idPattern.test(key) ? key : 'unknown');
            continue;
        }
        try {
            const normalized = filterDefinition(filter);
            if (approved.has(key) && !same(approved.get(key), normalized)) unsupported.push(key);
            else approved.set(key, normalized);
        } catch {
            unsupported.push(key);
        }
    }
    if (requestedItems.length) {
        const existing = approved.get('itemHasIds');
        const old = existing ? new Set(itemValues(existing.values)) : null;
        const selected = old ? requestedItems.filter(id => old.has(id)) : requestedItems;
        if (!selected.length) throw new Error('catalogue_migration_items_outside_source');
        approved.set('itemHasIds', { ...existing, key: 'itemHasIds', values: selected.join(',') });
    }
    return { filters: [...approved.values()], unsupportedFilters: [...new Set(unsupported)].sort() };
}

export function catalogueMigrationPlan(sourceContent, requestedItems = [], templateScope = { filters: [], unsupportedFilters: [] }) {
    const sourceFields = fields(sourceContent);
    const configured = sourceFields.filter(field => Array.isArray(field?.sources) && field.sources.length > 0);
    const byKey = new Map(configured.map(field => [field.key, field]));
    const duplicated = new Set(configured.filter((field, index) => configured.findIndex(x => x.key === field.key) !== index)
        .map(field => field.key));
    const mappings = Object.entries(nativeSources).map(([field, key]) => ({ from: null, to: field,
        sources: [{ isCombined: false, value: null, fieldId: 'variation-' + key, type: 'variation', key, id: null }], value: null }));
    const manual = [];
    if (byKey.has('prices_gross') || byKey.has('prices_net')) {
        manual.push({ field: 'prices_gross / prices_net', reason: 'purchase_prices' });
        if (!byKey.has('prices_gross') || !byKey.has('prices_net')) {
            manual.push({ field: !byKey.has('prices_gross') ? 'purchasePriceGross' : 'purchasePriceNet', reason: 'purchase_price_pair' });
        }
    }
    const buffered = byKey.has('deliverability_stock_buffer');
    const copied = new Set();
    for (const [from, to] of Object.entries(reviewedFields)) {
        const field = byKey.get(from);
        if (!field) continue;
        if (duplicated.has(from)) {
            manual.push({ field: from, reason: 'duplicate_field_key' });
        } else if (to === 'stock' && buffered) {
            manual.push({ field: from, reason: 'stock_buffer' });
        } else {
            mappings.push({ from, to, ...definition(field) });
        }
        copied.add(from);
    }
    if (buffered) copied.add('deliverability_stock_buffer');
    for (const field of [...byKey.keys()].filter(key => typeof key === 'string' && !copied.has(key)).sort()) {
        manual.push({ field, reason: 'no_equivalent_field' });
    }
    if (Object.keys(sourceContent.customMappings ?? {}).length) manual.push({ field: 'customMappings', reason: 'no_equivalent_field' });
    if (Object.keys(sourceContent.sections ?? {}).length) manual.push({ field: 'sections', reason: 'no_equivalent_field' });
    const destinationFields = new Set(mappings.map(row => row.to));
    const filterPlan = migrationFilters([...templateScope.filters, ...sourceContent.filters], requestedItems.length ? itemValues(requestedItems) : []);
    return { mappings, manual,
        missingRequired: requiredMappings.filter(key => !destinationFields.has(key)),
        filters: filterPlan.filters,
        unsupportedFilters: [...new Set([...templateScope.unsupportedFilters, ...filterPlan.unsupportedFilters])].sort(),
    };
}

export async function previewLegacyCatalogue(request, sourceId, { name, itemIds = [], draftRevision, filterSnapshot } = {}) {
    const sourcePath = path(sourceId);
    if (draftRevision !== undefined && !revisionPattern.test(draftRevision)) throw new Error('catalogue_migration_draft_invalid');
    const [list, content, template, draft] = await Promise.all([
        catalogueList(request), request(sourcePath + '/content'), request(newTemplatePath),
        draftRevision === undefined ? null : request(draftsPath + '/' + draftRevision),
    ]);
    const source = list.find(row => row.id === sourceId && row.templateType === legacyType);
    if (!source || typeof source.name !== 'string') throw new Error('catalogue_migration_source_mismatch');
    if (template?.type !== newType || template.name !== 'shopware-products' || !idPattern.test(template.id ?? '')) {
        throw new Error('catalogue_migration_template_unavailable');
    }
    if (name !== undefined && (typeof name !== 'string' || !name.trim() || name.trim().length > 120 || /[\u0000-\u001f]/.test(name))) {
        throw new Error('catalogue_migration_name_invalid');
    }
    if (draftRevision !== undefined && (draft?.revision !== draftRevision || draft.state !== 'draft' || !draft.configuration?.connectionKey)) {
        throw new Error('catalogue_migration_draft_invalid');
    }
    const baseName = name?.trim() ?? source.name.slice(0, 100);
    const plan = catalogueMigrationPlan(content, itemIds, await sourceScope(request, source, filterSnapshot));
    const identity = await digest([source.id, template.id, baseName, plan.filters]);
    const targetName = baseName + ' · Shopware ' + identity.slice(0, 10);
    const spec = { sourceId, sourceName: source.name, sourceActive: source.active === true,
        templateId: template.id, targetName, ...(draft ? { draftRevision, connectionKey: draft.configuration.connectionKey } : {}), ...plan };
    const reviewId = await digest(spec);
    const mappings = plan.mappings.map(({ from, to, sources }) => ({ from, to, sourceCount: sources.length }));
    return { report: { ...spec, mappings, reviewId }, plan, draft };
}

function preferredContent(content, plan) {
    const byKey = new Map();
    for (const field of fields(content)) {
        if (byKey.has(field.key)) throw new Error('catalogue_migration_target_shape_invalid');
        byKey.set(field.key, field);
    }
    for (const desired of plan.mappings) {
        const field = byKey.get(desired.to);
        if (!field || !Array.isArray(field.sources)) throw new Error('catalogue_migration_target_shape_invalid');
        const wanted = definition(desired);
        if (field.sources.length && !same(definition(field), wanted)) {
            throw new Error('catalogue_migration_target_field_conflict:' + desired.to);
        }
        field.sources = wanted.sources;
        field.value = wanted.value;
    }
    for (const filter of plan.filters) {
        const existing = content.filters.filter(row => row.key === filter.key);
        if (existing.length === 0) content.filters.push(filter);
        else if (existing.length !== 1 || !same(existing[0], filter)) throw new Error('catalogue_migration_target_filter_conflict');
    }
    return content;
}

function verifyInactive(catalogue, report, expectedId) {
    if (catalogue?.active !== false || catalogue.template !== report.templateId || catalogue.name !== report.targetName
        || (expectedId !== undefined && catalogue.id !== expectedId)) {
        throw new Error('catalogue_migration_target_mismatch');
    }
    return catalogue;
}

async function targetCatalogue(request, report) {
    const matches = (await catalogueList(request)).filter(row => row.name === report.targetName);
    if (matches.length > 1) throw new Error('catalogue_migration_target_ambiguous');
    if (matches.length === 1) return verifyInactive(await request(path(matches[0].id)), report, matches[0].id);
    try {
        const created = await request(cataloguesPath, { name: report.targetName, template: report.templateId, active: false }, 'POST');
        return verifyInactive(created, report);
    } catch (error) {
        const observed = (await catalogueList(request)).filter(row => row.name === report.targetName);
        if (observed.length !== 1) throw error;
        return verifyInactive(await request(path(observed[0].id)), report, observed[0].id);
    }
}

export async function migrateLegacyCatalogue(request, sourceId, options, reviewId) {
    const { report, plan, draft } = await previewLegacyCatalogue(request, sourceId, options);
    if (report.reviewId !== reviewId) throw new Error('catalogue_migration_review_stale');
    if (plan.unsupportedFilters.length) throw new Error('catalogue_migration_filters_require_review');
    const target = await targetCatalogue(request, report);
    const targetPath = path(target.id);
    const contentPath = targetPath + '/content';
    const old = await request(contentPath);
    const wanted = preferredContent(structuredClone(old), plan);
    const changed = !same(old, wanted);
    if (changed) {
        verifyInactive(await request(targetPath), report, target.id);
        if (!same(old, await request(contentPath))) throw new Error('catalogue_migration_target_changed');
        let failure;
        try {
            await request(contentPath, wanted, 'PUT');
        } catch (error) {
            failure = error;
        }
        for (let attempt = 0; ; attempt++) {
            const confirmed = await request(contentPath);
            if (same(confirmed, wanted)) break;
            if (attempt === 5) throw failure ?? new Error('catalogue_migration_write_unconfirmed');
            await new Promise(resolve => setTimeout(resolve, 600));
        }
    }
    verifyInactive(await request(targetPath), report, target.id);
    if (await request(targetPath + '/preview', undefined, 'GET', 'status') !== true) {
        throw new Error('catalogue_migration_native_preview_failed');
    }
    let linkedDraft;
    if (draft) {
        const configuration = { ...draft.configuration, catalogueId: target.id };
        const expected = await request('webwikinger-shopware/v1/setup/preview', configuration, 'POST');
        const saved = await request(draftsPath, configuration, 'POST');
        if (!revisionPattern.test(expected?.revision ?? '') || saved?.revision !== expected.revision || saved.state !== 'draft'
            || saved.configuration?.catalogueId !== target.id || !same(saved.configuration, expected.configuration)) {
            throw new Error('catalogue_migration_draft_not_confirmed');
        }
        linkedDraft = saved.revision;
    }
    return { ...report, targetId: target.id, active: false, changed, ...(linkedDraft ? { linkedDraft } : {}) };
}

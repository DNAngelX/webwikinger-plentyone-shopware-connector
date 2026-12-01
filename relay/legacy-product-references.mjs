// SPDX-License-Identifier: GPL-3.0-only

export const legacyReferenceKinds = ['category', 'manufacturer', 'deliveryTime', 'unit'];
const prefix = 'webwikinger-shopware/v1/';
const isId = value => Number.isInteger(value) && value > 0 && value <= 2147483647;
const validId = value => isId(value) ? [value] : value === 0 || value === null ? [] : null;
const normalize = label => label.normalize('NFC').trim().replace(/\s+/gu, ' ').toLowerCase();
const labels = names => [...new Set(names.filter(value => typeof value === 'string').map(normalize).filter(Boolean))].sort();
const shareLabel = (left, right) => left.some(name => right.includes(name));

async function inBatches(values, run) {
    const outputs = [];
    for (let offset = 0; offset < values.length; offset += 8) outputs.push(...await Promise.all(values.slice(offset, offset + 8).map(run)));
    return outputs;
}

async function productSources(items, read) {
    const result = new Map();
    for (let offset = 0; offset < items.length; offset += 25) {
        const batch = new Map(items.slice(offset, offset + 25).map(row => [row.variationId, row.itemId]));
        const data = await read('pim/variations?itemsPerPage=25&with=base,unit,categories&ids=' + [...batch.keys()].join(','));
        if (!Array.isArray(data?.entries) || data.isLastPage !== true) throw new Error('legacy_product_reference_sources_unavailable');
        for (const row of data.entries) {
            if (!batch.has(row.id) || result.has(row.id) || row.base?.itemId !== batch.get(row.id)) {
                throw new Error('legacy_product_reference_sources_unavailable');
            }
            const categories = Array.isArray(row.categories) ? row.categories.map(category => category?.categoryId) : null;
            result.set(row.id, {
                category: categories !== null && categories.length <= 100 && categories.every(isId) ? [...new Set(categories)] : null,
                deliveryTime: validId(row.base.availabilityId),
                unit: validId(row.unit === null ? null : row.unit?.unitId),
            });
        }
    }
    const manufacturers = new Map(await inBatches([...new Set(items.map(item => item.itemId))], async id => {
        const item = await read('items/' + id).catch(() => null);
        return [id, item?.id === id ? validId(item.manufacturerId) : null];
    }));
    for (const item of items) {
        const source = result.get(item.variationId);
        if (source) source.manufacturer = manufacturers.get(item.itemId);
    }
    return result;
}

async function deliveryLabels(read) {
    const names = new Map();
    for (let page = 1; page <= 20; page++) {
        const data = await read(prefix + 'reference/deliveryTime?page=' + page).catch(() => null);
        if (!Array.isArray(data?.entries) || data.page !== page || data.kind !== 'deliveryTime' || typeof data.hasNextPage !== 'boolean') break;
        for (const row of data.entries) {
            const id = Number(row.id);
            if (!isId(id) || names.has(id)) return new Map();
            names.set(id, labels([row.label]));
        }
        if (!data.hasNextPage) return names;
    }
    return new Map();
}

async function sourceLabels(kind, ids, clientId, read) {
    if (ids.length === 0) return new Map();
    if (kind === 'deliveryTime') return deliveryLabels(read);
    const endpoint = { category: 'categories/', manufacturer: 'items/manufacturers/', unit: 'items/units/' }[kind];
    return new Map(await inBatches(ids, async id => {
        const data = await read(endpoint + id + (kind === 'category' ? '?with=details' : '')).catch(() => null);
        if (kind === 'category') {
            const row = Array.isArray(data?.entries) && data.entries.length === 1 ? data.entries[0] : null;
            const names = row?.id === id && row.type === 'item' && Array.isArray(row.details)
                ? row.details.filter(detail => detail.plentyId === clientId).map(detail => detail.name) : [];
            return [id, labels(names)];
        }
        if (data?.id !== id) return [id, []];
        const names = kind === 'manufacturer' ? [data.name] : (Array.isArray(data.names) ? data.names.map(row => row.name) : []);
        return [id, labels(names)];
    }));
}

function evidenceIndex(pairs, field) {
    const result = new Map();
    for (const pair of pairs) {
        for (const id of pair[field]) {
            if (!result.has(id)) result.set(id, []);
            result.get(id).push(pair.variationId);
        }
    }
    return result;
}

async function proposals(kind, pairs, config, read, shopware) {
    const source = evidenceIndex(pairs, 'source');
    if (source.size === 0) return [];
    const target = evidenceIndex(pairs, 'target');
    const targetsByEvidence = new Map();
    for (const [id, variations] of target) {
        const key = variations.join(',');
        if (!targetsByEvidence.has(key)) targetsByEvidence.set(key, []);
        targetsByEvidence.get(key).push(id);
    }
    const eligible = new Map([...source].map(([id, variations]) => [id, targetsByEvidence.get(variations.join(',')) ?? []]));
    const sourceIds = [...eligible].filter(([, values]) => values.length > 0).map(([id]) => id);
    const targetIds = [...new Set([...eligible.values()].flat())];
    const [plentyNames, shopwareNames] = await Promise.all([
        sourceLabels(kind, sourceIds, config.plentyClientId, read),
        targetIds.length ? shopware.productReferenceNames(kind, targetIds).catch(() => new Map()) : new Map(),
    ]);
    const rows = [...source].sort(([a], [b]) => a - b).map(([id, variationIds]) => {
        const plentyId = String(id);
        const names = plentyNames.get(id) ?? [];
        const base = { id: kind + ':' + plentyId, kind, plentyId, label: names[0] ?? null, evidenceVariationIds: variationIds };
        const equivalent = eligible.get(id);
        if (!equivalent.length) return { ...base, status: 'reference_unconfirmed' };
        if (!names.length) return { ...base, status: 'plenty_reference_unavailable' };
        if (equivalent.some(targetId => !(shopwareNames.get(targetId)?.length > 0))) {
            return { ...base, status: 'shopware_reference_unavailable' };
        }
        const candidates = equivalent.filter(targetId => shareLabel(names, labels(shopwareNames.get(targetId)))).sort();
        return { ...base, candidates };
    });
    const current = new Map((config.mappings?.[kind] ?? []).map(row => [row.plentyId, row.shopwareId]));
    const claims = new Map();
    for (const row of rows) {
        for (const id of row.candidates ?? []) claims.set(id, (claims.get(id) ?? 0) + 1);
    }
    return rows.map(({ candidates, ...row }) => {
        if (!candidates) return row;
        if (candidates.length === 0) return { ...row, status: 'reference_unconfirmed' };
        if (candidates.length !== 1 || claims.get(candidates[0]) > 1) return { ...row, status: 'reference_ambiguous', candidates };
        const [shopwareId] = candidates;
        const existing = current.get(row.plentyId);
        if ((existing && existing !== shopwareId) || [...current].some(([id, targetId]) => id !== row.plentyId && targetId === shopwareId)) {
            return { ...row, shopwareId, status: 'existing_mapping_conflict' };
        }
        return { ...row, shopwareId, status: existing ? 'already_assigned' : 'matched' };
    });
}

export async function inspectLegacyProductReferences(items, entries, config, read, shopware) {
    const matched = new Map(entries.filter(row => ['matched', 'already_assigned'].includes(row.status))
        .map(row => [row.variationId, row.shopwareId]));
    const selected = items.filter(item => matched.has(item.variationId)).sort((a, b) => a.variationId - b.variationId);
    const sources = await productSources(selected, read);
    const pairs = await inBatches(selected, async ({ variationId, productNumber }) => {
        const source = sources.get(variationId);
        if (!source) return { variationId, status: 'source_variation_missing' };
        const actual = await shopware.productReferenceIdsById(matched.get(variationId)).catch(() => null);
        if (!actual || actual.productNumber !== productNumber) return { variationId, status: 'shopware_product_unverified' };
        const missing = legacyReferenceKinds.filter(kind => !source[kind] || !actual.references[kind]);
        return { variationId, source, target: actual.references, status: missing.length ? 'reference_data_incomplete' : 'confirmed',
            ...(missing.length ? { missing } : {}) };
    });
    const checked = [];
    for (const kind of legacyReferenceKinds) {
        const evidence = pairs.filter(row => row.source?.[kind] && row.target?.[kind])
            .map(row => ({ variationId: row.variationId, source: row.source[kind], target: row.target[kind] }));
        checked.push(...await proposals(kind, evidence, config, read, shopware));
    }
    return { products: pairs.map(({ source, target, ...row }) => row), entries: checked,
        proposedMappings: checked.filter(row => row.status === 'matched').map(({ id, kind, plentyId, shopwareId }) => ({ id, kind, plentyId, shopwareId })) };
}

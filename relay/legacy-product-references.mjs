// SPDX-License-Identifier: GPL-3.0-only

import { createHash } from 'node:crypto';

const legacyReferenceKinds = ['category', 'manufacturer', 'deliveryTime', 'unit', 'tag', 'propertyOption', 'dynamicProperty'];
export const legacyReferenceId = /^(?:(?:category|manufacturer|deliveryTime|unit|tag|propertyOption):[1-9][0-9]{0,9}|dynamicProperty:[1-9][0-9]{0,9}:[a-f0-9]{64})$/;
const prefix = 'webwikinger-shopware/v1/';
const isId = value => Number.isInteger(value) && value > 0 && value <= 2147483647;
const validId = value => isId(value) ? [value] : value === 0 || value === null ? [] : null;
const normalize = label => label.normalize('NFC').trim().replace(/\s+/gu, ' ').toLowerCase();
export const labels = names => [...new Set(names.filter(value => typeof value === 'string').map(normalize).filter(Boolean))].sort();
const shareLabel = (left, right) => left.some(name => right.includes(name));

async function inBatches(values, run) {
    const outputs = [];
    for (let offset = 0; offset < values.length; offset += 8) outputs.push(...await Promise.all(values.slice(offset, offset + 8).map(run)));
    return outputs;
}

function dynamicValues(relation, language) {
    const values = relation.values.filter(row => row?.lang === language).map(row => row.value);
    if (values.length === 0) {
        values.push(...(relation.value != null ? [relation.value]
            : relation.values.filter(row => row?.lang === '').map(row => row.value)));
    }
    return [...new Set(values.filter(value => typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value)))
        .map(value => String(value).trim()).filter(value => value && Buffer.byteLength(value) <= 255 && !/[\x00-\x1f\x7f]/.test(value)))];
}

function propertyAssignments(properties, metadata, languages) {
    if (!Array.isArray(properties) || properties.length > 500 || properties.some(row => !isId(row?.propertyId)
        || !Array.isArray(row.selectionValues) || !Array.isArray(row.values)
        || row.selectionValues.some(value => !isId(value?.selectionId)))) {
        return { propertyOption: null, dynamicProperty: null };
    }
    const propertyOption = new Set();
    const dynamicProperty = new Set();
    for (const row of properties) {
        const { propertyId } = row;
        if (row.selectionValues.length > 0) {
            for (const { selectionId } of row.selectionValues) {
                propertyOption.add(selectionId);
                metadata.propertyOption.set(selectionId, !metadata.propertyOption.has(selectionId)
                    || metadata.propertyOption.get(selectionId) === propertyId ? propertyId : null);
            }
            continue;
        }
        const language = languages.get(propertyId) ?? 'de';
        for (const value of dynamicValues(row, language)) {
            const key = propertyId + ':' + createHash('sha256').update(value).digest('hex');
            dynamicProperty.add(key);
            metadata.dynamicProperty.set(key, { propertyId, language, value });
        }
    }
    return { propertyOption: [...propertyOption], dynamicProperty: [...dynamicProperty] };
}

function relationIds(rows, field, limit) {
    return Array.isArray(rows) && rows.length <= limit && rows.every(row => isId(row?.[field]))
        ? [...new Set(rows.map(row => row[field]))] : null;
}

async function productSources(items, config, read) {
    const result = new Map();
    const metadata = { propertyOption: new Map(), dynamicProperty: new Map() };
    const languages = new Map((config.dynamicProperties ?? []).map(row => [row.propertyId, row.language]));
    for (let offset = 0; offset < items.length; offset += 25) {
        const batch = new Map(items.slice(offset, offset + 25).map(row => [row.variationId, row.itemId]));
        const data = await read('pim/variations?itemsPerPage=25&with=base,unit,categories,tags,properties&ids=' + [...batch.keys()].join(','));
        if (!Array.isArray(data?.entries) || data.isLastPage !== true) throw new Error('legacy_product_reference_sources_unavailable');
        for (const row of data.entries) {
            if (!batch.has(row.id) || result.has(row.id) || row.base?.itemId !== batch.get(row.id)) {
                throw new Error('legacy_product_reference_sources_unavailable');
            }
            result.set(row.id, {
                category: relationIds(row.categories, 'categoryId', 100),
                tag: relationIds(row.tags, 'tagId', 250),
                deliveryTime: validId(row.base.availabilityId),
                unit: validId(row.unit === null ? null : row.unit?.unitId),
                ...propertyAssignments(row.properties, metadata, languages),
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
    return { result, metadata };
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

export async function sourceLabels(kind, ids, clientId, read) {
    if (ids.length === 0) return new Map();
    if (kind === 'deliveryTime') return deliveryLabels(read);
    if (kind === 'tag') {
        const wanted = new Set(ids);
        const tags = await read('tags?with=names&tagLang=de').catch(() => null);
        if (!Array.isArray(tags)) return new Map();
        const names = new Map();
        for (const tag of tags) {
            if (!wanted.has(tag?.id)) continue;
            if (names.has(tag.id)) return new Map();
            names.set(tag.id, labels([tag.tagName, ...(Array.isArray(tag.names) ? tag.names.map(row => row.tagName) : [])]));
        }
        return names;
    }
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

function propertyKind(kind) {
    return kind === 'propertyOption' || kind === 'dynamicProperty';
}

async function propertyLabels(kind, ids, metadata, readProperty, read) {
    const selections = new Map();
    if (kind === 'propertyOption') {
        const byProperty = new Map();
        for (const id of ids) {
            const propertyId = metadata.propertyOption.get(id);
            if (!propertyId) continue;
            if (!byProperty.has(propertyId)) byProperty.set(propertyId, new Set());
            byProperty.get(propertyId).add(id);
        }
        for (const entries of await inBatches([...byProperty], ([propertyId, wanted]) => selectionLabels(propertyId, wanted, read))) {
            for (const [id, names] of entries) selections.set(id, names);
        }
    }
    return new Map(await inBatches(ids, async id => {
        const rule = kind === 'dynamicProperty' ? metadata.dynamicProperty.get(id) : null;
        const propertyId = rule?.propertyId ?? metadata.propertyOption.get(id);
        if (!propertyId) return [id, null];
        const property = await readProperty(propertyId);
        const groupNames = labels(Array.isArray(property?.names) ? property.names.map(row => row.name) : []);
        if (!groupNames.length) return [id, null];
        if (rule) {
            return [id, ['float', 'int', 'text', 'string'].includes(property.cast) ? { names: labels([rule.value]), groupNames } : null];
        }
        if (!['selection', 'multiSelection'].includes(property.cast)) return [id, null];
        return [id, { names: selections.get(id) ?? [], groupNames }];
    }));
}

async function selectionLabels(propertyId, wanted, read) {
    const selected = new Map();
    for (let page = 1; page <= 20; page++) {
        const data = await read('v2/properties/' + propertyId + '/selections?with=names&itemsPerPage=50&page=' + page).catch(() => null);
        if (!Array.isArray(data?.entries) || Number(data.page) !== page || typeof data.isLastPage !== 'boolean') return new Map();
        for (const row of data.entries) {
            if (row?.propertyId !== propertyId || !isId(row.id) || selected.has(row.id)) return new Map();
            if (wanted.has(row.id)) selected.set(row.id, labels(Array.isArray(row.names) ? row.names.map(name => name.name) : []));
        }
        if (data.isLastPage || selected.size === wanted.size) break;
    }
    return selected;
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

async function proposals(kind, pairs, config, read, shopware, metadata, readProperty, options) {
    const source = evidenceIndex(pairs, 'source');
    if (source.size === 0) return [];
    const target = evidenceIndex(pairs, 'target');
    const targetsByEvidence = new Map();
    for (const [id, variations] of target) {
        const key = variations.join(',');
        if (!targetsByEvidence.has(key)) targetsByEvidence.set(key, []);
        targetsByEvidence.get(key).push(id);
    }
    const eligible = new Map([...source].map(([id, variations]) => {
        const equivalent = targetsByEvidence.get(variations.join(',')) ?? [];
        if (kind !== 'dynamicProperty') return [id, equivalent];
        const names = labels([metadata.dynamicProperty.get(id)?.value]);
        return [id, equivalent.filter(target => {
            const option = options.get(target);
            return !option?.names?.length || shareLabel(names, labels(option.names));
        })];
    }));
    const sourceIds = [...eligible].filter(([, values]) => values.length > 0).map(([id]) => id);
    const targetIds = [...new Set([...eligible.values()].flat())];
    const property = propertyKind(kind);
    const [plentyNames, shopwareNames] = await Promise.all(property
        ? [propertyLabels(kind, sourceIds, metadata, readProperty, read), options]
        : [sourceLabels(kind, sourceIds, config.plentyClientId, read),
            targetIds.length ? shopware.productReferenceNames(kind, targetIds).catch(() => new Map()) : new Map()]);
    const rows = [...source].sort(([a], [b]) => kind === 'dynamicProperty' ? a.localeCompare(b) : a - b).map(([id, variationIds]) => {
        const plentyId = String(id);
        const descriptor = plentyNames.get(id);
        const names = property ? descriptor?.names ?? [] : descriptor ?? [];
        const base = { id: kind + ':' + plentyId, kind, plentyId, label: names[0] ?? null, evidenceVariationIds: variationIds,
            ...(property && kind === 'dynamicProperty' ? metadata.dynamicProperty.get(id) : {}) };
        const equivalent = eligible.get(id);
        if (!equivalent.length) return { ...base, status: 'reference_unconfirmed' };
        if (equivalent.some(targetId => {
            const target = shopwareNames.get(targetId);
            return property ? !target?.names?.length || !target?.groupNames?.length : !target?.length;
        })) {
            return { ...base, status: 'shopware_reference_unavailable' };
        }
        if (!names.length) return { ...base, status: 'plenty_reference_unavailable' };
        const candidates = equivalent.filter(targetId => {
            const target = shopwareNames.get(targetId);
            return property ? shareLabel(names, labels(target.names)) && shareLabel(descriptor.groupNames, labels(target.groupNames))
                : shareLabel(names, labels(target));
        }).sort();
        return { ...base, candidates };
    });
    return rows;
}

function assign(rows, config, kinds, options) {
    const current = new Map(kinds.flatMap(kind => (config.mappings?.[kind] ?? []).map(row => [kind + ':' + row.plentyId, row.shopwareId])));
    const rules = new Map((config.dynamicProperties ?? []).map(row => [row.propertyId, row]));
    if (kinds.includes('dynamicProperty')) {
        for (const rule of rules.values()) {
            for (const { value, shopwareId } of rule.values) {
                current.set('dynamicProperty:' + rule.propertyId + ':' + createHash('sha256').update(value).digest('hex'), shopwareId);
            }
        }
    }
    const claims = new Map();
    for (const row of rows) {
        for (const id of row.candidates ?? []) claims.set(id, (claims.get(id) ?? 0) + 1);
    }
    return rows.map(({ candidates, ...row }) => {
        if (!candidates) return row;
        if (candidates.length === 0) return { ...row, status: 'reference_unconfirmed' };
        if (candidates.length !== 1 || claims.get(candidates[0]) > 1) return { ...row, status: 'reference_ambiguous', candidates };
        const [shopwareId] = candidates;
        const targetGroupId = options.get(shopwareId)?.groupId;
        const target = { shopwareId, ...(propertyKind(row.kind) ? { targetGroupId } : {}) };
        const existing = current.get(row.id);
        const configuredGroup = row.kind === 'dynamicProperty' ? rules.get(row.propertyId)?.shopwareGroupId : null;
        if ((existing && existing !== shopwareId) || [...current].some(([id, targetId]) => id !== row.id && targetId === shopwareId)
            || (configuredGroup && configuredGroup !== targetGroupId)) {
            return { ...row, ...target, status: 'existing_mapping_conflict' };
        }
        return { ...row, ...target, status: existing ? 'already_assigned' : 'matched' };
    });
}

export async function inspectLegacyProductReferences(items, entries, config, read, shopware) {
    const matched = new Map(entries.filter(row => ['matched', 'already_assigned'].includes(row.status))
        .map(row => [row.variationId, row.shopwareId]));
    const selected = items.filter(item => matched.has(item.variationId)).sort((a, b) => a.variationId - b.variationId);
    const { result: sources, metadata } = await productSources(selected, config, read);
    const sourceProperties = new Map();
    const readProperty = id => {
        if (!sourceProperties.has(id)) sourceProperties.set(id, read('v2/properties/' + id + '?with=names')
            .then(row => row?.id === id ? row : null).catch(() => null));
        return sourceProperties.get(id);
    };
    const pairs = await inBatches(selected, async ({ variationId, productNumber }) => {
        const source = sources.get(variationId);
        if (!source) return { variationId, status: 'source_variation_missing' };
        const actual = await shopware.productReferenceIdsById(matched.get(variationId)).catch(() => null);
        if (!actual || actual.productNumber !== productNumber) return { variationId, status: 'shopware_product_unverified' };
        const target = { ...actual.references, dynamicProperty: actual.references.propertyOption };
        const missing = legacyReferenceKinds.filter(kind => !source[kind] || !target[kind]);
        return { variationId, source, target, status: missing.length ? 'reference_data_incomplete' : 'confirmed',
            ...(missing.length ? { missing } : {}) };
    });
    const checked = [];
    const optionIds = [...new Set(pairs.flatMap(row => row.target?.propertyOption ?? []))];
    const options = optionIds.length ? await shopware.variantOptionDescriptors(optionIds).catch(() => new Map()) : new Map();
    const propertyRows = [];
    for (const kind of legacyReferenceKinds) {
        const evidence = pairs.filter(row => row.source?.[kind] && row.target?.[kind])
            .map(row => ({ variationId: row.variationId, source: row.source[kind], target: row.target[kind] }));
        const proposed = await proposals(kind, evidence, config, read, shopware, metadata, readProperty, options);
        if (propertyKind(kind)) propertyRows.push(...proposed);
        else checked.push(...assign(proposed, config, [kind], options));
    }
    checked.push(...assign(propertyRows, config, ['propertyOption', 'dynamicProperty', 'variantOption'], options));
    return { products: pairs.map(({ source, target, ...row }) => row), entries: checked,
        proposedMappings: checked.filter(row => row.status === 'matched').map(({ id, kind, plentyId, shopwareId, propertyId, language, value }) =>
            ({ id, kind, plentyId, shopwareId, ...(kind === 'dynamicProperty' ? { propertyId, language, value } : {}) })) };
}

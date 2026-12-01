// SPDX-License-Identifier: GPL-3.0-only

const isId = value => Number.isSafeInteger(value) && value > 0 && value <= 2147483647;
const canonicalLabel = value => value.normalize('NFC').trim().replace(/\s+/gu, ' ').toLowerCase();
const labels = names => [...new Set(names.filter(value => typeof value === 'string').map(canonicalLabel).filter(Boolean))].sort();
const sortedNumbers = ids => [...ids].sort((a, b) => a - b);
const sharesLabel = (left, right) => left.some(name => right.includes(name));

async function readBatches(input, callback) {
    const output = [];
    for (let offset = 0; offset < input.length; offset += 8) {
        output.push(...await Promise.all(input.slice(offset, offset + 8).map(callback)));
    }
    return output;
}

function plentyLabels(row, key) {
    if (!Array.isArray(row[key])) throw new Error('legacy_variant_attribute_data_unavailable');
    return labels([row.backendName, ...row[key].map(item => item.name)]);
}

async function sourceVariations(items, read) {
    const result = new Map();
    for (let offset = 0; offset < items.length; offset += 25) {
        const batch = new Map(items.slice(offset, offset + 25).map(item => [item.variationId, item.itemId]));
        const data = await read('pim/variations?itemsPerPage=25&with=base,attributeValues&ids=' + [...batch.keys()].join(','));
        if (!Array.isArray(data?.entries) || data.isLastPage !== true) throw new Error('legacy_variant_attribute_data_unavailable');
        for (const row of data.entries) {
            if (!batch.has(row.id) || result.has(row.id) || row.base?.itemId !== batch.get(row.id)) {
                throw new Error('legacy_variant_attribute_data_unavailable');
            }
            if (!row.base.mainVariationId || row.base.mainVariationId === row.id) {
                result.set(row.id, null);
                continue;
            }
            const values = row.attributeValues;
            if (!isId(row.base.mainVariationId) || !Array.isArray(values)
                || values.some(value => !isId(value.attributeId) || !isId(value.valueId))
                || new Set(values.map(value => value.attributeId)).size !== values.length
                || new Set(values.map(value => value.valueId)).size !== values.length) {
                throw new Error('legacy_variant_attribute_data_unavailable');
            }
            result.set(row.id, { itemId: row.base.itemId, parentVariationId: row.base.mainVariationId, values });
        }
    }
    return result;
}

async function pairedVariants(items, entries, sources, parentSkuIds, shopware) {
    const parents = new Map();
    return readBatches(items, async item => {
        const { variationId, productNumber } = item;
        const { shopwareId } = entries.get(variationId);
        const status = code => ({ variationId, status: code });
        if (!sources.has(variationId)) {
            return status('source_variation_missing');
        }
        const source = sources.get(variationId);
        if (source === null) {
            return status('source_main_variation');
        }
        const target = await shopware.productVariantById(shopwareId);
        if (target === null || target.productNumber !== productNumber || !target.parentId) {
            return status('target_variant_unverified');
        }
        if (!parents.has(source.parentVariationId)) {
            parents.set(source.parentVariationId, parentSkuIds(source.itemId, source.parentVariationId));
        }
        const main = await parents.get(source.parentVariationId);
        if (main.length !== 1 || main[0] !== target.parentId) {
            return status('target_parent_unverified');
        }
        return { variationId, parentVariationId: source.parentVariationId, shopwareParentId: target.parentId,
            values: source.values, optionIds: target.optionIds, status: 'confirmed' };
    });
}

async function readAttributes(pairs, read) {
    const byAttribute = new Map();
    for (const pair of pairs) {
        for (const { attributeId, valueId } of pair.values) {
            if (!byAttribute.has(attributeId)) byAttribute.set(attributeId, new Set());
            byAttribute.get(attributeId).add(valueId);
        }
    }
    const groupLabels = new Map(await readBatches([...byAttribute.keys()], async attributeId => {
        const group = await read('items/attributes/' + attributeId + '?with=names');
        if (group?.id !== attributeId) throw new Error('legacy_variant_attribute_data_unavailable');
        return [attributeId, plentyLabels(group, 'attributeNames')];
    }));
    const valuePairs = [...byAttribute].flatMap(([attributeId, ids]) => [...ids].map(valueId => [attributeId, valueId]));
    const values = await readBatches(valuePairs, async ([attributeId, valueId]) => {
        const value = await read('items/attributes/' + attributeId + '/values/' + valueId + '?with=names');
        if (value?.id !== valueId || value.attributeId !== attributeId) {
            throw new Error('legacy_variant_attribute_data_unavailable');
        }
        return [valueId, { attributeId, groupNames: groupLabels.get(attributeId), names: plentyLabels(value, 'valueNames') }];
    });
    const result = new Map(values);
    if (result.size !== values.length) throw new Error('legacy_variant_attribute_data_unavailable');
    return result;
}

function evidenceIndex(pairs, field, key) {
    const result = new Map();
    for (const pair of pairs) {
        for (const value of pair[field]) {
            const id = key(value);
            if (!result.has(id)) result.set(id, new Set());
            result.get(id).add(pair.variationId);
        }
    }
    return result;
}

function reconstruct(source, targets, pairs) {
    const sourceEvidence = evidenceIndex(pairs, 'values', value => value.valueId);
    const targetEvidence = evidenceIndex(pairs, 'optionIds', id => id);
    const targetOptions = [...targets].map(([id, option]) => [id, {
        groupId: option.groupId, groupNames: labels(option.groupNames), names: labels(option.names),
    }]);
    const withNames = new Set(targetOptions.filter(([, option]) => option.names.length && option.groupNames.length).map(([id]) => id));
    const incomplete = new Set(pairs.filter(pair => pair.optionIds.some(id => !withNames.has(id))).map(pair => pair.variationId));
    return [...sourceEvidence].sort(([a], [b]) => a - b).map(([valueId, seen]) => {
        const { attributeId, groupNames, names } = source.get(valueId);
        const base = { attributeId, valueId, label: names[0] ?? null, evidenceVariationIds: sortedNumbers(seen) };
        if ([...seen].some(variationId => incomplete.has(variationId))) {
            return { ...base, status: 'target_option_data_incomplete' };
        }
        const candidates = targetOptions.filter(([id, option]) => {
            const observed = targetEvidence.get(id);
            return observed?.size === seen.size && [...seen].every(variation => observed.has(variation))
                && sharesLabel(groupNames, option.groupNames) && sharesLabel(names, option.names);
        });
        if (candidates.length !== 1) {
            return { ...base, status: candidates.length > 1 ? 'option_ambiguous' : 'option_unconfirmed' };
        }
        const [[shopwareId, option]] = candidates;
        return { ...base, shopwareId, shopwareGroupId: option.groupId, status: 'matched' };
    });
}

function reconcile(rows, mappings, descriptors, attributes) {
    const mapping = new Map(mappings.map(row => [Number(row.plentyId), row.shopwareId]));
    const confirmed = rows.filter(row => row.status === 'matched');
    for (const row of confirmed) {
        const { valueId, attributeId, shopwareId, shopwareGroupId } = row;
        if (confirmed.some(other => other !== row && (other.shopwareId === shopwareId
            || (other.attributeId === attributeId) !== (other.shopwareGroupId === shopwareGroupId)))) {
            row.status = 'attribute_mapping_ambiguous';
        } else if ((mapping.has(valueId) && mapping.get(valueId) !== shopwareId)
            || [...mapping].some(([otherValue, otherOption]) => otherValue !== valueId && (
                otherOption === shopwareId || (attributes.get(otherValue)?.attributeId === attributeId
                    && descriptors.has(otherOption) && descriptors.get(otherOption).groupId !== shopwareGroupId)
            ))) {
            row.status = 'existing_mapping_conflict';
        } else if (mapping.get(valueId) === shopwareId) {
            row.status = 'already_assigned';
        }
    }
}

export async function inspectLegacyVariantOptions(items, entries, config, read, shopware, parentSkuIds, mainCopies = []) {
    const accepted = new Map(entries.filter(row => ['matched', 'already_assigned'].includes(row.status))
        .map(row => [row.variationId, row]));
    const matched = items.filter(item => accepted.has(item.variationId));
    const sources = await sourceVariations(matched, read);
    const paired = await pairedVariants(matched, accepted, sources, parentSkuIds, shopware);
    const confirmed = [...paired.filter(row => row.status === 'confirmed'), ...mainCopies.filter(row => row.status === 'verified_pair')
        .map(row => ({ variationId: row.variationId, values: row.sourceOptions, optionIds: row.optionIds }))];
    const attributes = await readAttributes(confirmed, read);
    const mappings = config.mappings?.variantOption ?? [];
    const currentOptions = mappings.filter(row => attributes.has(Number(row.plentyId))).map(row => row.shopwareId);
    const ids = [...new Set([...confirmed.flatMap(row => row.optionIds), ...currentOptions])].sort();
    const options = ids.length ? await shopware.variantOptionDescriptors(ids) : new Map();
    const rows = reconstruct(attributes, options, confirmed);
    reconcile(rows, mappings, options, attributes);

    return { variants: paired.map(({ values, optionIds, ...evidence }) => evidence),
        entries: rows, proposedMappings: rows.filter(row => row.status === 'matched')
            .map(row => ({ plentyId: String(row.valueId), shopwareId: row.shopwareId })) };
}

// SPDX-License-Identifier: GPL-3.0-only

const kinds = ['manufacturer', 'unit', 'deliveryTime', 'tag'];
const shopwareId = /^[a-f0-9]{32}$/;
const text = (value, limit) => typeof value === 'string' && value === value.trim() && value.length > 0
    && Buffer.byteLength(value) <= limit;

export function referenceDataPlans(preview, configuration) {
    if (preview.referenceDataSource !== 'catalogue' || preview.catalogueId !== configuration.catalogueId
        || !Array.isArray(preview.referenceData)) {
        throw new Error('catalogue_reference_source_unavailable');
    }
    const result = new Map();
    const identities = new Set();
    for (const plan of preview.referenceData) {
        const { kind, plentyId, shopwareId: target, issue } = plan ?? {};
        const source = kind + ':' + plentyId;
        if (!kinds.includes(kind) || !Number.isInteger(plentyId) || plentyId < 1 || plentyId > 2147483647
            || !shopwareId.test(target ?? '') || result.has(target) || identities.has(source)
            || configuration.mappings[kind]?.some(row => row.plentyId === String(plentyId))
            || (issue !== undefined ? issue !== 'reference_source_unavailable' : !validPlan(plan))) {
            throw new Error('catalogue_reference_plan_invalid');
        }
        identities.add(source);
        result.set(target, plan);
    }
    return result;
}

function validPlan(plan) {
    const { kind, name, translations, fields } = plan;
    if (!text(name, 255) || !Array.isArray(translations) || translations.length > 100
        || translations.some(row => !/^[a-z]{2}$/.test(row?.language ?? '') || !text(row?.name, 255))
        || new Set(translations.map(row => row.language)).size !== translations.length) return false;
    if (kind === 'tag') return fields === undefined && translations.length === 0;
    if (!fields || typeof fields !== 'object' || Array.isArray(fields)) return false;
    const keys = Object.keys(fields);
    if (kind === 'unit') return keys.length === 1 && text(fields.shortCode, 255);
    if (kind === 'deliveryTime') return keys.length === 3 && Number.isInteger(fields.min) && fields.min >= 0
        && fields.max === fields.min && fields.unit === 'day';
    return keys.length === 2 && translations.length === 0 && (fields.description === null || text(fields.description, 16000))
        && (fields.link === null || (text(fields.link, 255) && /^https?:\/\//i.test(fields.link)));
}

export function referencesForProduct(product, plans) {
    return [...new Set([product.manufacturerId, product.unitId, product.deliveryTimeId, ...(product.catalogueAssociations?.tag ?? [])])]
        .filter(id => plans.has(id));
}

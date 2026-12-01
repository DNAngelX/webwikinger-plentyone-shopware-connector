// SPDX-License-Identifier: GPL-3.0-only

const kinds = ['manufacturer', 'unit', 'deliveryTime', 'tag', 'category'];
const shopwareId = /^[a-f0-9]{32}$/;
const categoryTextLimits = { description: 65535, metaTitle: 4096, metaDescription: 4096, keywords: 4096 };
const text = (value, limit) => typeof value === 'string' && value === value.trim() && value.length > 0
    && Buffer.byteLength(value) <= limit;
const requiredContactFields = { name: 255, street: 255, postcode: 32, city: 255, country: 255 };
const optionalContactFields = { houseNumber: 64, email: 254, phone: 128, url: 1024 };

export function referenceLayoutMissing(preview, configuration) {
    return Boolean(configuration.shopwareCategoryCmsPageId && Array.isArray(preview.referenceData)
        && preview.referenceData.some(row => row?.kind === 'category' && row.issue === undefined
            && row.fields?.cmsPageId === undefined));
}

export function referenceCategoryImagesMissing(preview, configuration) {
    return configuration.exportCategoryImages === true && Array.isArray(preview.referenceData)
        && preview.referenceData.some(row => row?.kind === 'category' && row.issue === undefined && !Object.hasOwn(row, 'image'));
}

export function referenceCategoryOrderMissing(preview, configuration) {
    return configuration.exportCategoryOrder === true && Array.isArray(preview.referenceData)
        && preview.referenceData.some(row => row?.kind === 'category' && row.issue === undefined && !Object.hasOwn(row, 'position'));
}

export function referenceCategoryCustomFieldsMissing(preview, configuration) {
    return Boolean(configuration.categoryCustomFields?.length && Array.isArray(preview.referenceData)
        && preview.referenceData.some(row => row?.kind === 'category' && row.issue === undefined
            && (!Array.isArray(row.translations) || row.translations.length === 0
                || row.translations.some(translation => translation?.customFields === undefined))));
}

export function referenceManufacturerContactsMissing(preview, configuration) {
    return configuration.exportManufacturerContacts === true && Array.isArray(preview.referenceData)
        && preview.referenceData.some(row => row?.kind === 'manufacturer' && row.issue === undefined && row.fields?.contacts === undefined);
}

export function manufacturerLogoFolder(configuration) {
    return configuration.mappings.mediaFolder?.find(row => row.plentyId === 'manufacturer')?.shopwareId;
}

export function referenceManufacturerLogosMissing(preview, configuration) {
    return Boolean(manufacturerLogoFolder(configuration) && Array.isArray(preview.referenceData)
        && preview.referenceData.some(row => row?.kind === 'manufacturer' && row.issue === undefined && !Object.hasOwn(row, 'logo')));
}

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
            || (kind === 'category' && !shopwareId.test(configuration.shopwareCategoryRootId ?? ''))
            || (plan.logo !== undefined && (kind !== 'manufacturer' || !shopwareId.test(manufacturerLogoFolder(configuration) ?? '')
                || !validManufacturerLogo(plan.logo)))
            || configuration.mappings[kind]?.some(row => row.plentyId === String(plentyId))
            || (issue !== undefined ? issue !== 'reference_source_unavailable' : !validPlan(plan, configuration))) {
            throw new Error('catalogue_reference_plan_invalid');
        }
        identities.add(source);
        result.set(target, plan);
    }
    const categoryAnchors = new Set([configuration.shopwareCategoryRootId,
        ...(configuration.mappings.category ?? []).map(row => row.shopwareId)]);
    const ordered = new Map();
    for (const [id, plan] of result) {
        if (plan.kind !== 'category' || plan.issue || ordered.has(id)) {
            ordered.set(id, plan);
            continue;
        }
        const branch = new Map();
        let current = plan;
        while (current && !ordered.has(current.shopwareId)) {
            if (current.kind !== 'category' || current.issue || categoryAnchors.has(current.shopwareId)
                || branch.has(current.shopwareId) || branch.size >= 32) {
                throw new Error('catalogue_reference_plan_invalid');
            }
            branch.set(current.shopwareId, current);
            const parent = current.fields.parentId;
            if (categoryAnchors.has(parent)) break;
            current = result.get(parent);
            if (!current || current.kind !== 'category' || current.issue) {
                throw new Error('catalogue_reference_plan_invalid');
            }
        }
        for (const [target, entry] of [...branch].reverse()) ordered.set(target, entry);
    }
    return ordered;
}

function validManufacturerLogo(logo) {
    if (logo === null) return true;
    if (typeof logo === 'object' && !Array.isArray(logo)) {
        return Object.keys(logo).length === 1 && logo.issue === 'manufacturer_logo_source_invalid';
    }
    if (!text(logo, 2048) || /[\x00-\x20\\]/.test(logo) || !URL.canParse(logo)) return false;
    const url = new URL(logo);
    return url.protocol === 'https:' && url.hostname !== '' && !url.username && !url.password && !url.hash;
}

function validPlan(plan, configuration) {
    const { kind, name, translations, fields } = plan;
    if (!text(name, 255) || !Array.isArray(translations) || translations.length > 100
        || translations.some(row => !/^[a-z]{2}$/.test(row?.language ?? '') || !text(row?.name, 255))
        || new Set(translations.map(row => row.language)).size !== translations.length) return false;
    if (kind === 'tag') return fields === undefined && translations.length === 0;
    if (!fields || typeof fields !== 'object' || Array.isArray(fields)) return false;
    const keys = Object.keys(fields);
    if (kind === 'unit') return keys.length === 1 && text(fields.shortCode, 255);
    if (kind === 'category') {
        return shopwareId.test(fields.parentId ?? '') && keys.every(key => ['parentId', 'cmsPageId'].includes(key))
            && fields.cmsPageId === (configuration.shopwareCategoryCmsPageId ?? undefined)
            && (fields.cmsPageId === undefined || shopwareId.test(fields.cmsPageId))
            && (!configuration.categoryCustomFields?.length || translations.length > 0)
            && (plan.image === undefined || configuration.exportCategoryImages === true)
            && validCategoryImage(plan.image)
            && (plan.position === undefined || (configuration.exportCategoryOrder === true
                && (plan.position === null || (Number.isInteger(plan.position) && plan.position >= -2147483648 && plan.position <= 2147483647))))
            && translations.every(({ language, name, customFields, ...content }) => validCategoryCustomFields(customFields, plan.plentyId, configuration)
                && Object.entries(content).every(([key, value]) => Object.hasOwn(categoryTextLimits, key)
                    && (value === null || (text(value, categoryTextLimits[key]) && !/[\x00\x7f]/.test(value)))));
    }
    if (kind === 'deliveryTime') return keys.length === 3 && Number.isInteger(fields.min) && fields.min >= 0
        && fields.max === fields.min && fields.unit === 'day';
    const contactEnabled = configuration.exportManufacturerContacts === true;
    return keys.length === (contactEnabled ? 3 : 2) && translations.length === 0
        && (fields.description === null || text(fields.description, 16000))
        && (fields.link === null || (text(fields.link, 255) && /^https?:\/\//i.test(fields.link)))
        && (contactEnabled ? validManufacturerContacts(fields.contacts) : fields.contacts === undefined);
}

function validManufacturerContacts(contacts) {
    const line = (value, limit) => text(value, limit) && !/[\x00-\x1f\x7f]/.test(value);
    return Array.isArray(contacts) && contacts.length <= 2 && contacts.every(row => row && !Array.isArray(row)
        && ['manufacturer', 'responsible'].includes(row.role)
        && Object.entries(requiredContactFields).every(([key, limit]) => line(row[key], limit))
        && Object.entries(row).every(([key, value]) => key === 'role' || Object.hasOwn(requiredContactFields, key)
            || (Object.hasOwn(optionalContactFields, key) && line(value, optionalContactFields[key]))))
        && new Set(contacts.map(row => row.role)).size === contacts.length;
}

function validCategoryCustomFields(values, plentyId, configuration) {
    const mappings = configuration.categoryCustomFields ?? [];
    if (mappings.length === 0) return values === undefined;
    return values && typeof values === 'object' && !Array.isArray(values) && Object.keys(values).length === mappings.length
        && mappings.every(({ field, source }) => {
            if (!Object.hasOwn(values, field)) return false;
            const value = values[field];
            return source === 'id' ? value === plentyId : value === null || (text(value, 65535) && !/[\x00\x7f]/.test(value));
        });
}

function validCategoryImage(image) {
    if (image === null || image === undefined) return true;
    if (typeof image !== 'object' || Array.isArray(image)) return false;
    if (Object.hasOwn(image, 'issue')) {
        return Object.keys(image).length === 1 && ['category_image_source_missing', 'category_image_source_invalid'].includes(image.issue);
    }
    return Object.keys(image).every(key => ['path', 'origin'].includes(key))
        && text(image.path, 1024) && !/[\\\x00-\x1f\x7f]/.test(image.path)
        && !/%[0-9a-f]{2}/i.test(image.path) && image.path.split('/').every(part => part && part === part.trim() && part !== '.' && part !== '..')
        && (image.origin === undefined || /^https:\/\/[a-z0-9][a-z0-9.-]{0,252}$/.test(image.origin));
}

export function referencesForProduct(product, plans) {
    const ids = new Set([product.manufacturerId, product.unitId, product.deliveryTimeId, ...(product.catalogueAssociations?.tag ?? [])]
        .filter(id => plans.has(id)));
    for (const id of product.catalogueAssociations?.category ?? []) {
        let plan = plans.get(id);
        const branch = [];
        while (plan && !ids.has(plan.shopwareId)) {
            branch.push(plan.shopwareId);
            plan = plans.get(plan.fields?.parentId);
        }
        for (const target of branch.reverse()) ids.add(target);
    }
    return [...ids];
}

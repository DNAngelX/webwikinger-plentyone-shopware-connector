// SPDX-License-Identifier: GPL-3.0-only

const maxMediaBytes = 12_000_000;
const maxImageRedirects = 4;
const imageRedirectStatuses = new Set([301, 302, 303, 307, 308]);
const extensions = new Map([
    ['image/jpeg', 'jpg'], ['image/png', 'png'], ['image/webp', 'webp'],
]);

function matchesImageType(bytes, extension) {
    if (extension === 'jpg') return bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]));
    if (extension === 'png') return bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    if (extension === 'gif') return ['GIF87a', 'GIF89a'].includes(bytes.toString('ascii', 0, 6));
    return bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP';
}

export function mediaOrigins(setting) {
    const origins = new Set();
    for (const value of setting.split(',')) {
        const url = new URL(value.trim());
        if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/'
            || url.search || url.hash) throw new Error('invalid_PLENTY_MEDIA_ORIGINS');
        origins.add(url.origin);
    }
    return origins;
}

export function planImages(images, configuration) {
    const referrers = new Set(configuration.channelAssignments.map(entry => Number(entry.plentyReferrerId)));
    const ignoreAvailability = configuration.ignoreProductImageAvailability === true;
    const selected = new Map();
    for (const image of images) {
        const id = Number(image?.id);
        if (!Number.isSafeInteger(id) || id < 1 || (!ignoreAvailability && !Array.isArray(image.availabilities))) {
            throw new Error('incomplete_plenty_image_metadata');
        }
        const published = ignoreAvailability || image.availabilities.some(entry => {
            const value = Number(entry.value);
            if (entry.type === 'mandant') return value === -1 || value === configuration.plentyClientId;
            return entry.type === 'marketplace' && (value === -1 || referrers.has(value));
        });
        if (!published) continue;
        if (typeof image.url !== 'string' || image.url.length === 0 || selected.has(id)) {
            throw new Error('incomplete_plenty_image_metadata');
        }

        const names = Array.isArray(image.names) ? image.names.find(entry => entry.lang === 'de') : null;
        selected.set(id, {
            id, source: image.url, position: Number(image.position) || 0,
            title: names?.name, alt: names?.alternate,
        });
    }
    const ordered = [...selected.values()].sort((first, second) => first.position - second.position || first.id - second.id);
    return ordered.map((image, position) => ({ ...image, position, cover: position === 0 }));
}

const identityIssues = new Set([
    'variation_id_required', 'product_number_invalid', 'parent_variation_id_invalid',
    'parent_export_excluded', 'duplicate_catalogue_entry',
    'main_copy_source_changed', 'main_copy_source_unavailable', 'main_copy_product_number_invalid',
]);

function completeImages(response) {
    if (Array.isArray(response)) return response;
    if (!Array.isArray(response?.entries) || response.isLastPage === false
        || (Number.isInteger(response.totalsCount) && response.totalsCount > response.entries.length)) {
        throw new Error('incomplete_plenty_image_list');
    }
    return response.entries;
}

function imageError(error) {
    return error instanceof Error && /^[a-zA-Z0-9_:.]{1,140}$/.test(error.message)
        ? error.message : 'image_source_unavailable';
}

function unlinkedItemImage(image) {
    const linked = image?.hasVariationLink ?? image?.hasLinkedVariations;
    if (![0, '0', false, 1, '1', true].includes(linked)) {
        throw new Error('incomplete_plenty_image_metadata');
    }
    return Number(linked) === 0;
}

export async function collectImagePlans(entries, configuration, read) {
    const candidates = entries.filter(row => !row.excluded && !row.issues.some(issue => identityIssues.has(issue))
        && Number.isSafeInteger(row.variationId) && row.variationId >= 1
        && /^[a-f0-9]{32}$/.test(row.shopwareProductId ?? ''));
    if (candidates.length === 0) return new Map();
    const variationIds = candidates.map(row => row.variationId);
    const items = new Map();
    for (let index = 0; index < variationIds.length; index += 25) {
        const ids = variationIds.slice(index, index + 25);
        const listing = await read('pim/variations?' + new URLSearchParams({ ids: ids.join(','), with: 'base', itemsPerPage: '25' }));
        for (const row of listing.entries) items.set(Number(row.id), Number(row.base?.itemId));
    }
    const plans = new Map();
    const itemsWithImages = new Map();
    const allItemImages = configuration.fallbackToAllItemImages === true;

    for (const entry of candidates) {
        const { variationId, shopwareProductId: id, productNumber, parentVariationId } = entry;
        const target = { id, productNumber, variationId, ...(entry.mainVariationCopy ? { mainVariationCopy: entry.mainVariationCopy } : {}) };
        try {
            const itemId = items.get(variationId);
            if (!Number.isSafeInteger(itemId) || itemId < 1) throw new Error('variation_image_source_missing');
            const itemPath = 'items/' + itemId;
            let images = completeImages(await read(itemPath + '/variations/' + variationId + '/images'));
            if (images.length === 0 && (allItemImages || parentVariationId === null)) {
                if (!itemsWithImages.has(itemId)) {
                    itemsWithImages.set(itemId, completeImages(await read(itemPath + '/images')));
                }
                const itemImages = itemsWithImages.get(itemId);
                images = allItemImages ? itemImages : itemImages.filter(unlinkedItemImage);
            }
            plans.set(id, { ...target, images: planImages(images, configuration) });
        } catch (error) {
            plans.set(id, { ...target, sourceError: imageError(error) });
        }
    }
    return plans;
}

export async function downloadImage(source, allowedOrigins, { allowGif = false } = {}) {
    return await downloadMedia(source, allowedOrigins, false, allowGif);
}

export async function downloadProductFile(source, allowedOrigins) {
    return await downloadMedia(source, allowedOrigins, true);
}

async function fetchImage(initialUrl, allowedOrigins, signal) {
    let url = initialUrl;
    for (let redirects = 0; ; ++redirects) {
        const response = await fetch(url, { signal, redirect: 'manual' });
        if (!imageRedirectStatuses.has(response.status)) return response;

        await response.body?.cancel();
        if (redirects === maxImageRedirects) throw new Error('image_redirect_limit');
        const location = response.headers.get('location');
        if (!location || !URL.canParse(location, url)) throw new Error('image_redirect_invalid');
        url = new URL(location, url);
        if (url.protocol !== 'https:' || !allowedOrigins.has(url.origin) || url.username || url.password) {
            throw new Error('image_origin_not_allowed');
        }
    }
}

async function downloadMedia(source, allowedOrigins, productFile, allowGif = false) {
    const url = new URL(source);
    const kind = productFile ? 'product_file' : 'image';
    const file = productFile ? kind : 'image_file';
    if (url.protocol !== 'https:' || !allowedOrigins.has(url.origin) || url.username || url.password) throw new Error(kind + '_origin_not_allowed');
    const signal = AbortSignal.timeout(20000);
    const response = productFile ? await fetch(url, { signal, redirect: 'error' }) : await fetchImage(url, allowedOrigins, signal);
    if (!response.ok) throw new Error('plenty_' + kind + '_http_' + response.status);
    const mediaType = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
    let extension = productFile && mediaType === 'application/pdf' ? 'pdf' : extensions.get(mediaType);
    if (allowGif && mediaType === 'image/gif') extension = 'gif';
    if (productFile && mediaType === 'application/octet-stream') extension = 'binary';
    if (!extension || !response.body) {
        await response.body?.cancel();
        throw new Error(file + '_type_unsupported');
    }
    const chunks = [];
    let size = 0;
    for await (const chunk of response.body) {
        size += chunk.byteLength;
        if (size > maxMediaBytes) throw new Error(file + '_too_large');
        chunks.push(chunk);
    }
    const bytes = Buffer.concat(chunks, size);
    const pdf = bytes.toString('ascii', 0, 5) === '%PDF-';
    if (extension === 'binary') extension = pdf ? 'pdf' : [...extensions.values()].find(type => matchesImageType(bytes, type));
    if (!extension || (extension === 'pdf' ? !pdf : !matchesImageType(bytes, extension))) {
        throw new Error(file + '_type_mismatch');
    }
    return { bytes, extension };
}

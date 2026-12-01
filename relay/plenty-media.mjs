// SPDX-License-Identifier: GPL-3.0-only

const maxImageBytes = 12_000_000;
const extensions = new Map([
    ['image/jpeg', 'jpg'], ['image/png', 'png'], ['image/webp', 'webp'],
]);

function matchesImageType(bytes, extension) {
    if (extension === 'jpg') return bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]));
    if (extension === 'png') return bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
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
    const selected = new Map();
    for (const image of images) {
        const id = Number(image.id);
        if (!Number.isSafeInteger(id) || id < 1 || typeof image.url !== 'string' || !Array.isArray(image.availabilities)) continue;
        const published = image.availabilities.some(entry => {
            const value = Number(entry.value);
            if (entry.type === 'mandant') return value === -1 || value === configuration.plentyClientId;
            return entry.type === 'marketplace' && (value === -1 || referrers.has(value));
        });
        if (!published) continue;

        const names = Array.isArray(image.names) ? image.names.find(entry => entry.lang === 'de') : null;
        selected.set(id, {
            id, source: image.url, position: Number(image.position) || 0,
            title: names?.name, alt: names?.alternate,
        });
    }
    const ordered = [...selected.values()].sort((first, second) => first.position - second.position || first.id - second.id);
    return ordered.map((image, position) => ({ ...image, position, cover: position === 0 }));
}

export async function collectImagePlans(products, entries, configuration, read) {
    const validEntries = entries.filter(row => !row.excluded && row.issues.length === 0);
    if (validEntries.length === 0) return new Map();
    const variationIds = validEntries.map(row => row.variationId);
    const items = new Map();
    for (let index = 0; index < variationIds.length; index += 25) {
        const ids = variationIds.slice(index, index + 25);
        const listing = await read('pim/variations?' + new URLSearchParams({ ids: ids.join(','), with: 'base', itemsPerPage: '25' }));
        for (const row of listing.entries) items.set(Number(row.id), Number(row.base?.itemId));
    }
    const productVariations = new Map(validEntries.map(row => [row.productNumber, row.variationId]));
    const plans = new Map();
    const itemsWithImages = new Map();

    for (const product of products) {
        const variationId = productVariations.get(product.productNumber);
        const itemId = items.get(variationId);
        if (!Number.isSafeInteger(itemId) || itemId < 1) throw new Error('variation_image_source_missing');
        const itemPath = 'items/' + itemId;
        const linked = await read(itemPath + '/variations/' + variationId + '/images');
        let images = Array.isArray(linked) ? linked : linked.entries ?? [];
        if (images.length === 0 && product.parentId === null) {
            if (!itemsWithImages.has(itemId)) {
                const item = await read(itemPath + '/images');
                itemsWithImages.set(itemId, Array.isArray(item) ? item : item.entries ?? []);
            }
            images = itemsWithImages.get(itemId).filter(image =>
                Number(image.hasVariationLink ?? image.hasLinkedVariations) === 0);
        }
        plans.set(product.id, planImages(images, configuration));
    }
    return plans;
}

export async function downloadImage(source, allowedOrigins) {
    const url = new URL(source);
    if (!allowedOrigins.has(url.origin) || url.username || url.password) throw new Error('image_origin_not_allowed');
    const response = await fetch(url, { signal: AbortSignal.timeout(20000), redirect: 'error' });
    if (!response.ok) throw new Error('plenty_image_http_' + response.status);
    const extension = extensions.get(response.headers.get('content-type')?.split(';')[0].toLowerCase());
    if (!extension || !response.body) {
        await response.body?.cancel();
        throw new Error('image_file_type_unsupported');
    }
    const chunks = [];
    let size = 0;
    for await (const chunk of response.body) {
        size += chunk.byteLength;
        if (size > maxImageBytes) throw new Error('image_file_too_large');
        chunks.push(chunk);
    }
    const bytes = Buffer.concat(chunks, size);
    if (!matchesImageType(bytes, extension)) throw new Error('image_file_type_mismatch');
    return { bytes, extension };
}

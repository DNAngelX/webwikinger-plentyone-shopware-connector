// SPDX-License-Identifier: GPL-3.0-only

import { downloadProductFile, mediaOrigins } from './plenty-media.mjs';

export function productFileUrl(source, configuredBase, origins) {
    let url;
    try {
        if (source.startsWith('https://')) {
            url = new URL(source);
        } else {
            const parts = source.split('/');
            if (!/^\d+$/.test(parts[0]) || parts.length < 2 || parts.slice(1).some(part => part === '' || part === '.' || part === '..')) {
                throw new Error();
            }
            const base = new URL(configuredBase ?? '');
            if (base.username || base.password || base.search || base.hash) throw new Error();
            if (!base.pathname.endsWith('/')) base.pathname += '/';
            url = new URL('propertyItems/' + parts.map(encodeURIComponent).join('/'), base);
        }
    } catch {
        throw new Error('product_file_source_invalid');
    }
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) throw new Error('product_file_source_invalid');
    if (!origins.has(url.origin)) throw new Error('product_file_origin_not_allowed');
    return url;
}

export async function resolveProductFiles(fields, config, environment, shopware, scope, beforeWrite, media) {
    if (!fields || typeof fields !== 'object' || Array.isArray(fields)) throw new Error('product_file_fields_invalid');
    const entries = Object.entries(fields);
    if (!entries.length || entries.length > 15 || entries.some(([name, value]) => !/^[a-zA-Z][a-zA-Z0-9_]{0,63}$/.test(name)
        || (value !== null && (typeof value !== 'string' || value.length > 2048)))) throw new Error('product_file_fields_invalid');
    const folderMapping = config.mappings.mediaFolder ?? [];
    const folder = folderMapping.find(row => row.plentyId === 'productFiles')?.shopwareId
        ?? folderMapping.find(row => row.plentyId === 'default')?.shopwareId;
    const fetchesFiles = entries.some(([, source]) => source !== null);
    if (fetchesFiles && !environment.PLENTY_MEDIA_ORIGINS) throw new Error('product_file_origins_required');
    const origins = fetchesFiles ? mediaOrigins(environment.PLENTY_MEDIA_ORIGINS) : new Set();
    const sources = entries.map(([name, source]) => [name, source === null ? null : productFileUrl(source, environment.PLENTY_PRODUCT_FILE_BASE_URL, origins)]);
    const resolved = {};
    for (const [name, url] of sources) {
        if (url === null) {
            resolved[name] = null;
            continue;
        }
        if (!media.has(url.href)) {
            const file = await downloadProductFile(url, origins);
            media.set(url.href, await shopware.ensureProductFile(scope, file.bytes, file.extension, folder, beforeWrite));
        }
        resolved[name] = media.get(url.href);
    }
    return resolved;
}

// SPDX-License-Identifier: GPL-3.0-only

import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { legacySettingsApi } from './legacy-settings.mjs';
import { plentyAccessToken } from './plenty-session.mjs';

export const mappingApi = 'webwikinger-shopware/v1/';
const hash = /^[a-f0-9]{64}$/;
const uuid = /^[a-f0-9]{32}$/;
const blockSize = 200;
const maxCount = 50000;
const connections = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const variationId = value => Number.isInteger(value) && value >= 1 && value <= 2147483647;
const validEntry = row => row && variationId(row.variationId) && (row.shopwareId === null
    || (typeof row.shopwareId === 'string' && uuid.test(row.shopwareId)));

function normalize(rows) {
    if (!Array.isArray(rows) || rows.length < 1 || rows.length > maxCount
        || rows.some(row => !validEntry(row) || Object.keys(row).length !== 2)
        || new Set(rows.map(row => row.variationId)).size !== rows.length) {
        throw new Error('product_mapping_input_invalid');
    }
    const assigned = rows.filter(row => row.shopwareId !== null);
    if (new Set(assigned.map(row => row.shopwareId)).size !== assigned.length) {
        throw new Error('product_mapping_duplicate_shopware_id');
    }
    return rows.map(({ variationId, shopwareId }) => ({ variationId, shopwareId })).sort((a, b) => a.variationId - b.variationId);
}

async function retryWrite(request, path, body) {
    for (let attempt = 0; ; ++attempt) {
        try {
            return await request(path, body);
        } catch (error) {
            if (attempt === 4 || !/^plenty_http_(429|50[234])$/.test(error.message)) throw error;
            await new Promise(resolve => setTimeout(resolve, (attempt + 1) * (error.message.endsWith('429') ? 3000 : 800)));
        }
    }
}

export async function uploadProductMappings(revision, key, rows, request) {
    const byVariation = normalize(rows);
    const byProduct = byVariation.filter(row => row.shopwareId !== null)
        .sort((a, b) => a.shopwareId < b.shopwareId ? -1 : 1);
    const path = mappingApi + 'setup/drafts/' + revision;
    const upload = async (sort, ordered) => {
        const ids = [];
        for (let offset = 0; offset < ordered.length; offset += blockSize) {
            const entries = ordered.slice(offset, offset + blockSize);
            const expected = digest([key, sort, entries]);
            const result = await retryWrite(request, path + '/product-mapping-blocks', { sort, entries });
            if (result.blockId !== expected || result.sort !== sort || result.count !== entries.length) {
                throw new Error('product_mapping_block_unconfirmed');
            }
            ids.push(expected);
        }
        return ids;
    };
    const variationBlocks = await upload('variationId', byVariation);
    const productBlocks = await upload('shopwareId', byProduct);
    const expected = digest([key, variationBlocks, productBlocks]);
    const set = await retryWrite(request, path + '/product-mapping-sets', { variationBlocks, productBlocks });
    if (set.setId !== expected || set.connectionKey !== key || set.count !== byVariation.length
        || set.pages !== variationBlocks.length) throw new Error('product_mapping_set_unconfirmed');
    return set;
}

export async function* mappingPages(request, configuration) {
    if (!configuration.productMappingSetId) return;
    const key = configuration.connectionKey;
    const setId = configuration.productMappingSetId;
    const path = mappingApi + 'connections/' + encodeURIComponent(key) + '/product-mapping-sets/' + setId;
    let pages = 1;
    let count = null;
    let read = 0;
    let last = 0;
    for (let page = 1; page <= pages; page++) {
        const result = await request(path + '?page=' + page);
        if (result.setId !== setId || result.connectionKey !== key || result.page !== page
            || !Number.isInteger(result.pages) || result.pages < page || result.pages > maxCount / blockSize
            || !Number.isInteger(result.count) || result.count < 1 || result.count > maxCount
            || !Array.isArray(result.entries) || result.entries.length < 1 || result.entries.length > blockSize
            || (page > 1 && (pages !== result.pages || count !== result.count))) {
            throw new Error('product_mapping_page_unconfirmed');
        }
        pages = result.pages;
        count = result.count;
        for (const row of result.entries) {
            if (!validEntry(row) || row.variationId <= last) throw new Error('product_mapping_page_unconfirmed');
            last = row.variationId;
        }
        read += result.entries.length;
        if (read > count || (page === pages && read !== count)) throw new Error('product_mapping_page_unconfirmed');
        yield result.entries;
    }
}

export function productMappingLookup(request, revision, setId, role = 'main') {
    if (!setId) return null;
    const path = mappingApi + 'setup/drafts/' + revision + '/product-mapping?';
    const cache = new Map();
    return (field, id) => {
        const param = new URLSearchParams({ [field]: String(id), ...(role === 'copy' ? { role } : {}) }).toString();
        if (!cache.has(param)) {
            cache.set(param, request(path + param).then(result => {
                if (result.setId !== setId || (result.entry !== null
                    && (!validEntry(result.entry) || result.entry[field] !== id))) {
                    throw new Error('product_mapping_lookup_unconfirmed');
                }
                return result.entry;
            }).catch(error => {
                cache.delete(param);
                throw error;
            }));
        }
        return cache.get(param);
    };
}

export async function saveProductMappingDraft(revision, rows, request, merge = false) {
    if (!hash.test(revision)) throw new Error('product_mapping_revision_invalid');
    const draft = await request(mappingApi + 'setup/drafts/' + revision);
    const config = draft.configuration;
    if (draft.revision !== revision || !connections.test(config?.connectionKey ?? '')) {
        throw new Error('product_mapping_revision_invalid');
    }
    const incoming = Array.isArray(rows) && rows.length === 0 ? [] : normalize(rows);
    const combined = new Map();
    if (merge) {
        for await (const page of mappingPages(request, config)) {
            for (const row of page) combined.set(row.variationId, row);
        }
        for (const row of config.productOverrides ?? []) combined.set(row.variationId, row);
    }
    for (const row of incoming) combined.set(row.variationId, row);
    const set = combined.size ? await uploadProductMappings(revision, config.connectionKey, [...combined.values()], request)
        : { setId: null, connectionKey: config.connectionKey, count: 0, pages: 0 };
    const { productOverrides: _inline, productMappingSetId: _previousSet, ...candidate } = config;
    if (set.setId !== null) candidate.productMappingSetId = set.setId;
    const expected = await request(mappingApi + 'setup/preview', candidate);
    if (!hash.test(expected.revision ?? '') || expected.state !== 'draft'
        || (expected.configuration?.productMappingSetId ?? null) !== set.setId || expected.configuration?.connectionKey !== config.connectionKey) {
        throw new Error('product_mapping_draft_unconfirmed');
    }
    const saved = await retryWrite(request, mappingApi + 'setup/drafts', expected.configuration);
    if (saved.revision !== expected.revision || saved.state !== 'draft'
        || JSON.stringify(saved.configuration) !== JSON.stringify(expected.configuration)) {
        throw new Error('product_mapping_draft_unconfirmed');
    }
    return { ...set, baseRevision: revision, draftRevision: saved.revision, released: false };
}

async function main(args) {
    const [revision, source, option, ...extra] = args;
    if (!hash.test(revision ?? '') || !source || extra.length
        || (option !== undefined && option !== '--merge') || (source === '--export' && option !== undefined)) {
        throw new Error('usage_product_mappings_requires_revision_and_file_or_export');
    }
    const origin = new URL(process.env.PLENTY_CONNECTOR_URL ?? '');
    if (origin.protocol !== 'https:' || origin.username || origin.password || origin.search || origin.hash || origin.pathname !== '/') {
        throw new Error('invalid_plenty_configuration');
    }
    const request = legacySettingsApi(origin.href, await plentyAccessToken(origin));
    if (source !== '--export') {
        const rows = JSON.parse(await readFile(source, 'utf8'));
        console.log(JSON.stringify(await saveProductMappingDraft(revision, rows, request, option === '--merge')));
        return;
    }
    const draft = await request(mappingApi + 'setup/drafts/' + revision);
    if (draft.revision !== revision || !connections.test(draft.configuration?.connectionKey ?? '')) {
        throw new Error('product_mapping_revision_invalid');
    }
    const rows = new Map();
    for await (const page of mappingPages(request, draft.configuration)) {
        for (const row of page) rows.set(row.variationId, row);
    }
    for (const row of draft.configuration.productOverrides ?? []) rows.set(row.variationId, row);
    console.log(JSON.stringify([...rows.values()].sort((a, b) => a.variationId - b.variationId)));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    try {
        await main(process.argv.slice(2));
    } catch (error) {
        const code = error?.message ?? '';
        process.stderr.write((/^[A-Za-z0-9_:.]{1,140}$/.test(code) ? code : 'product_mapping_command_failed') + '\n');
        process.exitCode = 1;
    }
}

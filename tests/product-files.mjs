// SPDX-License-Identifier: GPL-3.0-only

import assert from 'node:assert/strict';
import { downloadImage, downloadProductFile } from '../relay/plenty-media.mjs';
import { productFileUrl, resolveProductFiles } from '../relay/product-files.mjs';

const origin = 'https://plenty.example.invalid';
const url = origin + '/tenant/propertyItems/123/Bedienung%20%C3%A4.pdf';
const origins = new Set([origin]);
const scope = 'a'.repeat(64);
const folder = 'b'.repeat(32);
const id = 'c'.repeat(32);
const bytes = Buffer.from('%PDF-1.6\n%%EOF');
const originalFetch = globalThis.fetch;
const environment = { PLENTY_MEDIA_ORIGINS: origin, PLENTY_PRODUCT_FILE_BASE_URL: origin + '/tenant' };
const config = { mappings: { mediaFolder: [{ plentyId: 'default', shopwareId: 'd'.repeat(32) }, { plentyId: 'productFiles', shopwareId: folder }] } };
const fieldSources = { pdf: '123/Bedienung ä.pdf', copy: url, removed: null };
const media = new Map();
let reads = 0;
let writes = 0;
let uploadedType = 'application/octet-stream';
let redirectMode = 'error';
const guard = async () => {};
const client = { ensureProductFile: async (targetScope, content, extension, targetFolder, beforeWrite) => {
    assert.equal(targetScope, scope);
    assert.deepEqual(content, bytes);
    assert.equal(extension, 'pdf');
    assert.equal(targetFolder, folder);
    assert.equal(beforeWrite, guard);
    writes++;
    return id;
} };

globalThis.fetch = async (target, options) => {
    assert.equal(target.href, url);
    assert.equal(options.redirect, redirectMode);
    reads++;
    return new Response(bytes, { headers: { 'Content-Type': uploadedType } });
};

try {
    assert.equal(productFileUrl(fieldSources.pdf, environment.PLENTY_PRODUCT_FILE_BASE_URL, origins).href, url);
    assert.throws(() => productFileUrl('123/../manual.pdf', origin, origins), /product_file_source_invalid/);
    assert.throws(() => productFileUrl('https://other.invalid/file.pdf', origin, origins), /product_file_origin_not_allowed/);
    assert.throws(() => productFileUrl(origin + '/file.pdf?token=fixture', origin, origins), /product_file_source_invalid/);
    const expected = { pdf: id, copy: id, removed: null };
    assert.deepEqual(await resolveProductFiles(fieldSources, config, environment, client, scope, guard, media), expected);
    assert.deepEqual(await resolveProductFiles(fieldSources, config, environment, client, scope, guard, media), expected);
    assert.equal(reads, 1);
    assert.equal(writes, 1);
    uploadedType = 'application/pdf';
    redirectMode = 'manual';
    await assert.rejects(() => downloadImage(url, origins), /image_file_type_unsupported/);
    uploadedType = 'image/png';
    redirectMode = 'error';
    await assert.rejects(() => downloadProductFile(url, origins), /product_file_type_mismatch/);
} finally {
    globalThis.fetch = originalFetch;
}

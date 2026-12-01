// SPDX-License-Identifier: GPL-3.0-only

import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { appendFile, readFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const source = { id: 'a'.repeat(32), productNumber: 'CROSS-1', name: 'Source' };
const target = { id: 'b'.repeat(32), productNumber: 'CROSS-26', name: 'Target on page 2' };
const groups = { Accessory: [target.id], ReplacementPart: [], Similar: [], Bundle: [] };
const empty = { ...groups, Accessory: [] };
const revision = 'e'.repeat(64);
const fingerprint = 'd'.repeat(64);
const installationId = 'c'.repeat(32);
const updatedSince = 1700000000;
const fixture = process.env.WEBWIKINGER_CROSS_SELLING_TEST_FILE;

const records = async path => (await readFile(path, 'utf8')).split('\n').filter(Boolean).map(line => JSON.parse(line));

if (fixture) {
    const record = data => appendFile(fixture, JSON.stringify(data) + '\n');
    const catalogueMode = process.env.WEBWIKINGER_CROSS_SELLING_TEST_CATALOGUE;
    const oldMappings = catalogueMode === 'old-mappings';
    const readAhead = ['prefetch', 'prefetch-incremental', 'old-read'].includes(catalogueMode);
    const incremental = Boolean(catalogueMode) && !oldMappings && (!readAhead || catalogueMode === 'prefetch-incremental');
    const configuration = { connectionKey: 'fixture', shopwareUrl: 'https://shop.example.invalid',
        transport: 'direct', exportCrossSelling: true, jobs: { products: true },
        incrementalProducts: incremental,
        ...(oldMappings ? { productMappingSetId: '4'.repeat(64) } : {}) };
    const isPaused = () => process.env.WEBWIKINGER_CROSS_SELLING_TEST_PAUSE === '1' && process.argv[1].endsWith('run-released.mjs');
    globalThis.fetch = async (input, options) => {
        const url = new URL(input);
        const path = url.pathname;
        const body = options.body ? JSON.parse(options.body) : null;
        if (path.endsWith('/health')) return Response.json({
            operations: ['catalogue.issues', ...(readAhead ? ['catalogue.read-ahead'] : [])],
        });
        if (path.endsWith('/state')) {
            const paused = isPaused() && (await records(fixture)).some(event => event.product?.id === target.id);
            return Response.json({ status: paused ? 'paused' : 'active', revision, stateVersion: 'f'.repeat(64) });
        }
        if (path.endsWith(revision)) return Response.json({ configuration, revision });
        if (path.endsWith('/installation')) return Response.json({ installationId });
        if (path.endsWith('/catalogue-checkpoint')) {
            assert.equal(url.searchParams.get('installationId'), installationId);
            return Response.json({ catalogueFingerprint: fingerprint, updatedSince, startedAt: Math.floor(Date.now() / 1000) });
        }
        if (path.endsWith('/catalogue-preview')) {
            const page = Number(url.searchParams.get('page'));
            const readKey = url.searchParams.get('catalogueReadKey');
            if (readAhead) {
                assert.match(readKey, /^[a-f0-9]{32}$/);
                assert.equal(url.searchParams.get('catalogueReadFingerprint'), page === 1 && !incremental ? null : fingerprint);
                await record({ previewPage: page, readKey });
            }
            if (incremental) {
                assert.equal(url.searchParams.get('catalogueFingerprint'), fingerprint);
                assert.equal(url.searchParams.get('updatedSince'), catalogueMode === 'full' ? null : String(updatedSince));
                if (!readAhead) await record({ previewPage: page });
            }
            const product = page === 1 ? source : target;
            const variationId = page === 1 ? 1 : 26;
            return Response.json({ page, nextPage: page === 1 ? 2 : null, exportCrossSelling: true, validCount: 1,
                entries: [{ variationId, shopwareProductId: product.id, productNumber: product.productNumber, issues: [] }],
                products: [{ ...product, crossSelling: { groups: page === 1 ? groups : empty } }],
                ...(readAhead && catalogueMode !== 'old-read' ? {
                    catalogueRead: { key: readKey, fingerprint, cacheHit: page === 2, nativePagesRead: page === 1 ? 2 : 0 },
                } : {}),
                ...(catalogueMode && catalogueMode !== 'old' ? {
                    catalogueFingerprint: fingerprint, updatedSince: catalogueMode === 'full' ? null : updatedSince,
                } : {}) });
        }
        if (path.endsWith('/catalogue-diagnostics')) {
            await record({ diagnostics: body });
            return Response.json({ updated: body.entries.length });
        }
        if (path.endsWith('/runs')) return Response.json({
            ...body, status: body.interruption ? 'interrupted' : body.counts.failed ? 'failed' : 'completed',
        });
        if (path === '/api/search/product') return Response.json({ data: [] });
        if (path === '/api/_action/sync') {
            const [product] = body.webwikinger.payload;
            assert.equal(product.crossSelling, undefined);
            await record({ product });
            return Response.json({});
        }
        if (path.startsWith('/api/product/')) {
            const row = (await records(fixture)).find(event => path.endsWith(event.product?.id))?.product;
            assert.ok(row);
            return Response.json({ data: row });
        }
        if (path.endsWith('/cross-selling')) {
            const productId = path.split('/').at(-2);
            assert.ok((await records(fixture)).some(event => event.product?.id === target.id));
            await record({ crossSelling: productId, groups: body.groups });
            return Response.json({ productId, scope: body.scope, groups: body.groups });
        }
        throw new Error('unexpected_test_request');
    };
} else {
    const directory = await mkdtemp(join(tmpdir(), 'webwikinger-cross-selling-test-'));
    const fixture = join(directory, 'requests.ndjson');
    const run = async (paused, catalogueMode = '') => {
        await writeFile(fixture, '');
        const { stdout } = await promisify(execFile)(process.execPath, [
            fileURLToPath(new URL('../relay/run-released.mjs', import.meta.url)), '--apply', '--products-only',
            ...(catalogueMode === 'full' ? ['--full'] : []),
        ], { env: {
            NODE_OPTIONS: '--import=' + import.meta.url,
            WEBWIKINGER_CROSS_SELLING_TEST_FILE: fixture,
            WEBWIKINGER_CROSS_SELLING_TEST_PAUSE: paused ? '1' : '0',
            WEBWIKINGER_CROSS_SELLING_TEST_CATALOGUE: catalogueMode,
            PLENTY_CONNECTOR_URL: 'https://plenty.example.invalid', PLENTY_CONNECTOR_TOKEN: 'test-token',
            SHOPWARE_CONNECTOR_URL: 'https://shop.example.invalid', SHOPWARE_CONNECTOR_CONNECTION_KEY: 'fixture',
            SHOPWARE_ACCESS_TOKEN: 'test-token', SHOPWARE_CURRENCY_ID: 'c'.repeat(32),
        } }).catch(error => {
            if ((paused || catalogueMode.startsWith('old')) && error.stdout?.trim()) return { stdout: error.stdout };
            throw error;
        });
        return { result: JSON.parse(stdout), events: await records(fixture) };
    };
    try {
        const first = await run(false);
        assert.equal(first.result.status, 'completed');
        assert.equal(first.result.counts.confirmed, 2);
        assert.deepEqual(first.events.filter(event => event.product || event.crossSelling).map(event => event.product?.id ?? event.crossSelling),
            [source.id, target.id, source.id, target.id]);
        const confirmed = first.events.filter(event => event.diagnostics?.segment === 51);
        assert.deepEqual(confirmed.map(event => event.diagnostics.page), [1, 2]);
        assert.ok(confirmed.every(event => event.diagnostics.entries[0].errors.length === 0));
        const paused = await run(true);
        assert.equal(paused.result.counts.failed, 2);
        assert.equal(paused.result.counts.confirmed, 0);
        assert.ok(paused.events.every(event => !event.crossSelling));
        const denied = paused.events.filter(event => event.diagnostics?.segment === 51);
        assert.ok(denied.every(event => event.diagnostics.entries[0].errors[0].code === 'connection_revision_not_active'));
        const incremental = await run(false, 'incremental');
        assert.deepEqual(incremental.result.catalogueSync, { catalogueFingerprint: fingerprint, installationId, updatedSince });
        assert.equal(incremental.result.counts.confirmed, 2);
        assert.deepEqual(incremental.events.filter(event => event.previewPage).map(event => event.previewPage), [1, 2]);
        const full = await run(false, 'full');
        assert.equal(full.result.catalogueSync.updatedSince, null);
        assert.equal(full.result.counts.confirmed, 2);
        const old = await run(false, 'old');
        assert.equal(old.result.interruption, 'catalogue_window_unavailable');
        assert.ok(old.events.every(event => !event.product && !event.crossSelling));
        const oldMappings = await run(false, 'old-mappings');
        assert.equal(oldMappings.result.interruption, 'catalogue_product_mapping_set_unavailable');
        assert.ok(oldMappings.events.every(event => !event.product && !event.crossSelling));
        const prefetch = await run(false, 'prefetch');
        assert.deepEqual(prefetch.result.cataloguePaging, { nativePagesRead: 2, cachedPages: 1 });
        assert.equal(prefetch.result.counts.confirmed, 2);
        assert.deepEqual(prefetch.events.filter(event => event.previewPage).map(event => event.readKey),
            [prefetch.result.runKey, prefetch.result.runKey]);
        const prefetchIncremental = await run(false, 'prefetch-incremental');
        assert.deepEqual(prefetchIncremental.result.cataloguePaging, { nativePagesRead: 2, cachedPages: 1 });
        assert.equal(prefetchIncremental.result.catalogueSync.updatedSince, updatedSince);
        const oldRead = await run(false, 'old-read');
        assert.equal(oldRead.result.interruption, 'catalogue_read_unavailable');
        assert.ok(oldRead.events.every(event => !event.product && !event.crossSelling));
        console.log('The released relay waited for a later catalogue page and honoured a pause before writing Cross-Selling.');
    } finally {
        await rm(directory, { recursive: true, force: true });
    }
}

// SPDX-License-Identifier: GPL-3.0-only

import { randomUUID } from 'node:crypto';
import { ShopwareAdmin } from './shopware.mjs';
import { collectImagePlans, downloadImage, mediaOrigins } from './plenty-media.mjs';

const revisionPattern = /^[a-f0-9]{64}$/;
const shopwareId = /^[a-f0-9]{32}$/;
const [revision, ...options] = process.argv.slice(2);
const flags = new Set(options);
const apply = flags.has('--apply');
const images = flags.has('--images');
const record = flags.has('--record-run');
if (!revisionPattern.test(revision ?? '') || flags.size !== options.length
    || (record && !apply) || options.some(option => !['--apply', '--images', '--record-run'].includes(option))) {
    process.stderr.write('Usage: node relay/run-plan.mjs <draft-revision> [--apply [--record-run]] [--images]\n');
    process.exit(2);
}

function required(name) {
    const value = process.env[name];
    if (!value) throw new Error('missing_' + name);
    return value;
}

function origin(name, { allowHttp = false } = {}) {
    const url = new URL(required(name));
    if ((url.protocol !== 'https:' && !(allowHttp && url.protocol === 'http:'))
        || url.username || url.password || url.search || url.hash) {
        throw new Error('invalid_' + name);
    }
    return url.href.replace(/\/$/, '');
}

async function plenty(base, token, path, body) {
    const r = await fetch(base + '/rest/' + path, {
        headers: { Accept: 'application/json', Authorization: 'Bearer ' + token,
            ...(body ? { 'Content-Type': 'application/json' } : {}) },
        ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
        redirect: 'error',
        signal: AbortSignal.timeout(20000),
    });
    if (!r.ok) throw new Error('plenty_http_' + r.status);
    return r.json();
}

async function shopwareToken(base) {
    if (process.env.SHOPWARE_ACCESS_TOKEN) return process.env.SHOPWARE_ACCESS_TOKEN;
    const r = await fetch(base + '/api/oauth/token', {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(12000),
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify({
            grant_type: 'client_credentials',
            client_id: required('SHOPWARE_INTEGRATION_KEY'),
            client_secret: required('SHOPWARE_INTEGRATION_SECRET'),
        }),
    });
    if (!r.ok) throw new Error('shopware_token_http_' + r.status);
    const token = (await r.json()).access_token;
    if (typeof token !== 'string' || !token) throw new Error('invalid_shopware_token');
    return token;
}

try {
    const startedAt = Math.floor(Date.now() / 1000);
    const runKey = record ? randomUUID().replaceAll('-', '') : null;
    const plentyBase = origin('PLENTY_CONNECTOR_URL');
    const plentyAccess = required('PLENTY_CONNECTOR_TOKEN');
    const request = (path, body) => plenty(plentyBase, plentyAccess, path, body);
    const api = 'webwikinger-shopware/v1/';
    if (record && !(await request(api + 'health')).operations.includes('run.report')) {
        throw new Error('run_reporting_unavailable');
    }
    const draft = await request(api + 'setup/drafts/' + revision);
    const allowPrivateHttp = draft.configuration?.transport === 'lanRelay';
    const shopwareBase = origin('SHOPWARE_CONNECTOR_URL', { allowHttp: allowPrivateHttp });
    if (allowPrivateHttp && draft.configuration.shopwareUrl === null) {
        if (required('SHOPWARE_CONNECTOR_CONNECTION_KEY') !== draft.configuration.connectionKey) {
            throw new Error('unexpected_relay_connection');
        }
    } else if (shopwareBase !== draft.configuration?.shopwareUrl) {
        throw new Error('unexpected_shopware_target');
    }
    const currency = required('SHOPWARE_CURRENCY_ID');
    if (!shopwareId.test(currency)) throw new Error('invalid_SHOPWARE_CURRENCY_ID');
    const preview = await request(api + 'setup/drafts/' + revision + '/catalogue-preview?currencyId=' + currency);

    const summary = { scanned: preview.entries.length, valid: preview.validCount, confirmed: [], failed: [] };
    let origins;
    let plans;
    if (images) {
        if (!draft.configuration.jobs.images) throw new Error('image_job_disabled');
        origins = mediaOrigins(required('PLENTY_MEDIA_ORIGINS'));
        plans = await collectImagePlans(preview.products, preview.entries, draft.configuration, request);
        summary.images = { waitingForProduct: [...plans.values()].flat().length, confirmed: 0, failed: [] };
    }
    if (apply && preview.products.length > 0) {
        const shopware = new ShopwareAdmin(shopwareBase, await shopwareToken(shopwareBase), { allowPrivateHttp });
        for (const product of preview.products) {
            try {
                summary.confirmed.push(await shopware.upsertProduct(product));
            } catch (error) {
                const code = error instanceof Error && /^[a-zA-Z0-9_:.]{1,140}$/.test(error.message)
                    ? error.message : 'shopware_request_failed';
                summary.failed.push({ productNumber: product.productNumber, code });
                continue;
            }
            for (const image of plans?.get(product.id) ?? []) {
                summary.images.waitingForProduct--;
                try {
                    const file = await downloadImage(image.source, origins);
                    await shopware.attachImage({ ...file, productId: product.id, sourceKey: String(image.id),
                        position: image.position, cover: image.cover, title: image.title, alt: image.alt });
                    summary.images.confirmed++;
                } catch (error) {
                    const code = error instanceof Error && /^[a-zA-Z0-9_:.]{1,140}$/.test(error.message)
                        ? error.message : 'image_transfer_failed';
                    summary.images.failed.push({ productNumber: product.productNumber, imageId: image.id, code });
                }
            }
        }
    }
    if (apply && (summary.valid < summary.scanned || summary.failed.length > 0 || summary.images?.failed.length)) {
        process.exitCode = 1;
    }
    if (record) {
        try {
            const report = await request(api + 'setup/drafts/' + revision + '/runs', {
                runKey, startedAt, finishedAt: Math.floor(Date.now() / 1000),
                counts: {
                    scanned: summary.scanned, valid: summary.valid, confirmed: summary.confirmed.length,
                    failed: summary.failed.length, imagesWaiting: summary.images?.waitingForProduct ?? 0,
                    imagesConfirmed: summary.images?.confirmed ?? 0, imagesFailed: summary.images?.failed.length ?? 0,
                },
            });
            if (!revisionPattern.test(report.runId ?? '')) throw new Error('invalid_run_report');
            summary.runId = report.runId;
        } catch {
            summary.reportingFailed = true;
            process.exitCode = 1;
        }
    }
    console.log(JSON.stringify({ mode: apply ? 'apply' : 'preview', ...summary }));
} catch (error) {
    const code = error instanceof Error && /^[a-zA-Z0-9_:.]{1,140}$/.test(error.message)
        ? error.message : 'request_failed';
    process.stderr.write(code + '\n');
    process.exitCode = 1;
}

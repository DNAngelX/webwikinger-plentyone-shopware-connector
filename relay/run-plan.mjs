// SPDX-License-Identifier: GPL-3.0-only

import { ShopwareAdmin } from './shopware.mjs';

const revisionPattern = /^[a-f0-9]{64}$/;
const shopwareId = /^[a-f0-9]{32}$/;
const [revision, ...options] = process.argv.slice(2);
const apply = options.length === 1 && options[0] === '--apply';
if (!revisionPattern.test(revision ?? '') || (options.length && !apply)) {
    process.stderr.write('Usage: node relay/run-plan.mjs <draft-revision> [--apply]\n');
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

async function plenty(base, token, path) {
    const r = await fetch(base + '/rest/webwikinger-shopware/v1/' + path, {
        headers: { Accept: 'application/json', Authorization: 'Bearer ' + token },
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
    const plentyBase = origin('PLENTY_CONNECTOR_URL');
    const plentyAccess = required('PLENTY_CONNECTOR_TOKEN');
    const draft = await plenty(plentyBase, plentyAccess, 'setup/drafts/' + revision);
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
    const preview = await plenty(plentyBase, plentyAccess,
        'setup/drafts/' + revision + '/catalogue-preview?currencyId=' + currency);

    const summary = { scanned: preview.entries.length, valid: preview.validCount, confirmed: [], failed: [] };
    if (apply && preview.products.length > 0) {
        const shopware = new ShopwareAdmin(shopwareBase, await shopwareToken(shopwareBase), { allowPrivateHttp });
        for (const product of preview.products) {
            try {
                summary.confirmed.push(await shopware.upsertProduct(product));
            } catch (error) {
                const code = error instanceof Error && /^[a-zA-Z0-9_:.]{1,140}$/.test(error.message)
                    ? error.message : 'shopware_request_failed';
                summary.failed.push({ productNumber: product.productNumber, code });
            }
        }
        if (summary.failed.length > 0) process.exitCode = 1;
    }
    console.log(JSON.stringify({ mode: apply ? 'apply' : 'preview', ...summary }));
} catch (error) {
    const code = error instanceof Error && /^[a-zA-Z0-9_:.]{1,140}$/.test(error.message)
        ? error.message : 'request_failed';
    process.stderr.write(code + '\n');
    process.exitCode = 1;
}

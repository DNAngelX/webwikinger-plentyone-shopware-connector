// SPDX-License-Identifier: GPL-3.0-only

import { verifyDomain } from './domain-probe.mjs';
import { plentyAccessToken } from './plenty-session.mjs';

try {
    const origin = new URL(process.env.PLENTY_CONNECTOR_URL ?? '');
    if (process.argv.length !== 2 || origin.protocol !== 'https:' || origin.username || origin.password
        || origin.search || origin.hash || origin.pathname !== '/') {
        throw new Error('domain_plenty_configuration_invalid');
    }
    const token = await plentyAccessToken(origin);
    const base = new URL('/rest/webwikinger-shopware/v1/', origin);
    const request = async (path, body) => {
        const headers = { Accept: 'application/json', Authorization: 'Bearer ' + token };
        if (body !== undefined) headers['Content-Type'] = 'application/json';
        const response = await fetch(new URL(path, base), { headers, redirect: 'error', signal: AbortSignal.timeout(20000),
            ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }) });
        const data = await response.json().catch(() => null);
        if (!response.ok || data === null) {
            throw new Error(typeof data?.error === 'string' ? data.error : 'plenty_http_' + response.status);
        }
        return data;
    };
    const result = await verifyDomain(process.env.SHOPWARE_CONNECTOR_CONNECTION_KEY, request);
    console.log(JSON.stringify(result));
    if (result.change?.status !== 'verified') process.exitCode = 1;
} catch (error) {
    const safe = error instanceof Error && /^[a-zA-Z0-9_:.]{1,140}$/.test(error.message);
    process.stderr.write((safe ? error.message : 'domain_verification_failed') + '\n');
    process.exitCode = 1;
}

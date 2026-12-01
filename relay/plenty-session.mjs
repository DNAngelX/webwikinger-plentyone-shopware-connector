// SPDX-License-Identifier: GPL-3.0-only

export async function plentyAccessToken(origin) {
    if (process.env.PLENTY_CONNECTOR_TOKEN) return process.env.PLENTY_CONNECTOR_TOKEN;
    const username = process.env.PLENTY_CONNECTOR_USERNAME;
    const password = process.env.PLENTY_CONNECTOR_PASSWORD;
    if (!username || !password) throw new Error('missing_plenty_credentials');
    const response = await fetch(new URL('/rest/login', origin), {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(20000),
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password }),
    });
    if (!response.ok) throw new Error('plenty_login_http_' + response.status);
    const token = (await response.json()).access_token;
    if (typeof token !== 'string' || token === '') throw new Error('invalid_plenty_token');
    return token;
}

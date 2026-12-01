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

export function plentyApi(origin, token) {
    const url = new URL(origin);
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash
        || url.pathname !== '/' || typeof token !== 'string' || token === '') {
        throw new Error('invalid_plenty_configuration');
    }
    return async (path, body, method = body === undefined ? 'GET' : 'POST', responseType = 'json') => {
        const headers = { Accept: 'application/json', Authorization: 'Bearer ' + token };
        const options = { method, headers, redirect: 'error', signal: AbortSignal.timeout(20000) };
        if (body !== undefined) {
            headers['Content-Type'] = 'application/json';
            options.body = JSON.stringify(body);
        }
        const reply = await fetch(new URL('/rest/' + path, url), options);
        if (!reply.ok) throw new Error('plenty_http_' + reply.status);
        if (responseType === 'status') {
            await reply.body?.cancel();
            return true;
        }
        return reply.json();
    };
}

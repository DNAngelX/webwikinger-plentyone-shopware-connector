// SPDX-License-Identifier: GPL-3.0-only

import { ShopwareAdmin, shopwareOrigin, shopwareAccessToken } from './shopware.mjs';

import { inspectOrder, shopwareOrderId } from './order-plan.mjs';

try {
    const [revision, channel, ...extra] = process.argv.slice(2);
    if (!/^[a-f0-9]{64}$/.test(revision ?? '') || !shopwareOrderId.test(channel ?? '') || extra.length > 0) {
        throw new Error('usage_order_preflight_requires_revision_and_channel');
    }
    const plenty = new URL(process.env.PLENTY_CONNECTOR_URL ?? '');
    const plentyToken = process.env.PLENTY_CONNECTOR_TOKEN;
    if (plenty.protocol !== 'https:' || plenty.username || plenty.password || plenty.hash || plenty.search
        || plenty.pathname !== '/' || !plentyToken) throw new Error('invalid_plenty_configuration');
    const path = '/rest/webwikinger-shopware/v1/setup/drafts/' + revision;
    const response = await fetch(new URL(path, plenty), {
        headers: { Accept: 'application/json', Authorization: 'Bearer ' + plentyToken },
        redirect: 'error', signal: AbortSignal.timeout(20000),
    });
    if (!response.ok) throw new Error('plenty_http_' + response.status);
    const draft = await response.json();
    const configuration = draft.configuration;
    const assignment = configuration?.channelAssignments.find(row => row.shopwareSalesChannelId === channel);
    if (draft.revision !== revision || configuration?.jobs.orders !== true || !assignment) {
        throw new Error('order_channel_not_configured');
    }
    const options = { allowPrivateHttp: configuration.transport === 'lanRelay' };
    const origin = shopwareOrigin(process.env.SHOPWARE_CONNECTOR_URL, options);
    if (configuration.shopwareUrl === null
        ? process.env.SHOPWARE_CONNECTOR_CONNECTION_KEY !== configuration.connectionKey
        : origin !== configuration.shopwareUrl) throw new Error('unexpected_shopware_target');
    const shopware = new ShopwareAdmin(origin, await shopwareAccessToken(origin, process.env, options), options);
    const queue = await shopware.pendingOrders(channel, 25);
    const entries = [];
    for (const { orderId } of queue.entries) {
        try {
            const metadata = await shopware.orderTransferMetadata(orderId);
            entries.push({ orderId, ...inspectOrder(metadata, assignment, configuration) });
        } catch (error) {
            entries.push({ orderId, issues: [safeError(error)] });
        }
    }
    console.log(JSON.stringify({ revision, connectionKey: configuration.connectionKey, channel,
        enabled: queue.enabled, plentyClientId: configuration.plentyClientId,
        plentyReferrerId: assignment.plentyReferrerId, entries }));
} catch (error) {
    process.stderr.write(safeError(error) + '\n');
    process.exitCode = 1;
}

function safeError(error) {
    return error instanceof Error && /^[a-zA-Z0-9_:.]{1,140}$/.test(error.message)
        ? error.message : 'order_preflight_failed';
}

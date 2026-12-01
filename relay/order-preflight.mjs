// SPDX-License-Identifier: GPL-3.0-only

import { ShopwareAdmin, shopwareOrigin, shopwareAccessToken } from './shopware.mjs';

const idPattern = /^[a-f0-9]{32}$/;
const plentyIdPattern = /^[1-9][0-9]{0,15}$/;

function mapTarget(rows, target) {
    const matches = rows.filter(row => row.shopwareId === target);
    return matches.length === 1 && plentyIdPattern.test(matches[0].plentyId) ? matches[0].plentyId : null;
}

function resolveAssociation(rows, primary) {
    if (!Array.isArray(rows) || rows.length === 0) return null;
    if (primary) return rows.find(row => row.id === primary) ?? null;
    return rows.length === 1 ? rows[0] : null;
}

function inspectOrder(order, assignment, configuration) {
    const issues = [];
    if (order.salesChannelId !== assignment.shopwareSalesChannelId) throw new Error('queued_order_channel_mismatch');
    const transaction = resolveAssociation(order.transactions, order.primaryOrderTransactionId);
    const delivery = resolveAssociation(order.deliveries, order.primaryOrderDeliveryId);
    const paymentId = mapTarget(configuration.mappings.payment, transaction?.paymentMethodId);
    const shippingId = mapTarget(configuration.mappings.shipping, delivery?.shippingMethodId);
    if (!paymentId) issues.push('payment_mapping_missing_or_ambiguous');
    if (!shippingId) issues.push('shipping_mapping_missing_or_ambiguous');
    if (!idPattern.test(order.billingAddressId ?? '')) issues.push('billing_address_missing');
    if (!idPattern.test(delivery?.shippingOrderAddressId ?? '')) issues.push('shipping_address_missing');
    if (!idPattern.test(order.currencyId ?? '')) issues.push('currency_missing');
    const lines = Array.isArray(order.lineItems) ? order.lineItems : [];
    if (!lines.length) issues.push('order_items_missing');
    if (lines.length > 250) issues.push('order_items_limit_exceeded');
    if (lines.some(line => line.type !== 'product' || line.parentId != null)) issues.push('order_has_special_line_items');
    if (lines.some(line => line.type === 'product'
        && (!idPattern.test(line.productId ?? '') || !Number.isSafeInteger(line.quantity) || line.quantity < 1))) {
        issues.push('product_line_invalid');
    }
    return { paymentId, shippingId, itemCount: lines.length, issues };
}

try {
    const [revision, channel, ...extra] = process.argv.slice(2);
    if (!/^[a-f0-9]{64}$/.test(revision ?? '') || !idPattern.test(channel ?? '') || extra.length > 0) {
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

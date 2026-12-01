// SPDX-License-Identifier: GPL-3.0-only

import { createHash } from 'node:crypto';
import { cents, restRows, shopwareOrderId } from './order-plan.mjs';
import { ShopwareAdmin, assertShopwareInstallation, shopwareAccessToken, shopwareOrigin } from './shopware.mjs';
import { orderBackendSystemId } from './order-backend-link.mjs';

const prefix = 'webwikinger-shopware/v1/';
const nativeId = id => Number.isInteger(id) && id > 0 && id <= 2147483647;
const hash = /^[a-f0-9]{64}$/;
const orderNumber = value => typeof value === 'string' && value.trim() === value
    && value.length > 0 && Buffer.byteLength(value) <= 120 && !/[\x00-\x1f\x7f]/.test(value);

function exactExternalReference(order, value) {
    if (!Array.isArray(order.properties)) return false;
    const references = order.properties.filter(row => row?.typeId === 7);
    return references.length === 1 && references[0].value === value;
}

async function scopedOrders(reference, assignment, clientId, request) {
    const query = new URLSearchParams({ externalOrderId: reference, referrerId: String(assignment.plentyReferrerId),
        itemsPerPage: '50', addOrderItems: 'false', 'with[]': 'properties' });
    const orders = restRows(await request('orders?' + query));
    const scoped = orders.filter(row => row.plentyId === clientId && row.typeId === 1 && row.referrerId === assignment.plentyReferrerId);
    if (scoped.some(row => !Array.isArray(row.properties))) throw new Error('order_legacy_reference_unavailable');
    return scoped.filter(row => row.properties.some(property => property?.typeId === 7 && property.value === reference));
}

export async function assertNoLegacyOrder(source, assignment, clientId, request) {
    if (!orderNumber(source.orderNumber) || source.salesChannelId !== assignment.shopwareSalesChannelId) {
        throw new Error('order_legacy_reference_unavailable');
    }
    if ((await scopedOrders(source.orderNumber, assignment, clientId, request)).length > 0) {
        throw new Error('order_legacy_reference_requires_review');
    }
}

export async function inspectLegacyOrder(orderId, assignment, clientId, request, shop) {
    const [source, legacy, existing] = await Promise.all([
        shop.orderLegacyMetadata(orderId), shop.legacyOrderReference(orderId, true), shop.orderShipmentReference(orderId),
    ]);
    if (source.id !== orderId || source.salesChannelId !== assignment.shopwareSalesChannelId) {
        throw new Error('order_legacy_channel_mismatch');
    }
    if (!legacy) throw new Error('order_legacy_receipt_missing');
    if (legacy.plentyId !== clientId || !nativeId(legacy.plentyOrderId) || (existing !== null && (existing.salesChannelId !== source.salesChannelId
        || (existing.plentyOrderId !== null && existing.plentyOrderId !== String(legacy.plentyOrderId))
        || (existing.legacyExternalOrderId !== undefined && existing.legacyExternalOrderId !== source.orderNumber)))) {
        throw new Error('order_legacy_receipt_conflict');
    }
    const query = new URLSearchParams({ addOrderItems: 'false' });
    for (const field of ['properties', 'amounts']) query.append('with[]', field);
    if (!orderNumber(source.orderNumber)) throw new Error('order_legacy_reference_unavailable');
    if (/^ww-sw-[0-9a-f]{32}$/.test(source.orderNumber)) throw new Error('order_legacy_receipt_conflict');
    const [native, historical, current] = await Promise.all([
        request('orders/' + legacy.plentyOrderId + '?' + query),
        scopedOrders(source.orderNumber, assignment, clientId, request),
        scopedOrders('ww-sw-' + orderId, assignment, clientId, request),
    ]);
    if (historical.length !== 1 || historical[0].id !== legacy.plentyOrderId || current.length) {
        throw new Error('order_legacy_receipt_conflict');
    }
    const amount = native?.amounts?.filter(row => row.currency === source.currency?.isoCode && row.isSystemCurrency === true);
    if (native?.id !== legacy.plentyOrderId || native.plentyId !== clientId || native.typeId !== 1
        || native.referrerId !== assignment.plentyReferrerId
        || !exactExternalReference(native, source.orderNumber) || !/^[A-Z]{3}$/.test(source.currency?.isoCode ?? '')
        || amount?.length !== 1 || !Number.isFinite(amount[0].grossTotal) || !Number.isFinite(source.amountTotal)
        || cents(amount[0].grossTotal) !== cents(source.amountTotal)) {
        throw new Error('order_legacy_plenty_order_unverified');
    }
    return { orderId, orderNumber: source.orderNumber, plentyOrderId: legacy.plentyOrderId,
        currency: source.currency.isoCode, grossMinor: cents(source.amountTotal),
        status: existing?.legacyExternalOrderId ? 'already_referenced' : 'verified' };
}

export function legacyOrderReviewId(connectionKey, { stateVersion, revision, targetIdentity }, channel, entries) {
    const proposals = entries.map(({ orderId, orderNumber, plentyOrderId, currency, grossMinor }) =>
        ({ orderId, orderNumber, plentyOrderId, currency, grossMinor }));
    return createHash('sha256').update(JSON.stringify([connectionKey, stateVersion, revision, targetIdentity, channel, proposals])).digest('hex');
}

async function openLegacyOrderShop(connectionKey, configuration, environment) {
    const transport = { allowPrivateHttp: configuration.transport === 'lanRelay' };
    const target = shopwareOrigin(environment.SHOPWARE_CONNECTOR_URL, transport);
    if (configuration.shopwareUrl === null ? environment.SHOPWARE_CONNECTOR_CONNECTION_KEY !== connectionKey
        : configuration.shopwareUrl !== target) throw new Error('unexpected_shopware_target');
    return new ShopwareAdmin(target, await shopwareAccessToken(target, environment, transport), transport);
}

export async function inspectLegacyOrderInstallation(connectionKey, channel, revision, request, environment) {
    const draft = await request(prefix + 'setup/drafts/' + revision);
    const configuration = draft.configuration;
    if (draft.revision !== revision || configuration?.connectionKey !== connectionKey
        || !nativeId(configuration.plentyClientId)
        || !configuration.channelAssignments?.some(row => row.shopwareSalesChannelId === channel)) {
        throw new Error('order_legacy_connection_unverified');
    }
    const shop = await openLegacyOrderShop(connectionKey, configuration, environment);
    const [identity, missing] = await Promise.all([shop.installationId(), shop.missingReferences('salesChannel', [channel])]);
    if (missing.length) throw new Error('order_legacy_channel_mismatch');

    return identity;
}

export async function reviewLegacyOrders(connectionKey, channel, ids, request, environment, approval, options = {}) {
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(connectionKey ?? '') || !shopwareOrderId.test(channel ?? '')
        || !Array.isArray(ids) || !ids.length || ids.length > 100 || new Set(ids).size !== ids.length
        || ids.some(id => !shopwareOrderId.test(id ?? '')) || (approval !== undefined && !hash.test(approval))) {
        throw new Error('order_legacy_selection_invalid');
    }
    const statePath = prefix + 'connections/' + encodeURIComponent(connectionKey) + '/state';
    const state = await request(statePath);
    if (state.connectionKey !== connectionKey || !hash.test(state.revision ?? '') || !hash.test(state.stateVersion ?? '')
        || !shopwareOrderId.test(state.targetIdentity ?? '') || !['active', 'paused'].includes(state.status)) {
        throw new Error('order_legacy_connection_unverified');
    }
    if (options.stateVersion !== undefined && options.stateVersion !== state.stateVersion) throw new Error('order_legacy_connection_changed');
    if (approval !== undefined && state.status !== 'paused') throw new Error('order_legacy_pause_required');
    const draft = await request(prefix + 'setup/drafts/' + state.revision);
    const configuration = draft.configuration;
    const assignment = configuration?.channelAssignments?.find(row => row.shopwareSalesChannelId === channel);
    if (draft.revision !== state.revision || configuration?.connectionKey !== connectionKey || !assignment
        || !nativeId(configuration.plentyClientId)) throw new Error('order_legacy_connection_unverified');
    const shop = await openLegacyOrderShop(connectionKey, configuration, environment);
    await assertShopwareInstallation(shop, state.targetIdentity);
    const entries = [];
    for (const orderId of ids) {
        try {
            entries.push(await inspectLegacyOrder(orderId, assignment, configuration.plentyClientId, request, shop));
        } catch (error) {
            const issue = /^[a-zA-Z0-9_:.]{1,140}$/.test(error?.message ?? '') ? error.message : 'order_legacy_review_failed';
            entries.push({ orderId, status: 'blocked', issue });
        }
    }
    const claims = new Map();
    for (const entry of entries) {
        if (entry.status !== 'blocked') claims.set(entry.plentyOrderId, (claims.get(entry.plentyOrderId) ?? 0) + 1);
    }
    for (const entry of entries) {
        if (claims.get(entry.plentyOrderId) > 1) {
            entry.status = 'blocked';
            entry.issue = 'order_legacy_duplicate_target';
        }
    }
    const guard = async () => {
        const current = await request(statePath);
        if (current.revision !== state.revision || current.targetIdentity !== state.targetIdentity
            || current.stateVersion !== state.stateVersion || current.status !== state.status) {
            throw new Error('order_legacy_connection_changed');
        }
    };
    await guard();
    const ready = state.status === 'paused' && !entries.some(row => row.status === 'blocked');
    const reviewId = ready ? legacyOrderReviewId(connectionKey, state, channel, entries) : null;
    if (approval !== undefined) {
        if (approval !== reviewId) throw new Error('order_legacy_review_changed');
        const plentySystemId = await orderBackendSystemId(shop, request);
        for (const entry of entries) {
            try {
                await guard();
                await options.beforeWrite?.();
                await shop.adoptLegacyOrder(entry.orderId, channel, configuration.plentyClientId, entry.plentyOrderId, entry.orderNumber, plentySystemId);
                await guard();
                await options.beforeWrite?.();
                const receipt = await request(prefix + 'connections/' + encodeURIComponent(connectionKey) + '/legacy-orders', {
                    revision: state.revision, installationId: state.targetIdentity, salesChannelId: channel,
                    orderNumber: entry.orderNumber, plentyOrderId: entry.plentyOrderId, shopwareOrderId: entry.orderId,
                    ...(options.stateVersion === undefined ? {} : { stateVersion: state.stateVersion }),
                });
                if (receipt?.connectionKey !== connectionKey || receipt.installationId !== state.targetIdentity || receipt.salesChannelId !== channel
                    || receipt.orderNumber !== entry.orderNumber || receipt.plentyOrderId !== entry.plentyOrderId || receipt.shopwareOrderId !== entry.orderId) {
                    throw new Error('plenty_legacy_confirmation_mismatch');
                }
                entry.status = 'migrated';
            } catch (error) {
                entry.status = 'blocked';
                entry.issue = /^[a-zA-Z0-9_:.]{1,140}$/.test(error?.message ?? '') ? error.message : 'order_legacy_apply_failed';
            }
        }
    }
    return { connectionKey, revision: state.revision, salesChannelId: channel, reviewId, entries };
}

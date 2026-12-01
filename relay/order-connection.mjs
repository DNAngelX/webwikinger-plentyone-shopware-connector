// SPDX-License-Identifier: GPL-3.0-only

import { shopwareOrderId } from './order-plan.mjs';
import { plentyApi } from './plenty-session.mjs';
import { assertShopwareInstallation, ShopwareAdmin, shopwareAccessToken, shopwareOrigin } from './shopware.mjs';

const revisionPattern = /^[a-f0-9]{64}$/;
const restPrefix = 'webwikinger-shopware/v1/';

export async function activeOrderContext({ connection, channel, orderId, apply }, { origin, token, environment = process.env }) {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/.test(connection ?? '') || !shopwareOrderId.test(channel ?? '')
        || !shopwareOrderId.test(orderId ?? '') || typeof apply !== 'boolean') throw new Error('order_change_request_invalid');
    const request = plentyApi(origin, token);
    const statePath = restPrefix + 'connections/' + encodeURIComponent(connection) + '/state';
    const { status, revision, stateVersion, targetIdentity } = await request(statePath);
    if (status !== 'active' || !revisionPattern.test(revision ?? '') || !revisionPattern.test(stateVersion ?? '')) {
        throw new Error('order_revision_not_active');
    }
    const draft = await request(restPrefix + 'setup/drafts/' + revision);
    const configuration = draft.configuration;
    const assignment = configuration?.channelAssignments?.find(row => row.shopwareSalesChannelId === channel);
    if (draft.revision !== revision || configuration?.connectionKey !== connection || !assignment || configuration.jobs?.orders !== true) {
        throw new Error('order_channel_not_configured');
    }
    const options = { allowPrivateHttp: configuration.transport === 'lanRelay' };
    const target = shopwareOrigin(environment.SHOPWARE_CONNECTOR_URL, options);
    if (configuration.shopwareUrl === null ? environment.SHOPWARE_CONNECTOR_CONNECTION_KEY !== connection : configuration.shopwareUrl !== target) {
        throw new Error('unexpected_shopware_target');
    }
    const shop = new ShopwareAdmin(target, await shopwareAccessToken(target, environment, options), options);
    const beforeWrite = async () => {
        const current = await request(statePath);
        if (current.status !== 'active' || current.revision !== revision || current.stateVersion !== stateVersion) {
            throw new Error('order_revision_not_active');
        }
    };
    await assertShopwareInstallation(shop, targetIdentity);
    return { request, shop, revision, configuration, assignment, beforeWrite };
}

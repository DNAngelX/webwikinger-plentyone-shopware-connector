// SPDX-License-Identifier: GPL-3.0-only

import { plentyAccessToken } from './plenty-session.mjs';
import { syncActiveOrderAddresses } from './order-address-change.mjs';

try {
    const [connection, channel, orderId, mode, ...rest] = process.argv.slice(2);
    const apply = mode === '--apply';
    if (!connection || !channel || !orderId || (mode !== undefined && !apply) || rest.length) {
        throw new Error('usage_sync_order_addresses_connection_channel_order');
    }
    const origin = new URL(process.env.PLENTY_CONNECTOR_URL ?? '');
    if (origin.protocol !== 'https:' || origin.username || origin.password || origin.search || origin.hash || origin.pathname !== '/') {
        throw new Error('invalid_plenty_configuration');
    }
    const result = await syncActiveOrderAddresses({ connection, channel, orderId, apply }, { origin, token: await plentyAccessToken(origin) });
    console.log(JSON.stringify(result));
} catch (error) {
    console.error(/^[a-zA-Z0-9_]{1,140}$/.test(error?.message ?? '') ? error.message : 'order_address_change_failed');
    process.exitCode = 1;
}

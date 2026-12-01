// SPDX-License-Identifier: GPL-3.0-only

import { reviewLegacyOrders } from './legacy-orders.mjs';
import { legacySettingsApi } from './legacy-settings.mjs';
import { plentyAccessToken } from './plenty-session.mjs';

try {
    const [connection, channel, ...ids] = process.argv.slice(2);
    const approval = ids.at(-1)?.startsWith('--apply-review=') ? ids.pop().slice('--apply-review='.length) : undefined;
    const origin = new URL(process.env.PLENTY_CONNECTOR_URL ?? '');
    if (origin.protocol !== 'https:' || origin.username || origin.password || origin.search || origin.hash || origin.pathname !== '/') {
        throw new Error('invalid_plenty_configuration');
    }
    const read = legacySettingsApi(origin, await plentyAccessToken(origin));
    const result = await reviewLegacyOrders(connection, channel, ids, read, process.env, approval);
    console.log(JSON.stringify(result));
    if (result.entries.some(row => row.status === 'blocked')) process.exitCode = 1;
} catch (error) {
    const message = /^[a-zA-Z0-9_:.]{1,140}$/.test(error?.message ?? '') ? error.message : 'order_legacy_review_failed';
    process.stderr.write(message + '\n');
    process.exitCode = 1;
}

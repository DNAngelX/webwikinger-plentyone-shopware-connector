// SPDX-License-Identifier: GPL-3.0-only

export const validPlentySystemId = value => Number.isInteger(value) && value >= 1 && value <= 2147483647;

export async function orderBackendSystemId(shop, request) {
    if (!await shop.supportsOrderBackendLink()) return undefined;
    const health = await request('webwikinger-shopware/v1/health');
    if (health?.plugin !== 'WebwikingerShopware' || health.api !== 'v1'
        || (health.plentySystemId != null && !validPlentySystemId(health.plentySystemId))) {
        throw new Error('order_backend_system_unverified');
    }
    return health.plentySystemId ?? undefined;
}

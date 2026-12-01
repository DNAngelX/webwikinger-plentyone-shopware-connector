// SPDX-License-Identifier: GPL-3.0-only

import { createHash } from 'node:crypto';

export function catalogueOwnershipScope(origin, connectionKey) {
    return createHash('sha256').update(JSON.stringify([new URL(origin).origin, connectionKey])).digest('hex');
}

export async function applyCrossSelling(plans, shopware, scope, beforeWrite) {
    const confirmed = [];
    const failed = [];
    for (const { id, productNumber, plan, visibilityRestricted } of plans) {
        try {
            if (plan?.issue) {
                if (!/^cross_selling_[a-z_]+(?::[1-9][0-9]*)?$/.test(plan.issue)) {
                    throw new Error('cross_selling_plan_invalid');
                }
                throw new Error(plan.issue);
            }
            const client = await shopware();
            await beforeWrite();
            await client.syncCrossSelling({ id, productNumber }, scope, plan?.groups);
            confirmed.push({ id, productNumber, ...(visibilityRestricted ? { visibilityRestricted } : {}) });
        } catch (error) {
            const code = error instanceof Error && /^[a-zA-Z0-9_:.]{1,140}$/.test(error.message)
                ? error.message : 'cross_selling_write_failed';
            failed.push({ id, productNumber, code, ...(visibilityRestricted ? { visibilityRestricted } : {}) });
        }
    }
    return { confirmed, failed };
}

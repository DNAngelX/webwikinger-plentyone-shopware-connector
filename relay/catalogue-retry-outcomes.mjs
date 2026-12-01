// SPDX-License-Identifier: GPL-3.0-only

export function retryOutcomes(variationIds, entries, summary, mediaObserved, waitingForProduct) {
    const catalogue = new Map(entries.map(row => [row.variationId, row]));
    const productErrors = new Map(summary.failed.map(row => [row.id, row.code]));
    const imageErrors = new Map((summary.images?.failed ?? []).map(row => [row.productId, row.code]));
    const confirmed = summary.job === 'images' ? mediaObserved : new Set(summary.confirmed.map(row => row.id));
    return variationIds.map(variationId => {
        const row = catalogue.get(variationId);
        if (!row) return { variationId, status: 'missing' };
        if (row.excluded) return { variationId, status: 'excluded' };
        const target = row.shopwareProductId;
        const error = productErrors.get(target) ?? imageErrors.get(target);
        if (error) return { variationId, status: 'failed', code: error };
        if (confirmed.has(target)) return { variationId, status: 'confirmed' };
        if (waitingForProduct.has(target)) return { variationId, status: 'waiting' };
        return { variationId, status: 'failed', code: row.issues[0] ?? 'retry_target_not_confirmed' };
    });
}

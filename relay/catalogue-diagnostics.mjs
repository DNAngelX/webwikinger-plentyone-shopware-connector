// SPDX-License-Identifier: GPL-3.0-only

const imageIdentityIssues = new Set([
    'variation_id_required', 'product_number_invalid', 'parent_variation_id_invalid',
    'parent_export_excluded', 'duplicate_catalogue_entry',
]);

export function catalogueObservations(entries, summary, mediaObserved) {
    const confirmed = new Set(summary.confirmed.map(row => row.id));
    const failed = new Map(summary.failed.map(row => [row.id, row.code]));
    const restricted = new Set([...summary.confirmed, ...summary.failed].filter(row => row.visibilityRestricted).map(row => row.id));
    const imageErrors = new Map();
    for (const error of summary.images?.failed ?? []) {
        const group = imageErrors.get(error.productId) ?? [];
        group.push({ code: error.code, ...(error.imageId ? { imageId: error.imageId } : {}) });
        imageErrors.set(error.productId, group);
    }

    const observations = new Map();
    const add = (identity, job, phase, errors) => {
        const subject = identity.variationId ? 'v:' + identity.variationId
            : identity.productNumber ? 'n:' + identity.productNumber : 'r:' + identity.row;
        const key = JSON.stringify([subject, job, phase]);
        const current = observations.get(key);
        if (current) current.errors = [...current.errors, ...errors].slice(0, 50);
        else observations.set(key, { ...identity, job, phase, errors: errors.slice(0, 50) });
    };
    for (const [index, entry] of entries.entries()) {
        if (entry.excluded) continue;
        const id = entry.shopwareProductId;
        const identity = {
            variationId: entry.variationId ?? 0,
            productNumber: typeof entry.productNumber === 'string' && /^[^\u0000-\u001f]{0,64}$/.test(entry.productNumber)
                && Buffer.byteLength(entry.productNumber) <= 64 ? entry.productNumber : '',
            shopwareProductId: id ?? '',
            row: index + 1,
        };
        const job = summary.job ?? 'catalogue';
        const reasons = job === 'images' ? entry.issues.filter(code => imageIdentityIssues.has(code)) : entry.issues;
        add(identity, job, 'validation', reasons.map(code => ({ code })));
        if (confirmed.has(id) || failed.has(id)) {
            const phase = job === 'images' ? 'media' : 'product';
            const errors = [...(failed.has(id) ? [{ code: failed.get(id) }] : []),
                ...(restricted.has(id) ? [{ code: 'product_visibility_manually_restricted' }] : [])];
            if (job !== 'images' || failed.has(id)) add(identity, job, phase, errors);
        }
        if (mediaObserved.has(id) || imageErrors.has(id)) add(identity, 'images', 'media', imageErrors.get(id) ?? []);
    }
    return [...observations.values()];
}

export async function publishObservations(request, path, { segmentOffset = 0, ...batch }) {
    let updated = 0;
    for (let start = 0; start < batch.entries.length; start += 125) {
        const body = { ...batch, segment: segmentOffset + start / 125 + 1, entries: batch.entries.slice(start, start + 125) };
        for (let attempt = 0; attempt < 3; attempt++) {
            try {
                const result = await request(path, body);
                if (!Number.isInteger(result?.updated)) throw new Error('invalid_diagnostic_response');
                updated += result.updated;
                break;
            } catch (error) {
                if (attempt === 2 || !/^plenty_http_(409|50[234])$/.test(error.message)) throw error;
                await new Promise(resolve => setTimeout(resolve, 750 * (attempt + 1)));
            }
        }
    }
    return { updated };
}

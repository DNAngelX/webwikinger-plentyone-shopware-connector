// SPDX-License-Identifier: GPL-3.0-only

import { createHash } from 'node:crypto';
import { downloadImage } from './plenty-media.mjs';

export function imageFailure(error) {
    return error instanceof Error && /^[a-zA-Z0-9_:.]{1,140}$/.test(error.message)
        ? error.message : 'image_transfer_failed';
}

export function imageScope(plenty, shopware, connection, product) {
    return JSON.stringify([plenty, shopware, connection, product.variationId, product.id]);
}

export function imageRevision(image) {
    return createHash('sha256').update(JSON.stringify(image)).digest('hex');
}

const recordedReferences = record => [...(record?.attempted ?? []), record?.confirmed].filter(Boolean);

export async function syncImages({ plan, progress, shopware, origins, mediaFolderId, beforeWrite }) {
    const result = { confirmed: 0, detached: 0, failed: [] };
    const previous = progress ? new Map(progress.records().map(row => [row.id, row])) : new Map();
    const desired = new Map();
    for (const image of plan.images) {
        try {
            const file = await downloadImage(image.source, origins);
            const sourceKey = String(image.id);
            const prior = recordedReferences(previous.get(image.id));
            const next = {
                ...shopware.imageReference(plan.id, sourceKey, file.bytes),
                revision: imageRevision(image),
            };
            const attempts = [...new Map([...prior, next].map(ref => [ref.mediaId, ref])).values()];
            if (progress && attempts.length > 40) throw new Error('image_recovery_history_limit');
            await beforeWrite();
            if (progress) progress.attempt(image.id, attempts);
            const saved = await shopware.attachImage({
                ...file, productId: plan.id, productNumber: plan.productNumber, sourceKey, position: image.position,
                cover: !progress && image.cover, title: image.title, alt: image.alt, mediaFolderId,
                ...(progress ? { previousMediaIds: prior.map(ref => ref.mediaId) } : {}),
            });
            if (saved.mediaId !== next.mediaId || saved.productMediaId !== next.productMediaId) {
                throw new Error('image_assignment_mismatch');
            }
            if (progress) progress.confirm(image.id, next);
            desired.set(image.id, next);
            result.confirmed++;
        } catch (error) {
            const code = imageFailure(error);
            if (progress && code !== 'image_product_lease_lost') progress.fail(image.id, code);
            result.failed.push({ productNumber: plan.productNumber, imageId: image.id, code });
        }
    }

    if (!progress || result.failed.length) return result;
    const managed = new Map();
    const refs = [...desired.values(), ...[...previous.values()].flatMap(recordedReferences)];
    for (const ref of refs) {
        if (!managed.has(ref.productMediaId)) managed.set(ref.productMediaId, new Set());
        managed.get(ref.productMediaId).add(ref.mediaId);
    }
    try {
        if (managed.size > 0) {
            await beforeWrite();
            progress.touch();
            const cover = plan.images.find(image => image.cover);
            await shopware.updateManagedCover(plan.id, plan.productNumber, desired.get(cover?.id)?.productMediaId ?? null, managed);
        }
    } catch (error) {
        result.failed.push({ productNumber: plan.productNumber, code: imageFailure(error) });
        return result;
    }

    for (const row of previous.values()) {
        if (row.desired !== null) continue;
        const refs = recordedReferences(row);
        if (!refs.length) continue;
        try {
            await beforeWrite();
            progress.touch();
            if (await shopware.detachImage(plan.id, plan.productNumber, refs[0].productMediaId, refs.map(ref => ref.mediaId))) {
                result.detached++;
            }
            progress.forget(row.id);
        } catch (error) {
            const code = imageFailure(error);
            if (code !== 'image_product_lease_lost') progress.fail(row.id, code);
            result.failed.push({ productNumber: plan.productNumber, imageId: row.id, code });
        }
    }
    return result;
}

// SPDX-License-Identifier: GPL-3.0-only

import { downloadImage, mediaOrigins } from './plenty-media.mjs';

export async function syncCategoryImage(plan, config, environment, client, scope, guard) {
    const current = await client.categoryImage(plan.shopwareId, scope);
    if (current.manual) return;
    const image = plan.image;
    if (image?.issue) throw new Error(image.issue);
    let mediaId = null;
    if (image) {
        if (!environment.PLENTY_MEDIA_ORIGINS) throw new Error('category_image_origins_required');
        const origins = mediaOrigins(environment.PLENTY_MEDIA_ORIGINS);
        const configured = environment.PLENTY_CATEGORY_MEDIA_ORIGIN;
        const preferred = configured ? [...mediaOrigins(configured)] : [];
        if (preferred.length > 1) throw new Error('category_image_origin_invalid');
        const origin = preferred[0] ?? image.origin ?? (origins.size === 1 ? origins.values().next().value : null);
        if (origin === null || !origins.has(origin)) throw new Error('category_image_origin_not_allowed');
        const url = new URL('/documents/' + image.path.split('/').map(encodeURIComponent).join('/'), origin);
        const { bytes, extension } = await downloadImage(url, origins);
        const folder = config.mappings.mediaFolder?.find(row => row.plentyId === 'default')?.shopwareId;
        mediaId = await client.ensureCategoryMedia(plan.shopwareId, scope, bytes, extension, folder, guard);
    }
    if (current.mediaId !== mediaId) {
        await guard();
        await client.categoryImage(plan.shopwareId, scope, { expectedMediaId: current.mediaId, mediaId });
    }
}

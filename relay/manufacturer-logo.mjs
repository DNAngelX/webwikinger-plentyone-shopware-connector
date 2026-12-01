// SPDX-License-Identifier: GPL-3.0-only

import { downloadImage, mediaOrigins } from './plenty-media.mjs';

export async function syncManufacturerLogo(plan, folder, environment, client, scope, guard) {
    if (plan.logo === null) return;
    const current = await client.manufacturerLogo(plan.shopwareId, scope);
    if (current.mediaId !== null) return;
    if (plan.logo?.issue) throw new Error(plan.logo.issue);
    if (!environment.PLENTY_MEDIA_ORIGINS) throw new Error('manufacturer_logo_origins_required');
    const origins = mediaOrigins(environment.PLENTY_MEDIA_ORIGINS);
    const { bytes, extension } = await downloadImage(plan.logo, origins, { allowGif: true });
    const mediaId = await client.ensureManufacturerLogoMedia(plan.shopwareId, scope, bytes, extension, folder, guard);
    await guard();
    await client.manufacturerLogo(plan.shopwareId, scope, mediaId);
}

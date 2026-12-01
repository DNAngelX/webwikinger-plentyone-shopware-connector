// SPDX-License-Identifier: GPL-3.0-only

import { readFile } from 'node:fs/promises';
import { captureLegacyCatalogueFilters, listLegacyCatalogues, migrateLegacyCatalogue, previewLegacyCatalogue } from '../ui/legacy-catalogue.js';
import { legacySettingsApi } from './legacy-settings.mjs';
import { plentyAccessToken } from './plenty-session.mjs';

try {
    const [sourceId, file, action, reviewId, ...extra] = process.argv.slice(2);
    const list = sourceId === '--list' && file === undefined;
    const capture = sourceId === '--capture-filters' && file && action === undefined;
    if (!list && !capture && (!sourceId || !file || extra.length
        || (action === undefined ? reviewId !== undefined : action !== '--apply-review' || !/^[a-f0-9]{64}$/.test(reviewId ?? '')))) {
        throw new Error('usage_legacy_catalogue_requires_source_and_input');
    }
    const origin = new URL(process.env.PLENTY_CONNECTOR_URL ?? '');
    if (origin.protocol !== 'https:' || origin.username || origin.password || origin.search || origin.hash || origin.pathname !== '/') {
        throw new Error('invalid_plenty_configuration');
    }
    const read = legacySettingsApi(origin, await plentyAccessToken(origin));
    const options = file && !capture ? JSON.parse(await readFile(file, 'utf8')) : {};
    if (!options || typeof options !== 'object' || Array.isArray(options)) throw new Error('invalid_legacy_catalogue_input');
    const result = list ? { catalogues: await listLegacyCatalogues(read) }
        : capture ? await captureLegacyCatalogueFilters(read, file)
            : action ? await migrateLegacyCatalogue(read, sourceId, options, reviewId)
                : (await previewLegacyCatalogue(read, sourceId, options)).report;
    console.log(JSON.stringify(result));
} catch (error) {
    const detail = error instanceof Error && /^[a-zA-Z0-9_:.]{1,140}$/.test(error.message)
        ? error.message : 'legacy_catalogue_review_failed';
    process.stderr.write(detail + '\n');
    process.exitCode = 1;
}

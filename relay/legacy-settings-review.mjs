// SPDX-License-Identifier: GPL-3.0-only

import { readFile } from 'node:fs/promises';
import { legacySettingsApi, listLegacySettings, reviewLegacySettings } from './legacy-settings.mjs';
import { plentyAccessToken } from './plenty-session.mjs';

try {
    const [revision, source, action, file, ...extra] = process.argv.slice(2);
    const list = revision === '--list' && source === undefined;
    if (!list && (!/^[a-f0-9]{64}$/.test(revision ?? '') || !source || !/^[1-9][0-9]{0,15}$/.test(source)
        || extra.length > 0 || (action === undefined ? file !== undefined : action !== '--apply-review' || !file))) {
        throw new Error('usage_legacy_settings_requires_revision_and_source');
    }
    const origin = new URL(process.env.PLENTY_CONNECTOR_URL ?? '');
    if (origin.protocol !== 'https:' || origin.username || origin.password || origin.search || origin.hash || origin.pathname !== '/') {
        throw new Error('invalid_plenty_configuration');
    }
    const read = legacySettingsApi(origin, await plentyAccessToken(origin));
    const review = file ? JSON.parse(await readFile(file, 'utf8')) : undefined;
    if (file && (!review || typeof review !== 'object')) throw new Error('invalid_legacy_settings_review_selection');
    const result = list ? { sources: await listLegacySettings(read) }
        : await reviewLegacySettings(revision, Number(source), read, process.env, review);
    console.log(JSON.stringify(result));
} catch (error) {
    const detail = error instanceof Error && /^[a-zA-Z0-9_:.]{1,140}$/.test(error.message)
        ? error.message : 'legacy_settings_review_failed';
    process.stderr.write(detail + '\n');
    process.exitCode = 1;
}

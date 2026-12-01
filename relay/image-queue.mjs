// SPDX-License-Identifier: GPL-3.0-only

import { statSync } from 'node:fs';
import { ImageJournal } from './image-journal.mjs';
import { imageFailure } from './image-sync.mjs';
import { shopwareOrigin } from './shopware.mjs';
import { plentyAccessToken } from './plenty-session.mjs';

let journal;
try {
    const [option, ...extra] = process.argv.slice(2);
    if (extra.length > 0 || (option !== undefined && !/^--page=[1-9][0-9]{0,4}$/.test(option))) {
        throw new Error('usage_image_queue_optional_page');
    }
    const page = option ? Number(option.slice(7)) : 1;
    const connection = process.env.SHOPWARE_CONNECTOR_CONNECTION_KEY;
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(connection ?? '')) throw new Error('invalid_connection_key');
    const plenty = new URL(process.env.PLENTY_CONNECTOR_URL ?? '');
    if (plenty.protocol !== 'https:' || plenty.username || plenty.password || plenty.search || plenty.hash
        || plenty.pathname !== '/') throw new Error('invalid_plenty_configuration');
    let shopware = shopwareOrigin(process.env.SHOPWARE_CONNECTOR_URL, { allowPrivateHttp: true });
    if (process.env.PLENTY_CONNECTOR_TOKEN || (process.env.PLENTY_CONNECTOR_USERNAME && process.env.PLENTY_CONNECTOR_PASSWORD)) {
        const token = await plentyAccessToken(plenty);
        const route = '/rest/webwikinger-shopware/v1/connections/' + encodeURIComponent(connection) + '/state';
        const response = await fetch(new URL(route, plenty), {
            headers: { Accept: 'application/json', Authorization: 'Bearer ' + token },
            redirect: 'error', signal: AbortSignal.timeout(15000),
        });
        if (!response.ok) throw new Error('plenty_http_' + response.status);
        const state = await response.json();
        if (state.mediaScopeOrigin) {
            shopware = shopwareOrigin(state.mediaScopeOrigin, { allowPrivateHttp: true });
        }
    }
    const path = process.env.PLENTY_IMAGE_JOURNAL;
    if (!path || !statSync(path, { throwIfNoEntry: false })?.isFile()) throw new Error('image_journal_missing');
    journal = new ImageJournal(path);
    console.log(JSON.stringify(journal.list(plenty.origin, shopware, connection, page)));
} catch (error) {
    process.stderr.write(imageFailure(error) + '\n');
    process.exitCode = 1;
} finally {
    journal?.close();
}

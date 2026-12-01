// SPDX-License-Identifier: GPL-3.0-only

import { closeSync, constants, openSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export function relayDatabase(path, invalidPath) {
    if (!path || !isAbsolute(path)) throw new Error(invalidPath);
    const flags = constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW;
    closeSync(openSync(path, flags, 0o600));
    const database = new DatabaseSync(path);
    database.exec('PRAGMA busy_timeout = 5000');
    return database;
}

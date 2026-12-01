// SPDX-License-Identifier: GPL-3.0-only

import { closeSync, constants, openSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export class OrderJournal {
    #database;

    constructor(path) {
        if (!path || !isAbsolute(path)) throw new Error('absolute_order_journal_path_required');
        const flags = constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW;
        closeSync(openSync(path, flags, 0o600));
        this.#database = new DatabaseSync(path);
        this.#database.exec(`
            PRAGMA busy_timeout = 5000;
            CREATE TABLE IF NOT EXISTS order_import_step (
                scope TEXT NOT NULL,
                step TEXT NOT NULL,
                remote_id INTEGER,
                PRIMARY KEY (scope, step)
            );
        `);
    }

    async ensure(scope, step, lookup, create, beforeCreate) {
        const existing = this.#database.prepare(
            'SELECT remote_id FROM order_import_step WHERE scope = ? AND step = ?'
        ).get(scope, step);
        if (existing?.remote_id) return existing.remote_id;

        const recovered = await lookup();
        if (recovered !== null) return this.#store(scope, step, recovered);
        await beforeCreate();
        const claimed = this.#database.prepare(
            'INSERT OR IGNORE INTO order_import_step (scope, step) VALUES (?, ?)'
        ).run(scope, step);
        if (claimed.changes !== 1) throw new Error('order_step_uncertain_' + step);

        return this.#store(scope, step, await create());
    }

    #store(scope, step, id) {
        if (!Number.isSafeInteger(id) || id < 1) throw new Error('invalid_order_step_id_' + step);
        const result = this.#database.prepare(`
            INSERT INTO order_import_step (scope, step, remote_id) VALUES (?, ?, ?)
            ON CONFLICT (scope, step) DO UPDATE SET remote_id = excluded.remote_id
            WHERE order_import_step.remote_id IS NULL OR order_import_step.remote_id = excluded.remote_id
        `).run(scope, step, id);
        if (result.changes !== 1) throw new Error('order_step_conflict_' + step);
        return id;
    }

    close() {
        this.#database.close();
    }
}

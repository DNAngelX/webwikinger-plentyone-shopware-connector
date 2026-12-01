// SPDX-License-Identifier: GPL-3.0-only

import { randomUUID } from 'node:crypto';
import { imageRevision } from './image-sync.mjs';
import { relayDatabase } from './relay-database.mjs';

const leaseDuration = 600_000;

export class ImageJournal {
    #database;

    constructor(path) {
        this.#database = relayDatabase(path, 'absolute_image_journal_path_required');
        this.#database.exec(`
            CREATE TABLE IF NOT EXISTS image_product_lease (
                scope TEXT PRIMARY KEY, owner TEXT NOT NULL, expires_at INTEGER NOT NULL
            );
            CREATE TABLE IF NOT EXISTS product_image (
                scope TEXT NOT NULL, image_id INTEGER NOT NULL,
                desired TEXT, confirmed TEXT, attempted TEXT, product_confirmed INTEGER NOT NULL DEFAULT 0,
                last_error TEXT, error_desired TEXT,
                PRIMARY KEY (scope, image_id)
            );
        `);
        this.#database.exec('BEGIN IMMEDIATE');
        try {
            const columns = this.#database.prepare('PRAGMA table_info(product_image)').all();
            if (!columns.some(column => column.name === 'last_error')) {
                this.#database.exec('ALTER TABLE product_image ADD COLUMN last_error TEXT');
            }
            if (!columns.some(column => column.name === 'error_desired')) {
                this.#database.exec('ALTER TABLE product_image ADD COLUMN error_desired TEXT');
            }
            this.#database.exec('COMMIT');
        } catch (error) {
            this.#database.exec('ROLLBACK');
            throw error;
        }
    }

    async withProduct(scope, action) {
        const owner = randomUUID();
        const now = Date.now();
        const acquired = this.#database.prepare(`
            INSERT INTO image_product_lease (scope, owner, expires_at) VALUES (?, ?, ?)
            ON CONFLICT (scope) DO UPDATE SET owner = excluded.owner, expires_at = excluded.expires_at
            WHERE image_product_lease.expires_at <= ?
        `).run(scope, owner, now + leaseDuration, now);
        if (acquired.changes !== 1) throw new Error('image_product_busy');
        const touch = () => {
            const current = Date.now();
            const renewed = this.#database.prepare(`
                UPDATE image_product_lease SET expires_at = ? WHERE scope = ? AND owner = ? AND expires_at > ?
            `).run(current + leaseDuration, scope, owner, current);
            if (renewed.changes !== 1) throw new Error('image_product_lease_lost');
        };
        try {
            return await action({
                observe: images => { touch(); this.#observe(scope, images); },
                productConfirmed: () => {
                    touch();
                    this.#database.prepare('UPDATE product_image SET product_confirmed = 1 WHERE scope = ?').run(scope);
                },
                records: () => this.#records(scope),
                touch,
                attempt: (id, value) => {
                    touch();
                    this.#database.prepare('UPDATE product_image SET attempted = ? WHERE scope = ? AND image_id = ?')
                        .run(JSON.stringify(value), scope, id);
                },
                confirm: (id, value) => {
                    touch();
                    this.#database.prepare(`
                        UPDATE product_image SET confirmed = ?, attempted = NULL, last_error = NULL, error_desired = NULL
                        WHERE scope = ? AND image_id = ?
                    `)
                        .run(JSON.stringify(value), scope, id);
                },
                fail: (id, error) => {
                    touch();
                    this.#database.prepare('UPDATE product_image SET last_error = ?, error_desired = desired WHERE scope = ? AND image_id = ?')
                        .run(error, scope, id);
                },
                forget: id => {
                    touch();
                    this.#database.prepare('DELETE FROM product_image WHERE scope = ? AND image_id = ? AND desired IS NULL')
                        .run(scope, id);
                },
            });
        } finally {
            this.#database.prepare('DELETE FROM image_product_lease WHERE scope = ? AND owner = ?').run(scope, owner);
        }
    }

    #observe(scope, images) {
        const upsert = this.#database.prepare(`
            INSERT INTO product_image (scope, image_id, desired) VALUES (?, ?, ?)
            ON CONFLICT (scope, image_id) DO UPDATE SET desired = excluded.desired
        `);
        this.#database.exec('BEGIN IMMEDIATE');
        try {
            this.#database.prepare('UPDATE product_image SET desired = NULL, product_confirmed = 0 WHERE scope = ?').run(scope);
            for (const image of images) upsert.run(scope, image.id, JSON.stringify(image));
            this.#database.prepare(`
                DELETE FROM product_image WHERE scope = ? AND desired IS NULL AND confirmed IS NULL AND attempted IS NULL
            `).run(scope);
            this.#database.exec('COMMIT');
        } catch (error) {
            this.#database.exec('ROLLBACK');
            throw error;
        }
    }

    #records(scope) {
        return this.#database.prepare(`
            SELECT image_id, desired, confirmed, attempted, product_confirmed
            FROM product_image WHERE scope = ? ORDER BY image_id
        `).all(scope).map(row => ({
            id: row.image_id, desired: JSON.parse(row.desired), confirmed: JSON.parse(row.confirmed),
            attempted: JSON.parse(row.attempted), productConfirmed: row.product_confirmed === 1,
        }));
    }

    list(plenty, shopware, connection, page) {
        const prefix = JSON.stringify([plenty, shopware, connection]).slice(0, -1) + ',';
        const rows = this.#database.prepare(`
            SELECT scope, image_id, desired, confirmed, product_confirmed, last_error, error_desired FROM product_image
            WHERE scope >= ? AND scope < ? ORDER BY scope, image_id LIMIT 51 OFFSET ?
        `).all(prefix, prefix + '\uffff', (page - 1) * 50);
        const entries = rows.slice(0, 50).map(row => {
            const [, , , variationId, productId] = JSON.parse(row.scope);
            return { variationId, productId, ...queueEntry(row) };
        });
        return { connectionKey: connection, page, entries, hasMore: rows.length > 50 };
    }

    queueEntries(scope) {
        return this.#database.prepare(`
            SELECT image_id, desired, confirmed, product_confirmed, last_error, error_desired
            FROM product_image WHERE scope = ? ORDER BY image_id
        `).all(scope).map(queueEntry);
    }

    close() {
        this.#database.close();
    }
}

function queueEntry(row) {
    const desired = JSON.parse(row.desired);
    const confirmed = JSON.parse(row.confirmed);
    const error = row.error_desired === row.desired ? row.last_error : null;
    let state;
    if (desired !== null && !row.product_confirmed) state = 'waiting_for_product';
    else if (error) state = 'failed';
    else if (desired === null) state = 'detach_ready';
    else if (confirmed?.revision === imageRevision(desired)) state = 'confirmed';
    else state = 'ready';
    return { imageId: row.image_id, state, ...(state === 'failed' ? { error } : {}) };
}

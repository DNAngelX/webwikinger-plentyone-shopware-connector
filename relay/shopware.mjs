// SPDX-License-Identifier: GPL-3.0-only

import { createHash } from 'node:crypto';

const shopwareId = /^[a-f0-9]{32}$/;
const privateIpv4 = /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2[0-9]|3[01])\.)(?:\d{1,3}\.)*\d{1,3}$/;

function entityFields(response) {
    return response?.data?.attributes ?? response?.data ?? null;
}

export class ShopwareAdmin {
    #origin;
    #accessToken;

    constructor(origin, accessToken, { allowPrivateHttp = false } = {}) {
        const url = new URL(origin);
        const permittedHttp = url.protocol === 'http:' && allowPrivateHttp && privateIpv4.test(url.hostname);
        if ((!permittedHttp && url.protocol !== 'https:') || url.username || url.password
            || url.search || url.hash || typeof accessToken !== 'string' || accessToken === '') {
            throw new Error('Invalid Shopware connection');
        }
        this.#origin = url.href.replace(/\/$/, '');
        this.#accessToken = accessToken;
    }

    async upsertProduct(payload) {
        this.#validateProduct(payload);
        const matches = await this.#request('/api/search/product', {
            method: 'POST',
            data: {
                limit: 2,
                filter: [{ type: 'equals', field: 'productNumber', value: payload.productNumber }],
                includes: { product: ['id', 'productNumber'] },
            },
        });
        if ((matches?.data ?? []).some(product => product.id !== payload.id)) {
            throw new Error('product_number_already_assigned');
        }

        if (payload.parentId) {
            const parent = await this.#request('/api/product/' + payload.parentId);
            if (parent?.data?.id !== payload.parentId) {
                throw new Error('parent_not_confirmed');
            }
        }

        await this.#upsert('product', payload);
        const saved = await this.#request('/api/product/' + payload.id);
        if (saved?.data?.id !== payload.id
            || entityFields(saved)?.productNumber !== payload.productNumber) {
            throw new Error('product_write_not_confirmed');
        }
        return { id: payload.id, productNumber: payload.productNumber };
    }

    async attachImage({ productId, bytes, extension, position, cover, title, alt, sourceKey }) {
        if (!shopwareId.test(productId) || !Buffer.isBuffer(bytes) || bytes.length < 1
            || bytes.length > 12_000_000 || !['png', 'jpg', 'webp'].includes(extension)
            || typeof sourceKey !== 'string' || sourceKey.length < 1 || sourceKey.length > 120
            || !Number.isSafeInteger(position) || position < 0 || typeof cover !== 'boolean') {
            throw new Error('invalid_image_work');
        }
        const product = await this.#request('/api/product/' + productId);
        if (product?.data?.id !== productId) throw new Error('product_not_confirmed');

        const imageHash = createHash('sha256').update(bytes).digest('hex');
        const mediaId = this.#id('media', productId, sourceKey, imageHash);
        const productMediaId = this.#id('attachment', productId, sourceKey);
        const media = await this.#request('/api/media/' + mediaId, { allowNotFound: true });
        if (!media) {
            await this.#upsert('media', { id: mediaId, private: false });
        }
        if (!entityFields(media)?.fileName) {
            const query = new URLSearchParams({ extension, fileName: 'ww-' + mediaId });
            await this.#request('/api/_action/media/' + mediaId + '/upload?' + query, {
                method: 'POST', contentType: 'application/octet-stream', bytes,
            });
        }
        const uploaded = await this.#request('/api/media/' + mediaId);
        const uploadedFields = entityFields(uploaded);
        if (uploadedFields?.fileName !== 'ww-' + mediaId) {
            throw new Error('media_upload_not_confirmed');
        }
        const normalizedTitle = typeof title === 'string' ? title : '';
        const normalizedAlt = typeof alt === 'string' ? alt : '';
        if ((uploadedFields.title ?? '') !== normalizedTitle || (uploadedFields.alt ?? '') !== normalizedAlt) {
            await this.#upsert('media', { id: mediaId, title: normalizedTitle || null, alt: normalizedAlt || null });
        }

        await this.#upsert('product_media', { id: productMediaId, productId, mediaId, position });
        if (cover) await this.#upsert('product', { id: productId, coverId: productMediaId });
        const saved = await this.#request('/api/product-media/' + productMediaId);
        const attributes = entityFields(saved);
        if (saved?.data?.id !== productMediaId || attributes?.productId !== productId || attributes?.mediaId !== mediaId) {
            throw new Error('product_media_not_confirmed');
        }
        if (cover) {
            const updated = await this.#request('/api/product/' + productId);
            if (entityFields(updated)?.coverId !== productMediaId) throw new Error('product_cover_not_confirmed');
        }
        return { mediaId, productMediaId };
    }

    #validateProduct(payload) {
        if (!shopwareId.test(payload?.id ?? '') || typeof payload.productNumber !== 'string'
            || payload.productNumber.length < 1 || payload.productNumber.length > 64
            || typeof payload.name !== 'string' || payload.name.trim() === ''
            || (payload.parentId != null && !shopwareId.test(payload.parentId))) {
            throw new Error('invalid_product_payload');
        }
    }

    #id(...parts) {
        return createHash('sha256').update(JSON.stringify(['webwikinger-shopware', ...parts])).digest('hex').slice(0, 32);
    }

    async #upsert(entity, payload) {
        await this.#request('/api/_action/sync', {
            method: 'POST',
            data: { webwikinger: { entity, action: 'upsert', payload: [payload] } },
        });
    }

    async #request(path, { method = 'GET', data, bytes, contentType = 'application/json', allowNotFound = false } = {}) {
        const response = await fetch(this.#origin + path, {
            method,
            redirect: 'error',
            signal: AbortSignal.timeout(15000),
            headers: { Accept: 'application/json', Authorization: 'Bearer ' + this.#accessToken, 'Content-Type': contentType },
            ...(bytes !== undefined ? { body: bytes } : data !== undefined ? { body: JSON.stringify(data) } : {}),
        });
        if (allowNotFound && response.status === 404) return null;
        if (!response.ok) {
            const detail = await response.json().catch(() => null);
            const code = detail?.errors?.[0]?.code;
            const safe = typeof code === 'string' && /^[A-Z0-9_]{2,100}$/.test(code) ? ':' + code : '';
            throw new Error('shopware_http_' + response.status + safe);
        }
        if (response.status === 204) return null;
        const body = await response.json().catch(() => null);
        if (Array.isArray(body?.errors) && body.errors.length > 0) throw new Error('shopware_sync_not_successful');
        return body;
    }
}

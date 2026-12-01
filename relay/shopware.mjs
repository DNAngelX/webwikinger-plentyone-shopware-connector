// SPDX-License-Identifier: GPL-3.0-only

import { createHash } from 'node:crypto';
import { validPlentySystemId } from './order-backend-link.mjs';

const shopwareId = /^[a-f0-9]{32}$/;
const systemLanguageId = '2fbb5fe2e29a4d70aa5854ce7ce3e20b';
const privateIpv4 = /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2[0-9]|3[01])\.)(?:\d{1,3}\.)*\d{1,3}$/;
const captureAssociations = {
    stateMachineState: {}, captures: { limit: 101, sort: [{ field: 'createdAt', order: 'ASC' }, { field: 'id', order: 'ASC' }],
        associations: { stateMachineState: {}, refunds: { limit: 101, associations: { stateMachineState: {} } } } },
};
const captureIncludes = {
    order_transaction_capture: ['id', 'stateId', 'stateMachineState', 'amount', 'refunds'],
    order_transaction_capture_refund: ['id', 'stateId', 'stateMachineState', 'amount'],
};
const referenceEntities = new Map([
    ['salesChannel', 'sales-channel'], ['payment', 'payment-method'], ['shipping', 'shipping-method'],
    ['tax', 'tax'], ['customerGroup', 'customer-group'], ['mediaFolder', 'media-folder'],
    ['currency', 'currency'], ['language', 'language'], ['rule', 'rule'],
    ['manufacturer', 'product-manufacturer'], ['deliveryTime', 'delivery-time'], ['unit', 'unit'],
    ['category', 'category'], ['cmsPage', 'cms-page'], ['propertyOption', 'property-group-option'], ['tag', 'tag'],
    ['propertyGroup', 'property-group'],
]);
export const referenceKinds = [...referenceEntities.keys()];
const catalogueAssociationKinds = ['category', 'propertyOption', 'tag', 'salesChannel'];
const productDetailFields = [
    'manufacturerNumber', 'metaTitle', 'metaDescription', 'keywords', 'packUnit', 'packUnitPlural',
    'restockTime', 'minPurchase', 'maxPurchase', 'purchaseSteps', 'width', 'height', 'length', 'weight',
    'purchaseUnit', 'referenceUnit', 'manufacturerId', 'deliveryTimeId', 'unitId', 'releaseDate', 'isCloseout',
];
const productTranslationTextLimits = { name: 255, description: 100_000, metaTitle: 255, metaDescription: 255,
    keywords: 255, packUnit: 255, packUnitPlural: 255 };
const technicalDataField = 'plentymarkets_technicalData';

function validTranslationFields(fields) {
    if (!fields || Array.isArray(fields) || typeof fields !== 'object' || !Object.keys(fields).length) return false;
    const scalar = value => value === null || typeof value === 'string' || typeof value === 'boolean' || Number.isFinite(value);
    return Object.entries(fields).every(([key, value]) => {
        if (Object.hasOwn(productTranslationTextLimits, key)) {
            return typeof value === 'string' && value !== '' && Buffer.byteLength(value) <= productTranslationTextLimits[key];
        }
        if (key === 'customSearchKeywords') {
            return Array.isArray(value) && value.length <= 100 && value.every(word => typeof word === 'string'
                && word !== '' && Buffer.byteLength(word) <= 255);
        }
        if (key !== 'customFields' || !value || Array.isArray(value) || typeof value !== 'object') return false;
        const { [technicalDataField]: technicalData, ...otherFields } = value;
        return Object.keys(value).length <= 50 && Buffer.byteLength(JSON.stringify(otherFields)) <= 16_384
            && (technicalData == null || (typeof technicalData === 'string' && Buffer.byteLength(technicalData) <= 100_000))
            && Object.entries(otherFields).every(([field, item]) => /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(field)
                && (Array.isArray(item) ? item.length <= 100 && item.every(scalar) : scalar(item)));
    });
}

function translationFieldsMatch(actual, fields) {
    return actual && Object.entries(fields).every(([key, value]) => key === 'customFields'
        ? Object.entries(value).every(([field, item]) => Object.hasOwn(actual.customFields ?? {}, field)
            && JSON.stringify(actual.customFields[field]) === JSON.stringify(item))
        : JSON.stringify(actual[key]) === JSON.stringify(value));
}

export function shopwareOrigin(origin, { allowPrivateHttp = false } = {}) {
    const url = new URL(origin);
    const permittedHttp = url.protocol === 'http:' && allowPrivateHttp && privateIpv4.test(url.hostname);
    if ((!permittedHttp && url.protocol !== 'https:') || url.username || url.password || url.search || url.hash) {
        throw new Error('invalid_shopware_target');
    }
    return url.href.replace(/\/$/, '');
}

export async function shopwareAccessToken(origin, credentials, options) {
    const base = shopwareOrigin(origin, options);
    if (credentials.SHOPWARE_ACCESS_TOKEN) return credentials.SHOPWARE_ACCESS_TOKEN;
    if (!credentials.SHOPWARE_INTEGRATION_KEY || !credentials.SHOPWARE_INTEGRATION_SECRET) {
        throw new Error('missing_shopware_credentials');
    }
    const response = await fetch(base + '/api/oauth/token', {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(12000),
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify({
            grant_type: 'client_credentials', client_id: credentials.SHOPWARE_INTEGRATION_KEY,
            client_secret: credentials.SHOPWARE_INTEGRATION_SECRET,
        }),
    });
    if (!response.ok) throw new Error('shopware_token_http_' + response.status);
    const token = (await response.json()).access_token;
    if (typeof token !== 'string' || token === '') throw new Error('invalid_shopware_token');
    return token;
}

export async function assertShopwareInstallation(shopware, identity) {
    if (identity && (!shopwareId.test(identity) || await shopware.installationId() !== identity)) {
        throw new Error('shopware_installation_changed');
    }
}

function entityFields(response) {
    return response?.data?.attributes ?? response?.data ?? null;
}

function priceAmounts(row) {
    const { net, gross, linked } = row;
    if (![net, gross].every(value => typeof value === 'number' && Number.isFinite(value) && value >= 0)
        || typeof linked !== 'boolean') throw new Error('invalid_product_price');
    return { net, gross, linked };
}

function priceRow(row, preserveReset = false) {
    if (!shopwareId.test(row?.currencyId ?? '')) throw new Error('invalid_product_price_currency');
    return {
        currencyId: row.currencyId, ...priceAmounts(row),
        ...(row.listPrice ? { listPrice: priceAmounts(row.listPrice) }
            : preserveReset && row.listPrice === null ? { listPrice: null } : {}),
        ...(row.regulationPrice ? { regulationPrice: priceAmounts(row.regulationPrice) } : {}),
    };
}

function desiredPrices(rows) {
    if (!Array.isArray(rows) || rows.length === 0) throw new Error('invalid_product_price');
    const prices = rows.map(row => priceRow(row, true));
    if (new Set(prices.map(price => price.currencyId)).size !== prices.length) {
        throw new Error('invalid_product_price_currency');
    }
    return prices;
}

function mergePrices(current, desired) {
    const prices = new Map(current.map(row => [row.currencyId, priceRow(row)]));
    for (const row of desired) {
        prices.set(row.currencyId, { ...prices.get(row.currencyId), ...row });
    }
    return [...prices.values()];
}

function pricesMatch(current, desired) {
    return Array.isArray(current) && desired.every(row => {
        const price = current.find(entry => entry.currencyId === row.currencyId);
        if (!price || price.gross !== row.gross || price.net !== row.net || price.linked !== row.linked) return false;
        return ['listPrice', 'regulationPrice'].every(field => !Object.hasOwn(row, field)
            || JSON.stringify(price[field] ? priceAmounts(price[field]) : null) === JSON.stringify(row[field]));
    });
}

function priceListsMatch(current, expected) {
    if (!Array.isArray(current) || current.length !== expected.length) return false;
    const normalize = rows => rows.map(row => priceRow(row)).sort((a, b) => a.currencyId.localeCompare(b.currencyId));
    return JSON.stringify(normalize(current)) === JSON.stringify(normalize(expected));
}

function detailMatches(field, actual, expected) {
    if (actual === expected) return true;
    if (field === 'releaseDate') return typeof actual === 'string' && Date.parse(actual) === Date.parse(expected);
    return typeof actual === 'number' && typeof expected === 'number'
        && Math.abs(actual - expected) <= 1e-8 * Math.max(1, Math.abs(expected));
}

export class ShopwareAdmin {
    #origin;
    #accessToken;
    #languageCodes;
    #automaticVariantGroups = new Map();

    constructor(origin, accessToken, options) {
        if (typeof accessToken !== 'string' || accessToken === '') throw new Error('invalid_shopware_token');
        this.#origin = shopwareOrigin(origin, options);
        this.#accessToken = accessToken;
    }

    async installationId() {
        const result = await this.#request('/api/_action/webwikinger-plenty/v1/installation');
        if (!shopwareId.test(result?.installationId ?? '')) throw new Error('shopware_installation_identity_invalid');
        return result.installationId;
    }

    async domainProof(proofKey, issue = false) {
        if (!/^[a-f0-9]{64}$/.test(proofKey)) throw new Error('domain_proof_key_invalid');
        const result = await this.#request('/api/_action/webwikinger-plenty/v1/domain-proof/' + proofKey,
            { method: issue ? 'POST' : 'GET', allowNotFound: !issue });
        if (result === null && !issue) return null;
        if (!shopwareId.test(result?.nonce ?? '')) throw new Error('shopware_domain_proof_invalid');
        return result.nonce;
    }

    async missingReferences(kind, ids) {
        const entity = kind === 'product' ? 'product' : referenceEntities.get(kind);
        if (!entity || !Array.isArray(ids) || ids.some(id => !shopwareId.test(id ?? ''))) {
            throw new Error('domain_reference_id_invalid');
        }
        const missing = [];
        for (let offset = 0; offset < ids.length; offset += 100) {
            const batch = ids.slice(offset, offset + 100);
            const result = await this.#request('/api/search/' + entity, {
                method: 'POST',
                data: {
                    limit: batch.length, filter: [{ type: 'equalsAny', field: 'id', value: batch }],
                    includes: { [entity.replaceAll('-', '_')]: ['id'] },
                },
            });
            if (!Array.isArray(result?.data)) throw new Error('shopware_domain_references_invalid');
            const found = new Set(result.data.map(row => row.id));
            missing.push(...batch.filter(id => !found.has(id)));
        }
        return missing;
    }

    async verifyPriceContexts(contexts) {
        const channels = [...new Set(contexts.map(context => context.shopwareSalesChannelId))];
        await this.#verifyCurrencyCodes(contexts, 'price_context_shopware_currency_mismatch');
        if ((await this.missingReferences('salesChannel', channels)).length) {
            throw new Error('price_context_shopware_channel_missing');
        }
    }

    async verifyAdvancedPriceTargets(definitions) {
        const health = await this.#request('/api/_action/webwikinger-plenty/v1/advanced-prices/status', { allowNotFound: true });
        if (health?.advancedPrices !== true) throw new Error('advanced_price_companion_required');
        if (definitions.length === 0) return;
        const rules = [...new Set(definitions.map(row => row.ruleId))];
        await this.#verifyCurrencyCodes(definitions, 'advanced_price_shopware_currency_mismatch');
        if ((await this.missingReferences('rule', rules)).length) throw new Error('advanced_price_shopware_rule_missing');
    }

    async #verifyCurrencyCodes(definitions, error) {
        const currencies = new Map(definitions.map(row => [row.shopwareCurrencyId, row.currencyCode]));
        if (definitions.some(row => currencies.get(row.shopwareCurrencyId) !== row.currencyCode)) throw new Error(error);
        const result = await this.#request('/api/search/currency', {
            method: 'POST',
            data: {
                limit: currencies.size,
                filter: [{ type: 'equalsAny', field: 'id', value: [...currencies.keys()] }],
                includes: { currency: ['id', 'isoCode'] },
            },
        });
        const found = new Map((result?.data ?? []).map(row => [row.id, (row.attributes ?? row).isoCode]));
        if ([...currencies].some(([id, code]) => found.get(id) !== code)) {
            throw new Error(error);
        }
    }

    async salesChannelPriceDefaults(ids) {
        const defaults = new Map();
        if (ids.some(id => !shopwareId.test(id ?? ''))) throw new Error('domain_reference_id_invalid');
        for (let offset = 0; offset < ids.length; offset += 100) {
            const batch = ids.slice(offset, offset + 100);
            const result = await this.#request('/api/search/sales-channel', {
                method: 'POST',
                data: {
                    limit: batch.length, filter: [{ type: 'equalsAny', field: 'id', value: batch }],
                    associations: { currency: {}, country: {} },
                    includes: {
                        sales_channel: ['id', 'currencyId', 'countryId', 'currency', 'country'],
                        currency: ['id', 'isoCode'], country: ['id', 'iso'],
                    },
                },
            });
            if (!Array.isArray(result?.data)) throw new Error('shopware_price_defaults_invalid');
            for (const row of result.data) {
                const fields = row.attributes ?? row;
                const { countryId, currencyId, country, currency } = fields;
                if (batch.includes(row.id) && shopwareId.test(currencyId ?? '') && shopwareId.test(countryId ?? '')
                    && country?.id === countryId && /^[A-Z]{2}$/.test(country.iso ?? '')
                    && currency?.id === currencyId && /^[A-Z]{3}$/.test(currency.isoCode ?? '')) {
                    defaults.set(row.id, { countryCode: country.iso, currencyCode: currency.isoCode, shopwareCurrencyId: currencyId });
                }
            }
        }
        return defaults;
    }

    async listReferences(kind, page = 1, search = '') {
        const entity = referenceEntities.get(kind);
        if (!entity || !Number.isSafeInteger(page) || page < 1 || page > 10000
            || typeof search !== 'string' || search.length > 100) throw new Error('invalid_shopware_reference_query');
        const result = await this.#request('/api/search/' + entity, {
            method: 'POST',
            data: {
                page, limit: 50, 'total-count-mode': 1,
                sort: [{ field: 'name', order: 'ASC' }, { field: 'id', order: 'ASC' }],
                ...(search ? { filter: [{ type: 'contains', field: 'name', value: search }] } : {}),
            },
        });
        const entries = [];
        for (const row of result?.data ?? []) {
            if (!shopwareId.test(row.id ?? '')) continue;
            const data = row.attributes ?? row;
            entries.push({ id: row.id, label: data.translated?.name || data.name || data.isoCode || row.id });
        }
        const total = result?.total ?? result?.meta?.total;
        return { kind, page, entries, hasNextPage: Number.isInteger(total) ? page * 50 < total : entries.length === 50 };
    }

    async pendingOrders(salesChannelId, limit = 50, cursor = null) {
        return this.#pendingOrderTransfer(salesChannelId, limit, cursor, 'pending-orders', null);
    }

    async supportsOrderAddressChanges() {
        const result = await this.#request('/api/_action/webwikinger-plenty/v1/health');
        return result?.protocol === 1 && result.orderAddressChanges === true;
    }

    async supportsOrderPaymentMethodChanges() {
        const result = await this.#request('/api/_action/webwikinger-plenty/v1/health');
        return result?.protocol === 1 && result.orderPaymentMethodChanges === true;
    }

    async supportsOrderCancellations() {
        const result = await this.#request('/api/_action/webwikinger-plenty/v1/health');
        return result?.protocol === 1 && result.orderCancellations === true;
    }

    async supportsOrderBackendLink() {
        const result = await this.#request('/api/_action/webwikinger-plenty/v1/health');
        return result?.protocol === 1 && result.orderBackendLink === true;
    }

    async pendingOrderAddressChanges(salesChannelId, limit = 50, cursor = null) {
        return this.#pendingOrderChanges(salesChannelId, limit, cursor, 'address', 'order_address');
    }

    async pendingOrderPaymentMethodChanges(salesChannelId, limit = 50, cursor = null) {
        return this.#pendingOrderChanges(salesChannelId, limit, cursor, 'payment-method', 'order_payment_method');
    }

    async pendingOrderCancellations(salesChannelId, limit = 50, cursor = null) {
        return this.#pendingOrderChanges(salesChannelId, limit, cursor, 'cancellation', 'order_cancellation');
    }

    async orderCancellationSource(salesChannelId, orderId) {
        if (![salesChannelId, orderId].every(value => shopwareId.test(value ?? ''))) throw new Error('order_cancellation_request_invalid');
        const path = '/api/_action/webwikinger-plenty/v1/channels/' + salesChannelId + '/orders/' + orderId + '/cancellation-source';
        const result = await this.#request(path);
        if (result?.orderId !== orderId || result.salesChannelId !== salesChannelId
            || (result.sourceVersion !== null && !/^[a-f0-9]{64}$/.test(result.sourceVersion ?? ''))) {
            throw new Error('order_cancellation_source_invalid');
        }
        return result.sourceVersion;
    }

    async #pendingOrderChanges(salesChannelId, limit, cursor, suffix, kind) {
        const page = await this.#pendingOrderTransfer(salesChannelId, limit, cursor, 'pending-' + suffix + '-changes', null);
        if (page.entries.some(row => !/^[1-9][0-9]{0,15}$/.test(row.plentyOrderId ?? '') || !/^[a-f0-9]{64}$/.test(row.sourceVersion ?? ''))) {
            throw new Error('invalid_' + kind + '_queue_response');
        }
        return page;
    }

    async confirmOrderAddressChange(entry, salesChannelId) {
        return this.#confirmOrderChange(entry, salesChannelId, 'address', 'order_address');
    }

    async confirmOrderPaymentMethodChange(entry, salesChannelId) {
        return this.#confirmOrderChange(entry, salesChannelId, 'payment-method', 'order_payment_method');
    }

    async confirmOrderCancellation(entry, salesChannelId) {
        return this.#confirmOrderChange(entry, salesChannelId, 'cancellation', 'order_cancellation');
    }

    async #confirmOrderChange({ orderId, plentyOrderId, sourceVersion }, salesChannelId, suffix, kind) {
        if (!shopwareId.test(orderId ?? '') || !shopwareId.test(salesChannelId ?? '')
            || !/^[1-9][0-9]{0,15}$/.test(plentyOrderId ?? '') || !/^[a-f0-9]{64}$/.test(sourceVersion ?? '')) {
            throw new Error('invalid_' + kind + '_confirmation');
        }
        const expected = { salesChannelId, plentyOrderId, sourceVersion };
        const path = '/api/_action/webwikinger-plenty/v1/orders/' + orderId + '/' + suffix + '-changes/confirm';
        const result = await this.#request(path, { method: 'PUT', data: expected });
        if (result?.orderId !== orderId || Object.entries(expected).some(([field, value]) => result[field] !== value)) {
            throw new Error(kind + '_confirmation_mismatch');
        }
        return result;
    }

    async supportsOrderPayments() {
        return (await this.orderPaymentCapabilities()).payments;
    }

    async orderPaymentCapabilities() {
        const result = await this.#request('/api/_action/webwikinger-plenty/v1/health');
        return { payments: result?.protocol === 1 && result.orderPayments === true,
            captures: result?.protocol === 1 && result.orderCaptures === true,
            refunds: result?.protocol === 1 && result.orderRefunds === true };
    }

    async pendingOrderPayments(salesChannelId, methods, limit = 50, cursor = null) {
        return this.#pendingPaymentRecords(salesChannelId, methods, limit, cursor, 'pending-payments');
    }

    async pendingOrderCaptures(salesChannelId, methods, limit = 50, cursor = null) {
        return this.#pendingPaymentRecords(salesChannelId, methods, limit, cursor, 'pending-captures');
    }

    async pendingOrderRefunds(salesChannelId, methods, limit = 50, cursor = null) {
        return this.#pendingPaymentRecords(salesChannelId, methods, limit, cursor, 'pending-refunds');
    }

    async #pendingPaymentRecords(salesChannelId, methods, limit, cursor, endpoint) {
        if (!Array.isArray(methods) || methods.length < 1 || methods.length > 100 || methods.some(id => !shopwareId.test(id ?? ''))) {
            throw new Error('invalid_payment_queue_query');
        }
        return this.#pendingOrderTransfer(salesChannelId, limit, cursor, endpoint, methods);
    }

    async #pendingOrderTransfer(salesChannelId, limit, cursor, endpoint, methods) {
        const cursorPattern = /^[1-9][0-9]{0,18}$/;
        if (!shopwareId.test(salesChannelId ?? '') || !Number.isInteger(limit) || limit < 1 || limit > 100
            || (cursor !== null && (typeof cursor !== 'string' || !cursorPattern.test(cursor)))) {
            throw new Error('invalid_order_queue_query');
        }
        const path = '/api/_action/webwikinger-plenty/v1/channels/';
        const query = new URLSearchParams({ limit: String(limit) });
        if (cursor !== null) query.set('after', cursor);
        if (methods) query.set('methods', methods.join(','));
        const result = await this.#request(path + salesChannelId + '/' + endpoint + '?' + query);
        const nextCursor = result?.nextCursor ?? null;
        if (result?.salesChannelId !== salesChannelId || typeof result.enabled !== 'boolean'
            || !Array.isArray(result.entries)
            || (nextCursor !== null && (typeof nextCursor !== 'string' || !cursorPattern.test(nextCursor)
                || BigInt(nextCursor) <= BigInt(cursor ?? '0') || result.entries.length !== limit))
            || result.entries.some(row => !shopwareId.test(row?.orderId ?? '') || (methods
                && (!shopwareId.test(row.transactionId ?? '') || !/^[1-9][0-9]{0,30}$/.test(row.plentyOrderId ?? ''))))) {
            throw new Error('invalid_order_queue_response');
        }
        return { ...result, nextCursor };
    }

    async confirmTransferredPayment(orderId, transactionId, plentyOrderId) {
        return this.#confirmPaymentRecord(orderId, transactionId, plentyOrderId, 'payments', 'transactionId');
    }

    async confirmTransferredCapture(orderId, captureId, plentyOrderId) {
        return this.#confirmPaymentRecord(orderId, captureId, plentyOrderId, 'captures', 'captureId');
    }

    async confirmTransferredRefund(orderId, refundId, plentyOrderId, plentyCreditNoteId) {
        if (!Number.isSafeInteger(plentyCreditNoteId) || plentyCreditNoteId < 1 || plentyCreditNoteId === plentyOrderId) {
            throw new Error('invalid_refund_target_id');
        }
        return this.#confirmPaymentRecord(orderId, refundId, plentyOrderId, 'refunds', 'refundId', { plentyCreditNoteId: String(plentyCreditNoteId) });
    }

    async #confirmPaymentRecord(orderId, recordId, plentyOrderId, kind, idKey, extra = {}) {
        if (!shopwareId.test(orderId ?? '') || !shopwareId.test(recordId ?? '')
            || !Number.isSafeInteger(plentyOrderId) || plentyOrderId < 1) throw new Error('invalid_payment_confirmation');
        const path = '/api/_action/webwikinger-plenty/v1/orders/' + orderId + '/' + kind + '/' + recordId + '/confirm';
        const result = await this.#request(path, { method: 'PUT', data: { plentyOrderId: String(plentyOrderId), ...extra } });
        if (result?.orderId !== orderId || result[idKey] !== recordId
            || result.plentyOrderId !== String(plentyOrderId) || typeof result.confirmedAt !== 'string'
            || Object.entries(extra).some(([field, value]) => result[field] !== value)) {
            throw new Error('shopware_payment_confirmation_mismatch');
        }
        return result;
    }

    async orderTransferMetadata(id, includeDetails = false) {
        const orderFields = ['id', 'salesChannelId', 'currencyId', 'languageId', 'billingAddressId',
            'primaryOrderTransactionId', 'primaryOrderDeliveryId', 'transactions', 'deliveries', 'lineItems'];
        const lineFields = ['id', 'productId', 'type', 'quantity', 'parentId'];
        const details = includeDetails ? {
            associations: { billingAddress: { associations: { country: {} } }, orderCustomer: {}, currency: {}, stateMachineState: {} },
            orderFields: ['orderNumber', 'orderDateTime', 'currency', 'currencyFactor', 'billingAddress', 'orderCustomer', 'customFields',
                'shippingCosts', 'taxStatus', 'amountTotal', 'stateMachineState'],
            lineFields: ['label', 'position', 'price', 'payload'],
            includes: {
                order_address: ['id', 'firstName', 'lastName', 'company', 'street', 'zipcode', 'city', 'country',
                    'additionalAddressLine1', 'additionalAddressLine2', 'phoneNumber'],
                country: ['id', 'iso'],
                currency: ['id', 'isoCode', 'itemRounding', 'totalRounding'],
                order_customer: ['id', 'customerId', 'email', 'firstName', 'lastName', 'company', 'vatIds'],
                state_machine_state: ['id', 'technicalName'],
                ...captureIncludes,
            },
        } : { associations: {}, orderFields: [], lineFields: [], includes: {} };
        return this.#orderSource(id, {
            associations: {
                lineItems: { limit: 251, sort: [{ field: 'id', order: 'ASC' }] },
                transactions: { limit: 2, sort: [{ field: 'createdAt', order: 'DESC' }],
                    ...(includeDetails ? { associations: captureAssociations } : {}) },
                deliveries: { limit: 2, sort: [{ field: 'createdAt', order: 'DESC' }],
                    ...(includeDetails ? { associations: { shippingOrderAddress: { associations: { country: {} } } } } : {}) },
                ...details.associations,
            },
            includes: {
                order: [...orderFields, ...details.orderFields],
                order_line_item: [...lineFields, ...details.lineFields],
                order_transaction: ['id', 'paymentMethodId', ...(includeDetails ? ['stateMachineState', 'amount', 'captures', 'customFields'] : [])],
                order_delivery: ['id', 'shippingMethodId', 'shippingOrderAddressId',
                    ...(includeDetails ? ['shippingOrderAddress'] : [])],
                ...details.includes,
            },
        }, includeDetails);
    }

    async orderPaymentMetadata(id, transactionLimit = 2) {
        if (!Number.isInteger(transactionLimit) || transactionLimit < 2 || transactionLimit > 11) throw new Error('invalid_transaction_limit');
        return this.#orderSource(id, {
            associations: {
                transactions: { limit: transactionLimit, sort: [{ field: 'createdAt', order: 'DESC' }], associations: captureAssociations },
                stateMachineState: {}, currency: {},
            },
            includes: {
                order: ['id', 'salesChannelId', 'primaryOrderTransactionId', 'transactions', 'currency', 'currencyFactor',
                    'amountTotal', 'stateMachineState', 'createdAt', 'updatedAt', 'customFields'],
                order_transaction: ['id', 'paymentMethodId', 'stateMachineState', 'amount', 'captures', 'createdAt', 'updatedAt', 'customFields'],
                ...captureIncludes,
                currency: ['id', 'isoCode', 'totalRounding'],
                state_machine_state: ['id', 'technicalName'],
            },
        }, true);
    }

    async orderLegacyMetadata(id) {
        return this.#orderSource(id, {
            associations: { currency: {} },
            includes: { order: ['id', 'orderNumber', 'salesChannelId', 'amountTotal', 'currency'], currency: ['id', 'isoCode'] },
        }, false);
    }

    async legacyOrderReference(id, preserved = false) {
        if (!shopwareId.test(id ?? '')) throw new Error('invalid_shopware_order_id');
        const preservedReceipt = preserved ? await this.#request('/api/_action/webwikinger-plenty/v1/orders/' + id + '/legacy-reference',
            { allowNotFound: true }) : null;
        const result = preservedReceipt ?? await this.#request('/api/hashtagesplentyconnector/check/' + id, { allowNotFound: true });
        if (result === null) return null;
        if (result.shopwareOrderId !== id || ![result.plentyId, result.plentymarketsOrderId]
            .every(value => Number.isSafeInteger(value) && value > 0)) throw new Error('order_legacy_receipt_invalid');
        return { plentyId: result.plentyId, plentyOrderId: result.plentymarketsOrderId };
    }

    async adoptLegacyOrder(id, salesChannelId, plentyClientId, plentyOrderId, orderNumber, plentySystemId) {
        if (!shopwareId.test(id ?? '') || !shopwareId.test(salesChannelId ?? '')
            || ![plentyClientId, plentyOrderId].every(value => Number.isInteger(value) && value > 0 && value <= 2147483647)
            || typeof orderNumber !== 'string' || Buffer.byteLength(orderNumber) > 120 || !orderNumber
            || (plentySystemId !== undefined && !validPlentySystemId(plentySystemId))) {
            throw new Error('invalid_legacy_order_reference');
        }
        const path = '/api/_action/webwikinger-plenty/v1/orders/' + id + '/legacy-reference';
        const receipt = await this.#request(path, { method: 'PUT', data: { salesChannelId, plentyClientId, plentyOrderId, orderNumber, plentySystemId } });
        if (receipt?.orderId !== id || receipt.salesChannelId !== salesChannelId || receipt.plentyOrderId !== String(plentyOrderId)
            || receipt.legacyExternalOrderId !== orderNumber || typeof receipt.confirmedAt !== 'string'
            || (plentySystemId !== undefined && receipt.plentySystemId !== plentySystemId)) {
            throw new Error('shopware_legacy_confirmation_mismatch');
        }
        return receipt;
    }

    async orderShipmentReference(id) {
        if (!shopwareId.test(id ?? '')) throw new Error('invalid_shopware_order_id');
        const path = '/api/_action/webwikinger-plenty/v1/orders/' + id;
        const result = await this.#request(path, { allowNotFound: true });
        if (result === null) return null;
        if (result?.orderId !== id || !shopwareId.test(result.salesChannelId ?? '')
            || (result.plentyOrderId !== null && !/^[1-9][0-9]{0,30}$/.test(result.plentyOrderId ?? ''))
            || (result.plentySystemId !== undefined && !validPlentySystemId(result.plentySystemId))
            || (result.legacyExternalOrderId !== undefined && (typeof result.legacyExternalOrderId !== 'string'
                || !result.legacyExternalOrderId || Buffer.byteLength(result.legacyExternalOrderId) > 120))) {
            throw new Error('shipment_destination_unverified');
        }
        return result;
    }

    async orderShipmentMetadata(id) {
        return this.#orderSource(id, {
            associations: { stateMachineState: {}, deliveries: { limit: 2, associations: { stateMachineState: {} } } },
            includes: {
                order: ['id', 'salesChannelId', 'stateMachineState', 'deliveries'],
                order_delivery: ['id', 'stateMachineState', 'trackingCodes'],
                state_machine_state: ['id', 'technicalName'],
            },
        });
    }

    async orderAddressMetadata(id) {
        return this.#orderSource(id, {
            associations: {
                stateMachineState: {}, billingAddress: { associations: { country: {} } },
                orderCustomer: { associations: { customer: {} } },
                deliveries: { limit: 2, associations: { stateMachineState: {}, shippingOrderAddress: { associations: { country: {} } } } },
            },
            includes: {
                order: ['id', 'salesChannelId', 'stateMachineState', 'billingAddressId', 'billingAddress', 'orderCustomer', 'deliveries'],
                order_delivery: ['id', 'stateMachineState', 'shippingOrderAddressId', 'shippingOrderAddress'],
                state_machine_state: ['id', 'technicalName'],
                order_customer: ['id', 'customerId', 'email', 'customer'],
                customer: ['id', 'guest'],
                country: ['id', 'iso'],
                order_address: ['id', 'firstName', 'lastName', 'company', 'street', 'zipcode', 'city', 'country',
                    'additionalAddressLine1', 'additionalAddressLine2', 'phoneNumber'],
            },
        });
    }

    async applyOrderShipment(id, data) {
        if (!shopwareId.test(id ?? '')) throw new Error('invalid_shopware_order_id');
        const path = '/api/_action/webwikinger-plenty/v1/orders/' + id + '/shipment';
        const result = await this.#request(path, { method: 'PUT', data });
        if (result?.orderId !== id || !shopwareId.test(result.deliveryId ?? '') || typeof result.changed !== 'boolean') {
            throw new Error('shipment_confirmation_mismatch');
        }
        return result;
    }

    async applyOrderStatus(id, data) {
        if (!shopwareId.test(id ?? '')) throw new Error('invalid_shopware_order_id');
        const path = '/api/_action/webwikinger-plenty/v1/orders/' + id + (data.deliveryId ? '/delivery-status' : '/status');
        const result = await this.#request(path, { method: 'PUT', data });
        if (result?.orderId !== id || result.entityId !== (data.deliveryId ?? id) || result.state !== data.state
            || typeof result.changed !== 'boolean') throw new Error('order_status_confirmation_mismatch');
        return result;
    }

    async applyPaymentStatus(id, data) {
        if (!shopwareId.test(id ?? '')) throw new Error('invalid_shopware_order_id');
        const path = '/api/_action/webwikinger-plenty/v1/orders/' + id + '/payment-status';
        const result = await this.#request(path, { method: 'PUT', data });
        if (result?.orderId !== id || result.entityId !== data.transactionId || result.state !== data.state
            || typeof result.changed !== 'boolean') throw new Error('payment_status_confirmation_mismatch');
        return result;
    }

    async orderDocument(id, sourceId, params) {
        return this.#sourceDocument(id, sourceId, params);
    }

    async attachOrderDocument(id, sourceId, pdf, params) {
        return this.#sourceDocument(id, sourceId, params, pdf);
    }

    async #sourceDocument(id, sourceId, params, pdf) {
        if (!shopwareId.test(id ?? '') || !Number.isSafeInteger(sourceId) || sourceId < 1) throw new Error('document_request_invalid');
        const path = '/api/_action/webwikinger-plenty/v1/orders/' + id + '/source-documents/' + sourceId + '?' + new URLSearchParams(params);
        const result = await this.#request(path, pdf === undefined ? { allowNotFound: true }
            : { method: 'PUT', bytes: pdf, contentType: 'application/pdf' });
        if (result === null && pdf === undefined) return null;
        if (result?.orderId !== id || result.sourceId !== String(sourceId) || !shopwareId.test(result.documentId ?? '')
            || !/^[a-f0-9]{64}$/.test(result.sha256 ?? '') || (pdf !== undefined && typeof result.changed !== 'boolean')) {
            throw new Error('document_confirmation_mismatch');
        }
        return result;
    }

    async #orderSource(id, criteria, resolveCaptures) {
        if (!shopwareId.test(id ?? '')) throw new Error('invalid_shopware_order_id');
        const result = await this.#request('/api/search/order', {
            method: 'POST',
            data: { limit: 1, filter: [{ type: 'equals', field: 'id', value: id }], ...criteria },
        });
        const order = result?.data?.[0];
        if (!order) throw new Error('queued_order_not_found');
        if (order.id !== id) throw new Error('unexpected_shopware_order');
        const fields = order.attributes ?? order;
        if (resolveCaptures) await this.#resolveCaptureStates(fields.transactions);
        return fields;
    }

    async #resolveCaptureStates(transactions) {
        const captures = (transactions ?? []).flatMap(transaction => transaction.captures ?? []);
        const unresolved = [...captures, ...captures.flatMap(capture => capture.refunds ?? [])]
            .filter(row => !row.stateMachineState?.technicalName && shopwareId.test(row.stateId ?? ''));
        if (!unresolved.length) return;
        const stateIds = [...new Set(unresolved.map(row => row.stateId))];
        const result = await this.#request('/api/search/state-machine-state', { method: 'POST', data: {
            limit: stateIds.length, filter: [{ type: 'equalsAny', field: 'id', value: stateIds }],
            includes: { state_machine_state: ['id', 'technicalName'] },
        } });
        const states = new Map((result?.data ?? []).map(row => [row.id, (row.attributes ?? row).technicalName]));
        for (const row of unresolved) {
            const technicalName = states.get(row.stateId);
            if (technicalName) row.stateMachineState = { id: row.stateId, technicalName };
        }
    }

    async orderOverview(salesChannelId, { status = 'all', limit = 25, before } = {}) {
        if (!shopwareId.test(salesChannelId ?? '') || !['all', 'pending', 'confirmed'].includes(status)
            || !Number.isSafeInteger(limit) || limit < 1 || limit > 100
            || (before !== undefined && !/^[1-9]\d{0,18}$/.test(before))) {
            throw new Error('invalid_order_overview_query');
        }
        const query = new URLSearchParams({ status, limit, ...(before === undefined ? {} : { before }) });
        const path = '/api/_action/webwikinger-plenty/v1/channels/' + salesChannelId + '/order-overview?' + query;
        const result = await this.#request(path);
        if (result?.salesChannelId !== salesChannelId || typeof result.enabled !== 'boolean'
            || !Array.isArray(result.entries) || result.entries.some(row => !shopwareId.test(row?.orderId ?? ''))
            || ![result.counts?.pending, result.counts?.confirmed].every(count => Number.isSafeInteger(count) && count >= 0)
            || (result.nextCursor !== null && !/^[1-9]\d{0,18}$/.test(result.nextCursor))) {
            throw new Error('invalid_order_overview_response');
        }
        return result;
    }

    async legacyOrderCandidates(salesChannelId, { limit = 25, before } = {}) {
        if (!shopwareId.test(salesChannelId ?? '') || !Number.isInteger(limit) || limit < 1 || limit > 100
            || (before !== undefined && !shopwareId.test(before))) throw new Error('invalid_legacy_order_candidates');
        const query = new URLSearchParams({ limit: String(limit), ...(before === undefined ? {} : { before }) });
        const path = '/api/_action/webwikinger-plenty/v1/channels/' + salesChannelId + '/legacy-order-candidates?' + query;
        const result = await this.#request(path);
        if (result?.salesChannelId !== salesChannelId || typeof result.sourceAvailable !== 'boolean'
            || !Array.isArray(result.entries) || result.entries.length > limit
            || (!result.sourceAvailable && (result.entries.length !== 0 || result.nextCursor !== null))) {
            throw new Error('invalid_legacy_order_candidates_response');
        }
        let previous = before;
        for (const entry of result.entries) {
            const ids = [entry?.plentyClientId, entry?.plentyOrderId];
            const validReference = ids.every(value => Number.isInteger(value) && value >= 1 && value <= 2147483647)
                || (entry?.status === 'conflict' && ids.every(value => value === null));
            if (!shopwareId.test(entry?.orderId ?? '') || (previous !== undefined && entry.orderId >= previous)
                || !['candidate', 'referenced', 'conflict'].includes(entry.status)
                || typeof entry.orderNumber !== 'string' || typeof entry.orderedAt !== 'string'
                || !validReference) {
                throw new Error('invalid_legacy_order_candidates_response');
            }
            previous = entry.orderId;
        }
        if (result.nextCursor !== null && (result.entries.length !== limit || result.nextCursor !== previous)) {
            throw new Error('invalid_legacy_order_candidates_response');
        }
        return result;
    }

    async queueOrder(id, salesChannelId) {
        if (!shopwareId.test(id ?? '') || !shopwareId.test(salesChannelId ?? '')) {
            throw new Error('invalid_order_queue_scope');
        }
        const path = '/api/_action/webwikinger-plenty/v1/orders/' + id + '/queue?salesChannelId=' + salesChannelId;
        const result = await this.#request(path, { method: 'POST' });
        if (result?.orderId !== id || result.salesChannelId !== salesChannelId || !result.queuedAt) {
            throw new Error('shopware_order_queue_mismatch');
        }
        return result;
    }

    async productNumberById(id) {
        if (!shopwareId.test(id ?? '')) throw new Error('invalid_shopware_product_id');
        const result = await this.#request('/api/product/' + id, { allowNotFound: true });
        if (!result) return null;
        const product = entityFields(result);
        if (result?.data?.id !== id || typeof product?.productNumber !== 'string') {
            throw new Error('unexpected_shopware_product');
        }
        return product.productNumber;
    }

    async productsByIds(ids) {
        const requested = new Set(ids);
        if (ids.length < 1 || ids.length > 10 || requested.size !== ids.length
            || ids.some(id => !shopwareId.test(id ?? ''))) throw new Error('invalid_shopware_product_ids');
        const result = await this.#request('/api/search/product', { method: 'POST', data: {
            limit: ids.length, filter: [{ type: 'equalsAny', field: 'id', value: ids }],
            includes: { product: ['id', 'productNumber', 'parentId'] },
        } });
        if (!Array.isArray(result?.data)) throw new Error('unexpected_shopware_products');
        return result.data.map(row => {
            const fields = row?.attributes ?? row;
            if (!requested.delete(row?.id) || typeof fields?.productNumber !== 'string'
                || (fields.parentId !== null && !shopwareId.test(fields.parentId ?? ''))) {
                throw new Error('unexpected_shopware_products');
            }
            return { id: row.id, productNumber: fields.productNumber, parentId: fields.parentId };
        });
    }

    async productVariantById(id) {
        if (!shopwareId.test(id ?? '')) throw new Error('invalid_shopware_product_id');
        const result = await this.#request('/api/product/' + id, { allowNotFound: true });
        if (!result) return null;
        const fields = entityFields(result);
        const parentId = fields?.parentId ?? null;
        const optionIds = fields?.optionIds ?? [];
        if (result.data?.id !== id || typeof fields?.productNumber !== 'string'
            || (parentId !== null && !shopwareId.test(parentId)) || !Array.isArray(optionIds)
            || optionIds.some(optionId => !shopwareId.test(optionId ?? ''))) {
            throw new Error('unexpected_shopware_product');
        }
        return { parentId, productNumber: fields.productNumber, optionIds: [...new Set(optionIds)].sort() };
    }

    async verifyMainVariationCopy(main, copy, { requireMain = true, requireCopy = true } = {}) {
        if (!shopwareId.test(main?.id ?? '') || !shopwareId.test(copy?.id ?? '') || main.id === copy.id
            || typeof copy.productNumber !== 'string' || !copy.productNumber || main.productNumber !== copy.productNumber + '_COPY'
            || Buffer.byteLength(main.productNumber) > 64) throw new Error('main_copy_plan_invalid');
        const [parent, variant] = await Promise.all([this.productVariantById(main.id), this.productVariantById(copy.id)]);
        if ((!parent && requireMain) || (!variant && requireCopy)) throw new Error('main_copy_target_missing');
        if ((parent && (parent.parentId !== null || parent.productNumber !== main.productNumber))
            || (variant && (variant.parentId !== main.id || variant.productNumber !== copy.productNumber))) {
            throw new Error('main_copy_target_conflict');
        }
        if (!parent || !variant) {
            const identities = new Map([[main.productNumber.toLowerCase(), main.id], [copy.productNumber.toLowerCase(), copy.id]]);
            const result = await this.#request('/api/search/product', { method: 'POST', data: {
                limit: 3, filter: [{ type: 'equalsAny', field: 'productNumber', value: [main.productNumber, copy.productNumber] }],
                includes: { product: ['id', 'productNumber'] },
            } });
            if (!Array.isArray(result?.data) || result.data.some(product => {
                const number = (product.attributes ?? product).productNumber;
                return typeof number !== 'string' || identities.get(number.toLowerCase()) !== product.id;
            })) throw new Error('main_copy_target_conflict');
        }
        return variant;
    }

    async productReferenceIdsById(id) {
        if (!shopwareId.test(id ?? '')) throw new Error('invalid_shopware_product_id');
        const result = await this.#request('/api/product/' + id, { allowNotFound: true });
        if (!result) return null;
        const fields = entityFields(result);
        if (result.data?.id !== id || typeof fields?.productNumber !== 'string') throw new Error('unexpected_shopware_product');
        const scalar = value => value === null ? [] : shopwareId.test(value ?? '') ? [value] : null;
        const directIds = (value, limit) => value === null ? []
            : Array.isArray(value) && value.length <= limit && value.every(id => shopwareId.test(id ?? '')) ? [...new Set(value)] : null;
        let tags = fields.tagIds;
        if (tags === undefined) {
            const related = await this.#request('/api/product/' + id + '/tags?limit=101').catch(() => null);
            if (Array.isArray(related?.data) && !(related.total > related.data.length)) {
                tags = related.data.map(row => row?.id);
            }
        }
        return { productNumber: fields.productNumber, references: {
            manufacturer: scalar(fields.manufacturerId),
            deliveryTime: scalar(fields.deliveryTimeId),
            unit: scalar(fields.unitId),
            category: directIds(fields.categoryIds, 100),
            propertyOption: directIds(fields.propertyIds, 100),
            tag: directIds(tags, 100),
        } };
    }

    async legacyProductVisibility(productId, productNumber, scope, selection) {
        if (!shopwareId.test(productId ?? '') || typeof productNumber !== 'string' || !productNumber
            || Buffer.byteLength(productNumber) > 64 || !/^[a-f0-9]{64}$/.test(scope ?? '')) {
            throw new Error('legacy_visibility_input_invalid');
        }
        const path = '/api/_action/webwikinger-plenty/v1/products/' + productId + '/legacy-visibility';
        const result = await (selection === undefined ? this.#request(path + '?' + new URLSearchParams({ productNumber, scope }))
            : this.#request(path, { method: 'PUT', data: { productNumber, scope, entries: selection } }));
        const valid = row => shopwareId.test(row?.salesChannelId ?? '') && shopwareId.test(row?.visibilityId ?? '');
        if (result?.productId !== productId || result.scope !== scope || (result.parentId !== null && !shopwareId.test(result.parentId ?? ''))) {
            throw new Error('legacy_visibility_unconfirmed');
        }
        if (selection === undefined) {
            if (!Array.isArray(result.entries) || result.entries.some(row => !valid(row) || ![10, 20, 30].includes(row.visibility)
                || !['unclaimed', 'managed', 'foreign', 'changed'].includes(row.ownership))
                || new Set(result.entries.map(row => row.salesChannelId)).size !== result.entries.length) {
                throw new Error('legacy_visibility_unconfirmed');
            }
        } else if (!Array.isArray(result.adopted) || result.adopted.length !== selection.length
            || result.adopted.some((row, index) => !valid(row) || row.salesChannelId !== selection[index].salesChannelId
                || row.visibilityId !== selection[index].visibilityId)) {
            throw new Error('legacy_visibility_unconfirmed');
        }
        return result;
    }

    async productReferenceNames(kind, ids) {
        if (!['category', 'manufacturer', 'deliveryTime', 'unit', 'tag'].includes(kind) || !Array.isArray(ids)
            || ids.some(id => !shopwareId.test(id ?? ''))) throw new Error('shopware_reference_ids_invalid');
        const result = new Map();
        const endpoint = referenceEntities.get(kind);
        const entity = endpoint.replaceAll('-', '_');
        for (let offset = 0; offset < ids.length; offset += 100) {
            const batch = ids.slice(offset, offset + 100);
            const response = await this.#request('/api/search/' + endpoint, { method: 'POST', data: {
                limit: batch.length, filter: [{ type: 'equalsAny', field: 'id', value: batch }],
                ...(kind === 'tag' ? { includes: { [entity]: ['id', 'name'] } } : {
                    associations: { translations: {} },
                    includes: { [entity]: ['id', 'name', 'translated', 'translations'], [entity + '_translation']: ['name'] },
                }),
            } });
            if (!Array.isArray(response?.data)) throw new Error('shopware_reference_names_unavailable');
            for (const row of response.data) {
                if (!batch.includes(row.id) || result.has(row.id)) throw new Error('shopware_reference_names_unavailable');
                const { name, translated, translations } = row.attributes ?? row;
                result.set(row.id, [name, translated?.name, ...(Array.isArray(translations) ? translations.map(item => item.name) : [])]
                    .filter(value => typeof value === 'string' && value.trim()));
            }
        }
        return result;
    }

    async legacyNumericReferences(kind, after) {
        if (!['category', 'manufacturer', 'deliveryTime', 'unit'].includes(kind)
            || (after !== undefined && !shopwareId.test(after ?? ''))) throw new Error('legacy_reference_scan_invalid');
        const path = '/api/_action/webwikinger-plenty/v1/catalogue-references/legacy/' + kind;
        const response = await this.#request(path + (after ? '?after=' + after : ''), { allowNotFound: true });
        if (response === null) throw new Error('legacy_reference_companion_required');
        if (response?.kind !== kind || !Array.isArray(response.ids) || response.ids.length > 50
            || response.ids.some((id, index) => !shopwareId.test(id ?? '') || id <= (index > 0 ? response.ids[index - 1] : after ?? ''))
            || (response.nextCursor !== null && (response.ids.length !== 50 || response.nextCursor !== response.ids.at(-1)))) {
            throw new Error('legacy_reference_scan_unconfirmed');
        }

        return response;
    }

    async variantOptionDescriptors(ids) {
        if (!Array.isArray(ids) || ids.some(id => !shopwareId.test(id ?? ''))) throw new Error('domain_reference_id_invalid');
        const result = new Map();
        const names = row => [row?.name, row?.translated?.name, ...(row?.translations ?? []).map(translation => translation.name)]
            .filter(value => typeof value === 'string' && value.trim() !== '');
        for (let offset = 0; offset < ids.length; offset += 100) {
            const batch = ids.slice(offset, offset + 100);
            const response = await this.#request('/api/search/property-group-option', {
                method: 'POST',
                data: {
                    limit: batch.length, filter: [{ type: 'equalsAny', field: 'id', value: batch }],
                    associations: { translations: {}, group: { associations: { translations: {} } } },
                    includes: {
                        property_group_option: ['id', 'groupId', 'name', 'translated', 'translations', 'group'],
                        property_group: ['id', 'name', 'translated', 'translations'],
                        property_group_option_translation: ['name'],
                        property_group_translation: ['name'],
                    },
                },
            });
            if (!Array.isArray(response?.data)) throw new Error('shopware_variant_options_unavailable');
            for (const row of response.data) {
                const { groupId, group, ...fields } = row.attributes ?? row;
                if (!batch.includes(row.id) || result.has(row.id)) throw new Error('shopware_variant_options_unavailable');
                if (!shopwareId.test(groupId ?? '') || group?.id !== groupId) continue;
                result.set(row.id, { groupId, names: names(fields), groupNames: names(group) });
            }
        }
        return result;
    }

    async resolveVariantAttributeOption(plan, scope, allowChanges = true) {
        const { attributeId, valueId, shopwareGroupId, group, option } = plan ?? {};
        if (!/^[a-f0-9]{64}$/.test(scope ?? '') || !Number.isSafeInteger(attributeId) || attributeId < 1
            || !Number.isSafeInteger(valueId) || valueId < 1
            || (shopwareGroupId !== null && !shopwareId.test(shopwareGroupId ?? ''))) {
            throw new Error('variant_option_provisioning_invalid');
        }
        const targetGroup = shopwareGroupId ?? this.#id('variant-attribute-group', scope, attributeId);
        if (shopwareGroupId === null) {
            const labels = await this.#referenceLabels(group);
            if (!allowChanges || !this.#automaticVariantGroups.has(targetGroup)) {
                const existing = await this.#variantReference('property_group', targetGroup);
                if (!allowChanges && existing === null) throw new Error('mapped_variant_option_conflict');
                if (allowChanges && !this.#variantLabelsMatch(existing, labels)) {
                    await this.#saveVariantReference('property_group', targetGroup, labels,
                        existing === null ? { displayType: 'text', sortingType: 'alphanumeric', filterable: true } : {});
                }
                if (allowChanges) this.#automaticVariantGroups.set(targetGroup, true);
            }
        }

        const labels = await this.#referenceLabels(option);
        const id = shopwareGroupId === null ? this.#id('variant-attribute-option', scope, attributeId, valueId, targetGroup)
            : this.#id('property-option', targetGroup, labels.name);
        const existing = await this.#variantReference('property_group_option', id);
        if (existing !== null) {
            if (existing.groupId !== targetGroup) throw new Error('variant_option_provisioning_conflict');
            if (allowChanges && shopwareGroupId === null && !this.#variantLabelsMatch(existing, labels)) {
                await this.#saveVariantReference('property_group_option', id, labels, { groupId: targetGroup });
            }
            return id;
        }
        if (shopwareGroupId !== null) {
            const found = await this.#request('/api/search/property-group-option', { method: 'POST', data: {
                limit: 2, 'total-count-mode': 1,
                filter: [{ type: 'equals', field: 'groupId', value: targetGroup }, { type: 'equals', field: 'name', value: labels.name }],
                includes: { property_group_option: ['id', 'groupId', 'name'] },
            } });
            if (!Array.isArray(found?.data)) throw new Error('variant_option_provisioning_unavailable');
            if (found.data.length) {
                const [matched] = found.data;
                const fields = matched.attributes ?? matched;
                if (found.data.length !== 1 || Number(found.total ?? found.meta?.total ?? 1) !== 1
                    || !shopwareId.test(matched.id ?? '') || fields.groupId !== targetGroup || fields.name !== labels.name) {
                    throw new Error('variant_option_provisioning_conflict');
                }
                return matched.id;
            }
        }
        if (!allowChanges) throw new Error('mapped_variant_option_conflict');
        await this.#saveVariantReference('property_group_option', id, labels, { groupId: targetGroup });
        return id;
    }

    async #referenceLabels(descriptor) {
        const name = value => typeof value === 'string' && value === value.trim() && value !== '' && Buffer.byteLength(value) <= 255;
        if (!name(descriptor?.name) || !Array.isArray(descriptor.translations) || descriptor.translations.length > 100
            || descriptor.translations.some(row => !/^[a-z]{2}$/.test(row?.language ?? '') || !name(row?.name))) {
            throw new Error('variant_option_provisioning_invalid');
        }
        const category = descriptor.kind === 'category';
        const names = new Map(descriptor.translations.map(({ language, name, ...content }) =>
            [language, { name, ...(category ? content : {}) }]));
        if (names.size !== descriptor.translations.length) throw new Error('variant_option_provisioning_invalid');
        if (!names.size) return { name: descriptor.name, translations: {} };
        this.#languageCodes ??= this.#variantLanguageCodes();
        const languages = await this.#languageCodes;
        const translations = Object.fromEntries([...languages].filter(([id, language]) =>
            id !== systemLanguageId && names.has(language)).map(([id, language]) => [id, names.get(language)]));
        const fallback = category ? (names.get('de') ?? names.get('en') ?? names.values().next().value) : { name: descriptor.name };
        return { ...(names.get(languages.get(systemLanguageId)) ?? fallback), translations };
    }

    async #variantLanguageCodes() {
        const languages = new Map();
        for (let page = 1; page <= 20; page++) {
            const result = await this.#request('/api/search/language', { method: 'POST', data: {
                page, limit: 100, 'total-count-mode': 1, associations: { locale: {} },
                includes: { language: ['id', 'locale'], locale: ['code'] },
            } });
            if (!Array.isArray(result?.data)) throw new Error('variant_option_provisioning_unavailable');
            for (const row of result.data) {
                const code = (row.attributes ?? row).locale?.code?.match(/^([a-z]{2})-/i)?.[1]?.toLowerCase();
                if (shopwareId.test(row.id ?? '') && code) languages.set(row.id, code);
            }
            if (result.data.length < 100) return languages;
        }
        throw new Error('variant_option_provisioning_unavailable');
    }

    async #variantReference(entity, id) {
        const response = await this.#request('/api/search/' + entity.replaceAll('_', '-'), { method: 'POST', data: {
            limit: 1, filter: [{ type: 'equals', field: 'id', value: id }], associations: { translations: {} },
            includes: { [entity]: ['id', 'name', 'translations', ...(entity === 'property_group_option' ? ['groupId'] : [])],
                [entity + '_translation']: ['languageId', 'name'] },
        } });
        if (!Array.isArray(response?.data)) throw new Error('variant_option_provisioning_unavailable');
        if (!response.data.length) return null;
        const [row] = response.data;
        if (row.id !== id) throw new Error('variant_option_provisioning_conflict');
        return row.attributes ?? row;
    }

    #variantLabelsMatch(current, expected) {
        if (current?.name !== expected.name) return false;
        const translations = new Map((current.translations ?? []).map(row => [row.languageId, row.name]));
        return Object.entries(expected.translations).every(([languageId, { name }]) => translations.get(languageId) === name);
    }

    async #saveVariantReference(entity, id, labels, fields) {
        await this.#upsert(entity, { id, ...labels, ...fields });
        const saved = await this.#variantReference(entity, id);
        if (!this.#variantLabelsMatch(saved, labels) || (fields.groupId !== undefined && saved.groupId !== fields.groupId)) {
            throw new Error('variant_option_provisioning_unconfirmed');
        }
    }

    async syncCatalogueReference(plan, scope, beforeWrite) {
        const { kind, shopwareId: id } = plan;
        if (!['manufacturer', 'deliveryTime', 'unit', 'tag', 'category'].includes(kind) || !shopwareId.test(id ?? '')
            || !/^[a-f0-9]{64}$/.test(scope ?? '')) throw new Error('catalogue_reference_input_invalid');
        const { translations, ...labels } = await this.#referenceLabels(plan);
        const fields = { ...labels, ...plan.fields,
            ...(Object.keys(translations).length ? { translations } : {}) };
        await beforeWrite();
        const path = '/api/_action/webwikinger-plenty/v1/catalogue-references/' + kind + '/' + id;
        const receipt = await this.#request(path, { method: 'PUT', data: { scope, fields } });
        if (receipt?.kind !== kind || receipt.id !== id || receipt.scope !== scope || typeof receipt.changed !== 'boolean') {
            throw new Error('catalogue_reference_unconfirmed:' + kind);
        }
        return receipt;
    }

    async categoryImage(id, scope, change) {
        if (!shopwareId.test(id ?? '') || !/^[a-f0-9]{64}$/.test(scope ?? '')) {
            throw new Error('catalogue_category_image_input_invalid');
        }
        const path = '/api/_action/webwikinger-plenty/v1/catalogue-references/category/' + id + '/image';
        const result = await (change === undefined ? this.#request(path + '?scope=' + scope)
            : this.#request(path, { method: 'PUT', data: { scope, ...change } }));
        if (result?.id !== id || result.scope !== scope || typeof result.manual !== 'boolean'
            || typeof result.changed !== 'boolean' || (result.mediaId !== null && !shopwareId.test(result.mediaId ?? ''))
            || (change !== undefined && !result.manual && result.mediaId !== change.mediaId)) {
            throw new Error('catalogue_category_image_unconfirmed');
        }
        return result;
    }

    async manufacturerLogo(id, scope, mediaId) {
        if (!shopwareId.test(id ?? '') || !/^[a-f0-9]{64}$/.test(scope ?? '')
            || (mediaId !== undefined && !shopwareId.test(mediaId))) {
            throw new Error('catalogue_manufacturer_logo_input_invalid');
        }
        const path = '/api/_action/webwikinger-plenty/v1/catalogue-references/manufacturer/' + id + '/logo';
        const result = await (mediaId === undefined ? this.#request(path + '?scope=' + scope)
            : this.#request(path, { method: 'PUT', data: { scope, mediaId } }));
        if (result?.id !== id || result.scope !== scope || typeof result.changed !== 'boolean'
            || (result.mediaId !== null && !shopwareId.test(result.mediaId ?? ''))
            || (mediaId !== undefined && (result.mediaId === null || (result.changed && result.mediaId !== mediaId)))) {
            throw new Error('catalogue_manufacturer_logo_unconfirmed');
        }
        return result;
    }

    async syncCategoryOrder(id, scope, categoryIds) {
        if (!shopwareId.test(id ?? '') || !/^[a-f0-9]{64}$/.test(scope ?? '') || !Array.isArray(categoryIds) || categoryIds.length < 1
            || categoryIds.length > 5000 || categoryIds.some(child => !shopwareId.test(child ?? '') || child === id)
            || new Set(categoryIds).size !== categoryIds.length) throw new Error('catalogue_category_order_input_invalid');
        const result = await this.#request('/api/_action/webwikinger-plenty/v1/catalogue-references/category/' + id + '/order', {
            method: 'PUT', data: { scope, categoryIds },
        });
        if (result?.id !== id || result.scope !== scope || result.confirmed !== categoryIds.length
            || !Number.isSafeInteger(result.changed) || result.changed < 0 || result.changed > 5000) {
            throw new Error('catalogue_category_order_unconfirmed');
        }
        return result;
    }

    async ensureCategoryMedia(id, scope, bytes, extension, folder, beforeWrite) {
        if (!shopwareId.test(id ?? '') || !/^[a-f0-9]{64}$/.test(scope ?? '')
            || !Buffer.isBuffer(bytes) || bytes.length < 1 || bytes.length > 12_000_000
            || !['png', 'jpg', 'webp'].includes(extension) || (folder !== undefined && !shopwareId.test(folder))) {
            throw new Error('catalogue_category_media_invalid');
        }
        const mediaId = this.#id('category-media', id, scope, folder ?? 'default', createHash('sha256').update(bytes).digest('hex'));
        const uploaded = await this.#ensureMediaFile(mediaId, 'ww-category-' + mediaId, bytes, extension, folder, beforeWrite);
        if (folder && uploaded.mediaFolderId !== folder) throw new Error('media_folder_not_confirmed');
        return mediaId;
    }

    async ensureManufacturerLogoMedia(id, scope, bytes, extension, folder, beforeWrite) {
        if (!shopwareId.test(id ?? '') || !/^[a-f0-9]{64}$/.test(scope ?? '')
            || !Buffer.isBuffer(bytes) || bytes.length < 1 || bytes.length > 12_000_000
            || !['png', 'jpg', 'webp', 'gif'].includes(extension) || !shopwareId.test(folder ?? '')) {
            throw new Error('catalogue_manufacturer_logo_media_invalid');
        }
        const mediaId = this.#id('manufacturer-logo', id, scope, folder, extension, createHash('sha256').update(bytes).digest('hex'));
        const uploaded = await this.#ensureMediaFile(mediaId, 'ww-manufacturer-' + mediaId, bytes, extension, folder, beforeWrite);
        if (uploaded.fileExtension !== extension || uploaded.mediaFolderId !== folder) {
            throw new Error('catalogue_manufacturer_logo_media_unconfirmed');
        }
        return mediaId;
    }

    async ensureProductFile(scope, bytes, extension, folder, beforeWrite) {
        if (!/^[a-f0-9]{64}$/.test(scope ?? '') || !Buffer.isBuffer(bytes) || bytes.length < 1 || bytes.length > 12_000_000
            || !['png', 'jpg', 'webp', 'pdf'].includes(extension) || (folder !== undefined && !shopwareId.test(folder))) {
            throw new Error('product_file_upload_invalid');
        }
        const mediaId = this.#id('product-file', scope, folder ?? 'default', extension, createHash('sha256').update(bytes).digest('hex'));
        const uploaded = await this.#ensureMediaFile(mediaId, 'ww-product-file-' + mediaId, bytes, extension, folder, beforeWrite);
        if (uploaded.fileExtension !== extension || (folder && uploaded.mediaFolderId !== folder)) throw new Error('product_file_upload_unconfirmed');
        return mediaId;
    }

    async confirmTransferredOrder(id, plentyOrderId, salesChannelId, plentySystemId) {
        if (!shopwareId.test(id ?? '') || !Number.isSafeInteger(plentyOrderId) || plentyOrderId < 1
            || (plentySystemId !== undefined && (!validPlentySystemId(plentySystemId) || !shopwareId.test(salesChannelId ?? '')))) {
            throw new Error('invalid_order_confirmation');
        }
        const reference = await this.#request('/api/_action/webwikinger-plenty/v1/orders/' + id + '/confirm', {
            method: 'PUT', data: { plentyOrderId: String(plentyOrderId),
                ...(plentySystemId === undefined ? {} : { salesChannelId, plentySystemId }) },
        });
        if (reference?.orderId !== id || reference.plentyOrderId !== String(plentyOrderId) || !reference.confirmedAt
            || (plentySystemId !== undefined && (reference.salesChannelId !== salesChannelId || reference.plentySystemId !== plentySystemId))) {
            throw new Error('shopware_order_confirmation_mismatch');
        }
    }

    async upsertProduct(payload, { existingOnly = false, changeParentOptions = true, contextualPrices = false, attributeOptions = false } = {}) {
        this.#validateProduct(payload);
        const matches = await this.#request('/api/search/product', {
            method: 'POST',
            data: {
                limit: 2,
                filter: [{ type: 'equals', field: 'productNumber', value: payload.productNumber }],
                includes: { product: ['id', 'productNumber', 'price', ...(attributeOptions ? ['parentId', 'optionIds'] : []),
                    ...(payload.purchasePrices === undefined ? [] : ['purchasePrices'])] },
            },
        });
        const found = matches?.data ?? [];
        if (found.some(product => product.id !== payload.id)) {
            throw new Error('product_number_already_assigned');
        }
        if (existingOnly && !found.some(product => product.id === payload.id)) {
            throw new Error('mapped_product_number_mismatch');
        }
        const existing = found.find(product => product.id === payload.id);
        const current = existing?.attributes ?? existing;
        const currentPrices = current?.price;
        if (contextualPrices || (Array.isArray(currentPrices) && payload.price?.length === 1)) {
            payload = { ...payload, price: mergePrices(currentPrices ?? [], desiredPrices(payload.price)) };
        }
        if (payload.purchasePrices !== undefined) {
            payload = { ...payload, purchasePrices: mergePrices(current?.purchasePrices ?? [], desiredPrices(payload.purchasePrices)) };
        }

        let variantOptions = null;
        let obsoleteOptions = [];
        if (attributeOptions) {
            if (!payload.parentId || !Array.isArray(payload.options) || payload.options.length === 0) {
                throw new Error('invalid_variant_options');
            }
            variantOptions = payload.options.map(option => option.id).sort();
            await this.#verifyVariantOptionGroups(variantOptions);
            if (existing) {
                if (current.parentId !== payload.parentId || !Array.isArray(current.optionIds)
                    || current.optionIds.some(id => !shopwareId.test(id ?? ''))) {
                    throw new Error('variant_option_current_state_invalid');
                }
                if (existingOnly && JSON.stringify([...current.optionIds].sort()) !== JSON.stringify(variantOptions)) {
                    throw new Error('mapped_variant_option_conflict');
                }
                obsoleteOptions = current.optionIds.filter(id => !variantOptions.includes(id));
            }
        }
        if (payload.parentId) {
            const parent = await this.#request('/api/product/' + payload.parentId);
            if (parent?.data?.id !== payload.parentId) {
                throw new Error('parent_not_confirmed');
            }
            await this.#confirmVariantOptions(payload.parentId, payload.options ?? [], changeParentOptions);
        }

        if (obsoleteOptions.length) {
            await this.#request('/api/_action/sync', {
                method: 'POST',
                data: {
                    webwikinger: { entity: 'product', action: 'upsert', payload: [payload] },
                    obsoleteOptions: { entity: 'product_option', action: 'delete',
                        payload: obsoleteOptions.map(optionId => ({ productId: payload.id, optionId })) },
                },
            });
        } else {
            await this.#upsert('product', payload);
        }
        const saved = await this.#request('/api/product/' + payload.id);
        const product = entityFields(saved);
        if (saved?.data?.id !== payload.id || product?.productNumber !== payload.productNumber) {
            throw new Error('product_write_not_confirmed');
        }
        if (contextualPrices && !priceListsMatch(product.price, payload.price)) {
            throw new Error('product_price_write_mismatch');
        }
        if (payload.purchasePrices !== undefined && !priceListsMatch(product.purchasePrices, payload.purchasePrices)) {
            throw new Error('product_purchase_price_write_mismatch');
        }
        if (variantOptions !== null && (product.parentId !== payload.parentId || !Array.isArray(product.optionIds)
            || JSON.stringify([...product.optionIds].sort()) !== JSON.stringify(variantOptions))) {
            throw new Error('variant_option_write_mismatch');
        }
        for (const field of productDetailFields) {
            if (Object.hasOwn(payload, field) && !detailMatches(field, product[field], payload[field])) {
                throw new Error('product_detail_write_mismatch:' + field);
            }
        }
        return { id: payload.id, productNumber: payload.productNumber };
    }

    async #verifyVariantOptionGroups(ids) {
        if (ids.length > 100 || ids.some(id => !shopwareId.test(id ?? '')) || new Set(ids).size !== ids.length) {
            throw new Error('invalid_variant_options');
        }
        const result = await this.#request('/api/search/property-group-option', {
            method: 'POST',
            data: {
                limit: ids.length, filter: [{ type: 'equalsAny', field: 'id', value: ids }],
                includes: { property_group_option: ['id', 'groupId'] },
            },
        });
        const groups = new Map((result?.data ?? []).map(row => [row.id, (row.attributes ?? row).groupId]));
        if (ids.some(id => !shopwareId.test(groups.get(id) ?? ''))) throw new Error('variant_option_shopware_target_missing');
        if (new Set(ids.map(id => groups.get(id))).size !== ids.length) throw new Error('variant_option_shopware_group_conflict');
    }

    async syncCatalogueAssociations({ id, productNumber }, scope, groups) {
        const kinds = Object.keys(groups ?? {});
        if (!shopwareId.test(id ?? '') || typeof productNumber !== 'string' || productNumber === '' || productNumber.length > 64
            || !/^[a-f0-9]{64}$/.test(scope ?? '') || kinds.length === 0
            || kinds.some(kind => !catalogueAssociationKinds.includes(kind) || !Array.isArray(groups[kind])
                || groups[kind].length > (kind === 'salesChannel' ? 250 : 100)
                || groups[kind].some(target => !shopwareId.test(target ?? '')))) {
            throw new Error('catalogue_association_input_invalid');
        }
        const path = '/api/_action/webwikinger-plenty/v1/products/' + id + '/catalogue-associations';
        const result = await this.#request(path, { method: 'PUT', data: { productNumber, scope, groups } });
        if (result?.productId !== id || result.scope !== scope || Object.keys(result.groups ?? {}).length !== kinds.length
            || kinds.some(kind => {
                const expected = [...new Set(groups[kind])].sort();
                const group = result.groups[kind];
                return JSON.stringify(group?.ids) !== JSON.stringify(expected) || (kind === 'salesChannel'
                    && (!Array.isArray(group.restrictedIds) || group.restrictedIds.some(id => !expected.includes(id))));
            })) {
            throw new Error('catalogue_association_write_unconfirmed');
        }
        return result.groups;
    }

    async syncAdvancedPrices({ id, productNumber }, scope, rows) {
        if (!shopwareId.test(id ?? '') || typeof productNumber !== 'string' || Buffer.byteLength(productNumber) > 64
            || productNumber === '' || !/^[a-f0-9]{64}$/.test(scope ?? '') || !Array.isArray(rows) || rows.length > 100) {
            throw new Error('advanced_price_input_invalid');
        }
        const result = await this.#request('/api/_action/webwikinger-plenty/v1/products/' + id + '/advanced-prices', {
            method: 'PUT', data: { productNumber, scope, rows },
        });
        if (result?.productId !== id || result.scope !== scope || !Array.isArray(result.ids)
            || result.ids.length !== rows.length || new Set(result.ids).size !== rows.length
            || result.ids.some(priceId => !shopwareId.test(priceId ?? ''))
            || !Number.isInteger(result.updated) || result.updated < 0 || result.updated > rows.length
            || !Number.isInteger(result.removed) || result.removed < 0) {
            throw new Error('advanced_price_write_unconfirmed');
        }
        return result.updated > 0 || result.removed > 0;
    }

    async syncCrossSelling({ id, productNumber }, scope, groups) {
        const kinds = ['Accessory', 'ReplacementPart', 'Similar', 'Bundle'];
        if (!shopwareId.test(id ?? '') || typeof productNumber !== 'string' || Buffer.byteLength(productNumber) > 64
            || productNumber === '' || !/^[a-f0-9]{64}$/.test(scope ?? '') || !groups || Object.keys(groups).length !== kinds.length
            || kinds.some(kind => !Array.isArray(groups[kind]) || groups[kind].length > 100
                || groups[kind].some(target => !shopwareId.test(target ?? '') || target === id))) {
            throw new Error('cross_selling_plan_invalid');
        }
        const result = await this.#request('/api/_action/webwikinger-plenty/v1/products/' + id + '/cross-selling', {
            method: 'PUT', data: { productNumber, scope, groups },
        });
        if (result?.productId !== id || result.scope !== scope || Object.keys(result.groups ?? {}).length !== kinds.length
            || kinds.some(kind => JSON.stringify(result.groups[kind]) !== JSON.stringify([...new Set(groups[kind])]))) {
            throw new Error('cross_selling_write_unconfirmed');
        }
    }

    async resolveDynamicPropertyGroup(propertyId, group, scope) {
        if (!/^[a-f0-9]{64}$/.test(scope ?? '') || !Number.isInteger(propertyId) || propertyId < 1 || propertyId > 2147483647) {
            throw new Error('dynamic_property_group_invalid');
        }
        const id = this.#id('dynamic-property-group', scope, propertyId);
        const labels = await this.#referenceLabels(group);
        const existing = await this.#variantReference('property_group', id);
        if (!this.#variantLabelsMatch(existing, labels)) {
            await this.#saveVariantReference('property_group', id, labels,
                existing === null ? { displayType: 'text', sortingType: 'alphanumeric', filterable: true } : {});
        }
        return id;
    }

    async resolvePropertyOption({ shopwareGroupId, value, translations }) {
        if (!shopwareId.test(shopwareGroupId ?? '') || typeof value !== 'string' || value.trim() !== value
            || value === '' || Buffer.byteLength(value) > 255) {
            throw new Error('dynamic_property_option_invalid');
        }
        const id = this.#id('property-option', shopwareGroupId, value);
        const path = '/api/property-group-option/' + id;
        const matchesOption = row => {
            const option = row?.attributes ?? row;
            return option?.groupId === shopwareGroupId && (option.name ?? option.translated?.name) === value;
        };
        const known = await this.#request(path, { allowNotFound: true });
        if (known) {
            if (known.data?.id !== id || !matchesOption(known.data)) throw new Error('dynamic_property_option_conflict');
            if (translations !== undefined) await this.#writePropertyOptionTranslations(id, shopwareGroupId, value, translations);
            return id;
        }
        const found = await this.#request('/api/search/property-group-option', { method: 'POST', data: {
            limit: 2, 'total-count-mode': 1,
            filter: [{ type: 'equals', field: 'groupId', value: shopwareGroupId }, { type: 'equals', field: 'name', value }],
        } });
        if (!Array.isArray(found?.data)) throw new Error('dynamic_property_option_unavailable');
        if (found.data.length > 0) {
            const [existing] = found.data;
            if (found.data.length !== 1 || Number(found.total ?? found.meta?.total ?? 1) !== 1
                || !shopwareId.test(existing?.id ?? '') || !matchesOption(existing)) {
                throw new Error('dynamic_property_option_ambiguous');
            }
            return existing.id;
        }
        if (translations !== undefined) {
            await this.#writePropertyOptionTranslations(id, shopwareGroupId, value, translations);
            return id;
        }
        await this.#upsert('property_group_option', { id, groupId: shopwareGroupId, name: value });
        const created = await this.#request(path);
        if (created?.data?.id !== id || !matchesOption(created.data)) {
            throw new Error('dynamic_property_option_write_unconfirmed');
        }
        return id;
    }

    async #writePropertyOptionTranslations(id, groupId, value, translations) {
        const labels = await this.#referenceLabels({ name: value, translations });
        labels.name = value;
        const existing = await this.#variantReference('property_group_option', id);
        if (existing !== null) {
            const current = new Map((existing.translations ?? []).filter(row => typeof row.name === 'string' && row.name !== '')
                .map(row => [row.languageId, row.name]));
            if (existing.groupId !== groupId || existing.name !== value
                || Object.entries(labels.translations).some(([lang, { name }]) => current.has(lang) && current.get(lang) !== name)) {
                throw new Error('dynamic_property_option_translation_conflict');
            }
        }
        if (!this.#variantLabelsMatch(existing, labels)) {
            await this.#saveVariantReference('property_group_option', id, labels, { groupId });
        }
    }

    async updatePriceStock({ id, productNumber, stock, price, prices }) {
        if (!shopwareId.test(id ?? '') || typeof productNumber !== 'string'
            || productNumber.length < 1 || productNumber.length > 64
            || (stock === undefined && price === undefined && prices === undefined)
            || (price !== undefined && prices !== undefined)
            || (stock !== undefined && (!Number.isSafeInteger(stock) || stock < 0 || stock > 2147483647))) {
            throw new Error('invalid_price_stock_payload');
        }
        const desired = prices !== undefined ? desiredPrices(prices) : price === undefined ? [] : [priceRow(price)];
        const path = '/api/product/' + id;
        const read = async () => {
            const result = await this.#request(path, { allowNotFound: true });
            if (!result) throw new Error('price_stock_product_missing');
            const product = entityFields(result);
            if (result?.data?.id !== id || product?.productNumber !== productNumber) {
                throw new Error('price_stock_product_number_mismatch');
            }
            return product;
        };
        const current = await read();
        const patch = {};
        if (stock !== undefined && current.stock !== stock) patch.stock = stock;
        if (desired.length) {
            if (!Array.isArray(current.price) || current.price.length === 0) throw new Error('price_stock_price_inherited');
            if (!pricesMatch(current.price, desired)) patch.price = mergePrices(current.price, desired);
        }
        if (Object.keys(patch).length === 0) return { id, productNumber, changed: false };

        await this.#request(path, { method: 'PATCH', data: patch });
        const saved = await read();
        if ((stock !== undefined && saved.stock !== stock)
            || (desired.length && !pricesMatch(saved.price, desired))
            || (patch.price !== undefined && !priceListsMatch(saved.price, patch.price))) {
            throw new Error('price_stock_write_not_confirmed');
        }
        return { id, productNumber, changed: true };
    }

    async #confirmVariantOptions(parentId, options, allowChanges) {
        if (!Array.isArray(options) || options.some(option => !shopwareId.test(option?.id ?? ''))) {
            throw new Error('invalid_variant_options');
        }
        if (options.length === 0) return;
        const ids = [...new Set(options.map(option => option.id))];
        const existing = await this.#request('/api/search/product-configurator-setting', {
            method: 'POST',
            data: {
                limit: ids.length,
                filter: [{ type: 'equals', field: 'productId', value: parentId },
                    { type: 'equalsAny', field: 'optionId', value: ids }],
            },
        });
        const assigned = new Set((existing?.data ?? []).map(row => (row.attributes ?? row).optionId));
        for (const optionId of ids) {
            if (assigned.has(optionId)) continue;
            if (!allowChanges) throw new Error('mapped_parent_option_missing');
            const id = createHash('sha256').update(parentId + ':option:' + optionId).digest('hex').slice(0, 32);
            await this.#upsert('product_configurator_setting', { id, productId: parentId, optionId });
        }
    }

    imageReference(productId, sourceKey, bytes) {
        const imageHash = createHash('sha256').update(bytes).digest('hex');
        return {
            mediaId: this.#id('media', productId, sourceKey, imageHash),
            productMediaId: this.#id('attachment', productId, sourceKey),
        };
    }

    async confirmImageProduct(productId, productNumber) {
        if (!shopwareId.test(productId ?? '') || typeof productNumber !== 'string' || !productNumber) {
            throw new Error('invalid_image_product');
        }
        const product = await this.#request('/api/product/' + productId, { allowNotFound: true });
        if (product === null) throw new Error('image_product_missing');
        if (product?.data?.id !== productId || entityFields(product)?.productNumber !== productNumber) {
            throw new Error('image_product_number_mismatch');
        }
        return entityFields(product);
    }

    async syncProductTranslation({ productId, productNumber, languageId, fields }, beforeWrite) {
        if (languageId === systemLanguageId) throw new Error('product_translation_plan_invalid');
        return await this.#syncProductTranslation({ productId, productNumber, languageId, fields }, beforeWrite);
    }

    async syncBaseProductCustomFields({ id, productNumber }, customFields, beforeWrite) {
        return await this.#syncProductTranslation({ productId: id, productNumber, languageId: systemLanguageId,
            fields: { customFields } }, beforeWrite);
    }

    async #syncProductTranslation({ productId, productNumber, languageId, fields }, beforeWrite) {
        if (!shopwareId.test(productId ?? '') || !shopwareId.test(languageId ?? '')
            || typeof productNumber !== 'string' || productNumber === '' || Buffer.byteLength(productNumber) > 64
            || !validTranslationFields(fields)) throw new Error('product_translation_plan_invalid');
        const product = await this.#request('/api/product/' + productId, { allowNotFound: true });
        if (product === null) throw new Error('translation_waiting_for_product');
        if (product?.data?.id !== productId || entityFields(product)?.productNumber !== productNumber) {
            throw new Error('translation_product_number_mismatch');
        }
        const read = async () => {
            const result = await this.#request('/api/search/product-translation', { method: 'POST', data: {
                limit: 2, filter: [{ type: 'equals', field: 'productId', value: productId }, { type: 'equals', field: 'languageId', value: languageId }],
            } });
            if (!Array.isArray(result?.data) || result.data.length > 1) throw new Error('product_translation_read_unconfirmed');
            if (!result.data.length) return null;
            const row = result.data[0].attributes ?? result.data[0];
            if (row.productId !== productId || row.languageId !== languageId) throw new Error('product_translation_read_unconfirmed');
            return row;
        };
        const current = await read();
        if (translationFieldsMatch(current, fields)) return false;
        let expected = fields;
        let payload = fields;
        const sanitize = async (html, field) => {
            const result = await this.#request('/api/_admin/sanitize-html', { method: 'POST', data: { html, ...(field ? { field } : {}) } });
            if (typeof result?.preview !== 'string') {
                throw new Error(field ? 'product_translation_description_unconfirmed' : 'product_technical_data_unconfirmed');
            }
            return result.preview;
        };
        if (fields.description !== undefined && current?.description !== fields.description) {
            const description = await sanitize(fields.description, 'product_translation.description');
            expected = { ...fields, description: description || null };
        }
        const technicalData = fields.customFields?.[technicalDataField];
        if (typeof technicalData === 'string' && technicalData !== '' && current?.customFields?.[technicalDataField] !== technicalData) {
            const customFields = { ...fields.customFields, [technicalDataField]: await sanitize(technicalData) };
            expected = { ...expected, customFields };
            payload = { ...fields, customFields };
        }
        if (translationFieldsMatch(current, expected)) return false;
        await beforeWrite();
        await this.#upsert('product_translation', { productId, languageId, ...payload });
        if (!translationFieldsMatch(await read(), expected)) throw new Error('product_translation_write_unconfirmed');
        return true;
    }

    async syncProductSeo({ productId, productNumber, scope, languageId = systemLanguageId }, plan, assignments, beforeWrite) {
        if (['product_seo_path_invalid', 'product_seo_source_unavailable'].includes(plan?.issue)) throw new Error(plan.issue);
        if (!shopwareId.test(productId ?? '') || !shopwareId.test(languageId ?? '') || !/^[a-f0-9]{64}$/.test(scope ?? '')
            || typeof productNumber !== 'string' || productNumber === '' || Buffer.byteLength(productNumber) > 64
            || typeof plan?.path !== 'string' || plan.path === '' || Buffer.byteLength(plan.path) > 750
            || !Array.isArray(plan.salesChannelIds) || !plan.salesChannelIds.length
            || plan.salesChannelIds.some(channel => !shopwareId.test(channel ?? '') || !assignments.has(channel))
            || new Set(plan.salesChannelIds).size !== plan.salesChannelIds.length) throw new Error('product_seo_plan_invalid');
        let changed = false;
        for (const salesChannelId of plan.salesChannelIds) {
            await beforeWrite();
            const result = await this.#request('/api/_action/webwikinger-plenty/v1/products/' + productId + '/seo-url', {
                method: 'PUT', languageId, data: { productNumber, scope, languageId, salesChannelId, path: plan.path },
            });
            if (result?.id !== productId || result.salesChannelId !== salesChannelId || result.languageId !== languageId
                || result.path !== plan.path || typeof result.changed !== 'boolean') throw new Error('product_seo_write_unconfirmed');
            changed = result.changed || changed;
        }
        return changed;
    }

    async attachImage({ productId, productNumber, bytes, extension, position, cover, title, alt, sourceKey, mediaFolderId, previousMediaIds }) {
        if (!shopwareId.test(productId) || !Buffer.isBuffer(bytes) || bytes.length < 1
            || bytes.length > 12_000_000 || !['png', 'jpg', 'webp'].includes(extension)
            || typeof sourceKey !== 'string' || sourceKey.length < 1 || sourceKey.length > 120
            || !Number.isSafeInteger(position) || position < 0 || typeof cover !== 'boolean'
            || (mediaFolderId !== undefined && !shopwareId.test(mediaFolderId))) {
            throw new Error('invalid_image_work');
        }
        if (productNumber !== undefined) {
            await this.confirmImageProduct(productId, productNumber);
        } else {
            const product = await this.#request('/api/product/' + productId);
            if (product?.data?.id !== productId) throw new Error('product_not_confirmed');
        }

        const { mediaId, productMediaId } = this.imageReference(productId, sourceKey, bytes);
        const attachmentPath = '/api/product-media/' + productMediaId;
        const previous = await this.#request(attachmentPath, { allowNotFound: true });
        const currentAssignment = entityFields(previous);
        if (previous && (previous.data?.id !== productMediaId || currentAssignment?.productId !== productId
            || (previousMediaIds !== undefined && currentAssignment?.mediaId !== mediaId
                && !previousMediaIds.includes(currentAssignment?.mediaId)))) {
            throw new Error('image_assignment_conflict');
        }
        const uploadedFields = await this.#ensureMediaFile(mediaId, 'ww-' + mediaId, bytes, extension, mediaFolderId);
        const normalizedTitle = typeof title === 'string' ? title : '';
        const normalizedAlt = typeof alt === 'string' ? alt : '';
        if ((uploadedFields.title ?? '') !== normalizedTitle || (uploadedFields.alt ?? '') !== normalizedAlt
            || (mediaFolderId && uploadedFields.mediaFolderId !== mediaFolderId)) {
            await this.#upsert('media', { id: mediaId, title: normalizedTitle || null, alt: normalizedAlt || null,
                ...(mediaFolderId ? { mediaFolderId } : {}) });
            if (mediaFolderId) {
                const updated = await this.#request('/api/media/' + mediaId);
                if (entityFields(updated)?.mediaFolderId !== mediaFolderId) throw new Error('media_folder_not_confirmed');
            }
        }

        if (currentAssignment?.position !== position || currentAssignment?.mediaId !== mediaId) {
            await this.#upsert('product_media', { id: productMediaId, productId, mediaId, position });
        }
        if (cover) await this.#upsert('product', { id: productId, coverId: productMediaId });
        const saved = await this.#request(attachmentPath);
        const attributes = entityFields(saved);
        if (saved?.data?.id !== productMediaId || attributes?.productId !== productId
            || attributes?.mediaId !== mediaId || attributes?.position !== position) {
            throw new Error('product_media_not_confirmed');
        }
        if (cover) {
            const updated = await this.#request('/api/product/' + productId);
            if (entityFields(updated)?.coverId !== productMediaId) throw new Error('product_cover_not_confirmed');
        }
        return { mediaId, productMediaId };
    }

    async #ensureMediaFile(mediaId, fileName, bytes, extension, mediaFolderId, beforeWrite) {
        const path = '/api/media/' + mediaId;
        const media = await this.#request(path, { allowNotFound: true });
        if (!media) {
            await beforeWrite?.();
            await this.#upsert('media', { id: mediaId, private: false, ...(mediaFolderId ? { mediaFolderId } : {}) });
        }
        if (!entityFields(media)?.fileName) {
            const query = new URLSearchParams({ extension, fileName });
            await beforeWrite?.();
            await this.#request('/api/_action/media/' + mediaId + '/upload?' + query, {
                method: 'POST', contentType: 'application/octet-stream', bytes,
            });
        }
        const uploaded = entityFields(await this.#request(path));
        if (uploaded?.fileName !== fileName) throw new Error('media_upload_not_confirmed');
        return uploaded;
    }

    async updateManagedCover(productId, productNumber, desired, managedReferences) {
        const product = await this.confirmImageProduct(productId, productNumber);
        if ((product.coverId ?? null) === desired) return;
        if (product.coverId) {
            const known = managedReferences.get(product.coverId);
            if (!known) return;
            const result = await this.#request('/api/product-media/' + product.coverId, { allowNotFound: true });
            const attachment = entityFields(result);
            if (result?.data?.id !== product.coverId || attachment?.productId !== productId || !known.has(attachment?.mediaId)) return;
        }

        await this.#request('/api/product/' + productId, { method: 'PATCH', data: { coverId: desired } });
        const saved = await this.confirmImageProduct(productId, productNumber);
        if ((saved.coverId ?? null) !== desired) throw new Error('product_cover_not_confirmed');
    }

    async detachImage(productId, productNumber, productMediaId, possibleMediaIds) {
        if (!shopwareId.test(productMediaId ?? '') || !possibleMediaIds.length
            || possibleMediaIds.some(id => !shopwareId.test(id ?? ''))) throw new Error('invalid_image_assignment');
        const path = '/api/product-media/' + productMediaId;
        const read = () => this.#request(path, { allowNotFound: true });
        const previous = await read();
        if (previous === null) return false;
        const attachment = entityFields(previous);
        if (previous.data?.id !== productMediaId || attachment?.productId !== productId
            || !possibleMediaIds.includes(attachment.mediaId)) throw new Error('image_assignment_conflict');
        const product = await this.confirmImageProduct(productId, productNumber);
        if (product.coverId === productMediaId) throw new Error('image_assignment_is_cover');
        await this.#request(path, { method: 'DELETE', allowNotFound: true });
        if (await read() !== null) throw new Error('image_detachment_not_confirmed');
        return true;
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

    async #request(path, { method = 'GET', data, bytes, contentType = 'application/json', allowNotFound = false, languageId } = {}) {
        const response = await fetch(this.#origin + path, {
            method,
            redirect: 'error',
            signal: AbortSignal.timeout(15000),
            headers: { Accept: 'application/json', Authorization: 'Bearer ' + this.#accessToken, 'Content-Type': contentType,
                ...(languageId === undefined ? {} : { 'sw-language-id': languageId }) },
            ...(bytes !== undefined ? { body: bytes } : data !== undefined ? { body: JSON.stringify(data) } : {}),
        });
        if (allowNotFound && response.status === 404) return null;
        if (!response.ok) {
            const detail = await response.json().catch(() => null);
            const code = detail?.errors?.[0]?.code;
            const connectorError = path.startsWith('/api/_action/webwikinger-plenty/v1/') ? detail?.error : null;
            let message = 'shopware_http_' + response.status;
            if (typeof code === 'string' && /^[A-Z0-9_]{2,100}$/.test(code)) {
                message += ':' + code;
            } else if (typeof connectorError === 'string' && /^[a-z_]{2,70}$/.test(connectorError)) {
                message += ':' + connectorError;
                if (connectorError.startsWith('catalogue_association_') && catalogueAssociationKinds.includes(detail?.kind)) {
                    message += ':' + detail.kind;
                }
            }
            throw new Error(message);
        }
        if (response.status === 204) return null;
        const body = await response.json().catch(() => null);
        if (Array.isArray(body?.errors) && body.errors.length > 0) throw new Error('shopware_sync_not_successful');
        return body;
    }
}

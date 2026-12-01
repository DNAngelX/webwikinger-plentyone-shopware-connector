// SPDX-License-Identifier: GPL-3.0-only

import assert from 'node:assert/strict';
import test from 'node:test';
import { assertNoLegacyOrder, inspectLegacyOrder, reviewLegacyOrders } from '../relay/legacy-orders.mjs';
import { workLegacyOrders } from '../relay/legacy-order-job.mjs';
import { readFeedbackOrders } from '../relay/order-feedback-source.mjs';
import { ShopwareAdmin } from '../relay/shopware.mjs';

const id = 'a'.repeat(32);
const channelId = 'c'.repeat(32);
const clientId = 123;
const assignment = { shopwareSalesChannelId: channelId, plentyReferrerId: 7.25 };
const source = { id, salesChannelId: channelId, orderNumber: 'CT-71001', amountTotal: 13.15, currency: { isoCode: 'EUR' } };
const native = { id: 21, typeId: 1, plentyId: clientId, referrerId: assignment.plentyReferrerId,
    properties: [{ typeId: 7, value: source.orderNumber }],
    amounts: [{ currency: 'EUR', isSystemCurrency: true, grossTotal: source.amountTotal }] };
const shop = { orderLegacyMetadata: async () => source,
    legacyOrderReference: async () => ({ plentyId: clientId, plentyOrderId: native.id }), orderShipmentReference: async () => null };

function nativeRequest({ order = native, historical = [order], current = [] } = {}) {
    return async (path, body) => {
        assert.equal(body, undefined);
        const url = new URL(path, 'https://mock.invalid/');
        if (url.pathname === '/orders/21') {
            assert.deepEqual(url.searchParams.getAll('with[]'), ['properties', 'amounts']);
            return order;
        }
        assert.equal(url.pathname, '/orders');
        assert.equal(url.searchParams.has('clientId'), false);
        assert.equal(url.searchParams.get('referrerId'), String(assignment.plentyReferrerId));
        assert.deepEqual(url.searchParams.getAll('with[]'), ['properties']);
        if (url.searchParams.get('externalOrderId') === source.orderNumber) return { entries: historical, isLastPage: true };
        assert.equal(url.searchParams.get('externalOrderId'), 'ww-sw-' + id);
        return { entries: current, isLastPage: true };
    };
}

test('legacy order detection blocks duplicates in the same scope before a write', async () => {
    await assert.rejects(() => assertNoLegacyOrder(source, assignment, clientId, nativeRequest()), /order_legacy_reference_requires_review/);
    const unrelated = [{ ...native, plentyId: 987 }, { ...native, referrerId: 7.26 }, { ...native, typeId: 4 }];
    await assertNoLegacyOrder(source, assignment, clientId, nativeRequest({ historical: unrelated }));
    await assert.rejects(() => assertNoLegacyOrder(source, assignment, clientId, nativeRequest({ order: { ...native, properties: null } })),
        /order_legacy_reference_unavailable/);
    await assert.rejects(() => assertNoLegacyOrder({ ...source, orderNumber: undefined }, assignment, clientId, nativeRequest()),
        /order_legacy_reference_unavailable/);
    await assert.rejects(() => assertNoLegacyOrder(source, assignment, clientId, async () => ({ entries: [], isLastPage: false })),
        /plenty_lookup_incomplete/);
});

test('legacy order review requires a unique and independently confirmed order in both systems', async () => {
    const review = (request = nativeRequest(), target = shop) => inspectLegacyOrder(id, assignment, clientId, request, target);
    const expected = { orderId: id, orderNumber: source.orderNumber, plentyOrderId: native.id, currency: 'EUR', grossMinor: 1315, status: 'verified' };
    assert.deepEqual(await review(), expected);
    assert.deepEqual(await review(nativeRequest(), { ...shop,
        orderShipmentReference: async () => ({ salesChannelId: channelId, plentyOrderId: '21', legacyExternalOrderId: source.orderNumber }) }),
    { ...expected, status: 'already_referenced' });
    await assert.rejects(() => review(nativeRequest(), { ...shop, legacyOrderReference: async () => null }), /order_legacy_receipt_missing/);
    await assert.rejects(() => review(nativeRequest({ historical: [native, { ...native, id: 22 }] })), /order_legacy_receipt_conflict/);
    await assert.rejects(() => review(nativeRequest({ current: [{ ...native, id: 22, properties: [{ typeId: 7, value: 'ww-sw-' + id }] }] })),
        /order_legacy_receipt_conflict/);
    await assert.rejects(() => review(nativeRequest(), { ...shop,
        orderShipmentReference: async () => ({ salesChannelId: channelId, plentyOrderId: '900' }) }), /order_legacy_receipt_conflict/);
    const wrongAmount = { ...native, amounts: [{ ...native.amounts[0], grossTotal: 13.25 }] };
    await assert.rejects(() => review(nativeRequest({ order: wrongAmount })), /order_legacy_plenty_order_unverified/);
});

test('legacy Shopware receipt accepts the original contract and treats an absent legacy plugin as no receipt', async () => {
    const originalFetch = globalThis.fetch;
    const admin = new ShopwareAdmin('https://shop.invalid', 'test');
    try {
        for (const [response, expected] of [
            [Response.json({ shopwareOrderId: id, plentyId: clientId, plentymarketsOrderId: native.id }),
                { plentyId: clientId, plentyOrderId: native.id }],
            [new Response(null, { status: 204 }), null],
            [new Response(null, { status: 404 }), null],
        ]) {
            globalThis.fetch = async (url, opts) => {
                assert.equal(opts.method, 'GET');
                assert.equal(url, 'https://shop.invalid/api/hashtagesplentyconnector/check/' + id);
                return response;
            };
            assert.deepEqual(await admin.legacyOrderReference(id), expected);
        }
        globalThis.fetch = async () => Response.json({ shopwareOrderId: channelId, plentyId: clientId, plentymarketsOrderId: native.id });
        await assert.rejects(() => admin.legacyOrderReference(id), /order_legacy_receipt_invalid/);
    } finally {
        globalThis.fetch = originalFetch;
    }
});

test('reviewed adoption resumes a partial write and enables only a feedback path with the exact receipt', async () => {
    const originalFetch = globalThis.fetch;
    const connectionKey = 'legacy-review';
    const state = { connectionKey, status: 'paused', revision: '1'.repeat(64), stateVersion: '2'.repeat(64), targetIdentity: '3'.repeat(32) };
    let shopReceipt = null;
    let plentyReceipt = null;
    let failPlentyWrite = true;
    let shopWrites = 0;
    const plentySystemId = 451;
    const environment = { SHOPWARE_CONNECTOR_URL: 'https://shop.invalid', SHOPWARE_ACCESS_TOKEN: 'test' };
    const referencePath = '/api/_action/webwikinger-plenty/v1/orders/' + id;
    const config = { connectionKey, plentyClientId: clientId, shopwareUrl: environment.SHOPWARE_CONNECTOR_URL,
        channelAssignments: [assignment] };
    try {
        globalThis.fetch = async (input, options) => {
            const url = new URL(input);
            assert.equal(url.origin, environment.SHOPWARE_CONNECTOR_URL);
            if (url.pathname === '/api/_action/webwikinger-plenty/v1/installation') return Response.json({ installationId: state.targetIdentity });
            if (url.pathname === '/api/_action/webwikinger-plenty/v1/health') return Response.json({ protocol: 1, orderBackendLink: true });
            if (url.pathname === '/api/search/order') return Response.json({ data: [source] });
            if (url.pathname === '/api/hashtagesplentyconnector/check/' + id) {
                return Response.json({ shopwareOrderId: id, plentyId: clientId, plentymarketsOrderId: native.id });
            }
            if (url.pathname === referencePath) return shopReceipt ? Response.json(shopReceipt) : new Response(null, { status: 404 });
            assert.equal(url.pathname, referencePath + '/legacy-reference');
            if (options.method === 'GET') return Response.json({ shopwareOrderId: id, plentyId: clientId, plentymarketsOrderId: native.id });
            assert.equal(options.method, 'PUT');
            assert.deepEqual(JSON.parse(options.body), { salesChannelId: channelId, plentyClientId: clientId,
                plentyOrderId: native.id, orderNumber: source.orderNumber, plentySystemId });
            shopWrites++;
            shopReceipt ??= { orderId: id, salesChannelId: channelId, plentyOrderId: String(native.id),
                legacyExternalOrderId: source.orderNumber, plentySystemId, confirmedAt: '2026-12-01 10:00:00.000' };
            return Response.json(shopReceipt);
        };
        const request = async (path, body) => {
            if (path.endsWith('/state')) return { ...state };
            if (path.endsWith('/health')) return { api: 'v1', plugin: 'WebwikingerShopware', plentySystemId };
            if (path.includes('/setup/drafts/')) return { revision: state.revision, configuration: config };
            if (path.endsWith('/legacy-orders')) {
                assert.equal(shopReceipt.orderId, body.shopwareOrderId);
                assert.equal(shopReceipt.legacyExternalOrderId, body.orderNumber);
                if (failPlentyWrite) throw new Error('test_plenty_interrupted');
                plentyReceipt ??= { ...body, connectionKey };
                return plentyReceipt;
            }
            return nativeRequest()(path, body);
        };
        const review = approval => reviewLegacyOrders(connectionKey, channelId, [id], request, environment, approval);
        const preview = await review();
        assert.match(preview.reviewId, /^[a-f0-9]{64}$/);
        assert.equal(shopWrites, 0);
        await assert.rejects(() => review('8'.repeat(64)), /order_legacy_review_changed/);
        assert.equal(shopWrites, 0);
        const partial = await review(preview.reviewId);
        assert.equal(partial.entries[0].issue, 'test_plenty_interrupted');
        const firstReceipt = shopReceipt;
        assert.equal(plentyReceipt, null);
        failPlentyWrite = false;
        assert.equal((await review(preview.reviewId)).entries[0].status, 'migrated');
        assert.equal(shopReceipt, firstReceipt);
        assert.equal(plentyReceipt.plentyOrderId, native.id);
        assert.equal((await review()).reviewId, preview.reviewId);

        const unknown = '4'.repeat(32);
        const job = { id: '5'.repeat(64), connectionKey, status: 'running', action: 'preview', scope: { ...state },
            salesChannelId: channelId, orderIds: [id, unknown] };
        let renewals = 0;
        let refuseLease = false;
        let terminal;
        let workerKey;
        const queueRequest = async (path, body) => {
            if (path.endsWith('/claim')) {
                workerKey = body.workerKey;
                return { job };
            }
            if (path.endsWith('/renew')) {
                assert.deepEqual(body, { jobId: job.id, workerKey });
                if (refuseLease) throw new Error('order_legacy_connection_changed');
                renewals++;
                return { job };
            }
            if (path.endsWith('/finish')) {
                assert.equal(body.jobId, job.id);
                assert.equal(body.workerKey, workerKey);
                terminal = body;
                const status = body.error ? 'failed' : job.action === 'preview' ? 'reviewed'
                    : body.entries.some(row => row.status === 'blocked') ? 'partial' : 'applied';
                return { job: { ...job, status, error: body.error ?? null } };
            }
            assert.equal(body.stateVersion, state.stateVersion);
            assert.equal(renewals, 2);
            return request(path, body);
        };
        const work = () => workLegacyOrders(connectionKey, queueRequest, request, environment);
        assert.equal((await work()).status, 'reviewed');
        assert.deepEqual(terminal.entries.map(row => row.status), ['already_referenced', 'blocked']);
        job.preview = terminal.entries;
        job.action = 'apply';
        job.selectedIds = [id];
        const initialWrites = shopWrites;
        refuseLease = true;
        assert.equal((await work()).status, 'partial');
        assert.equal(terminal.entries[0].issue, 'order_legacy_connection_changed');
        assert.equal(shopWrites, initialWrites);
        refuseLease = false;
        assert.equal((await work()).status, 'applied');
        assert.equal(terminal.entries[0].status, 'migrated');
        assert.equal(shopWrites, initialWrites + 1);
        assert.equal(renewals, 2);
        state.stateVersion = '6'.repeat(64);
        assert.equal((await work()).error, 'order_legacy_connection_changed');
        assert.equal(shopWrites, initialWrites + 1);

        state.status = 'active';
        await assert.rejects(() => review(preview.reviewId), /order_legacy_pause_required/);

        const feedbackJob = { shopwareOrderId: id, salesChannelId: channelId, plentyOrderId: native.id, sourceOrderId: native.id };
        const fetchNative = async () => native;
        const companion = new ShopwareAdmin(environment.SHOPWARE_CONNECTOR_URL, 'test');
        assert.equal((await readFeedbackOrders(feedbackJob, assignment, config, fetchNative, [1], 'test', [], companion)).sale, native);
        await assert.rejects(() => readFeedbackOrders(feedbackJob, assignment, config, fetchNative, [1], 'test', [], {
            orderShipmentReference: async () => ({ ...shopReceipt, legacyExternalOrderId: 'other' }),
        }), /test_source_unverified/);
    } finally {
        globalThis.fetch = originalFetch;
    }
});

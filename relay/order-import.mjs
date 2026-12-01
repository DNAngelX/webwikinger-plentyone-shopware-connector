// SPDX-License-Identifier: GPL-3.0-only

import { OrderJournal } from './order-journal.mjs';
import { planLateOrderPayment, planOrder, shopwareOrderId } from './order-plan.mjs';
import { writeOrder } from './order-write.mjs';
import { assertNoLegacyOrder } from './legacy-orders.mjs';
import { syncLateOrderPayment, syncOrderCaptures } from './order-payment.mjs';
import { prepareOrderRefunds } from './order-refund.mjs';
import { applyOrderShipment } from './order-shipment.mjs';
import { applyOrderStatus } from './order-status.mjs';
import { applyOrderDocument } from './order-document.mjs';
import { syncOrderAddresses } from './order-address-change.mjs';
import { syncOrderPaymentMethod } from './order-payment-method.mjs';
import { syncOrderCancellation } from './order-cancellation.mjs';
import { orderBackendSystemId } from './order-backend-link.mjs';
import { sendAmazonPayReference } from './amazon-pay-reference.mjs';
import { feedbackPage } from './order-feedback-source.mjs';
import { plentyAccessToken } from './plenty-session.mjs';
import { ShopwareAdmin, shopwareOrigin, shopwareAccessToken, assertShopwareInstallation } from './shopware.mjs';
import { automationGuard } from './automation-guard.mjs';
import { productMappingLookup } from './product-mappings.mjs';

const revisionPattern = /^[a-f0-9]{64}$/;
const connectionPattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;
const prefix = 'webwikinger-shopware/v1/';

function safeError(error) {
    return error instanceof Error && /^[a-zA-Z0-9_:.]{1,140}$/.test(error.message)
        ? error.message : 'order_import_failed';
}

let journal;
try {
    const [selection, channel, option, ...extra] = process.argv.slice(2);
    const byConnection = selection?.startsWith('--connection=');
    const key = byConnection ? selection.slice('--connection='.length) : null;
    const apply = option === '--apply';
    if (!(byConnection ? connectionPattern.test(key) : revisionPattern.test(selection ?? ''))
        || !shopwareOrderId.test(channel ?? '') || (option !== undefined && !apply) || extra.length > 0) {
        throw new Error('usage_order_import_requires_revision_or_connection_and_channel');
    }

    const origin = new URL(process.env.PLENTY_CONNECTOR_URL ?? '');
    if (origin.protocol !== 'https:' || origin.username || origin.password || origin.hash || origin.search
        || origin.pathname !== '/') throw new Error('invalid_plenty_configuration');
    const token = await plentyAccessToken(origin);
    const request = async (path, body, method = body === undefined ? 'GET' : 'POST', responseType = 'json') => {
        const headers = { Accept: 'application/json', Authorization: 'Bearer ' + token };
        if (body !== undefined) headers['Content-Type'] = 'application/json';
        const response = await fetch(new URL('/rest/' + path, origin), {
            headers, redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(20000),
            method, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
        if (!response.ok) {
            const failure = path.endsWith('/content') ? (await response.json().catch(() => null))?.error : null;
            throw new Error(/^document_[a-z_]{1,60}$/.test(failure ?? '') ? failure : 'plenty_http_' + response.status);
        }
        if (responseType === 'status') {
            await response.body?.cancel();
            return true;
        }
        return response.json();
    };

    const state = connection => request(prefix + 'connections/' + encodeURIComponent(connection) + '/state');
    const current = byConnection ? await state(key) : null;
    if (current !== null && current.status !== 'active') {
        console.log(JSON.stringify({ connectionKey: key, channel, state: current.status, applied: false }));
    } else {
        const revision = byConnection ? current.revision : selection;
        if (!revisionPattern.test(revision)) throw new Error('order_revision_invalid');
        const draft = await request(prefix + 'setup/drafts/' + revision);
        const config = draft.configuration;
        const assignment = config?.channelAssignments?.find(row => row.shopwareSalesChannelId === channel);
        if (draft.revision !== revision || (byConnection && config?.connectionKey !== key)
            || config?.jobs?.orders !== true || !assignment) throw new Error('order_channel_not_configured');
        const lookupMapping = productMappingLookup(request, revision, config.productMappingSetId);
        const lookupCopy = productMappingLookup(request, revision, config.productCopyMappingSetId, 'copy');
        const beforeWrite = automationGuard(request, prefix, config.connectionKey, revision, 'orders') ?? (async () => {
            const active = await state(config.connectionKey);
            if (active.status !== 'active' || active.revision !== revision) throw new Error('order_revision_not_active');
        });
        if (apply) {
            await beforeWrite();
            journal = new OrderJournal(process.env.PLENTY_ORDER_JOURNAL);
        }

        const options = { allowPrivateHttp: config.transport === 'lanRelay' };
        const target = shopwareOrigin(process.env.SHOPWARE_CONNECTOR_URL, options);
        if (config.shopwareUrl === null
            ? process.env.SHOPWARE_CONNECTOR_CONNECTION_KEY !== config.connectionKey
            : config.shopwareUrl !== target) throw new Error('unexpected_shopware_target');
        const shop = new ShopwareAdmin(target, await shopwareAccessToken(target, process.env, options), options);
        if (apply) {
            const bound = await state(config.connectionKey);
            await assertShopwareInstallation(shop, bound.targetIdentity);
        }
        const opted = config.mappings.payment.filter(mapping => mapping.importPaid === true);
        const captures = opted.filter(mapping => mapping.importCaptures === true);
        const refunds = captures.filter(mapping => mapping.importRefunds === true);
        const aggregatePayments = opted.filter(mapping => mapping.importCaptures !== true);
        const capabilities = opted.length ? await shop.orderPaymentCapabilities() : {};
        if (captures.length && !capabilities.captures) throw new Error('shopware_capture_queue_unavailable');
        if (refunds.length && !capabilities.refunds) throw new Error('shopware_refund_queue_unavailable');
        const orderChanges = [
            { enabled: config.importOrderAddressChanges, kind: 'address', supported: () => shop.supportsOrderAddressChanges(),
                unavailable: 'shopware_address_change_queue_unavailable', pending: cursor => shop.pendingOrderAddressChanges(channel, 25, cursor),
                process: syncOrderAddresses, confirm: entry => shop.confirmOrderAddressChange(entry, channel) },
            { enabled: config.importOrderPaymentMethodChanges, kind: 'paymentMethod', supported: () => shop.supportsOrderPaymentMethodChanges(),
                unavailable: 'shopware_payment_method_change_queue_unavailable', pending: cursor => shop.pendingOrderPaymentMethodChanges(channel, 25, cursor),
                process: syncOrderPaymentMethod, confirm: entry => shop.confirmOrderPaymentMethodChange(entry, channel) },
            { enabled: config.orderCancellationImport, kind: 'orderCancellation', supported: () => shop.supportsOrderCancellations(),
                unavailable: 'shopware_order_cancellation_queue_unavailable', pending: cursor => shop.pendingOrderCancellations(channel, 25, cursor),
                process: syncOrderCancellation, confirm: entry => shop.confirmOrderCancellation(entry, channel) },
        ].filter(mode => mode.enabled);
        for (const mode of orderChanges) {
            if (!await mode.supported()) throw new Error(mode.unavailable);
        }
        const entries = [];
        let backendSystem;
        let queue;
        let cursor = null;
        do {
            queue = await shop.pendingOrders(channel, 25, cursor);
            for (const { orderId } of queue.entries) {
                try {
                    if (apply) await beforeWrite();
                    const source = await shop.orderTransferMetadata(orderId, true);
                    const checkLegacy = async () => {
                        const [legacy] = await Promise.all([
                            shop.legacyOrderReference(orderId, true), assertNoLegacyOrder(source, assignment, config.plentyClientId, request),
                        ]);
                        if (legacy !== null) throw new Error('order_legacy_reference_requires_review');
                    };
                    await checkLegacy();
                    const plan = await planOrder(source, assignment, config, request, lookupMapping, lookupCopy);
                    if (!apply) {
                        entries.push({ orderId, status: 'ready', itemCount: plan.order.orderItems.length,
                            ...(plan.payment || plan.captures ? { paymentPlanned: true } : {}) });
                        continue;
                    }

                    const beforePaymentWrite = async () => {
                        await beforeWrite();
                        const latest = await shop.orderTransferMetadata(orderId, true);
                        const transaction = latest.transactions?.find(row => row.id === plan.payment.shopwareTransactionId);
                        if (latest.salesChannelId !== channel || latest.stateMachineState?.technicalName !== 'open'
                            || latest.transactions?.length !== 1 || (latest.primaryOrderTransactionId && latest.primaryOrderTransactionId !== transaction?.id)
                            || latest.currency?.isoCode !== plan.payment.currency || latest.amountTotal !== source.amountTotal
                            || transaction?.paymentMethodId !== source.transactions[0].paymentMethodId
                            || transaction?.amount?.totalPrice !== source.transactions[0].amount?.totalPrice
                            || transaction?.stateMachineState?.technicalName !== 'paid') throw new Error('order_payment_source_changed');
                        if (plan.payment.providerReference && JSON.stringify(planLateOrderPayment(latest,
                            { orderId, transactionId: plan.payment.shopwareTransactionId }, assignment, config)) !== JSON.stringify(plan.payment)) {
                            throw new Error('order_payment_source_changed');
                        }
                    };
                    backendSystem ??= orderBackendSystemId(shop, request);
                    const plentySystemId = await backendSystem;
                    const plentyOrderId = await writeOrder(plan, origin.origin, journal, request, beforeWrite, beforePaymentWrite, checkLegacy);
                    await (plan.payment ? beforePaymentWrite : beforeWrite)();
                    await shop.confirmTransferredOrder(orderId, plentyOrderId, channel, plentySystemId);
                    entries.push({ orderId, status: 'confirmed', plentyOrderId });
                } catch (error) {
                    entries.push({ orderId, status: 'blocked', issue: safeError(error) });
                }
            }
            cursor = queue.nextCursor;
        } while (queue.enabled && cursor !== null);
        if (queue.enabled && opted.length) {
            const processed = new Set(entries.map(row => row.orderId));
            const paymentContext = { instance: origin.origin, journal, request, beforeWrite,
                readSource: id => shop.orderPaymentMetadata(id) };
            const queues = [
                { kind: 'payment', enabled: capabilities.payments, mappings: aggregatePayments,
                    pending: (...args) => shop.pendingOrderPayments(...args),
                    transfer: async entry => {
                        const orderId = await syncLateOrderPayment(entry, assignment, config, paymentContext);
                        if (apply) await shop.confirmTransferredPayment(entry.orderId, entry.transactionId, orderId);
                        return { plentyOrderId: orderId };
                    } },
                { kind: 'captures', enabled: capabilities.captures, mappings: captures,
                    pending: (...args) => shop.pendingOrderCaptures(...args),
                    transfer: async entry => {
                        const { orderId, captureIds } = await syncOrderCaptures(entry, assignment, config, paymentContext);
                        if (apply) {
                            for (const captureId of captureIds) {
                                await beforeWrite();
                                await shop.confirmTransferredCapture(entry.orderId, captureId, orderId);
                            }
                        }
                        return { plentyOrderId: orderId };
                    } },
                { kind: 'refunds', enabled: capabilities.refunds, mappings: refunds,
                    pending: (...args) => shop.pendingOrderRefunds(...args),
                    transfer: async entry => {
                        const prepared = await prepareOrderRefunds(entry, assignment, config, paymentContext);
                        const receipts = [];
                        for (const refund of prepared.refunds) {
                            try {
                                const creditNoteId = await prepared.sync(refund);
                                if (apply) await shop.confirmTransferredRefund(entry.orderId, refund.id, prepared.orderId, creditNoteId);
                                receipts.push({ refundId: refund.id, creditNoteId, status: apply ? 'confirmed' : 'ready' });
                            } catch (error) {
                                receipts.push({ refundId: refund.id, status: 'blocked', issue: safeError(error) });
                            }
                        }
                        return { plentyOrderId: prepared.orderId, refunds: receipts };
                    } },
            ];
            for (const mode of queues.filter(row => row.enabled)) {
                const paymentMethods = [...new Set(mode.mappings.map(mapping => mapping.shopwareId))];
                for (let offset = 0; offset < paymentMethods.length; offset += 100) {
                    const methods = paymentMethods.slice(offset, offset + 100);
                    let paymentCursor = null;
                    let payments;
                    do {
                        payments = await mode.pending(channel, methods, 25, paymentCursor);
                        for (const entry of payments.entries) {
                            if (processed.has(entry.orderId)) continue;
                            processed.add(entry.orderId);
                            try {
                                const result = await mode.transfer(entry);
                                const blocked = result.refunds?.find(refund => refund.status === 'blocked');
                                entries.push({ orderId: entry.orderId, kind: mode.kind, ...result,
                                    ...(blocked ? { status: 'blocked', issue: blocked.issue === 'order_refund_credit_note_missing'
                                        ? blocked.issue + ':' + blocked.refundId : blocked.issue } : { status: apply ? 'confirmed' : 'ready' }) });
                            } catch (error) {
                                entries.push({ orderId: entry.orderId, kind: mode.kind, status: 'blocked', issue: safeError(error) });
                            }
                        }
                        paymentCursor = payments.nextCursor;
                    } while (payments.enabled && paymentCursor !== null);
                }
            }
        }
        for (const mode of queue.enabled ? orderChanges : []) {
            let changeCursor = null;
            let changes;
            do {
                changes = await mode.pending(changeCursor);
                for (const entry of changes.entries) {
                    const prior = entries.find(row => row.orderId === entry.orderId);
                    try {
                        const { superseded = false } = await mode.process(entry.orderId, assignment, config, { apply, shop, request, journal, beforeWrite,
                            instance: origin.origin, expectedOrderId: entry.plentyOrderId, sourceVersion: entry.sourceVersion });
                        if (apply) {
                            await beforeWrite();
                            await mode.confirm(entry);
                        }
                        if (!prior) entries.push({ orderId: entry.orderId, kind: mode.kind, status: apply ? 'confirmed' : 'ready',
                            ...(apply && superseded ? { superseded } : {}) });
                        else if (!superseded) delete prior.superseded;
                    } catch (error) {
                        const blocked = { kind: mode.kind, status: 'blocked', issue: safeError(error) };
                        if (!prior) entries.push({ orderId: entry.orderId, ...blocked });
                        else if (prior.status !== 'blocked') {
                            delete prior.superseded;
                            Object.assign(prior, blocked);
                        }
                    }
                }
                changeCursor = changes.nextCursor;
            } while (changes.enabled && changeCursor !== null);
        }
        const feedback = [
            { queue: 'order-status-updates', kind: 'orderStatus', enabled: Object.keys(config.orderStatusExports ?? {}).length > 0
                || config.mappings.payment.some(mapping => mapping.exportPaymentStatus === true) || config.exportAmazonPayReference === true,
                process: (entry, ...args) => entry.action === 'amazonPayReference' ? sendAmazonPayReference(entry, ...args) : applyOrderStatus(entry, ...args),
                confirmationError: 'order_status_confirmation_mismatch' },
            { queue: 'shipments', kind: 'shipment', enabled: config.exportShipments === true,
                process: applyOrderShipment, confirmationError: 'shipment_confirmation_mismatch' },
            { queue: 'order-documents', kind: 'document', enabled: config.orderDocumentExports?.length > 0,
                process: applyOrderDocument, confirmationError: 'document_confirmation_mismatch' },
        ];
        for (const mode of feedback.filter(row => row.enabled)) {
            let feedbackCursor = null;
            let updates;
            do {
                updates = await feedbackPage(request, config.connectionKey, channel, feedbackCursor, mode.queue);
                for (const entry of updates.entries) {
                    let status = apply ? 'confirmed' : 'ready';
                    let issue = null;
                    let superseded = false;
                    try {
                        ({ superseded = false } = await mode.process(entry, assignment, config,
                            { apply, beforeWrite, request, shop, journal, instance: origin.origin }));
                        if (apply) {
                            await beforeWrite();
                            const path = prefix + 'connections/' + encodeURIComponent(config.connectionKey) + '/' + mode.queue + '/' + entry.id + '/confirm';
                            const confirmed = await request(path, { revision });
                            if (confirmed?.id !== entry.id || !confirmed.confirmedAt) throw new Error(mode.confirmationError);
                        }
                    } catch (error) {
                        status = 'blocked';
                        issue = safeError(error);
                    }
                    const prior = entries.find(row => row.orderId === entry.shopwareOrderId);
                    if (prior) {
                        if (!superseded || status === 'blocked') delete prior.superseded;
                        if (status === 'blocked' && prior.status !== 'blocked') Object.assign(prior, { status, issue });
                    } else entries.push({ orderId: entry.shopwareOrderId, kind: mode.kind, status,
                        ...(superseded ? { superseded } : {}), ...(issue ? { issue } : {}) });
                }
                feedbackCursor = updates.nextCursor;
            } while (feedbackCursor !== null);
        }
        console.log(JSON.stringify({ connectionKey: config.connectionKey, revision, channel,
            applied: apply && (queue.enabled || entries.length > 0), entries }));
        if (entries.some(row => row.status === 'blocked')) process.exitCode = 1;
    }
} catch (error) {
    process.stderr.write(safeError(error) + '\n');
    process.exitCode = 1;
} finally {
    journal?.close();
}

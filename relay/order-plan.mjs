// SPDX-License-Identifier: GPL-3.0-only

import { createHash } from 'node:crypto';
import { providerPaymentReference } from './order-payment-reference.mjs';

export const shopwareOrderId = /^[a-f0-9]{32}$/;
const positiveInt = value => Number.isSafeInteger(value) && value > 0;
const money = value => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1e9;
export const cents = value => Math.sign(value) * Math.round(Math.abs(value) * 100);
const couponTypes = new Set(['promotion', 'easy-coupon']);
const paymentStates = new Set(['open', 'paid']);
const capturedStates = new Set(['paid_partially', 'paid']);
const refundedStates = new Set(['refunded_partially', 'refunded']);

function mapTarget(rows, target) {
    const matches = rows.filter(row => row.shopwareId === target);
    return matches.length === 1 && /^[1-9][0-9]{0,15}$/.test(matches[0].plentyId)
        && positiveInt(Number(matches[0].plentyId)) ? matches[0].plentyId : null;
}

function primary(rows, id) {
    if (!Array.isArray(rows) || rows.length === 0) return null;
    return id ? rows.find(row => row.id === id) ?? null : rows.length === 1 ? rows[0] : null;
}

export function inspectOrder(order, assignment, configuration) {
    if (order.salesChannelId !== assignment.shopwareSalesChannelId) throw new Error('queued_order_channel_mismatch');
    const issues = [];
    const transaction = primary(order.transactions, order.primaryOrderTransactionId);
    const delivery = primary(order.deliveries, order.primaryOrderDeliveryId);
    const paymentId = mapTarget(configuration.mappings.payment, transaction?.paymentMethodId);
    const shippingId = mapTarget(configuration.mappings.shipping, delivery?.shippingMethodId);
    if (!paymentId) issues.push('payment_mapping_missing_or_ambiguous');
    if (!shippingId) issues.push('shipping_mapping_missing_or_ambiguous');
    if (!shopwareOrderId.test(order.billingAddressId ?? '')) issues.push('billing_address_missing');
    if (!shopwareOrderId.test(delivery?.shippingOrderAddressId ?? '')) issues.push('shipping_address_missing');
    if (!shopwareOrderId.test(order.currencyId ?? '')) issues.push('currency_missing');
    const lines = Array.isArray(order.lineItems) ? order.lineItems : [];
    if (!lines.some(line => line.type === 'product')) issues.push('order_items_missing');
    if (lines.length > 250) issues.push('order_items_limit_exceeded');
    if (lines.some(line => (line.type !== 'product' && !couponTypes.has(line.type)) || line.parentId != null)) {
        issues.push('order_has_special_line_items');
    }
    if (lines.some(line => !shopwareOrderId.test(line.id ?? '')) || new Set(lines.map(line => line.id)).size !== lines.length) {
        issues.push('order_item_id_invalid');
    }
    if (lines.some(line => line.type === 'product' && (!shopwareOrderId.test(line.productId ?? '') || !positiveInt(line.quantity)))) {
        issues.push('product_line_invalid');
    }
    if (lines.some(line => couponTypes.has(line.type) && !positiveInt(line.quantity))) issues.push('order_coupon_invalid');

    return { paymentId, shippingId, itemCount: lines.length, issues };
}

export function restRows(result) {
    if (Array.isArray(result)) return result;
    if (!Array.isArray(result?.entries) || result.isLastPage === false) throw new Error('plenty_lookup_incomplete');
    return result.entries;
}

function requiredText(value, length, error) {
    if (typeof value !== 'string' || value.trim() === '' || value.length > length || /[\u0000-\u001f]/.test(value)) {
        throw new Error(error);
    }
    return value;
}

export function addressPlan(address, id, countries, email, externalId) {
    if (address?.id !== id) throw new Error('order_address_mismatch');
    const matching = countries.filter(country => country.isoCode2 === address.country?.iso);
    if (matching.length !== 1 || !positiveInt(matching[0].id) || Number(matching[0].isCountryStateMandatory) === 1) {
        throw new Error('order_address_country_unavailable');
    }
    const options = [{ typeId: 2, value: externalId }];
    if (email) options.push({ typeId: 5, value: email });
    if (address.phoneNumber) options.push({ typeId: 4, value: requiredText(address.phoneNumber, 100, 'order_address_invalid') });
    return {
        externalId,
        payload: {
            countryId: matching[0].id,
            name1: address.company ? requiredText(address.company, 128, 'order_address_invalid') : '',
            name2: requiredText(address.firstName, 128, 'order_address_invalid'),
            name3: requiredText(address.lastName, 128, 'order_address_invalid'),
            address1: requiredText(address.street, 128, 'order_address_invalid'),
            address3: address.additionalAddressLine1 ? requiredText(address.additionalAddressLine1, 128, 'order_address_invalid') : '',
            address4: address.additionalAddressLine2 ? requiredText(address.additionalAddressLine2, 128, 'order_address_invalid') : '',
            postalCode: address.zipcode ? requiredText(address.zipcode, 32, 'order_address_invalid') : '',
            town: requiredText(address.city, 128, 'order_address_invalid'),
            options,
        },
    };
}

export function orderContactReference(customer, clientId, salesChannelId) {
    const customerKey = requiredText(customer.customerId ?? customer.id, 80, 'order_customer_invalid');
    return 'ww-sw-' + createHash('sha256').update(clientId + ':' + salesChannelId + ':' + customerKey).digest('hex').slice(0, 32);
}

function resolveVat(rows, timestamp) {
    const applicable = rows.filter(row => positiveInt(row.id) && !row.isRestrictedToDigitalItems
        && !Number.isNaN(Date.parse(row.startedAt)) && Date.parse(row.startedAt) <= timestamp
        && (!row.invalidFrom || Date.parse(row.invalidFrom) > timestamp));
    applicable.sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt));
    if (!applicable.length || (applicable[1] && Date.parse(applicable[0].startedAt) === Date.parse(applicable[1].startedAt))) {
        throw new Error('order_vat_configuration_ambiguous');
    }
    return applicable[0];
}

function pricePlan(price, quantity, settings, vat, { vatFieldHint = null, direction = 1 } = {}) {
    const signedMoney = value => typeof value === 'number' && money(direction * value);
    if (!price || price.quantity !== quantity || !signedMoney(price.unitPrice) || !signedMoney(price.totalPrice)
        || cents(price.unitPrice * quantity) !== cents(price.totalPrice)
        || !Array.isArray(price.calculatedTaxes) || price.calculatedTaxes.length !== 1) {
        throw new Error('order_price_or_tax_unsupported');
    }
    const { taxRate, tax } = price.calculatedTaxes[0];
    if (!signedMoney(tax) || !money(taxRate) || taxRate > 100 || Math.abs(tax) > Math.abs(price.totalPrice)) {
        throw new Error('order_price_or_tax_unsupported');
    }
    const net = price.unitPrice / (1 + taxRate / 100);
    if (Math.abs(cents((price.unitPrice - net) * quantity) - cents(tax)) > 1) {
        throw new Error('order_tax_total_mismatch');
    }
    const rates = vat.vatRates?.filter(rate => rate.vatRate != null && Number(rate.vatRate) === taxRate && Number.isSafeInteger(rate.id)
        && rate.id >= 0 && rate.id <= 5) ?? [];
    const chosen = rates.length === 1 ? rates[0] : rates.find(rate => rate.id === vatFieldHint);
    if (!chosen) throw new Error('order_vat_rate_unmapped');
    return {
        countryVatId: vat.id,
        vatField: chosen.id,
        vatRate: taxRate,
        amounts: [{ currency: settings.currency, isSystemCurrency: true,
            exchangeRate: 1, priceOriginalGross: price.unitPrice }],
    };
}

async function variationFor(line, configuration, read, lookupMapping, lookupCopy) {
    const [mainOverride, copyOverride] = await Promise.all([
        lookupMapping ? lookupMapping('shopwareId', line.productId) : configuration.productOverrides?.find(row => row.shopwareId === line.productId),
        lookupCopy?.('shopwareId', line.productId),
    ]);
    if (mainOverride && copyOverride) throw new Error('order_variation_missing_or_ambiguous');
    const override = mainOverride ?? copyOverride;
    const number = requiredText(line.payload?.productNumber, 64, 'order_product_number_missing');
    const filter = override ? { id: String(override.variationId) } : { numberExact: number };
    const query = new URLSearchParams({ ...filter, plentyId: String(configuration.plentyClientId), itemsPerPage: '2' });
    const rows = restRows(await read('items/variations?' + query));
    const matching = rows.filter(row => positiveInt(row.id) && (override ? row.id === override.variationId : row.number === number));
    if (matching.length !== 1) throw new Error('order_variation_missing_or_ambiguous');
    if (!override) {
        const [main, copy] = await Promise.all([
            lookupMapping ? lookupMapping('variationId', matching[0].id) : configuration.productOverrides?.find(row => row.variationId === matching[0].id),
            lookupCopy?.('variationId', matching[0].id),
        ]);
        if ((main || copy) && main?.shopwareId !== line.productId && copy?.shopwareId !== line.productId) {
            throw new Error('order_variation_missing_or_ambiguous');
        }
    }
    return matching[0];
}

function planPayment(order, transaction, assignment, configuration, paymentId, gross) {
    if (transaction.stateMachineState.technicalName !== 'paid') return null;
    const mapping = configuration.mappings.payment.find(row => row.plentyId === paymentId && row.shopwareId === transaction.paymentMethodId);
    if (mapping?.importPaid !== true) throw new Error('order_paid_mapping_disabled');
    if (!shopwareOrderId.test(transaction.id ?? '') || order.transactions.length !== 1) {
        throw new Error('order_payment_transactions_unsupported');
    }
    if (!money(transaction.amount?.totalPrice) || gross <= 0 || Math.abs(transaction.amount.totalPrice * 100 - gross) > 0.0001) {
        throw new Error('order_payment_amount_mismatch');
    }
    if (transaction.captures?.length) {
        const { captures } = inspectPaymentCaptures(order);
        if (captures.some(capture => capture.refunds.length)) throw new Error('order_captured_payment_has_refunds');
        if (captures.reduce((sum, capture) => sum + capture.amount, 0) !== gross) throw new Error('order_capture_amount_mismatch');
    }
    const reference = 'ww-sw-pay-' + createHash('sha256')
        .update([configuration.plentyClientId, assignment.shopwareSalesChannelId, order.id, transaction.id].join(':')).digest('hex').slice(0, 40);
    const providerReference = providerPaymentReference(order, transaction, mapping.providerReferenceType);
    return { reference, shopwareTransactionId: transaction.id, methodId: Number(paymentId), currency: configuration.orderImport.currency,
        gross, ...(providerReference ? { providerReference } : {}) };
}

function exactMinor(value) {
    if (!money(value) || Math.abs(value * 100 - cents(value)) > 0.0001) throw new Error('order_payment_amount_mismatch');
    return cents(value);
}

export function inspectPaymentCaptures(order) {
    if (order.transactions?.length !== 1) throw new Error('order_payment_transactions_unsupported');
    const transaction = primary(order.transactions, order.primaryOrderTransactionId);
    const records = transaction?.captures;
    if (!shopwareOrderId.test(transaction?.id ?? '') || !Array.isArray(records) || records.length > 100) {
        throw new Error('order_capture_history_incomplete');
    }
    const ids = new Set();
    const captures = [];
    for (const record of records) {
        if (!shopwareOrderId.test(record.id ?? '') || ids.has(record.id)) throw new Error('order_capture_history_incomplete');
        ids.add(record.id);
        const state = record.stateMachineState?.technicalName;
        if (state === 'pending' || state === 'failed') continue;
        if (state !== 'completed' || !Array.isArray(record.refunds) || record.refunds.length > 100) {
            throw new Error('order_capture_history_incomplete');
        }
        const amount = exactMinor(record.amount?.totalPrice);
        if (amount <= 0) throw new Error('order_payment_amount_mismatch');
        const refunds = [];
        for (const refund of record.refunds) {
            if (!shopwareOrderId.test(refund.id ?? '') || ids.has(refund.id)) throw new Error('order_capture_history_incomplete');
            ids.add(refund.id);
            const refundState = refund.stateMachineState?.technicalName;
            if (!['open', 'in_progress', 'cancelled', 'failed', 'completed'].includes(refundState)) {
                throw new Error('order_capture_history_incomplete');
            }
            if (refundState !== 'completed') continue;
            const refunded = exactMinor(refund.amount?.totalPrice);
            if (refunded <= 0) throw new Error('order_payment_amount_mismatch');
            refunds.push({ id: refund.id, amount: refunded });
        }
        if (refunds.reduce((sum, refund) => sum + refund.amount, 0) > amount) throw new Error('order_payment_amount_mismatch');
        captures.push({ id: record.id, amount, refunds: refunds.sort((a, b) => a.id.localeCompare(b.id)) });
    }
    return { transactionId: transaction.id, state: transaction.stateMachineState?.technicalName,
        currency: order.currency?.isoCode, total: exactMinor(order.amountTotal), captures: captures.sort((a, b) => a.id.localeCompare(b.id)) };
}

export function planOrderCaptures(order, expected, assignment, configuration) {
    if (order.id !== expected.orderId || !shopwareOrderId.test(order.id ?? '') || order.salesChannelId !== assignment.shopwareSalesChannelId) {
        throw new Error('queued_order_channel_mismatch');
    }
    const ledger = inspectPaymentCaptures(order);
    const transaction = order.transactions[0];
    const refunded = ledger.captures.flatMap(capture => capture.refunds).reduce((sum, refund) => sum + refund.amount, 0);
    const orderState = order.stateMachineState?.technicalName;
    if (ledger.transactionId !== expected.transactionId || (!capturedStates.has(ledger.state) && !refundedStates.has(ledger.state))
        || (!['open', 'in_progress', 'completed'].includes(orderState) && !(orderState === 'cancelled' && refunded))) {
        throw new Error('order_payment_source_changed');
    }
    if (!configuration.orderImport || ledger.currency !== configuration.orderImport.currency || order.currencyFactor !== 1
        || order.currency?.totalRounding?.decimals !== 2) throw new Error('order_currency_or_tax_mode_unsupported');
    const paymentId = mapTarget(configuration.mappings.payment, transaction.paymentMethodId);
    if (!paymentId) throw new Error('payment_mapping_missing_or_ambiguous');
    const mapping = configuration.mappings.payment.find(row => row.plentyId === paymentId && row.shopwareId === transaction.paymentMethodId);
    if (mapping?.importCaptures !== true) throw new Error('order_capture_mapping_disabled');
    if ((refunded || refundedStates.has(ledger.state)) && mapping.importRefunds !== true) throw new Error('order_captured_payment_has_refunds');
    const paid = ledger.captures.reduce((sum, capture) => sum + capture.amount, 0);
    if (!paid || paid > ledger.total || exactMinor(transaction.amount?.totalPrice) !== ledger.total
        || (ledger.state === 'paid' && paid !== ledger.total) || (ledger.state === 'paid_partially' && paid === ledger.total)
        || (ledger.state === 'refunded' && refunded !== paid) || (ledger.state === 'refunded_partially' && (!refunded || refunded >= paid))) {
        throw new Error('order_capture_amount_mismatch');
    }
    const scope = [configuration.plentyClientId, assignment.shopwareSalesChannelId, order.id, ledger.transactionId].join(':');
    const reference = value => createHash('sha256').update(value).digest('hex').slice(0, 40);
    const common = { methodId: Number(paymentId), currency: ledger.currency };
    const providerReference = providerPaymentReference(order, transaction, mapping.providerReferenceType);
    return { ...common, gross: ledger.total, paid, originalReference: 'ww-sw-pay-' + reference(scope),
        payments: ledger.captures.map(({ id, amount }) => ({ ...common, id, gross: amount, reference: 'ww-sw-cap-' + reference(scope + ':' + id),
            ...(providerReference ? { providerReference } : {}) })),
        ...(refunded ? { refunds: ledger.captures.flatMap(capture => capture.refunds.map(refund => ({ ...common, id: refund.id,
            captureId: capture.id, gross: refund.amount, type: 'debit', reference: 'ww-sw-refund-' + refund.id }))) } : {}) };
}

export function planLateOrderPayment(order, expected, assignment, configuration) {
    if (order.id !== expected.orderId || !shopwareOrderId.test(order.id ?? '') || order.salesChannelId !== assignment.shopwareSalesChannelId) {
        throw new Error('queued_order_channel_mismatch');
    }
    if (order.transactions?.length !== 1) throw new Error('order_payment_transactions_unsupported');
    const transaction = primary(order.transactions, order.primaryOrderTransactionId);
    if (transaction?.id !== expected.transactionId || transaction?.stateMachineState?.technicalName !== 'paid'
        || !['open', 'in_progress', 'completed'].includes(order.stateMachineState?.technicalName)) {
        throw new Error('order_payment_source_changed');
    }
    const paymentId = mapTarget(configuration.mappings.payment, transaction.paymentMethodId);
    if (!paymentId) throw new Error('payment_mapping_missing_or_ambiguous');
    if (!configuration.orderImport || order.currency?.isoCode !== configuration.orderImport.currency || order.currencyFactor !== 1
        || order.currency?.totalRounding?.decimals !== 2 || !money(order.amountTotal)) {
        throw new Error('order_currency_or_tax_mode_unsupported');
    }
    const gross = cents(order.amountTotal);
    if (Math.abs(order.amountTotal * 100 - gross) > 0.0001) throw new Error('order_payment_amount_mismatch');
    return planPayment(order, transaction, assignment, configuration, paymentId, gross);
}

export async function planOrder(order, assignment, configuration, read, lookupMapping = null, lookupCopy = null) {
    if (configuration.productMappingSetId && !lookupMapping) throw new Error('order_product_mapping_set_unavailable');
    if (configuration.productCopyMappingSetId && !lookupCopy) throw new Error('order_product_mapping_set_unavailable');
    const summary = inspectOrder(order, assignment, configuration);
    if (summary.issues.length) throw new Error(summary.issues[0]);
    if (!shopwareOrderId.test(order.id ?? '') || order.deliveries.length !== 1) throw new Error('order_split_delivery_unsupported');
    const transaction = primary(order.transactions, order.primaryOrderTransactionId);
    const paymentMapping = configuration.mappings.payment.find(row => row.plentyId === summary.paymentId);
    const captureMode = paymentMapping?.importCaptures === true && capturedStates.has(transaction?.stateMachineState?.technicalName);
    if (order.stateMachineState?.technicalName !== 'open' || (!captureMode && !paymentStates.has(transaction?.stateMachineState?.technicalName))) {
        throw new Error('order_or_payment_state_unsupported');
    }
    const settings = configuration.orderImport;
    if (!settings || !positiveInt(settings.locationId) || !positiveInt(settings.warehouseId)
        || typeof settings.statusId !== 'number' || !(settings.statusId > 0)) throw new Error('order_import_settings_required');
    if (order.currency?.isoCode !== settings.currency || order.currencyFactor !== 1 || order.taxStatus !== 'gross'
        || order.currency?.itemRounding?.decimals !== 2 || order.currency?.totalRounding?.decimals !== 2) {
        throw new Error('order_currency_or_tax_mode_unsupported');
    }
    const orderedAt = Date.parse(order.orderDateTime);
    if (!Number.isFinite(orderedAt)) throw new Error('order_date_invalid');
    const customer = order.orderCustomer;
    const email = requiredText(customer?.email, 254, 'order_customer_invalid');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || customer.vatIds?.length) throw new Error('order_customer_tax_data_unsupported');
    const [countries, locations] = await Promise.all([
        read('orders/shipping/countries'), read('accounting/stores/' + configuration.plentyClientId + '/locations'),
    ]);
    const location = restRows(locations).find(row => row.id === settings.locationId && row.plentyId === configuration.plentyClientId);
    if (!location || !positiveInt(location.countryId)) throw new Error('order_location_country_unavailable');
    const addressLookup = restRows(countries).filter(country => country.id === location.countryId);
    const delivery = order.deliveries[0];
    const externalId = 'ww-sw-' + order.id;
    const billing = addressPlan(order.billingAddress, order.billingAddressId, addressLookup, email, externalId + '-b');
    const shipping = addressPlan(delivery.shippingOrderAddress, delivery.shippingOrderAddressId, addressLookup, null, externalId + '-s');
    const vat = resolveVat(restRows(await read('vat/locations/' + settings.locationId + '/countries/' + shipping.payload.countryId)), orderedAt);
    const orderedLines = [...order.lineItems].sort((a, b) => a.position - b.position || a.id.localeCompare(b.id));
    const items = [];
    let gross = 0;
    for (const line of orderedLines) {
        const orderItemName = requiredText(line.label, 255, 'order_item_label_invalid');
        if (couponTypes.has(line.type)) {
            if (!(line.price?.totalPrice < 0)) throw new Error('order_coupon_invalid');
            if (line.price.calculatedTaxes?.length !== 1) throw new Error('order_coupon_tax_allocation_unsupported');
            const price = pricePlan(line.price, line.quantity, settings, vat, { direction: -1 });
            gross += cents(line.price.totalPrice);
            items.push({ typeId: 4, quantity: line.quantity, orderItemName, referrerId: assignment.plentyReferrerId, ...price });
            continue;
        }
        const variation = await variationFor(line, configuration, read, lookupMapping, lookupCopy);
        const price = pricePlan(line.price, line.quantity, settings, vat, { vatFieldHint: variation.vatId });
        gross += cents(line.price.totalPrice);
        items.push({
            typeId: 1, itemVariationId: variation.id, quantity: line.quantity,
            orderItemName,
            referrerId: assignment.plentyReferrerId, warehouseId: settings.warehouseId,
            shippingProfileId: Number(summary.shippingId), ...price,
        });
    }
    if (!money(order.shippingCosts?.totalPrice) || !money(order.amountTotal)) throw new Error('order_total_invalid');
    if (order.shippingCosts.totalPrice > 0) {
        gross += cents(order.shippingCosts.totalPrice);
        items.push({
            typeId: 6, quantity: 1, orderItemName: 'Versandkosten',
            referrerId: assignment.plentyReferrerId, shippingProfileId: Number(summary.shippingId),
            ...pricePlan(order.shippingCosts, 1, settings, vat),
        });
    }
    if (gross !== cents(order.amountTotal)) throw new Error('order_gross_total_mismatch');
    const payment = captureMode ? null : planPayment(order, transaction, assignment, configuration, summary.paymentId, gross);
    const captures = captureMode ? planOrderCaptures(order, { orderId: order.id, transactionId: transaction.id }, assignment, configuration) : null;
    const contactId = orderContactReference(customer, configuration.plentyClientId, assignment.shopwareSalesChannelId);

    return {
        externalId, gross, billing, shipping, ...(payment ? { payment } : {}), ...(captures ? { captures } : {}),
        contact: {
            typeId: 1, externalId: contactId, plentyId: configuration.plentyClientId, referrerId: assignment.plentyReferrerId,
            firstName: requiredText(customer.firstName, 128, 'order_customer_invalid'),
            lastName: requiredText(customer.lastName, 128, 'order_customer_invalid'),
            options: [{ typeId: 2, subTypeId: 4, value: email, priority: 0 }],
        },
        order: {
            typeId: 1, plentyId: configuration.plentyClientId, referrerId: assignment.plentyReferrerId,
            statusId: settings.statusId, locationId: settings.locationId,
            properties: [{ typeId: 7, value: externalId }, { typeId: 3, value: summary.paymentId },
                { typeId: 2, value: summary.shippingId }],
            relations: [{ referenceType: 'warehouse', referenceId: settings.warehouseId, relation: 'sender' }],
            orderItems: items,
        },
    };
}

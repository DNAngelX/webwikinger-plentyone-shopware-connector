// SPDX-License-Identifier: GPL-3.0-only

import { cents, restRows } from './order-plan.mjs';
import { verifyOrderPaidAmount, writeOrderPayment } from './order-payment.mjs';

const isId = id => Number.isSafeInteger(id) && id > 0;

function couponValues(items, currency, priceField) {
    return items.filter(row => row.typeId === 4).map(row => {
        const amount = row.amounts?.find(value => value.currency === currency && value.isSystemCurrency === true);
        const gross = amount?.[priceField];
        if (!Number.isFinite(gross) || !Number.isFinite(row.vatRate) || !isId(row.quantity)) {
            throw new Error('plenty_order_coupons_confirmation_mismatch');
        }
        return [row.vatRate, row.quantity, cents(gross)].join(':');
    }).sort().join(',');
}

function one(rows, predicate, name) {
    const matches = rows.filter(predicate);
    if (matches.length > 1 || (matches.length === 1 && !isId(matches[0].id))) {
        throw new Error('order_reference_ambiguous_' + name);
    }
    return matches[0]?.id ?? null;
}

function hasReference(order, externalId) {
    return order.properties?.some(row => row.typeId === 7 && row.value === externalId);
}

function orderPropertiesMatch(order, expected) {
    return expected.every(wanted => order.properties?.some(row => row.typeId === wanted.typeId
        && row.value === wanted.value));
}

export async function writeOrder(plan, instance, journal, request, beforeWrite, beforePaymentWrite = beforeWrite, checkLegacy) {
    const { plentyId } = plan.order;
    const scope = instance + '/' + plentyId;
    const orderScope = scope + '/' + plan.externalId;
    const orders = async () => {
        const query = new URLSearchParams({ externalOrderId: plan.externalId, clientId: String(plentyId),
            itemsPerPage: '2', 'with[]': 'properties' });
        const rows = restRows(await request('orders?' + query));
        if (rows.some(row => !Array.isArray(row.properties))) throw new Error('plenty_order_reference_unavailable');
        return one(rows,
            row => row.plentyId === plentyId && row.typeId === 1 && hasReference(row, plan.externalId), 'order');
    };
    const write = async (path, body) => (await request(path, body)).id;
    const verify = async (id, requirePaid = false) => {
        const query = new URLSearchParams();
        for (const withField of ['properties', 'orderItems', 'addresses', 'amounts', 'relations']) query.append('with[]', withField);
        const order = await request('orders/' + id + '?' + query);
        const currency = plan.order.orderItems[0].amounts[0].currency;
        const orderAmount = order.amounts?.find(row => row.currency === currency && row.isSystemCurrency === true);
        if (order.id !== id || order.plentyId !== plentyId || order.typeId !== 1 || order.referrerId !== plan.order.referrerId
            || !orderPropertiesMatch(order, plan.order.properties) || !Array.isArray(order.orderItems)
            || !Array.isArray(order.addressRelations) || ![1, 2].every(type => order.addressRelations.some(row => row.typeId === type && isId(row.addressId)))
            || !Number.isFinite(orderAmount?.grossTotal) || cents(orderAmount.grossTotal) !== plan.gross) {
            throw new Error('plenty_order_confirmation_mismatch');
        }
        const productQuantities = items => {
            const counts = new Map();
            for (const row of items.filter(item => item.typeId === 1)) {
                counts.set(row.itemVariationId, (counts.get(row.itemVariationId) ?? 0) + row.quantity);
            }
            return JSON.stringify([...counts].sort((a, b) => a[0] - b[0]));
        };
        if (productQuantities(order.orderItems) !== productQuantities(plan.order.orderItems)) {
            throw new Error('plenty_order_items_confirmation_mismatch');
        }
        if (couponValues(order.orderItems, currency, 'priceGross') !== couponValues(plan.order.orderItems, currency, 'priceOriginalGross')) {
            throw new Error('plenty_order_coupons_confirmation_mismatch');
        }
        if (requirePaid) verifyOrderPaidAmount(orderAmount, plan.payment);
        return id;
    };
    const complete = async orderId => {
        await verify(orderId);
        if (plan.payment) {
            await writeOrderPayment(plan.payment, orderId, orderScope, journal, request, beforePaymentWrite);
            await verify(orderId, true);
        }
        return orderId;
    };

    // Reconcile before creating contacts or addresses after an interrupted order request.
    const previouslyCreated = await orders();
    if (previouslyCreated !== null) return complete(previouslyCreated);

    const contactId = await journal.ensure(scope + '/' + plan.contact.externalId, 'contact', async () => {
        const query = new URLSearchParams({ externalId: plan.contact.externalId, plentyId: String(plentyId), itemsPerPage: '2' });
        return one(restRows(await request('accounts/contacts?' + query)),
            row => row.externalId === plan.contact.externalId && row.plentyId === plentyId, 'contact');
    }, () => write('accounts/contacts', plan.contact), beforeWrite);

    const ensureAddress = (address, type, step) => journal.ensure(orderScope, step, async () => {
        const query = new URLSearchParams({ 'with[]': 'options' });
        const rows = restRows(await request('accounts/contacts/' + contactId + '/addresses/' + type + '?' + query));
        return one(rows, row => row.options?.some(option => option.typeId === 2 && option.value === address.externalId), step);
    }, () => write('accounts/contacts/' + contactId + '/addresses?typeId=' + type + '&isPrimary=false', address.payload), beforeWrite);

    const billingId = await ensureAddress(plan.billing, 1, 'billing');
    const shippingId = await ensureAddress(plan.shipping, 2, 'shipping');
    const orderId = await journal.ensure(orderScope, 'order', orders, () => write('orders', {
        ...plan.order,
        addressRelations: [{ typeId: 1, addressId: billingId }, { typeId: 2, addressId: shippingId }],
        relations: [...plan.order.relations, { referenceType: 'contact', referenceId: contactId, relation: 'receiver' }],
    }), async () => {
        await checkLegacy?.();
        await beforeWrite();
    });

    return complete(orderId);
}

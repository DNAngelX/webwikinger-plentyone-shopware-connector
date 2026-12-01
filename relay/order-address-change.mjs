// SPDX-License-Identifier: GPL-3.0-only

import { createHash } from 'node:crypto';
import { readFeedbackOrders, verifyFeedbackReceipt } from './order-feedback-source.mjs';
import { OrderJournal } from './order-journal.mjs';
import { addressPlan, orderContactReference, restRows, shopwareOrderId } from './order-plan.mjs';
import { plentyApi } from './plenty-session.mjs';
import { assertShopwareInstallation, ShopwareAdmin, shopwareAccessToken, shopwareOrigin } from './shopware.mjs';

const addressTypes = [[1, 'billing', 'b'], [2, 'shipping', 's']];
const positiveInt = id => Number.isSafeInteger(id) && id > 0;
const addressFields = ['countryId', 'name1', 'name2', 'name3', 'address1', 'address2', 'address3', 'address4', 'postalCode', 'town'];
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const revisionPattern = /^[a-f0-9]{64}$/;
const restPrefix = 'webwikinger-shopware/v1/';

function addressValues(address) {
    return [addressFields.map(field => address[field] ?? ''), [4, 5].map(type => {
        const values = address.options.filter(row => row.typeId === type).map(row => row.value);
        return values.length === 0 ? '' : values.length === 1 ? values[0] : values;
    })];
}

function addressReference(address) {
    const markers = address.options.filter(option => option.typeId === 2);
    return markers.length === 1 ? markers[0].value : null;
}

function receiverContact(sale) {
    const contacts = sale.relations?.filter(row => row.referenceType === 'contact' && row.relation === 'receiver');
    const id = contacts?.[0]?.referenceId;
    if (contacts?.length !== 1 || !positiveInt(id)) throw new Error('order_address_contact_unverified');
    return id;
}

function sourceAddresses(source, orderId, channel, countries) {
    const customer = source.orderCustomer;
    const delivery = source.deliveries?.[0];
    if (source.id !== orderId || source.salesChannelId !== channel || !shopwareOrderId.test(customer?.customerId ?? '')
        || customer.customer?.id !== customer.customerId || customer.customer.guest !== false
        || typeof customer.email !== 'string' || customer.email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(customer.email)) {
        throw new Error('order_address_customer_unverified');
    }
    if (!['open', 'in_progress'].includes(source.stateMachineState?.technicalName) || source.deliveries?.length !== 1
        || delivery?.stateMachineState?.technicalName !== 'open' || !shopwareOrderId.test(source.billingAddressId ?? '')
        || !shopwareOrderId.test(delivery.shippingOrderAddressId ?? '')) throw new Error('order_address_change_unsupported');
    const prefix = 'ww-sw-' + orderId;
    return { customer, addresses: {
        billing: addressPlan(source.billingAddress, source.billingAddressId, countries, customer.email, prefix + '-b').payload,
        shipping: addressPlan(delivery.shippingOrderAddress, delivery.shippingOrderAddressId, countries, null, prefix + '-s').payload,
    } };
}

function readCurrentAddresses(sale, prefix) {
    if (!Array.isArray(sale.addressRelations) || !Array.isArray(sale.addresses)) throw new Error('order_address_target_unverified');
    return addressTypes.map(([typeId, kind, suffix]) => {
        const relations = sale.addressRelations.filter(row => row.typeId === typeId);
        const addressId = relations[0]?.addressId;
        const matches = sale.addresses.filter(row => row.id === addressId);
        const address = matches[0];
        if (relations.length !== 1 || !positiveInt(addressId) || matches.length !== 1 || !Array.isArray(address.options)
            || address.options.some(option => ![2, 4, 5].includes(option.typeId))) {
            throw new Error('order_address_target_unverified');
        }
        const key = prefix + '-' + suffix;
        const marker = addressReference(address);
        if (marker !== key && !(typeof marker === 'string' && marker.startsWith(key + '-') && /^[a-f0-9]{24}$/.test(marker.slice(key.length + 1)))) {
            throw new Error('order_address_target_unverified');
        }
        return { typeId, kind, addressId, key, values: addressValues(address) };
    });
}

export async function syncOrderAddresses(orderId, assignment, configuration, { request, shop, instance, journal, beforeWrite, apply, expectedOrderId }) {
    const channel = assignment.shopwareSalesChannelId;
    if (configuration.jobs?.orders !== true || !shopwareOrderId.test(orderId ?? '') || !positiveInt(configuration.orderImport?.locationId)) {
        throw new Error('order_address_change_unsupported');
    }
    const reference = await shop.orderShipmentReference(orderId);
    const plentyOrderId = Number(reference?.plentyOrderId);
    if (!positiveInt(plentyOrderId) || (expectedOrderId !== undefined && reference.plentyOrderId !== expectedOrderId)
        || reference.salesChannelId !== channel || !reference.confirmedAt || reference.legacyExternalOrderId) {
        throw new Error('order_address_destination_unverified');
    }
    const job = { shopwareOrderId: orderId, salesChannelId: channel, plentyOrderId, sourceOrderId: plentyOrderId };
    const orderKey = 'ww-sw-' + orderId;
    const readSale = async () => {
        const { sale } = await readFeedbackOrders(job, assignment, configuration, request, [1],
            'order_address', ['addresses', 'relations', 'documents', 'dates']);
        const created = Date.parse(sale.createdAt);
        if (sale.lockStatus !== 'unlocked' || sale.locationId !== configuration.orderImport.locationId || !Number.isFinite(created)
            || !Number.isFinite(Date.parse(sale.updatedAt))
            || Date.now() - created < 600_000 || !Array.isArray(sale.dates) || sale.dates.some(row => row.typeId === 5 && row.date)
            || !Array.isArray(sale.documents) || sale.documents.length > 0) throw new Error('order_address_change_unsupported');
        return { sale, current: readCurrentAddresses(sale, orderKey) };
    };
    const [countries, locations, original] = await Promise.all([
        request('orders/shipping/countries'), request('accounting/stores/' + configuration.plentyClientId + '/locations'), readSale(),
    ]);
    const location = restRows(locations).find(row => row.id === configuration.orderImport.locationId && row.plentyId === configuration.plentyClientId);
    if (!positiveInt(location?.countryId)) throw new Error('order_location_country_unavailable');
    const addressCountries = restRows(countries).filter(row => row.id === location.countryId);
    const readSource = async () => sourceAddresses(await shop.orderAddressMetadata(orderId), orderId, channel, addressCountries);
    const source = await readSource();
    const expected = Object.fromEntries(addressTypes.map(([, kind]) => [kind, addressValues(source.addresses[kind])]));
    const changed = original.current.filter(row => digest(row.values) !== digest(expected[row.kind]));
    const result = { plentyOrderId, changed: changed.map(row => row.kind) };
    if (!apply || changed.length === 0) return result;

    const contactId = receiverContact(original.sale);
    const contact = await request('accounts/contacts/' + contactId);
    if (contact?.id !== contactId || contact.plentyId !== configuration.plentyClientId
        || contact.externalId !== orderContactReference(source.customer, configuration.plentyClientId, channel)) {
        throw new Error('order_address_contact_unverified');
    }
    const guard = async () => {
        await beforeWrite();
        await verifyFeedbackReceipt(job, shop, 'order_address');
        const [live, target] = await Promise.all([readSource(), readSale()]);
        if (live.customer.customerId !== source.customer.customerId || digest(live.addresses) !== digest(source.addresses)
            || receiverContact(target.sale) !== contactId || target.sale.updatedAt !== original.sale.updatedAt
            || digest(target.current) !== digest(original.current)) {
            throw new Error('order_address_state_changed');
        }
    };
    const replacement = new Map();
    for (const { typeId, kind, key } of changed) {
        const marker = key + '-' + digest(expected[kind]).slice(0, 24);
        const addresses = 'accounts/contacts/' + contactId + '/addresses';
        const payload = { ...source.addresses[kind], options: [{ typeId: 2, value: marker }, ...source.addresses[kind].options.slice(1)] };
        const findAddress = async () => {
            const rows = restRows(await request(addresses + '/' + typeId + '?with%5B%5D=options'));
            const matches = rows.filter(row => Array.isArray(row.options) && addressReference(row) === marker);
            if (matches.length > 1 || (matches.length === 1 && (!positiveInt(matches[0].id) || digest(addressValues(matches[0])) !== digest(expected[kind])))) {
                throw new Error('order_address_target_unverified');
            }
            return matches[0]?.id ?? null;
        };
        const id = await journal.ensure(instance + '/' + configuration.plentyClientId + '/' + marker, 'address', findAddress,
            async () => (await request(addresses + '?typeId=' + typeId + '&isPrimary=false', payload)).id, guard);
        if (await findAddress() !== id) throw new Error('order_address_target_unverified');
        replacement.set(typeId, id);
    }
    await guard();
    const addressRelations = original.sale.addressRelations.map(({ typeId, addressId }) => ({ typeId, addressId: replacement.get(typeId) ?? addressId }));
    await request('orders/' + plentyOrderId, { addressRelations }, 'PUT', 'status');
    const { current } = await readSale();
    if (current.some(row => row.addressId !== (replacement.get(row.typeId) ?? original.current.find(old => old.typeId === row.typeId).addressId)
        || digest(row.values) !== digest(expected[row.kind]))) throw new Error('order_address_confirmation_mismatch');
    return result;
}

export async function syncActiveOrderAddresses({ connection, channel, orderId, apply }, { origin, token, environment = process.env }) {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/.test(connection ?? '') || !shopwareOrderId.test(channel ?? '')
        || !shopwareOrderId.test(orderId ?? '') || typeof apply !== 'boolean') throw new Error('order_address_request_invalid');
    const request = plentyApi(origin, token);
    const statePath = restPrefix + 'connections/' + encodeURIComponent(connection) + '/state';
    const { status, revision, stateVersion, targetIdentity } = await request(statePath);
    if (status !== 'active' || !revisionPattern.test(revision ?? '') || !revisionPattern.test(stateVersion ?? '')) {
        throw new Error('order_revision_not_active');
    }
    const draft = await request(restPrefix + 'setup/drafts/' + revision);
    const configuration = draft.configuration;
    const assignment = configuration?.channelAssignments?.find(row => row.shopwareSalesChannelId === channel);
    if (draft.revision !== revision || configuration?.connectionKey !== connection || !assignment || configuration.jobs?.orders !== true) {
        throw new Error('order_channel_not_configured');
    }
    const options = { allowPrivateHttp: configuration.transport === 'lanRelay' };
    const target = shopwareOrigin(environment.SHOPWARE_CONNECTOR_URL, options);
    if (configuration.shopwareUrl === null ? environment.SHOPWARE_CONNECTOR_CONNECTION_KEY !== connection : configuration.shopwareUrl !== target) {
        throw new Error('unexpected_shopware_target');
    }
    const shop = new ShopwareAdmin(target, await shopwareAccessToken(target, environment, options), options);
    const beforeWrite = async () => {
        const current = await request(statePath);
        if (current.status !== 'active' || current.revision !== revision || current.stateVersion !== stateVersion) {
            throw new Error('order_revision_not_active');
        }
    };
    await assertShopwareInstallation(shop, targetIdentity);
    const instance = new URL(origin).origin;
    const journal = apply ? new OrderJournal(environment.PLENTY_ORDER_JOURNAL) : null;
    try {
        const result = await syncOrderAddresses(orderId, assignment, configuration, { request, shop, instance, journal, beforeWrite, apply });
        return { connection, revision, channel, orderId, applied: apply && result.changed.length > 0, ...result };
    } finally {
        journal?.close();
    }
}

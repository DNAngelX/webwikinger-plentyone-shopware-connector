// SPDX-License-Identifier: GPL-3.0-only

const providerFields = new Map([
    ['amazonPay', [['swag_amazon_pay_charge_permission_id']]],
    ['klarna', [['klarna_order_id']]],
    ['mollie', [['mollie_payments', 'order_id'], ['mollie_payments', 'payment_id']]],
    ['paypal', [['swag_paypal_order_id']]],
    ['stripe', [['stripe_payment_context', 'payment', 'payment_intent_id']]],
]);

export const providerReferenceTypes = [...providerFields.keys()];

function valueAt(fields, path) {
    return path.reduce((value, part) => value && typeof value === 'object' && !Array.isArray(value)
        && Object.hasOwn(value, part) ? value[part] : undefined, fields);
}

export function providerPaymentReference(order, transaction, type) {
    if (type === undefined) return null;
    const paths = providerFields.get(type);
    if (!paths) throw new Error('order_provider_reference_type_invalid');

    for (const path of paths) {
        const values = [transaction.customFields, order.customFields].map(fields => valueAt(fields, path))
            .filter(value => value != null && value !== '');
        if (values.length === 0) continue;
        if (values.some(value => typeof value !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{1,127}$/.test(value))) {
            throw new Error('order_provider_reference_invalid');
        }
        if (new Set(values).size !== 1) throw new Error('order_provider_reference_conflict');
        return values[0];
    }
    throw new Error('order_provider_reference_missing');
}

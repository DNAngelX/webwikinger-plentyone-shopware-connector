<?php
// SPDX-License-Identifier: GPL-3.0-only

declare(strict_types=1);

namespace Webwikinger\Plenty\Orders;

final class OrderAddressOutbox extends OrderChangeOutbox
{
    protected const RECEIPT_TABLE = 'webwikinger_plenty_order_address_receipt';

    protected const SOURCE = '
        FROM webwikinger_plenty_order_outbox AS outbox
        INNER JOIN `order` AS sale ON sale.id = outbox.order_id AND sale.version_id = :live
            AND sale.sales_channel_id = outbox.sales_channel_id
        INNER JOIN state_machine_state AS sale_state ON sale_state.id = sale.state_id
        INNER JOIN order_customer AS buyer ON buyer.order_id = sale.id AND buyer.order_version_id = sale.version_id
            AND buyer.version_id = sale.version_id
        INNER JOIN customer ON customer.id = buyer.customer_id AND customer.guest = 0
        INNER JOIN order_delivery AS delivery ON delivery.order_id = sale.id AND delivery.order_version_id = sale.version_id
            AND delivery.version_id = sale.version_id
        INNER JOIN state_machine_state AS delivery_state ON delivery_state.id = delivery.state_id
        INNER JOIN order_address AS billing ON billing.id = sale.billing_address_id AND billing.version_id = sale.billing_address_version_id
        INNER JOIN order_address AS shipping ON shipping.id = delivery.shipping_order_address_id
            AND shipping.version_id = delivery.shipping_order_address_version_id';

    protected const ELIGIBLE = '
        outbox.plenty_order_id IS NOT NULL AND outbox.legacy_external_order_id IS NULL
        AND outbox.confirmed_at <= CURRENT_TIMESTAMP(3) - INTERVAL 10 MINUTE
        AND sale_state.technical_name IN (\'open\', \'in_progress\') AND delivery_state.technical_name = \'open\'
        AND NOT EXISTS (SELECT 1 FROM order_delivery AS other WHERE other.order_id = sale.id
            AND other.order_version_id = sale.version_id AND other.version_id = sale.version_id AND other.id <> delivery.id)';

    protected const CHANGED_AT = 'GREATEST(COALESCE(sale.updated_at, sale.created_at), COALESCE(buyer.updated_at, buyer.created_at),
        COALESCE(delivery.updated_at, delivery.created_at), COALESCE(billing.updated_at, billing.created_at),
        COALESCE(shipping.updated_at, shipping.created_at))';

    protected const SOURCE_VERSION = 'SHA2(CONCAT_WS(\':\', HEX(buyer.id), HEX(delivery.id), HEX(billing.id), HEX(shipping.id),
        COALESCE(sale.updated_at, sale.created_at), COALESCE(buyer.updated_at, buyer.created_at),
        COALESCE(delivery.updated_at, delivery.created_at), COALESCE(billing.updated_at, billing.created_at),
        COALESCE(shipping.updated_at, shipping.created_at)), 256)';
}

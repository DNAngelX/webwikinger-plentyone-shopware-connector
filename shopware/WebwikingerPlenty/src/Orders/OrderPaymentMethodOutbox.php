<?php
// SPDX-License-Identifier: GPL-3.0-only

declare(strict_types=1);

namespace Webwikinger\Plenty\Orders;

final class OrderPaymentMethodOutbox extends OrderChangeOutbox
{
    protected const RECEIPT_TABLE = 'webwikinger_plenty_order_payment_method_receipt';

    protected const SOURCE = '
        FROM webwikinger_plenty_order_outbox AS outbox
        INNER JOIN `order` AS sale ON sale.id = outbox.order_id AND sale.version_id = :live
            AND sale.sales_channel_id = outbox.sales_channel_id
        INNER JOIN state_machine_state AS sale_state ON sale_state.id = sale.state_id
        INNER JOIN order_transaction AS tx ON tx.order_id = sale.id AND tx.order_version_id = sale.version_id
            AND tx.version_id = sale.version_id AND (sale.primary_order_transaction_id IS NULL
                OR (tx.id = sale.primary_order_transaction_id AND tx.version_id = sale.primary_order_transaction_version_id))
        INNER JOIN state_machine_state AS tx_state ON tx_state.id = tx.state_id';

    protected const ELIGIBLE = '
        outbox.plenty_order_id IS NOT NULL AND outbox.legacy_external_order_id IS NULL
        AND sale_state.technical_name IN (\'open\', \'in_progress\') AND tx_state.technical_name = \'open\'
        AND NOT EXISTS (SELECT 1 FROM order_transaction AS other
            INNER JOIN state_machine_state AS other_state ON other_state.id = other.state_id
            WHERE other.order_id = sale.id AND other.order_version_id = sale.version_id AND other.version_id = sale.version_id
                AND other.id <> tx.id AND (sale.primary_order_transaction_id IS NULL OR other_state.technical_name NOT IN (\'cancelled\', \'failed\')))
        AND NOT EXISTS (SELECT 1 FROM order_transaction AS prior_tx
            INNER JOIN order_transaction_capture AS capture ON capture.order_transaction_id = prior_tx.id
                AND capture.order_transaction_version_id = prior_tx.version_id AND capture.version_id = prior_tx.version_id
            WHERE prior_tx.order_id = sale.id AND prior_tx.order_version_id = sale.version_id AND prior_tx.version_id = sale.version_id)';

    protected const CHANGED_AT = 'GREATEST(COALESCE(sale.updated_at, sale.created_at), COALESCE(tx.updated_at, tx.created_at))';

    protected const SOURCE_VERSION = 'SHA2(CONCAT_WS(\':\', LOWER(HEX(tx.id)), LOWER(HEX(tx.payment_method_id)),
        CONCAT(LEFT(DATE_FORMAT(COALESCE(sale.updated_at, sale.created_at), \'%Y-%m-%dT%H:%i:%s.%f\'), 23), \'Z\'),
        CONCAT(LEFT(DATE_FORMAT(COALESCE(tx.updated_at, tx.created_at), \'%Y-%m-%dT%H:%i:%s.%f\'), 23), \'Z\')), 256)';
}

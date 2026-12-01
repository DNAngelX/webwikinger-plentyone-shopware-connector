<?php
// SPDX-License-Identifier: GPL-3.0-only

declare(strict_types=1);

namespace Webwikinger\Plenty\Orders;

use Doctrine\DBAL\ParameterType;
use Shopware\Core\Defaults;
use Shopware\Core\Framework\Uuid\Uuid;

final class OrderCancellationOutbox extends OrderChangeOutbox
{
    protected const RECEIPT_TABLE = 'webwikinger_plenty_order_cancellation_receipt';

    protected const SOURCE = '
        FROM webwikinger_plenty_order_outbox AS outbox
        INNER JOIN `order` AS sale ON sale.id = outbox.order_id AND sale.version_id = :live
            AND sale.sales_channel_id = outbox.sales_channel_id
        INNER JOIN state_machine_state AS sale_state ON sale_state.id = sale.state_id
        INNER JOIN state_machine_history AS transition ON transition.id = (
            SELECT history.id FROM state_machine_history AS history
            WHERE history.referenced_id = sale.id AND history.referenced_version_id = sale.version_id
                AND history.entity_name = \'order\' AND history.state_machine_id = sale_state.state_machine_id
            ORDER BY history.created_at DESC, history.id DESC LIMIT 1
        )';

    protected const ELIGIBLE = "outbox.plenty_order_id IS NOT NULL AND sale_state.technical_name = 'cancelled'
        AND transition.to_state_id = sale.state_id";

    protected const CHANGED_AT = 'transition.created_at';

    protected const SOURCE_VERSION = "SHA2(transition.id, 256)";

    public function sourceVersion(string $channel, string $order): ?string
    {
        $source = $this->database->fetchOne('SELECT ' . self::SOURCE_VERSION . ' ' . self::SOURCE
            . ' WHERE ' . self::ELIGIBLE . ' AND outbox.sales_channel_id = :channel AND outbox.order_id = :order
                AND ' . self::CHANGED_AT . ' >= outbox.confirmed_at - INTERVAL 10 MINUTE',
            ['live' => Uuid::fromHexToBytes(Defaults::LIVE_VERSION), 'channel' => Uuid::fromHexToBytes($channel), 'order' => Uuid::fromHexToBytes($order)],
            ['live' => ParameterType::BINARY, 'channel' => ParameterType::BINARY, 'order' => ParameterType::BINARY],
        );

        return is_string($source) ? $source : null;
    }
}

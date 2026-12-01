<?php
// SPDX-License-Identifier: GPL-3.0-only

declare(strict_types=1);

namespace Webwikinger\Plenty\Orders;

use Doctrine\DBAL\Connection;
use Doctrine\DBAL\ParameterType;
use Shopware\Core\Defaults;
use Shopware\Core\Framework\Uuid\Uuid;

final class OrderAddressOutbox
{
    private const SOURCE = '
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

    private const ELIGIBLE = '
        outbox.plenty_order_id IS NOT NULL AND outbox.legacy_external_order_id IS NULL
        AND outbox.confirmed_at <= CURRENT_TIMESTAMP(3) - INTERVAL 10 MINUTE
        AND sale_state.technical_name IN (\'open\', \'in_progress\') AND delivery_state.technical_name = \'open\'
        AND NOT EXISTS (SELECT 1 FROM order_delivery AS other WHERE other.order_id = sale.id
            AND other.order_version_id = sale.version_id AND other.version_id = sale.version_id AND other.id <> delivery.id)';

    private const CHANGED_AT = 'GREATEST(COALESCE(sale.updated_at, sale.created_at), COALESCE(buyer.updated_at, buyer.created_at),
        COALESCE(delivery.updated_at, delivery.created_at), COALESCE(billing.updated_at, billing.created_at),
        COALESCE(shipping.updated_at, shipping.created_at))';

    private const SOURCE_VERSION = 'SHA2(CONCAT_WS(\':\', HEX(buyer.id), HEX(delivery.id), HEX(billing.id), HEX(shipping.id),
        COALESCE(sale.updated_at, sale.created_at), COALESCE(buyer.updated_at, buyer.created_at),
        COALESCE(delivery.updated_at, delivery.created_at), COALESCE(billing.updated_at, billing.created_at),
        COALESCE(shipping.updated_at, shipping.created_at)), 256)';

    public function __construct(private readonly Connection $database)
    {
    }

    public function pending(string $channel, int $limit, int $after): array
    {
        $rows = $this->database->fetchAllAssociative(
            'SELECT outbox.sequence_id, outbox.order_id, outbox.plenty_order_id, ' . self::SOURCE_VERSION . ' AS source_version '
            . self::SOURCE . ' LEFT JOIN webwikinger_plenty_order_address_receipt AS receipt ON receipt.order_id = outbox.order_id
              WHERE ' . self::ELIGIBLE . ' AND outbox.sales_channel_id = :channel AND outbox.sequence_id > :after
                AND ' . self::CHANGED_AT . ' >= outbox.confirmed_at - INTERVAL 10 MINUTE
                AND (receipt.source_version IS NULL OR receipt.source_version <> ' . self::SOURCE_VERSION . ')
              ORDER BY outbox.sequence_id LIMIT :limit',
            ['live' => Uuid::fromHexToBytes(Defaults::LIVE_VERSION), 'channel' => Uuid::fromHexToBytes($channel), 'after' => $after, 'limit' => $limit + 1],
            ['live' => ParameterType::BINARY, 'channel' => ParameterType::BINARY, 'after' => ParameterType::INTEGER, 'limit' => ParameterType::INTEGER],
        );
        return [
            'entries' => array_map(static fn (array $row): array => [
                'orderId' => Uuid::fromBytesToHex($row['order_id']),
                'plentyOrderId' => $row['plenty_order_id'],
                'sourceVersion' => $row['source_version'],
            ], array_slice($rows, 0, $limit)),
            'nextCursor' => count($rows) > $limit ? (string) $rows[$limit - 1]['sequence_id'] : null,
        ];
    }

    public function confirm(string $channel, string $order, string $plentyOrder, string $sourceVersion): bool
    {
        $parameters = ['live' => Uuid::fromHexToBytes(Defaults::LIVE_VERSION), 'channel' => Uuid::fromHexToBytes($channel),
            'order' => Uuid::fromHexToBytes($order), 'target' => $plentyOrder, 'version' => $sourceVersion];
        $types = ['live' => ParameterType::BINARY, 'channel' => ParameterType::BINARY, 'order' => ParameterType::BINARY,
            'target' => ParameterType::STRING, 'version' => ParameterType::STRING];
        $match = ' WHERE ' . self::ELIGIBLE . ' AND outbox.sales_channel_id = :channel AND outbox.order_id = :order
            AND outbox.plenty_order_id = :target AND ' . self::SOURCE_VERSION . ' = :version';
        $this->database->executeStatement(
            'INSERT INTO webwikinger_plenty_order_address_receipt (order_id, source_version)
             SELECT outbox.order_id, ' . self::SOURCE_VERSION . ' ' . self::SOURCE . $match
                . ' ON DUPLICATE KEY UPDATE source_version = VALUES(source_version)',
            $parameters, $types,
        );
        return $this->database->fetchOne(
            'SELECT receipt.source_version ' . self::SOURCE
                . ' INNER JOIN webwikinger_plenty_order_address_receipt AS receipt ON receipt.order_id = outbox.order_id' . $match,
            $parameters, $types,
        ) === $sourceVersion;
    }
}

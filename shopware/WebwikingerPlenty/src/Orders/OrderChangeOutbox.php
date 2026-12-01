<?php
// SPDX-License-Identifier: GPL-3.0-only

declare(strict_types=1);

namespace Webwikinger\Plenty\Orders;

use Doctrine\DBAL\Connection;
use Doctrine\DBAL\ParameterType;
use Shopware\Core\Defaults;
use Shopware\Core\Framework\Uuid\Uuid;

abstract class OrderChangeOutbox
{
    protected const SOURCE = '';
    protected const ELIGIBLE = '';
    protected const CHANGED_AT = '';
    protected const SOURCE_VERSION = '';
    protected const RECEIPT_TABLE = '';

    public function __construct(protected readonly Connection $database)
    {
    }

    public function pending(string $channel, int $limit, int $after): array
    {
        $rows = $this->database->fetchAllAssociative(
            'SELECT outbox.sequence_id, outbox.order_id, outbox.plenty_order_id, ' . static::SOURCE_VERSION . ' AS source_version '
            . static::SOURCE . ' LEFT JOIN ' . static::RECEIPT_TABLE . ' AS receipt ON receipt.order_id = outbox.order_id
              WHERE ' . static::ELIGIBLE . ' AND outbox.sales_channel_id = :channel AND outbox.sequence_id > :after
                AND ' . static::CHANGED_AT . ' >= outbox.confirmed_at - INTERVAL 10 MINUTE
                AND (receipt.source_version IS NULL OR receipt.source_version <> ' . static::SOURCE_VERSION . ')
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
        $match = ' WHERE ' . static::ELIGIBLE . ' AND outbox.sales_channel_id = :channel AND outbox.order_id = :order
            AND outbox.plenty_order_id = :target AND ' . static::SOURCE_VERSION . ' = :version';
        $this->database->executeStatement(
            'INSERT INTO ' . static::RECEIPT_TABLE . ' (order_id, source_version)
             SELECT outbox.order_id, ' . static::SOURCE_VERSION . ' ' . static::SOURCE . $match
                . ' ON DUPLICATE KEY UPDATE source_version = VALUES(source_version)',
            $parameters, $types,
        );
        return $this->database->fetchOne(
            'SELECT receipt.source_version ' . static::SOURCE
                . ' INNER JOIN ' . static::RECEIPT_TABLE . ' AS receipt ON receipt.order_id = outbox.order_id' . $match,
            $parameters, $types,
        ) === $sourceVersion;
    }
}

<?php
// SPDX-License-Identifier: GPL-3.0-only

declare(strict_types=1);

namespace Webwikinger\Plenty\Orders;

use Doctrine\DBAL\Connection;
use Doctrine\DBAL\ParameterType;
use Shopware\Core\Framework\Uuid\Uuid;

final class OrderOutbox
{
    public function __construct(private readonly Connection $database)
    {
    }

    public function enqueue(string $orderId, string $salesChannelId): void
    {
        $this->database->executeStatement(
            'INSERT INTO webwikinger_plenty_order_outbox (order_id, sales_channel_id)
             VALUES (?, ?) ON DUPLICATE KEY UPDATE order_id = order_id',
            [Uuid::fromHexToBytes($orderId), Uuid::fromHexToBytes($salesChannelId)],
            [ParameterType::BINARY, ParameterType::BINARY]
        );
    }

    public function pending(string $salesChannelId, int $limit, int $after): array
    {
        $rows = $this->database->fetchAllAssociative(
            'SELECT sequence_id, order_id, queued_at FROM webwikinger_plenty_order_outbox
             WHERE sales_channel_id = ? AND plenty_order_id IS NULL AND sequence_id > ?
             ORDER BY sequence_id LIMIT ?',
            [Uuid::fromHexToBytes($salesChannelId), $after, $limit + 1],
            [ParameterType::BINARY, ParameterType::INTEGER, ParameterType::INTEGER]
        );

        $nextCursor = count($rows) > $limit ? (string) $rows[$limit - 1]['sequence_id'] : null;
        $entries = array_map(static fn (array $row): array => [
            'orderId' => Uuid::fromBytesToHex($row['order_id']),
            'queuedAt' => $row['queued_at'],
        ], array_slice($rows, 0, $limit));

        return ['entries' => $entries, 'nextCursor' => $nextCursor];
    }

    public function reference(string $orderId): ?array
    {
        $row = $this->database->fetchAssociative(
            'SELECT sales_channel_id, plenty_order_id, queued_at, confirmed_at
             FROM webwikinger_plenty_order_outbox WHERE order_id = ?',
            [Uuid::fromHexToBytes($orderId)],
            [ParameterType::BINARY]
        );

        if ($row === false) {
            return null;
        }

        return [
            'orderId' => $orderId,
            'salesChannelId' => Uuid::fromBytesToHex($row['sales_channel_id']),
            'plentyOrderId' => $row['plenty_order_id'],
            'queuedAt' => $row['queued_at'],
            'confirmedAt' => $row['confirmed_at'],
        ];
    }

    public function confirm(string $orderId, string $plentyOrderId): ?array
    {
        $this->database->executeStatement(
            'UPDATE webwikinger_plenty_order_outbox
             SET plenty_order_id = ?, confirmed_at = CURRENT_TIMESTAMP(3)
             WHERE order_id = ? AND plenty_order_id IS NULL',
            [$plentyOrderId, Uuid::fromHexToBytes($orderId)],
            [ParameterType::STRING, ParameterType::BINARY]
        );

        return $this->reference($orderId);
    }
}

<?php
// SPDX-License-Identifier: GPL-3.0-only

declare(strict_types=1);

namespace Webwikinger\Plenty\Orders;

use Doctrine\DBAL\Connection;
use Doctrine\DBAL\ParameterType;
use Shopware\Core\Defaults;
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

    public function overview(string $salesChannelId, string $status, int $limit, ?int $before): array
    {
        $channel = Uuid::fromHexToBytes($salesChannelId);
        $conditions = ['outbox.sales_channel_id = ?'];
        $parameters = [Uuid::fromHexToBytes(Defaults::LIVE_VERSION), $channel];
        $types = [ParameterType::BINARY, ParameterType::BINARY];
        if ($status === 'pending') {
            $conditions[] = 'outbox.plenty_order_id IS NULL';
        } elseif ($status === 'confirmed') {
            $conditions[] = 'outbox.plenty_order_id IS NOT NULL';
        }
        if ($before !== null) {
            $conditions[] = 'outbox.sequence_id < ?';
            $parameters[] = $before;
            $types[] = ParameterType::INTEGER;
        }
        $parameters[] = $limit + 1;
        $types[] = ParameterType::INTEGER;

        $rows = $this->database->fetchAllAssociative(
            'SELECT outbox.sequence_id, outbox.order_id, outbox.plenty_order_id,
                    outbox.queued_at, outbox.confirmed_at, shop_order.order_number
             FROM webwikinger_plenty_order_outbox AS outbox
             LEFT JOIN `order` AS shop_order ON shop_order.id = outbox.order_id AND shop_order.version_id = ?
             WHERE ' . implode(' AND ', $conditions) . ' ORDER BY outbox.sequence_id DESC LIMIT ?',
            $parameters,
            $types
        );
        $counts = $this->database->fetchAssociative(
            'SELECT COUNT(*) AS total, COUNT(plenty_order_id) AS confirmed
             FROM webwikinger_plenty_order_outbox WHERE sales_channel_id = ?',
            [$channel],
            [ParameterType::BINARY]
        );

        return [
            'entries' => array_map(static fn (array $row): array => [
                'orderId' => Uuid::fromBytesToHex($row['order_id']),
                'orderNumber' => $row['order_number'],
                'plentyOrderId' => $row['plenty_order_id'],
                'queuedAt' => $row['queued_at'],
                'confirmedAt' => $row['confirmed_at'],
            ], array_slice($rows, 0, $limit)),
            'nextCursor' => count($rows) > $limit ? (string) $rows[$limit - 1]['sequence_id'] : null,
            'counts' => [
                'pending' => (int) $counts['total'] - (int) $counts['confirmed'],
                'confirmed' => (int) $counts['confirmed'],
            ],
        ];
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

<?php
// SPDX-License-Identifier: GPL-3.0-only

declare(strict_types=1);

namespace Webwikinger\Plenty\Orders;

use Doctrine\DBAL\ArrayParameterType;
use Doctrine\DBAL\Connection;
use Doctrine\DBAL\Exception\TableNotFoundException;
use Doctrine\DBAL\ParameterType;
use Shopware\Core\Checkout\Order\Aggregate\OrderTransaction\OrderTransactionStates;
use Shopware\Core\Checkout\Order\Aggregate\OrderTransactionCapture\OrderTransactionCaptureStates;
use Shopware\Core\Checkout\Order\Aggregate\OrderTransactionCaptureRefund\OrderTransactionCaptureRefundStates;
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

    public function pendingPayments(string $salesChannelId, array $methods, int $limit, int $after): array
    {
        $live = Uuid::fromHexToBytes(Defaults::LIVE_VERSION);
        // A single row per order keeps the order cursor stable. The relay checks the full transaction set.
        $rows = $this->database->fetchAllAssociative(
            'SELECT queued.sequence_id, queued.order_id, queued.plenty_order_id, payment.id AS transaction_id
             FROM webwikinger_plenty_order_outbox AS queued
             INNER JOIN order_transaction AS payment ON payment.order_id = queued.order_id
                AND payment.order_version_id = ? AND payment.version_id = ?
             INNER JOIN state_machine_state AS state ON state.id = payment.state_id
             LEFT JOIN webwikinger_plenty_order_payment_receipt AS receipt ON receipt.transaction_id = payment.id
             WHERE queued.sales_channel_id = ? AND queued.plenty_order_id IS NOT NULL AND queued.sequence_id > ?
                AND queued.legacy_external_order_id IS NULL
                AND state.technical_name = ? AND payment.payment_method_id IN (?) AND receipt.transaction_id IS NULL
                AND NOT EXISTS (SELECT 1 FROM order_transaction AS earlier
                    WHERE earlier.order_id = payment.order_id AND earlier.order_version_id = payment.order_version_id
                        AND earlier.version_id = payment.version_id AND earlier.state_id = payment.state_id AND earlier.id < payment.id)
             ORDER BY queued.sequence_id LIMIT ?',
            [$live, $live, Uuid::fromHexToBytes($salesChannelId), $after, OrderTransactionStates::STATE_PAID,
                array_map([Uuid::class, 'fromHexToBytes'], $methods), $limit + 1],
            [ParameterType::BINARY, ParameterType::BINARY, ParameterType::BINARY, ParameterType::INTEGER, ParameterType::STRING,
                ArrayParameterType::BINARY, ParameterType::INTEGER]
        );

        return $this->paymentPage($rows, $limit);
    }

    public function pendingCaptures(string $salesChannelId, array $methods, int $limit, int $after): array
    {
        $live = Uuid::fromHexToBytes(Defaults::LIVE_VERSION);
        $rows = $this->database->fetchAllAssociative(
            'SELECT queued.sequence_id, queued.order_id, queued.plenty_order_id, MIN(payment.id) AS transaction_id
             FROM webwikinger_plenty_order_outbox AS queued
             INNER JOIN order_transaction AS payment ON payment.order_id = queued.order_id
                AND payment.order_version_id = ? AND payment.version_id = ?
             INNER JOIN state_machine_state AS state ON state.id = payment.state_id
             WHERE queued.sales_channel_id = ? AND queued.plenty_order_id IS NOT NULL AND queued.sequence_id > ?
                AND queued.legacy_external_order_id IS NULL
                AND state.technical_name IN (?) AND payment.payment_method_id IN (?)
                AND EXISTS (SELECT 1 FROM order_transaction_capture AS capture
                    INNER JOIN state_machine_state AS capture_state ON capture_state.id = capture.state_id
                    LEFT JOIN webwikinger_plenty_order_capture_receipt AS receipt ON receipt.capture_id = capture.id
                    WHERE capture.order_transaction_id = payment.id AND capture.order_transaction_version_id = payment.version_id
                        AND capture.version_id = payment.version_id AND capture_state.technical_name = ? AND receipt.capture_id IS NULL)
             GROUP BY queued.sequence_id, queued.order_id, queued.plenty_order_id ORDER BY queued.sequence_id LIMIT ?',
            [$live, $live, Uuid::fromHexToBytes($salesChannelId), $after, [OrderTransactionStates::STATE_PARTIALLY_PAID, OrderTransactionStates::STATE_PAID,
                OrderTransactionStates::STATE_PARTIALLY_REFUNDED, OrderTransactionStates::STATE_REFUNDED],
                array_map([Uuid::class, 'fromHexToBytes'], $methods), OrderTransactionCaptureStates::STATE_COMPLETED, $limit + 1],
            [ParameterType::BINARY, ParameterType::BINARY, ParameterType::BINARY, ParameterType::INTEGER, ArrayParameterType::STRING,
                ArrayParameterType::BINARY, ParameterType::STRING, ParameterType::INTEGER]
        );

        return $this->paymentPage($rows, $limit);
    }

    public function pendingRefunds(string $salesChannelId, array $methods, int $limit, int $after): array
    {
        $live = Uuid::fromHexToBytes(Defaults::LIVE_VERSION);
        $rows = $this->database->fetchAllAssociative(
            'SELECT queued.sequence_id, queued.order_id, queued.plenty_order_id, MIN(payment.id) AS transaction_id
             FROM webwikinger_plenty_order_outbox AS queued
             INNER JOIN order_transaction AS payment ON payment.order_id = queued.order_id
                AND payment.order_version_id = ? AND payment.version_id = ?
             WHERE queued.sales_channel_id = ? AND queued.plenty_order_id IS NOT NULL AND queued.sequence_id > ?
                AND queued.legacy_external_order_id IS NULL AND payment.payment_method_id IN (?)
                AND EXISTS (SELECT 1 FROM order_transaction_capture AS capture
                    INNER JOIN state_machine_state AS capture_state ON capture_state.id = capture.state_id
                    INNER JOIN order_transaction_capture_refund AS refund ON refund.capture_id = capture.id
                        AND refund.capture_version_id = capture.version_id AND refund.version_id = capture.version_id
                    INNER JOIN state_machine_state AS refund_state ON refund_state.id = refund.state_id
                    LEFT JOIN webwikinger_plenty_order_refund_receipt AS receipt ON receipt.refund_id = refund.id
                    WHERE capture.order_transaction_id = payment.id AND capture.order_transaction_version_id = payment.version_id
                        AND capture.version_id = payment.version_id AND capture_state.technical_name = ?
                        AND refund_state.technical_name = ? AND receipt.refund_id IS NULL)
             GROUP BY queued.sequence_id, queued.order_id, queued.plenty_order_id ORDER BY queued.sequence_id LIMIT ?',
            [$live, $live, Uuid::fromHexToBytes($salesChannelId), $after, array_map([Uuid::class, 'fromHexToBytes'], $methods),
                OrderTransactionCaptureStates::STATE_COMPLETED, OrderTransactionCaptureRefundStates::STATE_COMPLETED, $limit + 1],
            [ParameterType::BINARY, ParameterType::BINARY, ParameterType::BINARY, ParameterType::INTEGER, ArrayParameterType::BINARY,
                ParameterType::STRING, ParameterType::STRING, ParameterType::INTEGER]
        );

        return $this->paymentPage($rows, $limit);
    }

    private function paymentPage(array $rows, int $limit): array
    {
        $nextCursor = count($rows) > $limit ? (string) $rows[$limit - 1]['sequence_id'] : null;
        $entries = array_map(static fn (array $row): array => [
            'orderId' => Uuid::fromBytesToHex($row['order_id']),
            'transactionId' => Uuid::fromBytesToHex($row['transaction_id']),
            'plentyOrderId' => $row['plenty_order_id'],
        ], array_slice($rows, 0, $limit));

        return ['entries' => $entries, 'nextCursor' => $nextCursor];
    }

    public function confirmPayment(string $orderId, string $transactionId, string $plentyOrderId): ?array
    {
        $order = Uuid::fromHexToBytes($orderId);
        $transaction = Uuid::fromHexToBytes($transactionId);
        $live = Uuid::fromHexToBytes(Defaults::LIVE_VERSION);
        $this->database->executeStatement(
            'INSERT INTO webwikinger_plenty_order_payment_receipt (transaction_id, order_id, plenty_order_id)
             SELECT payment.id, queued.order_id, queued.plenty_order_id
             FROM webwikinger_plenty_order_outbox AS queued
             INNER JOIN order_transaction AS payment ON payment.order_id = queued.order_id
                AND payment.order_version_id = ? AND payment.version_id = ?
             INNER JOIN state_machine_state AS state ON state.id = payment.state_id
             WHERE queued.order_id = ? AND queued.plenty_order_id = ? AND payment.id = ? AND state.technical_name = ?
             ON DUPLICATE KEY UPDATE transaction_id = payment.id',
            [$live, $live, $order, $plentyOrderId, $transaction, OrderTransactionStates::STATE_PAID],
            [ParameterType::BINARY, ParameterType::BINARY, ParameterType::BINARY, ParameterType::STRING, ParameterType::BINARY, ParameterType::STRING]
        );

        $row = $this->database->fetchAssociative(
            'SELECT plenty_order_id, confirmed_at FROM webwikinger_plenty_order_payment_receipt WHERE transaction_id = ? AND order_id = ?',
            [$transaction, $order],
            [ParameterType::BINARY, ParameterType::BINARY]
        );
        if ($row === false || $row['plenty_order_id'] !== $plentyOrderId) {
            return null;
        }

        return ['orderId' => $orderId, 'transactionId' => $transactionId, 'plentyOrderId' => $plentyOrderId,
            'confirmedAt' => $row['confirmed_at']];
    }

    public function confirmCapture(string $orderId, string $captureId, string $plentyOrderId): ?array
    {
        $order = Uuid::fromHexToBytes($orderId);
        $capture = Uuid::fromHexToBytes($captureId);
        $live = Uuid::fromHexToBytes(Defaults::LIVE_VERSION);
        $this->database->executeStatement(
            'INSERT INTO webwikinger_plenty_order_capture_receipt (capture_id, order_id, plenty_order_id)
             SELECT capture.id, queued.order_id, queued.plenty_order_id
             FROM webwikinger_plenty_order_outbox AS queued
             INNER JOIN order_transaction AS payment ON payment.order_id = queued.order_id
                AND payment.order_version_id = ? AND payment.version_id = ?
             INNER JOIN order_transaction_capture AS capture ON capture.order_transaction_id = payment.id
                AND capture.order_transaction_version_id = payment.version_id AND capture.version_id = payment.version_id
             INNER JOIN state_machine_state AS state ON state.id = capture.state_id
             WHERE queued.order_id = ? AND queued.plenty_order_id = ? AND capture.id = ? AND state.technical_name = ?
             ON DUPLICATE KEY UPDATE capture_id = capture.id',
            [$live, $live, $order, $plentyOrderId, $capture, OrderTransactionCaptureStates::STATE_COMPLETED],
            [ParameterType::BINARY, ParameterType::BINARY, ParameterType::BINARY, ParameterType::STRING, ParameterType::BINARY, ParameterType::STRING]
        );

        $row = $this->database->fetchAssociative(
            'SELECT plenty_order_id, confirmed_at FROM webwikinger_plenty_order_capture_receipt WHERE capture_id = ? AND order_id = ?',
            [$capture, $order],
            [ParameterType::BINARY, ParameterType::BINARY]
        );
        if ($row === false || $row['plenty_order_id'] !== $plentyOrderId) {
            return null;
        }

        return ['orderId' => $orderId, 'captureId' => $captureId, 'plentyOrderId' => $plentyOrderId,
            'confirmedAt' => $row['confirmed_at']];
    }

    public function confirmRefund(string $orderId, string $refundId, string $plentyOrderId, string $plentyCreditNoteId): ?array
    {
        $order = Uuid::fromHexToBytes($orderId);
        $refund = Uuid::fromHexToBytes($refundId);
        $live = Uuid::fromHexToBytes(Defaults::LIVE_VERSION);
        $this->database->executeStatement(
            'INSERT INTO webwikinger_plenty_order_refund_receipt (refund_id, order_id, plenty_order_id, plenty_credit_note_id)
             SELECT refund.id, queued.order_id, queued.plenty_order_id, ?
             FROM webwikinger_plenty_order_outbox AS queued
             INNER JOIN order_transaction AS payment ON payment.order_id = queued.order_id
                AND payment.order_version_id = ? AND payment.version_id = ?
             INNER JOIN order_transaction_capture AS capture ON capture.order_transaction_id = payment.id
                AND capture.order_transaction_version_id = payment.version_id AND capture.version_id = payment.version_id
             INNER JOIN state_machine_state AS capture_state ON capture_state.id = capture.state_id
             INNER JOIN order_transaction_capture_refund AS refund ON refund.capture_id = capture.id
                AND refund.capture_version_id = capture.version_id AND refund.version_id = capture.version_id
             INNER JOIN state_machine_state AS refund_state ON refund_state.id = refund.state_id
             WHERE queued.order_id = ? AND queued.plenty_order_id = ? AND refund.id = ?
                AND capture_state.technical_name = ? AND refund_state.technical_name = ?
             ON DUPLICATE KEY UPDATE confirmed_at = webwikinger_plenty_order_refund_receipt.confirmed_at',
            [$plentyCreditNoteId, $live, $live, $order, $plentyOrderId, $refund, OrderTransactionCaptureStates::STATE_COMPLETED,
                OrderTransactionCaptureRefundStates::STATE_COMPLETED],
            [ParameterType::STRING, ParameterType::BINARY, ParameterType::BINARY, ParameterType::BINARY, ParameterType::STRING,
                ParameterType::BINARY, ParameterType::STRING, ParameterType::STRING]
        );

        $row = $this->database->fetchAssociative(
            'SELECT plenty_order_id, plenty_credit_note_id, confirmed_at
             FROM webwikinger_plenty_order_refund_receipt WHERE refund_id = ? AND order_id = ?',
            [$refund, $order],
            [ParameterType::BINARY, ParameterType::BINARY]
        );
        if ($row === false || $row['plenty_order_id'] !== $plentyOrderId || $row['plenty_credit_note_id'] !== $plentyCreditNoteId) {
            return null;
        }

        return ['orderId' => $orderId, 'refundId' => $refundId, 'plentyOrderId' => $plentyOrderId,
            'plentyCreditNoteId' => $plentyCreditNoteId, 'confirmedAt' => $row['confirmed_at']];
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
            'SELECT outbox.sequence_id, outbox.order_id, outbox.plenty_order_id, outbox.plenty_system_id,
                    outbox.queued_at, outbox.confirmed_at, shop_order.order_number,
                    (SELECT MAX(receipt.confirmed_at) FROM webwikinger_plenty_order_payment_receipt AS receipt
                        WHERE receipt.order_id = outbox.order_id) AS payment_confirmed_at,
                    (SELECT MAX(receipt.confirmed_at) FROM webwikinger_plenty_order_capture_receipt AS receipt
                        WHERE receipt.order_id = outbox.order_id) AS capture_confirmed_at,
                    (SELECT MAX(receipt.confirmed_at) FROM webwikinger_plenty_order_refund_receipt AS receipt
                        WHERE receipt.order_id = outbox.order_id) AS refund_confirmed_at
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
                ...($row['plenty_system_id'] === null ? [] : ['plentySystemId' => (int) $row['plenty_system_id']]),
                'queuedAt' => $row['queued_at'],
                'confirmedAt' => $row['confirmed_at'],
                'paymentConfirmedAt' => max($row['payment_confirmed_at'], $row['capture_confirmed_at']),
                'refundConfirmedAt' => $row['refund_confirmed_at'],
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
            'SELECT sales_channel_id, plenty_order_id, queued_at, confirmed_at, legacy_external_order_id, plenty_system_id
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
            ...($row['plenty_system_id'] === null ? [] : ['plentySystemId' => (int) $row['plenty_system_id']]),
            ...($row['legacy_external_order_id'] === null ? [] : ['legacyExternalOrderId' => $row['legacy_external_order_id']]),
        ];
    }

    public function adoptLegacy(string $orderId, string $channelId, int $plentyClientId, int $plentyOrderId, string $orderNumber,
        ?int $plentySystemId = null): ?array
    {
        try {
            $this->database->executeStatement(
                'INSERT INTO webwikinger_plenty_order_outbox
                    (order_id, sales_channel_id, plenty_order_id, legacy_external_order_id, confirmed_at, plenty_system_id)
                 SELECT shop_order.id, shop_order.sales_channel_id, :orderId, shop_order.order_number, CURRENT_TIMESTAMP(3), :system
                 FROM `order` AS shop_order
                 WHERE shop_order.id = :shopOrder AND shop_order.version_id = :live AND shop_order.sales_channel_id = :channel
                    AND BINARY shop_order.order_number = BINARY :orderNumber
                    AND EXISTS (SELECT 1 FROM hashtages_orders AS legacy WHERE legacy.shopwareOrderId = :shopUuid
                        AND legacy.plentyId = :client AND legacy.plentymarketsOrderId = :orderId)
                    AND NOT EXISTS (SELECT 1 FROM hashtages_orders AS legacy WHERE legacy.shopwareOrderId = :shopUuid
                        AND (legacy.plentyId <> :client OR legacy.plentymarketsOrderId <> :orderId))
                 ON DUPLICATE KEY UPDATE
                    legacy_external_order_id = IF(webwikinger_plenty_order_outbox.sales_channel_id = :channel
                        AND (plenty_order_id IS NULL OR plenty_order_id = :orderId)
                        AND (plenty_system_id IS NULL OR :system IS NULL OR plenty_system_id = :system),
                        COALESCE(legacy_external_order_id, :orderNumber), legacy_external_order_id),
                    confirmed_at = IF(webwikinger_plenty_order_outbox.sales_channel_id = :channel AND plenty_order_id IS NULL,
                        CURRENT_TIMESTAMP(3), confirmed_at),
                    plenty_order_id = IF(webwikinger_plenty_order_outbox.sales_channel_id = :channel AND plenty_order_id IS NULL,
                        :orderId, plenty_order_id),
                    plenty_system_id = IF(webwikinger_plenty_order_outbox.sales_channel_id = :channel AND plenty_order_id = :orderId
                        AND BINARY legacy_external_order_id = BINARY :orderNumber, COALESCE(plenty_system_id, :system), plenty_system_id)',
                ['shopOrder' => Uuid::fromHexToBytes($orderId), 'live' => Uuid::fromHexToBytes(Defaults::LIVE_VERSION),
                    'channel' => Uuid::fromHexToBytes($channelId), 'shopUuid' => $orderId, 'client' => $plentyClientId,
                    'orderId' => $plentyOrderId, 'orderNumber' => $orderNumber, 'system' => $plentySystemId],
                ['shopOrder' => ParameterType::BINARY, 'live' => ParameterType::BINARY, 'channel' => ParameterType::BINARY,
                    'shopUuid' => ParameterType::STRING, 'client' => ParameterType::INTEGER, 'orderId' => ParameterType::INTEGER,
                    'orderNumber' => ParameterType::STRING, 'system' => $plentySystemId === null ? ParameterType::NULL : ParameterType::INTEGER]
            );
        } catch (TableNotFoundException) {
            return null;
        }
        $saved = $this->reference($orderId);
        if (($saved['salesChannelId'] ?? null) !== $channelId || ($saved['plentyOrderId'] ?? null) !== (string) $plentyOrderId
            || ($saved['legacyExternalOrderId'] ?? null) !== $orderNumber
            || ($plentySystemId !== null && ($saved['plentySystemId'] ?? null) !== $plentySystemId)) {
            return null;
        }

        return $saved;
    }

    public function legacySource(string $orderId): ?array
    {
        try {
            $matches = $this->database->fetchAllAssociative(
                'SELECT DISTINCT legacy.plentyId, legacy.plentymarketsOrderId FROM hashtages_orders AS legacy
                 INNER JOIN `order` AS shop_order ON shop_order.id = ? AND shop_order.version_id = ?
                 WHERE legacy.shopwareOrderId = ? LIMIT 2',
                [Uuid::fromHexToBytes($orderId), Uuid::fromHexToBytes(Defaults::LIVE_VERSION), $orderId],
                [ParameterType::BINARY, ParameterType::BINARY, ParameterType::STRING]
            );
        } catch (TableNotFoundException) {
            return null;
        }
        if (count($matches) !== 1) {
            return $matches === [] ? null : ['conflict' => true];
        }

        return ['shopwareOrderId' => $orderId, 'plentyId' => (int) $matches[0]['plentyId'],
            'plentymarketsOrderId' => (int) $matches[0]['plentymarketsOrderId']];
    }

    public function legacyCandidates(string $channelId, int $limit, ?string $before): array
    {
        $parameters = ['channel' => Uuid::fromHexToBytes($channelId), 'live' => Uuid::fromHexToBytes(Defaults::LIVE_VERSION),
            'limit' => $limit + 1];
        $types = ['channel' => ParameterType::BINARY, 'live' => ParameterType::BINARY, 'limit' => ParameterType::INTEGER];
        $cursorFilter = '';
        if ($before !== null) {
            $cursorFilter = ' AND shop_order.id < :before';
            $parameters['before'] = Uuid::fromHexToBytes($before);
            $types['before'] = ParameterType::BINARY;
        }
        try {
            $rows = $this->database->fetchAllAssociative(
                'SELECT shop_order.id AS order_id, shop_order.order_number, shop_order.order_date_time,
                        COUNT(DISTINCT legacy.plentyId, legacy.plentymarketsOrderId) AS receipt_count,
                        MIN(legacy.plentyId) AS legacy_client, MIN(legacy.plentymarketsOrderId) AS legacy_order,
                        outbox.sales_channel_id AS confirmed_channel, outbox.plenty_order_id AS confirmed_order,
                        outbox.legacy_external_order_id AS confirmed_legacy_number
                 FROM hashtages_orders AS legacy
                 INNER JOIN `order` AS shop_order ON shop_order.id = UNHEX(legacy.shopwareOrderId)
                    AND shop_order.version_id = :live AND shop_order.sales_channel_id = :channel
                 LEFT JOIN webwikinger_plenty_order_outbox AS outbox ON outbox.order_id = shop_order.id
                 WHERE CHAR_LENGTH(legacy.shopwareOrderId) = 32' . $cursorFilter . '
                 GROUP BY shop_order.id, shop_order.order_number, shop_order.order_date_time,
                    outbox.sales_channel_id, outbox.plenty_order_id, outbox.legacy_external_order_id
                 ORDER BY shop_order.id DESC LIMIT :limit',
                $parameters,
                $types,
            );
        } catch (TableNotFoundException $error) {
            if (!str_contains($error->getMessage(), 'hashtages_orders')) {
                throw $error;
            }

            return ['sourceAvailable' => false, 'entries' => [], 'nextCursor' => null];
        }

        $entries = array_map(fn (array $row): array => $this->legacyCandidate($row, $parameters['channel']), array_slice($rows, 0, $limit));
        $nextCursor = count($rows) > $limit ? $entries[$limit - 1]['orderId'] : null;

        return ['sourceAvailable' => true, 'entries' => $entries, 'nextCursor' => $nextCursor];
    }

    private function legacyCandidate(array $row, string $channel): array
    {
        $client = (int) $row['legacy_client'];
        $order = (int) $row['legacy_order'];
        $number = $row['order_number'];
        $validReceipt = (int) $row['receipt_count'] === 1 && $client > 0 && $client <= 2147483647 && $order > 0 && $order <= 2147483647;
        $conflict = !$validReceipt || ($row['confirmed_channel'] !== null && $row['confirmed_channel'] !== $channel)
            || ($row['confirmed_order'] !== null && (string) $row['confirmed_order'] !== (string) $order)
            || ($row['confirmed_legacy_number'] !== null && $row['confirmed_legacy_number'] !== $number);
        $status = $conflict ? 'conflict' : ($row['confirmed_legacy_number'] !== null && $row['confirmed_order'] !== null ? 'referenced' : 'candidate');

        return ['orderId' => Uuid::fromBytesToHex($row['order_id']), 'orderNumber' => $number, 'orderedAt' => $row['order_date_time'],
            'plentyClientId' => $validReceipt ? $client : null, 'plentyOrderId' => $validReceipt ? $order : null, 'status' => $status];
    }

    public function confirm(string $orderId, string $plentyOrderId, ?string $channelId = null, ?int $plentySystemId = null): ?array
    {
        $this->database->executeStatement(
            'UPDATE webwikinger_plenty_order_outbox
             SET confirmed_at = IF(plenty_order_id IS NULL, CURRENT_TIMESTAMP(3), confirmed_at),
                plenty_order_id = :target, plenty_system_id = COALESCE(plenty_system_id, :system)
             WHERE order_id = :order AND (:channel IS NULL OR sales_channel_id = :channel)
                AND (plenty_order_id IS NULL OR (plenty_order_id = :target AND plenty_system_id IS NULL AND :system IS NOT NULL))',
            ['target' => $plentyOrderId, 'order' => Uuid::fromHexToBytes($orderId), 'system' => $plentySystemId,
                'channel' => $channelId === null ? null : Uuid::fromHexToBytes($channelId)],
            ['target' => ParameterType::STRING, 'order' => ParameterType::BINARY,
                'system' => $plentySystemId === null ? ParameterType::NULL : ParameterType::INTEGER,
                'channel' => $channelId === null ? ParameterType::NULL : ParameterType::BINARY]
        );

        return $this->reference($orderId);
    }
}

<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace WebwikingerShopware\Jobs;

use InvalidArgumentException;
use Plenty\Modules\Order\Contracts\OrderRepositoryContract;
use Plenty\Modules\Plugin\DataBase\Contracts\DataBase;
use RuntimeException;
use WebwikingerShopware\Models\LegacyOrderReference;
use WebwikingerShopware\Setup\ConnectionLifecycle;
use WebwikingerShopware\Setup\DraftRepository;

class LegacyOrderRepository
{
    public function __construct(
        private DataBase $database,
        private OrderRepositoryContract $orders,
        private DraftRepository $drafts,
        private ConnectionLifecycle $lifecycle
    ) {
    }

    public function find(int $orderId): ?LegacyOrderReference
    {
        $id = self::id($orderId);
        $row = $this->database->query(LegacyOrderReference::class)->where('id', '=', $id)->get()[0] ?? null;

        return $row instanceof LegacyOrderReference && $row->plentyOrderId === $orderId ? $row : null;
    }

    public function adopt(string $key, array $receipt): array
    {
        $number = $receipt['orderNumber'] ?? null;
        $id = $receipt['plentyOrderId'] ?? null;
        if (!ShipmentOrder::validId($id) || !is_string($number) || strlen($number) > 120 || $number === ''
            || trim($number) !== $number || preg_match('/[\x00-\x1f\x7f]/', $number) === 1
            || preg_match('/\Aww-sw-[0-9a-f]{32}\z/', $number) === 1
            || !self::hex($receipt['revision'] ?? null, 64) || !self::hex($receipt['installationId'] ?? null, 32)
            || !self::hex($receipt['shopwareOrderId'] ?? null, 32) || !self::hex($receipt['salesChannelId'] ?? null, 32)
            || (array_key_exists('stateVersion', $receipt) && !self::hex($receipt['stateVersion'], 64))) {
            throw new InvalidArgumentException('legacy_order_reference_invalid');
        }
        $owner = $this->lifecycle->beginWrite(ConnectionLifecycle::SHIPMENTS, $key);
        $orderArea = ConnectionLifecycle::SHIPMENTS . '-order-' . $id;
        $orderLock = null;
        try {
            $orderLock = $this->lifecycle->acquire('legacy-orders', [$orderArea]);
            if ($orderLock === null) {
                throw new RuntimeException('legacy_order_update_in_progress');
            }
            $connection = $this->lifecycle->find($key);
            if ($connection?->status !== 'paused' || $connection->revision !== $receipt['revision']
                || $connection->targetIdentity !== $receipt['installationId']
                || (isset($receipt['stateVersion']) && $connection->stateVersion !== $receipt['stateVersion'])) {
                throw new RuntimeException('legacy_order_connection_conflict');
            }
            $configuration = $this->drafts->get($connection->revision)?->configuration;
            $order = $this->orders->findById($id, ['properties'])?->toArray();
            $referrer = $order['referrerId'] ?? null;
            if (($order['id'] ?? null) !== $id || ($order['typeId'] ?? null) !== 1
                || ($order['plentyId'] ?? null) !== ($configuration['plentyClientId'] ?? null)
                || !(is_int($referrer) || is_float($referrer)) || $referrer <= 0
                || ShipmentOrder::externalOrderNumber($order) !== $number) {
                throw new InvalidArgumentException('legacy_order_source_unverified');
            }
            $mapped = array_filter($configuration['channelAssignments'] ?? [], static fn (array $assignment): bool =>
                (float) $assignment['plentyReferrerId'] === (float) $referrer
                && $assignment['shopwareSalesChannelId'] === $receipt['salesChannelId']);
            if (count($mapped) !== 1) {
                throw new InvalidArgumentException('legacy_order_channel_mismatch');
            }
            $fields = ['connectionKey' => $key, 'installationId' => $receipt['installationId'],
                'salesChannelId' => $receipt['salesChannelId'], 'shopwareOrderId' => $receipt['shopwareOrderId'],
                'orderNumber' => $number, 'plentyOrderId' => $id];
            $prior = $this->find($id);
            if ($prior !== null) {
                if ($prior->receipt() !== $fields) {
                    throw new RuntimeException('legacy_order_reference_conflict');
                }

                return $fields;
            }
            $record = pluginApp(LegacyOrderReference::class);
            $record->id = self::id($id);
            $record->connectionKey = $key;
            $record->installationId = $receipt['installationId'];
            $record->salesChannelId = $receipt['salesChannelId'];
            $record->shopwareOrderId = $receipt['shopwareOrderId'];
            $record->orderNumber = $number;
            $record->plentyOrderId = $id;
            $current = $this->lifecycle->find($key);
            if ($current?->status !== 'paused' || $current->stateVersion !== $connection->stateVersion
                || !$this->lifecycle->holds('legacy-orders', [$orderArea], $orderLock)
                || !$this->lifecycle->holds($key, [ConnectionLifecycle::SHIPMENTS], $owner)
                || !($this->database->save($record) instanceof LegacyOrderReference)) {
                throw new RuntimeException('legacy_order_reference_save_failed');
            }

            return $fields;
        } finally {
            if ($orderLock !== null) {
                $this->lifecycle->release('legacy-orders', [$orderArea], $orderLock);
            }
            $this->lifecycle->release($key, [ConnectionLifecycle::SHIPMENTS], $owner);
        }
    }

    private static function hex($value, int $length): bool
    {
        return is_string($value) && preg_match('/\A[a-f0-9]{' . $length . '}\z/', $value) === 1;
    }

    private static function id(int $orderId): string
    {
        return hash('sha256', 'legacy-order:' . $orderId);
    }
}

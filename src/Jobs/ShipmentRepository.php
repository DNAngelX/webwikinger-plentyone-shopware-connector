<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace WebwikingerShopware\Jobs;

use InvalidArgumentException;
use Plenty\Modules\Order\Contracts\OrderRepositoryContract;
use Plenty\Modules\Plugin\DataBase\Contracts\DataBase;
use RuntimeException;
use WebwikingerShopware\Models\ConnectionState;
use WebwikingerShopware\Models\OrderStatusExport;
use WebwikingerShopware\Models\ShipmentExport;
use WebwikingerShopware\Setup\ConnectionLifecycle;
use WebwikingerShopware\Setup\DraftRepository;

class ShipmentRepository
{
    public function __construct(
        private DataBase $database,
        private OrderRepositoryContract $orders,
        private DraftRepository $drafts,
        private ConnectionLifecycle $lifecycle
    ) {
    }

    public function queue(?string $key, int $sourceOrderId, string $requestKey, string $action = 'shipment'): ?array
    {
        $source = $this->orders->findById($sourceOrderId, ['properties', 'orderReferences']);
        if ($source === null) {
            throw new InvalidArgumentException('shipment_source_invalid');
        }
        $source = $source->toArray();
        if (($source['id'] ?? null) !== $sourceOrderId) {
            throw new InvalidArgumentException('shipment_source_invalid');
        }
        $saleId = ShipmentOrder::saleId($source, $action);
        $sale = $sourceOrderId === $saleId ? $source : $this->orders->findById($saleId, ['properties'])?->toArray();
        $scope = ShipmentOrder::scope($source, $sale ?? [], $action);
        $key = $key ?? $this->connectionFor($scope, $action);
        if ($key === null) {
            return null;
        }

        $owner = $this->lifecycle->beginWrite(ConnectionLifecycle::SHIPMENTS, $key);
        try {
            $connection = $this->lifecycle->find($key);
            $channel = $connection === null ? null : $this->channel($scope, $connection, $action);
            if ($channel === null) {
                throw new InvalidArgumentException('shipment_connection_scope_mismatch');
            }
            $model = $action === 'shipment' ? ShipmentExport::class : OrderStatusExport::class;
            $identity = $key . ':' . $sourceOrderId . ':' . $requestKey;
            $id = hash('sha256', $action === 'shipment' ? $identity : $action . ':' . $identity);
            $prior = $this->get($key, $id, $model);
            if ($prior !== null) {
                return $this->entry($prior);
            }

            $shipment = pluginApp($model);
            $shipment->id = $id;
            $shipment->connectionKey = $key;
            $shipment->salesChannelId = $channel;
            $shipment->shopwareOrderId = $scope['shopwareOrderId'];
            $shipment->plentyOrderId = $scope['plentyOrderId'];
            $shipment->sourceOrderId = $sourceOrderId;
            $shipment->createdAt = time();
            if ($shipment instanceof OrderStatusExport) {
                $shipment->action = $action;
                $shipment->sourceStatus = (string) $scope['sourceStatus'];
            }
            $this->save($shipment);

            return $this->entry($shipment);
        } finally {
            $this->lifecycle->release($key, [ConnectionLifecycle::SHIPMENTS], $owner);
        }
    }

    public function pending(string $key, string $channel, string $after, bool $statuses = false): array
    {
        $model = $statuses ? OrderStatusExport::class : ShipmentExport::class;
        $rows = $this->database->query($model)->where('connectionKey', '=', $key)
            ->where('salesChannelId', '=', $channel)->where('confirmedAt', '=', 0)->where('id', '>', $after)
            ->orderBy('id', 'asc')->limit(26)->get();
        $rows = array_values(array_filter($rows, static fn ($row): bool => $row instanceof ShipmentExport));

        return ['connectionKey' => $key, 'salesChannelId' => $channel,
            'entries' => array_map(fn (ShipmentExport $row): array => $this->entry($row), array_slice($rows, 0, 25)),
            'nextCursor' => count($rows) > 25 ? $rows[24]->id : null];
    }

    public function confirm(string $key, string $id, string $revision, bool $statuses = false): array
    {
        $owner = $this->lifecycle->beginWrite(ConnectionLifecycle::SHIPMENTS, $key);
        try {
            $connection = $this->lifecycle->find($key);
            $job = $this->get($key, $id, $statuses ? OrderStatusExport::class : ShipmentExport::class);
            if ($job === null || $connection?->status !== 'active' || $connection->revision !== $revision) {
                throw new RuntimeException('shipment_confirmation_conflict');
            }
            if ($job->confirmedAt === 0) {
                $job->confirmedAt = time();
                $this->save($job);
            }

            return $this->entry($job);
        } finally {
            $this->lifecycle->release($key, [ConnectionLifecycle::SHIPMENTS], $owner);
        }
    }

    private function connectionFor(array $scope, string $action): ?string
    {
        $key = null;
        foreach (['active', 'paused'] as $status) {
            for ($page = 1; ; $page++) {
                $rows = $this->database->query(ConnectionState::class)->where('status', '=', $status)
                    ->orderBy('connectionKey', 'asc')->forPage($page, 25)->get();
                foreach ($rows as $connection) {
                    if ($connection instanceof ConnectionState && $this->channel($scope, $connection, $action) !== null) {
                        if ($key !== null) {
                            throw new InvalidArgumentException('shipment_connection_ambiguous');
                        }
                        $key = $connection->connectionKey;
                    }
                }
                if (count($rows) < 25) {
                    break;
                }
            }
        }

        return $key;
    }

    private function channel(array $scope, ConnectionState $connection, string $action): ?string
    {
        if (!in_array($connection->status, ['active', 'paused'], true)) {
            return null;
        }
        $draft = $this->drafts->get($connection->revision);

        return $draft === null ? null : ShipmentOrder::channel($scope, $draft->configuration, $action);
    }

    private function get(string $key, string $id, string $model): ?ShipmentExport
    {
        $row = $this->database->query($model)->where('id', '=', $id)->where('connectionKey', '=', $key)->get()[0] ?? null;

        return $row instanceof ShipmentExport ? $row : null;
    }

    private function save(ShipmentExport $shipment): void
    {
        if (!($this->database->save($shipment) instanceof ShipmentExport)) {
            throw new RuntimeException('shipment_save_failed');
        }
    }

    private function entry(ShipmentExport $shipment): array
    {
        $entry = ['id' => $shipment->id, 'salesChannelId' => $shipment->salesChannelId, 'shopwareOrderId' => $shipment->shopwareOrderId,
            'plentyOrderId' => $shipment->plentyOrderId, 'sourceOrderId' => $shipment->sourceOrderId,
            'createdAt' => $shipment->createdAt, 'confirmedAt' => $shipment->confirmedAt];
        if ($shipment instanceof OrderStatusExport) {
            $entry += ['action' => $shipment->action, 'sourceStatus' => (float) $shipment->sourceStatus];
        }

        return $entry;
    }
}

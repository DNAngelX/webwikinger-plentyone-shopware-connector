<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace WebwikingerShopware\Jobs;

use InvalidArgumentException;
use Plenty\Modules\Order\Contracts\OrderRepositoryContract;
use Plenty\Modules\Plugin\DataBase\Contracts\DataBase;
use RuntimeException;
use WebwikingerShopware\Models\ConnectionState;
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

    public function queue(?string $key, int $sourceOrderId, string $requestKey): ?array
    {
        $source = $this->orders->findById($sourceOrderId, ['properties', 'orderReferences']);
        if ($source === null) {
            throw new InvalidArgumentException('shipment_source_invalid');
        }
        $source = $source->toArray();
        if (($source['id'] ?? null) !== $sourceOrderId) {
            throw new InvalidArgumentException('shipment_source_invalid');
        }
        $saleId = ShipmentOrder::saleId($source);
        $sale = $sourceOrderId === $saleId ? $source : $this->orders->findById($saleId, ['properties'])?->toArray();
        $scope = ShipmentOrder::scope($source, $sale ?? []);
        $key = $key ?? $this->connectionFor($scope);
        if ($key === null) {
            return null;
        }

        $owner = $this->lifecycle->beginWrite(ConnectionLifecycle::SHIPMENTS, $key);
        try {
            $connection = $this->lifecycle->find($key);
            $channel = $connection === null ? null : $this->channel($scope, $connection);
            if ($channel === null) {
                throw new InvalidArgumentException('shipment_connection_scope_mismatch');
            }
            $id = hash('sha256', $key . ':' . $sourceOrderId . ':' . $requestKey);
            $prior = $this->get($key, $id);
            if ($prior !== null) {
                return $this->entry($prior);
            }

            $shipment = pluginApp(ShipmentExport::class);
            $shipment->id = $id;
            $shipment->connectionKey = $key;
            $shipment->salesChannelId = $channel;
            $shipment->shopwareOrderId = $scope['shopwareOrderId'];
            $shipment->plentyOrderId = $scope['plentyOrderId'];
            $shipment->sourceOrderId = $sourceOrderId;
            $shipment->createdAt = time();
            $this->save($shipment);

            return $this->entry($shipment);
        } finally {
            $this->lifecycle->release($key, [ConnectionLifecycle::SHIPMENTS], $owner);
        }
    }

    public function pending(string $key, string $channel, string $after): array
    {
        $rows = $this->database->query(ShipmentExport::class)->where('connectionKey', '=', $key)
            ->where('salesChannelId', '=', $channel)->where('confirmedAt', '=', 0)->where('id', '>', $after)
            ->orderBy('id', 'asc')->limit(26)->get();
        $rows = array_values(array_filter($rows, static fn ($row): bool => $row instanceof ShipmentExport));

        return ['connectionKey' => $key, 'salesChannelId' => $channel,
            'entries' => array_map(fn (ShipmentExport $row): array => $this->entry($row), array_slice($rows, 0, 25)),
            'nextCursor' => count($rows) > 25 ? $rows[24]->id : null];
    }

    public function confirm(string $key, string $id, string $revision): array
    {
        $owner = $this->lifecycle->beginWrite(ConnectionLifecycle::SHIPMENTS, $key);
        try {
            $connection = $this->lifecycle->find($key);
            $job = $this->get($key, $id);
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

    private function connectionFor(array $scope): ?string
    {
        $key = null;
        foreach (['active', 'paused'] as $status) {
            for ($page = 1; ; $page++) {
                $rows = $this->database->query(ConnectionState::class)->where('status', '=', $status)
                    ->orderBy('connectionKey', 'asc')->forPage($page, 25)->get();
                foreach ($rows as $connection) {
                    if ($connection instanceof ConnectionState && $this->channel($scope, $connection) !== null) {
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

    private function channel(array $scope, ConnectionState $connection): ?string
    {
        if (!in_array($connection->status, ['active', 'paused'], true)) {
            return null;
        }
        $draft = $this->drafts->get($connection->revision);

        return $draft === null ? null : ShipmentOrder::channel($scope, $draft->configuration);
    }

    private function get(string $key, string $id): ?ShipmentExport
    {
        $row = $this->database->query(ShipmentExport::class)->where('id', '=', $id)->where('connectionKey', '=', $key)->get()[0] ?? null;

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
        return ['id' => $shipment->id, 'salesChannelId' => $shipment->salesChannelId, 'shopwareOrderId' => $shipment->shopwareOrderId,
            'plentyOrderId' => $shipment->plentyOrderId, 'sourceOrderId' => $shipment->sourceOrderId,
            'createdAt' => $shipment->createdAt, 'confirmedAt' => $shipment->confirmedAt];
    }
}

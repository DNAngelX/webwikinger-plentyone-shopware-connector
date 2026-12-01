<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace WebwikingerShopware\Jobs;

use InvalidArgumentException;
use Plenty\Modules\Order\Contracts\OrderRepositoryContract;
use Plenty\Modules\Plugin\DataBase\Contracts\DataBase;
use RuntimeException;
use WebwikingerShopware\Models\ConnectionState;
use WebwikingerShopware\Models\OrderDocumentExport;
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
        private ConnectionLifecycle $lifecycle,
        private LegacyOrderRepository $legacyOrders
    ) {
    }

    public function queue(?string $key, int $sourceOrderId, string $requestKey, string $action = 'shipment', ?int $documentId = null): ?array
    {
        $scope = $this->scope($sourceOrderId, $action);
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
            $model = match (true) {
                $documentId !== null => OrderDocumentExport::class,
                $action === 'shipment' => ShipmentExport::class,
                default => OrderStatusExport::class,
            };
            $identity = $key . ':' . $sourceOrderId . ':' . ($action === 'amazonPayReference' ? '' : $requestKey);
            $id = hash('sha256', $documentId !== null ? 'document:' . $key . ':' . $documentId
                : ($action === 'shipment' ? $identity : $action . ':' . $identity));
            $prior = $this->get($key, $id, $model);
            if ($prior !== null) {
                if ($prior instanceof OrderDocumentExport && ($prior->sourceOrderId !== $sourceOrderId || $prior->documentType !== $action)) {
                    throw new InvalidArgumentException('document_source_unverified');
                }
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
            if ($shipment instanceof OrderDocumentExport) {
                pluginApp(OrderDocumentSource::class)->get($sourceOrderId, $documentId, $action);
                $shipment->documentId = $documentId;
                $shipment->documentType = $action;
            }
            $this->save($shipment);

            return $this->entry($shipment);
        } finally {
            $this->lifecycle->release($key, [ConnectionLifecycle::SHIPMENTS], $owner);
        }
    }

    public function pending(string $key, string $channel, string $after, string $kind = 'shipments'): array
    {
        $model = self::model($kind);
        $rows = $this->database->query($model)->where('connectionKey', '=', $key)
            ->where('salesChannelId', '=', $channel)->where('confirmedAt', '=', 0)->where('id', '>', $after)
            ->orderBy('id', 'asc')->limit(26)->get();
        $rows = array_values(array_filter($rows, static fn ($row): bool => $row instanceof ShipmentExport));

        return ['connectionKey' => $key, 'salesChannelId' => $channel,
            'entries' => array_map(fn (ShipmentExport $row): array => $this->entry($row), array_slice($rows, 0, 25)),
            'nextCursor' => count($rows) > 25 ? $rows[24]->id : null];
    }

    public function confirm(string $key, string $id, string $revision, string $kind = 'shipments'): array
    {
        $owner = $this->lifecycle->beginWrite(ConnectionLifecycle::SHIPMENTS, $key);
        try {
            $connection = $this->lifecycle->find($key);
            $job = $this->get($key, $id, self::model($kind));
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

    public function document(string $key, string $id): array
    {
        $job = $this->get($key, $id, OrderDocumentExport::class);
        $connection = $this->lifecycle->find($key);
        if (!$job instanceof OrderDocumentExport || $job->confirmedAt !== 0 || $connection === null || $connection->connectionKey !== $key) {
            throw new InvalidArgumentException('document_queue_entry_missing');
        }
        $scope = $this->scope($job->sourceOrderId, $job->documentType);
        if ($scope['plentyOrderId'] !== $job->plentyOrderId || $scope['shopwareOrderId'] !== $job->shopwareOrderId
            || $this->channel($scope, $connection, $job->documentType) !== $job->salesChannelId) {
            throw new InvalidArgumentException('document_source_unverified');
        }

        return pluginApp(OrderDocumentSource::class)->pdf($job->sourceOrderId, $job->documentId, $job->documentType);
    }

    private function scope(int $sourceOrderId, string $action): array
    {
        $source = $this->orders->findById($sourceOrderId, ['properties', 'orderReferences'])?->toArray();
        if (($source['id'] ?? null) !== $sourceOrderId) {
            throw new InvalidArgumentException('shipment_source_invalid');
        }
        $saleId = ShipmentOrder::saleId($source, $action);
        $sale = $sourceOrderId === $saleId ? $source : $this->orders->findById($saleId, ['properties'])?->toArray();

        $reference = ShipmentOrder::externalOrderNumber($sale ?? []);
        $legacy = $reference !== null && preg_match('/\Aww-sw-[0-9a-f]{32}\z/', $reference) !== 1
            ? $this->legacyOrders->find($saleId) : null;

        return ShipmentOrder::scope($source, $sale ?? [], $action, $legacy);
    }

    private static function model(string $kind): string
    {
        return match ($kind) {
            'statuses' => OrderStatusExport::class,
            'documents' => OrderDocumentExport::class,
            default => ShipmentExport::class,
        };
    }

    private function connectionFor(array $scope, string $action): ?string
    {
        if (isset($scope['legacyConnectionKey'])) {
            $connection = $this->lifecycle->find($scope['legacyConnectionKey']);

            return $connection !== null && $this->channel($scope, $connection, $action) !== null ? $connection->connectionKey : null;
        }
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

        $channel = $draft === null ? null : ShipmentOrder::channel($scope, $draft->configuration, $action);
        if (isset($scope['legacyConnectionKey']) && ($connection->connectionKey !== $scope['legacyConnectionKey']
            || $connection->targetIdentity !== $scope['legacyInstallationId'] || $channel !== $scope['legacySalesChannelId'])) {
            return null;
        }

        return $channel;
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
            $entry['action'] = $shipment->action;
            if (in_array($shipment->action, ShipmentOrder::STATUS_ACTIONS, true)) {
                $entry['sourceStatus'] = (float) $shipment->sourceStatus;
            }
        }
        if ($shipment instanceof OrderDocumentExport) {
            $entry += ['documentId' => $shipment->documentId, 'documentType' => $shipment->documentType];
        }

        return $entry;
    }
}

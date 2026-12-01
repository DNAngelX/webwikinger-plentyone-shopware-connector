<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace WebwikingerShopware\Media;

use Plenty\Modules\Plugin\DataBase\Contracts\DataBase;
use Plenty\Modules\Plugin\DataBase\Contracts\Query;
use RuntimeException;
use WebwikingerShopware\Models\CatalogueRetry;
use WebwikingerShopware\Models\ImageQueueProduct;
use WebwikingerShopware\Models\SetupDraft;
use WebwikingerShopware\Setup\ConnectionLifecycle;

class ImageQueueRepository
{
    public function __construct(private DataBase $database, private ConnectionLifecycle $lifecycle)
    {
    }

    public function observe(SetupDraft $draft, array $batch): array
    {
        $key = $draft->connectionKey;
        $owner = $this->lifecycle->beginWrite(ConnectionLifecycle::IMAGE_QUEUE, $key);
        try {
            $state = $this->lifecycle->find($key);
            if ($state === null || $state->status !== 'active' || $state->revision !== $draft->revision
                || $state->stateVersion !== $batch['stateVersion'] || !($draft->configuration['jobs']['images'] ?? false)) {
                return ['error' => 'image_queue_revision_changed'];
            }
            $products = [];
            foreach ($batch['products'] as $entry) {
                $id = hash('sha256', $key . ':' . $entry['variationId'] . ':' . $entry['productId']);
                $products[$id] = $entry;
            }
            $stored = [];
            foreach ($this->database->query(ImageQueueProduct::class)->where('connectionKey', '=', $key)->whereIn('id', array_keys($products))->get() as $row) {
                $stored[$row->id] = $row;
            }
            foreach ($products as $id => $entry) {
                $current = $stored[$id] ?? pluginApp(ImageQueueProduct::class);
                if ($current->revision === $draft->revision && strcmp($current->observed, $entry['observed']) >= 0) {
                    continue;
                }
                $current->id = $id;
                $current->connectionKey = $key;
                $current->revision = $draft->revision;
                $current->variationId = $entry['variationId'];
                $current->productId = $entry['productId'];
                $current->productNumber = $entry['productNumber'];
                $current->observed = $entry['observed'];
                $current->entries = $entry['entries'];
                $current->entryCount = count($entry['entries']);
                $counts = [];
                foreach ($entry['entries'] as $image) {
                    $counts[$image['state']] = ($counts[$image['state']] ?? 0) + 1;
                }
                $current->waitingCount = $counts['waiting_for_product'] ?? 0;
                $current->readyCount = $counts['ready'] ?? 0;
                $current->failedCount = $counts['failed'] ?? 0;
                $current->confirmedCount = $counts['confirmed'] ?? 0;
                $current->detachCount = $counts['detach_ready'] ?? 0;
                if (!$this->lifecycle->holds($key, [ConnectionLifecycle::IMAGE_QUEUE], $owner)
                    || !$this->database->save($current) instanceof ImageQueueProduct) {
                    throw new RuntimeException('image_queue_observation_failed');
                }
            }

            return ['connectionKey' => $key, 'revision' => $draft->revision, 'accepted' => count($products)];
        } finally {
            $this->lifecycle->release($key, [ConnectionLifecycle::IMAGE_QUEUE], $owner);
        }
    }

    public function list(string $key, int $page, ?int $variationId, ?string $status): array
    {
        $state = $this->lifecycle->find($key);
        $revision = $state?->connectionKey === $key && !ConnectionLifecycle::retired($state->status) && $state->revision !== ''
            ? $state->revision : null;
        $result = ['connectionKey' => $key, 'revision' => $revision, 'status' => $state?->status ?? 'unconfigured',
            'page' => $page, 'total' => 0, 'observedAt' => null, 'products' => []];
        if ($revision === null) {
            return $result;
        }
        $latest = $this->query($key, $revision)->orderBy('observed', 'desc')->limit(1)->get()[0] ?? null;
        $query = $this->query($key, $revision)->where(ImageQueueInput::STATES[$status ?? ''] ?? 'entryCount', '>', 0);
        if ($variationId !== null) {
            $query->where('variationId', '=', $variationId);
        }
        $result['total'] = $query->getCountForPagination();
        $result['observedAt'] = $latest === null ? null : (int) substr($latest->observed, 0, 10);
        $retries = $this->retryStates($key, $revision, $state->stateVersion);
        foreach ($query->orderBy('observed', 'desc')->orderBy('id', 'asc')->forPage($page, 25)->get() as $row) {
            $entries = $status === null ? $row->entries : array_values(array_filter($row->entries, fn (array $entry): bool => $entry['state'] === $status));
            $result['products'][] = ['variationId' => $row->variationId, 'productId' => $row->productId, 'productNumber' => $row->productNumber,
                'observedAt' => (int) substr($row->observed, 0, 10), 'retryStatus' => $retries[$row->variationId] ?? null, 'entries' => $entries];
        }

        return $result;
    }

    private function retryStates(string $key, string $revision, string $version): array
    {
        $result = [];
        $rows = $this->database->query(CatalogueRetry::class)->where('connectionKey', '=', $key)->where('revision', '=', $revision)
            ->where('stateVersion', '=', $version)->where('job', '=', 'images')->whereIn('status', ['queued', 'running'])
            ->orderBy('updatedAt', 'desc')->limit(100)->get();
        foreach ($rows as $retry) {
            $status = $retry->status === 'running' && $retry->leaseUntil > time() ? 'running' : 'queued';
            foreach ($retry->variationIds as $variationId) {
                if (!isset($result[$variationId]) || $status === 'running') {
                    $result[$variationId] = $status;
                }
            }
        }

        return $result;
    }

    public function retryTargets(string $key, string $revision, array $ids): array
    {
        $result = [];
        foreach ($this->query($key, $revision)->whereIn('variationId', $ids)->where('entryCount', '>', 0)->get() as $row) {
            if ($row->entryCount > $row->confirmedCount) {
                $result[$row->variationId] = $row->variationId;
            }
        }

        return array_values($result);
    }

    private function query(string $key, string $revision): Query
    {
        return $this->database->query(ImageQueueProduct::class)->where('connectionKey', '=', $key)->where('revision', '=', $revision);
    }
}

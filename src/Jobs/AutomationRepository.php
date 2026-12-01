<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace WebwikingerShopware\Jobs;

use Plenty\Modules\Plugin\DataBase\Contracts\DataBase;
use Plenty\Plugin\CachingRepository;
use RuntimeException;
use WebwikingerShopware\Catalogue\RetryRepository;
use WebwikingerShopware\Models\AutomationState;
use WebwikingerShopware\Setup\ConnectionRepository;
use WebwikingerShopware\Setup\ConnectionLifecycle;
use WebwikingerShopware\Setup\DraftRepository;

class AutomationRepository
{
    private DataBase $database;
    private CachingRepository $cache;
    private ConnectionRepository $connections;
    private DraftRepository $drafts;
    private RetryRepository $retries;
    private RunRepository $runs;

    public function __construct(
        DataBase $database, CachingRepository $cache, ConnectionRepository $connections, DraftRepository $drafts, RetryRepository $retries,
        RunRepository $runs
    )
    {
        $this->database = $database;
        $this->cache = $cache;
        $this->connections = $connections;
        $this->drafts = $drafts;
        $this->retries = $retries;
        $this->runs = $runs;
    }

    public function status(string $key): array
    {
        $model = $this->find($key);
        $connection = $this->connections->status($key);
        $schedule = pluginApp(AutomationSchedule::class, ['data' => $model?->schedule ?? []]);

        return $this->report($key, $schedule, $connection, $this->available($connection), time());
    }

    public function execute(string $key, string $action, array $body): array
    {
        $lock = ConnectionLifecycle::lockKey(ConnectionLifecycle::AUTOMATION, $key);
        $owner = hash('sha256', uniqid($lock, true));
        if (!$this->cache->add($lock, $owner, 2)) {
            return ['error' => 'automation_update_in_progress'];
        }
        try {
            $model = $this->find($key);
            $schedule = pluginApp(AutomationSchedule::class, ['data' => $model?->schedule ?? []]);
            $previous = $schedule->data();
            $connection = $this->connections->status($key);
            if ($connection['connectionKey'] !== $key) {
                return ['error' => 'connection_key_mismatch'];
            }
            if (ConnectionLifecycle::retired($connection['status'])) {
                return $action === 'claim' ? ['connectionKey' => $key, 'claim' => null] : ['error' => 'connection_detached'];
            }
            $now = time();
            if ($action === 'settings' || $action === 'start') {
                $available = $this->available($connection);
                $error = $action === 'settings'
                    ? $schedule->configure(AutomationInput::settings($body), $now)
                    : $schedule->start(AutomationInput::start($body), $connection, $available, $now);
                $result = $error === null ? $this->report($key, $schedule, $connection, $available, $now) : ['error' => $error];
            } elseif ($action === 'claim') {
                $worker = AutomationInput::key($body, 'workerKey');
                $orderWrites = ($body['orderWrites'] ?? false) === true;
                $awaitingRetry = $connection['status'] === 'active' && $this->retries->awaitingWorker($key, $now);
                $claim = $schedule->claim($key, $worker, $connection, $this->available($connection), $orderWrites, $awaitingRetry, $now);
                $result = ['connectionKey' => $key, 'claim' => $claim];
            } else {
                $id = AutomationInput::claimId($body);
                $worker = AutomationInput::key($body, 'workerKey');
                $result = $action === 'renew' ? $schedule->renew($id, $worker, $connection, $now)
                    : $schedule->finish($id, $worker, $connection, AutomationInput::result($body), $now);
            }
            if (!isset($result['error']) && $previous !== $schedule->data()) {
                if ($this->cache->get($lock) !== $owner) {
                    return ['error' => 'automation_update_in_progress'];
                }
                $model = $model ?? pluginApp(AutomationState::class);
                $model->connectionKey = $key;
                $model->schedule = $schedule->data();
                if (!($this->database->save($model) instanceof AutomationState)) {
                    throw new RuntimeException('automation_save_failed');
                }
            }

            return $result;
        } finally {
            if ($this->cache->get($lock) === $owner) {
                $this->cache->forget($lock);
            }
        }
    }

    private function find(string $key): ?AutomationState
    {
        $model = $this->database->query(AutomationState::class)->where('connectionKey', '=', $key)->get()[0] ?? null;

        return $model instanceof AutomationState ? $model : null;
    }

    private function report(string $key, AutomationSchedule $schedule, array $connection, array $available, int $now): array
    {
        $report = ['connectionKey' => $key] + $schedule->status($connection, $available, $now);
        $ids = [];
        foreach ($report['jobs'] as $job) {
            $runId = $job['lastAttempt']['runId'] ?? null;
            if (is_string($runId)) {
                $ids[] = $runId;
            }
        }
        $runs = $this->runs->jobRuns($key, $ids);
        foreach ($report['jobs'] as $index => $job) {
            $attempt = $job['lastAttempt'] ?? [];
            $run = $runs[$attempt['runId'] ?? ''] ?? null;
            if ($run !== null && ($run['job'] ?? 'catalogue') === $job['job'] && $run['revision'] === ($attempt['revision'] ?? null)
                && ($run['automationId'] ?? null) === ($attempt['id'] ?? null)) {
                $report['jobs'][$index]['lastRun'] = [
                    'runId' => $run['runId'], 'status' => $run['status'], 'revision' => $run['revision'],
                    'counts' => $run['counts'], 'diagnosis' => $run['diagnosis'],
                    'catalogueIssueSummary' => $run['catalogueIssueSummary'] ?? null,
                ];
            }
        }

        return $report;
    }

    private function available(array $connection): array
    {
        $draft = $connection['revision'] === null ? null : $this->drafts->get($connection['revision']);
        $jobs = $draft?->configuration['jobs'] ?? [];

        return [
            'catalogue' => $jobs['products'] ?? false,
            'price-stock' => ($jobs['prices'] ?? false) || ($jobs['stocks'] ?? false),
            'images' => $jobs['images'] ?? false,
            'orders' => $jobs['orders'] ?? false,
            'reference-data' => $jobs['referenceData'] ?? false,
            'translations' => !empty($draft?->configuration['translationCatalogues']),
            'exportShipments' => $draft?->configuration['exportShipments'] ?? false,
            'orderStatusExports' => array_merge(array_keys($draft?->configuration['orderStatusExports'] ?? []),
                ShipmentOrder::paymentStatusEnabled($draft?->configuration ?? []) ? ['payment'] : []),
            'orderDocumentExports' => $draft?->configuration['orderDocumentExports'] ?? [],
        ];
    }
}

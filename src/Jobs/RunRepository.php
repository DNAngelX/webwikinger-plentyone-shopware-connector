<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace WebwikingerShopware\Jobs;

use Plenty\Modules\Plugin\DataBase\Contracts\DataBase;
use RuntimeException;
use WebwikingerShopware\Models\SetupDraft;
use WebwikingerShopware\Models\SyncRun;
use WebwikingerShopware\Setup\ConnectionLifecycle;

class RunRepository
{
    private const PRODUCT_FULL_INTERVAL = 86400;
    private const PRODUCT_OVERLAP = 120;

    private DataBase $database;
    private ConnectionLifecycle $lifecycle;

    public function __construct(DataBase $database, ConnectionLifecycle $lifecycle)
    {
        $this->database = $database;
        $this->lifecycle = $lifecycle;
    }

    public function save(SetupDraft $draft, array $report): array
    {
        $key = $draft->connectionKey;
        $owner = $this->lifecycle->beginWrite(ConnectionLifecycle::RUNS, $key);
        try {
            return $this->store($draft, $report);
        } finally {
            $this->lifecycle->release($key, [ConnectionLifecycle::RUNS], $owner);
        }
    }

    private function store(SetupDraft $draft, array $report): array
    {
        $runId = hash('sha256', $draft->revision . ':' . json_encode($report, JSON_THROW_ON_ERROR));
        $rows = $this->database->query(SyncRun::class)->where('runId', '=', $runId)->get();
        $found = $rows[0] ?? null;
        if ($found instanceof SyncRun) {
            return $this->entry($found);
        }
        $run = pluginApp(SyncRun::class);
        $run->runId = $runId;
        $run->connectionKey = $draft->connectionKey;
        $run->revision = $draft->revision;
        $run->finishedAt = $report['finishedAt'];
        $run->report = $report;
        $saved = $this->database->save($run);
        if (!$saved instanceof SyncRun) {
            throw new RuntimeException('Run report save unsuccessful');
        }

        return $this->entry($saved);
    }

    public function list(string $connectionKey, int $page): array
    {
        $rows = $this->database->query(SyncRun::class)
            ->where('connectionKey', '=', $connectionKey)->orderBy('finishedAt', 'desc')->orderBy('runId', 'asc')
            ->forPage($page, 25)->get();
        $entries = [];
        foreach ($rows as $row) {
            if ($row instanceof SyncRun) {
                $entries[] = $this->entry($row);
            }
        }

        return $entries;
    }

    public function get(string $connectionKey, string $runId): ?array
    {
        $run = $this->database->query(SyncRun::class)->where('connectionKey', '=', $connectionKey)
            ->where('runId', '=', $runId)->get()[0] ?? null;

        return $run instanceof SyncRun ? $this->entry($run) : null;
    }

    public function jobRuns(string $connectionKey, array $ids): array
    {
        if ($ids === []) {
            return [];
        }
        $runs = [];
        foreach ($this->database->query(SyncRun::class)->where('connectionKey', '=', $connectionKey)->whereIn('runId', $ids)->get() as $run) {
            if ($run instanceof SyncRun && $run->connectionKey === $connectionKey && isset($run->report['counts'])) {
                $runs[$run->runId] = $this->entry($run);
            }
        }

        return $runs;
    }

    public function catalogueCheckpoint(SetupDraft $draft, string $installation, string $fingerprint, int $now): array
    {
        $lastFull = null;
        $lastSuccessful = null;
        $cutoff = $now - self::PRODUCT_FULL_INTERVAL;
        for ($page = 1; $page <= 20; ++$page) {
            $runs = $this->database->query(SyncRun::class)->where('connectionKey', '=', $draft->connectionKey)
                ->where('revision', '=', $draft->revision)->where('finishedAt', '>=', $cutoff)
                ->orderBy('finishedAt', 'desc')->orderBy('runId', 'asc')->forPage($page, 25)->get();
            foreach ($runs as $run) {
                if (!$run instanceof SyncRun) {
                    continue;
                }
                $report = $run->report;
                $sync = $report['catalogueSync'] ?? [];
                $started = $report['startedAt'];
                if ($started <= $cutoff || $started > $now
                    || !in_array($report['status'], ['completed', 'no_work'], true)
                    || ($sync['installationId'] ?? null) !== $installation
                    || ($sync['catalogueFingerprint'] ?? null) !== $fingerprint) {
                    continue;
                }
                $lastSuccessful = max($lastSuccessful ?? 0, $started);
                if ($sync['updatedSince'] === null) {
                    $lastFull = max($lastFull ?? 0, $started);
                }
            }
            $oldest = end($runs);
            if (count($runs) < 25 || ($lastFull !== null && $oldest instanceof SyncRun && $oldest->finishedAt <= $lastFull)) {
                break;
            }
        }

        return [
            'catalogueFingerprint' => $fingerprint,
            'startedAt' => $now,
            'lastFullStartedAt' => $lastFull,
            'lastSuccessfulStartedAt' => $lastSuccessful,
            'updatedSince' => $lastFull === null ? null : max(1, $lastSuccessful - self::PRODUCT_OVERLAP),
        ];
    }

    private function entry(SyncRun $run): array
    {
        return ['runId' => $run->runId, 'connectionKey' => $run->connectionKey, 'revision' => $run->revision]
            + $run->report + ['diagnosis' => RunReport::diagnosis($run->report)];
    }
}

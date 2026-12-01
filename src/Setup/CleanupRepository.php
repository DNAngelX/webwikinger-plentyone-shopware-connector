<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace WebwikingerShopware\Setup;

use Plenty\Modules\Plugin\DataBase\Contracts\DataBase;
use Plenty\Modules\Plugin\DataBase\Contracts\Query;
use RuntimeException;
use Throwable;
use WebwikingerShopware\Models\ConnectionCleanup;
use WebwikingerShopware\Models\ConnectionState;
use WebwikingerShopware\Models\SetupDraft;

class CleanupRepository
{
    private DataBase $database;
    private ConnectionLifecycle $lifecycle;

    public function __construct(DataBase $database, ConnectionLifecycle $lifecycle)
    {
        $this->database = $database;
        $this->lifecycle = $lifecycle;
    }

    public function status(string $key): array
    {
        $state = $this->lifecycle->find($key);
        $draft = $state === null ? $this->findDraft($key) : null;

        return $this->report($draft?->connectionKey ?? $key, $state, $this->find($key), $draft !== null);
    }

    public function execute(string $key, string $action, array $input): array
    {
        $areas = ConnectionLifecycle::MAINTENANCE_LOCKS;
        $owner = $this->lifecycle->acquire($key, $areas);
        if ($owner === null) {
            return ['error' => 'connection_update_in_progress'];
        }
        try {
            $state = $this->lifecycle->find($key);
            if ($state === null) {
                if ($action !== 'detach' || !array_key_exists('expectedStateVersion', $input) || $input['expectedStateVersion'] !== null) {
                    return ['error' => 'connection_unconfigured'];
                }
                $draft = $this->findDraft($key);
                if ($draft === null) {
                    return ['error' => 'connection_unconfigured'];
                }
                if ($draft->connectionKey !== $key) {
                    return ['error' => 'connection_key_mismatch'];
                }
                if ($this->lifecycle->hasLiveWork($key)) {
                    return ['error' => 'cleanup_work_still_running'];
                }
                $state = pluginApp(ConnectionState::class);
                $state->connectionKey = $key;
                $state->status = 'unconfigured';
                $this->setState($state, 'detached');

                return $this->report($key, $state, null);
            }
            if ($state->connectionKey !== $key) {
                return ['error' => 'connection_key_mismatch'];
            }
            $cleanup = $this->find($key);
            $plan = $cleanup?->plan ?? [];
            $result = match ($action) {
                'detach', 'restore' => $this->changeState($state, $plan, $action, $input),
                'plan' => $this->plan($state, $cleanup, $input),
                'purge' => $this->purge($state, $cleanup, $input, $owner),
            };

            return $result ?? $this->report($key, $state, $this->find($key));
        } finally {
            $this->lifecycle->release($key, $areas, $owner);
        }
    }

    private function changeState(ConnectionState $state, array $plan, string $action, array $input): ?array
    {
        $expected = CleanupSelection::hash($input, 'expectedStateVersion');
        $next = $action === 'detach' ? 'detached' : ($state->revision === '' ? 'unconfigured' : 'paused');
        $previous = $action === 'detach' ? ['paused', 'unconfigured'] : ['detached'];
        if ($state->status === $next) {
            return null;
        }
        if ($state->stateVersion !== $expected) {
            return ['error' => 'connection_changed'];
        }
        if (!in_array($state->status, $previous, true)) {
            return ['error' => $action === 'detach' ? 'cleanup_pause_first' : 'cleanup_restore_unavailable'];
        }
        if (in_array($plan['status'] ?? '', ['running', 'partial'], true)) {
            return ['error' => 'cleanup_already_started'];
        }
        if ($this->lifecycle->hasLiveWork($state->connectionKey)) {
            return ['error' => 'cleanup_work_still_running'];
        }
        $this->setState($state, $next);

        return null;
    }

    private function plan(ConnectionState $state, ?ConnectionCleanup $cleanup, array $input): ?array
    {
        $groups = CleanupSelection::groups($input);
        if ($state->stateVersion !== CleanupSelection::hash($input, 'expectedStateVersion')) {
            return ['error' => 'connection_changed'];
        }
        if (!ConnectionLifecycle::retired($state->status)) {
            return ['error' => 'cleanup_detach_first'];
        }
        $previous = $cleanup?->plan ?? [];
        if (in_array($previous['status'] ?? '', ['running', 'partial'], true)) {
            return ['error' => 'cleanup_already_started'];
        }
        $key = $state->connectionKey;
        $counts = $this->counts($key, CleanupSelection::tables($groups));
        if (($previous['status'] ?? '') === 'planned' && $previous['stateVersion'] === $state->stateVersion
            && $previous['groups'] === $groups && $previous['counts'] === $counts) {
            return null;
        }
        $cleanup = $cleanup ?? pluginApp(ConnectionCleanup::class);
        $cleanup->connectionKey = $key;
        $cleanup->plan = [
            'id' => hash('sha256', uniqid($state->stateVersion, true)), 'status' => 'planned', 'stateVersion' => $state->stateVersion,
            'groups' => $groups, 'counts' => $counts, 'deleted' => [], 'createdAt' => time(),
        ];
        $this->savePlan($cleanup);

        return null;
    }

    private function purge(ConnectionState $state, ?ConnectionCleanup $cleanup, array $input, string $owner): ?array
    {
        $id = CleanupSelection::hash($input, 'planId');
        $key = $state->connectionKey;
        if (($input['confirmConnectionKey'] ?? null) !== $key) {
            return ['error' => 'cleanup_confirmation_required'];
        }
        $plan = $cleanup?->plan ?? [];
        if (($plan['id'] ?? null) !== $id) {
            return ['error' => 'cleanup_plan_stale'];
        }
        if ($plan['status'] === 'complete') {
            return null;
        }
        if (!ConnectionLifecycle::retired($state->status) || $this->lifecycle->hasLiveWork($key)) {
            return ['error' => 'cleanup_detach_first'];
        }
        $tables = CleanupSelection::tables($plan['groups']);
        if ($plan['status'] === 'planned'
            && ($plan['stateVersion'] !== $state->stateVersion || $this->counts($key, $tables) !== $plan['counts'])) {
            return ['error' => 'cleanup_plan_stale'];
        }
        $plan['status'] = 'running';
        $plan['startedAt'] = $plan['startedAt'] ?? time();
        unset($plan['failedDataset']);
        $cleanup->plan = $plan;
        $this->savePlan($cleanup);

        foreach ($tables as $kind => $model) {
            if (isset($plan['deleted'][$kind])) {
                continue;
            }
            if (!$this->lifecycle->holds($key, ConnectionLifecycle::MAINTENANCE_LOCKS, $owner)) {
                return ['error' => 'cleanup_lock_expired'];
            }
            try {
                $query = $this->query($key, $model);
                if ($query->getCountForPagination() > 0) {
                    $this->query($key, $model)->delete();
                }
                if ($this->query($key, $model)->getCountForPagination() !== 0) {
                    throw new RuntimeException('cleanup_rows_remaining');
                }
            } catch (Throwable $exception) {
                if (!$this->lifecycle->holds($key, ConnectionLifecycle::MAINTENANCE_LOCKS, $owner)) {
                    return ['error' => 'cleanup_lock_expired'];
                }
                $plan['status'] = 'partial';
                $plan['failedDataset'] = $kind;
                $cleanup->plan = $plan;
                $this->savePlan($cleanup);

                return null;
            }
            if (!$this->lifecycle->holds($key, ConnectionLifecycle::MAINTENANCE_LOCKS, $owner)) {
                return ['error' => 'cleanup_lock_expired'];
            }
            $plan['deleted'][$kind] = $plan['counts'][$kind];
            $cleanup->plan = $plan;
            $this->savePlan($cleanup);
        }

        if (!$this->lifecycle->holds($key, ConnectionLifecycle::MAINTENANCE_LOCKS, $owner)) {
            return ['error' => 'cleanup_lock_expired'];
        }
        if (in_array('configuration', $plan['groups'], true) && $state->status !== 'purged') {
            $state->revision = '';
            $state->domainChange = [];
            $state->targetIdentity = '';
            $state->mediaScopeOrigin = '';
            $this->setState($state, 'purged');
        }
        $plan['status'] = 'complete';
        $plan['completedAt'] = time();
        $cleanup->plan = $plan;
        $this->savePlan($cleanup);

        return null;
    }

    private function find(string $key): ?ConnectionCleanup
    {
        $cleanup = $this->query($key, ConnectionCleanup::class)->get()[0] ?? null;

        return $cleanup instanceof ConnectionCleanup ? $cleanup : null;
    }

    private function findDraft(string $key): ?SetupDraft
    {
        $draft = $this->query($key, SetupDraft::class)->limit(1)->get()[0] ?? null;

        return $draft instanceof SetupDraft ? $draft : null;
    }

    private function savePlan(ConnectionCleanup $cleanup): void
    {
        if (!($this->database->save($cleanup) instanceof ConnectionCleanup)) {
            throw new RuntimeException('cleanup_progress_save_failed');
        }
    }

    private function setState(ConnectionState $state, string $next): void
    {
        $state->status = $next;
        $state->updatedAt = time();
        $state->stateVersion = hash('sha256', $state->connectionKey . ':' . $state->stateVersion . ':' . $next);
        if (!($this->database->save($state) instanceof ConnectionState)) {
            throw new RuntimeException('cleanup_state_save_failed');
        }
    }

    private function query(string $key, string $model): Query
    {
        return $this->database->query($model)->where('connectionKey', '=', $key);
    }

    private function counts(string $key, array $tables): array
    {
        $counts = [];
        foreach ($tables as $kind => $model) {
            $counts[$kind] = $this->query($key, $model)->getCountForPagination();
        }

        return $counts;
    }

    private function report(string $key, ?ConnectionState $state, ?ConnectionCleanup $cleanup, bool $draftOnly = false): array
    {
        $plan = $cleanup?->plan ?? [];
        if (($plan['status'] ?? '') === 'planned' && $plan['stateVersion'] !== $state?->stateVersion) {
            $plan['status'] = 'stale';
        }

        $status = $state?->status ?? 'unconfigured';
        if ($status === 'unconfigured' && ($draftOnly || $state !== null)) {
            $status = 'draft_only';
        }

        return [
            'connectionKey' => $state?->connectionKey ?? $key, 'status' => $status, 'stateVersion' => $state?->stateVersion,
            'plan' => $plan === [] ? null : $plan,
        ];
    }
}

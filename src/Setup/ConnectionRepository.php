<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace WebwikingerShopware\Setup;

use Plenty\Modules\Plugin\DataBase\Contracts\DataBase;
use Plenty\Plugin\CachingRepository;
use RuntimeException;
use WebwikingerShopware\Models\AutomationState;
use WebwikingerShopware\Models\CatalogueRetry;
use WebwikingerShopware\Models\ConnectionState;
use WebwikingerShopware\Models\SetupDraft;

class ConnectionRepository
{
    private DataBase $database;
    private DraftRepository $drafts;
    private CachingRepository $cache;

    public function __construct(DataBase $database, DraftRepository $drafts, CachingRepository $cache)
    {
        $this->database = $database;
        $this->drafts = $drafts;
        $this->cache = $cache;
    }

    public function status(string $key): array
    {
        $connection = $this->find($key);
        if ($connection === null) {
            return ['connectionKey' => $key, 'status' => 'unconfigured', 'revision' => null, 'stateVersion' => null];
        }

        return $this->report($connection);
    }

    public function change(string $key, string $next, ?SetupDraft $draft, ?string $expected): array
    {
        $lock = $this->lockKey($key);
        $lockOwner = hash('sha256', uniqid($lock, true));
        if (!$this->cache->add($lock, $lockOwner, 2)) {
            return ['error' => 'connection_update_in_progress'];
        }

        try {
            $current = $this->find($key);
            $revision = $draft?->revision ?? $current?->revision;
            if ($current !== null && $current->status === $next && $current->revision === $revision) {
                return $this->report($current);
            }
            if (($current?->stateVersion) !== $expected) {
                return ['error' => 'connection_changed'];
            }
            if ($revision === null) {
                return ['error' => 'connection_unconfigured'];
            }
            if ($draft !== null && $current !== null && $current->revision !== $draft->revision) {
                $previous = $this->drafts->get($current->revision);
                if ($previous === null) {
                    return ['error' => 'connection_revision_missing'];
                }
                if ($previous->configuration['plentyClientId'] !== $draft->configuration['plentyClientId']) {
                    return ['error' => 'connection_scope_change_required'];
                }
                if ($previous->configuration['transport'] !== $draft->configuration['transport']
                    || $previous->configuration['shopwareUrl'] !== $draft->configuration['shopwareUrl']) {
                    return ['error' => 'connection_target_change_required'];
                }
            }

            $connection = $current ?? pluginApp(ConnectionState::class);
            $connection->connectionKey = $key;
            $connection->status = $next;
            $connection->revision = $revision;
            $connection->updatedAt = time();
            $connection->stateVersion = hash('sha256', $key . ':' . $expected . ':' . $revision . ':' . $next);
            return $this->report($this->save($connection));
        } finally {
            if ($this->cache->get($lock) === $lockOwner) {
                $this->cache->forget($lock);
            }
        }
    }

    public function domainStatus(string $key): array
    {
        $current = $this->find($key);

        return ['connectionKey' => $key, 'change' => $this->currentPlan($current)];
    }

    public function domainChange(string $key, string $action, array $input): array
    {
        $lock = $this->lockKey($key);
        $owner = hash('sha256', uniqid($lock, true));
        if (!$this->cache->add($lock, $owner, 2)) {
            return ['error' => 'connection_update_in_progress'];
        }
        try {
            $current = $this->find($key);
            if ($current === null) {
                return ['error' => 'connection_unconfigured'];
            }
            $plan = $this->currentPlan($current);
            $planId = $action === 'plan' ? null : DomainChange::hash($input, 'planId');
            if ($action === 'apply' && $plan !== null && $plan['id'] === $planId && $plan['status'] === 'applied') {
                return ['connectionKey' => $key, 'change' => $plan];
            }
            if ($current->status !== 'paused') {
                return ['error' => 'domain_connection_must_pause'];
            }
            if ($this->hasLiveWork($key)) {
                return ['error' => 'domain_work_still_running'];
            }
            $draft = $this->drafts->get($current->revision);
            if ($draft === null) {
                return ['error' => 'connection_revision_missing'];
            }
            $configuration = $draft->configuration;
            if ($action === 'plan') {
                if ($current->stateVersion !== DomainChange::hash($input, 'expectedStateVersion')) {
                    return ['error' => 'connection_changed'];
                }
                $proposed = DomainChange::proposal($configuration, $input['targetUrl'] ?? null);
                $id = hash('sha256', $key . ':' . $current->stateVersion . ':' . $proposed['shopwareUrl']);
                if ($plan === null || $plan['id'] !== $id) {
                    $current->domainChange = [
                        'id' => $id, 'status' => 'pending', 'sourceRevision' => $current->revision,
                        'stateVersion' => $current->stateVersion, 'sourceUrl' => $configuration['shopwareUrl'],
                        'targetUrl' => $proposed['shopwareUrl'], 'createdAt' => time(),
                    ];
                    $this->save($current);
                }
            } elseif ($plan === null || $plan['id'] !== $planId || $plan['stateVersion'] !== $current->stateVersion) {
                return ['error' => 'domain_plan_stale'];
            } elseif ($action === 'observe') {
                $observation = DomainChange::observation($input, $configuration, $plan, $current->targetIdentity ?? '', time());
                $current->domainChange = array_replace($plan, $observation);
                $this->save($current);
            } else {
                if ($plan['status'] !== 'verified' || $plan['checkedAt'] + DomainChange::PROOF_VALID_FOR < time()) {
                    return ['error' => 'domain_proof_required'];
                }
                $next = $this->drafts->save(DomainChange::proposal($configuration, $plan['targetUrl']));
                if (($current->mediaScopeOrigin ?? '') === '') {
                    $current->mediaScopeOrigin = $plan['sourceUrl'];
                }
                $current->targetIdentity = $plan['installationId'];
                $current->revision = $next->revision;
                $current->updatedAt = time();
                $current->stateVersion = hash('sha256', $key . ':' . $current->stateVersion . ':' . $next->revision . ':paused');
                $current->domainChange = array_replace($plan, ['status' => 'applied', 'appliedRevision' => $next->revision, 'appliedAt' => time()]);
                $this->save($current);
            }

            return ['connectionKey' => $key, 'change' => $current->domainChange];
        } finally {
            if ($this->cache->get($lock) === $owner) {
                $this->cache->forget($lock);
            }
        }
    }

    private function currentPlan(?ConnectionState $connection): ?array
    {
        $plan = $connection?->domainChange ?? [];
        if ($plan === []) {
            return null;
        }
        if ($plan['status'] !== 'applied' && $plan['stateVersion'] !== $connection->stateVersion) {
            $plan['status'] = 'stale';
        }

        return $plan;
    }

    private function hasLiveWork(string $key): bool
    {
        $now = time();
        $automation = $this->database->query(AutomationState::class)->where('connectionKey', '=', $key)->get()[0] ?? null;
        if ($automation instanceof AutomationState && ($automation->schedule['active']['expiresAt'] ?? 0) > $now) {
            return true;
        }

        return $this->database->query(CatalogueRetry::class)->where('connectionKey', '=', $key)
            ->where('status', '=', 'running')->where('leaseUntil', '>', $now)->limit(1)->get() !== [];
    }

    private function lockKey(string $key): string
    {
        return 'WebwikingerShopware:connection-state:' . $key;
    }

    private function save(ConnectionState $connection): ConnectionState
    {
        $saved = $this->database->save($connection);
        if (!$saved instanceof ConnectionState) {
            throw new RuntimeException('Connection state save unsuccessful');
        }

        return $saved;
    }

    private function find(string $key): ?ConnectionState
    {
        $rows = $this->database->query(ConnectionState::class)->where('connectionKey', '=', $key)->get();
        $found = $rows[0] ?? null;

        return $found instanceof ConnectionState ? $found : null;
    }

    private function report(ConnectionState $connection): array
    {
        $state = [
            'connectionKey' => $connection->connectionKey,
            'status' => $connection->status,
            'revision' => $connection->revision,
            'stateVersion' => $connection->stateVersion,
            'updatedAt' => $connection->updatedAt,
        ];
        if (($connection->targetIdentity ?? '') !== '') {
            $state['targetIdentity'] = $connection->targetIdentity;
            $state['mediaScopeOrigin'] = $connection->mediaScopeOrigin;
        }

        return $state;
    }
}

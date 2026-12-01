<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace WebwikingerShopware\Setup;

use Plenty\Modules\Plugin\DataBase\Contracts\DataBase;
use Plenty\Plugin\CachingRepository;
use RuntimeException;
use WebwikingerShopware\Models\ConnectionState;
use WebwikingerShopware\Models\SetupDraft;

class ConnectionRepository
{
    private DataBase $database;
    private DraftRepository $drafts;
    private CachingRepository $cache;
    private ConnectionLifecycle $lifecycle;

    public function __construct(DataBase $database, DraftRepository $drafts, CachingRepository $cache, ConnectionLifecycle $lifecycle)
    {
        $this->database = $database;
        $this->drafts = $drafts;
        $this->cache = $cache;
        $this->lifecycle = $lifecycle;
    }

    public function status(string $key): array
    {
        $connection = $this->lifecycle->find($key);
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
            $current = $this->lifecycle->find($key);
            if ($current !== null && $current->connectionKey !== $key) {
                return ['error' => 'connection_key_mismatch'];
            }
            if (ConnectionLifecycle::retired($current?->status)) {
                return ['error' => 'connection_detached'];
            }
            $revision = $draft?->revision ?? $current?->revision;
            if ($current !== null && $current->status === $next && $current->revision === $revision) {
                return $this->report($current);
            }
            if (($current?->stateVersion) !== $expected) {
                return ['error' => 'connection_changed'];
            }
            if ($revision === null || $revision === '') {
                return ['error' => 'connection_unconfigured'];
            }
            if ($draft !== null && $current !== null && $current->revision !== '' && $current->revision !== $draft->revision) {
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
        $current = $this->lifecycle->find($key);

        return ['connectionKey' => $key, 'change' => $this->currentPlan($current)];
    }

    public function bindInstallation(string $key, string $revision, string $expected, string $identity): array
    {
        $owner = $this->lifecycle->beginWrite(ConnectionLifecycle::STATE, $key);
        try {
            $current = $this->lifecycle->find($key);
            if ($current?->status !== 'paused' || $current->revision !== $revision) {
                return ['error' => 'order_legacy_connection_changed'];
            }
            $version = hash('sha256', $key . ':' . $expected . ':' . $revision . ':installation:' . $identity);
            if ($current->targetIdentity === $identity && $current->stateVersion === $version) {
                return $this->report($current);
            }
            if ($current->stateVersion !== $expected || $current->targetIdentity !== '') {
                return ['error' => 'order_legacy_connection_changed'];
            }
            $current->targetIdentity = $identity;
            $current->stateVersion = $version;
            $current->updatedAt = time();

            return $this->report($this->save($current));
        } finally {
            $this->lifecycle->release($key, [ConnectionLifecycle::STATE], $owner);
        }
    }

    public function domainChange(string $key, string $action, array $input): array
    {
        $lock = $this->lockKey($key);
        $owner = hash('sha256', uniqid($lock, true));
        if (!$this->cache->add($lock, $owner, 2)) {
            return ['error' => 'connection_update_in_progress'];
        }
        try {
            $current = $this->lifecycle->find($key);
            if ($current === null) {
                return ['error' => 'connection_unconfigured'];
            }
            if ($current->connectionKey !== $key) {
                return ['error' => 'connection_key_mismatch'];
            }
            $plan = $this->currentPlan($current);
            $planId = $action === 'plan' ? null : DomainChange::hash($input, 'planId');
            if ($action === 'apply' && $plan !== null && $plan['id'] === $planId && $plan['status'] === 'applied') {
                return ['connectionKey' => $key, 'change' => $plan];
            }
            if ($current->status !== 'paused') {
                return ['error' => 'domain_connection_must_pause'];
            }
            if ($this->lifecycle->hasLiveWork($key)) {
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

    private function lockKey(string $key): string
    {
        return ConnectionLifecycle::lockKey(ConnectionLifecycle::STATE, $key);
    }

    private function save(ConnectionState $connection): ConnectionState
    {
        $saved = $this->database->save($connection);
        if (!$saved instanceof ConnectionState) {
            throw new RuntimeException('Connection state save unsuccessful');
        }

        return $saved;
    }

    private function report(ConnectionState $connection): array
    {
        $state = [
            'connectionKey' => $connection->connectionKey,
            'status' => $connection->status,
            'revision' => $connection->revision === '' ? null : $connection->revision,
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

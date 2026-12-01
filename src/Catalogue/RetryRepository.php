<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace WebwikingerShopware\Catalogue;

use Plenty\Modules\Plugin\DataBase\Contracts\DataBase;
use Plenty\Modules\Plugin\DataBase\Contracts\Query;
use Plenty\Plugin\CachingRepository;
use RuntimeException;
use WebwikingerShopware\Media\ImageQueueRepository;
use WebwikingerShopware\Models\CatalogueRetry;
use WebwikingerShopware\Setup\ConnectionRepository;
use WebwikingerShopware\Setup\ConnectionLifecycle;
use WebwikingerShopware\Setup\DraftRepository;

class RetryRepository
{
    private const LEASE_SECONDS = 180;
    private DataBase $database;
    private CachingRepository $cache;
    private ConnectionRepository $connections;
    private DraftRepository $drafts;
    private IssueRepository $issues;

    public function __construct(
        DataBase $database,
        CachingRepository $cache,
        ConnectionRepository $connections,
        DraftRepository $drafts,
        IssueRepository $issues
    ) {
        $this->database = $database;
        $this->cache = $cache;
        $this->connections = $connections;
        $this->drafts = $drafts;
        $this->issues = $issues;
    }

    public function enqueue(string $key, string $requestKey, array $issueIds): array
    {
        $owner = $this->acquire($key);
        if ($owner === null) {
            return ['error' => 'retry_update_in_progress'];
        }
        try {
            $id = hash('sha256', $key . ':' . $requestKey);
            $prior = $this->find($key, $id);
            if ($prior !== null) {
                return $prior->issueIds === $issueIds ? $this->entry($prior) : ['error' => 'retry_request_conflict'];
            }
            $state = $this->connections->status($key);
            if ($state['connectionKey'] !== $key) {
                return ['error' => 'connection_key_mismatch'];
            }
            if ($state['status'] !== 'active') {
                return ['error' => 'retry_connection_not_active'];
            }
            $targets = $this->issues->retryTargets($key, $issueIds);
            if (count($targets) !== count($issueIds)) {
                return ['error' => 'retry_issues_unavailable'];
            }
            $jobs = array_unique(array_column($targets, 'job'));
            if (count($jobs) !== 1) {
                return ['error' => 'retry_mixed_jobs'];
            }
            $job = reset($jobs);
            $configuration = $this->drafts->get($state['revision'])?->configuration;
            if ($configuration === null || !$this->jobEnabled($configuration['jobs'], $job)) {
                return ['error' => 'retry_job_disabled'];
            }
            $variationIds = array_values(array_unique(array_column($targets, 'variationId')));
            sort($variationIds, SORT_NUMERIC);

            return $this->create($key, $id, $state, $job, $variationIds, $issueIds);
        } finally {
            $this->release($key, $owner);
        }
    }

    public function enqueueImages(string $key, string $requestKey, string $revision, array $variationIds, ImageQueueRepository $queue): array
    {
        $owner = $this->acquire($key);
        if ($owner === null) {
            return ['error' => 'retry_update_in_progress'];
        }
        try {
            $id = hash('sha256', $key . ':' . $requestKey);
            $prior = $this->find($key, $id);
            if ($prior !== null) {
                return $prior->job === 'images' && $prior->issueIds === [] && $prior->variationIds === $variationIds && $prior->revision === $revision
                    ? $this->entry($prior) : ['error' => 'retry_request_conflict'];
            }
            $state = $this->connections->status($key);
            if ($state['connectionKey'] !== $key || $state['status'] !== 'active' || $state['revision'] !== $revision) {
                return ['error' => 'image_queue_revision_changed'];
            }
            if (!($this->drafts->get($revision)?->configuration['jobs']['images'] ?? false)) {
                return ['error' => 'retry_job_disabled'];
            }
            if (count($queue->retryTargets($key, $revision, $variationIds)) !== count($variationIds)) {
                return ['error' => 'image_queue_targets_unavailable'];
            }

            return $this->create($key, $id, $state, 'images', $variationIds, []);
        } finally {
            $this->release($key, $owner);
        }
    }

    private function create(string $key, string $id, array $state, string $job, array $variationIds, array $issueIds): array
    {
        $retry = pluginApp(CatalogueRetry::class);
        $retry->id = $id;
        $retry->connectionKey = $key;
        $retry->revision = $state['revision'];
        $retry->stateVersion = $state['stateVersion'];
        $retry->job = $job;
        $retry->issueIds = $issueIds;
        $retry->variationIds = $variationIds;
        $retry->createdAt = time();
        $retry->updatedAt = $retry->createdAt;
        $this->save($retry);

        return $this->entry($retry);
    }

    public function list(string $key, int $page): array
    {
        $rows = $this->query($key)->orderBy('createdAt', 'desc')->orderBy('id', 'asc')->forPage($page, 25)->get();

        return ['connectionKey' => $key, 'page' => $page, 'entries' => array_map(fn (CatalogueRetry $retry): array => $this->entry($retry), $rows)];
    }

    public function awaitingWorker(string $key, int $now): bool
    {
        if ($this->query($key)->where('status', '=', 'queued')->limit(1)->get() !== []) {
            return true;
        }

        return $this->query($key)->where('status', '=', 'running')->where('leaseUntil', '<=', $now)->limit(1)->get() !== [];
    }

    public function claim(string $key, string $leaseKey): array
    {
        $owner = $this->acquire($key);
        if ($owner === null) {
            return ['error' => 'retry_update_in_progress'];
        }
        try {
            $now = time();
            $running = $this->query($key)->where('status', '=', 'running')->orderBy('createdAt', 'asc')->limit(1)->get()[0] ?? null;
            if ($running instanceof CatalogueRetry && $running->leaseUntil > $now) {
                return $running->leaseKey === $leaseKey ? ['retry' => $this->entry($running)] : ['retry' => null];
            }
            $state = $this->connections->status($key);
            if ($state['connectionKey'] !== $key) {
                return ['error' => 'connection_key_mismatch'];
            }
            if ($state['status'] !== 'active') {
                return ['retry' => null];
            }
            $rows = $running instanceof CatalogueRetry ? [$running] : [];
            $queued = $this->query($key)->where('status', '=', 'queued')->orderBy('createdAt', 'asc')->orderBy('id', 'asc')
                ->limit(25)->get();
            foreach (array_merge($rows, $queued) as $retry) {
                if (!$this->matches($state, $retry)) {
                    $retry->status = 'interrupted';
                    $retry->result = ['runId' => null, 'interruption' => 'retry_connection_changed', 'outcomes' => []];
                    $retry->updatedAt = $now;
                    $retry->leaseUntil = 0;
                    $this->save($retry);
                    continue;
                }
                $retry->status = 'running';
                $retry->leaseKey = $leaseKey;
                $retry->leaseUntil = $now + self::LEASE_SECONDS;
                $retry->updatedAt = $now;
                $this->save($retry);

                return ['retry' => $this->entry($retry)];
            }

            return ['retry' => null];
        } finally {
            $this->release($key, $owner);
        }
    }

    public function renew(string $key, string $id, string $leaseKey): array
    {
        $owner = $this->acquire($key);
        if ($owner === null) {
            return ['error' => 'retry_update_in_progress'];
        }
        try {
            $retry = $this->find($key, $id);
            if (!$this->holds($retry, $leaseKey)) {
                return ['error' => 'retry_lease_lost'];
            }
            if (!$this->matches($this->connections->status($key), $retry)) {
                return ['error' => 'retry_connection_changed'];
            }
            $retry->updatedAt = time();
            $retry->leaseUntil = $retry->updatedAt + self::LEASE_SECONDS;
            $this->save($retry);

            return ['retry' => $this->entry($retry)];
        } finally {
            $this->release($key, $owner);
        }
    }

    public function finish(string $key, string $id, string $leaseKey, array $input): array
    {
        $owner = $this->acquire($key);
        if ($owner === null) {
            return ['error' => 'retry_update_in_progress'];
        }
        try {
            $retry = $this->find($key, $id);
            if ($retry !== null && $retry->leaseKey === $leaseKey && !in_array($retry->status, ['queued', 'running'], true)) {
                return $this->entry($retry);
            }
            if (!$this->holds($retry, $leaseKey)) {
                return ['error' => 'retry_lease_lost'];
            }
            $result = RetryInput::result($input, $retry->variationIds);
            if (!$this->matches($this->connections->status($key), $retry)) {
                $result['status'] = 'interrupted';
                $result['interruption'] = 'retry_connection_changed';
            }
            $retry->status = $result['status'];
            unset($result['status']);
            $retry->result = $result;
            $retry->leaseUntil = 0;
            $retry->updatedAt = time();
            $this->save($retry);

            return $this->entry($retry);
        } finally {
            $this->release($key, $owner);
        }
    }

    private function jobEnabled(array $jobs, string $job): bool
    {
        if ($job === 'price-stock') {
            return $jobs['prices'] || $jobs['stocks'];
        }

        return $jobs[$job === 'images' ? 'images' : 'products'];
    }

    private function matches(array $state, CatalogueRetry $retry): bool
    {
        return $state['status'] === 'active' && $state['revision'] === $retry->revision
            && $state['stateVersion'] === $retry->stateVersion;
    }

    private function holds(?CatalogueRetry $retry, string $leaseKey): bool
    {
        return $retry !== null && $retry->status === 'running' && $retry->leaseKey === $leaseKey && $retry->leaseUntil > time();
    }

    private function entry(CatalogueRetry $retry): array
    {
        return [
            'id' => $retry->id, 'connectionKey' => $retry->connectionKey, 'revision' => $retry->revision, 'job' => $retry->job,
            'status' => $retry->status, 'variationIds' => $retry->variationIds, 'issueIds' => $retry->issueIds,
            'createdAt' => $retry->createdAt, 'updatedAt' => $retry->updatedAt, 'result' => $retry->result,
        ];
    }

    private function find(string $key, string $id): ?CatalogueRetry
    {
        $retry = $this->query($key)->where('id', '=', $id)->get()[0] ?? null;

        return $retry instanceof CatalogueRetry ? $retry : null;
    }

    private function query(string $key): Query
    {
        return $this->database->query(CatalogueRetry::class)->where('connectionKey', '=', $key);
    }

    private function save(CatalogueRetry $retry): void
    {
        if (!($this->database->save($retry) instanceof CatalogueRetry)) {
            throw new RuntimeException('retry_save_failed');
        }
    }

    private function acquire(string $key): ?string
    {
        $lock = ConnectionLifecycle::lockKey(ConnectionLifecycle::RETRIES, $key);
        $owner = hash('sha256', uniqid($lock, true));

        return $this->cache->add($lock, $owner, 2) ? $owner : null;
    }

    private function release(string $key, string $owner): void
    {
        $lock = ConnectionLifecycle::lockKey(ConnectionLifecycle::RETRIES, $key);
        if ($this->cache->get($lock) === $owner) {
            $this->cache->forget($lock);
        }
    }
}

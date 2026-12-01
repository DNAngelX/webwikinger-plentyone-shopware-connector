<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace WebwikingerShopware\Jobs;

use Plenty\Modules\Plugin\DataBase\Contracts\DataBase;
use RuntimeException;
use WebwikingerShopware\Models\LegacyOrderJob;
use WebwikingerShopware\Setup\ConnectionLifecycle;
use WebwikingerShopware\Setup\ConnectionRepository;
use WebwikingerShopware\Setup\DraftRepository;

class LegacyOrderJobRepository
{
    private const LOCKS = [ConnectionLifecycle::LEGACY_ORDERS];
    private const LEASE_SECONDS = 300;

    public function __construct(
        private DataBase $database,
        private DraftRepository $drafts,
        private ConnectionLifecycle $lifecycle,
        private ConnectionRepository $connections
    )
    {
    }

    public function show(string $key): array
    {
        return ['job' => $this->entry($this->find($key))];
    }

    public function execute(string $key, string $action, array $input): array
    {
        if ($action === 'claim' && $this->lifecycle->blocksWrites($key)) {
            return ['job' => null];
        }
        $owner = $this->lifecycle->beginWrite(ConnectionLifecycle::LEGACY_ORDERS, $key);
        try {
            $job = $this->find($key);

            return match ($action) {
                'preview' => $this->preview($key, $job, $input),
                'apply' => $this->apply($key, $job, $input),
                'claim' => $this->claim($job, $input),
                'bind', 'renew', 'finish' => $this->complete($key, $job, $action, $input),
            };
        } finally {
            $this->lifecycle->release($key, self::LOCKS, $owner);
        }
    }

    private function preview(string $key, ?LegacyOrderJob $job, array $input): array
    {
        $id = $this->jobId($key, $input);
        $version = LegacyOrderJobInput::hex($input['stateVersion'] ?? null, 64);
        $channel = LegacyOrderJobInput::hex($input['salesChannelId'] ?? null, 32);
        $ids = LegacyOrderJobInput::ids($input['orderIds'] ?? null);
        if ($job?->jobId === $id) {
            return $job->action === 'preview' && ($job->scope['requestedStateVersion'] ?? $job->scope['stateVersion']) === $version
                && $job->salesChannelId === $channel && $job->orderIds === $ids
                ? ['job' => $this->entry($job)] : ['error' => 'order_legacy_job_changed'];
        }
        if ($this->busy($job) || !$this->expected($job, $input)) {
            return ['error' => 'order_legacy_job_changed'];
        }
        $state = $this->lifecycle->find($key);
        if ($state?->stateVersion !== $version || !in_array($state->status, ['active', 'paused'], true)) {
            return ['error' => 'order_legacy_connection_unverified'];
        }
        if ($state->targetIdentity === '' && $state->status !== 'paused') {
            return ['error' => 'order_legacy_pause_required'];
        }
        $draft = $this->drafts->get($state->revision);
        if ($draft?->connectionKey !== $key || !in_array($channel, array_column($draft->configuration['channelAssignments'], 'shopwareSalesChannelId'), true)) {
            return ['error' => 'order_legacy_channel_mismatch'];
        }
        $job = $job ?? pluginApp(LegacyOrderJob::class);
        $job->connectionKey = $key;
        $job->scope = ['revision' => $state->revision, 'stateVersion' => $version, 'requestedStateVersion' => $version,
            'targetIdentity' => $state->targetIdentity, 'status' => $state->status];
        $job->salesChannelId = $channel;
        $job->orderIds = $ids;
        $job->selectedIds = [];
        $job->preview = [];
        $job->result = [];

        return $this->queue($job, $id, 'preview');
    }

    private function apply(string $key, ?LegacyOrderJob $job, array $input): array
    {
        $id = $this->jobId($key, $input);
        $ids = LegacyOrderJobInput::ids($input['orderIds'] ?? null);
        if ($job?->jobId === $id) {
            return $job->action === 'apply' && $job->selectedIds === $ids
                ? ['job' => $this->entry($job)] : ['error' => 'order_legacy_job_changed'];
        }
        if ($job === null || $job->preview === [] || $this->busy($job) || !$this->expected($job, $input)) {
            return ['error' => 'order_legacy_job_changed'];
        }
        if ($job->scope['status'] !== 'paused' || !$this->samePausedState($key, $job)) {
            return ['error' => 'order_legacy_pause_required'];
        }
        $eligible = [];
        foreach ($job->preview as $entry) {
            if ($entry['status'] !== 'blocked') {
                $eligible[] = $entry['orderId'];
            }
        }
        if (array_diff($ids, $eligible) !== []) {
            return ['error' => 'order_legacy_selection_unverified'];
        }
        $job->selectedIds = $ids;

        return $this->queue($job, $id, 'apply');
    }

    private function queue(LegacyOrderJob $job, string $id, string $action): array
    {
        $job->jobId = $id;
        $job->action = $action;
        $job->status = 'queued';
        $job->leaseKey = '';
        $job->leaseUntil = 0;
        $job->errorCode = '';

        return $this->save($job);
    }

    private function claim(?LegacyOrderJob $job, array $input): array
    {
        $worker = LegacyOrderJobInput::hex($input['workerKey'] ?? null, 32);
        $now = time();
        if (!$this->busy($job) || ($job->status === 'running' && $job->leaseUntil > $now && $job->leaseKey !== $worker)) {
            return ['job' => null];
        }
        $job->status = 'running';
        $job->leaseKey = $worker;
        $job->leaseUntil = $now + self::LEASE_SECONDS;

        return $this->save($job);
    }

    private function complete(string $key, ?LegacyOrderJob $job, string $action, array $input): array
    {
        $id = LegacyOrderJobInput::hex($input['jobId'] ?? null, 64);
        $worker = LegacyOrderJobInput::hex($input['workerKey'] ?? null, 32);
        if ($job === null || $job->jobId !== $id || $job->leaseKey !== $worker) {
            return ['error' => 'order_legacy_job_lease_changed'];
        }
        if ($action === 'finish' && !$this->busy($job)) {
            return ['job' => $this->entry($job)];
        }
        $now = time();
        if ($job->status !== 'running' || $job->leaseUntil <= $now) {
            return ['error' => 'order_legacy_job_lease_changed'];
        }
        if ($action === 'bind') {
            return $this->bind($key, $job, LegacyOrderJobInput::hex($input['targetIdentity'] ?? null, 32));
        }
        if ($action === 'renew') {
            if ($job->action !== 'apply' || !$this->samePausedState($key, $job)) {
                return ['error' => 'order_legacy_connection_changed'];
            }
            $job->leaseUntil = $now + self::LEASE_SECONDS;

            return $this->save($job);
        }
        if (array_key_exists('error', $input)) {
            $job->errorCode = LegacyOrderJobInput::error($input['error']);
            $job->status = 'failed';
        } elseif ($job->action === 'preview') {
            if ($job->scope['targetIdentity'] === '') {
                return ['error' => 'order_legacy_connection_unverified'];
            }
            $job->preview = LegacyOrderJobInput::entries($input['entries'] ?? null, $job->orderIds, 'preview');
            $job->status = 'reviewed';
        } else {
            $entries = LegacyOrderJobInput::entries($input['entries'] ?? null, $job->selectedIds, 'apply');
            $result = array_column($job->result, null, 'orderId');
            foreach ($entries as $entry) {
                $result[$entry['orderId']] = $entry;
            }
            $job->result = array_values($result);
            $job->status = in_array('blocked', array_column($entries, 'status'), true) ? 'partial' : 'applied';
        }
        $job->leaseUntil = 0;

        return $this->save($job);
    }

    private function bind(string $key, LegacyOrderJob $job, string $identity): array
    {
        if ($job->action !== 'preview' || $job->scope['status'] !== 'paused') {
            return ['error' => 'order_legacy_pause_required'];
        }
        if ($job->scope['targetIdentity'] !== '') {
            return $job->scope['targetIdentity'] === $identity && $this->samePausedState($key, $job)
                ? ['job' => $this->entry($job)] : ['error' => 'order_legacy_connection_changed'];
        }
        $status = $this->connections->bindInstallation($key, $job->scope['revision'], $job->scope['stateVersion'], $identity);
        if (isset($status['error'])) {
            return $status;
        }
        $job->scope['stateVersion'] = $status['stateVersion'];
        $job->scope['targetIdentity'] = $identity;

        return $this->save($job);
    }

    private function samePausedState(string $key, LegacyOrderJob $job): bool
    {
        $state = $this->lifecycle->find($key);

        return $state?->status === 'paused' && $state->stateVersion === $job->scope['stateVersion']
            && $state->revision === $job->scope['revision'] && $state->targetIdentity === $job->scope['targetIdentity'];
    }

    private function find(string $key): ?LegacyOrderJob
    {
        $job = $this->database->query(LegacyOrderJob::class)->where('connectionKey', '=', $key)->get()[0] ?? null;

        return $job instanceof LegacyOrderJob && $job->connectionKey === $key ? $job : null;
    }

    private function jobId(string $key, array $input): string
    {
        return hash('sha256', $key . ':' . LegacyOrderJobInput::hex($input['requestKey'] ?? null, 32));
    }

    private function expected(?LegacyOrderJob $job, array $input): bool
    {
        return array_key_exists('expectedJobId', $input) && $input['expectedJobId'] === $job?->jobId;
    }

    private function busy(?LegacyOrderJob $job): bool
    {
        return in_array($job?->status, ['queued', 'running'], true);
    }

    private function save(LegacyOrderJob $job): array
    {
        $saved = $this->database->save($job);
        if (!$saved instanceof LegacyOrderJob) {
            throw new RuntimeException('order_legacy_job_save_failed');
        }

        return ['job' => $this->entry($saved)];
    }

    private function entry(?LegacyOrderJob $job): ?array
    {
        return $job === null ? null : ['id' => $job->jobId, 'connectionKey' => $job->connectionKey, 'action' => $job->action,
            'status' => $job->status, 'scope' => $job->scope, 'salesChannelId' => $job->salesChannelId, 'orderIds' => $job->orderIds,
            'selectedIds' => $job->selectedIds, 'preview' => $job->preview, 'result' => $job->result,
            'error' => $job->errorCode === '' ? null : $job->errorCode];
    }
}

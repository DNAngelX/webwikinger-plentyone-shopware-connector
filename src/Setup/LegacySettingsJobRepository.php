<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace WebwikingerShopware\Setup;

use InvalidArgumentException;
use Plenty\Modules\Plugin\DataBase\Contracts\DataBase;
use RuntimeException;
use WebwikingerShopware\Models\LegacySettingsJob;

class LegacySettingsJobRepository
{
    private const LOCKS = [ConnectionLifecycle::LEGACY_SETTINGS];
    private const LEASE_SECONDS = 300;

    public function __construct(private DataBase $database, private DraftRepository $drafts, private ConnectionLifecycle $lifecycle)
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
        $owner = $this->lifecycle->beginWrite(ConnectionLifecycle::LEGACY_SETTINGS, $key);
        try {
            $job = $this->find($key);
            return match ($action) {
                'preview' => $this->preview($key, $job, $input),
                'apply' => $this->apply($key, $job, $input),
                'claim' => $this->claim($job, $input),
                'finish' => $this->finish($key, $job, $input),
            };
        } finally {
            $this->lifecycle->release($key, self::LOCKS, $owner);
        }
    }

    private function preview(string $key, ?LegacySettingsJob $job, array $input): array
    {
        $id = $this->jobId($key, $input);
        $revision = LegacySettingsInput::hash($input['revision'] ?? null);
        $source = LegacySettingsInput::sourceId($input['legacyConnectionId'] ?? null);
        $scan = LegacySettingsInput::scan($input['scan'] ?? null);
        if ($job?->jobId === $id) {
            return $job->action === 'preview' && $job->revision === $revision && $job->sourceId === $source && $job->scan === $scan
                ? ['job' => $this->entry($job)] : ['error' => 'legacy_settings_job_changed'];
        }
        if ($this->busy($job) || !$this->expected($job, $input)) {
            return ['error' => 'legacy_settings_job_changed'];
        }
        if ($this->drafts->get($revision)?->connectionKey !== $key) {
            return ['error' => 'draft_not_found'];
        }
        $job = $job ?? pluginApp(LegacySettingsJob::class);
        $job->connectionKey = $key;
        $job->revision = $revision;
        $job->sourceId = $source;
        $job->selectedIds = [];
        $job->report = [];
        $job->scan = $scan;

        return $this->queue($job, $id, 'preview');
    }

    private function apply(string $key, ?LegacySettingsJob $job, array $input): array
    {
        $id = $this->jobId($key, $input);
        $review = LegacySettingsInput::hash($input['reviewId'] ?? null);
        $ids = LegacySettingsInput::selection($input['ids'] ?? null);
        if ($job?->jobId === $id) {
            return $job->action === 'apply' && ($job->report['reviewId'] ?? null) === $review && $job->selectedIds === $ids
                ? ['job' => $this->entry($job)] : ['error' => 'legacy_settings_job_changed'];
        }
        if ($job?->status !== 'reviewed' || !$this->expected($job, $input) || ($job->report['reviewId'] ?? null) !== $review) {
            return ['error' => 'legacy_settings_review_stale'];
        }
        $records = array_column($job->report['records'], null, 'id');
        foreach ($ids as $selected) {
            $row = $records[$selected] ?? [];
            if (($row['status'] ?? null) !== 'matched') {
                return ['error' => 'legacy_settings_selection_unverified'];
            }
            if (isset($row['channelRecordId']) && !in_array($row['channelRecordId'], $ids, true)) {
                return ['error' => 'legacy_price_channel_requires_selection'];
            }
        }
        $job->selectedIds = $ids;

        return $this->queue($job, $id, 'apply');
    }

    private function queue(LegacySettingsJob $job, string $id, string $action): array
    {
        $job->jobId = $id;
        $job->action = $action;
        $job->status = 'queued';
        $job->leaseKey = '';
        $job->leaseUntil = 0;
        $job->draftRevision = '';
        $job->errorCode = '';

        return $this->save($job);
    }

    private function claim(?LegacySettingsJob $job, array $input): array
    {
        $worker = LegacySettingsInput::hash($input['workerKey'] ?? null, 32);
        $now = time();
        if (!$this->busy($job)) {
            return ['job' => null];
        }
        if ($job->status === 'running' && $job->leaseUntil > $now) {
            return ['job' => $job->leaseKey === $worker ? $this->entry($job) : null];
        }
        $job->status = 'running';
        $job->leaseKey = $worker;
        $job->leaseUntil = $now + self::LEASE_SECONDS;

        return $this->save($job);
    }

    private function finish(string $key, ?LegacySettingsJob $job, array $input): array
    {
        $id = LegacySettingsInput::hash($input['jobId'] ?? null);
        $worker = LegacySettingsInput::hash($input['workerKey'] ?? null, 32);
        if ($job === null || $job->jobId !== $id || $job->leaseKey !== $worker) {
            return ['error' => 'legacy_settings_lease_changed'];
        }
        if (in_array($job->status, ['reviewed', 'saved', 'failed'], true)) {
            return ['job' => $this->entry($job)];
        }
        if ($job->status !== 'running' || $job->leaseUntil <= time()) {
            return ['error' => 'legacy_settings_lease_changed'];
        }
        if (array_key_exists('error', $input)) {
            $error = $input['error'];
            if (!is_string($error) || preg_match('/\A[a-zA-Z0-9_:.]{1,140}\z/', $error) !== 1) {
                throw new InvalidArgumentException('legacy_settings_request_invalid');
            }
            $job->status = 'failed';
            $job->errorCode = $error;
        } elseif ($job->action === 'preview') {
            $job->report = LegacySettingsInput::report($input['report'] ?? null, $key, $job->revision, $job->sourceId, $job->scan);
            $job->status = 'reviewed';
        } else {
            $target = LegacySettingsInput::hash($input['draftRevision'] ?? null);
            if (($input['reviewId'] ?? null) !== ($job->report['reviewId'] ?? null) || $this->drafts->get($target)?->connectionKey !== $key) {
                return ['error' => 'legacy_settings_draft_not_confirmed'];
            }
            $job->draftRevision = $target;
            $job->status = 'saved';
        }
        $job->leaseUntil = 0;

        return $this->save($job);
    }

    private function find(string $key): ?LegacySettingsJob
    {
        $job = $this->database->query(LegacySettingsJob::class)->where('connectionKey', '=', $key)->get()[0] ?? null;

        return $job instanceof LegacySettingsJob && $job->connectionKey === $key ? $job : null;
    }

    private function jobId(string $key, array $input): string
    {
        return hash('sha256', $key . ':' . LegacySettingsInput::hash($input['requestKey'] ?? null, 32));
    }

    private function expected(?LegacySettingsJob $job, array $input): bool
    {
        return array_key_exists('expectedJobId', $input) && $input['expectedJobId'] === $job?->jobId;
    }

    private function busy(?LegacySettingsJob $job): bool
    {
        return in_array($job?->status, ['queued', 'running'], true);
    }

    private function save(LegacySettingsJob $job): array
    {
        $saved = $this->database->save($job);
        if (!$saved instanceof LegacySettingsJob) {
            throw new RuntimeException('legacy_settings_job_save_failed');
        }

        return ['job' => $this->entry($saved)];
    }

    private function entry(?LegacySettingsJob $job): ?array
    {
        return $job === null ? null : ['id' => $job->jobId, 'connectionKey' => $job->connectionKey, 'baseRevision' => $job->revision,
            'legacyConnectionId' => $job->sourceId, 'action' => $job->action, 'status' => $job->status,
            'scan' => $job->scan === [] ? null : $job->scan,
            'report' => $job->report === [] ? null : $job->report, 'ids' => $job->selectedIds,
            'draftRevision' => $job->draftRevision === '' ? null : $job->draftRevision, 'error' => $job->errorCode === '' ? null : $job->errorCode];
    }
}

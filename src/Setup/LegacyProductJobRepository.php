<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace WebwikingerShopware\Setup;

use Plenty\Modules\Plugin\DataBase\Contracts\DataBase;
use RuntimeException;
use WebwikingerShopware\Models\LegacyProductJob;

class LegacyProductJobRepository
{
    private const LOCKS = [ConnectionLifecycle::LEGACY_PRODUCTS];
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
        $owner = $this->lifecycle->beginWrite(ConnectionLifecycle::LEGACY_PRODUCTS, $key);
        try {
            $job = $this->find($key);

            return match ($action) {
                'preview' => $this->preview($key, $job, $input),
                'apply' => $this->apply($key, $job, $input),
                'claim' => $this->claim($job, $input),
                'renew', 'finish' => $this->complete($key, $job, $action, $input),
            };
        } finally {
            $this->lifecycle->release($key, self::LOCKS, $owner);
        }
    }

    private function preview(string $key, ?LegacyProductJob $job, array $input): array
    {
        $id = $this->jobId($key, $input);
        $revision = LegacySettingsInput::hash($input['revision'] ?? null);
        $selection = LegacyProductJobInput::selection($input['selection'] ?? null);
        if ($job?->jobId === $id) {
            return $job->action === 'preview' && $job->baseRevision === $revision && $job->selection === $selection
                ? ['job' => $this->entry($job)] : ['error' => 'legacy_product_job_changed'];
        }
        if ($this->busy($job) || !$this->expected($job, $input)) {
            return ['error' => 'legacy_product_job_changed'];
        }
        if ($this->drafts->get($revision)?->connectionKey !== $key) {
            return ['error' => 'draft_not_found'];
        }
        $job = $job ?? pluginApp(LegacyProductJob::class);
        $job->connectionKey = $key;
        $job->baseRevision = $revision;
        $job->selection = $selection;
        $job->report = [];
        $job->review = [];

        return $this->queue($job, $id, 'preview');
    }

    private function apply(string $key, ?LegacyProductJob $job, array $input): array
    {
        $id = $this->jobId($key, $input);
        $review = LegacyProductJobInput::review($input);
        if ($job?->jobId === $id) {
            return $job->action === 'apply' && $job->review === $review
                ? ['job' => $this->entry($job)] : ['error' => 'legacy_product_job_changed'];
        }
        if ($job?->status !== 'reviewed' || !$this->expected($job, $input) || $job->report['reviewId'] !== $review['reviewId']) {
            return ['error' => 'legacy_product_review_stale'];
        }
        if (!LegacyProductJobInput::eligible($job->report, $review)) {
            return ['error' => 'legacy_product_review_selection_unverified'];
        }
        $job->review = $review;

        return $this->queue($job, $id, 'apply');
    }

    private function queue(LegacyProductJob $job, string $id, string $action): array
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

    private function claim(?LegacyProductJob $job, array $input): array
    {
        $worker = LegacySettingsInput::hash($input['workerKey'] ?? null, 32);
        $now = time();
        if (!$this->busy($job) || ($job->status === 'running' && $job->leaseUntil > $now && $job->leaseKey !== $worker)) {
            return ['job' => null];
        }
        $job->status = 'running';
        $job->leaseKey = $worker;
        $job->leaseUntil = $now + self::LEASE_SECONDS;

        return $this->save($job);
    }

    private function complete(string $key, ?LegacyProductJob $job, string $action, array $input): array
    {
        $id = LegacySettingsInput::hash($input['jobId'] ?? null);
        $worker = LegacySettingsInput::hash($input['workerKey'] ?? null, 32);
        if ($job === null || $job->jobId !== $id || $job->leaseKey !== $worker) {
            return ['error' => 'legacy_product_lease_changed'];
        }
        if ($action === 'finish' && in_array($job->status, ['reviewed', 'saved', 'failed'], true)) {
            return ['job' => $this->entry($job)];
        }
        $now = time();
        if ($job->status !== 'running' || $job->leaseUntil <= $now) {
            return ['error' => 'legacy_product_lease_changed'];
        }
        if ($action === 'renew') {
            $job->leaseUntil = $now + self::LEASE_SECONDS;

            return $this->save($job);
        }
        if (array_key_exists('error', $input)) {
            $job->errorCode = LegacyProductJobInput::error($input['error']);
            $job->status = 'failed';
        } elseif ($job->action === 'preview') {
            $job->report = LegacyProductJobInput::report($input['report'] ?? null, $key, $job->baseRevision);
            $job->status = 'reviewed';
        } else {
            $revision = LegacySettingsInput::hash($input['draftRevision'] ?? null);
            if (($input['reviewId'] ?? null) !== $job->review['reviewId'] || $this->drafts->get($revision)?->connectionKey !== $key) {
                return ['error' => 'legacy_product_draft_not_confirmed'];
            }
            $job->draftRevision = $revision;
            $job->status = 'saved';
        }
        $job->leaseUntil = 0;

        return $this->save($job);
    }

    private function find(string $key): ?LegacyProductJob
    {
        $job = $this->database->query(LegacyProductJob::class)->where('connectionKey', '=', $key)->get()[0] ?? null;

        return $job instanceof LegacyProductJob && $job->connectionKey === $key ? $job : null;
    }

    private function jobId(string $key, array $input): string
    {
        return hash('sha256', $key . ':' . LegacySettingsInput::hash($input['requestKey'] ?? null, 32));
    }

    private function expected(?LegacyProductJob $job, array $input): bool
    {
        return array_key_exists('expectedJobId', $input) && $input['expectedJobId'] === $job?->jobId;
    }

    private function busy(?LegacyProductJob $job): bool
    {
        return in_array($job?->status, ['queued', 'running'], true);
    }

    private function save(LegacyProductJob $job): array
    {
        $saved = $this->database->save($job);
        if (!$saved instanceof LegacyProductJob) {
            throw new RuntimeException('legacy_product_job_save_failed');
        }

        return ['job' => $this->entry($saved)];
    }

    private function entry(?LegacyProductJob $job): ?array
    {
        return $job === null ? null : ['id' => $job->jobId, 'connectionKey' => $job->connectionKey, 'baseRevision' => $job->baseRevision,
            'action' => $job->action, 'status' => $job->status, 'selection' => $job->selection,
            'report' => $job->report === [] ? null : $job->report, 'review' => $job->review === [] ? null : $job->review,
            'draftRevision' => $job->draftRevision === '' ? null : $job->draftRevision, 'error' => $job->errorCode === '' ? null : $job->errorCode];
    }
}

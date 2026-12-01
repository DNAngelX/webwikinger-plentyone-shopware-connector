<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace WebwikingerShopware\Catalogue;

use Plenty\Modules\Plugin\DataBase\Contracts\DataBase;
use Plenty\Modules\Plugin\DataBase\Contracts\Query;
use Plenty\Plugin\CachingRepository;
use RuntimeException;
use WebwikingerShopware\Models\CatalogueIssue;
use WebwikingerShopware\Models\CatalogueIssueReceipt;
use WebwikingerShopware\Models\SetupDraft;
use WebwikingerShopware\Setup\ConnectionLifecycle;

class IssueRepository
{
    private DataBase $database;
    private CachingRepository $cache;
    private ConnectionLifecycle $lifecycle;

    public function __construct(DataBase $database, CachingRepository $cache, ConnectionLifecycle $lifecycle)
    {
        $this->database = $database;
        $this->cache = $cache;
        $this->lifecycle = $lifecycle;
    }

    public function observe(SetupDraft $draft, array $batch): array
    {
        $key = $draft->connectionKey;
        $lock = ConnectionLifecycle::lockKey(ConnectionLifecycle::ISSUES, $key);
        $owner = hash('sha256', uniqid($lock, true));
        if (!$this->cache->add($lock, $owner, 2)) {
            return ['error' => 'issues_update_in_progress'];
        }

        try {
            if ($this->lifecycle->blocksWrites($key)) {
                return ['error' => 'connection_detached'];
            }
            $receiptId = hash('sha256', $draft->revision . ':' . $batch['runKey'] . ':' . $batch['page'] . ':' . $batch['segment']);
            $payloadHash = hash('sha256', json_encode($batch, JSON_THROW_ON_ERROR));
            $receipt = $this->database->query(CatalogueIssueReceipt::class)->where('receiptId', '=', $receiptId)->get()[0] ?? null;
            if ($receipt instanceof CatalogueIssueReceipt) {
                if ($receipt->payloadHash !== $payloadHash || (($receipt->connectionKey ?? '') !== '' && $receipt->connectionKey !== $key)) {
                    return ['error' => 'issue_observation_conflict'];
                }
                if (($receipt->connectionKey ?? '') === '') {
                    $receipt->connectionKey = $key;
                    $this->saveReceipt($receipt);
                }

                return ['updated' => 0];
            }

            $identities = [];
            foreach ($batch['entries'] as $entry) {
                $subject = $entry['subject'];
                if ($entry['variationId'] === 0 && $entry['productNumber'] === '') {
                    $subject .= ':' . $draft->revision . ':' . $batch['page'];
                }
                $id = hash('sha256', $key . ':' . $entry['job'] . ':' . $entry['phase'] . ':' . $subject);
                $identities[$id] = $entry;
            }
            if ($identities === []) {
                return ['updated' => 0];
            }
            $known = [];
            foreach ($this->query($key)->whereIn('issueId', array_keys($identities))->get() as $row) {
                if ($row instanceof CatalogueIssue) {
                    $known[$row->issueId] = $row;
                }
            }

            $updated = 0;
            $needsReceipt = false;
            foreach ($identities as $id => $entry) {
                $previous = $known[$id] ?? null;
                $version = hash('sha256', $id . ':' . $receiptId);
                $needsReceipt = $needsReceipt || $entry['errors'] !== [];
                if ($previous !== null && $previous->version === $version) {
                    $needsReceipt = true; // A prior attempt may have saved the row and lost its receipt.
                    continue;
                }
                if (($previous !== null && $previous->observedAt > $batch['observedAt'])
                    || ($previous === null && $entry['errors'] === [])) {
                    continue;
                }
                if ($previous !== null && $previous->state === 'resolved' && $entry['errors'] === []) {
                    if ($previous->observedAt < $batch['observedAt']) {
                        $previous->observedAt = $batch['observedAt'];
                        $this->saveIssue($previous);
                    }
                    continue;
                }
                $issue = $previous ?? pluginApp(CatalogueIssue::class);
                $issue->issueId = $id;
                $issue->connectionKey = $key;
                $issue->job = $entry['job'];
                $issue->phase = $entry['phase'];
                $issue->variationId = $entry['variationId'];
                $issue->productNumber = $entry['productNumber'];
                $issue->shopwareProductId = $entry['shopwareProductId'];
                $issue->revision = $draft->revision;
                $issue->runKey = $batch['runKey'];
                $issue->version = $version;
                $issue->observedAt = $batch['observedAt'];
                if ($entry['errors'] === []) {
                    $issue->state = 'resolved';
                } else {
                    $issue->state = 'open';
                    $issue->errors = $entry['errors'];
                    $issue->severity = $this->severity($entry['errors']);
                    $issue->reason = $entry['errors'][0]['code'];
                    if ($issue->firstSeenAt === 0) {
                        $issue->firstSeenAt = $batch['observedAt'];
                    }
                    $issue->lastSeenAt = $batch['observedAt'];
                }
                $this->saveIssue($issue);
                ++$updated;
                $needsReceipt = true;
            }
            if ($needsReceipt) {
                $receipt = pluginApp(CatalogueIssueReceipt::class);
                $receipt->receiptId = $receiptId;
                $receipt->connectionKey = $key;
                $receipt->payloadHash = $payloadHash;
                $receipt->receivedAt = time();
                $this->saveReceipt($receipt);
            }

            return ['updated' => $updated];
        } finally {
            if ($this->cache->get($lock) === $owner) {
                $this->cache->forget($lock);
            }
        }
    }

    public function list(string $key, array $filters, int $page): array
    {
        $query = $this->filtered($key, $filters, []);
        $count = $query->getCountForPagination();
        $rows = $query->orderBy('state', 'asc')->orderBy('lastSeenAt', 'desc')->orderBy('issueId', 'asc')
            ->forPage($page, 25)->get();
        $entries = [];
        foreach ($rows as $issue) {
            $entries[] = [
                'id' => $issue->issueId, 'job' => $issue->job, 'phase' => $issue->phase,
                'variationId' => $issue->variationId, 'productNumber' => $issue->productNumber,
                'shopwareProductId' => $issue->shopwareProductId, 'state' => $issue->state, 'severity' => $issue->severity,
                'reason' => $issue->reason, 'errors' => $issue->errors, 'firstSeenAt' => $issue->firstSeenAt,
                'lastSeenAt' => $issue->lastSeenAt, 'revision' => $issue->revision, 'runKey' => $issue->runKey,
            ];
        }

        return ['connectionKey' => $key, 'page' => $page, 'total' => $count, 'entries' => $entries];
    }

    public function retryTargets(string $key, array $ids): array
    {
        $targets = [];
        foreach ($this->query($key)->whereIn('issueId', $ids)->get() as $issue) {
            if ($issue instanceof CatalogueIssue && $issue->state === 'open' && $issue->variationId > 0) {
                $targets[] = ['job' => $issue->job, 'variationId' => $issue->variationId];
            }
        }

        return $targets;
    }

    public function previewDelete(string $key, array $selection): array
    {
        $versions = $this->selectedVersions($key, $selection);

        return ['count' => count($versions), 'confirmation' => $this->confirmation($key, $versions)];
    }

    public function delete(string $key, array $selection, string $confirmation): array
    {
        $lock = ConnectionLifecycle::lockKey(ConnectionLifecycle::ISSUES, $key);
        $owner = hash('sha256', uniqid($lock, true));
        if (!$this->cache->add($lock, $owner, 2)) {
            return ['error' => 'issues_update_in_progress'];
        }

        try {
            if ($this->lifecycle->blocksWrites($key)) {
                return ['error' => 'connection_detached'];
            }
            $versions = $this->selectedVersions($key, $selection);
            if ($this->confirmation($key, $versions) !== $confirmation) {
                return ['error' => 'issue_selection_changed'];
            }
            $removed = 0;
            foreach (array_chunk($versions, 250) as $slice) {
                if ($this->cache->get($lock) !== $owner) {
                    return ['error' => 'issues_update_in_progress', 'removed' => $removed];
                }
                if (!$this->query($key)->whereIn('version', $slice)->delete()) {
                    return ['error' => 'issue_delete_failed', 'removed' => $removed];
                }
                $removed += count($slice);
            }

            return ['removed' => $removed];
        } finally {
            if ($this->cache->get($lock) === $owner) {
                $this->cache->forget($lock);
            }
        }
    }

    private function selectedVersions(string $key, array $selection): array
    {
        $versions = [];
        $after = '';
        do {
            $query = $this->filtered($key, $selection['filters'], $selection['ids']);
            if ($after !== '') {
                $query->where('issueId', '>', $after);
            }
            $rows = $query->orderBy('issueId', 'asc')->limit(250)->get();
            foreach ($rows as $issue) {
                $versions[] = $issue->version;
                $after = $issue->issueId;
            }
        } while (count($rows) === 250);

        return $versions;
    }

    private function confirmation(string $key, array $versions): string
    {
        return hash('sha256', $key . ':' . implode('', $versions));
    }

    private function filtered(string $key, array $filters, array $ids): Query
    {
        $query = $this->query($key);
        foreach ($filters as $field => $value) {
            if ($field === 'state' && $value === 'all') {
                continue;
            }
            if ($field === 'since') {
                $query->where('lastSeenAt', '>=', $value);
            } elseif ($field === 'until') {
                $query->where('lastSeenAt', '<=', $value);
            } else {
                $query->where($field, '=', $value);
            }
        }
        if ($ids !== []) {
            $query->whereIn('issueId', $ids);
        }

        return $query;
    }

    private function query(string $key): Query
    {
        return $this->database->query(CatalogueIssue::class)->where('connectionKey', '=', $key);
    }

    private function saveIssue(CatalogueIssue $issue): void
    {
        if (!($this->database->save($issue) instanceof CatalogueIssue)) {
            throw new RuntimeException('issue_save_failed');
        }
    }

    private function saveReceipt(CatalogueIssueReceipt $receipt): void
    {
        if (!($this->database->save($receipt) instanceof CatalogueIssueReceipt)) {
            throw new RuntimeException('issue_receipt_save_failed');
        }
    }

    private function severity(array $errors): string
    {
        foreach ($errors as $error) {
            if ($error['code'] !== 'product_visibility_manually_restricted'
                && preg_match('/\A(?:plenty|shopware)_(?:image_)?http_(?:429|5[0-9]{2})(?::|\z)/', $error['code']) !== 1) {
                return 'error';
            }
        }

        return 'warning';
    }
}

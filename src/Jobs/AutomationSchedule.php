<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace WebwikingerShopware\Jobs;

final class AutomationSchedule
{
    public const JOBS = ['catalogue', 'price-stock', 'images', 'orders', 'reference-data', 'translations'];
    private const LEASE_SECONDS = 180;
    private const RELAY_RECENT_SECONDS = 180;
    private array $data;

    public function __construct(array $data)
    {
        $this->data = $data + ['jobs' => [], 'active' => null, 'relayAt' => null, 'orderWrites' => false, 'lastReceipt' => null];
    }

    public function data(): array
    {
        return $this->data;
    }

    public function status(array $connection, array $available, int $now): array
    {
        $rows = [];
        foreach (self::JOBS as $job) {
            $row = $this->row($job);
            $manual = $row['manual'];
            $rows[] = [
                'job' => $job, 'available' => $available[$job] ?? false, 'version' => $row['version'],
                'intervalMinutes' => $row['intervalMinutes'], 'nextDueAt' => $row['nextDueAt'],
                'pendingManual' => $manual === null ? null : ['queuedAt' => $manual['queuedAt'], 'currentRelease' => $this->matches($connection, $manual)],
                'lastAttempt' => $row['lastAttempt'], 'lastConfirmedAt' => $row['lastConfirmedAt'],
            ];
        }
        $active = $this->data['active'];
        $contact = $this->data['relayAt'];
        $age = $contact === null ? null : max(0, $now - $contact);

        return [
            'connectionStatus' => $connection['status'], 'revision' => $connection['revision'],
            'serverTime' => $now, 'relayLastSeenAt' => $this->data['relayAt'], 'relayOrderWrites' => $this->data['orderWrites'],
            'relayContact' => ['status' => $age === null ? 'not_seen' : ($age <= self::RELAY_RECENT_SECONDS ? 'recent' : 'delayed'),
                'ageSeconds' => $age, 'recentWindowSeconds' => self::RELAY_RECENT_SECONDS],
            'shipmentExportAvailable' => in_array($connection['status'], ['active', 'paused'], true)
                && $available['orders'] && ($available['exportShipments'] ?? false),
            'orderStatusActions' => in_array($connection['status'], ['active', 'paused'], true) && $available['orders']
                ? ($available['orderStatusExports'] ?? []) : [],
            'orderDocumentTypes' => in_array($connection['status'], ['active', 'paused'], true) && $available['orders']
                ? ($available['orderDocumentExports'] ?? []) : [],
            'active' => $active === null ? null : $this->summary($active) + ['leaseExpired' => $active['expiresAt'] <= $now],
            'jobs' => $rows,
        ];
    }

    public function configure(array $input, int $now): ?string
    {
        $job = $input['job'];
        $row = $this->row($job);
        if ($row['version'] !== $input['version']) {
            return 'automation_settings_changed';
        }
        if ($row['intervalMinutes'] !== $input['intervalMinutes']) {
            $row['intervalMinutes'] = $input['intervalMinutes'];
            $row['nextDueAt'] = $this->nextDue($row, $now);
            $row['version'] = hash('sha256', $job . ':' . $row['version'] . ':' . $row['intervalMinutes']);
            $this->data['jobs'][$job] = $row;
        }

        return null;
    }

    public function start(array $input, array $connection, array $available, int $now): ?string
    {
        $job = $input['job'];
        $row = $this->row($job);
        if ($row['lastRequestKey'] === $input['requestKey']) {
            return null;
        }
        if ($row['version'] !== $input['version']) {
            return 'automation_settings_changed';
        }
        if ($connection['status'] !== 'active' || !($available[$job] ?? false)) {
            return 'automation_job_unavailable';
        }
        if ($row['manual'] !== null && $this->matches($connection, $row['manual'])) {
            return 'automation_already_queued';
        }
        $row['manual'] = ['queuedAt' => $now, 'revision' => $connection['revision'], 'stateVersion' => $connection['stateVersion']];
        $row['lastRequestKey'] = $input['requestKey'];
        $row['version'] = hash('sha256', $job . ':' . $row['version'] . ':' . $input['requestKey']);
        $this->data['jobs'][$job] = $row;

        return null;
    }

    public function claim(
        string $connectionKey, string $owner, array $connection, array $available, bool $orderWrites, bool $retries, int $now
    ): ?array
    {
        $this->data['relayAt'] = $now;
        $this->data['orderWrites'] = $orderWrites;
        $active = $this->data['active'];
        if ($active !== null && $active['expiresAt'] > $now) {
            return $active['owner'] === $owner && $this->matches($connection, $active) ? $this->summary($active) : null;
        }
        if ($active !== null) {
            $this->record($active, ['status' => 'interrupted', 'runId' => null, 'error' => 'automation_lease_expired', 'confirmed' => 0], $now);
        }

        $candidate = null;
        foreach (self::JOBS as $job) {
            $row = $this->row($job);
            $manual = $row['manual'];
            if ($manual !== null && !$this->matches($connection, $manual)) {
                $row['manual'] = null;
                $row['lastAttempt'] = [
                    'job' => $job, 'trigger' => 'manual', 'startedAt' => null, 'finishedAt' => $now,
                    'status' => 'interrupted', 'runId' => null, 'error' => 'automation_release_changed', 'confirmed' => 0,
                ];
                $this->data['jobs'][$job] = $row;
                $manual = null;
            }
            if ($connection['status'] !== 'active' || !($available[$job] ?? false) || ($job === 'orders' && !$orderWrites)) {
                continue;
            }
            $due = $manual['queuedAt'] ?? $row['nextDueAt'];
            if ($due === null || $due > $now) {
                continue;
            }
            $priority = $manual === null ? 1 : 0;
            if ($candidate === null || $priority < $candidate['priority']
                || ($priority === $candidate['priority'] && $due < $candidate['due'])) {
                $candidate = ['job' => $job, 'priority' => $priority, 'due' => $due];
            }
        }

        if ($candidate === null && (!$retries || $connection['status'] !== 'active')) {
            return null;
        }
        $name = $candidate['job'] ?? 'catalogue-retry';
        $trigger = $candidate === null ? 'queue' : ($candidate['priority'] === 0 ? 'manual' : 'schedule');
        $active = [
            'id' => hash('sha256', $connectionKey . ':' . $name . ':' . $owner . ':' . $now),
            'job' => $name, 'trigger' => $trigger, 'revision' => $connection['revision'], 'stateVersion' => $connection['stateVersion'],
            'startedAt' => $now, 'expiresAt' => $now + self::LEASE_SECONDS, 'owner' => $owner,
        ];
        $this->data['active'] = $active;
        if ($candidate !== null) {
            $row = $this->row($name);
            $row['nextDueAt'] = $this->nextDue($row, $now);
            $row['manual'] = null;
            $this->data['jobs'][$name] = $row;
        }

        return $this->summary($active);
    }

    public function renew(string $id, string $owner, array $connection, int $now): array
    {
        $active = $this->data['active'];
        if (!$this->holds($active, $id, $owner, $now)) {
            return ['error' => 'automation_lease_lost'];
        }
        if (!$this->matches($connection, $active)) {
            return ['error' => 'automation_release_changed'];
        }
        if ($active['expiresAt'] <= $now + self::LEASE_SECONDS - 30) {
            $active['expiresAt'] = $now + self::LEASE_SECONDS;
            $this->data['active'] = $active;
            $this->data['relayAt'] = $now;
        }

        return ['claim' => $this->summary($active)];
    }

    public function finish(string $id, string $owner, array $connection, array $result, int $now): array
    {
        $receipt = $this->data['lastReceipt'];
        if ($receipt !== null && $receipt['id'] === $id && $receipt['owner'] === $owner) {
            return ['attempt' => $receipt['attempt']];
        }
        $active = $this->data['active'];
        if (!$this->holds($active, $id, $owner, $now)) {
            return ['error' => 'automation_lease_lost'];
        }
        if (!$this->matches($connection, $active)) {
            $result['status'] = 'interrupted';
            $result['error'] = 'automation_release_changed';
        }
        $attempt = $this->record($active, $result, $now);
        $this->data['relayAt'] = $now;
        $this->data['lastReceipt'] = ['id' => $id, 'owner' => $owner, 'attempt' => $attempt];

        return ['attempt' => $attempt];
    }

    private function record(array $active, array $result, int $now): array
    {
        $attempt = $this->summary($active) + $result + ['finishedAt' => $now];
        $job = $active['job'];
        if (in_array($job, self::JOBS, true)) {
            $row = $this->row($job);
            $row['lastAttempt'] = $attempt;
            if ($result['confirmed'] > 0) {
                $row['lastConfirmedAt'] = $now;
            }
            $this->data['jobs'][$job] = $row;
        }
        $this->data['active'] = null;

        return $attempt;
    }

    private function row(string $job): array
    {
        return $this->data['jobs'][$job] ?? [
            'intervalMinutes' => null, 'nextDueAt' => null, 'version' => null,
            'manual' => null, 'lastRequestKey' => null, 'lastAttempt' => null, 'lastConfirmedAt' => null,
        ];
    }

    private function summary(array $active): array
    {
        return ['id' => $active['id'], 'job' => $active['job'], 'trigger' => $active['trigger'], 'revision' => $active['revision'],
            'startedAt' => $active['startedAt']];
    }

    private function nextDue(array $row, int $now): ?int
    {
        return $row['intervalMinutes'] === null ? null : $now + 60 * $row['intervalMinutes'];
    }

    private function matches(array $connection, array $work): bool
    {
        return $connection['status'] === 'active' && $connection['revision'] === $work['revision']
            && $connection['stateVersion'] === $work['stateVersion'];
    }

    private function holds(?array $active, string $id, string $owner, int $now): bool
    {
        return $active !== null && $active['id'] === $id && $active['owner'] === $owner && $active['expiresAt'] > $now;
    }
}

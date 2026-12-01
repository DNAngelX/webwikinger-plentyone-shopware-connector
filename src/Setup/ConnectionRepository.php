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
        $lock = 'WebwikingerShopware:connection-state:' . $key;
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
            $saved = $this->database->save($connection);
            if (!$saved instanceof ConnectionState) {
                throw new RuntimeException('Connection state save unsuccessful');
            }

            return $this->report($saved);
        } finally {
            if ($this->cache->get($lock) === $lockOwner) {
                $this->cache->forget($lock);
            }
        }
    }

    private function find(string $key): ?ConnectionState
    {
        $rows = $this->database->query(ConnectionState::class)->where('connectionKey', '=', $key)->get();
        $found = $rows[0] ?? null;

        return $found instanceof ConnectionState ? $found : null;
    }

    private function report(ConnectionState $connection): array
    {
        return [
            'connectionKey' => $connection->connectionKey,
            'status' => $connection->status,
            'revision' => $connection->revision,
            'stateVersion' => $connection->stateVersion,
            'updatedAt' => $connection->updatedAt,
        ];
    }
}

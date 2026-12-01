<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace WebwikingerShopware\Setup;

use Plenty\Modules\Plugin\DataBase\Contracts\DataBase;
use Plenty\Plugin\CachingRepository;
use RuntimeException;
use WebwikingerShopware\Models\AutomationState;
use WebwikingerShopware\Models\CatalogueRetry;
use WebwikingerShopware\Models\ConnectionState;
use WebwikingerShopware\Models\LegacyOrderJob;
use WebwikingerShopware\Models\LegacyProductJob;
use WebwikingerShopware\Models\LegacySettingsJob;

class ConnectionLifecycle
{
    public const STATE = 'connection-state';
    public const DRAFTS = 'connection-drafts';
    public const ISSUES = 'catalogue-issues';
    public const RUNS = 'connection-runs';
    public const RETRIES = 'catalogue-retries';
    public const AUTOMATION = 'automation';
    public const SHIPMENTS = 'shipment-exports';
    public const PRODUCT_MAPPINGS = 'product-mappings';
    public const CATALOGUES = 'catalogue-setup';
    public const IMAGE_QUEUE = 'image-queue';
    public const LEGACY_SETTINGS = 'legacy-settings';
    public const LEGACY_PRODUCTS = 'legacy-products';
    public const LEGACY_ORDERS = 'legacy-order-review';
    public const MAINTENANCE_LOCKS = [self::CATALOGUES, self::STATE, self::DRAFTS, self::ISSUES, self::RUNS, self::RETRIES, self::AUTOMATION,
        self::SHIPMENTS, self::PRODUCT_MAPPINGS, self::IMAGE_QUEUE, self::LEGACY_SETTINGS, self::LEGACY_PRODUCTS, self::LEGACY_ORDERS];

    private DataBase $database;
    private CachingRepository $cache;

    public function __construct(DataBase $database, CachingRepository $cache)
    {
        $this->database = $database;
        $this->cache = $cache;
    }

    public static function lockKey(string $area, string $key): string
    {
        return 'WebwikingerShopware:' . $area . ':' . strtolower($key);
    }

    public static function retired(?string $status): bool
    {
        return in_array($status, ['detached', 'purged'], true);
    }

    public function find(string $key): ?ConnectionState
    {
        $row = $this->database->query(ConnectionState::class)->where('connectionKey', '=', $key)->get()[0] ?? null;

        return $row instanceof ConnectionState ? $row : null;
    }

    public function blocksWrites(string $key): bool
    {
        $connection = $this->find($key);

        return $connection !== null && ($connection->connectionKey !== $key || self::retired($connection->status));
    }

    public function hasLiveWork(string $key): bool
    {
        $now = time();
        $automation = $this->database->query(AutomationState::class)->where('connectionKey', '=', $key)->get()[0] ?? null;
        if ($automation instanceof AutomationState && ($automation->schedule['active']['expiresAt'] ?? 0) > $now) {
            return true;
        }
        foreach ([LegacySettingsJob::class, LegacyProductJob::class, LegacyOrderJob::class] as $migration) {
            if ($this->database->query($migration)->where('connectionKey', '=', $key)
                ->where('status', '=', 'running')->where('leaseUntil', '>', $now)->limit(1)->get() !== []) {
                return true;
            }
        }

        return $this->database->query(CatalogueRetry::class)->where('connectionKey', '=', $key)
            ->where('status', '=', 'running')->where('leaseUntil', '>', $now)->limit(1)->get() !== [];
    }

    public function acquire(string $key, array $areas): ?string
    {
        $owner = hash('sha256', uniqid($key, true));
        $held = [];
        foreach ($areas as $area) {
            if (!$this->cache->add(self::lockKey($area, $key), $owner, 2)) {
                $this->release($key, $held, $owner);

                return null;
            }
            $held[] = $area;
        }

        return $owner;
    }

    public function release(string $key, array $areas, string $owner): void
    {
        foreach (array_reverse($areas) as $area) {
            $lock = self::lockKey($area, $key);
            if ($this->cache->get($lock) === $owner) {
                $this->cache->forget($lock);
            }
        }
    }

    public function holds(string $key, array $areas, string $owner): bool
    {
        foreach ($areas as $area) {
            if ($this->cache->get(self::lockKey($area, $key)) !== $owner) {
                return false;
            }
        }

        return true;
    }

    public function beginWrite(string $area, string $key): string
    {
        $owner = $this->acquire($key, [$area]);
        if ($owner === null) {
            throw new RuntimeException('connection_update_in_progress');
        }
        try {
            $connection = $this->find($key);
            if ($connection !== null && $connection->connectionKey !== $key) {
                throw new RuntimeException('connection_key_mismatch');
            }
            if (self::retired($connection?->status)) {
                throw new RuntimeException('connection_detached');
            }
        } catch (\Throwable $error) {
            $this->release($key, [$area], $owner);
            throw $error;
        }

        return $owner;
    }
}

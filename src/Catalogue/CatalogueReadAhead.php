<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace WebwikingerShopware\Catalogue;

use Plenty\Modules\Catalog\Contracts\CatalogExportServiceContract;
use Plenty\Plugin\CachingRepository;
use Throwable;

class CatalogueReadAhead
{
    private const LOOKAHEAD_PAGES = 8;
    private const LOOKAHEAD_SECONDS = 2;
    private const CACHE_MINUTES = 15;
    private const CACHE_PAGE_BYTES = 524288;
    private const CACHE_WINDOW_BYTES = 2097152;

    private CachingRepository $cache;
    private bool $cacheAvailable = true;

    public function __construct(CachingRepository $cache)
    {
        $this->cache = $cache;
    }

    public function read(CatalogExportServiceContract $export, int $page, string $scope, bool $prefetch = true): array
    {
        $current = $prefetch ? $this->cached($scope, $page) : null;
        if ($current !== null) {
            return $current + ['nativePagesRead' => 0, 'cacheHit' => true];
        }

        $current = ['rows' => [], 'nextPage' => null];
        $position = 0;
        $previous = null;
        $deadline = null;
        $remainingBytes = $prefetch ? self::CACHE_WINDOW_BYTES : 0;
        foreach ($export->getResult() as $batch) {
            ++$position;
            if ($position < $page) {
                continue;
            }
            if ($previous !== null) {
                $entry = ['rows' => $previous, 'nextPage' => $position];
                $this->store($scope, $position - 1, $entry, $remainingBytes);
                if ($position === $page + 1) {
                    $current = $entry;
                }
            }
            if ($position >= $page + self::LOOKAHEAD_PAGES
                || ($position > $page && (!$this->cacheAvailable || time() >= $deadline || $remainingBytes <= 0))) {
                return $current + ['nativePagesRead' => $position, 'cacheHit' => false];
            }
            $deadline ??= time() + self::LOOKAHEAD_SECONDS;
            $previous = [];
            foreach ($batch as $row) {
                if (is_array($row)) {
                    $previous[] = $row;
                }
            }
        }
        if ($previous !== null) {
            $entry = ['rows' => $previous, 'nextPage' => null];
            $this->store($scope, $position, $entry, $remainingBytes);
            if ($position === $page) {
                $current = $entry;
            }
        }

        return $current + ['nativePagesRead' => $position, 'cacheHit' => false];
    }

    private function cached(string $scope, int $page): ?array
    {
        try {
            $value = $this->cache->get($this->key($scope, $page));
            if (is_array($value) && is_array($value['rows'] ?? null) && array_key_exists('nextPage', $value)
                && ($value['nextPage'] === null || $value['nextPage'] === $page + 1)) {
                return $value;
            }
        } catch (Throwable $exception) {
            $this->cacheAvailable = false;
        }

        return null;
    }

    private function store(string $scope, int $page, array $value, int &$remainingBytes): void
    {
        if (!$this->cacheAvailable || $remainingBytes <= 0) {
            return;
        }
        try {
            $bytes = strlen(json_encode($value, JSON_THROW_ON_ERROR));
            if ($bytes > self::CACHE_PAGE_BYTES || $bytes > $remainingBytes) {
                return;
            }
            $remainingBytes -= $bytes;
            $this->cache->add($this->key($scope, $page), $value, self::CACHE_MINUTES);
        } catch (Throwable $exception) {
            $this->cacheAvailable = false;
        }
    }

    private function key(string $scope, int $page): string
    {
        return 'WebwikingerShopware:catalogue-read:' . $scope . ':' . $page;
    }
}

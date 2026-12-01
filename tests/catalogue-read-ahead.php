<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace Plenty\Modules\Catalog\Contracts {
    interface CatalogExportServiceContract
    {
        public function getResult(): iterable;
    }
}

namespace Plenty\Plugin {
    class CachingRepository
    {
        private array $entries = [];
        public bool $unavailable = false;

        public function get(string $key): mixed
        {
            if ($this->unavailable) {
                throw new \RuntimeException('cache unavailable');
            }
            return $this->entries[$key] ?? null;
        }

        public function add(string $key, array $value, int $minutes): bool
        {
            if ($this->unavailable) {
                throw new \RuntimeException('cache unavailable');
            }
            if ($minutes !== 15 || isset($this->entries[$key])) {
                return false;
            }
            $this->entries[$key] = $value;
            return true;
        }
    }
}

namespace {
    use Plenty\Modules\Catalog\Contracts\CatalogExportServiceContract;
    use Plenty\Plugin\CachingRepository;
    use WebwikingerShopware\Catalogue\CatalogueReadAhead;

    require __DIR__ . '/../src/Catalogue/CatalogueReadAhead.php';

    final class PagedExport implements CatalogExportServiceContract
    {
        public int $visits = 0;

        public function __construct(private array $pages)
        {
        }

        public function getResult(): iterable
        {
            foreach ($this->pages as $page) {
                ++$this->visits;
                yield $page;
            }
        }
    }

    function expect($expected, $actual, string $test): void
    {
        if ($actual !== $expected) {
            throw new \RuntimeException($test);
        }
    }

    $pages = array_map(static fn (int $number): array => [['variationId' => $number], ['variationId' => $number + 100]], range(1, 20));
    $pages[8][] = ['variationId' => 999];
    $cache = new CachingRepository();
    $service = new CatalogueReadAhead($cache);
    $source = new PagedExport($pages);
    $cacheHits = 0;
    for ($page = 1; $page <= 20; ++$page) {
        $result = $service->read($source, $page, 'first');
        expect($pages[$page - 1], $result['rows'], 'Preserve the SDK rows and grouping for every page');
        expect($page < 20 ? $page + 1 : null, $result['nextPage'], 'Keep the original pagination');
        if ($result['cacheHit']) {
            ++$cacheHits;
            expect(0, $result['nativePagesRead'], 'A cache hit avoids opening the native iterator');
        }
    }
    expect(17, $cacheHits, 'Read-ahead reuses 17 of 20 pages');
    expect(46, $source->visits, 'Scan each source window once with one page of lookahead');
    $other = $service->read($source, 1, 'another run');
    expect(false, $other['cacheHit'], 'Another read scope gets its own fresh source data');
    $trailing = new PagedExport([[['variationId' => 7]], []]);
    $first = $service->read($trailing, 1, 'empty end');
    expect(2, $first['nextPage'], 'Keep an empty trailing page when the SDK yields one');
    $last = $service->read($trailing, 2, 'empty end');
    expect(['rows' => [], 'nextPage' => null, 'nativePagesRead' => 0, 'cacheHit' => true], $last, 'An empty terminal page can be cached');
    $cache->unavailable = true;
    $fallback = $service->read($source, 16, 'unavailable cache');
    expect($pages[15], $fallback['rows'], 'A cache failure does not interrupt the plan');
    expect(17, $fallback['nextPage'], 'Source fallback still announces the next page');
    expect(17, $fallback['nativePagesRead'], 'Do not read extra pages when the cache is unavailable');
    echo "Catalogue page read-ahead preserves source paging and avoids repeat reads.\n";
}

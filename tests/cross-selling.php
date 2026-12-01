<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace Plenty\Plugin\Http {
    class Request
    {
    }
}

namespace {
    use Plenty\Plugin\Http\Request;
    use WebwikingerShopware\Catalogue\CrossSellingSource;
    use WebwikingerShopware\Catalogue\ProductPreview;
    use WebwikingerShopware\Setup\CoreAccountApi;
    use WebwikingerShopware\Setup\ProductMappingRepository;

    require __DIR__ . '/../src/Setup/CoreAccountApi.php';
    require __DIR__ . '/../src/Catalogue/CrossSellingSource.php';
    require __DIR__ . '/../src/Catalogue/ProductPreview.php';
    require __DIR__ . '/../src/Catalogue/ProductSeoPlan.php';
    require __DIR__ . '/../src/Setup/ProductMappingRepository.php';

    final class CrossSellingApi extends CoreAccountApi
    {
        public array $requests = [];
        public array $missing = [];

        public function __construct()
        {
        }

        public function variationCrossSelling(Request $request, array $variationIds): array
        {
            $this->requests[] = $variationIds;
            $rows = [
                7 => ['id' => 7, 'base' => ['itemId' => 1, 'isMain' => true, 'crossSelling' => [
                    ['itemId' => 1, 'crossItemId' => 13, 'relationship' => 'Accessory'],
                    ['itemId' => 1, 'crossItemId' => 12, 'relationship' => 'Accessory'],
                    ['itemId' => 1, 'crossItemId' => 12, 'relationship' => 'Accessory'],
                    ['itemId' => 1, 'crossItemId' => 11, 'relationship' => 'Bundle'],
                    ['itemId' => 1, 'crossItemId' => 1, 'relationship' => 'Similar'],
                ]]],
                8 => ['id' => 8, 'base' => ['itemId' => 1, 'isMain' => false, 'crossSelling' => []]],
                9 => ['id' => 9, 'base' => ['itemId' => 2, 'isMain' => true, 'crossSelling' => []]],
            ];
            return ['data' => ['entries' => array_values(array_intersect_key($rows, array_fill_keys($variationIds, true))), 'isLastPage' => true]];
        }

        public function mainVariationsForItems(Request $request, array $itemIds): array
        {
            $this->requests[] = $itemIds;
            return ['data' => ['entries' => array_map(static fn (int $id): array =>
                ['id' => $id + 100, 'itemId' => $id, 'isMain' => true], array_values(array_diff($itemIds, $this->missing))),
                'isLastPage' => true]];
        }
    }

    function expect($expected, $actual, string $test): void
    {
        if ($expected !== $actual) {
            throw new RuntimeException($test);
        }
    }

    $api = new CrossSellingApi();
    $service = new CrossSellingSource($api);
    $request = new Request();
    $rows = [['variationId' => '7'], ['variationId' => 8], ['variationId' => 9], ['variationId' => 10]];
    $scope = '1:example';
    $manualProduct = str_repeat('a', 32);
    $result = $service->enrich($request, $rows, $scope, [112 => $manualProduct, 111 => null]);
    $empty = ['Accessory' => [], 'ReplacementPart' => [], 'Similar' => [], 'Bundle' => []];
    expect(['groups' => ['Accessory' => [$manualProduct, ProductPreview::shopwareId($scope, 113)]] + $empty],
        $result[0]['_crossSelling'], 'Resolve main products deterministically and respect mappings and exclusions.');
    expect($rows[1], $result[1], 'A child does not own item recommendations.');
    expect(['groups' => $empty], $result[2]['_crossSelling'], 'An empty source explicitly clears the owned groups.');
    expect(['issue' => 'cross_selling_source_variation_missing'], $result[3]['_crossSelling'], 'Missing source does not clear a recommendation.');
    expect([[7, 8, 9, 10], [12, 13, 11]], $api->requests, 'Resolve each source and related item once per page.');
    $storedProduct = str_repeat('b', 32);
    $mappingRepository = new class($storedProduct) extends ProductMappingRepository {
        public function __construct(private string $target)
        {
        }

        public function resolve(array $configuration, array $variationIds): array
        {
            expect([112, 113, 111], $variationIds, 'Bulk lookup includes targets beyond the source page.');

            return [112 => $this->target, 113 => null, 111 => null];
        }
    };
    $mapped = $service->enrich($request, $rows, $scope, [], [7 => true], $mappingRepository, ['productMappingSetId' => str_repeat('c', 64)]);
    expect(['groups' => ['Accessory' => [$storedProduct]] + $empty], $mapped[0]['_crossSelling'],
        'Cross-selling reads the sealed set and honors its exclusions.');
    $api->missing = [13];
    $result = $service->enrich($request, $rows, $scope, [], [7 => true]);
    expect(['issue' => 'cross_selling_target_main_variation_missing:13'], $result[0]['_crossSelling'],
        'An incomplete target list leaves existing Shopware groups alone.');
    expect($rows[2], $result[2], 'A targeted retry reads only its targets.');
    echo "Cross-selling source plans passed.\n";
}

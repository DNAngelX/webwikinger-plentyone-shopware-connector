<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace Shopware\Core\Framework\Uuid {
    class Uuid
    {
        public static function isValid(string $value): bool { return preg_match('/\A[a-f0-9]{32}\z/', $value) === 1; }
    }
}

namespace {
    use Plenty\Modules\Item\SalesPrice\Contracts\SalesPriceSearchRepositoryContract;
    use Plenty\Modules\Item\SalesPrice\Models\SalesPriceSearchResponse;
    use Webwikinger\Plenty\Catalogue\AdvancedPriceRows;
    use WebwikingerShopware\Catalogue\AdvancedPriceSource;
    use WebwikingerShopware\Catalogue\ProductPreview;
    use WebwikingerShopware\Setup\AdvancedPriceConfiguration;
    use WebwikingerShopware\Setup\SetupConfiguration;

    require __DIR__ . '/contextual-prices.php';
    require __DIR__ . '/../src/Setup/AdvancedPriceConfiguration.php';
    require __DIR__ . '/../src/Catalogue/AdvancedPriceSource.php';
    require __DIR__ . '/../shopware/WebwikingerPlenty/src/Catalogue/AdvancedPriceRows.php';

    $rule = str_repeat('1', 32);
    $otherRule = str_repeat('2', 32);
    $first = ['ruleId' => $rule, 'quantityEnd' => 4, 'salesPriceId' => 3, 'listPriceId' => 5,
        'currencyCode' => 'EUR', 'shopwareCurrencyId' => $eur];
    $last = array_replace($first, ['quantityEnd' => null, 'salesPriceId' => 4, 'listPriceId' => null]);
    $plnLast = array_replace($last, ['currencyCode' => 'PLN', 'shopwareCurrencyId' => $pln, 'salesPriceId' => 7]);
    $unlimited = array_replace($last, ['ruleId' => $otherRule, 'salesPriceId' => 8]);
    $config = AdvancedPriceConfiguration::normalize([$plnLast, $last, $unlimited, $first]);
    same([4, null, null, null], array_column($config, 'quantityEnd'), 'Sort finite limits ahead of open limits');
    same([3, 4, 7, 8], array_column($config, 'salesPriceId'), 'Order same-tier prices by currency');
    rejected(fn () => AdvancedPriceConfiguration::normalize([$first, $first]), 'advancedPrices');
    rejected(fn () => AdvancedPriceConfiguration::normalize([$first, array_replace($last, ['shopwareCurrencyId' => $pln])]), 'advancedPrices');
    rejected(fn () => AdvancedPriceConfiguration::normalize([array_diff_key($first, ['quantityEnd' => true])]), 'advancedPrices');
    same([], SetupConfiguration::normalize($input + ['advancedPrices' => []])['advancedPrices'], 'Keep explicit clearing');
    same(false, isset(SetupConfiguration::normalize($input)['advancedPrices']), 'Keep existing configurations unmanaged');

    $prices = new class implements SalesPriceSearchRepositoryContract {
        public array $requests = [];
        public function search($request) {}
        public function searchAll($request): array
        {
            $this->requests[] = [$request->variationId, $request->type];
            if ($request->variationId === 24) {
                throw new RuntimeException('fixture outage');
            }
            if ($request->variationId === 23) {
                return [];
            }
            if ($request->type === 'rrp') {
                return [self::price(5, 23, 18, 'EUR')];
            }
            $prices = [self::price(3, 15, 11, 'EUR'), self::price(4, 12, 9, 'EUR')];
            if ($request->variationId === 21) {
                $prices[] = self::price(7, 54, 46, 'PLN');
            }
            return $prices;
        }

        private static function price(int $id, int $gross, int $net, string $code): SalesPriceSearchResponse
        {
            $row = new SalesPriceSearchResponse($gross, $net, $code);
            $row->salesPriceId = $id;
            return $row;
        }
    };
    $source = new AdvancedPriceSource($prices);
    $items = $source->enrich([$row, ['variationId' => 22], ['variationId' => 23], ['variationId' => 24],
        ['variationId' => 25], ['variationId' => 26]], $config, [25 => null], [21 => true, 22 => true, 23 => true, 24 => true, 25 => true]);
    $work = $items[0]['_advancedPrices']['rows'];
    same([1, 5], array_column($work, 'quantityStart'), 'Keep stable quantity boundaries');
    same([4, null], array_column($work, 'quantityEnd'), 'Keep the open upper bound');
    same([$eur, $pln], array_column($work[1]['price'], 'currencyId'), 'Group currencies in a Shopware tier');
    same(23.0, $work[0]['price'][0]['listPrice']['gross'], 'Resolve RRP by ID');
    same('advanced_price_rule_incomplete:' . $rule, $items[1]['_advancedPrices']['issue'], 'Do not shift boundaries on partial prices');
    same([], $items[2]['_advancedPrices']['rows'], 'A product without the rules receives an empty list');
    same('advanced_price_lookup_failed', $items[3]['_advancedPrices']['issue'], 'An outage does not look like a clearing plan');
    same([['variationId' => 25], ['variationId' => 26]], array_slice($items, 4), 'Skip excluded and untargeted variations');
    same($work, AdvancedPriceRows::normalize($work), 'Companion accepts source plan');
    $overlap = array_replace($work[1], ['quantityStart' => 4]);
    rejected(fn () => AdvancedPriceRows::normalize([$work[0], $overlap]), 'advanced_price_input_invalid');
    $fixture = $items[0] + ['priceGross' => 15, 'priceNet' => 11];
    same($work, ProductPreview::batch([$fixture], [5 => str_repeat('d', 32)], $eur, 'test')['products'][0]['advancedPrices'],
        'Include advance prices in full catalogue');
    same($work, ProductPreview::batch([$fixture], [], $eur, 'test', [], ['prices' => true, 'stocks' => false])['products'][0]['advancedPrices'],
        'Include advance prices in the price-only job');
    same(false, isset(ProductPreview::batch([$fixture], [], null, 'test', [], ['prices' => false, 'stocks' => true])['products'][0]['advancedPrices']),
        'Do not include advance prices in the stock-only job');
    echo "Advanced price configuration and source passed\n";
}

<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace Plenty\Modules\Item\SalesPrice\Contracts {
    interface SalesPriceSearchRepositoryContract { public function search($request); }
}

namespace Plenty\Modules\Item\SalesPrice\Models {
    class SalesPriceSearchRequest
    {
        public $variationId, $plentyId, $countryId, $currency, $referrerId, $quantity, $type;
    }

    class SalesPriceSearchResponse
    {
        public int $salesPriceId = 1;
        public ?float $lowestPrice = null;
        public ?float $lowestPriceNet = null;
        public function __construct(public $price, public $priceNet, public string $currency) {}
    }
}

namespace Plenty\Modules\Order\Currency\Contracts {
    interface CurrencyRepositoryContract { public function getCurrency($code); }
}

namespace Plenty\Modules\Order\Shipping\Countries\Contracts {
    interface CountryRepositoryContract { public function getCountryByIso($code, $field); }
}

namespace {
    use Plenty\Modules\Item\SalesPrice\Contracts\SalesPriceSearchRepositoryContract;
    use Plenty\Modules\Item\SalesPrice\Models\SalesPriceSearchResponse;
    use Plenty\Modules\Order\Currency\Contracts\CurrencyRepositoryContract;
    use Plenty\Modules\Order\Shipping\Countries\Contracts\CountryRepositoryContract;
    use WebwikingerShopware\Catalogue\ContextualPrices;
    use WebwikingerShopware\Catalogue\ProductPreview;
    use WebwikingerShopware\Setup\SetupConfiguration;

    require __DIR__ . '/domain.php';
    require __DIR__ . '/../src/Catalogue/ContextualPrices.php';

    function pluginApp(string $class) { return new $class(); }

    $prices = new class implements SalesPriceSearchRepositoryContract {
        public array $requests = [];
        public function search($request)
        {
            $this->requests[] = clone $request;
            if ($request->variationId === 22 && $request->currency === 'EUR') {
                return new SalesPriceSearchResponse('bad', 9, 'EUR');
            }
            if ($request->currency === 'PLN') {
                return $request->variationId === 21 && $request->type === 'default'
                    ? new SalesPriceSearchResponse(0, 0, 'PLN') : null;
            }
            if ($request->referrerId === 7.0) {
                return null;
            }
            if ($request->type === 'rrp') {
                return new SalesPriceSearchResponse(21, 17, 'EUR');
            }
            $base = new SalesPriceSearchResponse(14, 11, 'EUR');
            $base->lowestPrice = 13;
            $base->lowestPriceNet = 10;

            return $base;
        }
    };
    $countries = new class implements CountryRepositoryContract {
        public function getCountryByIso($code, $field) { return (object)['id' => ['DE' => 1, 'PL' => 2][$code] ?? 0]; }
    };
    $currencies = new class implements CurrencyRepositoryContract {
        public function getCurrency($code) { return (object)['currency' => $code]; }
    };
    $channelA = str_repeat('a', 32);
    $channelB = str_repeat('b', 32);
    $eur = str_repeat('e', 32);
    $pln = str_repeat('f', 32);
    $input = ['connectionKey' => 'sample', 'label' => 'Sample', 'plentyClientId' => 3, 'transport' => 'lanRelay',
        'catalogueId' => 'catalogue-id', 'jobs' => ['prices' => true],
        'channelAssignments' => [
            ['plentyReferrerId' => 7, 'shopwareSalesChannelId' => $channelA],
            ['plentyReferrerId' => 9, 'shopwareSalesChannelId' => $channelB],
        ]];
    $entries = [
        ['shopwareSalesChannelId' => $channelA, 'countryCode' => 'DE', 'currencyCode' => 'EUR', 'shopwareCurrencyId' => $eur],
        ['shopwareSalesChannelId' => $channelB, 'countryCode' => 'DE', 'currencyCode' => 'EUR', 'shopwareCurrencyId' => $eur],
        ['shopwareSalesChannelId' => $channelB, 'countryCode' => 'PL', 'currencyCode' => 'PLN', 'shopwareCurrencyId' => $pln],
    ];
    $configured = SetupConfiguration::normalize($input + ['priceContexts' => $entries]);
    same($entries, $configured['priceContexts'], 'Keep priority order');
    same([], SetupConfiguration::warnings($configured), 'Contexts supply the price currency');
    same(SetupConfiguration::normalize($input), SetupConfiguration::normalize($input + ['priceContexts' => []]), 'Empty rules preserve existing revisions');
    rejected(fn () => SetupConfiguration::normalize($input + ['priceContexts' => [$entries[0], $entries[0]]]), 'priceContexts');
    $bad = $entries[1];
    $bad['shopwareCurrencyId'] = $pln;
    rejected(fn () => SetupConfiguration::normalize($input + ['priceContexts' => [$entries[0], $bad]]), 'priceContexts');
    $bad['shopwareSalesChannelId'] = str_repeat('c', 32);
    rejected(fn () => SetupConfiguration::normalize($input + ['priceContexts' => [$bad]]), 'priceContexts');

    $source = new ContextualPrices($prices, $countries, $currencies);
    $row = ['variationId' => 21, 'name' => 'Sample', 'productNumber' => 'TEST-21', 'plentyTaxId' => 5, 'stock' => 9];
    $rows = $source->enrich([$row, ['variationId' => 22], ['variationId' => 23], ['variationId' => 24]], $configured, [23 => null], [21 => true, 22 => true, 23 => true]);
    $eurPrice = ['currencyId' => $eur, 'gross' => 14.0, 'net' => 11.0, 'linked' => false,
        'regulationPrice' => ['gross' => 13.0, 'net' => 10.0, 'linked' => false],
        'listPrice' => ['gross' => 21.0, 'net' => 17.0, 'linked' => false]];
    $plnPrice = ['currencyId' => $pln, 'gross' => 0.0, 'net' => 0.0, 'linked' => false, 'listPrice' => null];
    same(['prices' => [$eurPrice, $plnPrice], 'issues' => []], $rows[0]['_contextualPrices'], 'Resolve and group prices');
    same(['sales_price_lookup_failed:EUR', 'sales_price_missing:PLN'], $rows[1]['_contextualPrices']['issues'], 'Report bad and missing results per currency');
    same([['variationId' => 23], ['variationId' => 24]], array_slice($rows, 2), 'Do not resolve excluded and unrelated rows');
    same([7.0, 9.0, 9.0, 9.0, 9.0], array_map(fn ($row) => $row->referrerId, array_slice($prices->requests, 0, 5)), 'Use configured order origins and precedence');
    same([1, 1, 1, 2, 2], array_map(fn ($row) => $row->countryId, array_slice($prices->requests, 0, 5)), 'Use configured country');
    same(['default', 'default', 'rrp', 'default', 'rrp'], array_map(fn ($row) => $row->type, array_slice($prices->requests, 0, 5)), 'Use RRP only from the winning context');
    foreach ($prices->requests as $request) {
        same(3, $request->plentyId, 'Use the configured PlentyONE client');
        same(1, $request->quantity, 'Resolve the base price at quantity one');
    }
    $full = ProductPreview::batch([$rows[0]], [5 => str_repeat('c', 32)], null, 'test');
    same([$eurPrice, $plnPrice], $full['products'][0]['price'], 'Full price payload is independent of the legacy currency');
    $priceOnly = ProductPreview::batch([$rows[0]], [], null, 'test', [], ['prices' => true, 'stocks' => false]);
    same([$eurPrice, $plnPrice], $priceOnly['products'][0]['prices'], 'Targeted price payload contains the contextual price list');
    $stockOnly = ProductPreview::batch([$row], [], null, 'test', [], ['prices' => false, 'stocks' => true]);
    same(['id', 'productNumber', 'stock'], array_keys($stockOnly['products'][0]), 'Stock-only preview needs no price');
    $unresolved = ProductPreview::batch([$rows[1] + ['productNumber' => 'TEST-22']], [], null, 'test', [],
        ['prices' => true, 'stocks' => false]);
    same([], $unresolved['products'], 'Missing contextual prices block the full row');
    echo "Contextual price lookup passed\n";
}

<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace WebwikingerShopware\Catalogue;

use InvalidArgumentException;
use Plenty\Modules\Item\SalesPrice\Contracts\SalesPriceSearchRepositoryContract;
use Plenty\Modules\Item\SalesPrice\Models\SalesPriceSearchRequest;
use Plenty\Modules\Item\SalesPrice\Models\SalesPriceSearchResponse;
use Plenty\Modules\Order\Currency\Contracts\CurrencyRepositoryContract;
use Plenty\Modules\Order\Shipping\Countries\Contracts\CountryRepositoryContract;
use Throwable;

class ContextualPrices
{
    private SalesPriceSearchRepositoryContract $prices;
    private CountryRepositoryContract $countries;
    private CurrencyRepositoryContract $currencies;

    public function __construct(SalesPriceSearchRepositoryContract $prices, CountryRepositoryContract $countries,
        CurrencyRepositoryContract $currencies)
    {
        $this->prices = $prices;
        $this->countries = $countries;
        $this->currencies = $currencies;
    }

    public function enrich(array $rows, array $configuration, array $overrides, ?array $targets = null): array
    {
        if ($rows === [] || empty($configuration['priceContexts'])) {
            return $rows;
        }
        $contexts = $this->contexts($configuration['priceContexts'], $configuration['channelAssignments']);
        $plentyClientId = $configuration['plentyClientId'];
        $resolved = [];
        foreach ($rows as $index => $row) {
            $variation = filter_var($row['variationId'] ?? null, FILTER_VALIDATE_INT);
            if ($variation === false || $variation < 1 || ($targets !== null && !isset($targets[$variation]))
                || (array_key_exists($variation, $overrides) && $overrides[$variation] === null)) {
                continue;
            }
            if (!isset($resolved[$variation])) {
                $resolved[$variation] = $this->resolve($variation, $plentyClientId, $contexts);
            }
            $rows[$index]['_contextualPrices'] = $resolved[$variation];
        }

        return $rows;
    }

    private function contexts(array $definitions, array $assignments): array
    {
        $refs = array_column($assignments, 'plentyReferrerId', 'shopwareSalesChannelId');
        $countries = [];
        $currencies = [];
        $contexts = [];
        foreach ($definitions as $row) {
            $country = $row['countryCode'];
            $currency = $row['currencyCode'];
            try {
                if (!isset($countries[$country])) {
                    $countries[$country] = (int)($this->countries->getCountryByIso($country, 'isoCode2')->id ?? 0);
                }
                if (!isset($currencies[$currency])) {
                    $currencies[$currency] = $this->currencies->getCurrency($currency)->currency ?? '';
                }
            } catch (Throwable $exception) {
                throw new InvalidArgumentException('sales_price_context_unknown');
            }
            if ($countries[$country] < 1 || $currencies[$currency] !== $currency) {
                throw new InvalidArgumentException('sales_price_context_unknown');
            }
            $contexts[$row['shopwareCurrencyId']][] = [
                'countryId' => $countries[$country], 'currency' => $currency,
                'referrerId' => $refs[$row['shopwareSalesChannelId']],
            ];
        }

        return $contexts;
    }

    private function resolve(int $variation, int $plentyClientId, array $contexts): array
    {
        $prices = [];
        $issues = [];
        foreach ($contexts as $destination => $candidates) {
            $currency = $candidates[0]['currency'];
            try {
                $result = $this->price($variation, $plentyClientId, $destination, $candidates);
            } catch (Throwable $exception) {
                $issues[] = 'sales_price_lookup_failed:' . $currency;
                continue;
            }
            if ($result === null) {
                $issues[] = 'sales_price_missing:' . $currency;
            } else {
                $prices[] = $result;
            }
        }

        return ['prices' => $prices, 'issues' => $issues];
    }

    private function price(int $variation, int $clientId, string $destination, array $candidates): ?array
    {
        foreach ($candidates as $context) {
            $request = pluginApp(SalesPriceSearchRequest::class);
            $request->variationId = $variation;
            $request->plentyId = $clientId;
            $request->countryId = $context['countryId'];
            $request->currency = $context['currency'];
            $request->referrerId = $context['referrerId'];
            $request->quantity = 1;
            $request->type = 'default';
            $source = $this->prices->search($request);
            $base = $this->amounts($source, $context['currency']);
            if ($base === null) {
                continue;
            }
            $request->type = 'rrp';
            $listPrice = $this->amounts($this->prices->search($request), $context['currency']);
            if ($listPrice !== null && ($listPrice['net'] <= $base['net'] || $listPrice['gross'] <= $base['gross'])) {
                $listPrice = null;
            }
            $lowestGross = $source->lowestPrice ?? null;
            $lowestNet = $source->lowestPriceNet ?? null;
            if (is_numeric($lowestGross) && is_numeric($lowestNet)
                && (float)$lowestGross > 0 && (float)$lowestGross <= PHP_FLOAT_MAX
                && (float)$lowestNet > 0 && (float)$lowestNet <= PHP_FLOAT_MAX) {
                $base['regulationPrice'] = ['gross' => (float)$lowestGross, 'net' => (float)$lowestNet, 'linked' => false];
            }

            return ['currencyId' => $destination] + $base + ['listPrice' => $listPrice];
        }

        return null;
    }

    private function amounts($response, string $currency): ?array
    {
        if (!$response instanceof SalesPriceSearchResponse || (int)$response->salesPriceId < 1) {
            return null;
        }
        $gross = $response->price;
        $net = $response->priceNet;
        $resolvedCurrency = $response->currency ?? '';
        if (($resolvedCurrency !== '' && $resolvedCurrency !== $currency) || !is_numeric($gross) || !is_numeric($net)
            || !((float)$gross >= 0 && (float)$gross <= PHP_FLOAT_MAX && (float)$net >= 0 && (float)$net <= PHP_FLOAT_MAX)) {
            throw new InvalidArgumentException('invalid_sales_price_result');
        }

        return ['gross' => (float)$gross, 'net' => (float)$net, 'linked' => false];
    }
}

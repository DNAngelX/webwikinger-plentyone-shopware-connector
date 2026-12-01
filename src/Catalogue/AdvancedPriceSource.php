<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace WebwikingerShopware\Catalogue;

use InvalidArgumentException;
use Plenty\Modules\Item\SalesPrice\Contracts\SalesPriceSearchRepositoryContract;
use Plenty\Modules\Item\SalesPrice\Models\SalesPriceSearchRequest;
use Plenty\Modules\Item\SalesPrice\Models\SalesPriceSearchResponse;
use Throwable;

class AdvancedPriceSource
{
    private SalesPriceSearchRepositoryContract $prices;

    public function __construct(SalesPriceSearchRepositoryContract $prices)
    {
        $this->prices = $prices;
    }

    public function enrich(array $rows, array $definitions, array $overrides, ?array $targets = null): array
    {
        $plans = [];
        $rules = [];
        foreach ($definitions as $row) {
            $rules[$row['ruleId']][$row['quantityEnd'] ?? 2147483647][] = $row;
        }
        $includeRrp = array_filter(array_column($definitions, 'listPriceId')) !== [];
        foreach ($rows as $index => $row) {
            $id = filter_var($row['variationId'] ?? null, FILTER_VALIDATE_INT);
            if ($id === false || $id < 1 || ($targets !== null && !isset($targets[$id]))
                || (array_key_exists($id, $overrides) && $overrides[$id] === null)) {
                continue;
            }
            if (!isset($plans[$id])) {
                try {
                    $plans[$id] = ['rows' => $rules ? $this->plan($id, $rules, $includeRrp) : []];
                } catch (InvalidArgumentException $exception) {
                    $plans[$id] = ['issue' => $exception->getMessage()];
                } catch (Throwable $exception) {
                    $plans[$id] = ['issue' => 'advanced_price_lookup_failed'];
                }
            }
            $rows[$index]['_advancedPrices'] = $plans[$id];
        }

        return $rows;
    }

    private function plan(int $variation, array $rules, bool $includeRrp): array
    {
        $base = $this->search($variation, 'default');
        $list = $includeRrp ? $this->search($variation, 'rrp') : [];
        $prices = [];
        foreach ($rules as $id => $tiers) {
            $start = 1;
            $rulePrices = [];
            $missing = 0;
            foreach ($tiers as $tier) {
                $end = $tier[0]['quantityEnd'];
                $tierPrices = [];
                foreach ($tier as $row) {
                    $source = $this->lookup($base, $row['salesPriceId'], $row['currencyCode']);
                    if ($source === null) {
                        ++$missing;
                        continue;
                    }
                    $price = ['currencyId' => $row['shopwareCurrencyId']] + $this->amounts($source->price, $source->priceNet);
                    if ((float)($source->lowestPrice ?? 0) > 0 && (float)($source->lowestPriceNet ?? 0) > 0) {
                        $price['regulationPrice'] = $this->amounts($source->lowestPrice, $source->lowestPriceNet);
                    }
                    if ($row['listPriceId'] !== null) {
                        $rrp = $this->lookup($list, $row['listPriceId'], $row['currencyCode']);
                        if ($rrp !== null) {
                            $reference = $this->amounts($rrp->price, $rrp->priceNet);
                            if ($reference['gross'] > $price['gross'] && $reference['net'] > $price['net']) {
                                $price['listPrice'] = $reference;
                            }
                        }
                    }
                    $tierPrices[] = $price;
                }
                if ($tierPrices !== []) {
                    $rulePrices[] = ['ruleId' => $id, 'quantityStart' => $start, 'quantityEnd' => $end, 'price' => $tierPrices];
                }
                if ($end !== null) {
                    $start = $end + 1;
                }
            }
            if ($rulePrices !== [] && $missing > 0) {
                throw new InvalidArgumentException('advanced_price_rule_incomplete:' . $id);
            }
            $prices = array_merge($prices, $rulePrices);
        }

        return $prices;
    }

    private function search(int $variation, string $type): array
    {
        $request = pluginApp(SalesPriceSearchRequest::class);
        $request->variationId = $variation;
        $request->type = $type;
        $indexed = [];
        foreach ($this->prices->searchAll($request) as $response) {
            if (!$response instanceof SalesPriceSearchResponse || (int)$response->salesPriceId < 1) {
                throw new InvalidArgumentException('advanced_price_lookup_failed');
            }
            $indexed[$response->salesPriceId][$response->currency ?? ''][] = $response;
        }

        return $indexed;
    }

    private function lookup(array $source, int $id, string $currency): ?SalesPriceSearchResponse
    {
        if (!isset($source[$id])) {
            return null;
        }
        $matches = $source[$id][$currency] ?? [];
        if ($matches === [] && array_keys($source[$id]) === ['']) {
            $matches = $source[$id][''];
        }
        if (count($matches) !== 1) {
            throw new InvalidArgumentException('advanced_price_source_mismatch:' . $id);
        }

        return $matches[0];
    }

    private function amounts($gross, $net): array
    {
        if (!is_numeric($gross) || !is_numeric($net)
            || !((float)$gross >= 0 && (float)$gross <= PHP_FLOAT_MAX && (float)$net >= 0 && (float)$net <= PHP_FLOAT_MAX)) {
            throw new InvalidArgumentException('advanced_price_source_invalid');
        }

        return ['gross' => (float)$gross, 'net' => (float)$net, 'linked' => false];
    }
}

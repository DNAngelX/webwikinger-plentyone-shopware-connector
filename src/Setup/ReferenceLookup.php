<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace WebwikingerShopware\Setup;

use Plenty\Modules\Account\Contact\Contracts\ContactClassRepositoryContract;
use Plenty\Modules\Item\SalesPrice\Contracts\SalesPriceRepositoryContract;
use Plenty\Modules\Order\Referrer\Contracts\OrderReferrerRepositoryContract;
use Plenty\Modules\Order\Shipping\Contracts\ParcelServicePresetRepositoryContract;
use Plenty\Modules\Payment\Method\Contracts\PaymentMethodRepositoryContract;
use Plenty\Modules\System\Contracts\WebstoreRepositoryContract;

class ReferenceLookup
{
    public function page(string $kind, string $search, int $page): array
    {
        $entries = match ($kind) {
            'payment' => $this->map(pluginApp(PaymentMethodRepositoryContract::class)->all(),
                static fn ($row): array => [$row->id, $row->name]),
            'shipping' => $this->map(pluginApp(ParcelServicePresetRepositoryContract::class)->getPresetList(),
                static fn ($row): array => [$row->id, $row->backendName]),
            'referrer' => $this->map(pluginApp(OrderReferrerRepositoryContract::class)->getList(),
                static fn ($row): array => [$row->id, $row->name ?: $row->backendName]),
            'client' => $this->map(pluginApp(WebstoreRepositoryContract::class)->loadAll(),
                static fn ($row): array => [$row->storeIdentifier, $row->name]),
            'customerGroup' => $this->customerGroups(),
            'price' => $this->salesPrices($page),
        };

        if ($search !== '') {
            $entries = array_values(array_filter($entries, static fn (array $entry): bool =>
                stripos($entry['label'], $search) !== false || stripos($entry['id'], $search) !== false));
        }
        usort($entries, static fn (array $left, array $right): int => strcasecmp($left['label'], $right['label']));

        return [
            'kind' => $kind,
            'page' => $page,
            'entries' => $kind === 'price' ? $entries : array_slice($entries, ($page - 1) * 50, 50),
            'hasNextPage' => $kind === 'price' ? count($entries) === 50 : count($entries) > $page * 50,
        ];
    }

    private function map(iterable $rows, callable $fields): array
    {
        $entries = [];
        foreach ($rows as $row) {
            [$value, $name] = $fields($row);
            $id = (string) $value;
            if ($id === '') {
                continue;
            }
            $label = trim((string) $name);
            $entries[] = ['id' => $id, 'label' => $label === '' ? $id : $label];
        }

        return $entries;
    }

    private function customerGroups(): array
    {
        $entries = [];
        $classes = pluginApp(ContactClassRepositoryContract::class)->allContactClasses();
        foreach ($classes as $id => $label) {
            $entries[] = ['id' => (string) $id, 'label' => (string) ($label ?: $id)];
        }

        return $entries;
    }

    private function salesPrices(int $page): array
    {
        $entries = [];
        $prices = pluginApp(SalesPriceRepositoryContract::class)->all([], 50, $page)->getResult();
        foreach ($prices as $price) {
            $label = (string) $price->id;
            foreach ($price->names as $name) {
                $candidate = (string) ($name->nameInternal ?: $name->nameExternal);
                if ($candidate !== '') {
                    $label = $candidate;
                    if ($name->lang === 'de') {
                        break;
                    }
                }
            }
            $entries[] = ['id' => (string) $price->id, 'label' => $label];
        }

        return $entries;
    }
}

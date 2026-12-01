<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace WebwikingerShopware\Setup;

use Plenty\Modules\Account\Contact\Contracts\ContactClassRepositoryContract;
use Plenty\Modules\Item\Availability\Contracts\AvailabilityRepositoryContract;
use Plenty\Modules\Order\Referrer\Contracts\OrderReferrerRepositoryContract;
use Plenty\Modules\Order\Shipping\Contracts\ParcelServicePresetRepositoryContract;
use Plenty\Modules\Order\Status\Contracts\OrderStatusRepositoryContract;
use Plenty\Modules\Payment\Method\Contracts\PaymentMethodRepositoryContract;
use Plenty\Modules\System\Contracts\WebstoreRepositoryContract;
use Plenty\Plugin\Http\Request;
use RuntimeException;

class ReferenceLookup
{
    private CoreAccountApi $api;

    public function __construct(CoreAccountApi $api)
    {
        $this->api = $api;
    }

    public function page(Request $request, string $kind, string $search, int $page): array
    {
        if ($kind === 'price') {
            return $this->salesPrices($request, $page);
        }
        if ($kind === 'manufacturer') {
            return $this->productReferences($this->api->manufacturers($request, $page, $search), $kind, $page);
        }
        if ($kind === 'unit') {
            return $this->productReferences($this->api->units($request, $page), $kind, $page);
        }
        if ($kind === 'category') {
            return $this->productReferences($this->api->productCategories($request, $page, $search), $kind, $page);
        }
        if ($kind === 'propertyOption') {
            return $this->productReferences($this->api->propertySelections($request, $page, $search), $kind, $page);
        }
        if ($kind === 'variantOption') {
            return $this->productReferences($this->api->variantAttributeValues($request, $page, $search), $kind, $page);
        }
        if ($kind === 'dynamicProperty') {
            return $this->productReferences($this->api->dynamicProperties($request, $page, $search), $kind, $page);
        }
        if ($kind === 'tag') {
            return $this->productReferences($this->api->tags($request, $search), $kind, $page);
        }
        $entries = match ($kind) {
            'payment' => $this->map(pluginApp(PaymentMethodRepositoryContract::class)->all(), $kind),
            'shipping' => $this->map(pluginApp(ParcelServicePresetRepositoryContract::class)->getPresetList(), $kind),
            'referrer' => $this->map(pluginApp(OrderReferrerRepositoryContract::class)->getList(), $kind),
            'client' => $this->map(pluginApp(WebstoreRepositoryContract::class)->loadAll(), $kind),
            'customerGroup' => $this->customerGroups(),
            'deliveryTime' => $this->map(pluginApp(AvailabilityRepositoryContract::class)->all(), $kind),
            'orderStatus' => $this->map(pluginApp(OrderStatusRepositoryContract::class)->all(), $kind),
        };

        if ($search !== '') {
            $entries = array_values(array_filter($entries, static fn (array $entry): bool =>
                stripos($entry['label'], $search) !== false || stripos($entry['id'], $search) !== false));
        }
        usort($entries, static fn (array $left, array $right): int => strcasecmp($left['label'], $right['label']));

        return [
            'kind' => $kind,
            'page' => $page,
            'entries' => array_slice($entries, ($page - 1) * 50, 50),
            'hasNextPage' => count($entries) > $page * 50,
        ];
    }

    private function map(iterable $rows, string $kind): array
    {
        $entries = [];
        foreach ($rows as $row) {
            [$value, $name] = match ($kind) {
                'payment' => [$row->id, $row->name],
                'shipping' => [$row->id, $row->backendName],
                'orderStatus' => [$row->statusId, $row->names['de'] ?? $row->names['en'] ?? null],
                'referrer' => [$row->id, $row->name ?: $row->backendName],
                'client' => [$row->storeIdentifier, $row->name],
                'deliveryTime' => [$row->id, $this->localizedName($row->names) ?: $row->averageDays . ' d'],
            };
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

    private function localizedName($names): string
    {
        $first = '';
        foreach ($names ?? [] as $name) {
            $label = (string) (is_array($name) ? ($name['name'] ?? '') : ($name->name ?? ''));
            $lang = is_array($name) ? ($name['lang'] ?? '') : ($name->lang ?? '');
            if ($label === '') {
                continue;
            }
            if ($lang === 'de') {
                return $label;
            }
            $first = $first ?: $label;
        }

        return $first;
    }

    private function productReferences(array $response, string $kind, int $page): array
    {
        $data = $response['data'] ?? [];
        $flat = $kind === 'tag' && isset($response['data']) && !isset($data['entries']);
        $rows = $flat ? array_slice($data, ($page - 1) * 50, 50) : ($data['entries'] ?? null);
        if (!is_array($rows)) {
            throw new RuntimeException('Product references unavailable');
        }
        $entries = [];
        foreach ($rows as $row) {
            $id = (string) ($row['id'] ?? '');
            if ($id === '') {
                continue;
            }
            $label = match ($kind) {
                'unit' => $this->localizedName($row['names'] ?? []) ?: ($row['unitOfMeasurement'] ?? ''),
                'category' => $this->localizedName($row['details'] ?? []),
                'propertyOption' => $this->localizedName($row['names'] ?? [])
                    ?: 'Eigenschaft / Property ' . ($row['propertyId'] ?? '—') . ' · Auswahl / Selection ' . $id,
                'variantOption' => $this->localizedName($row['valueNames'] ?? []) ?: ($row['backendName'] ?? ''),
                'dynamicProperty' => $this->localizedName($row['names'] ?? []),
                'tag' => $row['tagName'] ?? '',
                default => $row['name'] ?? '',
            };
            $entries[] = ['id' => $id, 'label' => (string) ($label ?: $id)];
        }

        return ['kind' => $kind, 'page' => $page, 'entries' => $entries,
            'hasNextPage' => $flat ? count($data) > $page * 50 : ($data['isLastPage'] ?? true) === false];
    }

    private function salesPrices(Request $request, int $page): array
    {
        $entries = [];
        $response = $this->api->salesPrices($request, $page);
        if (!isset($response['data']['entries']) || !is_array($response['data']['entries'])) {
            throw new RuntimeException('Sales prices unavailable');
        }
        foreach ($response['data']['entries'] as $price) {
            $id = (string) ($price['id'] ?? '');
            if ($id === '') {
                continue;
            }
            $label = $id;
            foreach ($price['names'] ?? [] as $name) {
                $internal = $name['nameInternal'] ?? '';
                $external = $name['nameExternal'] ?? '';
                $lang = $name['lang'] ?? '';
                $candidate = (string) ($internal ?: $external);
                if ($candidate !== '') {
                    $label = $candidate;
                    if ($lang === 'de') {
                        break;
                    }
                }
            }
            $entries[] = ['id' => $id, 'label' => $label];
        }

        return ['kind' => 'price', 'page' => $page, 'entries' => $entries,
            'hasNextPage' => ($response['data']['isLastPage'] ?? true) === false];
    }
}

<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace WebwikingerShopware\Setup;

use Plenty\Plugin\Application;
use Plenty\Plugin\Http\Request;

class CoreAccountApi
{
    private Application $application;

    public function __construct(Application $application)
    {
        $this->application = $application;
    }

    public function identity(Request $request): array
    {
        return $this->get($request, 'user');
    }

    public function legacyShopwareSettingsSources(Request $request): ?array
    {
        $wizard = $this->get($request, 'wizards/psc-configuration-assistant/data')['data'] ?? null;
        if (($wizard['wizardKey'] ?? null) !== 'psc-configuration-assistant' || !is_array($wizard['data'] ?? null)) {
            return null;
        }
        $counts = [];
        foreach ($wizard['data'] as $value) {
            $id = filter_var($value['configuration_id'] ?? null, FILTER_VALIDATE_INT, ['options' => ['min_range' => 1, 'max_range' => 2147483647]]);
            if ($id !== false) {
                $counts[$id] = ($counts[$id] ?? 0) + 1;
            }
        }
        ksort($counts, SORT_NUMERIC);
        $sources = [];
        foreach ($counts as $id => $count) {
            $sources[] = ['legacyConnectionId' => $id, 'status' => $count === 1 ? 'available' : 'ambiguous'];
        }

        return $sources;
    }

    public function salesPrices(Request $request, int $page): array
    {
        return $this->get($request, 'items/sales_prices?itemsPerPage=50&page=' . $page);
    }

    public function manufacturers(Request $request, int $page, string $search): array
    {
        return $this->get($request, 'items/manufacturers?itemsPerPage=50&page=' . $page
            . ($search === '' ? '' : '&name=' . rawurlencode($search)));
    }

    public function units(Request $request, int $page): array
    {
        return $this->get($request, 'items/units?itemsPerPage=50&page=' . $page);
    }

    public function productCategories(Request $request, int $page, string $search): array
    {
        return $this->get($request, 'categories?type=item&lang=de&with=details&itemsPerPage=50&page=' . $page
            . ($search === '' ? '' : '&name=' . rawurlencode($search)));
    }

    public function propertySelections(Request $request, int $page, string $propertyId): array
    {
        $path = $propertyId === '' ? 'properties/selections?' : 'v2/properties/' . rawurlencode($propertyId) . '/selections?with=names&';

        return $this->get($request, $path . 'itemsPerPage=50&page=' . $page);
    }

    public function tags(Request $request, string $search): array
    {
        return $this->get($request, 'tags?with=names&tagLang=de' . ($search === '' ? '' : '&tagName=' . rawurlencode($search)));
    }

    public function dynamicProperties(Request $request, int $page, string $search): array
    {
        return $this->get($request, 'v2/properties?type=item&cast=in:int,float,string,text&with=names&itemsPerPage=50&page=' . $page
            . ($search === '' ? '' : (preg_match('/\A[1-9][0-9]{0,9}\z/', $search) === 1 ? '&id=' : '&name=') . rawurlencode($search)));
    }

    public function variationPropertyValues(Request $request, array $variationIds, array $propertyIds, int $page, bool $includeNames): array
    {
        return $this->get($request, 'v2/properties/relations?type=item&with=values,' . ($includeNames ? 'property.names' : 'property')
            . '&itemsPerPage=250&page=' . $page
            . '&targetId=' . rawurlencode('in:' . implode(',', $variationIds))
            . '&propertyId=' . rawurlencode('in:' . implode(',', $propertyIds)));
    }

    public function variationCrossSelling(Request $request, array $variationIds): array
    {
        return $this->get($request, 'pim/variations?itemsPerPage=25&with=base.crossSelling&ids=' . rawurlencode(implode(',', $variationIds)));
    }

    public function variationMarkets(Request $request, array $variationIds): array
    {
        return $this->get($request, 'pim/variations?itemsPerPage=50&with=markets&ids=' . rawurlencode(implode(',', $variationIds)));
    }

    public function mainVariationsWithActiveChildren(Request $request, array $ids): array
    {
        return $this->get($request, 'pim/variations?itemsPerPage=50&with=base&isMain=1&hasActiveChildren=1&ids=' . rawurlencode(implode(',', $ids)));
    }

    public function variationAttributeValues(Request $request, array $variationIds): array
    {
        return $this->get($request, 'pim/variations?itemsPerPage=25&with=attributeValues&ids=' . rawurlencode(implode(',', $variationIds)));
    }

    public function variationsWithBase(Request $request, array $ids): array
    {
        return $this->get($request, 'pim/variations?itemsPerPage=25&with=base&ids=' . rawurlencode(implode(',', $ids)));
    }

    public function variationsWithBaseAndAttributes(Request $request, array $ids): array
    {
        return $this->get($request, 'pim/variations?itemsPerPage=25&with=base,attributeValues&ids=' . rawurlencode(implode(',', $ids)));
    }

    public function variantAttributeValues(Request $request, int $page, string $attributeId): array
    {
        return $this->get($request, 'items/attributes/' . rawurlencode($attributeId) . '/values?with=names&itemsPerPage=50&page=' . $page);
    }

    public function variantAttribute(Request $request, int $attributeId): array
    {
        return $this->get($request, 'items/attributes/' . $attributeId . '?with=names');
    }

    public function variantAttributeValue(Request $request, int $attributeId, int $valueId): array
    {
        return $this->get($request, 'items/attributes/' . $attributeId . '/values/' . $valueId . '?with=names');
    }

    public function mainVariationsForItems(Request $request, array $itemIds): array
    {
        return $this->get($request, 'items/variations?itemsPerPage=100&isMain=true&itemId=' . rawurlencode(implode(',', $itemIds)));
    }

    public function variationBySku(Request $request, string $sku): array
    {
        return $this->get($request, 'items/variations?itemsPerPage=2&numberExact=' . rawurlencode($sku));
    }

    public function cataloguePage(Request $request, int $page): array
    {
        return $this->get($request, 'catalogs/catalogs?itemsPerPage=50&page=' . $page);
    }

    public function catalogue(Request $request, string $id): array
    {
        return $this->get($request, 'catalogs/catalogs/' . rawurlencode($id));
    }

    public function catalogueContent(Request $request, string $id): array
    {
        return $this->request($request, 'catalogs/catalogs/' . rawurlencode($id) . '/content', 'GET', null, false);
    }

    public function createCatalogue(Request $request, string $name, string $template): array
    {
        return $this->request($request, 'catalogs/catalogs', 'POST', ['name' => $name, 'template' => $template, 'active' => false]);
    }

    public function updateCatalogueContent(Request $request, string $id, array $content): array
    {
        return $this->request($request, 'catalogs/catalogs/' . rawurlencode($id) . '/content', 'PUT', $content);
    }

    private function get(Request $request, string $path): array
    {
        return $this->request($request, $path, 'GET');
    }

    private function request(Request $request, string $path, string $method, ?array $input = null, bool $associative = true): array
    {
        $authorization = $request->header('Authorization');
        if (is_array($authorization) && count($authorization) === 1) {
            $authorization = $authorization[0] ?? null;
        }
        $plentyId = $this->application->getPlentyId();
        if ($plentyId < 1) {
            return ['error' => 'system_identity_unavailable'];
        }
        if (!is_string($authorization)
            || preg_match('/\ABearer [a-zA-Z0-9._~+\/=\-]{20,8192}\z/i', $authorization) !== 1) {
            return ['error' => 'bearer_required'];
        }

        $http = curl_init('https://p' . $plentyId . '.my.plentysystems.com/rest/' . $path);
        if ($http === false) {
            return ['error' => 'identity_service_unavailable'];
        }
        curl_setopt($http, CURLOPT_RETURNTRANSFER, true);
        curl_setopt($http, CURLOPT_FOLLOWLOCATION, false);
        curl_setopt($http, CURLOPT_CONNECTTIMEOUT, 3);
        curl_setopt($http, CURLOPT_TIMEOUT, $input === null ? 5 : 12);
        $headers = ['Accept: application/json', 'Authorization: ' . $authorization];
        if ($input !== null) {
            $headers[] = 'Content-Type: application/json';
            curl_setopt($http, CURLOPT_CUSTOMREQUEST, $method);
            curl_setopt($http, CURLOPT_POSTFIELDS, json_encode($input, JSON_THROW_ON_ERROR));
        }
        curl_setopt($http, CURLOPT_HTTPHEADER, $headers);
        $body = curl_exec($http);
        $status = curl_getinfo($http, CURLINFO_HTTP_CODE);
        curl_close($http);
        if (!is_string($body) || $status === 0) {
            return ['error' => 'identity_service_unavailable'];
        }
        if ($status !== 200 && !($input !== null && in_array($status, [201, 204], true))) {
            return ['error' => 'identity_response_rejected'];
        }
        if ($status === 204) {
            return ['data' => []];
        }
        $data = json_decode($body, $associative);

        return is_array($data) || (!$associative && is_object($data)) ? ['data' => $data] : ['error' => 'identity_response_rejected'];
    }
}

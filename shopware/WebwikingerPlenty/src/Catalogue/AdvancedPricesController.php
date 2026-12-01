<?php
// SPDX-License-Identifier: GPL-3.0-only

declare(strict_types=1);

namespace Webwikinger\Plenty\Catalogue;

use InvalidArgumentException;
use Shopware\Core\Defaults;
use Shopware\Core\Framework\Context;
use Shopware\Core\Framework\Routing\ApiRouteScope;
use Shopware\Core\PlatformRequest;
use Symfony\Component\HttpFoundation\JsonResponse;
use Symfony\Component\HttpFoundation\Request;
use Symfony\Component\Routing\Attribute\Route;

#[Route(defaults: [PlatformRequest::ATTRIBUTE_ROUTE_SCOPE => [ApiRouteScope::ID]])]
final class AdvancedPricesController
{
    public function __construct(private readonly AdvancedPrices $prices)
    {
    }

    #[Route(path: '/api/_action/webwikinger-plenty/v1/advanced-prices/status',
        name: 'api.action.webwikinger_plenty.advanced_prices_status',
        defaults: ['_acl' => ['product:read', 'product:update']], methods: ['GET'])]
    public function status(): JsonResponse
    {
        return new JsonResponse(['advancedPrices' => true]);
    }

    #[Route(path: '/api/_action/webwikinger-plenty/v1/products/{productId}/advanced-prices',
        name: 'api.action.webwikinger_plenty.advanced_prices',
        defaults: ['_acl' => ['product:read', 'product:update']],
        requirements: ['productId' => '[a-f0-9]{32}'], methods: ['PUT'])]
    public function update(string $productId, Request $request, Context $context): JsonResponse
    {
        if ($context->getVersionId() !== Defaults::LIVE_VERSION) {
            return new JsonResponse(['error' => 'advanced_price_live_product_required'], 409);
        }
        $body = json_decode($request->getContent(), true);
        $scope = $body['scope'] ?? null;
        $number = $body['productNumber'] ?? null;
        if (!is_string($scope) || preg_match('/\A[a-f0-9]{64}\z/', $scope) !== 1
            || !is_string($number) || $number === '' || strlen($number) > 64) {
            return new JsonResponse(['error' => 'advanced_price_input_invalid'], 400);
        }
        try {
            $rows = AdvancedPriceRows::normalize($body['rows'] ?? null);
        } catch (InvalidArgumentException $exception) {
            return new JsonResponse(['error' => $exception->getMessage()], 400);
        }
        $result = $this->prices->apply($productId, $number, $scope, $rows, $context);

        return new JsonResponse($result, isset($result['error']) ? 409 : 200);
    }
}

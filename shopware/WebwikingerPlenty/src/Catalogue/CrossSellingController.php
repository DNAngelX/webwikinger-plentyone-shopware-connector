<?php
// SPDX-License-Identifier: GPL-3.0-only

declare(strict_types=1);

namespace Webwikinger\Plenty\Catalogue;

use Shopware\Core\Defaults;
use Shopware\Core\Framework\Context;
use Shopware\Core\Framework\Routing\ApiRouteScope;
use Shopware\Core\PlatformRequest;
use Symfony\Component\HttpFoundation\JsonResponse;
use Symfony\Component\HttpFoundation\Request;
use Symfony\Component\Routing\Attribute\Route;

#[Route(defaults: [PlatformRequest::ATTRIBUTE_ROUTE_SCOPE => [ApiRouteScope::ID]])]
final class CrossSellingController
{
    public function __construct(private readonly CrossSelling $crossSelling)
    {
    }

    #[Route(path: '/api/_action/webwikinger-plenty/v1/products/{productId}/cross-selling',
        name: 'api.action.webwikinger_plenty.cross_selling', defaults: ['_acl' => ['product:read', 'product:update']],
        requirements: ['productId' => '[a-f0-9]{32}'], methods: ['PUT'])]
    public function update(string $productId, Request $request, Context $context): JsonResponse
    {
        if ($context->getVersionId() !== Defaults::LIVE_VERSION) {
            return new JsonResponse(['error' => 'cross_selling_live_product_required'], 409);
        }
        $body = json_decode($request->getContent(), true);
        $scope = $body['scope'] ?? null;
        $number = $body['productNumber'] ?? null;
        $groups = $body['groups'] ?? null;
        if (!is_string($scope) || preg_match('/\A[a-f0-9]{64}\z/', $scope) !== 1
            || !is_string($number) || $number === '' || strlen($number) > 64
            || !is_array($groups) || array_diff_key($groups, CrossSelling::GROUPS) !== []
            || array_diff_key(CrossSelling::GROUPS, $groups) !== []) {
            return new JsonResponse(['error' => 'cross_selling_input_invalid'], 400);
        }
        foreach ($groups as $kind => $ids) {
            if (!is_array($ids) || !array_is_list($ids) || count($ids) > 100) {
                return new JsonResponse(['error' => 'cross_selling_input_invalid'], 400);
            }
            foreach ($ids as $id) {
                if (!is_string($id) || $id === $productId || preg_match('/\A[a-f0-9]{32}\z/', $id) !== 1) {
                    return new JsonResponse(['error' => 'cross_selling_input_invalid'], 400);
                }
            }
            $groups[$kind] = array_values(array_unique($ids));
        }

        $result = $this->crossSelling->apply($productId, $number, $scope, $groups, $context);

        return new JsonResponse($result, isset($result['error']) ? 409 : 200);
    }
}

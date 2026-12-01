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
final class ProductAssociationController
{
    public function __construct(private readonly ProductAssociations $associations)
    {
    }

    #[Route(path: '/api/_action/webwikinger-plenty/v1/products/{productId}/legacy-visibility',
        name: 'api.action.webwikinger_plenty.legacy_visibility_read', defaults: ['_acl' => ['product:read', 'product_visibility:read']],
        requirements: ['productId' => '[a-f0-9]{32}'], methods: ['GET'])]
    #[Route(path: '/api/_action/webwikinger-plenty/v1/products/{productId}/legacy-visibility',
        name: 'api.action.webwikinger_plenty.legacy_visibility_adopt', defaults: ['_acl' => ['product:read', 'product:update', 'product_visibility:read']],
        requirements: ['productId' => '[a-f0-9]{32}'], methods: ['PUT'])]
    public function legacyVisibility(string $productId, Request $request, Context $context): JsonResponse
    {
        if ($context->getVersionId() !== Defaults::LIVE_VERSION) {
            return new JsonResponse(['error' => 'catalogue_association_live_product_required'], 409);
        }
        $selection = null;
        if ($request->isMethod('PUT')) {
            $body = json_decode($request->getContent(), true);
            $number = $body['productNumber'] ?? null;
            $scope = $body['scope'] ?? null;
            $rows = $body['entries'] ?? null;
            if (!is_array($rows) || !array_is_list($rows) || $rows === [] || count($rows) > 250) {
                return new JsonResponse(['error' => 'catalogue_association_input_invalid'], 400);
            }
            $selection = [];
            foreach ($rows as $row) {
                $channel = $row['salesChannelId'] ?? null;
                $visibility = $row['visibilityId'] ?? null;
                if (!is_string($channel) || preg_match('/\A[a-f0-9]{32}\z/', $channel) !== 1 || isset($selection[$channel])
                    || !is_string($visibility) || preg_match('/\A[a-f0-9]{32}\z/', $visibility) !== 1) {
                    return new JsonResponse(['error' => 'catalogue_association_input_invalid'], 400);
                }
                $selection[$channel] = $visibility;
            }
        } else {
            $number = $request->query->get('productNumber');
            $scope = $request->query->get('scope');
        }
        if (!is_string($scope) || preg_match('/\A[a-f0-9]{64}\z/', $scope) !== 1
            || !is_string($number) || $number === '' || strlen($number) > 64) {
            return new JsonResponse(['error' => 'catalogue_association_input_invalid'], 400);
        }
        $result = $this->associations->legacyVisibility($productId, $number, $scope, $selection, $context);

        return new JsonResponse($result, isset($result['error']) ? 409 : 200);
    }

    #[Route(path: '/api/_action/webwikinger-plenty/v1/products/{productId}/catalogue-associations',
        name: 'api.action.webwikinger_plenty.catalogue_associations', defaults: ['_acl' => ['product:read', 'product:update']],
        requirements: ['productId' => '[a-f0-9]{32}'], methods: ['PUT'])]
    public function update(string $productId, Request $request, Context $context): JsonResponse
    {
        if ($context->getVersionId() !== Defaults::LIVE_VERSION) {
            return new JsonResponse(['error' => 'catalogue_association_live_product_required'], 409);
        }
        $body = json_decode($request->getContent(), true);
        $scope = $body['scope'] ?? null;
        $number = $body['productNumber'] ?? null;
        $groups = $body['groups'] ?? null;
        if (!is_string($scope) || preg_match('/\A[a-f0-9]{64}\z/', $scope) !== 1
            || !is_string($number) || $number === '' || strlen($number) > 64
            || !is_array($groups) || $groups === [] || array_diff_key($groups, ProductAssociations::KINDS) !== []) {
            return new JsonResponse(['error' => 'catalogue_association_input_invalid'], 400);
        }
        foreach ($groups as $kind => $ids) {
            if (!is_array($ids) || !array_is_list($ids) || count($ids) > ($kind === 'salesChannel' ? 250 : 100)) {
                return new JsonResponse(['error' => 'catalogue_association_input_invalid', 'kind' => $kind], 400);
            }
            foreach ($ids as $id) {
                if (!is_string($id) || preg_match('/\A[a-f0-9]{32}\z/', $id) !== 1) {
                    return new JsonResponse(['error' => 'catalogue_association_input_invalid', 'kind' => $kind], 400);
                }
            }
            $groups[$kind] = array_values(array_unique($ids));
            sort($groups[$kind], SORT_STRING);
        }

        $result = $this->associations->apply($productId, $number, $scope, $groups, $context);

        return new JsonResponse($result, isset($result['error']) ? 409 : 200);
    }
}

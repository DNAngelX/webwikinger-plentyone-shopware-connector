<?php
// SPDX-License-Identifier: GPL-3.0-only
declare(strict_types=1);

namespace Webwikinger\Plenty\Catalogue;

use Doctrine\DBAL\Exception\UniqueConstraintViolationException;
use RuntimeException;
use Shopware\Core\Defaults;
use Shopware\Core\Framework\Context;
use Shopware\Core\Framework\Routing\ApiRouteScope;
use Shopware\Core\Framework\Routing\Validation\Constraint\RouteNotBlocked;
use Shopware\Core\PlatformRequest;
use Symfony\Component\HttpFoundation\JsonResponse;
use Symfony\Component\HttpFoundation\Request;
use Symfony\Component\Routing\Attribute\Route;
use Symfony\Component\Validator\Validator\ValidatorInterface;

#[Route(path: '/api/_action/webwikinger-plenty/v1', defaults: [PlatformRequest::ATTRIBUTE_ROUTE_SCOPE => [ApiRouteScope::ID]])]
final class ProductSeoController
{
    public function __construct(private readonly ProductSeo $seo, private readonly ValidatorInterface $validator)
    {
    }

    #[Route(path: '/products/{id}/seo-url', name: 'api.action.webwikinger_plenty.product_seo_url', methods: ['PUT'],
        requirements: ['id' => '[a-f0-9]{32}'], defaults: ['_acl' => ['product:read', 'sales_channel:read', 'seo_url:read', 'seo_url:create', 'seo_url:update']])]
    public function apply(string $id, Request $request, Context $context): JsonResponse
    {
        $body = json_decode($request->getContent(), true);
        $number = $body['productNumber'] ?? null;
        $channel = $body['salesChannelId'] ?? null;
        $language = $body['languageId'] ?? null;
        $scope = $body['scope'] ?? null;
        $path = $body['path'] ?? null;
        if (!is_string($number) || $number === '' || strlen($number) > 64
            || !is_string($channel) || preg_match('/\A[a-f0-9]{32}\z/', $channel) !== 1
            || !is_string($scope) || preg_match('/\A[a-f0-9]{64}\z/', $scope) !== 1 || !self::validPath($path)
            || count($this->validator->validate($path, new RouteNotBlocked())) > 0) {
            return new JsonResponse(['error' => 'catalogue_product_seo_input_invalid'], 422);
        }
        if ($context->getVersionId() !== Defaults::LIVE_VERSION || $context->getLanguageId() !== $language) {
            return new JsonResponse(['error' => 'catalogue_product_seo_context_invalid'], 409);
        }
        try {
            $result = $this->seo->apply($id, $number, $channel, $scope, $path, $context);
        } catch (UniqueConstraintViolationException) {
            $result = ['error' => 'catalogue_product_seo_path_in_use'];
        } catch (RuntimeException $exception) {
            $code = $exception->getMessage();
            if (!in_array($code, ['catalogue_product_seo_write_unconfirmed', 'catalogue_product_seo_ownership_unconfirmed'], true)) {
                throw $exception;
            }
            $result = ['error' => $code];
        }

        return new JsonResponse($result, isset($result['error']) ? 409 : 200);
    }

    public static function validPath(mixed $path): bool
    {
        if (!is_string($path) || strlen($path) > 750 || preg_match('/\A[\p{L}\p{M}\p{N}._~-]+(?:\/[\p{L}\p{M}\p{N}._~-]+)*\z/u', $path) !== 1) {
            return false;
        }

        return preg_match('/(?:\A|\/)\.{1,2}(?:\/|\z)/', $path) === 0;
    }
}

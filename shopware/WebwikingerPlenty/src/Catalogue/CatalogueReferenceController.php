<?php
// SPDX-License-Identifier: GPL-3.0-only

declare(strict_types=1);

namespace Webwikinger\Plenty\Catalogue;

use RuntimeException;
use Shopware\Core\Defaults;
use Shopware\Core\Framework\Api\Context\AdminApiSource;
use Shopware\Core\Framework\Context;
use Shopware\Core\Framework\Routing\ApiRouteScope;
use Shopware\Core\PlatformRequest;
use Symfony\Component\HttpFoundation\JsonResponse;
use Symfony\Component\HttpFoundation\Request;
use Symfony\Component\Routing\Attribute\Route;

#[Route(path: '/api/_action/webwikinger-plenty/v1/catalogue-references', defaults: [PlatformRequest::ATTRIBUTE_ROUTE_SCOPE => [ApiRouteScope::ID]])]
final class CatalogueReferenceController
{
    private const ID = '[a-f0-9]{32}';
    private const CATEGORY_TEXT = ['description' => 65535, 'metaTitle' => 4096, 'metaDescription' => 4096, 'keywords' => 4096];

    public function __construct(
        private readonly CatalogueReferences $references,
        private readonly CatalogueCategoryImage $categoryImage,
        private readonly CatalogueCategoryOrder $categoryOrder
    ) {
    }

    #[Route(path: '/legacy/category', name: 'api.action.webwikinger_plenty.legacy_category_references', methods: ['GET'],
        defaults: ['kind' => 'category', '_acl' => ['category:read']])]
    #[Route(path: '/legacy/manufacturer', name: 'api.action.webwikinger_plenty.legacy_manufacturer_references', methods: ['GET'],
        defaults: ['kind' => 'manufacturer', '_acl' => ['product_manufacturer:read']])]
    #[Route(path: '/legacy/deliveryTime', name: 'api.action.webwikinger_plenty.legacy_delivery_time_references', methods: ['GET'],
        defaults: ['kind' => 'deliveryTime', '_acl' => ['delivery_time:read']])]
    #[Route(path: '/legacy/unit', name: 'api.action.webwikinger_plenty.legacy_unit_references', methods: ['GET'],
        defaults: ['kind' => 'unit', '_acl' => ['unit:read']])]
    public function legacyReferences(string $kind, Request $request, Context $context): JsonResponse
    {
        if ($context->getVersionId() !== Defaults::LIVE_VERSION) {
            return new JsonResponse(['error' => 'catalogue_reference_context_invalid'], 409);
        }
        $after = $request->query->get('after');
        if ($after !== null && (!is_string($after) || preg_match('/\A[0-9]0{21}[0-9]{10}\z/', $after) !== 1)) {
            return new JsonResponse(['error' => 'legacy_reference_cursor_invalid'], 422);
        }

        return new JsonResponse($this->references->legacyReferencePage($kind, $after));
    }

    #[Route(path: '/category/{id}/order', name: 'api.action.webwikinger_plenty.set_category_order', methods: ['PUT'],
        requirements: ['id' => self::ID], defaults: ['_acl' => ['category:read', 'category:update']])]
    public function order(string $id, Request $request, Context $context): JsonResponse
    {
        if ($context->getVersionId() !== Defaults::LIVE_VERSION) {
            return new JsonResponse(['error' => 'catalogue_reference_context_invalid'], 409);
        }
        $body = json_decode($request->getContent(), true);
        $scope = $body['scope'] ?? null;
        $ordered = $body['categoryIds'] ?? null;
        if (!is_string($scope) || preg_match('/\A[a-f0-9]{64}\z/', $scope) !== 1 || !is_array($ordered)
            || !array_is_list($ordered) || $ordered === [] || count($ordered) > CatalogueCategoryOrder::MAX_SIBLINGS) {
            return new JsonResponse(['error' => 'catalogue_reference_input_invalid'], 422);
        }
        foreach ($ordered as $child) {
            if (!is_string($child) || preg_match('/\A' . self::ID . '\z/', $child) !== 1 || $child === $id) {
                return new JsonResponse(['error' => 'catalogue_reference_input_invalid'], 422);
            }
        }
        if (count(array_unique($ordered)) !== count($ordered)) {
            return new JsonResponse(['error' => 'catalogue_reference_input_invalid'], 422);
        }
        try {
            $result = $this->categoryOrder->apply($id, $scope, $ordered, $context);
        } catch (RuntimeException $exception) {
            if ($exception->getMessage() !== 'catalogue_category_order_unconfirmed') {
                throw $exception;
            }
            $result = ['error' => 'catalogue_category_order_unconfirmed'];
        }

        return new JsonResponse($result, isset($result['error']) ? 409 : 200);
    }

    #[Route(path: '/category/{id}/image', name: 'api.action.webwikinger_plenty.get_category_image', methods: ['GET'],
        requirements: ['id' => self::ID], defaults: ['_acl' => ['category:read']])]
    #[Route(path: '/category/{id}/image', name: 'api.action.webwikinger_plenty.set_category_image', methods: ['PUT'],
        requirements: ['id' => self::ID], defaults: ['_acl' => ['category:read', 'category:update', 'media:read']])]
    public function image(string $id, Request $request, Context $context): JsonResponse
    {
        if ($context->getVersionId() !== Defaults::LIVE_VERSION) {
            return new JsonResponse(['error' => 'catalogue_reference_context_invalid'], 409);
        }
        $change = null;
        if ($request->isMethod('PUT')) {
            $change = json_decode($request->getContent(), true);
            if (!is_array($change) || !array_key_exists('expectedMediaId', $change) || !array_key_exists('mediaId', $change)
                || !self::validMediaId($change['expectedMediaId']) || !self::validMediaId($change['mediaId'])) {
                return new JsonResponse(['error' => 'catalogue_reference_input_invalid'], 422);
            }
        }
        $scope = $change === null ? $request->query->get('scope') : ($change['scope'] ?? null);
        if (!is_string($scope) || preg_match('/\A[a-f0-9]{64}\z/', $scope) !== 1) {
            return new JsonResponse(['error' => 'catalogue_reference_input_invalid'], 422);
        }
        try {
            $result = $this->categoryImage->inspect($id, $scope, $context, $change);
        } catch (RuntimeException $exception) {
            if ($exception->getMessage() !== 'catalogue_category_image_unconfirmed') {
                throw $exception;
            }
            $result = ['error' => 'catalogue_category_image_unconfirmed'];
        }

        return new JsonResponse($result, isset($result['error']) ? 409 : 200);
    }

    private static function validMediaId($value): bool
    {
        return $value === null || (is_string($value) && preg_match('/\A' . self::ID . '\z/', $value) === 1);
    }

    #[Route(path: '/manufacturer/{id}/logo', name: 'api.action.webwikinger_plenty.get_manufacturer_logo', methods: ['GET'],
        requirements: ['id' => self::ID], defaults: ['_acl' => ['product_manufacturer:read']])]
    #[Route(path: '/manufacturer/{id}/logo', name: 'api.action.webwikinger_plenty.set_manufacturer_logo', methods: ['PUT'],
        requirements: ['id' => self::ID], defaults: ['_acl' => ['product_manufacturer:read', 'product_manufacturer:update', 'media:read']])]
    public function manufacturerLogo(string $id, Request $request, Context $context): JsonResponse
    {
        if ($context->getVersionId() !== Defaults::LIVE_VERSION) {
            return new JsonResponse(['error' => 'catalogue_reference_context_invalid'], 409);
        }
        $mediaId = null;
        $scope = $request->query->get('scope');
        if ($request->isMethod('PUT')) {
            $body = json_decode($request->getContent(), true);
            $scope = $body['scope'] ?? null;
            $mediaId = $body['mediaId'] ?? null;
            if ($mediaId === null || !self::validMediaId($mediaId)) {
                return new JsonResponse(['error' => 'catalogue_manufacturer_logo_input_invalid'], 422);
            }
        }
        if (!is_string($scope) || preg_match('/\A[a-f0-9]{64}\z/', $scope) !== 1) {
            return new JsonResponse(['error' => 'catalogue_manufacturer_logo_input_invalid'], 422);
        }
        try {
            $result = $this->references->manufacturerLogo($id, $scope, $mediaId, $context);
        } catch (RuntimeException $exception) {
            if ($exception->getMessage() !== 'catalogue_manufacturer_logo_unconfirmed') {
                throw $exception;
            }
            $result = ['error' => 'catalogue_manufacturer_logo_unconfirmed'];
        }

        return new JsonResponse($result, isset($result['error']) ? 409 : 200);
    }

    #[Route(path: '/manufacturer/{id}', name: 'api.action.webwikinger_plenty.managed_manufacturer', methods: ['PUT'],
        requirements: ['id' => self::ID], defaults: ['kind' => 'manufacturer', '_acl' => ['product_manufacturer:read', 'product_manufacturer:create', 'product_manufacturer:update']])]
    #[Route(path: '/unit/{id}', name: 'api.action.webwikinger_plenty.managed_unit', methods: ['PUT'],
        requirements: ['id' => self::ID], defaults: ['kind' => 'unit', '_acl' => ['unit:read', 'unit:create', 'unit:update']])]
    #[Route(path: '/deliveryTime/{id}', name: 'api.action.webwikinger_plenty.managed_delivery_time', methods: ['PUT'],
        requirements: ['id' => self::ID], defaults: ['kind' => 'deliveryTime', '_acl' => ['delivery_time:read', 'delivery_time:create', 'delivery_time:update']])]
    #[Route(path: '/tag/{id}', name: 'api.action.webwikinger_plenty.managed_tag', methods: ['PUT'],
        requirements: ['id' => self::ID], defaults: ['kind' => 'tag', '_acl' => ['tag:read', 'tag:create', 'tag:update']])]
    #[Route(path: '/category/{id}', name: 'api.action.webwikinger_plenty.managed_category', methods: ['PUT'],
        requirements: ['id' => self::ID], defaults: ['kind' => 'category', '_acl' => ['category:read', 'category:create', 'category:update']])]
    public function update(string $id, string $kind, Request $request, Context $context): JsonResponse
    {
        if ($context->getVersionId() !== Defaults::LIVE_VERSION || $context->getLanguageId() !== Defaults::LANGUAGE_SYSTEM) {
            return new JsonResponse(['error' => 'catalogue_reference_context_invalid'], 409);
        }
        $body = json_decode($request->getContent(), true);
        $scope = $body['scope'] ?? null;
        $fields = $body['fields'] ?? null;
        if (!is_string($scope) || preg_match('/\A[a-f0-9]{64}\z/', $scope) !== 1 || !self::validFields($kind, $fields)) {
            return new JsonResponse(['error' => 'catalogue_reference_input_invalid'], 422);
        }
        if ($kind === 'manufacturer' && array_key_exists('contacts', $fields)) {
            $customFields = ManufacturerContacts::customFields($fields['contacts']);
            if ($customFields === null) {
                return new JsonResponse(['error' => 'catalogue_reference_input_invalid'], 422);
            }
            unset($fields['contacts']);
            if ($customFields !== []) {
                $fields['customFields'] = $customFields;
            }
        }
        $source = $context->getSource();
        if ($kind === 'category' && isset($fields['cmsPageId']) && $source instanceof AdminApiSource && !$source->isAllowed('cms_page:read')) {
            return new JsonResponse(['error' => 'catalogue_category_layout_forbidden'], 403);
        }

        try {
            $result = $this->references->apply($kind, $id, $scope, $fields, $context);
        } catch (RuntimeException $exception) {
            if ($exception->getMessage() !== 'catalogue_reference_unconfirmed') {
                throw $exception;
            }
            $result = ['error' => 'catalogue_reference_unconfirmed'];
        }

        return new JsonResponse($result, isset($result['error']) ? 409 : 200);
    }

    private static function validFields(string $kind, $fields): bool
    {
        if (!is_array($fields) || !self::text($fields['name'] ?? null, 255)) {
            return false;
        }
        $allowed = match ($kind) {
            'manufacturer' => ['description', 'link', 'contacts'],
            'unit' => ['shortCode', 'translations'],
            'deliveryTime' => ['min', 'max', 'unit', 'translations'],
            'category' => ['parentId', 'cmsPageId', 'translations', 'customFields', ...array_keys(self::CATEGORY_TEXT)],
            default => [],
        };
        if (array_diff(array_keys($fields), ['name', ...$allowed]) !== []) {
            return false;
        }
        $translations = $fields['translations'] ?? [];
        if (!is_array($translations) || count($translations) > 100) {
            return false;
        }
        foreach ($translations as $language => $translation) {
            if (!is_string($language) || $language === Defaults::LANGUAGE_SYSTEM || preg_match('/\A' . self::ID . '\z/', $language) !== 1
                || !is_array($translation) || !self::text($translation['name'] ?? null, 255)
                || ($kind === 'category' ? !self::categoryTranslation($translation, ['name']) : array_keys($translation) !== ['name'])) {
                return false;
            }
        }

        return match ($kind) {
            'manufacturer' => self::validManufacturer($fields),
            'unit' => self::text($fields['shortCode'] ?? null, 255),
            'deliveryTime' => is_int($fields['min'] ?? null) && $fields['min'] >= 0
                && ($fields['max'] ?? null) === $fields['min'] && ($fields['unit'] ?? null) === 'day',
            'category' => is_string($fields['parentId'] ?? null) && preg_match('/\A' . self::ID . '\z/', $fields['parentId']) === 1
                && (!array_key_exists('cmsPageId', $fields) || (is_string($fields['cmsPageId']) && preg_match('/\A' . self::ID . '\z/', $fields['cmsPageId']) === 1))
                && self::categoryTranslation($fields, ['name', 'parentId', 'cmsPageId', 'translations']),
            default => true,
        };
    }

    private static function categoryTranslation(array $fields, array $otherKeys): bool
    {
        foreach (array_diff_key($fields, array_fill_keys($otherKeys, true)) as $field => $value) {
            if ($field === 'customFields' && self::categoryCustomFields($value)) {
                continue;
            }
            if (!isset(self::CATEGORY_TEXT[$field]) || ($value !== null && !self::text($value, self::CATEGORY_TEXT[$field], true))) {
                return false;
            }
        }

        return true;
    }

    private static function categoryCustomFields($fields): bool
    {
        if (!is_array($fields) || $fields === [] || count($fields) > 16) {
            return false;
        }
        foreach ($fields as $name => $value) {
            if (!is_string($name) || preg_match('/\A[a-zA-Z_][a-zA-Z0-9_]{0,62}\z/', $name) !== 1
                || ($value !== null && !(is_int($value) && $value > 0 && $value <= 2147483647)
                    && !self::text($value, 65535, true))) {
                return false;
            }
        }

        return true;
    }

    private static function validManufacturer(array $fields): bool
    {
        $description = $fields['description'] ?? null;
        $link = $fields['link'] ?? null;
        if (($description !== null && !self::text($description, 16000, true)) || ($link !== null && !self::text($link, 255))) {
            return false;
        }
        $url = $link === null ? false : parse_url($link);

        return $link === null || (is_array($url) && in_array(strtolower($url['scheme'] ?? ''), ['http', 'https'], true)
            && !empty($url['host']) && !isset($url['user']) && !isset($url['pass']));
    }

    private static function text($value, int $max, bool $multiline = false): bool
    {
        return is_string($value) && $value !== '' && trim($value) === $value && strlen($value) <= $max
            && preg_match($multiline ? '/[\x00\x7f]/' : '/[\x00-\x1f\x7f]/', $value) === 0;
    }
}

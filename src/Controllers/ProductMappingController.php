<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace WebwikingerShopware\Controllers;

use InvalidArgumentException;
use Plenty\Plugin\Controller;
use Plenty\Plugin\Http\Request;
use Plenty\Plugin\Http\Response;
use RuntimeException;
use Throwable;
use WebwikingerShopware\Setup\Administrator;
use WebwikingerShopware\Setup\CoreAccountApi;
use WebwikingerShopware\Setup\DraftRepository;
use WebwikingerShopware\Setup\ProductCopyMappingEdit;
use WebwikingerShopware\Setup\ProductMappingRemoval;
use WebwikingerShopware\Setup\ProductMappingRepository;

class ProductMappingController extends Controller
{
    private Administrator $administrator;
    private DraftRepository $drafts;
    private ProductMappingRepository $mappings;

    public function __construct(Administrator $administrator, DraftRepository $drafts, ProductMappingRepository $mappings)
    {
        $this->administrator = $administrator;
        $this->drafts = $drafts;
        $this->mappings = $mappings;
    }

    public function storeBlock(string $revision, Request $request, Response $response)
    {
        try {
            $configuration = $this->configuration($revision, $request);
            $input = json_decode($request->getContent(), true);
            if (!is_string($input['sort'] ?? null) || !is_array($input['entries'] ?? null)) {
                throw new InvalidArgumentException('product_mapping_block_invalid');
            }

            return $response->json($this->mappings->storeBlock($configuration['connectionKey'], $input['sort'], $input['entries']));
        } catch (Throwable $exception) {
            return $this->failure($response, $exception);
        }
    }

    public function seal(string $revision, Request $request, Response $response)
    {
        try {
            $configuration = $this->configuration($revision, $request);
            $input = json_decode($request->getContent(), true);
            if (!is_array($input['variationBlocks'] ?? null) || !is_array($input['productBlocks'] ?? null)) {
                throw new InvalidArgumentException('product_mapping_block_list_invalid');
            }

            return $response->json($this->mappings->seal($configuration['connectionKey'], $input['variationBlocks'], $input['productBlocks']));
        } catch (Throwable $exception) {
            return $this->failure($response, $exception);
        }
    }

    public function page(string $connectionKey, string $setId, Request $request, Response $response)
    {
        if (!$this->administrator->allows($request)) {
            return $response->json(['error' => 'administrator_required'], 403);
        }
        try {
            $page = filter_var($request->get('page', 1), FILTER_VALIDATE_INT);
            if ($page === false || $page < 1 || $page > ProductMappingRepository::SET_BLOCK_LIMIT) {
                throw new InvalidArgumentException('product_mapping_page_invalid');
            }
            $variationInput = $request->get('variationId');
            $product = $request->get('shopwareId');
            if ($variationInput !== null || $product !== null) {
                $variation = filter_var($variationInput, FILTER_VALIDATE_INT);
                if ($variationInput !== null && ($product !== null || $variation === false || $variation < 1)
                    || ($product !== null && !ProductMappingRepository::isProductId($product))) {
                    throw new InvalidArgumentException('product_mapping_lookup_invalid');
                }
                $entries = $this->mappings->lookup($connectionKey, $setId, $product === null ? 'variationId' : 'shopwareId',
                    [$product ?? $variation]);

                return $response->json(['setId' => $setId, 'connectionKey' => $connectionKey, 'page' => 1,
                    'pages' => 1, 'count' => count($entries), 'entries' => $entries]);
            }

            return $response->json($this->mappings->page($connectionKey, $setId, $page));
        } catch (Throwable $exception) {
            return $this->failure($response, $exception);
        }
    }

    public function lookup(string $revision, Request $request, Response $response, CoreAccountApi $account)
    {
        try {
            $configuration = $this->configuration($revision, $request);
            $variationInput = $request->get('variationId');
            $product = $request->get('shopwareId');
            $sku = $request->get('sku');
            $variation = filter_var($variationInput, FILTER_VALIDATE_INT);
            $role = $request->get('role', 'main');
            if (count(array_filter([$variationInput, $product, $sku], static fn ($value): bool => $value !== null)) !== 1
                || ($variationInput !== null && ($variation === false || $variation < 1))
                || ($product !== null && !ProductMappingRepository::isProductId($product))
                || !in_array($role, ['main', 'copy'], true)) {
                throw new InvalidArgumentException('product_mapping_lookup_invalid');
            }
            if ($sku !== null) {
                $variation = $this->skuVariationId($sku, $request, $account);
                if ($variation === null) {
                    $setField = $role === 'copy' ? 'productCopyMappingSetId' : 'productMappingSetId';

                    return $response->json(['setId' => $configuration[$setField] ?? null, 'entry' => null]);
                }
            }
            if ($role === 'copy') {
                $setId = $configuration['productCopyMappingSetId'] ?? null;
                $row = $setId === null ? null : ($this->mappings->lookup($configuration['connectionKey'], $setId,
                    $product === null ? 'variationId' : 'shopwareId', [$product ?? $variation])[0] ?? null);

                return $response->json(['setId' => $setId, 'entry' => $row]);
            }
            $setId = $configuration['productMappingSetId'] ?? null;
            $inline = array_column($configuration['productOverrides'] ?? [], 'shopwareId', 'variationId');
            $row = null;
            if ($product !== null) {
                $id = array_search($product, $inline, true);
                if ($id !== false) {
                    $row = ['variationId' => $id, 'shopwareId' => $product];
                } elseif ($setId !== null) {
                    $found = $this->mappings->lookup($configuration['connectionKey'], $setId, 'shopwareId', [$product])[0] ?? null;
                    if ($found !== null && !array_key_exists($found['variationId'], $inline)) {
                        $row = $found;
                    }
                }
            } else {
                $found = $this->mappings->resolve($configuration, [$variation]);
                if (array_key_exists($variation, $found)) {
                    $row = ['variationId' => $variation, 'shopwareId' => $found[$variation]];
                }
            }

            return $response->json(['setId' => $setId, 'entry' => $row]);
        } catch (Throwable $exception) {
            return $this->failure($response, $exception);
        }
    }

    private function skuVariationId($sku, Request $request, CoreAccountApi $account): ?int
    {
        if (!is_string($sku) || trim($sku) === '' || preg_match('/\A[^\x00-\x1f\x7f]{1,64}\z/u', $sku) !== 1) {
            throw new InvalidArgumentException('product_mapping_lookup_invalid');
        }
        $result = $account->variationBySku($request, $sku)['data'] ?? null;
        if (!is_array($result['entries'] ?? null) || !is_bool($result['isLastPage'] ?? null)) {
            throw new RuntimeException('product_mapping_sku_unavailable');
        }
        $matches = array_values(array_filter($result['entries'], static fn ($row): bool => ($row['number'] ?? null) === $sku));
        if (!$result['isLastPage'] || count($matches) > 1) {
            throw new InvalidArgumentException('product_mapping_sku_ambiguous');
        }
        if ($matches === []) {
            return null;
        }
        $id = $matches[0]['id'] ?? null;
        if (!is_int($id) || $id < 1 || $id > 2147483647) {
            throw new RuntimeException('product_mapping_sku_unavailable');
        }

        return $id;
    }

    public function removalPreview(string $revision, Request $request, Response $response, ProductMappingRemoval $removal)
    {
        try {
            $configuration = $this->configuration($revision, $request);
            $input = json_decode($request->getContent(), true);

            return $response->json($removal->preview($revision, $configuration, is_array($input) ? $input : []));
        } catch (Throwable $exception) {
            return $this->failure($response, $exception);
        }
    }

    public function removeMappings(string $revision, Request $request, Response $response, ProductMappingRemoval $removal)
    {
        try {
            $configuration = $this->configuration($revision, $request);
            $input = json_decode($request->getContent(), true);

            return $response->json($removal->apply($revision, $configuration, is_array($input) ? $input : []));
        } catch (Throwable $exception) {
            return $this->failure($response, $exception);
        }
    }

    public function copyEdit(string $revision, string $action, Request $request, Response $response, ProductCopyMappingEdit $edit)
    {
        try {
            $configuration = $this->configuration($revision, $request);
            $input = json_decode($request->getContent(), true);
            if (!is_array($input)) {
                throw new InvalidArgumentException('product_copy_mapping_edit_invalid');
            }

            return $response->json($action === 'apply' ? $edit->apply($revision, $configuration, $input)
                : $edit->preview($revision, $configuration, $input));
        } catch (Throwable $exception) {
            return $this->failure($response, $exception);
        }
    }

    private function configuration(string $revision, Request $request): array
    {
        if (!$this->administrator->allows($request)) {
            throw new RuntimeException('administrator_required');
        }
        $draft = $this->drafts->get($revision);
        if ($draft === null) {
            throw new RuntimeException('draft_not_found');
        }

        return $draft->configuration;
    }

    private function failure(Response $response, Throwable $exception)
    {
        $code = $exception->getMessage();
        if ($code === 'administrator_required') {
            return $response->json(['error' => $code], 403);
        }
        if (in_array($code, ['product_mapping_set_missing', 'draft_not_found'], true)) {
            return $response->json(['error' => $code], 404);
        }
        if ($exception instanceof InvalidArgumentException) {
            return $response->json(['error' => $code], 422);
        }
        if (in_array($code, ['connection_update_in_progress', 'connection_key_mismatch', 'connection_detached',
            'product_mapping_removal_stale', 'product_copy_mapping_edit_stale'], true)) {
            return $response->json(['error' => $code], 409);
        }
        if ($code === 'product_mapping_sku_unavailable') {
            return $response->json(['error' => $code], 502);
        }

        return $response->json(['error' => 'product_mapping_storage_unavailable'], 502);
    }
}

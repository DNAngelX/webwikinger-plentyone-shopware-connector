<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace WebwikingerShopware\Controllers;

use InvalidArgumentException;
use Plenty\Plugin\Controller;
use Plenty\Plugin\Http\Request;
use Plenty\Plugin\Http\Response;
use Throwable;
use WebwikingerShopware\Setup\Administrator;
use WebwikingerShopware\Setup\DraftRepository;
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
        return $this->usingDraft($revision, $request, $response, function (array $configuration) use ($request): array {
            $input = json_decode($request->getContent(), true);
            if (!is_string($input['sort'] ?? null) || !is_array($input['entries'] ?? null)) {
                throw new InvalidArgumentException('product_mapping_block_invalid');
            }

            return $this->mappings->storeBlock($configuration['connectionKey'], $input['sort'], $input['entries']);
        });
    }

    public function seal(string $revision, Request $request, Response $response)
    {
        return $this->usingDraft($revision, $request, $response, function (array $configuration) use ($request): array {
            $input = json_decode($request->getContent(), true);
            if (!is_array($input['variationBlocks'] ?? null) || !is_array($input['productBlocks'] ?? null)) {
                throw new InvalidArgumentException('product_mapping_block_list_invalid');
            }

            return $this->mappings->seal($configuration['connectionKey'], $input['variationBlocks'], $input['productBlocks']);
        });
    }

    public function page(string $connectionKey, string $setId, Request $request, Response $response)
    {
        if (!$this->administrator->allows($request)) {
            return $response->json(['error' => 'administrator_required'], 403);
        }
        return $this->respond($response, function () use ($connectionKey, $setId, $request): array {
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

                return ['setId' => $setId, 'connectionKey' => $connectionKey, 'page' => 1,
                    'pages' => 1, 'count' => count($entries), 'entries' => $entries];
            }

            return $this->mappings->page($connectionKey, $setId, $page);
        });
    }

    public function lookup(string $revision, Request $request, Response $response)
    {
        return $this->usingDraft($revision, $request, $response, function (array $configuration) use ($request): array {
            $variationInput = $request->get('variationId');
            $product = $request->get('shopwareId');
            $variation = filter_var($variationInput, FILTER_VALIDATE_INT);
            if (($variationInput === null) === ($product === null)
                || ($variationInput !== null && ($variation === false || $variation < 1))
                || ($product !== null && !ProductMappingRepository::isProductId($product))) {
                throw new InvalidArgumentException('product_mapping_lookup_invalid');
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

            return ['setId' => $setId, 'entry' => $row];
        });
    }

    private function usingDraft(string $revision, Request $request, Response $response, callable $work)
    {
        if (!$this->administrator->allows($request)) {
            return $response->json(['error' => 'administrator_required'], 403);
        }
        $draft = $this->drafts->get($revision);
        if ($draft === null) {
            return $response->json(['error' => 'draft_not_found'], 404);
        }

        return $this->respond($response, static fn (): array => $work($draft->configuration));
    }

    private function respond(Response $response, callable $work)
    {
        try {
            return $response->json($work());
        } catch (InvalidArgumentException $exception) {
            $code = $exception->getMessage();
            return $response->json(['error' => $code], $code === 'product_mapping_set_missing' ? 404 : 422);
        } catch (Throwable $exception) {
            $code = $exception->getMessage();
            if (in_array($code, ['connection_update_in_progress', 'connection_key_mismatch', 'connection_detached'], true)) {
                return $response->json(['error' => $code], 409);
            }

            return $response->json(['error' => 'product_mapping_storage_unavailable'], 502);
        }
    }
}

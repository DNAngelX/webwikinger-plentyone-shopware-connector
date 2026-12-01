<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace WebwikingerShopware\Catalogue;

use Carbon\Carbon;
use InvalidArgumentException;
use Plenty\Modules\Catalog\Contracts\CatalogExportRepositoryContract;
use Plenty\Modules\Catalog\Contracts\CatalogExportServiceContract;
use Plenty\Modules\Catalog\Contracts\CatalogRepositoryContract;
use Plenty\Modules\Catalog\Contracts\TemplateContainerContract;
use Plenty\Modules\Catalog\Models\Catalog;
use Plenty\Plugin\Http\Request;
use WebwikingerShopware\Setup\CoreAccountApi;
use WebwikingerShopware\Setup\ProductMappingRepository;

class CatalogueService
{
    private CatalogRepositoryContract $catalogues;
    private CatalogExportRepositoryContract $exports;
    private TemplateContainerContract $templates;
    private DynamicPropertySource $dynamicProperties;
    private CrossSellingSource $crossSelling;
    private ContextualPrices $contextualPrices;
    private VariantOptionSource $variantOptions;
    private AdvancedPriceSource $advancedPrices;
    private ProductVisibilitySource $visibility;
    private MainVariationActivation $mainActivation;
    private ProductReferenceSource $referenceData;
    private ProductMappingRepository $productMappings;
    private CatalogueReadAhead $readAhead;

    public function __construct(
        CatalogRepositoryContract $catalogues,
        CatalogExportRepositoryContract $exports,
        TemplateContainerContract $templates,
        DynamicPropertySource $dynamicProperties,
        CrossSellingSource $crossSelling,
        ContextualPrices $contextualPrices,
        VariantOptionSource $variantOptions,
        AdvancedPriceSource $advancedPrices,
        ProductVisibilitySource $visibility,
        MainVariationActivation $mainActivation,
        ProductReferenceSource $referenceData,
        ProductMappingRepository $productMappings,
        CatalogueReadAhead $readAhead
    ) {
        $this->catalogues = $catalogues;
        $this->exports = $exports;
        $this->templates = $templates;
        $this->dynamicProperties = $dynamicProperties;
        $this->crossSelling = $crossSelling;
        $this->contextualPrices = $contextualPrices;
        $this->variantOptions = $variantOptions;
        $this->advancedPrices = $advancedPrices;
        $this->visibility = $visibility;
        $this->mainActivation = $mainActivation;
        $this->referenceData = $referenceData;
        $this->productMappings = $productMappings;
        $this->readAhead = $readAhead;
    }

    public function preview(
        Request $request,
        array $configuration,
        ?string $currencyId = null,
        ?string $sourceKey = null,
        ?int $pageNumber = null,
        bool $priceStock = false,
        bool $imagesOnly = false,
        ?string $catalogueFingerprint = null,
        ?int $updatedSince = null,
        ?array $read = null
    ): array
    {
        $id = $configuration['catalogueId'];
        [$rows, $nextPage, $readReport] = $this->pageRows($id, $pageNumber, $catalogueFingerprint, $updatedSince, $read);
        $selected = $this->priceFields($configuration, $priceStock);
        $taxes = array_column($configuration['mappings']['tax'], 'shopwareId', 'plentyId');
        $ids = $this->variationIds($rows);
        $overrides = $this->productMappings->resolve($configuration, array_keys($ids));
        $references = $this->productReferences($configuration);
        $referencePlan = null;
        if (!$priceStock && !$imagesOnly && $sourceKey !== null && ($configuration['jobs']['referenceData'] ?? false)) {
            $referencePlan = $this->referenceData->plan($request, $rows, $sourceKey, $references, $overrides, $configuration);
            $references = $referencePlan['references'];
        }
        $contextPrices = !$imagesOnly && ($selected === null || $selected['prices']) && !empty($configuration['priceContexts']);
        if ($contextPrices) {
            $rows = $this->contextualPrices->enrich($rows, $configuration, $overrides);
        }
        $advancedPrices = !$imagesOnly && ($selected === null || $selected['prices']) && isset($configuration['advancedPrices']);
        if ($advancedPrices) {
            $rows = $this->advancedPrices->enrich($rows, $configuration['advancedPrices'], $overrides);
        }
        $variantMappings = array_column($configuration['mappings']['variantOption'] ?? [], 'shopwareId', 'plentyId');
        $attributeGroups = $configuration['variantAttributeGroups'] ?? [];
        $rows = $this->mainCopies($request, $rows, $configuration, $overrides, !$priceStock && !$imagesOnly);
        $productVisibility = !$priceStock && !$imagesOnly && ($configuration['exportProductVisibility'] ?? false);
        if (!$priceStock && !$imagesOnly) {
            if ($configuration['activateMainWithActiveVariants'] ?? false) {
                $rows = $this->mainActivation->enrich($request, $rows, $overrides);
            }
            $rows = $this->variantOptions->enrich($request, $rows, $variantMappings, $overrides, null, $attributeGroups);
            $rows = $this->dynamicProperties->enrich($request, $rows, $references['dynamicPropertyRules']);
            if ($productVisibility) {
                $rows = $this->visibility->enrich($request, $rows, $configuration['channelAssignments'], $overrides);
            } else {
                $rows = $this->seoChannels($request, $rows, $configuration, $overrides);
            }
            if (($configuration['exportCrossSelling'] ?? false) && $sourceKey !== null) {
                $rows = $this->crossSelling->enrich($request, $rows, $sourceKey, $overrides, null, $this->productMappings, $configuration);
            }
        }
        $result = ['catalogueId' => $id] + ProductPreview::batch($rows, $taxes, $currencyId, $sourceKey, $overrides, $selected, $references);
        if ($referencePlan !== null) {
            $result['referenceDataSource'] = 'catalogue';
            $result['referenceData'] = $referencePlan['entries'];
        }
        if ($contextPrices) {
            $result['priceSource'] = 'contextual';
        }
        if ($advancedPrices) {
            $result['advancedPriceSource'] = 'salesPriceIds';
        }
        if (!$priceStock && !$imagesOnly && isset($references['purchasePriceCurrencyId'])) {
            $result['purchasePriceSource'] = 'catalogue';
        }
        if (!$priceStock && !$imagesOnly && ($variantMappings !== [] || $attributeGroups !== [])) {
            $result['variantOptionSource'] = 'attributes';
        }
        if (!$priceStock && !$imagesOnly && $attributeGroups !== []) {
            $result['variantOptionProvisioning'] = true;
        }
        if (!$priceStock && !$imagesOnly && ($configuration['exportCrossSelling'] ?? false) && $sourceKey !== null) {
            $result['exportCrossSelling'] = true;
        }
        if ($productVisibility) {
            $result['productVisibilitySource'] = 'variationMarkets';
        }
        if ($selected !== null) {
            $result['job'] = 'price-stock';
            $result['selected'] = $selected;
        }
        if ($pageNumber !== null) {
            $result['page'] = $pageNumber;
            $result['nextPage'] = $nextPage;
        }
        if ($catalogueFingerprint !== null) {
            $result['catalogueFingerprint'] = $catalogueFingerprint;
            $result['updatedSince'] = $updatedSince;
        }
        if ($readReport !== null) {
            $result['catalogueRead'] = $readReport;
        }

        return $result + $this->mappingEvidence($configuration, array_intersect_key($overrides, $ids));
    }

    public function legacyProductCandidates(Request $request, CoreAccountApi $api, array $configuration, int $page): array
    {
        $catalogue = $configuration['catalogueId'];
        [$rows, $next] = $this->pageRows($catalogue, $page, null, null, null);
        $ids = [];
        foreach ($rows as $row) {
            $id = LegacyProductCandidates::id($row['variationId'] ?? null);
            if ($id !== null) {
                $ids[$id] = true;
            }
        }
        $native = [];
        if ($ids !== []) {
            $result = $api->variationsWithBase($request, array_keys($ids))['data'] ?? [];
            if (!is_array($result['entries'] ?? null) || ($result['isLastPage'] ?? false) !== true) {
                throw new InvalidArgumentException('catalogue_variation_source_unavailable');
            }
            $native = $result['entries'];
        }

        return ['catalogueId' => $catalogue, 'page' => $page, 'nextPage' => $next,
            'entries' => LegacyProductCandidates::entries($rows, $native)];
    }

    public function targeted(Request $request, array $configuration, ?string $currencyId, string $sourceKey, bool $priceStock,
        array $variationIds, bool $imagesOnly = false): array
    {
        $id = $configuration['catalogueId'];
        $export = $this->export($id, 250);
        $selected = $this->priceFields($configuration, $priceStock);
        $taxes = array_column($configuration['mappings']['tax'], 'shopwareId', 'plentyId');
        $references = $this->productReferences($configuration);
        $referencePlans = [];
        $manageReferences = !$priceStock && !$imagesOnly && ($configuration['jobs']['referenceData'] ?? false);
        $targets = array_fill_keys($variationIds, true);
        $contextPrices = !$imagesOnly && ($selected === null || $selected['prices']) && !empty($configuration['priceContexts']);
        $advancedPrices = !$imagesOnly && ($selected === null || $selected['prices']) && isset($configuration['advancedPrices']);
        $variantMappings = array_column($configuration['mappings']['variantOption'] ?? [], 'shopwareId', 'plentyId');
        $attributeGroups = $configuration['variantAttributeGroups'] ?? [];
        $productVisibility = !$priceStock && !$imagesOnly && ($configuration['exportProductVisibility'] ?? false);
        $entries = [];
        $products = [];
        $resolved = [];
        foreach ($export->getResult() as $page) {
            $rows = [];
            $match = false;
            foreach ($page as $row) {
                if (is_array($row)) {
                    $rows[] = $row;
                    $variation = filter_var($row['variationId'] ?? null, FILTER_VALIDATE_INT);
                    $match = $match || ($variation !== false && isset($targets[$variation]));
                }
            }
            if (!$match) {
                continue;
            }
            $ids = $this->variationIds($rows, $targets);
            $overrides = $this->productMappings->resolve($configuration, array_keys($this->variationIds($rows)));
            $resolved += array_intersect_key($overrides, $ids);
            $rows = $this->mainCopies($request, $rows, $configuration, $overrides, !$priceStock && !$imagesOnly, $targets);
            if ($contextPrices) {
                $rows = $this->contextualPrices->enrich($rows, $configuration, $overrides, $targets);
            }
            if ($advancedPrices) {
                $rows = $this->advancedPrices->enrich($rows, $configuration['advancedPrices'], $overrides, $targets);
            }
            if (!$priceStock && !$imagesOnly) {
                if ($configuration['activateMainWithActiveVariants'] ?? false) {
                    $rows = $this->mainActivation->enrich($request, $rows, $overrides, $targets);
                }
                $rows = $this->variantOptions->enrich($request, $rows, $variantMappings, $overrides, $targets, $attributeGroups);
                $rows = $this->dynamicProperties->enrich($request, $rows, $references['dynamicPropertyRules'], $targets);
                if ($productVisibility) {
                    $rows = $this->visibility->enrich($request, $rows, $configuration['channelAssignments'], $overrides, $targets);
                } else {
                    $rows = $this->seoChannels($request, $rows, $configuration, $overrides, $targets);
                }
                if ($configuration['exportCrossSelling'] ?? false) {
                    $rows = $this->crossSelling->enrich($request, $rows, $sourceKey, $overrides, $targets, $this->productMappings, $configuration);
                }
            }

            $pageReferences = $references;
            if ($manageReferences) {
                $referencePlan = $this->referenceData->plan($request, $rows, $sourceKey, $references, $overrides, $configuration, $targets);
                $pageReferences = $referencePlan['references'];
                $referencePlans += array_column($referencePlan['entries'], null, 'shopwareId');
            }
            $batch = ProductPreview::batch($rows, $taxes, $currencyId, $sourceKey, $overrides, $selected, $pageReferences);
            $pageProducts = array_column($batch['products'], null, 'id');
            foreach ($batch['entries'] as $entry) {
                $variation = $entry['variationId'];
                if ($variation === null || !isset($targets[$variation])) {
                    continue;
                }
                if (isset($entries[$variation])) {
                    $entries[$variation]['issues'][] = 'duplicate_catalogue_entry';
                    unset($products[$variation]);
                    continue;
                }
                $entries[$variation] = $entry;
                $product = $pageProducts[$entry['shopwareProductId'] ?? ''] ?? null;
                if ($product !== null && !$entry['issues'] && !($entry['excluded'] ?? false)) {
                    $products[$variation] = $product;
                }
            }
        }

        $numbers = [];
        $destinations = [];
        foreach ($entries as $entry) {
            if ($entry['excluded'] ?? false) {
                continue;
            }
            foreach (ProductPreview::targetNumbers($entry) as $number) {
                $numbers[$number] = ($numbers[$number] ?? 0) + 1;
            }
            foreach (ProductPreview::targetIds($entry) as $destination) {
                $destinations[$destination] = ($destinations[$destination] ?? 0) + 1;
            }
        }
        $result = ['catalogueId' => $id, 'targeted' => $variationIds, 'entries' => [], 'products' => [],
            'validCount' => 0, 'skippedCount' => 0, 'existingProductIds' => []];
        $variants = [];
        foreach ($entries as $variation => $entry) {
            if ($entry['excluded'] ?? false) {
                ++$result['skippedCount'];
            } else {
                if (ProductPreview::duplicateTarget($entry, $numbers, $destinations)) {
                    $entry['issues'][] = 'duplicate_catalogue_entry';
                }
                $entry['issues'] = array_values(array_unique($entry['issues']));
                if ($entry['issues'] === []) {
                    ++$result['validCount'];
                    $product = $products[$variation] ?? null;
                    if ($product !== null) {
                        if (($product['parentId'] ?? null) === null) {
                            $result['products'][] = $product;
                        } else {
                            $variants[] = $product;
                        }
                        if (!$priceStock && isset($resolved[$variation])) {
                            $result['existingProductIds'][] = $product['id'];
                        }
                    }
                }
            }
            $result['entries'][] = $entry;
        }
        $result['products'] = array_merge($result['products'], $variants);
        if ($manageReferences) {
            $result['referenceDataSource'] = 'catalogue';
            $result['referenceData'] = array_values($referencePlans);
        }
        if ($contextPrices) {
            $result['priceSource'] = 'contextual';
        }
        if ($advancedPrices) {
            $result['advancedPriceSource'] = 'salesPriceIds';
        }
        if (!$priceStock && !$imagesOnly && isset($references['purchasePriceCurrencyId'])) {
            $result['purchasePriceSource'] = 'catalogue';
        }
        if (!$priceStock && !$imagesOnly && ($variantMappings !== [] || $attributeGroups !== [])) {
            $result['variantOptionSource'] = 'attributes';
        }
        if (!$priceStock && !$imagesOnly && $attributeGroups !== []) {
            $result['variantOptionProvisioning'] = true;
        }
        if (!$priceStock && !$imagesOnly && ($configuration['exportCrossSelling'] ?? false)) {
            $result['exportCrossSelling'] = true;
        }
        if ($productVisibility) {
            $result['productVisibilitySource'] = 'variationMarkets';
        }
        if ($selected !== null) {
            $result['job'] = 'price-stock';
            $result['selected'] = $selected;
        }

        return $result + $this->mappingEvidence($configuration, $resolved);
    }

    public function referenceData(Request $request, array $configuration, string $sourceKey, ?int $page, ?array $read = null): array
    {
        if (!($configuration['jobs']['referenceData'] ?? false)) {
            throw new InvalidArgumentException('reference_job_disabled');
        }
        $page = $page ?? 1;
        $id = $configuration['catalogueId'];
        [$rows, $nextPage, $readReport] = $this->pageRows($id, $page, null, null, $read);
        $references = $this->productReferences($configuration);
        $overrides = $this->productMappings->resolve($configuration, array_keys($this->variationIds($rows)));
        $plan = $this->referenceData->plan($request, $rows, $sourceKey, $references, $overrides, $configuration);

        return ['catalogueId' => $id, 'page' => $page, 'nextPage' => $nextPage, 'referenceDataSource' => 'catalogue',
            'referenceData' => $plan['entries']]
            + (isset($configuration['productMappingSetId']) ? ['productMappingSetId' => $configuration['productMappingSetId']] : [])
            + ($readReport === null ? [] : ['catalogueRead' => $readReport]);
    }

    public function translations(Request $request, array $configuration, string $sourceKey, string $languageId, int $page, ?array $read): array
    {
        $catalogues = array_column($configuration['translationCatalogues'] ?? [], 'catalogueId', 'shopwareLanguageId');
        if (!isset($catalogues[$languageId])) {
            throw new InvalidArgumentException('translation_catalogue_missing');
        }
        $id = $catalogues[$languageId];
        [$rows, $nextPage, $readReport] = $this->pageRows($id, $page, null, null, $read);
        $ids = $this->variationIds($rows);
        $overrides = $this->productMappings->resolve($configuration, array_keys($ids));
        $rows = $this->mainCopies($request, $rows, $configuration, $overrides, false);
        $rows = $this->seoChannels($request, $rows, $configuration, $overrides);

        return ['catalogueId' => $id, 'shopwareLanguageId' => $languageId, 'page' => $page, 'nextPage' => $nextPage,
            'catalogueRead' => $readReport, 'entries' => ProductTranslationPlan::rows($rows, $overrides, $sourceKey)]
            + $this->mappingEvidence($configuration, array_intersect_key($overrides, $ids));
    }

    private function mainCopies(Request $request, array $rows, array $configuration, array $overrides, bool $withOptions, ?array $targets = null): array
    {
        if (!($configuration['exportMainVariationCopies'] ?? false)) {
            return $rows;
        }

        $copies = $this->productMappings->resolveCopies($configuration, array_keys($this->variationIds($rows, $targets)));
        return $this->variantOptions->mainCopies($request, $rows, array_column($configuration['mappings']['variantOption'] ?? [], 'shopwareId', 'plentyId'),
            $configuration['variantAttributeGroups'] ?? [], $overrides, $copies, $withOptions, $targets);
    }

    private function seoChannels(Request $request, array $rows, array $configuration, array $overrides, ?array $targets = null): array
    {
        $mapped = [];
        foreach ($rows as $row) {
            if (ProductSeoPlan::mapped($row)) {
                $mapped[] = $row;
            }
        }
        $eligible = $this->variationIds($mapped, $targets);
        if ($eligible === []) {
            return $rows;
        }

        return $this->visibility->enrich($request, $rows, $configuration['channelAssignments'], $overrides, $eligible, '_seoChannels');
    }

    private function variationIds(array $rows, ?array $targets = null): array
    {
        $ids = [];
        foreach ($rows as $row) {
            $id = filter_var($row['variationId'] ?? null, FILTER_VALIDATE_INT);
            if ($id === false || $id < 1 || ($targets !== null && !isset($targets[$id]))) {
                continue;
            }
            $ids[$id] = true;
            $parent = filter_var($row['parentVariationId'] ?? null, FILTER_VALIDATE_INT);
            if ($parent !== false && $parent > 0) {
                $ids[$parent] = true;
            }
        }

        return $ids;
    }

    private function mappingEvidence(array $configuration, array $overrides): array
    {
        $copyEvidence = ($configuration['exportMainVariationCopies'] ?? false) ? ['mainVariationCopies' => true] : [];
        if (!isset($configuration['productMappingSetId'])) {
            return $copyEvidence;
        }
        ksort($overrides, SORT_NUMERIC);
        $entries = [];
        foreach ($overrides as $variationId => $shopwareId) {
            $entries[] = ['variationId' => $variationId, 'shopwareId' => $shopwareId];
        }

        return ['productMappingSetId' => $configuration['productMappingSetId'], 'resolvedProductOverrides' => $entries] + $copyEvidence;
    }

    public function fingerprint(?string $catalogueId): string
    {
        return $this->fingerprintFor($this->catalogue($catalogueId));
    }

    private function fingerprintFor(Catalog $catalogue): string
    {
        return hash('sha256', json_encode([
            $catalogue->id, $catalogue->template, $catalogue->updatedAt,
            $catalogue->data, $catalogue->settings,
        ], JSON_THROW_ON_ERROR));
    }

    private function pageRows(?string $catalogueId, ?int $pageNumber, ?string $fingerprint, ?int $updatedSince, ?array $read): array
    {
        if ($read !== null && $pageNumber !== null) {
            $catalogue = $this->catalogue($catalogueId);
            $actual = $this->fingerprintFor($catalogue);
            if (($fingerprint !== null && $fingerprint !== $actual)
                || ($read['fingerprint'] !== null && $read['fingerprint'] !== $actual)) {
                throw new InvalidArgumentException('catalogue_definition_changed');
            }
            $scope = hash('sha256', json_encode(
                [$read['sourceKey'], $read['key'], $read['revision'], $read['job'], $actual, $updatedSince], JSON_THROW_ON_ERROR));
            $batch = $this->readAhead->read($this->exportCatalogue($catalogue, 25, $updatedSince), $pageNumber, $scope, $read['prefetch'] ?? true);
            $report = ['key' => $read['key'], 'fingerprint' => $actual, 'nativePagesRead' => $batch['nativePagesRead'],
                'cacheHit' => $batch['cacheHit']];

            return [$batch['rows'], $batch['nextPage'], $report];
        }
        $rows = [];
        $position = 0;
        $nextPage = null;
        foreach ($this->export($catalogueId, 25, $fingerprint, $updatedSince)->getResult() as $page) {
            // The SDK iterator starts at the first page even when setPage() is supplied.
            ++$position;
            if ($pageNumber !== null && $position < $pageNumber) {
                continue;
            }
            if ($pageNumber !== null && $position > $pageNumber) {
                $nextPage = $position;
                break;
            }
            foreach ($page as $row) {
                if (is_array($row)) {
                    $rows[] = $row;
                }
                if ($pageNumber === null && count($rows) >= 25) {
                    break 2;
                }
            }
        }

        return [$rows, $nextPage, null];
    }

    private function productReferences(array $configuration): array
    {
        $references = ['purchasePriceCurrencyId' => $configuration['purchasePriceCurrencyId'] ?? null];
        foreach (array_merge(array_column(ProductDetails::REFERENCES, 0), array_values(ProductLinks::SOURCES)) as $kind) {
            $references[$kind] = array_column($configuration['mappings'][$kind] ?? [], 'shopwareId', 'plentyId');
        }
        $references['dynamicPropertyRules'] = [];
        foreach ($configuration['dynamicProperties'] ?? [] as $rule) {
            $rule['valuesByName'] = array_column($rule['values'], 'shopwareId', 'value');
            $references['dynamicPropertyRules'][$rule['propertyId']] = $rule;
        }

        return $references;
    }

    private function catalogue(?string $id): Catalog
    {
        if ($id === null) {
            throw new InvalidArgumentException('catalogue_required');
        }
        $catalogue = $this->catalogues->get($id);
        $template = $this->templates->getTemplate($catalogue->template);
        if ($template->getType() !== ProductTemplate::TYPE || $template->getName() !== ProductTemplate::NAME) {
            throw new InvalidArgumentException('wrong_catalogue_template');
        }
        return $catalogue;
    }

    private function export(?string $id, int $itemsPerPage, ?string $fingerprint = null, ?int $updatedSince = null): CatalogExportServiceContract
    {
        $catalogue = $this->catalogue($id);
        if ($fingerprint !== null && $fingerprint !== $this->fingerprintFor($catalogue)) {
            throw new InvalidArgumentException('catalogue_definition_changed');
        }
        return $this->exportCatalogue($catalogue, $itemsPerPage, $updatedSince);
    }

    private function exportCatalogue(Catalog $catalogue, int $itemsPerPage, ?int $updatedSince): CatalogExportServiceContract
    {
        $export = $this->exports->exportById($catalogue->id);
        $export->setItemsPerPage($itemsPerPage);
        if ($updatedSince !== null) {
            $export->setUpdatedSince(Carbon::createFromTimestamp($updatedSince, 'UTC'));
        }

        return $export;
    }

    private function priceFields(array $configuration, bool $priceStock): ?array
    {
        if (!$priceStock) {
            return null;
        }
        $selected = ['stocks' => $configuration['jobs']['stocks'], 'prices' => $configuration['jobs']['prices']];
        if (!$selected['stocks'] && !$selected['prices']) {
            throw new InvalidArgumentException('price_stock_job_disabled');
        }

        return $selected;
    }
}

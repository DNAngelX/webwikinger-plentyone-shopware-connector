<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace WebwikingerShopware\Catalogue;

use InvalidArgumentException;
use Plenty\Modules\Catalog\Contracts\CatalogExportRepositoryContract;
use Plenty\Modules\Catalog\Contracts\CatalogRepositoryContract;
use Plenty\Modules\Catalog\Contracts\TemplateContainerContract;

class CatalogueService
{
    private CatalogRepositoryContract $catalogues;
    private CatalogExportRepositoryContract $exports;
    private TemplateContainerContract $templates;

    public function __construct(
        CatalogRepositoryContract $catalogues,
        CatalogExportRepositoryContract $exports,
        TemplateContainerContract $templates
    ) {
        $this->catalogues = $catalogues;
        $this->exports = $exports;
        $this->templates = $templates;
    }

    public function preview(
        array $configuration,
        ?string $currencyId = null,
        ?string $sourceKey = null,
        ?int $pageNumber = null,
        bool $priceStock = false
    ): array
    {
        $id = $configuration['catalogueId'];
        if ($id === null) {
            throw new InvalidArgumentException('catalogue_required');
        }
        $catalogue = $this->catalogues->get($id);
        $template = $this->templates->getTemplate($catalogue->template);
        if ($template->getType() !== ProductTemplate::TYPE || $template->getName() !== ProductTemplate::NAME) {
            throw new InvalidArgumentException('wrong_catalogue_template');
        }

        $selected = $priceStock ? [
            'stocks' => $configuration['jobs']['stocks'],
            'prices' => $configuration['jobs']['prices'],
        ] : null;
        if ($selected !== null && !$selected['stocks'] && !$selected['prices']) {
            throw new InvalidArgumentException('price_stock_job_disabled');
        }
        $taxes = array_column($configuration['mappings']['tax'], 'shopwareId', 'plentyId');
        $export = $this->exports->exportById($id);
        $export->setItemsPerPage(25);
        $rows = [];
        $position = 0;
        $nextPage = null;
        foreach ($export->getResult() as $page) {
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

        $overrides = array_column($configuration['productOverrides'] ?? [], 'shopwareId', 'variationId');
        $result = ['catalogueId' => $id] + ProductPreview::batch($rows, $taxes, $currencyId, $sourceKey, $overrides, $selected);
        if ($selected !== null) {
            $result['job'] = 'price-stock';
            $result['selected'] = $selected;
        }
        if ($pageNumber !== null) {
            $result['page'] = $pageNumber;
            $result['nextPage'] = $nextPage;
        }

        return $result;
    }
}

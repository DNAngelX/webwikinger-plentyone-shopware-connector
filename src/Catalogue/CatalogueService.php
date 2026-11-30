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

    public function preview(array $configuration, ?string $currencyId = null, ?string $sourceKey = null): array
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

        $taxes = array_column($configuration['mappings']['tax'], 'shopwareId', 'plentyId');
        $export = $this->exports->exportById($id);
        $export->setItemsPerPage(25);
        $rows = [];
        $parents = [];
        $variants = [];
        $identifiers = [];
        $numbers = [];
        foreach ($export->getResult() as $page) {
            foreach ($page as $row) {
                if (is_array($row)) {
                    $diagnostic = ProductPreview::check($row, $taxes);
                    if ($diagnostic['issues'] === []) {
                        $identifier = $diagnostic['variationId'];
                        $number = strtolower($diagnostic['productNumber']);
                        if (isset($identifiers[$identifier]) || isset($numbers[$number])) {
                            $diagnostic['issues'][] = 'duplicate_catalogue_entry';
                        }
                        $identifiers[$identifier] = true;
                        $numbers[$number] = true;
                    }
                    if ($currencyId !== null && $sourceKey !== null && $diagnostic['issues'] === []) {
                        $product = ProductPreview::prepare($row, $taxes, $currencyId, $sourceKey);
                        if ($product['parentId'] === null) {
                            $parents[] = $product;
                        } else {
                            $variants[] = $product;
                        }
                    }
                    $rows[] = $diagnostic;
                }
                if (count($rows) >= 25) {
                    break 2;
                }
            }
        }

        return [
            'catalogueId' => $id,
            'entries' => $rows,
            'validCount' => count(array_filter($rows, static fn (array $row): bool => $row['issues'] === [])),
            'products' => array_merge($parents, $variants),
        ];
    }
}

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
        ?int $pageNumber = null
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

        $taxes = array_column($configuration['mappings']['tax'], 'shopwareId', 'plentyId');
        $export = $this->exports->exportById($id);
        $export->setItemsPerPage(25);
        if ($pageNumber !== null) {
            $export->setPage($pageNumber);
        }
        $rows = [];
        foreach ($export->getResult() as $page) {
            foreach ($page as $row) {
                if (is_array($row)) {
                    $rows[] = $row;
                }
                if ($pageNumber === null && count($rows) >= 25) {
                    break 2;
                }
            }
            if ($pageNumber !== null) {
                break;
            }
        }

        $result = ['catalogueId' => $id] + ProductPreview::batch($rows, $taxes, $currencyId, $sourceKey);
        if ($pageNumber !== null) {
            $result['page'] = $pageNumber;
            $result['nextPage'] = $rows === [] ? null : $pageNumber + 1;
        }

        return $result;
    }
}

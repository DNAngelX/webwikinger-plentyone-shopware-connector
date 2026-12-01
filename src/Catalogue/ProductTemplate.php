<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace WebwikingerShopware\Catalogue;

use Plenty\Modules\Catalog\Containers\Filters\CatalogFilterBuilderContainer;
use Plenty\Modules\Catalog\Containers\TemplateGroupContainer;
use Plenty\Modules\Catalog\Contracts\TemplateContainerContract;
use Plenty\Modules\Catalog\Contracts\TemplateContract;
use Plenty\Modules\Catalog\Models\SimpleTemplateField;
use Plenty\Modules\Catalog\Models\TemplateGroup;
use Plenty\Modules\Catalog\Templates\Providers\AbstractGroupedTemplateProvider;
use Plenty\Modules\Item\Catalog\ExportTypes\Variation\Filters\Builders\VariationFilterBuilderFactory;

class ProductTemplate extends AbstractGroupedTemplateProvider
{
    public const TYPE = 'WebwikingerShopware';
    public const NAME = 'shopware-products';

    public static function register(TemplateContainerContract $container): TemplateContract
    {
        return $container->register(self::NAME, self::TYPE, self::class);
    }

    public function getTemplateGroupContainer(): TemplateGroupContainer
    {
        $container = pluginApp(TemplateGroupContainer::class);
        foreach (self::groups() as $groupKey => $definition) {
            $group = pluginApp(TemplateGroup::class, [
                'identifier' => $groupKey,
                'label' => $definition['label'],
            ]);
            foreach ($definition['fields'] as $key => $label) {
                $group->addGroupField(pluginApp(SimpleTemplateField::class, [$key, $key, $label]));
            }
            $container->addGroup($group);
        }

        return $container;
    }

    public static function groups(): array
    {
        return [
            'product' => ['label' => 'Produkt / Product', 'fields' => [
                'variationId' => 'Varianten-ID / Variation ID',
                'parentVariationId' => 'Hauptvarianten-ID / Parent variation ID',
                'productNumber' => 'Artikelnummer / Product number',
                'name' => 'Produktname / Product name',
                'description' => 'Beschreibung / Description',
                'seoPath' => 'Kanonischer SEO-Pfad / Canonical SEO path',
                'active' => 'Aktiv / Active',
                'stock' => 'Bestand / Stock',
                'ean' => 'EAN',
                'optionIds' => 'Shopware-Variantenoptionen / Shopware variation options',
            ]],
            'prices' => ['label' => 'Preise / Prices', 'fields' => [
                'plentyTaxId' => 'Steuersatz-ID / Tax rate ID',
                'priceGross' => 'Bruttopreis / Gross price',
                'priceNet' => 'Nettopreis / Net price',
                'purchasePriceGross' => 'Einkaufspreis brutto / Gross purchase price',
                'purchasePriceNet' => 'Einkaufspreis netto / Net purchase price',
            ]],
            'translations' => ['label' => 'Übersetzungen / Translations', 'fields' => [
                'customSearchKeywords' => 'Suchbegriffe / Search keywords',
                'translationCustomFields' => 'Übersetzte Zusatzfelder (JSON) / Translated custom fields (JSON)',
            ]],
        ] + ProductDetails::GROUPS;
    }

    public function getFilterContainer(): CatalogFilterBuilderContainer
    {
        return pluginApp(CatalogFilterBuilderContainer::class);
    }

    public function getCustomFilterContainer(): CatalogFilterBuilderContainer
    {
        $container = pluginApp(CatalogFilterBuilderContainer::class);
        $filters = pluginApp(VariationFilterBuilderFactory::class);
        $container->addFilterBuilder($filters->itemHasIds());
        $container->addFilterBuilder($filters->variationIsActive());
        $container->addFilterBuilder($filters->variationIsVisibleForAtLeastOneMarket());

        return $container;
    }

    public function isPreviewable(): bool
    {
        return true;
    }
}

<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace Plenty\Plugin\Http {
    class Request {}
}

namespace WebwikingerShopware\Setup {
    use Plenty\Plugin\Http\Request;

    class CoreAccountApi
    {
        public array $requested = [];
        public function variationAttributeValues(Request $request, array $variationIds): array
        {
            $this->requested[] = $variationIds;
            $twoAttributes = [['attributeId' => 3, 'valueId' => 31], ['attributeId' => 4, 'valueId' => 41]];
            return ['data' => ['isLastPage' => true, 'entries' => [
                ['id' => 2, 'attributeValues' => $twoAttributes],
                ['id' => 3, 'attributeValues' => [['attributeId' => 3, 'valueId' => 32]]],
            ]]];
        }

        public function variantAttribute(Request $request, int $attributeId): array
        {
            return ['data' => ['id' => $attributeId, 'backendName' => 'Size',
                'attributeNames' => [['lang' => 'de', 'name' => 'Größe'], ['lang' => 'en', 'name' => 'Size']]]];
        }

        public function variantAttributeValue(Request $request, int $attributeId, int $valueId): array
        {
            return ['data' => ['id' => $valueId, 'attributeId' => $attributeId, 'backendName' => 'Medium',
                'valueNames' => [['lang' => 'en', 'name' => 'Medium'], ['lang' => 'de', 'name' => 'Mittel']]]];
        }
    }
}

namespace {
    use Plenty\Plugin\Http\Request;
    use WebwikingerShopware\Catalogue\ProductPreview;
    use WebwikingerShopware\Catalogue\VariantOptionSource;
    use WebwikingerShopware\Setup\CoreAccountApi;
    use WebwikingerShopware\Setup\SetupConfiguration;

    require __DIR__ . '/domain.php';
    require __DIR__ . '/../src/Catalogue/VariantOptionSource.php';

    $api = new CoreAccountApi();
    $source = new VariantOptionSource($api);
    $request = new Request();
    $optionA = str_repeat('a', 32);
    $optionB = str_repeat('b', 32);
    $tax = str_repeat('c', 32);
    $currency = str_repeat('d', 32);
    $base = ['name' => 'Product fixture', 'plentyTaxId' => 1, 'priceGross' => 12, 'priceNet' => 10, 'stock' => 2];
    $rows = [
        ['variationId' => 1, 'productNumber' => 'PARENT'] + $base,
        ['variationId' => 2, 'parentVariationId' => 1, 'productNumber' => 'PREPARED'] + $base,
        ['variationId' => 3, 'parentVariationId' => 1, 'productNumber' => 'UNMAPPED'] + $base,
        ['variationId' => 4, 'parentVariationId' => 1, 'productNumber' => 'EXPLICIT', 'optionIds' => $optionA] + $base,
        ['variationId' => 5, 'parentVariationId' => 1, 'productNumber' => 'EXCLUDED'] + $base,
        ['variationId' => 6, 'parentVariationId' => 1, 'productNumber' => 'UNRELATED'] + $base,
        ['variationId' => 7, 'parentVariationId' => 1, 'productNumber' => 'MISSING'] + $base,
    ];
    $mappings = [31 => $optionA, 41 => $optionB];
    $selected = $source->enrich($request, $rows, $mappings, [5 => null], [2 => true, 3 => true, 4 => true, 5 => true, 7 => true]);
    same([[2, 3, 7]], $api->requested, 'Read native values only for selected variations without explicit options');
    same($rows[3], $selected[3], 'Explicit option IDs keep precedence');
    $batch = ProductPreview::batch($selected, [1 => $tax], $currency, 'variant-test', [5 => null]);
    $bySku = array_column($batch['products'], null, 'productNumber');
    same([['id' => $optionA], ['id' => $optionB]], $bySku['PREPARED']['options'], 'Generate Shopware option payload');
    same(true, $bySku['PREPARED']['attributeOptions'], 'Tag generated options for Shopware validation');
    same(false, isset($bySku['EXPLICIT']['attributeOptions']), 'Keep existing explicit options contract');
    same([$optionA, $optionB], array_column($bySku['PARENT']['configuratorSettings'], 'optionId'),
        'Use mapped options on the parent configurator');
    same(['variant_option_unmapped:32'], $batch['entries'][2]['issues'], 'Identify missing attribute value mapping');
    same(['variant_options_required'], $batch['entries'][5]['issues'], 'Untargeted row receives no native lookup');
    same(['variant_option_source_missing'], $batch['entries'][6]['issues'], 'Identify missing PlentyONE variation');
    $conflict = $source->enrich($request, $rows, [31 => $optionA, 41 => $optionA], [5 => null], [2 => true, 3 => true]);
    same(['variant_option_mapping_conflict:41'], ProductPreview::check($conflict[1], [1 => $tax])['issues'],
        'Reject duplicate Shopware option across two variant attributes');
    $rules = SetupConfiguration::normalize($draft + ['variantAttributeGroups' => [
        ['attributeId' => 4], ['attributeId' => 3, 'shopwareGroupId' => str_repeat('e', 32)],
    ]])['variantAttributeGroups'];
    same([3, 4], array_column($rules, 'attributeId'), 'Keep the rule order canonical');
    rejected(fn () => SetupConfiguration::normalize($draft + ['variantAttributeGroups' => [
        ['attributeId' => 3, 'shopwareGroupId' => str_repeat('e', 32)], ['attributeId' => 4, 'shopwareGroupId' => str_repeat('e', 32)],
    ]]), 'variantAttributeGroups');
    $provisioned = $source->enrich($request, $rows, [31 => $optionA], [], [2 => true, 3 => true], $rules);
    $batch = ProductPreview::batch(array_slice($provisioned, 0, 3), [1 => $tax], $currency, 'variant-test');
    $bySku = array_column($batch['products'], null, 'productNumber');
    $automatic = $bySku['PREPARED']['optionProvisioning'][0];
    same(41, $automatic['valueId'], 'Explicit mapping takes precedence and fills just the missing option');
    same('Größe', $automatic['group']['name'], 'Plan a dedicated group from PlentyONE');
    same(['de', 'en'], array_column($automatic['option']['translations'], 'language'), 'Preserve supplied source translations');
    same($automatic, $batch['entries'][1]['optionProvisioning'][0], 'Show provisioning even without an execution payload');
    same([], $bySku['UNMAPPED']['options'], 'Export a variant with fully automatic options');
    same(null, $bySku['UNMAPPED']['optionProvisioning'][0]['group'], 'A manually chosen group is not rewritten');
    echo "Native variant options passed\n";
}

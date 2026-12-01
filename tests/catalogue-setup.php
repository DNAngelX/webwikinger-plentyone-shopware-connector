<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace Plenty\Plugin\Http {
    class Request {}
}

namespace Plenty\Modules\Catalog\Templates\Providers {
    class AbstractGroupedTemplateProvider {}
}

namespace Plenty\Modules\Plugin\DataBase\Contracts {
    class Model {}
}

namespace Plenty\Plugin {
    class CachingRepository
    {
        private array $values = [];

        public function get(string $key) { return $this->values[$key] ?? null; }
        public function add(string $key, string $value, int $minutes): bool
        {
            if (isset($this->values[$key])) return false;
            $this->values[$key] = $value;
            return true;
        }
    }
}

namespace WebwikingerShopware\Setup {
    class CoreAccountApi {}

    class ConnectionLifecycle
    {
        public const CATALOGUES = 'catalogue-setup';
        public bool $locked = false;

        public function beginWrite(string $area, string $key): string
        {
            if ($this->locked) throw new \RuntimeException('connection_update_in_progress');
            $this->locked = true;
            return 'test-owner';
        }

        public function holds(string $key, array $areas, string $owner): bool { return $this->locked; }
        public function release(string $key, array $areas, string $owner): void { $this->locked = false; }
    }

    class DraftRepository
    {
        public function save(array $configuration): \WebwikingerShopware\Models\SetupDraft
        {
            $draft = new \WebwikingerShopware\Models\SetupDraft();
            $draft->configuration = $configuration;
            $draft->revision = SetupConfiguration::revision($configuration);
            return $draft;
        }
    }

    class ProductMappingRepository
    {
        public function validateConfiguration(array $configuration): void {}
    }
}

namespace {
    use Plenty\Plugin\Http\Request;
    use Plenty\Plugin\CachingRepository;
    use WebwikingerShopware\Catalogue\CatalogueSetup;
    use WebwikingerShopware\Catalogue\CatalogueSetupPlan;
    use WebwikingerShopware\Catalogue\ProductTemplate;
    use WebwikingerShopware\Models\SetupDraft;
    use WebwikingerShopware\Setup\ConnectionLifecycle;
    use WebwikingerShopware\Setup\CoreAccountApi;
    use WebwikingerShopware\Setup\DraftRepository;
    use WebwikingerShopware\Setup\ProductMappingRepository;
    use WebwikingerShopware\Setup\SetupConfiguration;

    foreach (['Jobs/ShipmentOrder', 'Setup/SetupConfiguration', 'Models/SetupDraft', 'Catalogue/ProductDetails', 'Catalogue/ProductTemplate',
        'Catalogue/ProductTranslationPlan', 'Catalogue/CatalogueSetupPlan', 'Catalogue/CatalogueSetup'] as $file) {
        require __DIR__ . '/../src/' . $file . '.php';
    }

    function check($actual, $expected): void
    {
        if ($actual !== $expected) throw new RuntimeException(json_encode(['actual' => $actual, 'expected' => $expected]));
    }

    function rejects(callable $run, string $code): void
    {
        try {
            $run();
        } catch (Throwable $error) {
            check($error->getMessage(), $code);
            return;
        }
        throw new RuntimeException('Expected ' . $code);
    }

    $draft = new SetupDraft();
    $draft->configuration = SetupConfiguration::normalize([
        'connectionKey' => 'ct140-fixture', 'label' => 'Fixture', 'plentyClientId' => 1, 'transport' => 'lanRelay',
    ]);
    $draft->revision = SetupConfiguration::revision($draft->configuration);
    $draft->connectionKey = 'ct140-fixture';
    $options = ['language' => 'en', 'itemIds' => [80, 5, 80], 'marketIds' => [14.2, 1], 'mappings' => [
        'priceGross' => [['type' => 'own-value', 'value' => '11.90']],
        'priceNet' => [['value' => '10.00', 'type' => 'own-value']],
    ]];
    $plan = CatalogueSetupPlan::build($draft, 'native-template', $options);
    check($plan['mappings']['name'][0]['lang'], 'en');
    check($plan['mappings']['stock'][0]['id'], 0);
    check($plan['filters'], [['key' => 'itemHasIds', 'values' => '5,80'],
        ['key' => 'variationIsVisibleForAtLeastOneMarket', 'values' => '1,14.2']]);
    check($plan['missingRequired'], []);
    $languageId = str_repeat('b', 32);
    $translation = CatalogueSetupPlan::build($draft, 'native-template', ['language' => 'en', 'shopwareLanguageId' => $languageId]);
    check($translation['shopwareLanguageId'], $languageId);
    check($translation['mappings']['metaTitle'][0]['fieldId'], 'itemText-name1');
    check(isset($translation['mappings']['stock']), false);
    check($translation['missingRequired'], []);
    check(CatalogueSetupPlan::build($draft, 'native-template', [])['missingRequired'], ['priceGross', 'priceNet']);
    check(CatalogueSetupPlan::build($draft, 'native-template', array_replace($options, [
        'mappings' => array_reverse($options['mappings'], true), 'itemIds' => [5, 80],
    ]))['reviewId'], $plan['reviewId']);
    rejects(fn () => CatalogueSetupPlan::build($draft, 'native-template', ['itemIds' => [0]]), 'catalogue_setup_filter_invalid');
    rejects(fn () => CatalogueSetupPlan::build($draft, 'native-template', ['mappings' => ['unknown' => [['type' => 'own-value', 'value' => '']]]]),
        'catalogue_setup_mappings_invalid');

    $native = new class extends CoreAccountApi {
        public array $rows = [];
        public array $contents = [];
        public int $writes = 0;
        public bool $loseCreation = false;
        public bool $delayList = false;

        public function catalogue(Request $request, string $id): array { return ['data' => $this->rows[$id]]; }
        public function cataloguePage(Request $request, int $page): array
        {
            return ['data' => ['isLastPage' => true, 'entries' => $this->delayList ? [] : array_values($this->rows)]];
        }
        public function createCatalogue(Request $request, string $name, string $template): array
        {
            $id = 'fixture-' . (count($this->rows) + 1);
            $this->rows[$id] = ['id' => $id, 'name' => $name, 'template' => $template, 'active' => false];
            return $this->loseCreation ? [] : ['data' => $this->rows[$id]];
        }
        public function catalogueContent(Request $request, string $id): array
        {
            if (!isset($this->contents[$id])) {
                $fields = [];
                foreach (ProductTemplate::groups() as $key => $group) {
                    $fields[$key] = ['fields' => array_map(static fn ($field) => ['key' => $field, 'sources' => [], 'value' => ''],
                        array_keys($group['fields']))];
                }
                $this->contents[$id] = ['mappings' => $fields, 'filters' => [], 'nativeSettings' => (object) []];
            }
            return ['data' => json_decode(json_encode($this->contents[$id], JSON_THROW_ON_ERROR), false, 512, JSON_THROW_ON_ERROR)];
        }
        public function updateCatalogueContent(Request $request, string $id, array $contents): array
        {
            ++$this->writes;
            $this->contents[$id] = $contents;
            return ['data' => []];
        }
    };
    $request = new Request();
    $lifecycle = new ConnectionLifecycle();
    $setup = new CatalogueSetup($native, $lifecycle, new DraftRepository(), new ProductMappingRepository(), new CachingRepository());
    rejects(fn () => $setup->apply($request, $draft, $plan, str_repeat('0', 64)), 'catalogue_setup_review_stale');
    $first = $setup->apply($request, $draft, $plan, $plan['reviewId']);
    $native->delayList = true;
    $second = $setup->apply($request, $draft, $plan, $plan['reviewId']);
    $native->delayList = false;
    check($first['active'], false);
    check($first['created'], true);
    check($second['created'], false);
    check($second['changed'], false);
    check($first['catalogueId'], $second['catalogueId']);
    check($first['linkedRevision'], $second['linkedRevision']);
    check($draft->configuration['catalogueId'], null);
    check(json_encode($native->catalogueContent($request, $first['catalogueId'])['data']->nativeSettings), '{}');
    check($native->writes, 1);

    $manualTarget = $native->catalogueContent($request, 'unmapped-native-test')['data'];
    $manualTarget->mappings->product->fields[0]->value = 'Manual value';
    rejects(fn () => CatalogueSetup::content($manualTarget, $plan), 'catalogue_setup_field_conflict:variationId');

    $id = $first['catalogueId'];
    $native->contents[$id]['filters'][0]['values'] = '8';
    rejects(fn () => $setup->apply($request, $draft, $plan, $plan['reviewId']), 'catalogue_setup_filter_conflict');
    check($native->writes, 1);

    $next = CatalogueSetupPlan::build($draft, 'native-template', array_replace($options, ['name' => 'Lost first response']));
    $native->loseCreation = true;
    rejects(fn () => $setup->apply($request, $draft, $next, $next['reviewId']), 'catalogue_setup_create_unconfirmed');
    rejects(fn () => $setup->apply($request, $draft, $next, $next['reviewId']), 'connection_update_in_progress');
    $lifecycle->locked = false;
    check($setup->apply($request, $draft, $next, $next['reviewId'])['created'], false);
    check(count($native->rows), 2);
    $native->loseCreation = false;
    $translated = $setup->apply($request, $draft, $translation, $translation['reviewId']);
    check($translated['shopwareLanguageId'], $languageId);
    check($translated['linkedRevision'], SetupConfiguration::revision(SetupConfiguration::normalize($draft->configuration + [
        'translationCatalogues' => [['shopwareLanguageId' => $languageId, 'catalogueId' => $translated['catalogueId']]],
    ])));
    echo "Catalogue setup verifies review IDs, shares the native catalogue and recovers after an ambiguous create.\n";
}

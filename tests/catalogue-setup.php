<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace Plenty\Modules\Catalog\Contracts {
    interface CatalogRepositoryContract {}
    interface CatalogContentRepositoryContract {}
}

namespace Plenty\Modules\Catalog\Models {
    class Catalog
    {
        public string $id;
        public string $template;
        public string $name;
        public bool $active;
        public string $updatedAt = '2026-01-01T00:00:00+00:00';
        public array $data = [];
        public array $settings = [];

        public function __construct(string $id, array $data)
        {
            $this->id = $id;
            $this->template = $data['template'];
            $this->name = $data['name'];
            $this->active = $data['active'];
        }
    }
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
    use Plenty\Modules\Catalog\Contracts\CatalogContentRepositoryContract;
    use Plenty\Modules\Catalog\Contracts\CatalogRepositoryContract;
    use Plenty\Modules\Catalog\Models\Catalog;
    use Plenty\Plugin\CachingRepository;
    use WebwikingerShopware\Catalogue\CatalogueSetup;
    use WebwikingerShopware\Catalogue\CatalogueSetupPlan;
    use WebwikingerShopware\Catalogue\ProductTemplate;
    use WebwikingerShopware\Models\SetupDraft;
    use WebwikingerShopware\Setup\ConnectionLifecycle;
    use WebwikingerShopware\Setup\DraftRepository;
    use WebwikingerShopware\Setup\ProductMappingRepository;
    use WebwikingerShopware\Setup\SetupConfiguration;

    foreach (['Jobs/ShipmentOrder', 'Setup/SetupConfiguration', 'Models/SetupDraft', 'Catalogue/ProductDetails', 'Catalogue/ProductTemplate',
        'Catalogue/CatalogueSetupPlan', 'Catalogue/CatalogueService', 'Catalogue/CatalogueSetup'] as $file) {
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
    check(CatalogueSetupPlan::build($draft, 'native-template', [])['missingRequired'], ['priceGross', 'priceNet']);
    check(CatalogueSetupPlan::build($draft, 'native-template', array_replace($options, [
        'mappings' => array_reverse($options['mappings'], true), 'itemIds' => [5, 80],
    ]))['reviewId'], $plan['reviewId']);
    rejects(fn () => CatalogueSetupPlan::build($draft, 'native-template', ['itemIds' => [0]]), 'catalogue_setup_filter_invalid');
    rejects(fn () => CatalogueSetupPlan::build($draft, 'native-template', ['mappings' => ['unknown' => [['type' => 'own-value', 'value' => '']]]]),
        'catalogue_setup_mappings_invalid');

    $catalogues = new class implements CatalogRepositoryContract {
        public array $rows = [];
        public bool $loseCreation = false;
        public bool $delayList = false;

        public function get(string $id): Catalog { return $this->rows[$id]; }
        public function all(int $page, int $size)
        {
            return new class($this->delayList ? [] : $this->rows) {
                private array $rows;
                public function __construct(array $rows) { $this->rows = $rows; }
                public function getResult(): array { return $this->rows; }
                public function isLastPage(): bool { return true; }
            };
        }
        public function create(array $data): Catalog
        {
            $id = 'fixture-' . (count($this->rows) + 1);
            $this->rows[$id] = new Catalog($id, $data);
            if ($this->loseCreation) throw new RuntimeException('lost_create');
            return $this->rows[$id];
        }
    };
    $contents = new class implements CatalogContentRepositoryContract {
        public int $writes = 0;
        public array $contents = [];

        public function get(string $id): array
        {
            if (!isset($this->contents[$id])) {
                $fields = [];
                foreach (ProductTemplate::groups() as $key => $group) {
                    $fields[$key] = ['fields' => array_map(static fn ($field) => ['key' => $field, 'sources' => [], 'value' => ''],
                        array_keys($group['fields']))];
                }
                $this->contents[$id] = ['mappings' => $fields, 'filters' => [], 'nativeSettings' => ['keep' => true]];
            }
            return array_replace($this->contents[$id], ['nativeMetadata' => (object) []]);
        }
        public function update(string $id, array $contents): void
        {
            ++$this->writes;
            $this->contents[$id] = $contents;
        }
    };
    $lifecycle = new ConnectionLifecycle();
    $setup = new CatalogueSetup($catalogues, $contents, $lifecycle, new DraftRepository(), new ProductMappingRepository(), new CachingRepository());
    rejects(fn () => $setup->apply($draft, $plan, str_repeat('0', 64)), 'catalogue_setup_review_stale');
    $first = $setup->apply($draft, $plan, $plan['reviewId']);
    $catalogues->delayList = true;
    $second = $setup->apply($draft, $plan, $plan['reviewId']);
    $catalogues->delayList = false;
    check($first['active'], false);
    check($first['created'], true);
    check($second['created'], false);
    check($second['changed'], false);
    check($first['catalogueId'], $second['catalogueId']);
    check($first['linkedRevision'], $second['linkedRevision']);
    check($draft->configuration['catalogueId'], null);
    check($contents->get($first['catalogueId'])['nativeSettings'], ['keep' => true]);
    check($contents->writes, 1);

    $manualTarget = $contents->get('unmapped-native-test');
    $manualTarget['mappings']['product']['fields'][0]['value'] = 'Manual value';
    rejects(fn () => CatalogueSetup::content($manualTarget, $plan), 'catalogue_setup_field_conflict:variationId');

    $id = $first['catalogueId'];
    $contents->contents[$id]['filters'][0]['values'] = '8';
    rejects(fn () => $setup->apply($draft, $plan, $plan['reviewId']), 'catalogue_setup_filter_conflict');
    check($contents->writes, 1);

    $next = CatalogueSetupPlan::build($draft, 'native-template', array_replace($options, ['name' => 'Lost first response']));
    $catalogues->loseCreation = true;
    rejects(fn () => $setup->apply($draft, $next, $next['reviewId']), 'lost_create');
    rejects(fn () => $setup->apply($draft, $next, $next['reviewId']), 'connection_update_in_progress');
    $lifecycle->locked = false;
    check($setup->apply($draft, $next, $next['reviewId'])['created'], false);
    check(count($catalogues->rows), 2);
    echo "Catalogue setup verifies review IDs, shares the native catalogue and recovers after an ambiguous create.\n";
}

<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace Plenty\Plugin {
    class CachingRepository
    {
        private array $locks = [];

        public function add(string $key, string $owner, int $minutes): bool
        {
            if (isset($this->locks[$key])) {
                return false;
            }
            $this->locks[$key] = $owner;

            return true;
        }

        public function get(string $key): ?string
        {
            return $this->locks[$key] ?? null;
        }

        public function forget(string $key): void
        {
            unset($this->locks[$key]);
        }
    }
}

namespace Plenty\Modules\Plugin\DataBase\Contracts {
    class Model
    {
        public function modelKey(): string
        {
            return $this->{$this->primaryKeyFieldName};
        }
    }

    class Query
    {
        private array $filters = [];
        private array $sort = [];
        private ?int $pageSize = null;
        private int $offset = 0;

        public function __construct(private DataBase $database, private string $class)
        {
        }

        public function where(string $field, string $operator, $value): self
        {
            $this->filters[$field] = [$operator, $value];

            return $this;
        }

        public function whereIn(string $field, array $values): self
        {
            return $this->where($field, 'in', $values);
        }

        public function get(): array
        {
            $rows = array_values(array_filter($this->database->rows($this->class), function (Model $row): bool {
                foreach ($this->filters as $field => [$operator, $value]) {
                    $matches = match ($operator) {
                        '=' => $row->{$field} === $value,
                        '>=' => $row->{$field} >= $value,
                        '>' => $row->{$field} > $value,
                        'in' => in_array($row->{$field}, $value, true),
                    };
                    if (!$matches) {
                        return false;
                    }
                }

                return true;
            }));
            usort($rows, function (Model $left, Model $right): int {
                foreach ($this->sort as $field => $direction) {
                    $order = $left->{$field} <=> $right->{$field};
                    if ($order !== 0) {
                        return $direction === 'desc' ? -$order : $order;
                    }
                }

                return 0;
            });

            return array_slice($rows, $this->offset, $this->pageSize);
        }

        public function orderBy(string $field, string $direction): self
        {
            $this->sort[$field] = $direction;

            return $this;
        }

        public function forPage(int $page, int $pageSize): self
        {
            $this->offset = ($page - 1) * $pageSize;
            $this->pageSize = $pageSize;

            return $this;
        }

        public function limit(int $limit): self
        {
            return $this;
        }

        public function getCountForPagination(): int
        {
            return count($this->get());
        }

        public function delete(): bool
        {
            return $this->database->delete($this->class, $this->get());
        }
    }

    class DataBase
    {
        private array $rows = [];
        public ?string $failNextDelete = null;

        public function query(string $class): Query
        {
            return new Query($this, $class);
        }

        public function save(Model $model): Model
        {
            $this->rows[get_class($model)][$model->modelKey()] = clone $model;

            return clone $model;
        }

        public function rows(string $class): array
        {
            return $this->rows[$class] ?? [];
        }

        public function delete(string $class, array $rows): bool
        {
            if ($class === $this->failNextDelete) {
                $this->failNextDelete = null;

                return false;
            }
            foreach ($rows as $row) {
                unset($this->rows[$class][$row->modelKey()]);
            }

            return true;
        }
    }
}

namespace Plenty\Modules\Order\Contracts {
    class OrderRepositoryContract
    {
        public function __construct(public array $order)
        {
        }

        public function findById(int $id, array $relations): ?self
        {
            if ($relations !== ['properties']) {
                throw new \RuntimeException('Expected order properties');
            }

            return $id === $this->order['id'] ? $this : null;
        }

        public function toArray(): array
        {
            return $this->order;
        }
    }
}

namespace {
    use Plenty\Modules\Order\Contracts\OrderRepositoryContract;
    use Plenty\Modules\Plugin\DataBase\Contracts\DataBase;
    use Plenty\Plugin\CachingRepository;
    use WebwikingerShopware\Models\SetupDraft;
    use WebwikingerShopware\Models\SyncRun;
    use WebwikingerShopware\Setup\ProductMappingRepository;
    use WebwikingerShopware\Setup\ProductMappingRemoval;
    use WebwikingerShopware\Setup\ProductCopyMappingEdit;
    use WebwikingerShopware\Setup\SetupConfiguration;
    use WebwikingerShopware\Models\ProductMappingSet;
    use WebwikingerShopware\Models\ProductMappingBlock;
    use WebwikingerShopware\Setup\CleanupRepository;
    use WebwikingerShopware\Setup\ConnectionRepository;
    use WebwikingerShopware\Setup\ConnectionLifecycle;
    use WebwikingerShopware\Setup\DraftRepository;
    use WebwikingerShopware\Jobs\ShipmentOrder;
    use WebwikingerShopware\Jobs\LegacyOrderJobRepository;
    use WebwikingerShopware\Jobs\LegacyOrderRepository;
    use WebwikingerShopware\Jobs\RunRepository;
    use WebwikingerShopware\Models\LegacyOrderReference;
    use WebwikingerShopware\Models\LegacyOrderJob;
    use WebwikingerShopware\Models\LegacyProductJob;
    use WebwikingerShopware\Models\LegacySettingsJob;
    use WebwikingerShopware\Models\ImageQueueProduct;
    use WebwikingerShopware\Media\ImageQueueInput;
    use WebwikingerShopware\Media\ImageQueueRepository;
    use WebwikingerShopware\Catalogue\IssueRepository;
    use WebwikingerShopware\Catalogue\RetryRepository;
    use WebwikingerShopware\Setup\LegacySettingsJobRepository;
    use WebwikingerShopware\Setup\LegacyProductJobRepository;

    require __DIR__ . '/../src/Models/ConnectionState.php';
    require __DIR__ . '/../src/Models/ConnectionCleanup.php';
    require __DIR__ . '/../src/Models/LegacyOrderReference.php';
    require __DIR__ . '/../src/Models/LegacyOrderJob.php';
    require __DIR__ . '/../src/Models/LegacySettingsJob.php';
    require __DIR__ . '/../src/Models/LegacyProductJob.php';
    require __DIR__ . '/../src/Catalogue/LegacyProductCandidates.php';
    require __DIR__ . '/../src/Setup/LegacySettingsInput.php';
    require __DIR__ . '/../src/Setup/LegacySettingsJobRepository.php';
    require __DIR__ . '/../src/Setup/LegacyProductJobInput.php';
    require __DIR__ . '/../src/Setup/LegacyProductJobRepository.php';
    require __DIR__ . '/../src/Jobs/ShipmentOrder.php';
    require __DIR__ . '/../src/Jobs/LegacyOrderJobInput.php';
    require __DIR__ . '/../src/Jobs/LegacyOrderJobRepository.php';
    require __DIR__ . '/../src/Jobs/LegacyOrderRepository.php';
    require __DIR__ . '/../src/Jobs/RunRepository.php';
    require __DIR__ . '/../src/Jobs/RunReport.php';
    require __DIR__ . '/../src/Models/SetupDraft.php';
    require __DIR__ . '/../src/Models/SyncRun.php';
    require __DIR__ . '/../src/Models/ProductMappingSet.php';
    require __DIR__ . '/../src/Models/ProductMappingBlock.php';
    require __DIR__ . '/../src/Setup/ProductMappingRepository.php';
    require __DIR__ . '/../src/Setup/ProductMappingRemoval.php';
    require __DIR__ . '/../src/Setup/ProductCopyMappingEdit.php';
    require __DIR__ . '/../src/Setup/SetupConfiguration.php';
    require __DIR__ . '/../src/Models/AutomationState.php';
    require __DIR__ . '/../src/Models/CatalogueRetry.php';
    require __DIR__ . '/../src/Models/ImageQueueProduct.php';
    require __DIR__ . '/../src/Media/ImageQueueInput.php';
    require __DIR__ . '/../src/Media/ImageQueueRepository.php';
    require __DIR__ . '/../src/Catalogue/IssueRepository.php';
    require __DIR__ . '/../src/Catalogue/RetryRepository.php';
    require __DIR__ . '/../src/Setup/DraftRepository.php';
    require __DIR__ . '/../src/Setup/ConnectionLifecycle.php';
    require __DIR__ . '/../src/Setup/ConnectionRepository.php';
    require __DIR__ . '/../src/Setup/CleanupSelection.php';
    require __DIR__ . '/../src/Setup/CleanupRepository.php';

    function pluginApp(string $class)
    {
        return new $class();
    }

    function expect($expected, $actual, string $test): void
    {
        if ($expected !== $actual) {
            throw new RuntimeException($test);
        }
    }

    $database = new DataBase();
    $cache = new CachingRepository();
    $lifecycle = new ConnectionLifecycle($database, $cache);
    $repo = new ConnectionRepository($database, new DraftRepository($database, $lifecycle), $cache, $lifecycle);
    $draft = new SetupDraft();
    $draft->connectionKey = 'domain-test';
    $draft->revision = str_repeat('a', 64);
    $released = $repo->change('domain-test', 'active', $draft, null);
    $paused = $repo->change('domain-test', 'paused', null, $released['stateVersion']);
    if ($released['status'] !== 'active' || $paused['status'] !== 'paused'
        || $paused['stateVersion'] === $released['stateVersion'] || $repo->status('domain-test') !== $paused) {
        throw new RuntimeException('Release and pause must return the actual persisted connection state.');
    }
    echo "Connection state persistence passed.\n";

    $cleanup = new CleanupRepository($database, $lifecycle);
    $database->save($draft);
    $other = new SetupDraft();
    $other->connectionKey = 'other-connection';
    $other->revision = str_repeat('b', 64);
    $database->save($other);
    $sale = ['id' => 44, 'typeId' => 1, 'plentyId' => 1, 'referrerId' => 7.25,
        'properties' => [['typeId' => 7, 'value' => 'LEGACY-7']]];
    $receipt = ['plentyOrderId' => 44, 'orderNumber' => 'LEGACY-7', 'shopwareOrderId' => str_repeat('b', 32),
        'salesChannelId' => str_repeat('c', 32), 'installationId' => str_repeat('a', 32), 'revision' => $draft->revision];
    $bound = $lifecycle->find($draft->connectionKey);
    $bound->targetIdentity = $receipt['installationId'];
    $database->save($bound);
    $draft->configuration = ['plentyClientId' => 1, 'channelAssignments' => [
        ['shopwareSalesChannelId' => $receipt['salesChannelId'], 'plentyReferrerId' => 7.25],
    ]];
    $database->save($draft);
    $orders = new LegacyOrderRepository($database, new OrderRepositoryContract($sale), new DraftRepository($database, $lifecycle), $lifecycle);
    $adopted = $orders->adopt($draft->connectionKey, $receipt);
    expect($adopted, $orders->adopt($draft->connectionKey, $receipt), 'Repeating adoption returns the same PlentyONE receipt');
    try {
        $orders->adopt($draft->connectionKey, $receipt + ['stateVersion' => str_repeat('0', 64)]);
        throw new RuntimeException('An expired pause version should fail');
    } catch (RuntimeException $exception) {
        expect('legacy_order_connection_conflict', $exception->getMessage(), 'Old pause versions cannot write an order receipt');
    }
    try {
        $orders->adopt($draft->connectionKey, array_replace($receipt, ['shopwareOrderId' => str_repeat('d', 32)]));
        throw new RuntimeException('An adopted PlentyONE order cannot be assigned to a different Shopware order');
    } catch (RuntimeException $exception) {
        expect('legacy_order_reference_conflict', $exception->getMessage(), 'Conflicting adoption is rejected');
    }
    $historical = $orders->find($sale['id']);
    $scope = ShipmentOrder::scope($sale, $sale, 'shipment', $historical);
    expect($historical->connectionKey, $scope['legacyConnectionKey'], 'Historical order keeps its original connection scope');
    expect($historical->shopwareOrderId, $scope['shopwareOrderId'], 'Historical order resolves the migrated Shopware UUID');
    $sale['properties'][0]['value'] = 'LEGACY-8';
    try {
        ShipmentOrder::scope($sale, $sale, 'shipment', $historical);
        throw new RuntimeException('An altered external order number should fail');
    } catch (InvalidArgumentException $exception) {
        expect('shipment_source_unverified', $exception->getMessage(), 'Historical order is checked again against the PlentyONE order');
    }
    foreach ([$draft, $other] as $entry) {
        $run = new SyncRun();
        $run->runId = $entry->revision;
        $run->connectionKey = $entry->connectionKey;
        $database->save($run);
    }
    $mappingRepository = new ProductMappingRepository($database, $lifecycle);
    $seed = array_map(static fn (int $id): array => ['variationId' => $id,
        'shopwareId' => $id === 399 ? null : sprintf('%032x', $id)], range(1, 401));
    $stage = static function (string $sort, array $entries) use ($mappingRepository): array {
        return array_map(static fn (array $block): string => $mappingRepository->storeBlock('domain-test', $sort, $block)['blockId'],
            array_chunk($entries, ProductMappingRepository::BLOCK_SIZE));
    };
    $variations = $stage('variationId', $seed);
    $products = $stage('shopwareId', array_values(array_filter($seed, static fn (array $row): bool => $row['shopwareId'] !== null)));
    $set = $mappingRepository->seal('domain-test', $variations, $products);
    expect(401, $set['count'], 'The mapping set contains more than the inline limit');
    expect(3, $set['pages'], 'A large set can be read one block at a time');
    expect($set, $mappingRepository->seal('domain-test', $variations, $products), 'Sealing the same blocks is idempotent');
    expect([$seed[400]], $mappingRepository->page('domain-test', $set['setId'], 3)['entries'], 'Read the final block');
    expect([$seed[400]], $mappingRepository->lookup('domain-test', $set['setId'], 'shopwareId', [$seed[400]['shopwareId']]),
        'Reverse lookups resolve the same variation even in another block');
    $configured = ['connectionKey' => 'domain-test', 'productMappingSetId' => $set['setId'],
        'productOverrides' => [['variationId' => 400, 'shopwareId' => null]]];
    expect([400 => null, 2 => $seed[1]['shopwareId'], 399 => null],
        $mappingRepository->resolve($configured, [2, 399, 400]), 'An inline exclusion takes precedence over the sealed set');
    foreach ([
        'product_mapping_indexes_differ' => static fn () => $mappingRepository->seal('domain-test', $variations, [$products[1]]),
        'product_mapping_blocks_overlap' => static fn () => $mappingRepository->seal('domain-test', [$variations[1], $variations[0]], $products),
        'product_mapping_block_missing' => static fn () => $mappingRepository->seal('other-connection', $variations, $products),
        'product_mapping_set_missing' => static fn () => $mappingRepository->page('other-connection', $set['setId'], 1),
        'product_mapping_override_conflict' => static fn () => $mappingRepository->validateConfiguration(array_replace($configured, [
            'productOverrides' => [['variationId' => 400, 'shopwareId' => $seed[1]['shopwareId']]],
        ])),
    ] as $error => $test) {
        try {
            $test();
            throw new RuntimeException('Invalid mapping set operation was accepted');
        } catch (InvalidArgumentException $exception) {
            expect($error, $exception->getMessage(), 'Invalid mapping set operation is rejected');
        }
    }

    $detached = $cleanup->execute('domain-test', 'detach', ['expectedStateVersion' => $paused['stateVersion']]);
    expect('detached', $detached['status'], 'Detach changes the lifecycle state');
    expect(true, $lifecycle->blocksWrites('domain-test'), 'Detached connection blocks late writes');
    expect(false, $lifecycle->blocksWrites('other-connection'), 'Another connection remains writable');
    expect(2, count($database->rows(SetupDraft::class)), 'Detach keeps the drafts');
    $plan = $cleanup->execute('domain-test', 'plan', [
        'groups' => ['runHistory', 'configuration'], 'expectedStateVersion' => $detached['stateVersion'],
    ])['plan'];
    expect(['drafts' => 1, 'automation' => 0, 'legacyOrderReferences' => 1, 'legacySettingsJob' => 0, 'legacyProductJob' => 0, 'legacyOrderJob' => 0, 'productMappingSets' => 1,
        'productMappingBlocks' => 5, 'runs' => 1], $plan['counts'], 'Preview counts records for the selected connection and groups');
    $incorrect = $cleanup->execute('domain-test', 'purge', ['planId' => $plan['id'], 'confirmConnectionKey' => 'other-connection']);
    expect('cleanup_confirmation_required', $incorrect['error'], 'Confirmation is checked against the actual scope');
    expect(2, count($database->rows(SetupDraft::class)), 'Wrong confirmation performs no deletion');

    $database->failNextDelete = SyncRun::class;
    $confirmation = ['planId' => $plan['id'], 'confirmConnectionKey' => 'domain-test'];
    $partial = $cleanup->execute('domain-test', 'purge', $confirmation);
    expect('partial', $partial['plan']['status'], 'Failure records a resumable partial cleanup');
    expect('runs', $partial['plan']['failedDataset'], 'The failed data group is visible');
    expect('cleanup_already_started', $cleanup->execute('domain-test', 'restore', ['expectedStateVersion' => $detached['stateVersion']])['error'],
        'An incomplete destructive operation cannot be restored');
    $complete = $cleanup->execute('domain-test', 'purge', $confirmation);
    expect('complete', $complete['plan']['status'], 'Retry finishes the saved selection');
    expect('purged', $complete['status'], 'Deleting configuration leaves the connection retired');
    expect(null, $repo->status('domain-test')['revision'], 'The tombstone holds no current configuration');
    expect($complete, $cleanup->execute('domain-test', 'purge', $confirmation), 'A repeated successful request is idempotent');
    expect([$other->revision], array_keys($database->rows(SetupDraft::class)), 'Other connection drafts survive');
    expect([$other->revision], array_keys($database->rows(SyncRun::class)), 'Other connection history survives');
    expect([], $database->rows(LegacyOrderReference::class), 'Configuration cleanup removes the historical connector receipt');
    expect([], $database->rows(ProductMappingSet::class), 'Configuration cleanup removes sealed product mappings');
    expect([], $database->rows(ProductMappingBlock::class), 'Configuration cleanup removes staged and sealed mapping blocks');
    expect('draft_only', $cleanup->status('other-connection')['status'], 'A saved draft can be found before it has ever been released');
    $draftOnlyDetached = $cleanup->execute('other-connection', 'detach', ['expectedStateVersion' => null]);
    expect('detached', $draftOnlyDetached['status'], 'A never-released scope can be detached directly');
    $draftOnlyRestored = $cleanup->execute('other-connection', 'restore', ['expectedStateVersion' => $draftOnlyDetached['stateVersion']]);
    expect('draft_only', $draftOnlyRestored['status'], 'Restoring a draft-only scope does not release it');
    expect('active', $repo->change('other-connection', 'active', $other, $draftOnlyRestored['stateVersion'])['status'],
        'The first release remains available after restoring a draft-only scope');
    $runs = new RunRepository($database, $lifecycle);
    $installation = str_repeat('a', 32);
    $fingerprint = str_repeat('b', 64);
    $full = ['installationId' => $installation, 'catalogueFingerprint' => $fingerprint, 'updatedSince' => null];
    $record = static function (SetupDraft $revision, int $started, int $finished, string $status, array $window) use ($runs): void {
        $runs->save($revision, ['startedAt' => $started, 'finishedAt' => $finished, 'status' => $status, 'catalogueSync' => $window]);
    };
    $clock = 200000;
    expect(null, $runs->catalogueCheckpoint($other, $installation, $fingerprint, $clock)['updatedSince'],
        'The first product export has no lower bound');
    $record($other, $clock - 7200, $clock - 7100, 'completed', $full);
    $delta = array_replace($full, ['updatedSince' => $clock - 7320]);
    $record($other, $clock - 680, $clock - 670, 'no_work', $delta);
    $record($other, $clock - 900, $clock - 400, 'completed', $delta);
    foreach (['failed', 'partial', 'interrupted'] as $index => $status) {
        $record($other, $clock - 300 + $index, $clock - 290 + $index, $status, $delta);
    }
    $alternate = clone $other;
    $alternate->revision = str_repeat('c', 64);
    $record($alternate, $clock - 60, $clock - 48, 'completed', $full);
    $record($other, $clock - 60, $clock - 48, 'completed', array_replace($full, ['installationId' => str_repeat('d', 32)]));
    for ($index = 1; $index <= 25; ++$index) {
        $record($other, $clock - $index, $clock, 'completed', array_replace($full, ['catalogueFingerprint' => str_repeat('e', 64)]));
    }
    $checkpoint = $runs->catalogueCheckpoint($other, $installation, $fingerprint, $clock);
    expect($clock - 7200, $checkpoint['lastFullStartedAt'], 'The checkpoint uses the full export of the same revision, catalogue and shop');
    expect($clock - 680, $checkpoint['lastSuccessfulStartedAt'], 'An empty successful run advances the checkpoint by start time');
    expect($clock - 800, $checkpoint['updatedSince'], 'A two-minute overlap includes changes made while the export was starting');
    expect(null, $runs->catalogueCheckpoint($other, $installation, $fingerprint, $clock + 86400 - 7200)['updatedSince'],
        'An expired full export requires a new baseline even after a recent incremental run');

    $mappingKey = 'mapping-removal-test';
    $store = static function (string $sort, array $rows) use ($mappingRepository, $mappingKey): array {
        return array_map(static fn (array $block): string => $mappingRepository->storeBlock($mappingKey, $sort, $block)['blockId'],
            array_chunk($rows, ProductMappingRepository::BLOCK_SIZE));
    };
    $list = $mappingRepository->seal($mappingKey, $store('variationId', $seed),
        $store('shopwareId', array_values(array_filter($seed, static fn (array $row): bool => $row['shopwareId'] !== null))));
    $drafts = new DraftRepository($database, $lifecycle);
    $configuration = SetupConfiguration::normalize([
        'connectionKey' => $mappingKey, 'label' => 'Mapping removal test', 'transport' => 'lanRelay', 'plentyClientId' => 1,
        'productMappingSetId' => $list['setId'], 'productOverrides' => [
            ['variationId' => 400, 'shopwareId' => null],
            ['variationId' => 1000, 'shopwareId' => str_repeat('f', 32)],
        ],
    ]);
    $base = $drafts->save($configuration);
    $release = $repo->change($mappingKey, 'active', $base, null);
    expect('active', $release['status'], 'A mapping set can be used by a released draft');
    $removal = new ProductMappingRemoval($mappingRepository, $drafts);
    $selection = ['variationIds' => [1000, 401, 400, 399, 1]];
    $reviewed = $removal->preview($base->revision, $base->configuration, $selection);
    expect([
        $seed[0], $seed[398], ['variationId' => 400, 'shopwareId' => null],
        $seed[400], ['variationId' => 1000, 'shopwareId' => str_repeat('f', 32)],
    ], $reviewed['entries'], 'Preview includes the effective, sorted mapping, even if it is an individual override');
    expect(1, count($database->rows(ProductMappingSet::class)), 'Preview does not create a mapping set');
    expect($reviewed, $removal->preview($base->revision, $base->configuration, ['variationIds' => [1, 399, 400, 401, 1000]]),
        'Preview identity is independent of order');
    try {
        $removal->apply($base->revision, $base->configuration, ['variationIds' => [1], 'removalId' => $reviewed['removalId']]);
        throw new RuntimeException('An unrelated confirmation was accepted');
    } catch (RuntimeException $exception) {
        expect('product_mapping_removal_stale', $exception->getMessage(), 'Confirmation is bound to the exact selection');
    }
    $confirmed = $selection + ['removalId' => $reviewed['removalId']];
    $result = $removal->apply($base->revision, $base->configuration, $confirmed);
    $next = $result['draft']['configuration'];
    expect([1, 399, 400, 401, 1000], $result['removedVariationIds'], 'Only the reviewed mappings were removed');
    expect(false, isset($next['productOverrides']), 'The matching individual overrides were removed too');
    expect(397, $mappingRepository->page($mappingKey, $next['productMappingSetId'], 1)['count'], 'The new set has the remaining records');
    expect([], $mappingRepository->lookup($mappingKey, $next['productMappingSetId'], 'shopwareId', [$seed[400]['shopwareId']]),
        'Removal also updates the reverse search');
    expect([$seed[400]], $mappingRepository->lookup($mappingKey, $list['setId'], 'shopwareId', [$seed[400]['shopwareId']]),
        'The original set still supports rollback');
    expect([2 => $seed[1]['shopwareId']], $mappingRepository->resolve($next, [1, 2, 399, 400, 401, 1000]),
        'Only the selected variations return to default mapping resolution');
    expect($release, $repo->status($mappingKey), 'Removal does not release a draft');
    expect($result, $removal->apply($base->revision, $base->configuration, $confirmed), 'Repeating removal yields the same new draft');
    $copyRow = ['variationId' => 1, 'shopwareId' => str_repeat('a', 32)];
    $copies = $mappingRepository->seal($mappingKey, $store('variationId', [$copyRow]), $store('shopwareId', [$copyRow]));
    $paired = $configuration + ['exportMainVariationCopies' => true, 'productCopyMappingSetId' => $copies['setId']];
    $mappingRepository->validateConfiguration($paired);
    try {
        $mappingRepository->validateConfiguration(array_replace($paired, ['productOverrides' => [['variationId' => 1, 'shopwareId' => null]]]));
        throw new RuntimeException('An excluded parent kept a copy mapping');
    } catch (InvalidArgumentException $exception) {
        expect('product_copy_mapping_conflict', $exception->getMessage(), 'An explicit exclusion overrides the sealed parent mapping');
    }
    $pairedDraft = $drafts->save($paired);
    $pairReview = $removal->preview($pairedDraft->revision, $paired, ['variationIds' => [1]]);
    expect([$seed[0] + ['shopwareCopyId' => $copyRow['shopwareId']]], $pairReview['entries'], 'Preview includes both mappings');
    $copySelection = ['variationIds' => [1], 'role' => 'copy'];
    $copyReview = $removal->preview($pairedDraft->revision, $paired, $copySelection);
    expect('copy', $copyReview['role'], 'The removal scope identifies the copy index');
    expect($pairReview['entries'], $copyReview['entries'], 'Copy removal also shows the preserved parent');
    try {
        $removal->apply($pairedDraft->revision, $paired, $copySelection + ['removalId' => $pairReview['removalId']]);
        throw new RuntimeException('A confirmation for both mappings was accepted for the copy');
    } catch (RuntimeException $exception) {
        expect('product_mapping_removal_stale', $exception->getMessage(), 'Changing the scope invalidates the confirmation');
    }
    $onlyCopy = $removal->apply($pairedDraft->revision, $paired, $copySelection + ['removalId' => $copyReview['removalId']]);
    $afterCopy = $onlyCopy['draft']['configuration'];
    expect('copy', $onlyCopy['role'], 'The saved draft reports the confirmed copy scope');
    expect($paired['productMappingSetId'], $afterCopy['productMappingSetId'], 'Removing a copy keeps the parent index');
    expect($paired['productOverrides'], $afterCopy['productOverrides'], 'Removing a copy keeps individual product mappings');
    expect([], $mappingRepository->resolveCopies($afterCopy, [1]), 'The final removed copy clears only the copy set');
    expect([1 => $seed[0]['shopwareId']], array_intersect_key($mappingRepository->resolve($afterCopy, [1]), [1 => true]),
        'The parent still resolves to its original target');
    try {
        $removal->preview($pairedDraft->revision, $paired, ['variationIds' => [2], 'role' => 'copy']);
        throw new RuntimeException('A parent without a copy was selected for copy removal');
    } catch (InvalidArgumentException $exception) {
        expect('product_mapping_removal_selection_missing', $exception->getMessage(), 'Copy removal only accepts existing copies');
    }
    $pairResult = $removal->apply($pairedDraft->revision, $paired, ['variationIds' => [1], 'removalId' => $pairReview['removalId']]);
    $afterPair = $pairResult['draft']['configuration'];
    expect([], $mappingRepository->resolveCopies($afterPair, [1]), 'Removing the last pair also clears the copy set');
    expect(false, array_key_exists(1, $mappingRepository->resolve($afterPair, [1])), 'The parent is removed from the draft too');
    expect(true, $afterPair['exportMainVariationCopies'], 'The export rule remains available after removing a stored pair');
    expect([$copyRow], $mappingRepository->lookup($mappingKey, $copies['setId'], 'variationId', [1]), 'The original copy remains available for rollback');

    $copyEdit = new ProductCopyMappingEdit($mappingRepository, $drafts);
    $updatedTarget = str_repeat('b', 32);
    $updatedCopy = ['variationId' => 1, 'shopwareId' => $updatedTarget];
    $editPlan = $copyEdit->preview($pairedDraft->revision, $paired, $updatedCopy);
    expect($seed[0]['shopwareId'], $editPlan['parentShopwareId'], 'Copy edit shows the sealed parent assignment');
    expect($copyRow['shopwareId'], $editPlan['previousShopwareId'], 'Copy edit shows the target from the base revision');
    try {
        $copyEdit->apply($pairedDraft->revision, $paired, ['variationId' => 1, 'shopwareId' => str_repeat('c', 32), 'editId' => $editPlan['editId']]);
        throw new RuntimeException('An unrelated target was accepted');
    } catch (RuntimeException $exception) {
        expect('product_copy_mapping_edit_stale', $exception->getMessage(), 'Changing the target invalidates the preview');
    }
    $copyResult = $copyEdit->apply($pairedDraft->revision, $paired, $updatedCopy + ['editId' => $editPlan['editId']]);
    $afterEdit = $copyResult['draft']['configuration'];
    $copySet = $afterEdit['productCopyMappingSetId'];
    expect($paired['productMappingSetId'], $afterEdit['productMappingSetId'], 'Copy edit preserves the parent set');
    expect([$updatedCopy], $mappingRepository->lookup($mappingKey, $copySet, 'shopwareId', [$updatedTarget]), 'The new target resolves in the reverse index');
    expect([], $mappingRepository->lookup($mappingKey, $copySet, 'shopwareId', [$copyRow['shopwareId']]), 'The reverse index drops the old target');
    expect([$copyRow], $mappingRepository->lookup($mappingKey, $copies['setId'], 'shopwareId', [$copyRow['shopwareId']]),
        'The original set remains available for an existing revision');
    expect($copyResult, $copyEdit->apply($pairedDraft->revision, $paired, $updatedCopy + ['editId' => $editPlan['editId']]), 'A repeated edit returns the same saved draft');
    expect($release, $repo->status($mappingKey), 'Copy edits do not release changes');
    foreach ([
        [['variationId' => 2, 'shopwareId' => $updatedTarget], 'product_copy_mapping_target_conflict'],
        [['variationId' => 2, 'shopwareId' => $seed[0]['shopwareId']], 'product_copy_mapping_target_conflict'],
        [['variationId' => 400, 'shopwareId' => str_repeat('c', 32)], 'product_copy_mapping_parent_required'],
    ] as [$badEdit, $expectedError]) {
        try {
            $copyEdit->preview($copyResult['draft']['revision'], $afterEdit, $badEdit);
            throw new RuntimeException('A conflicting copy target was accepted');
        } catch (InvalidArgumentException $exception) {
            expect($expectedError, $exception->getMessage(), 'Copy edit checks the effective parent and both target indexes');
        }
    }
    $firstCopy = $mappingRepository->withCopyTarget($afterCopy, 1, $updatedTarget);
    expect([$updatedCopy], $mappingRepository->page($mappingKey, $firstCopy, 1)['entries'], 'Add the first explicit copy to a draft');

    // Two full blocks followed by 248 singleton blocks exercise overflow in both directions at the page limit.
    $copyIdentity = static fn (int $id): string => '3' . str_pad(dechex($id), 31, '0', STR_PAD_LEFT);
    $packedRows = array_map(static fn (int $id): array => ['variationId' => $id, 'shopwareId' => $copyIdentity(2 * $id)], range(1, 648));
    $packedBlocks = [array_slice($packedRows, 0, 200), array_slice($packedRows, 200, 200), ...array_chunk(array_slice($packedRows, 400), 1)];
    $stagePacked = static fn (string $sort): array => array_map(static fn (array $block): string =>
        $mappingRepository->storeBlock($mappingKey, $sort, $block)['blockId'], $packedBlocks);
    $packed = $mappingRepository->seal($mappingKey, $stagePacked('variationId'), $stagePacked('shopwareId'));
    $packedConfig = array_replace($paired, ['productCopyMappingSetId' => $packed['setId']]);
    expect(250, $packed['pages'], 'Fixture reaches the limit on both indexes');
    foreach ([[401, $copyIdentity(1)], [1, $copyIdentity(501)]] as [$variation, $target]) {
        $packedEdited = $mappingRepository->withCopyTarget($packedConfig, $variation, $target);
        expect(648, $mappingRepository->page($mappingKey, $packedEdited, 1)['count'], 'An edit at capacity retains every row');
        expect([['variationId' => $variation, 'shopwareId' => $target]], $mappingRepository->lookup($mappingKey, $packedEdited, 'shopwareId', [$target]),
            'The new target resolves after shifting adjacent blocks');
        expect([], $mappingRepository->lookup($mappingKey, $packedEdited, 'shopwareId', [$copyIdentity(2 * $variation)]),
            'The overwritten target is absent after shifting');
        expect([$packedRows[249]], $mappingRepository->lookup($mappingKey, $packedEdited, 'shopwareId', [$copyIdentity(500)]),
            'Unrelated rows still resolve across the affected blocks');
    }

    $last = $mappingRepository->seal($mappingKey, $store('variationId', [['variationId' => 92, 'shopwareId' => null]]), []);
    expect(null, $mappingRepository->withoutVariations($mappingKey, $last['setId'], [92]), 'Removing the last row clears the set reference');

    $queue = new ImageQueueRepository($database, $lifecycle);
    $queueDraft = $drafts->save(['connectionKey' => 'image-queue-test', 'plentyClientId' => 1, 'transport' => 'lanRelay', 'shopwareUrl' => null,
        'jobs' => ['images' => true]]);
    $queueKey = $queueDraft->connectionKey;
    $queueState = $repo->change($queueKey, 'active', $queueDraft, null);
    $observed = (string) time() . '100:' . str_repeat('a', 16);
    $product = ['variationId' => 10, 'productId' => str_repeat('a', 32), 'productNumber' => 'SKU-10', 'observed' => $observed,
        'entries' => [['imageId' => 7, 'state' => 'waiting_for_product'], ['imageId' => 9, 'state' => 'failed', 'error' => 'image_origin_not_allowed']]];
    $batch = fn (array $row) => ImageQueueInput::batch(['stateVersion' => $queueState['stateVersion'], 'products' => [$row]], time());
    expect(1, $queue->observe($queueDraft, $batch($product))['accepted'], 'Released image observations are accepted');
    expect([$product['entries'][1]], $queue->list($queueKey, 1, 10, 'failed')['products'][0]['entries'], 'Filter a product to failed images');
    expect(0, $queue->list($queueKey, 1, 11, null)['total'], 'Filter images by variation');
    expect(0, $queue->list('different-image-queue', 1, null, null)['total'], 'The projection is scoped to the connection');
    expect(['error' => 'image_queue_revision_changed'], $queue->observe($queueDraft, array_replace($batch($product), ['stateVersion' => str_repeat('0', 64)])),
        'An observation from a stale release is rejected');

    $retries = new RetryRepository($database, $cache, $repo, $drafts, new IssueRepository($database, $cache, $lifecycle));
    $requestKey = str_repeat('f', 32);
    $retry = $retries->enqueueImages($queueKey, $requestKey, $queueDraft->revision, [10], $queue);
    expect('images', $retry['job'], 'Selected variations reuse the image-only job');
    expect([], $retry['issueIds'], 'The image queue does not require an open catalogue issue');
    expect('queued', $queue->list($queueKey, 1, null, null)['products'][0]['retryStatus'], 'The UI can distinguish a queued retry');
    expect($retry, $retries->enqueueImages($queueKey, $requestKey, $queueDraft->revision, [10], $queue), 'Repeating a request returns the same image job');
    $new = array_replace($product, ['observed' => (string) time() . '200:' . str_repeat('b', 16), 'entries' => []]);
    $queue->observe($queueDraft, $batch($new));
    $queue->observe($queueDraft, $batch($product));
    expect(0, $queue->list($queueKey, 1, null, null)['total'], 'An older observation cannot restore cleared image entries');
    expect(['error' => 'image_queue_targets_unavailable'], $retries->enqueueImages($queueKey, str_repeat('e', 32), $queueDraft->revision, [10], $queue),
        'A retry cannot target a variant with no pending work');
    $nextDraft = $drafts->save($queueDraft->configuration + ['label' => 'New revision']);
    $repo->change($queueKey, 'active', $nextDraft, $queueState['stateVersion']);
    expect(null, $queue->list($queueKey, 1, null, null)['observedAt'], 'A changed active revision does not show old observations');
    expect(1, $database->query(ImageQueueProduct::class)->where('connectionKey', '=', $queueKey)->getCountForPagination(),
        'Completed observations keep a small marker until cleanup');

    $migrationKey = 'legacy-settings-test';
    $migrationDraft = $drafts->save(SetupConfiguration::normalize(['connectionKey' => $migrationKey, 'label' => 'Draft migration',
        'plentyClientId' => 123, 'transport' => 'lanRelay']));
    $migration = new LegacySettingsJobRepository($database, $drafts, $lifecycle);
    $scan = ['kind' => 'manufacturer', 'after' => '8' . str_repeat('0', 30) . '1'];
    $previewRequest = ['requestKey' => str_repeat('a', 32), 'expectedJobId' => null, 'revision' => $migrationDraft->revision,
        'legacyConnectionId' => 12, 'scan' => $scan];
    expect(['error' => 'draft_not_found'], $migration->execute('unrelated-key', 'preview', $previewRequest), 'Only the named connection can use a draft');
    $previewJob = $migration->execute($migrationKey, 'preview', $previewRequest)['job'];
    expect('queued', $previewJob['status'], 'A migration preview can be requested for an inactive draft');
    expect($scan, $previewJob['scan'], 'The native reference scan is pinned to the job');
    expect($previewJob, $migration->execute($migrationKey, 'preview', $previewRequest)['job'], 'Repeating a preview request is safe');
    $firstWorker = str_repeat('b', 32);
    $secondWorker = str_repeat('c', 32);
    $migration->execute($migrationKey, 'claim', ['workerKey' => $firstWorker]);
    expect(null, $migration->execute($migrationKey, 'claim', ['workerKey' => $secondWorker])['job'], 'Only the active relay can claim the job');
    expect('cleanup_work_still_running', $cleanup->execute($migrationKey, 'detach', ['expectedStateVersion' => null])['error'],
        'A draft-only connection cannot be detached during the relay review');
    $database->rows(LegacySettingsJob::class)[$migrationKey]->leaseUntil = time() - 1;
    expect('running', $migration->execute($migrationKey, 'claim', ['workerKey' => $secondWorker])['job']['status'], 'An expired lease can be claimed again');
    $match = str_repeat('d', 64);
    $blocked = str_repeat('e', 64);
    $review = ['reviewId' => str_repeat('f', 64), 'connectionKey' => $migrationKey, 'baseRevision' => $migrationDraft->revision,
        'installationId' => str_repeat('a', 32), 'legacyConnectionId' => 12, 'manualReview' => ['catalogue'],
        'shopwareReferences' => $scan + ['nextCursor' => null], 'records' => [
            ['id' => $match, 'kind' => 'option', 'option' => 'activateMainWithActiveVariants', 'enabled' => true, 'status' => 'matched'],
            ['id' => $blocked, 'kind' => 'tax', 'plentyId' => '0', 'shopwareId' => str_repeat('b', 32), 'status' => 'shopware_reference_missing'],
            ['id' => str_repeat('e', 63) . '1', 'kind' => 'priceContext', 'priority' => 1, 'plentyId' => '8.02',
                'shopwareId' => str_repeat('c', 32), 'channelRecordId' => null, 'context' => null, 'status' => 'legacy_price_channel_unverified'],
            ['id' => str_repeat('a', 64), 'kind' => 'manufacturer', 'plentyId' => '3', 'shopwareId' => '8' . str_repeat('0', 30) . '3',
                'shopwareLabel' => 'Bestehender Hersteller & Co', 'status' => 'matched'],
        ]];
    $finish = ['jobId' => $previewJob['id'], 'workerKey' => $secondWorker, 'report' => $review];
    expect('legacy_settings_lease_changed', $migration->execute($migrationKey, 'finish', array_replace($finish, ['workerKey' => $firstWorker]))['error'],
        'A relay with an expired lease cannot publish a review');
    expect('reviewed', $migration->execute($migrationKey, 'finish', $finish)['job']['status'], 'The native review is stored against the same base draft');
    $selection = ['requestKey' => str_repeat('d', 32), 'expectedJobId' => $previewJob['id'], 'reviewId' => $review['reviewId'], 'ids' => [$blocked]];
    expect('legacy_settings_selection_unverified', $migration->execute($migrationKey, 'apply', $selection)['error'], 'Blocked records cannot be applied');
    $selection['ids'] = [$match];
    $applyJob = $migration->execute($migrationKey, 'apply', $selection)['job'];
    expect('queued', $applyJob['status'], 'Verified rows can be queued for rechecking');
    $migration->execute($migrationKey, 'claim', ['workerKey' => $firstWorker]);
    $targetDraft = $drafts->save(array_replace($migrationDraft->configuration, ['activateMainWithActiveVariants' => true]));
    $applyResult = ['jobId' => $applyJob['id'], 'workerKey' => $firstWorker, 'draftRevision' => $targetDraft->revision, 'reviewId' => $review['reviewId']];
    $savedJob = $migration->execute($migrationKey, 'finish', $applyResult)['job'];
    expect($targetDraft->revision, $savedJob['draftRevision'], 'Only a stored draft can be returned as the migration result');
    expect($savedJob, $migration->execute($migrationKey, 'finish', $applyResult)['job'], 'The worker can safely repeat completion');
    expect('unconfigured', $repo->status($migrationKey)['status'], 'Legacy settings review does not release a draft');
    $retired = $cleanup->execute($migrationKey, 'detach', ['expectedStateVersion' => null]);
    $migrationPurge = $cleanup->execute($migrationKey, 'plan', ['groups' => ['configuration'], 'expectedStateVersion' => $retired['stateVersion']]);
    expect(1, $migrationPurge['plan']['counts']['legacySettingsJob'], 'Cleanup counts the reviewed settings job');
    $cleanup->execute($migrationKey, 'purge', ['planId' => $migrationPurge['plan']['id'], 'confirmConnectionKey' => $migrationKey]);
    expect(null, $migration->show($migrationKey)['job'], 'Cleanup removes the migration review');

    $productKey = 'legacy-product-test';
    $productDraft = $drafts->save(SetupConfiguration::normalize(['connectionKey' => $productKey, 'label' => 'Product migration',
        'plentyClientId' => 123, 'transport' => 'lanRelay']));
    $products = new LegacyProductJobRepository($database, $drafts, $lifecycle);
    $productPreview = ['requestKey' => str_repeat('2', 32), 'expectedJobId' => null, 'revision' => $productDraft->revision,
        'selection' => ['legacyMarketId' => 102.01, 'legacyAccountId' => 0, 'includeEncodedProductIds' => true,
            'items' => [['variationId' => 12, 'itemId' => 13, 'productNumber' => 'ALT-12']]]];
    expect('draft_not_found', $products->execute('other-connection', 'preview', $productPreview)['error'],
        'A product review cannot select another connection’s draft');
    $productJob = $products->execute($productKey, 'preview', $productPreview)['job'];
    expect($productJob, $products->execute($productKey, 'preview', $productPreview)['job'], 'Product preview retries retain the original selection');
    $products->execute($productKey, 'claim', ['workerKey' => $firstWorker]);
    $productLease = ['jobId' => $productJob['id'], 'workerKey' => $firstWorker];
    expect('running', $products->execute($productKey, 'renew', $productLease)['job']['status'], 'A product worker can renew its live lease');
    expect('cleanup_work_still_running', $cleanup->execute($productKey, 'detach', ['expectedStateVersion' => null])['error'],
        'Cleanup cannot detach the connection during product review');
    $database->rows(LegacyProductJob::class)[$productKey]->leaseUntil = time() - 1;
    expect('legacy_product_lease_changed', $products->execute($productKey, 'renew', $productLease)['error'], 'An expired worker cannot resume writes');
    $products->execute($productKey, 'claim', ['workerKey' => $secondWorker]);
    $productReport = ['reviewId' => str_repeat('e', 64), 'connectionKey' => $productKey, 'revision' => $productDraft->revision, 'rows' => [
        ['kind' => 'variationIds', 'id' => 12, 'status' => 'matched', 'shopwareId' => str_repeat('b', 32), 'source' => 'ALT-12'],
        ['kind' => 'copyVariationIds', 'id' => 12, 'status' => 'no_legacy_main_copy'],
    ]];
    expect('reviewed', $products->execute($productKey, 'finish', ['jobId' => $productJob['id'], 'workerKey' => $secondWorker,
        'report' => $productReport])['job']['status'], 'The replacement worker stores the review against its base draft');
    $productApply = ['requestKey' => str_repeat('3', 32), 'expectedJobId' => $productJob['id'], 'reviewId' => $productReport['reviewId']];
    expect('legacy_product_review_selection_unverified', $products->execute($productKey, 'apply', $productApply + ['copyVariationIds' => [12]])['error'],
        'Rows blocked for this kind cannot be applied');
    $productApply += ['variationIds' => [12]];
    $applyProductJob = $products->execute($productKey, 'apply', $productApply)['job'];
    expect(true, $applyProductJob['review']['saveAsMappingSet'], 'Queued product migration defaults to a sealed mapping list');
    expect($applyProductJob, $products->execute($productKey, 'apply', $productApply)['job'], 'Applying the same reviewed selection is idempotent');
    $products->execute($productKey, 'claim', ['workerKey' => $firstWorker]);
    $productResult = ['jobId' => $applyProductJob['id'], 'workerKey' => $firstWorker, 'reviewId' => $productReport['reviewId']];
    expect('legacy_product_draft_not_confirmed', $products->execute($productKey, 'finish', $productResult + ['draftRevision' => $targetDraft->revision])['error'],
        'The result cannot open a draft in a different connection');
    $newProductDraft = $drafts->save(array_replace($productDraft->configuration, ['productOverrides' => [['variationId' => 12, 'shopwareId' => str_repeat('b', 32)]]]));
    expect($newProductDraft->revision, $products->execute($productKey, 'finish', $productResult + ['draftRevision' => $newProductDraft->revision])['job']['draftRevision'],
        'Only the confirmed new product draft is opened');
    expect('unconfigured', $repo->status($productKey)['status'], 'Product review does not release a draft');
    $retiredProduct = $cleanup->execute($productKey, 'detach', ['expectedStateVersion' => null]);
    $purgeProduct = $cleanup->execute($productKey, 'plan', ['groups' => ['configuration'], 'expectedStateVersion' => $retiredProduct['stateVersion']]);
    expect(1, $purgeProduct['plan']['counts']['legacyProductJob'], 'Cleanup includes the product review');
    $cleanup->execute($productKey, 'purge', ['planId' => $purgeProduct['plan']['id'], 'confirmConnectionKey' => $productKey]);
    expect(null, $products->show($productKey)['job'], 'Cleanup removes the product review');

    $ordersKey = 'legacy-order-job-test';
    $ordersDraft = $drafts->save(SetupConfiguration::normalize([
        'connectionKey' => $ordersKey, 'label' => 'Order review', 'plentyClientId' => 123, 'transport' => 'lanRelay',
        'channelAssignments' => [['shopwareSalesChannelId' => $receipt['salesChannelId'], 'plentyReferrerId' => 7.25]],
    ]));
    $activeOrderState = $repo->change($ordersKey, 'active', $ordersDraft, null);
    $boundOrderState = $lifecycle->find($ordersKey);
    $boundOrderState->targetIdentity = $receipt['installationId'];
    $database->save($boundOrderState);
    $orderJobs = new LegacyOrderJobRepository($database, $drafts, $lifecycle, $repo);
    $goodOrder = str_repeat('5', 32);
    $blockedOrder = str_repeat('6', 32);
    $secondOrder = str_repeat('7', 32);
    $orderPreview = ['requestKey' => str_repeat('4', 32), 'expectedJobId' => null, 'stateVersion' => $activeOrderState['stateVersion'],
        'salesChannelId' => $receipt['salesChannelId'], 'orderIds' => [$goodOrder, $blockedOrder, $secondOrder]];
    $orderReport = [
        ['orderId' => $goodOrder, 'status' => 'verified', 'orderNumber' => 'SHOP-41', 'plentyOrderId' => 41, 'currency' => 'EUR', 'grossMinor' => 1482],
        ['orderId' => $blockedOrder, 'status' => 'blocked', 'issue' => 'order_legacy_receipt_conflict'],
        ['orderId' => $secondOrder, 'status' => 'already_referenced', 'orderNumber' => 'SHOP-42', 'plentyOrderId' => 42, 'currency' => 'EUR', 'grossMinor' => 499],
    ];
    $orderPreviewJob = $orderJobs->execute($ordersKey, 'preview', $orderPreview)['job'];
    expect($orderPreviewJob, $orderJobs->execute($ordersKey, 'preview', $orderPreview)['job'], 'Repeating the order review command keeps its job');
    $orderJobs->execute($ordersKey, 'claim', ['workerKey' => $firstWorker]);
    $orderFinish = ['jobId' => $orderPreviewJob['id'], 'workerKey' => $firstWorker, 'entries' => $orderReport];
    expect('reviewed', $orderJobs->execute($ordersKey, 'finish', $orderFinish)['job']['status'], 'An active connection accepts a read-only order review');
    $orderApply = ['requestKey' => str_repeat('8', 32), 'expectedJobId' => $orderPreviewJob['id'], 'orderIds' => [$goodOrder, $secondOrder]];
    expect('order_legacy_pause_required', $orderJobs->execute($ordersKey, 'apply', $orderApply)['error'], 'Approval requires a paused connection');
    $pausedOrderState = $repo->change($ordersKey, 'paused', null, $activeOrderState['stateVersion']);
    expect('order_legacy_pause_required', $orderJobs->execute($ordersKey, 'apply', $orderApply)['error'], 'Pausing requires a fresh review');
    $orderPreview = array_replace($orderPreview, ['requestKey' => str_repeat('9', 32), 'stateVersion' => $pausedOrderState['stateVersion'],
        'expectedJobId' => $orderPreviewJob['id']]);
    $orderPreviewJob = $orderJobs->execute($ordersKey, 'preview', $orderPreview)['job'];
    $orderJobs->execute($ordersKey, 'claim', ['workerKey' => $firstWorker]);
    $orderJobs->execute($ordersKey, 'finish', array_replace($orderFinish, ['jobId' => $orderPreviewJob['id']]));
    $orderApply['expectedJobId'] = $orderPreviewJob['id'];
    expect('order_legacy_selection_unverified', $orderJobs->execute($ordersKey, 'apply', array_replace($orderApply, ['orderIds' => [$blockedOrder]]))['error'],
        'The order queue rejects blocked rows');
    $orderApplyJob = $orderJobs->execute($ordersKey, 'apply', $orderApply)['job'];
    $orderJobs->execute($ordersKey, 'claim', ['workerKey' => $firstWorker]);
    $orderLease = ['jobId' => $orderApplyJob['id'], 'workerKey' => $firstWorker];
    expect('running', $orderJobs->execute($ordersKey, 'renew', $orderLease)['job']['status'], 'The paused order adoption lease can be renewed');
    expect('cleanup_work_still_running', $cleanup->execute($ordersKey, 'detach', ['expectedStateVersion' => $pausedOrderState['stateVersion']])['error'],
        'Cleanup holds the connection while references are being written');
    $part = [array_replace($orderReport[0], ['status' => 'migrated']), ['orderId' => $secondOrder, 'status' => 'blocked', 'issue' => 'plenty_http_502']];
    expect('partial', $orderJobs->execute($ordersKey, 'finish', $orderLease + ['entries' => $part])['job']['status'],
        'A partial order adoption stores individual outcomes');
    $retryOrder = ['requestKey' => str_repeat('a', 32), 'expectedJobId' => $orderApplyJob['id'], 'orderIds' => [$secondOrder]];
    $orderRetryJob = $orderJobs->execute($ordersKey, 'apply', $retryOrder)['job'];
    $orderJobs->execute($ordersKey, 'claim', ['workerKey' => $secondWorker]);
    $completeOrder = $orderJobs->execute($ordersKey, 'finish', ['jobId' => $orderRetryJob['id'], 'workerKey' => $secondWorker,
        'entries' => [array_replace($orderReport[2], ['status' => 'migrated'])]])['job'];
    expect(['migrated', 'migrated'], array_column($completeOrder['result'], 'status'), 'A subset retry preserves previous successful outcomes');
    $retiredOrder = $cleanup->execute($ordersKey, 'detach', ['expectedStateVersion' => $pausedOrderState['stateVersion']]);
    $purgeOrder = $cleanup->execute($ordersKey, 'plan', ['groups' => ['configuration'], 'expectedStateVersion' => $retiredOrder['stateVersion']]);
    expect(1, $purgeOrder['plan']['counts']['legacyOrderJob'], 'Cleanup includes the old order review');
    $cleanup->execute($ordersKey, 'purge', ['planId' => $purgeOrder['plan']['id'], 'confirmConnectionKey' => $ordersKey]);
    expect(null, $orderJobs->show($ordersKey)['job'], 'Cleanup removes the old order review');

    $newOrderKey = 'legacy-order-bind-test';
    $unboundDraft = $drafts->save(array_replace($ordersDraft->configuration, ['connectionKey' => $newOrderKey]));
    $unbound = $repo->change($newOrderKey, 'active', $unboundDraft, null);
    $unboundPreview = array_replace($orderPreview, ['stateVersion' => $unbound['stateVersion'], 'expectedJobId' => null]);
    expect('order_legacy_pause_required', $orderJobs->execute($newOrderKey, 'preview', $unboundPreview)['error'],
        'Initial installation verification requires a pause');
    $unbound = $repo->change($newOrderKey, 'paused', null, $unbound['stateVersion']);
    $unboundPreview['stateVersion'] = $unbound['stateVersion'];
    $bindingJob = $orderJobs->execute($newOrderKey, 'preview', $unboundPreview)['job'];
    expect('', $bindingJob['scope']['targetIdentity'], 'An initial review starts without installation evidence');
    $orderJobs->execute($newOrderKey, 'claim', ['workerKey' => $firstWorker]);
    $bindingLease = ['jobId' => $bindingJob['id'], 'workerKey' => $firstWorker, 'targetIdentity' => $receipt['installationId']];
    expect('order_legacy_connection_unverified', $orderJobs->execute($newOrderKey, 'finish', $bindingLease + ['entries' => $orderReport])['error'],
        'The first review cannot complete before matching the installation');
    $boundJob = $orderJobs->execute($newOrderKey, 'bind', $bindingLease)['job'];
    $boundStatus = $repo->status($newOrderKey);
    expect($unboundDraft->revision, $boundStatus['revision'], 'Initial binding does not change the draft');
    expect($receipt['installationId'], $boundStatus['targetIdentity'], 'The verified installation is bound to the paused state');
    expect(true, $unbound['stateVersion'] !== $boundStatus['stateVersion'], 'Initial binding advances the connection version');
    expect($boundStatus['stateVersion'], $boundJob['scope']['stateVersion'], 'The current review follows the bound scope');
    expect($boundJob, $orderJobs->execute($newOrderKey, 'preview', $unboundPreview)['job'], 'The initial request remains repeatable after binding');
    expect($boundJob, $orderJobs->execute($newOrderKey, 'bind', $bindingLease)['job'], 'A repeated binding returns the same scope');
    expect('order_legacy_connection_changed', $orderJobs->execute($newOrderKey, 'bind',
        array_replace($bindingLease, ['targetIdentity' => str_repeat('f', 32)]))['error'], 'A different installation cannot replace the original binding');
    echo "Connection cleanup preview, isolation and recovery passed.\n";
}

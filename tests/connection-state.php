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
    }

    class Query
    {
        private array $filters = [];

        public function __construct(private array $rows)
        {
        }

        public function where(string $field, string $operator, $value): self
        {
            $this->filters[$field] = $value;

            return $this;
        }

        public function get(): array
        {
            return array_values(array_filter($this->rows, function (Model $row): bool {
                foreach ($this->filters as $field => $value) {
                    if ($row->{$field} !== $value) {
                        return false;
                    }
                }

                return true;
            }));
        }
    }

    class DataBase
    {
        private array $rows = [];

        public function query(string $class): Query
        {
            return new Query($this->rows[$class] ?? []);
        }

        public function save(Model $model): Model
        {
            $this->rows[get_class($model)][$model->connectionKey] = clone $model;

            return clone $model;
        }
    }
}

namespace {
    use Plenty\Modules\Plugin\DataBase\Contracts\DataBase;
    use Plenty\Plugin\CachingRepository;
    use WebwikingerShopware\Models\SetupDraft;
    use WebwikingerShopware\Setup\ConnectionRepository;
    use WebwikingerShopware\Setup\DraftRepository;

    require __DIR__ . '/../src/Models/ConnectionState.php';
    require __DIR__ . '/../src/Models/SetupDraft.php';
    require __DIR__ . '/../src/Setup/DraftRepository.php';
    require __DIR__ . '/../src/Setup/ConnectionRepository.php';

    function pluginApp(string $class)
    {
        return new $class();
    }

    $database = new DataBase();
    $repo = new ConnectionRepository($database, new DraftRepository($database), new CachingRepository());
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
}

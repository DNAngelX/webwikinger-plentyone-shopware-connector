<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace WebwikingerShopware\Setup;

use Plenty\Modules\Plugin\DataBase\Contracts\DataBase;
use RuntimeException;
use WebwikingerShopware\Models\SetupDraft;

class DraftRepository
{
    private DataBase $database;

    public function __construct(DataBase $database)
    {
        $this->database = $database;
    }

    public function get(string $revision): ?SetupDraft
    {
        $drafts = $this->database->query(SetupDraft::class)->where('revision', '=', $revision)->get();
        $draft = $drafts[0] ?? null;

        return $draft instanceof SetupDraft ? $draft : null;
    }

    public function save(array $configuration): SetupDraft
    {
        $revision = SetupConfiguration::revision($configuration);
        $found = $this->get($revision);
        if ($found !== null) {
            return $found;
        }

        $draft = pluginApp(SetupDraft::class);
        $draft->revision = $revision;
        $draft->connectionKey = $configuration['connectionKey'];
        $draft->configuration = $configuration;
        $saved = $this->database->save($draft);
        if (!$saved instanceof SetupDraft) {
            throw new RuntimeException('Draft save unsuccessful');
        }

        return $saved;
    }

    public function list(string $connectionKey, int $page): array
    {
        $query = $this->database->query(SetupDraft::class);
        if ($connectionKey !== '') {
            $query = $query->where('connectionKey', '=', $connectionKey);
        }
        $rows = $query->orderBy('revision', 'asc')->forPage($page, 25)->get();
        $result = [];
        foreach ($rows as $row) {
            if ($row instanceof SetupDraft) {
                $result[] = ['revision' => $row->revision, 'connectionKey' => $row->connectionKey,
                    'label' => $row->configuration['label'] ?? $row->connectionKey];
            }
        }

        return $result;
    }
}

<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace WebwikingerShopware\Controllers;

use InvalidArgumentException;
use Plenty\Modules\Authorization\Contracts\AuthorizedUserRepositoryContract;
use Plenty\Modules\User\Contracts\UserRepositoryContract;
use Plenty\Plugin\Application;
use Plenty\Plugin\Controller;
use Plenty\Plugin\Http\Request;
use Plenty\Plugin\Http\Response;
use WebwikingerShopware\Catalogue\CatalogueService;
use WebwikingerShopware\Setup\DraftRepository;
use WebwikingerShopware\Setup\SetupConfiguration;

class SetupController extends Controller
{
    private AuthorizedUserRepositoryContract $users;
    private UserRepositoryContract $userRecords;
    private DraftRepository $drafts;

    public function __construct(
        AuthorizedUserRepositoryContract $users,
        UserRepositoryContract $userRecords,
        DraftRepository $drafts
    ) {
        $this->users = $users;
        $this->userRecords = $userRecords;
        $this->drafts = $drafts;
    }

    public function health(Request $request, Response $response)
    {
        if (!$this->isAdministrator()) {
            $user = $this->users->getCurrentAuthorizedUser()->user;
            $attributes = $user?->toArray() ?? [];
            $record = $this->userRecords->getCurrentUser()?->toArray() ?? [];
            return $response->json([
                'error' => 'administrator_required',
                'checks' => [
                    'authorizationHeader' => $request->hasHeader('Authorization'),
                    'identity' => $user !== null,
                    'identityType' => isset($attributes['userType']),
                    'identityClass' => isset($attributes['userClass']),
                    'record' => $record !== [],
                    'recordType' => isset($record['userType']),
                ],
            ], 403);
        }

        return $response->json([
            'plugin' => 'WebwikingerShopware',
            'api' => 'v1',
            'operations' => ['setup.preview', 'setup.draft.list', 'setup.draft.get', 'setup.draft.save', 'catalogue.preview'],
        ]);
    }

    public function preview(Request $request, Response $response)
    {
        if (!$this->isAdministrator()) {
            return $this->forbidden($response);
        }

        try {
            $configuration = SetupConfiguration::normalize($request->all());
        } catch (InvalidArgumentException $exception) {
            return $response->json(['error' => 'invalid_configuration', 'field' => $exception->getMessage()], 422);
        }

        return $response->json($this->report($configuration));
    }

    public function saveDraft(Request $request, Response $response)
    {
        if (!$this->isAdministrator()) {
            return $this->forbidden($response);
        }

        try {
            $configuration = SetupConfiguration::normalize($request->all());
        } catch (InvalidArgumentException $exception) {
            return $response->json(['error' => 'invalid_configuration', 'field' => $exception->getMessage()], 422);
        }

        $draft = $this->drafts->save($configuration);

        return $response->json($this->report($draft->configuration));
    }

    public function draft(string $revision, Response $response)
    {
        if (!$this->isAdministrator()) {
            return $this->forbidden($response);
        }
        $draft = $this->drafts->get($revision);
        if ($draft === null) {
            return $response->json(['error' => 'draft_not_found'], 404);
        }

        return $response->json($this->report($draft->configuration));
    }

    public function listDrafts(Request $request, Response $response)
    {
        if (!$this->isAdministrator()) {
            return $this->forbidden($response);
        }

        $connectionKey = $request->get('connectionKey', '');
        $page = filter_var($request->get('page', 1), FILTER_VALIDATE_INT);
        if (!is_string($connectionKey) || ($connectionKey !== '' && !preg_match('/\A[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}\z/', $connectionKey))
            || $page === false || $page < 1 || $page > 10000) {
            return $response->json(['error' => 'invalid_query'], 422);
        }

        return $response->json([
            'page' => $page,
            'entries' => $this->drafts->list($connectionKey, $page),
        ]);
    }

    public function cataloguePreview(
        string $revision,
        Request $request,
        CatalogueService $catalogues,
        Application $application,
        Response $response
    )
    {
        if (!$this->isAdministrator()) {
            return $this->forbidden($response);
        }
        $draft = $this->drafts->get($revision);
        if ($draft === null) {
            return $response->json(['error' => 'draft_not_found'], 404);
        }
        $currencyId = $request->get('currencyId');
        if ($currencyId !== null && (!is_string($currencyId) || !preg_match('/\A[0-9a-f]{32}\z/', $currencyId))) {
            return $response->json(['error' => 'currency_id_invalid'], 422);
        }
        $sourceKey = $application->getPlentyId() . ':' . $draft->connectionKey;
        try {
            return $response->json($catalogues->preview($draft->configuration, $currencyId, $sourceKey));
        } catch (InvalidArgumentException $exception) {
            return $response->json(['error' => $exception->getMessage()], 422);
        }
    }

    private function report(array $configuration): array
    {
        return [
            'revision' => SetupConfiguration::revision($configuration),
            'state' => 'draft',
            'configuration' => $configuration,
            'warnings' => SetupConfiguration::warnings($configuration),
        ];
    }

    private function isAdministrator(): bool
    {
        $identity = $this->users->getCurrentAuthorizedUser();
        $user = $identity->user;
        $attributes = $user?->toArray() ?? [];
        $type = $attributes['userType'] ?? null;
        if ($type !== null) {
            return $type === 'admin';
        }
        $id = $attributes['userId'] ?? $attributes['id'] ?? $user?->userId;
        $userClass = $attributes['userClass'] ?? $user?->userClass;
        if ((int)$id > 0 && ($userClass === 1 || $userClass === '1')) {
            return true;
        }

        $record = $this->userRecords->getCurrentUser()?->toArray() ?? [];

        return ($record['userType'] ?? null) === 'admin';
    }

    private function forbidden(Response $response)
    {
        return $response->json(['error' => 'administrator_required'], 403);
    }
}

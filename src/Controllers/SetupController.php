<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace WebwikingerShopware\Controllers;

use InvalidArgumentException;
use Plenty\Modules\Catalog\Contracts\TemplateContainerContract;
use Plenty\Plugin\Application;
use Plenty\Plugin\Controller;
use Plenty\Plugin\Http\Request;
use Plenty\Plugin\Http\Response;
use Throwable;
use WebwikingerShopware\Catalogue\CatalogueService;
use WebwikingerShopware\Catalogue\ProductTemplate;
use WebwikingerShopware\Jobs\RunReport;
use WebwikingerShopware\Jobs\RunRepository;
use WebwikingerShopware\Setup\Administrator;
use WebwikingerShopware\Setup\DraftRepository;
use WebwikingerShopware\Setup\ReferenceLookup;
use WebwikingerShopware\Setup\SetupConfiguration;

class SetupController extends Controller
{
    private DraftRepository $drafts;
    private Administrator $administrator;

    public function __construct(DraftRepository $drafts, Administrator $administrator)
    {
        $this->drafts = $drafts;
        $this->administrator = $administrator;
    }

    public function health(Request $request, Response $response)
    {
        $authorization = $this->administrator->status($request);
        if ($authorization !== 'administrator') {
            return $response->json(['error' => 'administrator_required', 'reason' => $authorization], 403);
        }

        return $response->json([
            'plugin' => 'WebwikingerShopware',
            'api' => 'v1',
            'operations' => ['setup.preview', 'setup.draft.list', 'setup.draft.get', 'setup.draft.save',
                'catalogue.template', 'catalogue.preview', 'run.report', 'run.list', 'reference.list'],
        ]);
    }

    public function catalogueTemplate(Request $request, Response $response, TemplateContainerContract $container)
    {
        if (!$this->administrator->allows($request)) {
            return $this->forbidden($response);
        }
        $template = ProductTemplate::register($container);

        return $response->json([
            'id' => $template->getIdentifier(),
            'type' => $template->getType(),
            'name' => $template->getName(),
        ]);
    }

    public function referenceData(string $kind, Request $request, Response $response, ReferenceLookup $lookup)
    {
        if (!$this->administrator->allows($request)) {
            return $this->forbidden($response);
        }
        $page = filter_var($request->get('page', 1), FILTER_VALIDATE_INT);
        $search = $request->get('search', '');
        if ($page === false || $page < 1 || $page > 10000 || !is_string($search) || strlen($search) > 100
            || ($kind === 'price' && $search !== '')) {
            return $response->json(['error' => 'invalid_query'], 422);
        }
        try {
            return $response->json($lookup->page($kind, $search, $page));
        } catch (Throwable $exception) {
            return $response->json(['error' => 'reference_data_unavailable'], 502);
        }
    }

    public function preview(Request $request, Response $response)
    {
        if (!$this->administrator->allows($request)) {
            return $this->forbidden($response);
        }

        try {
            $configuration = SetupConfiguration::normalize($this->jsonBody($request));
        } catch (InvalidArgumentException $exception) {
            return $response->json(['error' => 'invalid_configuration', 'field' => $exception->getMessage()], 422);
        }

        return $response->json($this->report($configuration));
    }

    public function saveDraft(Request $request, Response $response)
    {
        if (!$this->administrator->allows($request)) {
            return $this->forbidden($response);
        }

        try {
            $configuration = SetupConfiguration::normalize($this->jsonBody($request));
        } catch (InvalidArgumentException $exception) {
            return $response->json(['error' => 'invalid_configuration', 'field' => $exception->getMessage()], 422);
        }

        $draft = $this->drafts->save($configuration);

        return $response->json($this->report($draft->configuration));
    }

    public function draft(string $revision, Request $request, Response $response)
    {
        if (!$this->administrator->allows($request)) {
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
        if (!$this->administrator->allows($request)) {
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
        if (!$this->administrator->allows($request)) {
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
        } catch (Throwable $exception) {
            return $response->json(['error' => 'catalogue_preview_failed'], 502);
        }
    }

    public function saveRun(string $revision, Request $request, Response $response, RunRepository $runs)
    {
        if (!$this->administrator->allows($request)) {
            return $this->forbidden($response);
        }
        $draft = $this->drafts->get($revision);
        if ($draft === null) {
            return $response->json(['error' => 'draft_not_found'], 404);
        }
        try {
            $report = RunReport::normalize($this->jsonBody($request));
        } catch (InvalidArgumentException $exception) {
            return $response->json(['error' => $exception->getMessage()], 422);
        }

        return $response->json($runs->save($draft, $report));
    }

    public function listRuns(string $connectionKey, Request $request, Response $response, RunRepository $runs)
    {
        if (!$this->administrator->allows($request)) {
            return $this->forbidden($response);
        }
        $page = filter_var($request->get('page', 1), FILTER_VALIDATE_INT);
        if ($page === false || $page < 1 || $page > 10000) {
            return $response->json(['error' => 'invalid_query'], 422);
        }

        return $response->json(['page' => $page, 'entries' => $runs->list($connectionKey, $page)]);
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

    private function jsonBody(Request $request): array
    {
        $body = $request->getContent();
        $configuration = json_decode($body, true);
        if (!is_array($configuration)) {
            throw new InvalidArgumentException('invalid_json_body');
        }

        return $configuration;
    }

    private function forbidden(Response $response)
    {
        return $response->json(['error' => 'administrator_required'], 403);
    }
}

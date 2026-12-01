<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace WebwikingerShopware\Controllers;

use InvalidArgumentException;
use RuntimeException;
use Plenty\Modules\Catalog\Contracts\TemplateContainerContract;
use Plenty\Plugin\Application;
use Plenty\Plugin\Controller;
use Plenty\Plugin\Http\Request;
use Plenty\Plugin\Http\Response;
use Throwable;
use WebwikingerShopware\Catalogue\CatalogueService;
use WebwikingerShopware\Catalogue\ProductTemplate;
use WebwikingerShopware\Catalogue\ProductTranslationPlan;
use WebwikingerShopware\Catalogue\RetryInput;
use WebwikingerShopware\Jobs\RunReport;
use WebwikingerShopware\Jobs\RunRepository;
use WebwikingerShopware\Setup\Administrator;
use WebwikingerShopware\Setup\ConnectionRepository;
use WebwikingerShopware\Setup\CoreAccountApi;
use WebwikingerShopware\Setup\DraftRepository;
use WebwikingerShopware\Setup\ProductMappingRepository;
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

    public function health(Request $request, Response $response, Application $application)
    {
        $authorization = $this->administrator->status($request);
        if ($authorization !== 'administrator') {
            return $response->json(['error' => 'administrator_required', 'reason' => $authorization], 403);
        }

        $system = $application->getPlentyId();
        return $response->json([
            'plugin' => 'WebwikingerShopware',
            'api' => 'v1',
            'plentySystemId' => $system > 0 ? $system : null,
            'operations' => ['setup.preview', 'setup.draft.list', 'setup.draft.get', 'setup.draft.save',
                'catalogue.template', 'catalogue.preview', 'catalogue.legacy-product-candidates', 'catalogue.image-queue', 'run.report', 'run.list', 'reference.list',
                'legacy.settings-jobs', 'legacy.product-jobs', 'legacy.order-jobs',
                'connection.state', 'connection.change', 'catalogue.issues', 'catalogue.retry', 'automation.schedule', 'catalogue.run-diagnosis',
                'connection.domain', 'connection.cleanup', 'catalogue.product-details', 'catalogue.product-associations',
                'catalogue.dynamic-properties', 'catalogue.cross-selling', 'catalogue.contextual-prices', 'catalogue.advanced-prices',
                'catalogue.purchase-prices', 'catalogue.variant-provisioning', 'catalogue.product-mapping-sets',
                'catalogue.product-mapping-removal', 'catalogue.read-ahead', 'catalogue.setup', 'catalogue.setup-native-api',
                'catalogue.translations', 'catalogue.main-variation-activation', 'catalogue.product-files', 'catalogue.main-variation-copies',
                'catalogue.product-copy-mapping-management'],
        ]);
    }

    public function catalogueTemplate(Request $request, Response $response, TemplateContainerContract $container)
    {
        if (!$this->administrator->allows($request)) {
            return $this->forbidden($response);
        }
        $registered = ProductTemplate::register($container);
        $template = $container->getTemplate($registered->getIdentifier());
        $groups = [];
        foreach ($template->getGroupContainer()->getGroups() as $group) {
            $groups[] = ['key' => $group->getIdentifier(), 'label' => $group->getLabel()];
        }

        return $response->json([
            'id' => $template->getIdentifier(),
            'type' => $template->getType(),
            'name' => $template->getName(),
            'groups' => $groups,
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
            || (in_array($kind, ['price', 'unit'], true) && $search !== '')
            || ($kind === 'variantOption' && $search === '')
            || (in_array($kind, ['propertyOption', 'variantOption'], true) && $search !== ''
                && preg_match('/\A[1-9][0-9]{0,9}\z/', $search) !== 1)) {
            return $response->json(['error' => 'invalid_query'], 422);
        }
        try {
            return $response->json($lookup->page($request, $kind, $search, $page));
        } catch (Throwable $exception) {
            return $response->json(['error' => 'reference_data_unavailable'], 502);
        }
    }

    public function preview(Request $request, Response $response, ProductMappingRepository $mappings)
    {
        if (!$this->administrator->allows($request)) {
            return $this->forbidden($response);
        }

        try {
            $configuration = SetupConfiguration::normalize($this->jsonBody($request));
            $mappings->validateConfiguration($configuration);
        } catch (InvalidArgumentException $exception) {
            return $response->json(['error' => 'invalid_configuration', 'field' => $exception->getMessage()], 422);
        }

        return $response->json($this->report($configuration));
    }

    public function saveDraft(Request $request, Response $response, ProductMappingRepository $mappings)
    {
        if (!$this->administrator->allows($request)) {
            return $this->forbidden($response);
        }

        try {
            $configuration = SetupConfiguration::normalize($this->jsonBody($request));
            $mappings->validateConfiguration($configuration);
        } catch (InvalidArgumentException $exception) {
            return $response->json(['error' => 'invalid_configuration', 'field' => $exception->getMessage()], 422);
        }

        try {
            $draft = $this->drafts->save($configuration);
        } catch (RuntimeException $exception) {
            return $this->writeConflict($response, $exception);
        }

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
        $requestedPage = $request->get('page');
        $job = $request->get('job', 'catalogue');
        if (!in_array($job, ['catalogue', 'price-stock', 'images'], true)) {
            return $response->json(['error' => 'invalid_catalogue_job'], 422);
        }
        if (!empty($draft->configuration['priceContexts']) && $job !== 'images'
            && ($job !== 'price-stock' || $draft->configuration['jobs']['prices'])) {
            if ($currencyId !== null) {
                return $response->json(['error' => 'price_context_currency_override'], 422);
            }
        } elseif ($job === 'price-stock' && $draft->configuration['jobs']['prices']) {
            $configuredCurrency = $draft->configuration['priceCurrencyId'] ?? null;
            if ($configuredCurrency === null) {
                return $response->json(['error' => 'price_currency_required'], 422);
            }
            if ($currencyId !== null && $currencyId !== $configuredCurrency) {
                return $response->json(['error' => 'price_currency_mismatch'], 422);
            }
            $currencyId = $configuredCurrency;
        }
        $page = $requestedPage === null ? null : filter_var($requestedPage, FILTER_VALIDATE_INT);
        if ($page === false || ($page !== null && ($page < 1 || $page > 10000))) {
            return $response->json(['error' => 'invalid_catalogue_page'], 422);
        }
        $fingerprint = $request->get('catalogueFingerprint');
        $since = $request->get('updatedSince');
        $updatedSince = $since === null ? null : filter_var($since, FILTER_VALIDATE_INT);
        $sourceKey = $application->getPlentyId() . ':' . $draft->connectionKey;
        try {
            $variationList = $request->get('variationIds');
            $read = $this->catalogueRead($request, $revision, $job, $variationList === null ? $page : null, $sourceKey);
            if (($fingerprint !== null || $since !== null) && ($job !== 'catalogue' || $page === null || $variationList !== null
                || !($draft->configuration['incrementalProducts'] ?? false)
                || !is_string($fingerprint) || preg_match('/\A[0-9a-f]{64}\z/', $fingerprint) !== 1
                || ($since !== null && ($updatedSince === false || $updatedSince < 1 || $updatedSince > time())))) {
                throw new InvalidArgumentException('catalogue_window_invalid');
            }
            if ($variationList !== null) {
                if (!is_string($variationList) || $page !== null) {
                    throw new InvalidArgumentException('retry_variations_invalid');
                }

                return $response->json($catalogues->targeted($request, $draft->configuration, $currencyId, $sourceKey,
                    $job === 'price-stock', RetryInput::variationIds($variationList), $job === 'images'));
            }

            return $response->json($catalogues->preview($request, $draft->configuration, $currencyId, $sourceKey, $page,
                $job === 'price-stock', $job === 'images', $fingerprint, $updatedSince, $read));
        } catch (InvalidArgumentException $exception) {
            return $response->json(['error' => $exception->getMessage()], 422);
        } catch (Throwable $exception) {
            return $response->json(['error' => 'catalogue_preview_failed'], 502);
        }
    }

    public function legacyProductCandidates(string $revision, Request $request, Response $response, CatalogueService $catalogues, CoreAccountApi $api)
    {
        if (!$this->administrator->allows($request)) {
            return $this->forbidden($response);
        }
        $draft = $this->drafts->get($revision);
        if ($draft === null) {
            return $response->json(['error' => 'draft_not_found'], 404);
        }
        $page = filter_var($request->get('page', 1), FILTER_VALIDATE_INT);
        if ($page === false || $page < 1 || $page > 10000) {
            return $response->json(['error' => 'invalid_catalogue_page'], 422);
        }
        try {
            return $response->json(['revision' => $revision]
                + $catalogues->legacyProductCandidates($request, $api, $draft->configuration, $page));
        } catch (InvalidArgumentException $exception) {
            return $response->json(['error' => $exception->getMessage()], 422);
        } catch (Throwable $exception) {
            return $response->json(['error' => 'catalogue_variation_source_unavailable'], 502);
        }
    }

    public function catalogueCheckpoint(string $revision, Request $request, Response $response, CatalogueService $catalogues, RunRepository $runs)
    {
        if (!$this->administrator->allows($request)) {
            return $this->forbidden($response);
        }
        $draft = $this->drafts->get($revision);
        if ($draft === null) {
            return $response->json(['error' => 'draft_not_found'], 404);
        }
        $installation = $request->get('installationId');
        if (!($draft->configuration['incrementalProducts'] ?? false) || !($draft->configuration['jobs']['products'] ?? false)
            || !is_string($installation) || preg_match('/\A[0-9a-f]{32}\z/', $installation) !== 1) {
            return $response->json(['error' => 'catalogue_checkpoint_invalid'], 422);
        }
        try {
            return $response->json($runs->catalogueCheckpoint($draft, $installation,
                $catalogues->fingerprint($draft->configuration['catalogueId']), time()));
        } catch (InvalidArgumentException $exception) {
            return $response->json(['error' => $exception->getMessage()], 422);
        } catch (Throwable $exception) {
            return $response->json(['error' => 'catalogue_checkpoint_unavailable'], 502);
        }
    }

    public function referenceDataPreview(string $revision, Request $request, CatalogueService $catalogues, Application $application, Response $response)
    {
        if (!$this->administrator->allows($request)) {
            return $this->forbidden($response);
        }
        $draft = $this->drafts->get($revision);
        if ($draft === null) {
            return $response->json(['error' => 'draft_not_found'], 404);
        }
        $page = filter_var($request->get('page', 1), FILTER_VALIDATE_INT);
        if ($page === false || $page < 1 || $page > 10000) {
            return $response->json(['error' => 'invalid_catalogue_page'], 422);
        }
        try {
            $sourceKey = $application->getPlentyId() . ':' . $draft->connectionKey;
            $read = $this->catalogueRead($request, $revision, 'reference-data', $page, $sourceKey);

            return $response->json($catalogues->referenceData($request, $draft->configuration, $sourceKey, $page, $read));
        } catch (InvalidArgumentException $exception) {
            return $response->json(['error' => $exception->getMessage()], 422);
        } catch (Throwable $exception) {
            return $response->json(['error' => 'catalogue_reference_source_unavailable'], 502);
        }
    }

    public function translationPreview(string $revision, Request $request, CatalogueService $catalogues, Application $application, Response $response)
    {
        if (!$this->administrator->allows($request)) {
            return $this->forbidden($response);
        }
        $draft = $this->drafts->get($revision);
        if ($draft === null) {
            return $response->json(['error' => 'draft_not_found'], 404);
        }
        $language = $request->get('shopwareLanguageId');
        $page = filter_var($request->get('page', 1), FILTER_VALIDATE_INT);
        if (!ProductTranslationPlan::languageId($language) || $page === false || $page < 1 || $page > 10000) {
            return $response->json(['error' => 'translation_catalogue_request_invalid'], 422);
        }
        try {
            $source = $application->getPlentyId() . ':' . $draft->connectionKey;
            $read = $this->catalogueRead($request, $revision, 'translations:' . $language, $page, $source);
            if ($read !== null) {
                $read['prefetch'] = $request->get('readAhead', '1') !== '0';
            }
            return $response->json($catalogues->translations($request, $draft->configuration, $source, $language, $page, $read));
        } catch (InvalidArgumentException $exception) {
            return $response->json(['error' => $exception->getMessage()], 422);
        } catch (Throwable $exception) {
            return $response->json(['error' => 'translation_catalogue_unavailable'], 502);
        }
    }

    private function catalogueRead(Request $request, string $revision, string $job, ?int $page, string $sourceKey): ?array
    {
        $key = $request->get('catalogueReadKey');
        $fingerprint = $request->get('catalogueReadFingerprint');
        if ($key === null && $fingerprint === null) {
            return null;
        }
        if ($page === null || !is_string($key) || preg_match('/\A[0-9a-f]{32}\z/', $key) !== 1
            || (($page > 1 || $fingerprint !== null) && (!is_string($fingerprint) || preg_match('/\A[0-9a-f]{64}\z/', $fingerprint) !== 1))) {
            throw new InvalidArgumentException('catalogue_read_invalid');
        }

        return ['key' => $key, 'fingerprint' => $fingerprint, 'revision' => $revision, 'job' => $job, 'sourceKey' => $sourceKey];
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
            if (isset($report['catalogueSync']) && (!($draft->configuration['incrementalProducts'] ?? false)
                || !($draft->configuration['jobs']['products'] ?? false) || $report['startedAt'] > time())) {
                throw new InvalidArgumentException('run_catalogue_sync_invalid');
            }
            if (($report['job'] ?? '') === 'translations' && empty($draft->configuration['translationCatalogues'])) {
                throw new InvalidArgumentException('translation_catalogue_missing');
            }
        } catch (InvalidArgumentException $exception) {
            return $response->json(['error' => $exception->getMessage()], 422);
        }

        try {
            return $response->json($runs->save($draft, $report));
        } catch (RuntimeException $exception) {
            return $this->writeConflict($response, $exception);
        }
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

    public function getRun(string $connectionKey, string $runId, Request $request, Response $response, RunRepository $runs)
    {
        if (!$this->administrator->allows($request)) {
            return $this->forbidden($response);
        }
        $run = $runs->get($connectionKey, $runId);

        return $run === null ? $response->json(['error' => 'run_not_found'], 404) : $response->json($run);
    }

    public function connectionState(string $connectionKey, Request $request, Response $response, ConnectionRepository $connections)
    {
        if (!$this->administrator->allows($request)) {
            return $this->forbidden($response);
        }

        return $response->json($connections->status($connectionKey));
    }

    public function changeConnectionState(
        string $connectionKey,
        Request $request,
        Response $response,
        ConnectionRepository $connections
    )
    {
        if (!$this->administrator->allows($request)) {
            return $this->forbidden($response);
        }
        try {
            $input = $this->jsonBody($request);
        } catch (InvalidArgumentException $exception) {
            return $response->json(['error' => $exception->getMessage()], 422);
        }
        $status = $input['status'] ?? null;
        $expected = $input['expectedStateVersion'] ?? null;
        if (!array_key_exists('expectedStateVersion', $input) || !in_array($status, ['active', 'paused'], true)
            || ($expected !== null && (!is_string($expected) || preg_match('/\A[0-9a-f]{64}\z/', $expected) !== 1))) {
            return $response->json(['error' => 'invalid_connection_state'], 422);
        }
        $draft = null;
        if ($status === 'active') {
            $revision = $input['revision'] ?? null;
            if (!is_string($revision) || preg_match('/\A[0-9a-f]{64}\z/', $revision) !== 1) {
                return $response->json(['error' => 'invalid_connection_revision'], 422);
            }
            $draft = $this->drafts->get($revision);
            if ($draft === null || $draft->connectionKey !== $connectionKey) {
                return $response->json(['error' => 'draft_not_found'], 404);
            }
            $warnings = SetupConfiguration::warnings($draft->configuration);
            if ($warnings !== []) {
                return $response->json(['error' => 'connection_not_ready', 'warnings' => $warnings], 422);
            }
        }
        $result = $connections->change($connectionKey, $status, $draft, $expected);

        return $response->json($result, isset($result['error']) ? 409 : 200);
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

    private function writeConflict(Response $response, RuntimeException $exception)
    {
        $error = $exception->getMessage();
        if (!in_array($error, ['connection_detached', 'connection_update_in_progress', 'connection_key_mismatch'], true)) {
            throw $exception;
        }

        return $response->json(['error' => $error], 409);
    }
}

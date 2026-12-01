<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace WebwikingerShopware\Controllers;

use InvalidArgumentException;
use Plenty\Modules\Catalog\Contracts\TemplateContainerContract;
use Plenty\Plugin\Controller;
use Plenty\Plugin\Http\Request;
use Plenty\Plugin\Http\Response;
use Throwable;
use WebwikingerShopware\Catalogue\CatalogueSetup;
use WebwikingerShopware\Catalogue\CatalogueSetupPlan;
use WebwikingerShopware\Catalogue\ProductTemplate;
use WebwikingerShopware\Setup\Administrator;
use WebwikingerShopware\Setup\DraftRepository;

class CatalogueSetupController extends Controller
{
    private Administrator $administrator;
    private DraftRepository $drafts;

    public function __construct(Administrator $administrator, DraftRepository $drafts)
    {
        $this->administrator = $administrator;
        $this->drafts = $drafts;
    }

    public function setup(string $revision, string $action, Request $request, Response $response,
        TemplateContainerContract $templates, CatalogueSetup $catalogues)
    {
        if (!$this->administrator->allows($request)) {
            return $response->json(['error' => 'administrator_required'], 403);
        }
        $draft = $this->drafts->get($revision);
        if ($draft === null) {
            return $response->json(['error' => 'draft_not_found'], 404);
        }
        $input = json_decode($request->getContent(), true);
        if (!is_array($input) || strlen($request->getContent()) > 262144) {
            return $response->json(['error' => 'catalogue_setup_options_invalid'], 422);
        }
        $review = $input['reviewId'] ?? null;
        if (($action === 'apply' && (!is_string($review) || preg_match('/\A[a-f0-9]{64}\z/', $review) !== 1))
            || ($action === 'preview' && array_key_exists('reviewId', $input))) {
            return $response->json(['error' => 'catalogue_setup_review_invalid'], 422);
        }
        unset($input['reviewId']);
        try {
            $template = ProductTemplate::register($templates);
            $plan = CatalogueSetupPlan::build($draft, $template->getIdentifier(), $input);

            return $response->json($action === 'preview' ? $plan : $catalogues->apply($request, $draft, $plan, $review));
        } catch (Throwable $exception) {
            $error = $exception->getMessage();
            if ($exception instanceof InvalidArgumentException && in_array($error, ['catalogue_setup_options_invalid',
                'catalogue_setup_mappings_invalid', 'catalogue_setup_source_invalid', 'catalogue_setup_filter_invalid'], true)) {
                return $response->json(['error' => $error], 422);
            }
            if (preg_match('/\Acatalogue_setup_field_conflict:([a-zA-Z0-9_]{1,64})\z/', $error, $field) === 1) {
                return $response->json(['error' => 'catalogue_setup_field_conflict', 'field' => $field[1]], 409);
            }
            if (in_array($error, ['connection_update_in_progress', 'connection_detached', 'connection_key_mismatch',
                'catalogue_setup_review_stale', 'catalogue_setup_target_changed', 'catalogue_setup_target_ambiguous',
                'catalogue_setup_target_mismatch', 'catalogue_setup_filter_conflict'], true)) {
                return $response->json(['error' => $error], 409);
            }
            if (!in_array($error, ['catalogue_setup_content_unavailable', 'catalogue_setup_write_unconfirmed', 'catalogue_setup_list_incomplete',
                'catalogue_setup_list_unavailable', 'catalogue_setup_create_unconfirmed', 'catalogue_setup_target_unavailable'], true)) {
                $error = 'catalogue_setup_unavailable';
            }

            return $response->json(['error' => $error], 502);
        }
    }
}

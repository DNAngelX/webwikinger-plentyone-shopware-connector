<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace WebwikingerShopware\Controllers;

use InvalidArgumentException;
use Plenty\Plugin\Controller;
use Plenty\Plugin\Http\Request;
use Plenty\Plugin\Http\Response;
use WebwikingerShopware\Catalogue\IssueInput;
use WebwikingerShopware\Catalogue\IssueRepository;
use WebwikingerShopware\Setup\Administrator;
use WebwikingerShopware\Setup\DraftRepository;

class CatalogueIssueController extends Controller
{
    private Administrator $administrator;
    private IssueRepository $issues;

    public function __construct(Administrator $administrator, IssueRepository $issues)
    {
        $this->administrator = $administrator;
        $this->issues = $issues;
    }

    public function observe(string $revision, Request $request, Response $response, DraftRepository $drafts)
    {
        if (!$this->administrator->allows($request)) {
            return $this->forbidden($response);
        }
        $draft = $drafts->get($revision);
        if ($draft === null) {
            return $response->json(['error' => 'draft_not_found'], 404);
        }
        try {
            $batch = IssueInput::batch($this->body($request), time());
        } catch (InvalidArgumentException $exception) {
            return $response->json(['error' => $exception->getMessage()], 422);
        }
        $result = $this->issues->observe($draft, $batch);

        return $response->json($result, isset($result['error']) ? 409 : 200);
    }

    public function list(string $connectionKey, Request $request, Response $response)
    {
        if (!$this->administrator->allows($request)) {
            return $this->forbidden($response);
        }
        $page = filter_var($request->get('page', 1), FILTER_VALIDATE_INT);
        if ($page === false || $page < 1 || $page > 10000) {
            return $response->json(['error' => 'invalid_query'], 422);
        }
        $filters = [];
        foreach (['job', 'phase', 'state', 'severity', 'variationId', 'productNumber', 'reason', 'since', 'until'] as $name) {
            $filters[$name] = $request->get($name);
        }
        try {
            $filters = IssueInput::filters($filters);
        } catch (InvalidArgumentException $exception) {
            return $response->json(['error' => $exception->getMessage()], 422);
        }

        return $response->json($this->issues->list($connectionKey, $filters, $page));
    }

    public function previewDelete(string $connectionKey, Request $request, Response $response)
    {
        if (!$this->administrator->allows($request)) {
            return $this->forbidden($response);
        }
        try {
            $selection = IssueInput::selection($this->body($request));
        } catch (InvalidArgumentException $exception) {
            return $response->json(['error' => $exception->getMessage()], 422);
        }

        return $response->json($this->issues->previewDelete($connectionKey, $selection));
    }

    public function delete(string $connectionKey, Request $request, Response $response)
    {
        if (!$this->administrator->allows($request)) {
            return $this->forbidden($response);
        }
        try {
            $body = $this->body($request);
            $selection = IssueInput::selection($body);
            $confirmation = $body['confirmation'] ?? null;
            if (!is_string($confirmation) || preg_match('/\A[a-f0-9]{64}\z/', $confirmation) !== 1) {
                throw new InvalidArgumentException('issue_confirmation_required');
            }
        } catch (InvalidArgumentException $exception) {
            return $response->json(['error' => $exception->getMessage()], 422);
        }
        $result = $this->issues->delete($connectionKey, $selection, $confirmation);

        return $response->json($result, isset($result['error']) ? 409 : 200);
    }

    private function body(Request $request): array
    {
        $body = $request->getContent();
        $input = json_decode($body, true);
        if (!is_array($input) || !str_starts_with(ltrim($body), '{')) {
            throw new InvalidArgumentException('invalid_json_object');
        }

        return $input;
    }

    private function forbidden(Response $response)
    {
        return $response->json(['error' => 'administrator_required'], 403);
    }
}

<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace WebwikingerShopware\Controllers;

use InvalidArgumentException;
use Plenty\Plugin\Controller;
use Plenty\Plugin\Http\Request;
use Plenty\Plugin\Http\Response;
use WebwikingerShopware\Catalogue\RetryInput;
use WebwikingerShopware\Catalogue\RetryRepository;
use WebwikingerShopware\Setup\Administrator;

class CatalogueRetryController extends Controller
{
    private Administrator $administrator;
    private RetryRepository $retries;

    public function __construct(Administrator $administrator, RetryRepository $retries)
    {
        $this->administrator = $administrator;
        $this->retries = $retries;
    }

    public function list(string $connectionKey, Request $request, Response $response)
    {
        if (!$this->administrator->allows($request)) {
            return $response->json(['error' => 'administrator_required'], 403);
        }
        $page = filter_var($request->get('page', 1), FILTER_VALIDATE_INT);
        if ($page === false || $page < 1 || $page > 10000) {
            return $response->json(['error' => 'invalid_query'], 422);
        }

        return $response->json($this->retries->list($connectionKey, $page));
    }

    public function enqueue(string $connectionKey, Request $request, Response $response)
    {
        return $this->write($request, $response, $connectionKey, 'enqueue');
    }

    public function claim(string $connectionKey, Request $request, Response $response)
    {
        return $this->write($request, $response, $connectionKey, 'claim');
    }

    public function renew(string $connectionKey, string $retryId, Request $request, Response $response)
    {
        return $this->write($request, $response, $connectionKey, 'renew', $retryId);
    }

    public function finish(string $connectionKey, string $retryId, Request $request, Response $response)
    {
        return $this->write($request, $response, $connectionKey, 'finish', $retryId);
    }

    private function write(Request $request, Response $response, string $connectionKey, string $operation, string $retryId = '')
    {
        if (!$this->administrator->allows($request)) {
            return $response->json(['error' => 'administrator_required'], 403);
        }
        try {
            $body = json_decode($request->getContent(), true);
            if (!is_array($body)) {
                throw new InvalidArgumentException('invalid_json_object');
            }
            $result = match ($operation) {
                'enqueue' => $this->retries->enqueue($connectionKey, RetryInput::key($body, 'requestKey'), RetryInput::issueIds($body)),
                'claim' => $this->retries->claim($connectionKey, RetryInput::key($body, 'leaseKey')),
                'renew' => $this->retries->renew($connectionKey, $retryId, RetryInput::key($body, 'leaseKey')),
                'finish' => $this->retries->finish($connectionKey, $retryId, RetryInput::key($body, 'leaseKey'), $body),
            };
        } catch (InvalidArgumentException $exception) {
            return $response->json(['error' => $exception->getMessage()], 422);
        }

        return $response->json($result, isset($result['error']) ? 409 : 200);
    }
}

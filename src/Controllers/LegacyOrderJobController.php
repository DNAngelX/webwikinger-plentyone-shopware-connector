<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace WebwikingerShopware\Controllers;

use InvalidArgumentException;
use Plenty\Plugin\Controller;
use Plenty\Plugin\Http\Request;
use Plenty\Plugin\Http\Response;
use RuntimeException;
use WebwikingerShopware\Jobs\LegacyOrderJobRepository;
use WebwikingerShopware\Setup\Administrator;

class LegacyOrderJobController extends Controller
{
    public function __construct(private Administrator $administrator, private LegacyOrderJobRepository $jobs)
    {
    }

    public function show(string $connectionKey, Request $request, Response $response)
    {
        if (!$this->administrator->allows($request)) {
            return $response->json(['error' => 'administrator_required'], 403);
        }

        return $response->json($this->jobs->show($connectionKey));
    }

    public function update(string $connectionKey, string $action, Request $request, Response $response)
    {
        if (!$this->administrator->allows($request)) {
            return $response->json(['error' => 'administrator_required'], 403);
        }
        try {
            $raw = $request->getContent();
            $body = strlen($raw) <= 100000 ? json_decode($raw, true) : null;
            if (!is_array($body)) {
                throw new InvalidArgumentException('order_legacy_job_request_invalid');
            }
            $result = $this->jobs->execute($connectionKey, $action, $body);
        } catch (InvalidArgumentException $exception) {
            return $response->json(['error' => $exception->getMessage()], 422);
        } catch (RuntimeException $exception) {
            if (!in_array($exception->getMessage(), ['connection_update_in_progress', 'connection_key_mismatch', 'connection_detached'], true)) {
                throw $exception;
            }
            return $response->json(['error' => $exception->getMessage()], 409);
        }

        return $response->json($result, isset($result['error']) ? 409 : 200);
    }
}

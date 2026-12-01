<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace WebwikingerShopware\Controllers;

use InvalidArgumentException;
use RuntimeException;
use Plenty\Plugin\Controller;
use Plenty\Plugin\Http\Request;
use Plenty\Plugin\Http\Response;
use WebwikingerShopware\Setup\Administrator;
use WebwikingerShopware\Setup\ConnectionRepository;

class DomainChangeController extends Controller
{
    private Administrator $administrator;
    private ConnectionRepository $connections;

    public function __construct(Administrator $administrator, ConnectionRepository $connections)
    {
        $this->administrator = $administrator;
        $this->connections = $connections;
    }

    public function show(string $connectionKey, Request $request, Response $response)
    {
        if (!$this->administrator->allows($request)) {
            return $response->json(['error' => 'administrator_required'], 403);
        }

        return $response->json($this->connections->domainStatus($connectionKey));
    }

    public function update(string $connectionKey, string $action, Request $request, Response $response)
    {
        if (!$this->administrator->allows($request)) {
            return $response->json(['error' => 'administrator_required'], 403);
        }
        try {
            $body = json_decode($request->getContent(), true);
            if (!is_array($body)) {
                throw new InvalidArgumentException('invalid_json_object');
            }
            $result = $this->connections->domainChange($connectionKey, $action, $body);
        } catch (InvalidArgumentException $exception) {
            return $response->json(['error' => $exception->getMessage()], 422);
        } catch (RuntimeException $exception) {
            if ($exception->getMessage() !== 'connection_update_in_progress') {
                throw $exception;
            }
            return $response->json(['error' => 'connection_update_in_progress'], 409);
        }

        return $response->json($result, isset($result['error']) ? 409 : 200);
    }
}

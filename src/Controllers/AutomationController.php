<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace WebwikingerShopware\Controllers;

use InvalidArgumentException;
use Plenty\Plugin\Controller;
use Plenty\Plugin\Http\Request;
use Plenty\Plugin\Http\Response;
use WebwikingerShopware\Jobs\AutomationRepository;
use WebwikingerShopware\Setup\Administrator;

class AutomationController extends Controller
{
    private Administrator $administrator;
    private AutomationRepository $automation;

    public function __construct(Administrator $administrator, AutomationRepository $automation)
    {
        $this->administrator = $administrator;
        $this->automation = $automation;
    }

    public function show(string $connectionKey, Request $request, Response $response)
    {
        if (!$this->administrator->allows($request)) {
            return $response->json(['error' => 'administrator_required'], 403);
        }

        return $response->json($this->automation->status($connectionKey));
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
            $result = $this->automation->execute($connectionKey, $action, $body);
        } catch (InvalidArgumentException $exception) {
            return $response->json(['error' => $exception->getMessage()], 422);
        }

        return $response->json($result, isset($result['error']) ? 409 : 200);
    }
}

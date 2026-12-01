<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace WebwikingerShopware\Controllers;

use InvalidArgumentException;
use Plenty\Plugin\Controller;
use Plenty\Plugin\Http\Request;
use Plenty\Plugin\Http\Response;
use RuntimeException;
use WebwikingerShopware\Jobs\ShipmentOrder;
use WebwikingerShopware\Jobs\ShipmentRepository;
use WebwikingerShopware\Setup\Administrator;

class ShipmentController extends Controller
{
    public function __construct(private Administrator $administrator, private ShipmentRepository $shipments)
    {
    }

    public function list(string $connectionKey, Request $request, Response $response)
    {
        if (!$this->administrator->allows($request)) {
            return $response->json(['error' => 'administrator_required'], 403);
        }
        $channel = $request->get('salesChannelId');
        $after = $request->get('after', '');
        if (!self::hex($channel, 32) || ($after !== '' && !self::hex($after, 64))) {
            return $response->json(['error' => 'shipment_request_invalid'], 422);
        }

        return $response->json($this->shipments->pending($connectionKey, $channel, $after));
    }

    public function queue(string $connectionKey, Request $request, Response $response)
    {
        if (!$this->administrator->allows($request)) {
            return $response->json(['error' => 'administrator_required'], 403);
        }
        $body = json_decode($request->getContent(), true);
        if (!ShipmentOrder::validId($body['sourceOrderId'] ?? null) || !self::hex($body['requestKey'] ?? null, 32)) {
            return $response->json(['error' => 'shipment_request_invalid'], 422);
        }
        try {
            return $response->json($this->shipments->queue($connectionKey, $body['sourceOrderId'], $body['requestKey']));
        } catch (InvalidArgumentException $exception) {
            return $response->json(['error' => $exception->getMessage()], 422);
        } catch (RuntimeException $exception) {
            return $this->conflict($exception, $response);
        }
    }

    public function confirm(string $connectionKey, string $shipmentId, Request $request, Response $response)
    {
        if (!$this->administrator->allows($request)) {
            return $response->json(['error' => 'administrator_required'], 403);
        }
        $body = json_decode($request->getContent(), true);
        if (!self::hex($body['revision'] ?? null, 64)) {
            return $response->json(['error' => 'shipment_request_invalid'], 422);
        }
        try {
            return $response->json($this->shipments->confirm($connectionKey, $shipmentId, $body['revision']));
        } catch (RuntimeException $exception) {
            return $this->conflict($exception, $response);
        }
    }

    private function conflict(RuntimeException $exception, Response $response)
    {
        $code = $exception->getMessage();
        if (!in_array($code, ['connection_update_in_progress', 'connection_key_mismatch', 'connection_detached',
            'shipment_confirmation_conflict', 'shipment_save_failed'], true)) {
            $code = 'shipment_source_unavailable';
        }

        return $response->json(['error' => $code], 409);
    }

    private static function hex($value, int $length): bool
    {
        return is_string($value) && strlen($value) === $length && ctype_xdigit($value) && strtolower($value) === $value;
    }
}

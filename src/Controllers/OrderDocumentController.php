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

class OrderDocumentController extends Controller
{
    public function __construct(private Administrator $administrator, private ShipmentRepository $queue)
    {
    }

    public function list(string $connectionKey, Request $request, Response $response)
    {
        if (!$this->administrator->allows($request)) {
            return $response->json(['error' => 'administrator_required'], 403);
        }
        $channel = $request->get('salesChannelId');
        $after = $request->get('after', '');
        if (!self::hash($channel, 32) || ($after !== '' && !self::hash($after, 64))) {
            return $response->json(['error' => 'document_request_invalid'], 422);
        }

        return $response->json($this->queue->pending($connectionKey, $channel, $after, 'documents'));
    }

    public function enqueue(string $connectionKey, Request $request, Response $response)
    {
        if (!$this->administrator->allows($request)) {
            return $response->json(['error' => 'administrator_required'], 403);
        }
        $data = json_decode($request->getContent(), true);
        if (!ShipmentOrder::validId($data['sourceOrderId'] ?? null) || !ShipmentOrder::validId($data['documentId'] ?? null)
            || !in_array($data['documentType'] ?? null, ShipmentOrder::DOCUMENT_TYPES, true)) {
            return $response->json(['error' => 'document_request_invalid'], 422);
        }
        try {
            return $response->json($this->queue->queue($connectionKey, $data['sourceOrderId'], '', $data['documentType'], $data['documentId']));
        } catch (InvalidArgumentException $exception) {
            return $response->json(['error' => $exception->getMessage()], 422);
        } catch (RuntimeException $exception) {
            return $this->conflict($exception, $response);
        }
    }

    public function content(string $connectionKey, string $jobId, Request $request, Response $response)
    {
        if (!$this->administrator->allows($request)) {
            return $response->json(['error' => 'administrator_required'], 403);
        }
        try {
            return $response->json($this->queue->document($connectionKey, $jobId), 200, ['Cache-Control' => 'private, no-store']);
        } catch (InvalidArgumentException $exception) {
            return $response->json(['error' => $exception->getMessage()], 422);
        } catch (RuntimeException $exception) {
            return $this->conflict($exception, $response);
        }
    }

    public function confirm(string $connectionKey, string $jobId, Request $request, Response $response)
    {
        if (!$this->administrator->allows($request)) {
            return $response->json(['error' => 'administrator_required'], 403);
        }
        $data = json_decode($request->getContent(), true);
        if (!self::hash($data['revision'] ?? null, 64)) {
            return $response->json(['error' => 'document_request_invalid'], 422);
        }
        try {
            return $response->json($this->queue->confirm($connectionKey, $jobId, $data['revision'], 'documents'));
        } catch (RuntimeException $exception) {
            return $this->conflict($exception, $response);
        }
    }

    private function conflict(RuntimeException $exception, Response $response)
    {
        $error = $exception->getMessage();
        if (!in_array($error, ['connection_update_in_progress', 'connection_key_mismatch', 'connection_detached',
            'shipment_confirmation_conflict', 'shipment_save_failed'], true)) {
            $error = 'document_source_unavailable';
        }

        return $response->json(['error' => $error], 409);
    }

    private static function hash($value, int $length): bool
    {
        return is_string($value) && preg_match('/\A[0-9a-f]{' . $length . '}\z/', $value) === 1;
    }
}

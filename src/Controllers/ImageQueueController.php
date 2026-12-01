<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace WebwikingerShopware\Controllers;

use InvalidArgumentException;
use Plenty\Plugin\Controller;
use Plenty\Plugin\Http\Request;
use Plenty\Plugin\Http\Response;
use RuntimeException;
use WebwikingerShopware\Catalogue\RetryInput;
use WebwikingerShopware\Catalogue\RetryRepository;
use WebwikingerShopware\Media\ImageQueueInput;
use WebwikingerShopware\Media\ImageQueueRepository;
use WebwikingerShopware\Setup\Administrator;
use WebwikingerShopware\Setup\DraftRepository;

class ImageQueueController extends Controller
{
    public function __construct(private Administrator $administrator, private ImageQueueRepository $queue)
    {
    }

    public function list(string $connectionKey, Request $request, Response $response)
    {
        if (!$this->administrator->allows($request)) {
            return $response->json(['error' => 'administrator_required'], 403);
        }
        $page = filter_var($request->get('page', 1), FILTER_VALIDATE_INT);
        $id = $request->get('variationId');
        $variationId = $id === null ? null : filter_var($id, FILTER_VALIDATE_INT);
        $status = $request->get('status');
        if ($page === false || $page < 1 || $page > 10000 || ($id !== null && !ImageQueueInput::positiveId($variationId))
            || ($status !== null && (!is_string($status) || !isset(ImageQueueInput::STATES[$status])))) {
            return $response->json(['error' => 'image_queue_filter_invalid'], 422);
        }

        return $response->json($this->queue->list($connectionKey, $page, $variationId, $status));
    }

    public function observe(string $revision, Request $request, Response $response, DraftRepository $drafts)
    {
        if (!$this->administrator->allows($request)) {
            return $response->json(['error' => 'administrator_required'], 403);
        }
        $draft = $drafts->get($revision);
        if ($draft === null) {
            return $response->json(['error' => 'draft_not_found'], 404);
        }
        try {
            $result = $this->queue->observe($draft, ImageQueueInput::batch($this->body($request), time()));
        } catch (InvalidArgumentException $exception) {
            return $response->json(['error' => $exception->getMessage()], 422);
        } catch (RuntimeException $exception) {
            $error = $exception->getMessage();
            return $response->json(['error' => in_array($error, ['connection_detached', 'connection_key_mismatch', 'connection_update_in_progress'], true)
                ? $error : 'image_queue_observation_failed'], 409);
        }

        return $response->json($result, isset($result['error']) ? 409 : 200);
    }

    public function retry(string $connectionKey, Request $request, Response $response, RetryRepository $retries)
    {
        if (!$this->administrator->allows($request)) {
            return $response->json(['error' => 'administrator_required'], 403);
        }
        try {
            $input = $this->body($request);
            $revision = $input['revision'] ?? null;
            $ids = $input['variationIds'] ?? null;
            if (!is_string($revision) || preg_match('/\A[a-f0-9]{64}\z/', $revision) !== 1 || !is_array($ids)
                || array_values($ids) !== $ids || count($ids) < 1 || count($ids) > RetryInput::MAX_VARIATIONS) {
                throw new InvalidArgumentException('retry_selection_invalid');
            }
            foreach ($ids as $id) {
                if (!ImageQueueInput::positiveId($id)) {
                    throw new InvalidArgumentException('retry_selection_invalid');
                }
            }
            $ids = array_values(array_unique($ids));
            sort($ids, SORT_NUMERIC);
            $result = $retries->enqueueImages($connectionKey, RetryInput::key($input, 'requestKey'), $revision, $ids, $this->queue);
        } catch (InvalidArgumentException $exception) {
            return $response->json(['error' => $exception->getMessage()], 422);
        } catch (RuntimeException $exception) {
            return $response->json(['error' => 'retry_save_failed'], 409);
        }

        return $response->json($result, isset($result['error']) ? 409 : 200);
    }

    private function body(Request $request): array
    {
        $body = json_decode($request->getContent(), true);
        if (!is_array($body)) {
            throw new InvalidArgumentException('invalid_json_object');
        }

        return $body;
    }
}

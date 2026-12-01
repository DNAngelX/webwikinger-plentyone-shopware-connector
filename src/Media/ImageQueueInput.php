<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace WebwikingerShopware\Media;

use InvalidArgumentException;

final class ImageQueueInput
{
    public const STATES = ['waiting_for_product' => 'waitingCount', 'ready' => 'readyCount', 'failed' => 'failedCount',
        'confirmed' => 'confirmedCount', 'detach_ready' => 'detachCount'];

    public static function batch(array $payload, int $now): array
    {
        $stateVersion = $payload['stateVersion'] ?? null;
        $rows = $payload['products'] ?? null;
        if (!is_string($stateVersion) || preg_match('/\A[a-f0-9]{64}\z/', $stateVersion) !== 1
            || !is_array($rows) || array_values($rows) !== $rows || count($rows) < 1 || count($rows) > 25) {
            throw new InvalidArgumentException('image_queue_observation_invalid');
        }
        $products = [];
        foreach ($rows as $row) {
            $variationId = $row['variationId'] ?? null;
            $productId = $row['productId'] ?? null;
            $productNumber = $row['productNumber'] ?? null;
            $observed = $row['observed'] ?? null;
            $entries = $row['entries'] ?? null;
            if (!self::positiveId($variationId) || !is_string($productId) || preg_match('/\A[a-f0-9]{32}\z/', $productId) !== 1
                || !is_string($productNumber) || $productNumber === '' || strlen($productNumber) > 64
                || preg_match('/[\x00-\x1f\x7f]/', $productNumber) !== 0 || !is_string($observed)
                || preg_match('/\A[0-9]{13}:[a-f0-9]{16}\z/', $observed) !== 1
                || (int) substr($observed, 0, 10) > $now + 300 || !is_array($entries) || array_values($entries) !== $entries
                || count($entries) > 1000 || isset($products[$variationId . ':' . $productId])) {
                throw new InvalidArgumentException('image_queue_observation_invalid');
            }
            $normalized = [];
            foreach ($entries as $entry) {
                $id = $entry['imageId'] ?? null;
                $state = $entry['state'] ?? null;
                $error = $entry['error'] ?? null;
                if (!self::positiveId($id) || isset($normalized[$id]) || !is_string($state) || !isset(self::STATES[$state])
                    || ($state === 'failed' ? !is_string($error) || preg_match('/\A[a-zA-Z0-9_:.]{1,140}\z/', $error) !== 1 : $error !== null)) {
                    throw new InvalidArgumentException('image_queue_observation_invalid');
                }
                $normalized[$id] = ['imageId' => $id, 'state' => $state] + ($error === null ? [] : ['error' => $error]);
            }
            ksort($normalized, SORT_NUMERIC);
            $products[$variationId . ':' . $productId] = ['variationId' => $variationId, 'productId' => $productId,
                'productNumber' => $productNumber, 'observed' => $observed, 'entries' => array_values($normalized)];
        }

        return ['stateVersion' => $stateVersion, 'products' => array_values($products)];
    }

    public static function positiveId($value): bool
    {
        return is_int($value) && $value > 0 && $value <= 9007199254740991;
    }
}

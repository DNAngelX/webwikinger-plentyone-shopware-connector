<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace WebwikingerShopware\Media;

use InvalidArgumentException;

final class ImageWork
{
    /**
     * Reconcile one product role's observed images with its existing image records.
     * Each caller must provide only records belonging to the same connection and product role.
     */
    public static function reconcile(array $existing, array $images, ?string $confirmedProductId): array
    {
        $wanted = [];
        foreach ($images as $image) {
            $id = $image['id'] ?? null;
            if (!is_int($id) || $id < 1 || isset($wanted[$id])) {
                throw new InvalidArgumentException('image_id_required_and_unique');
            }

            $wanted[$id] = [
                'imageId' => $id,
                'source' => $image['source'],
                'sourceVersion' => $image['sourceVersion'],
                'position' => $image['position'],
                'isCover' => $image['isCover'],
                'title' => $image['title'],
                'alt' => $image['alt'],
                'productId' => $confirmedProductId,
            ];
        }

        $records = [];
        foreach ($wanted as $id => $image) {
            $previous = $existing[$id] ?? null;
            $attached = $previous['attached'] ?? null;
            $desiredRevision = self::revision($image);
            $state = 'waiting_for_product';
            if ($confirmedProductId !== null) {
                $state = ($attached['revision'] ?? null) === $desiredRevision
                    ? 'confirmed' : 'ready';
            }

            $records[$id] = [
                'desired' => $image,
                'revision' => $desiredRevision,
                'attached' => $attached,
                'state' => $state,
            ];
        }

        foreach ($existing as $id => $previous) {
            if (!isset($wanted[$id]) && isset($previous['attached'])) {
                $records[$id] = [
                    'desired' => null,
                    'revision' => self::revision(['detach' => $previous['attached']]),
                    'attached' => $previous['attached'],
                    'state' => 'detach_ready',
                ];
            }
        }
        ksort($records, SORT_NUMERIC);

        return $records;
    }

    public static function confirm(array $record, string $revision, string $productMediaId, string $mediaId): array
    {
        if ($record['state'] !== 'ready' || $record['revision'] !== $revision
            || $productMediaId === '' || $mediaId === '') {
            throw new InvalidArgumentException('stale_image_work');
        }

        $record['attached'] = [
            'revision' => $revision,
            'productId' => $record['desired']['productId'],
            'productMediaId' => $productMediaId,
            'mediaId' => $mediaId,
        ];
        $record['state'] = 'confirmed';

        return $record;
    }

    private static function revision(array $payload): string
    {
        return hash('sha256', json_encode($payload, JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES));
    }
}

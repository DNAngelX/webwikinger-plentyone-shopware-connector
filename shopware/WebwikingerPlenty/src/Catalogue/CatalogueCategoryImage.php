<?php
// SPDX-License-Identifier: GPL-3.0-only

declare(strict_types=1);

namespace Webwikinger\Plenty\Catalogue;

use Doctrine\DBAL\Connection;
use Doctrine\DBAL\ParameterType;
use RuntimeException;
use Shopware\Core\Defaults;
use Shopware\Core\Framework\Context;
use Shopware\Core\Framework\DataAbstractionLayer\DefinitionInstanceRegistry;
use Shopware\Core\Framework\DataAbstractionLayer\Search\Criteria;
use Shopware\Core\Framework\Uuid\Uuid;

final class CatalogueCategoryImage
{
    public function __construct(private readonly Connection $database, private readonly DefinitionInstanceRegistry $definitions)
    {
    }

    public function inspect(string $id, string $scope, Context $context, ?array $change = null): array
    {
        return $this->database->transactional(function () use ($id, $scope, $context, $change): array {
            $binaryId = Uuid::fromHexToBytes($id);
            $registered = $this->database->fetchAssociative(
                "SELECT LOWER(HEX(scope)) AS scope, LOWER(HEX(media_id)) AS media_id
                 FROM webwikinger_plenty_catalogue_reference WHERE kind = 'category' AND target_id = ? FOR UPDATE",
                [$binaryId], [ParameterType::BINARY]
            );
            if ($registered === false || $registered['scope'] !== $scope) {
                return ['error' => 'catalogue_reference_scope_conflict'];
            }
            $current = $this->database->fetchAssociative(
                'SELECT LOWER(HEX(media_id)) AS media_id FROM category WHERE id = ? AND version_id = ? FOR UPDATE',
                [$binaryId, Uuid::fromHexToBytes(Defaults::LIVE_VERSION)], [ParameterType::BINARY, ParameterType::BINARY]
            );
            if ($current === false) {
                return ['error' => 'catalogue_category_missing'];
            }
            $previous = $current['media_id'];
            $manual = $previous !== null && $previous !== $registered['media_id'];
            $result = ['id' => $id, 'scope' => $scope, 'mediaId' => $previous, 'manual' => $manual, 'changed' => false];
            if ($manual || $change === null || $change['mediaId'] === $previous) {
                return $result;
            }
            if ($change['expectedMediaId'] !== $previous) {
                return ['error' => 'catalogue_category_image_changed'];
            }
            $next = $change['mediaId'];
            if ($next !== null) {
                $media = $this->definitions->getRepository('media')->search(new Criteria([$next]), $context)->first();
                if ($media === null || $media->get('private') || $media->get('fileName') !== 'ww-category-' . $next
                    || !in_array($media->get('mimeType'), ['image/jpeg', 'image/png', 'image/webp'], true)) {
                    return ['error' => 'catalogue_category_media_invalid'];
                }
            }
            $categories = $this->definitions->getRepository('category');
            $categories->update([['id' => $id, 'mediaId' => $next]], $context);
            $category = $categories->search(new Criteria([$id]), $context)->first();
            if ($category === null || $category->get('mediaId') !== $next) {
                throw new RuntimeException('catalogue_category_image_unconfirmed');
            }
            $this->database->executeStatement(
                "UPDATE webwikinger_plenty_catalogue_reference SET media_id = ? WHERE kind = 'category' AND target_id = ?",
                [$next === null ? null : Uuid::fromHexToBytes($next), $binaryId], [ParameterType::BINARY, ParameterType::BINARY]
            );

            return array_replace($result, ['mediaId' => $next, 'changed' => true]);
        });
    }
}

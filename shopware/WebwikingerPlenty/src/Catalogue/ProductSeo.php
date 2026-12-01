<?php
// SPDX-License-Identifier: GPL-3.0-only
declare(strict_types=1);

namespace Webwikinger\Plenty\Catalogue;

use Doctrine\DBAL\Connection;
use RuntimeException;
use Shopware\Core\Content\Seo\Event\SeoUrlUpdateEvent;
use Shopware\Core\Defaults;
use Shopware\Core\Framework\Context;
use Shopware\Core\Framework\DataAbstractionLayer\EntityRepository;
use Shopware\Core\Framework\Uuid\Uuid;
use Symfony\Contracts\EventDispatcher\EventDispatcherInterface;

final class ProductSeo
{
    private const ROUTE = 'frontend.detail.page';
    private const MARKER = 'webwikinger_plenty_seo';

    public function __construct(
        private readonly Connection $database,
        private readonly EntityRepository $urls,
        private readonly EventDispatcherInterface $events
    ) {
    }

    public function apply(string $id, string $number, string $channel, string $scope, string $path, Context $context): array
    {
        $language = $context->getLanguageId();
        $result = $this->database->transactional(function () use ($id, $number, $channel, $scope, $path, $language, $context): array {
            $product = $this->database->fetchAssociative(
                'SELECT product_number, LOWER(HEX(parent_id)) AS parent FROM product WHERE id = UNHEX(?) AND version_id = UNHEX(?) FOR UPDATE',
                [$id, Defaults::LIVE_VERSION]
            );
            if ($product === false || $product['product_number'] !== $number) {
                return ['error' => 'catalogue_product_seo_product_unconfirmed'];
            }
            $languageEnabled = $this->database->fetchOne(
                'SELECT 1 FROM sales_channel AS channel WHERE channel.id = UNHEX(?) AND channel.type_id = UNHEX(?)
                 AND (channel.language_id = UNHEX(?) OR EXISTS (SELECT 1 FROM sales_channel_language
                    WHERE sales_channel_id = channel.id AND language_id = UNHEX(?)))',
                [$channel, Defaults::SALES_CHANNEL_TYPE_STOREFRONT, $language, $language]
            );
            if (!$languageEnabled) {
                return ['error' => 'catalogue_product_seo_channel_language_unavailable'];
            }
            if (!$this->visible($id, $product['parent'], $channel)) {
                return ['error' => 'catalogue_product_seo_visibility_unconfirmed'];
            }
            $current = $this->canonical($id, $channel, $language);
            $marker = self::customFields($current)[self::MARKER] ?? null;
            $owned = is_array($marker) && ($marker['scope'] ?? null) === $scope && ($marker['path'] ?? null) === $current['path'];
            $result = ['id' => $id, 'salesChannelId' => $channel, 'languageId' => $language, 'path' => $path, 'changed' => false];
            if ($current !== false && $current['path'] === $path && !(bool) $current['is_deleted']) {
                return $result;
            }
            if ($current !== false && !$owned && ((bool) $current['is_modified'] || $marker !== null || (bool) $current['is_deleted'])) {
                return ['error' => 'catalogue_product_seo_manual_conflict'];
            }

            $existing = $this->database->fetchAllAssociative(
                'SELECT LOWER(HEX(id)) AS id, LOWER(HEX(sales_channel_id)) AS channel, LOWER(HEX(foreign_key)) AS product,
                        route_name, path_info, custom_fields
                 FROM seo_url WHERE language_id = UNHEX(?) AND seo_path_info = ?
                 AND (sales_channel_id = UNHEX(?) OR sales_channel_id IS NULL) FOR UPDATE',
                [$language, $path, $channel]
            );
            $next = null;
            $internal = '/detail/' . $id;
            foreach ($existing as $candidate) {
                if ($candidate['product'] !== $id || $candidate['route_name'] !== self::ROUTE || $candidate['path_info'] !== $internal) {
                    return ['error' => 'catalogue_product_seo_path_in_use'];
                }
                if ($candidate['channel'] === $channel) {
                    $next = $candidate;
                }
            }
            $fields = self::customFields($next ?? false);
            if (isset($fields[self::MARKER]) && ($fields[self::MARKER]['scope'] ?? null) !== $scope) {
                return ['error' => 'catalogue_product_seo_manual_conflict'];
            }
            $fields[self::MARKER] = ['scope' => $scope, 'path' => $path];
            $nextId = $next['id'] ?? Uuid::randomHex();
            if ($current !== false && $current['id'] !== $nextId) {
                $this->urls->update([['id' => $current['id'], 'isCanonical' => null]], $context);
            }
            $this->urls->upsert([['id' => $nextId, 'foreignKey' => $id, 'salesChannelId' => $channel, 'languageId' => $language,
                'routeName' => self::ROUTE, 'pathInfo' => $internal, 'seoPathInfo' => $path, 'isCanonical' => true,
                'isModified' => true, 'isDeleted' => false, 'customFields' => $fields]], $context);
            $confirmed = $this->canonical($id, $channel, $language);
            if ($confirmed === false || $confirmed['id'] !== $nextId || $confirmed['path'] !== $path || (bool) $confirmed['is_deleted']) {
                throw new RuntimeException('catalogue_product_seo_write_unconfirmed');
            }
            $storedMarker = self::customFields($confirmed)[self::MARKER] ?? null;
            if (($storedMarker['scope'] ?? null) !== $scope || ($storedMarker['path'] ?? null) !== $path) {
                throw new RuntimeException('catalogue_product_seo_ownership_unconfirmed');
            }

            return array_replace($result, ['changed' => true]);
        });
        if ($result['changed'] ?? false) {
            $this->events->dispatch(new SeoUrlUpdateEvent([['routeName' => self::ROUTE, 'foreignKey' => $id,
                'salesChannelId' => $channel, 'languageId' => $language, 'pathInfo' => '/detail/' . $id, 'seoPathInfo' => $path,
                'isCanonical' => true, 'isModified' => true, 'isDeleted' => false]]));
        }

        return $result;
    }

    private function visible(string $id, ?string $parent, string $channel): bool
    {
        $version = Defaults::LIVE_VERSION;
        $direct = $this->database->fetchFirstColumn(
            'SELECT LOWER(HEX(sales_channel_id)) FROM product_visibility WHERE product_id = UNHEX(?) AND product_version_id = UNHEX(?)',
            [$id, $version]
        );
        if ($direct !== [] || $parent === null) {
            return in_array($channel, $direct, true);
        }

        return (bool) $this->database->fetchOne(
            'SELECT 1 FROM product_visibility WHERE product_id = UNHEX(?) AND product_version_id = UNHEX(?) AND sales_channel_id = UNHEX(?)',
            [$parent, $version, $channel]
        );
    }

    private function canonical(string $id, string $channel, string $language): array|false
    {
        return $this->database->fetchAssociative(
            'SELECT LOWER(HEX(id)) AS id, seo_path_info AS path, is_modified, is_deleted, custom_fields FROM seo_url
             WHERE language_id = UNHEX(?) AND sales_channel_id = UNHEX(?) AND foreign_key = UNHEX(?) AND route_name = ?
             AND is_canonical = 1 FOR UPDATE',
            [$language, $channel, $id, self::ROUTE]
        );
    }

    private static function customFields(array|false $row): array
    {
        $decoded = json_decode($row['custom_fields'] ?? '', true);

        return is_array($decoded) ? $decoded : [];
    }
}

<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace WebwikingerShopware\Jobs;

use InvalidArgumentException;

final class ShipmentOrder
{
    public static function saleId(array $source): int
    {
        if (($source['typeId'] ?? null) === 1 && self::validId($source['id'] ?? null)) {
            return $source['id'];
        }
        if (($source['typeId'] ?? null) !== 2) {
            throw new InvalidArgumentException('shipment_source_invalid');
        }
        $parents = array_values(array_filter($source['orderReferences'] ?? [], static fn (array $ref): bool =>
            ($ref['referenceType'] ?? null) === 'parent' && ($ref['orderId'] ?? null) === ($source['id'] ?? null)));
        $saleId = $parents[0]['originOrderId'] ?? null;
        if (count($parents) !== 1 || !self::validId($saleId) || $saleId === ($source['id'] ?? null)) {
            throw new InvalidArgumentException('shipment_source_unverified');
        }

        return $saleId;
    }

    public static function scope(array $source, array $sale): array
    {
        $saleId = self::saleId($source);
        $client = $sale['plentyId'] ?? null;
        $referrer = $sale['referrerId'] ?? null;
        $references = array_values(array_filter($sale['properties'] ?? [], static fn (array $property): bool =>
            ($property['typeId'] ?? null) === 7));
        if (($sale['id'] ?? null) !== $saleId || ($sale['typeId'] ?? null) !== 1 || !self::validId($client)
            || ($source['plentyId'] ?? null) !== $client || (!is_int($referrer) && !is_float($referrer)) || $referrer <= 0
            || count($references) !== 1 || !is_string($references[0]['value'] ?? null)
            || preg_match('/\Aww-sw-([0-9a-f]{32})\z/', $references[0]['value'], $matches) !== 1) {
            throw new InvalidArgumentException('shipment_source_unverified');
        }

        return ['plentyOrderId' => $saleId, 'sourceOrderId' => $source['id'], 'shopwareOrderId' => $matches[1],
            'clientId' => $client, 'referrerId' => (float) $referrer];
    }

    public static function channel(array $scope, array $configuration): ?string
    {
        if (($configuration['exportShipments'] ?? false) !== true || ($configuration['jobs']['orders'] ?? false) !== true
            || $configuration['plentyClientId'] !== $scope['clientId']) {
            return null;
        }
        foreach ($configuration['channelAssignments'] as $assignment) {
            if ((float) $assignment['plentyReferrerId'] === $scope['referrerId']) {
                return $assignment['shopwareSalesChannelId'];
            }
        }

        return null;
    }

    public static function validId($id): bool
    {
        return is_int($id) && $id > 0 && $id <= 2147483647;
    }
}

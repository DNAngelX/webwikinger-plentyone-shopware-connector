<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace WebwikingerShopware\Jobs;

use InvalidArgumentException;
use WebwikingerShopware\Models\LegacyOrderReference;

final class ShipmentOrder
{
    public const STATUS_ACTIONS = ['process', 'complete', 'cancel', 'cancelDelivery', 'returnDelivery'];
    public const QUEUED_STATUS_ACTIONS = [...self::STATUS_ACTIONS, 'payment', 'amazonPayReference'];
    public const DOCUMENT_TYPES = ['invoice', 'delivery_note', 'credit_note', 'reversal_document'];

    public static function saleId(array $source, string $action = 'shipment'): int
    {
        $type = $source['typeId'] ?? null;
        $allowed = match ($action) {
            'shipment', 'cancelDelivery', 'delivery_note' => [1, 2, 13],
            'credit_note', 'payment' => [1, 4],
            'returnDelivery' => [3],
            'process', 'complete', 'cancel', 'invoice', 'reversal_document', 'amazonPayReference' => [1],
            default => [],
        };
        if (!in_array($type, $allowed, true) || !self::validId($source['id'] ?? null)) {
            throw new InvalidArgumentException('shipment_source_invalid');
        }
        if ($type === 1) {
            return $source['id'];
        }
        $parents = array_values(array_filter($source['orderReferences'] ?? [], static fn (array $ref): bool =>
            ($ref['referenceType'] ?? null) === 'parent' && ($ref['orderId'] ?? null) === ($source['id'] ?? null)));
        $saleId = $parents[0]['originOrderId'] ?? null;
        if (count($parents) !== 1 || !self::validId($saleId) || $saleId === ($source['id'] ?? null)) {
            throw new InvalidArgumentException('shipment_source_unverified');
        }

        return $saleId;
    }

    public static function externalOrderNumber(array $sale): ?string
    {
        $references = array_values(array_filter($sale['properties'] ?? [], static fn (array $property): bool =>
            ($property['typeId'] ?? null) === 7));

        return count($references) === 1 && is_string($references[0]['value'] ?? null) ? $references[0]['value'] : null;
    }

    public static function scope(array $source, array $sale, string $action = 'shipment', ?LegacyOrderReference $legacy = null): array
    {
        $saleId = self::saleId($source, $action);
        $client = $sale['plentyId'] ?? null;
        $referrer = $sale['referrerId'] ?? null;
        $reference = self::externalOrderNumber($sale);
        if (($sale['id'] ?? null) !== $saleId || ($sale['typeId'] ?? null) !== 1 || !self::validId($client)
            || ($source['plentyId'] ?? null) !== $client || (!is_int($referrer) && !is_float($referrer)) || $referrer <= 0
            || $reference === null) {
            throw new InvalidArgumentException('shipment_source_unverified');
        }
        $scope = ['plentyOrderId' => $saleId, 'sourceOrderId' => $source['id'],
            'clientId' => $client, 'referrerId' => (float) $referrer, 'sourceStatus' => $source['statusId'] ?? null];
        if (preg_match('/\Aww-sw-([0-9a-f]{32})\z/', $reference, $matches) === 1) {
            $scope['shopwareOrderId'] = $matches[1];
        } elseif ($legacy !== null && $legacy->plentyOrderId === $saleId && $legacy->orderNumber === $reference) {
            $scope += ['shopwareOrderId' => $legacy->shopwareOrderId, 'legacyConnectionKey' => $legacy->connectionKey,
                'legacyInstallationId' => $legacy->installationId, 'legacySalesChannelId' => $legacy->salesChannelId];
        } else {
            throw new InvalidArgumentException('shipment_source_unverified');
        }
        if (in_array($action, ['payment', 'amazonPayReference'], true)) {
            $methods = array_values(array_filter($sale['properties'], static fn (array $property): bool => ($property['typeId'] ?? null) === 3));
            $method = $methods[0]['value'] ?? null;
            if (count($methods) !== 1 || !is_string($method) || preg_match('/\A[1-9][0-9]{0,9}\z/', $method) !== 1) {
                throw new InvalidArgumentException('payment_status_method_unverified');
            }
            $scope['paymentMethod'] = $method;
        }

        return $scope;
    }

    public static function channel(array $scope, array $configuration, string $action = 'shipment'): ?string
    {
        $status = $configuration['orderStatusExports'][$action] ?? null;
        $enabled = match (true) {
            $action === 'shipment' => ($configuration['exportShipments'] ?? false) === true,
            $action === 'payment' => self::paymentStatusEnabled($configuration, $scope['paymentMethod'] ?? null),
            $action === 'amazonPayReference' => ($configuration['exportAmazonPayReference'] ?? false) === true
                && self::amazonPayReferenceEnabled($configuration, $scope['paymentMethod'] ?? null),
            in_array($action, self::DOCUMENT_TYPES, true) => in_array($action, $configuration['orderDocumentExports'] ?? [], true),
            default => $status !== null && is_numeric($scope['sourceStatus']) && (float) $scope['sourceStatus'] === (float) $status,
        };
        if (!$enabled || ($configuration['jobs']['orders'] ?? false) !== true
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

    public static function paymentStatusEnabled(array $configuration, ?string $method = null): bool
    {
        foreach ($configuration['mappings']['payment'] ?? [] as $mapping) {
            if (($mapping['exportPaymentStatus'] ?? false) === true && ($method === null || $mapping['plentyId'] === $method)) {
                return true;
            }
        }

        return false;
    }

    public static function amazonPayReferenceEnabled(array $configuration, ?string $method = null): bool
    {
        foreach ($configuration['mappings']['payment'] ?? [] as $mapping) {
            if (($mapping['providerReferenceType'] ?? null) === 'amazonPay' && ($method === null || $mapping['plentyId'] === $method)) {
                return true;
            }
        }

        return false;
    }

    public static function validId($id): bool
    {
        return is_int($id) && $id > 0 && $id <= 2147483647;
    }
}

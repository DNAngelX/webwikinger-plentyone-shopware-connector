<?php
// SPDX-License-Identifier: GPL-3.0-only

declare(strict_types=1);

namespace Webwikinger\Plenty\Orders;

use Doctrine\DBAL\Connection;
use Doctrine\DBAL\ParameterType;
use Shopware\Core\Checkout\Document\DocumentEntity;
use Shopware\Core\Checkout\Document\Service\DocumentGenerator;
use Shopware\Core\Content\Media\MediaService;
use Shopware\Core\Defaults;
use Shopware\Core\Framework\Context;
use Shopware\Core\Framework\DataAbstractionLayer\EntityRepository;
use Shopware\Core\Framework\DataAbstractionLayer\Search\Criteria;
use Shopware\Core\Framework\Routing\ApiRouteScope;
use Shopware\Core\Framework\Util\Random;
use Shopware\Core\Framework\Uuid\Uuid;
use Shopware\Core\PlatformRequest;
use Shopware\Core\System\SystemConfig\SystemConfigService;
use Symfony\Component\HttpFoundation\JsonResponse;
use Symfony\Component\HttpFoundation\Request;
use Symfony\Component\Routing\Attribute\Route;

#[Route(path: '/api/_action/webwikinger-plenty/v1/orders/{orderId}/source-documents/{sourceId}',
    defaults: [PlatformRequest::ATTRIBUTE_ROUTE_SCOPE => [ApiRouteScope::ID]],
    requirements: ['orderId' => '[a-f0-9]{32}', 'sourceId' => '[1-9][0-9]{0,15}'])]
final class SourceDocumentController
{
    private const TYPES = ['invoice', 'delivery_note', 'credit_note', 'storno'];
    private const MAX_PDF_BYTES = 10 * 1024 * 1024;

    public function __construct(
        private readonly Connection $database,
        private readonly EntityRepository $orders,
        private readonly EntityRepository $documents,
        private readonly MediaService $media,
        private readonly DocumentGenerator $reader,
        private readonly OrderOutbox $outbox,
        private readonly SystemConfigService $configuration,
    ) {
    }

    #[Route(name: 'api.action.webwikinger_plenty.source_document.read', methods: ['GET'], defaults: ['_acl' => ['order:read', 'document:read']])]
    public function read(string $orderId, string $sourceId, Request $request, Context $context): JsonResponse
    {
        $scope = $this->scope($orderId, $request, $context);
        if ($scope === null) {
            return self::failure('document_destination_unverified', 409);
        }
        $document = $this->getDocument($orderId, $sourceId, $context);
        if ($document === null) {
            return self::failure('document_receipt_missing', 404);
        }

        $receipt = $this->receipt($document, $orderId, $sourceId, $scope['plentyOrderId'], $context);

        return $receipt === null ? self::failure('document_receipt_conflict', 409) : new JsonResponse($receipt);
    }

    #[Route(name: 'api.action.webwikinger_plenty.source_document.attach', methods: ['PUT'],
        defaults: ['_acl' => ['order:read', 'order:update', 'document:read', 'document:create', 'media:create']])]
    public function attach(string $orderId, string $sourceId, Request $request, Context $context): JsonResponse
    {
        $type = $request->query->getString('type');
        $date = $request->query->getString('date');
        $invoiceSource = $request->query->getString('invoiceSourceId');
        $dateTime = \DateTimeImmutable::createFromFormat(\DateTimeInterface::ATOM, $date);
        if (!in_array($type, self::TYPES, true) || !$dateTime || $dateTime->format(\DateTimeInterface::ATOM) !== $date
            || ($type === 'storno' ? preg_match('/\A[1-9][0-9]{0,15}\z/', $invoiceSource) !== 1 || $invoiceSource === $sourceId : $invoiceSource !== '')
            || $request->headers->get('Content-Type') !== 'application/pdf') {
            return self::failure('document_input_invalid', 422);
        }
        $scope = $this->scope($orderId, $request, $context);
        if ($scope === null) {
            return self::failure('document_destination_unverified', 409);
        }
        $content = $request->getContent();
        if (strlen($content) > self::MAX_PDF_BYTES) {
            return self::failure('document_pdf_too_large', 413);
        }
        if (!str_starts_with($content, '%PDF-') || !str_contains(substr($content, -1024), '%%EOF')) {
            return self::failure('document_pdf_invalid', 422);
        }
        $checksum = hash('sha256', $content);

        return $this->database->transactional(function () use ($orderId, $sourceId, $scope, $type, $date, $invoiceSource, $context, $content, $checksum): JsonResponse {
            $channel = $this->database->fetchOne('SELECT sales_channel_id FROM `order` WHERE id = ? AND version_id = ? FOR UPDATE',
                [Uuid::fromHexToBytes($orderId), Uuid::fromHexToBytes(Defaults::LIVE_VERSION)], [ParameterType::BINARY, ParameterType::BINARY]);
            if ($channel !== Uuid::fromHexToBytes($scope['channel'])) {
                return self::failure('document_destination_unverified', 409);
            }
            $existing = $this->getDocument($orderId, $sourceId, $context);
            if ($existing !== null) {
                $receipt = $this->receipt($existing, $orderId, $sourceId, $scope['plentyOrderId'], $context);
                return $receipt !== null && $receipt['sha256'] === $checksum && $receipt['type'] === $type
                    && $receipt['date'] === $date && $receipt['invoiceSourceId'] === ($invoiceSource ?: null)
                    ? new JsonResponse($receipt + ['changed' => false]) : self::failure('document_receipt_conflict', 409);
            }
            $invoice = null;
            if ($invoiceSource !== '') {
                $invoice = $this->getDocument($orderId, $invoiceSource, $context);
                $receipt = $invoice === null ? null : $this->receipt($invoice, $orderId, $invoiceSource, $scope['plentyOrderId'], $context);
                if ($receipt === null || $receipt['type'] !== 'invoice') {
                    return self::failure('document_invoice_missing', 409);
                }
            }
            $typeId = $this->database->fetchOne('SELECT LOWER(HEX(id)) FROM document_type WHERE technical_name = ?', [$type]);
            if (!is_string($typeId) || !Uuid::isValid($typeId)) {
                return self::failure('document_type_unavailable', 409);
            }
            $documentId = self::identifier($orderId, $sourceId);
            $number = 'WW-' . $sourceId . '-' . substr($documentId, 0, 12);
            $orderVersion = $invoice?->getOrderVersionId() ?? $this->orders->createVersion($orderId, $context, 'document');
            $mediaId = $context->scope(Context::SYSTEM_SCOPE, fn (Context $system): string =>
                $this->media->saveFile($content, 'pdf', 'application/pdf', $number, $system, 'document'));
            $this->documents->create([[
                'id' => $documentId, 'orderId' => $orderId, 'orderVersionId' => $orderVersion,
                'documentTypeId' => $typeId, 'documentMediaFileId' => $mediaId,
                'referencedDocumentId' => $invoice?->getId(), 'static' => true, 'sent' => false,
                'deepLinkCode' => Random::getAlphanumericString(32),
                'config' => ['documentNumber' => $number, 'documentDate' => $date, 'filenamePrefix' => $type . '_',
                    'webwikingerSource' => ['id' => $sourceId, 'plentyOrderId' => $scope['plentyOrderId'],
                        'sha256' => $checksum, 'invoiceSourceId' => $invoiceSource ?: null]],
            ]], $context);
            $document = $this->getDocument($orderId, $sourceId, $context);
            $receipt = $document === null ? null : $this->receipt($document, $orderId, $sourceId, $scope['plentyOrderId'], $context);
            if ($receipt === null) {
                throw new \RuntimeException('Imported document could not be verified.');
            }

            return new JsonResponse($receipt + ['changed' => true]);
        });
    }

    private function scope(string $orderId, Request $request, Context $context): ?array
    {
        $channel = $request->query->getString('salesChannelId');
        $plentyOrderId = $request->query->getString('plentyOrderId');
        if ($context->getVersionId() !== Defaults::LIVE_VERSION || !Uuid::isValid($channel)
            || preg_match('/\A[1-9][0-9]{0,30}\z/', $plentyOrderId) !== 1) {
            return null;
        }
        $order = $this->outbox->reference($orderId);
        if ($order === null || $order['plentyOrderId'] !== $plentyOrderId || $order['salesChannelId'] !== $channel
            || !$this->configuration->getBool(OrderPlacedSubscriber::CONFIG_KEY, $channel)) {
            return null;
        }

        return ['channel' => $channel, 'plentyOrderId' => $plentyOrderId];
    }

    private static function identifier(string $orderId, string $sourceId): string
    {
        return substr(hash('sha256', 'webwikinger-plenty-source-document:' . $orderId . ':' . $sourceId), 0, 32);
    }

    private function getDocument(string $orderId, string $sourceId, Context $context): ?DocumentEntity
    {
        $criteria = (new Criteria([self::identifier($orderId, $sourceId)]))->addAssociation('documentType');

        return $this->documents->search($criteria, $context)->getEntities()->first();
    }

    private function receipt(DocumentEntity $document, string $orderId, string $sourceId, string $plentyOrderId, Context $context): ?array
    {
        $config = $document->getConfig();
        $source = $config['webwikingerSource'] ?? [];
        $type = $document->getDocumentType()?->getTechnicalName();
        $invoice = $source['invoiceSourceId'] ?? null;
        if ($document->getOrderId() !== $orderId || !$document->isStatic() || !$document->getDocumentMediaFileId()
            || !in_array($type, self::TYPES, true) || ($source['id'] ?? null) !== $sourceId || ($source['plentyOrderId'] ?? null) !== $plentyOrderId
            || !is_string($source['sha256'] ?? null) || ($invoice === null ? $document->getReferencedDocumentId() !== null
                : !is_string($invoice) || $document->getReferencedDocumentId() !== self::identifier($orderId, $invoice))) {
            return null;
        }
        $pdf = $this->reader->readDocument($document->getId(), $context);
        if ($pdf === null || !hash_equals($source['sha256'], hash('sha256', $pdf->getContent()))) {
            return null;
        }

        return ['orderId' => $orderId, 'documentId' => $document->getId(), 'sourceId' => $sourceId,
            'type' => $type, 'date' => $config['documentDate'] ?? null, 'sha256' => $source['sha256'], 'invoiceSourceId' => $invoice];
    }

    private static function failure(string $error, int $status): JsonResponse
    {
        return new JsonResponse(['error' => $error], $status);
    }
}

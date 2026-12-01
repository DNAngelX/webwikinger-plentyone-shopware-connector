<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace WebwikingerShopware\Jobs;

use InvalidArgumentException;
use Plenty\Modules\Document\Contracts\DocumentRepositoryContract;
use Plenty\Modules\Document\Models\Document;

class OrderDocumentSource
{
    private const MAX_ENCODED_PDF_BYTES = 13981016;

    public function __construct(private DocumentRepositoryContract $documents)
    {
    }

    public function recent(int $orderId, string $type): int
    {
        $document = $this->documents->findRecentOrderDocument($orderId, $type, true);
        if (!ShipmentOrder::validId($document?->id) || $document->type !== $type) {
            throw new InvalidArgumentException('document_source_unverified');
        }

        return $document->id;
    }

    public function get(int $orderId, int $documentId, string $type): Document
    {
        $document = $this->documents->findById($documentId, [], ['references']);
        if (!$document || $document->id !== $documentId || $document->type !== $type) {
            throw new InvalidArgumentException('document_source_unverified');
        }
        $orders = [];
        foreach ($document->references ?? [] as $reference) {
            if ($reference->type === 'order') {
                $orders[] = (string) $reference->value;
            }
        }
        if (array_values(array_unique($orders)) !== [(string) $orderId]) {
            throw new InvalidArgumentException('document_source_unverified');
        }

        return $document;
    }

    public function pdf(int $orderId, int $documentId, string $type): array
    {
        $document = $this->get($orderId, $documentId, $type);
        if ($document->status !== 'done') {
            throw new InvalidArgumentException('document_source_not_ready');
        }
        $encoded = $document->content;
        if (!is_string($encoded) || $encoded === '' || strlen($encoded) > self::MAX_ENCODED_PDF_BYTES) {
            throw new InvalidArgumentException('document_pdf_unavailable');
        }
        $invoiceId = null;
        if ($type === 'reversal_document') {
            $invoiceId = $document->cancels?->id;
            if (!ShipmentOrder::validId($invoiceId)) {
                throw new InvalidArgumentException('document_invoice_source_missing');
            }
            $this->get($orderId, $invoiceId, 'invoice');
        }

        return ['documentId' => $documentId, 'documentType' => $type, 'sourceOrderId' => $orderId,
            'date' => (string) $document->displayDate, 'pdf' => $encoded, 'invoiceDocumentId' => $invoiceId];
    }
}

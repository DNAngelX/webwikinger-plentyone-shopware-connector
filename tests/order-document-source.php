<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace Plenty\Modules\Document\Models {
    class Document
    {
        public function __construct(
            public int $id,
            public string $type,
            public array $references,
            public string $status = 'done',
            public string $content = 'cGRm',
            public string $displayDate = '2025-01-02T03:04:05+00:00',
            public ?self $cancels = null,
        ) {
        }
    }
}

namespace Plenty\Modules\Document\Contracts {
    use Plenty\Modules\Document\Models\Document;

    class DocumentRepositoryContract
    {
        public array $rows = [];

        public function findById(int $id, array $columns, array $with): ?Document
        {
            if ($with !== ['references']) {
                throw new \RuntimeException('Document ownership must be loaded.');
            }

            return $this->rows[$id] ?? null;
        }

        public function findRecentOrderDocument(int $orderId, string $type, bool $includePending): ?Document
        {
            if ($orderId !== 39 || $type !== 'reversal_document' || !$includePending) {
                throw new \RuntimeException('Requested an unexpected recent document.');
            }

            return $this->rows[2];
        }
    }
}

namespace {
    use Plenty\Modules\Document\Contracts\DocumentRepositoryContract;
    use Plenty\Modules\Document\Models\Document;
    use WebwikingerShopware\Jobs\OrderDocumentSource;

    require __DIR__ . '/domain.php';
    require __DIR__ . '/../src/Jobs/OrderDocumentSource.php';

    $documents = new DocumentRepositoryContract();
    $source = new OrderDocumentSource($documents);
    $owner = (object) ['type' => 'order', 'value' => '39'];
    $differentOrder = (object) ['type' => 'order', 'value' => '40'];
    $invoice = new Document(1, 'invoice', [$owner]);
    $reversal = new Document(2, 'reversal_document', [$owner], 'pending', cancels: $invoice);
    $documents->rows = [1 => $invoice, 2 => $reversal];

    same(2, $source->recent(39, 'reversal_document'), 'The event records the exact newly pending document ID.');
    rejected(fn () => $source->pdf(39, 2, 'reversal_document'), 'document_source_not_ready');
    $reversal->status = 'done';
    same(1, $source->pdf(39, 2, 'reversal_document')['invoiceDocumentId'], 'Use the actual cancelled invoice reference.');
    $reversal->references[] = $differentOrder;
    rejected(fn () => $source->pdf(39, 2, 'reversal_document'), 'document_source_unverified');
    $reversal->references = [$owner];
    $invoice->references = [$differentOrder];
    rejected(fn () => $source->pdf(39, 2, 'reversal_document'), 'document_source_unverified');
    $reversal->cancels = null;
    rejected(fn () => $source->pdf(39, 2, 'reversal_document'), 'document_invoice_source_missing');
}

<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace WebwikingerShopware\Jobs;

use InvalidArgumentException;
use Plenty\Modules\EventProcedures\Events\EventProceduresTriggered;
use Plenty\Plugin\Log\Loggable;

class ShipmentProcedure
{
    use Loggable;

    public function __construct(private ShipmentRepository $shipments)
    {
    }

    public function queue(EventProceduresTriggered $event): void
    {
        $this->capture($event, 'shipment');
    }

    public function processOrder(EventProceduresTriggered $event): void
    {
        $this->capture($event, 'process');
    }

    public function completeOrder(EventProceduresTriggered $event): void
    {
        $this->capture($event, 'complete');
    }

    public function cancelOrder(EventProceduresTriggered $event): void
    {
        $this->capture($event, 'cancel');
    }

    public function cancelDelivery(EventProceduresTriggered $event): void
    {
        $this->capture($event, 'cancelDelivery');
    }

    public function returnDelivery(EventProceduresTriggered $event): void
    {
        $this->capture($event, 'returnDelivery');
    }

    public function paymentStatus(EventProceduresTriggered $event): void
    {
        $this->capture($event, 'payment');
    }

    public function amazonPayReference(EventProceduresTriggered $event): void
    {
        $this->capture($event, 'amazonPayReference');
    }

    public function invoice(EventProceduresTriggered $event): void
    {
        $this->captureDocument($event, 'invoice');
    }

    public function deliveryNote(EventProceduresTriggered $event): void
    {
        $this->captureDocument($event, 'delivery_note');
    }

    public function creditNote(EventProceduresTriggered $event): void
    {
        $this->captureDocument($event, 'credit_note');
    }

    public function reversalDocument(EventProceduresTriggered $event): void
    {
        $this->captureDocument($event, 'reversal_document');
    }

    private function captureDocument(EventProceduresTriggered $event, string $type): void
    {
        $id = $event->getOrder()?->id;
        if (!ShipmentOrder::validId($id)) {
            return;
        }
        try {
            $documentId = pluginApp(OrderDocumentSource::class)->recent($id, $type);
            $this->shipments->queue(null, $id, '', $type, $documentId);
        } catch (InvalidArgumentException $exception) {
            $this->getLogger(__METHOD__)->warning('Order document could not be queued', ['sourceOrderId' => $id,
                'type' => $type, 'reason' => $exception->getMessage()]);
        }
    }

    private function capture(EventProceduresTriggered $event, string $action): void
    {
        $id = $event->getOrder()?->id;
        if (!ShipmentOrder::validId($id)) {
            return;
        }
        try {
            $requestKey = substr(hash('sha256', uniqid((string) $id, true)), 0, 32);
            $this->shipments->queue(null, $id, $requestKey, $action);
        } catch (InvalidArgumentException $exception) {
            $this->getLogger(__METHOD__)->warning('Order update could not be queued', ['sourceOrderId' => $id, 'action' => $action,
                'reason' => $exception->getMessage()]);
        }
    }
}

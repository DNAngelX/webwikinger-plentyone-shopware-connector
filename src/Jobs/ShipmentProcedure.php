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
        $id = $event->getOrder()?->id;
        if (!ShipmentOrder::validId($id)) {
            return;
        }
        try {
            $requestKey = substr(hash('sha256', uniqid((string) $id, true)), 0, 32);
            $this->shipments->queue(null, $id, $requestKey);
        } catch (InvalidArgumentException $exception) {
            $this->getLogger(__METHOD__)->warning('Shipment could not be queued', ['sourceOrderId' => $id,
                'reason' => $exception->getMessage()]);
        }
    }
}

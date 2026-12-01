<?php
// SPDX-License-Identifier: GPL-3.0-only

declare(strict_types=1);

namespace Webwikinger\Plenty\Orders;

use Psr\Log\LoggerInterface;
use Shopware\Core\Checkout\Cart\Event\CheckoutOrderPlacedEvent;
use Shopware\Core\System\SystemConfig\SystemConfigService;
use Symfony\Component\EventDispatcher\EventSubscriberInterface;
use Throwable;

final class OrderPlacedSubscriber implements EventSubscriberInterface
{
    public const CONFIG_KEY = 'WebwikingerPlenty.config.captureOrders';

    public function __construct(
        private readonly SystemConfigService $configuration,
        private readonly OrderOutbox $outbox,
        private readonly LoggerInterface $logger,
    ) {
    }

    public static function getSubscribedEvents(): array
    {
        return [CheckoutOrderPlacedEvent::class => 'onOrderPlaced'];
    }

    public function onOrderPlaced(CheckoutOrderPlacedEvent $event): void
    {
        $channelId = $event->getOrder()->getSalesChannelId();
        $orderId = $event->getOrderId();
        try {
            if ($this->configuration->getBool(self::CONFIG_KEY, $channelId)) {
                $this->outbox->enqueue($orderId, $channelId);
            }
        } catch (Throwable) {
            // The order already exists. Keep checkout successful and allow manual recovery.
            $this->logger->error('Webwikinger PlentyONE could not queue a placed order.', ['orderId' => $orderId]);
        }
    }
}

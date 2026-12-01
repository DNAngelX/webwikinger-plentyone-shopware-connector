<?php
// SPDX-License-Identifier: GPL-3.0-only

declare(strict_types=1);

namespace Webwikinger\Plenty\Orders;

use Doctrine\DBAL\Connection;
use Doctrine\DBAL\ParameterType;
use Shopware\Core\Checkout\Order\Aggregate\OrderDelivery\OrderDeliveryDefinition;
use Shopware\Core\Checkout\Order\Aggregate\OrderDelivery\OrderDeliveryStates;
use Shopware\Core\Checkout\Order\OrderDefinition;
use Shopware\Core\Defaults;
use Shopware\Core\Framework\Context;
use Shopware\Core\Framework\DataAbstractionLayer\EntityRepository;
use Shopware\Core\Framework\Routing\ApiRouteScope;
use Shopware\Core\Framework\Uuid\Uuid;
use Shopware\Core\PlatformRequest;
use Shopware\Core\System\StateMachine\StateMachineRegistry;
use Shopware\Core\System\StateMachine\Transition;
use Shopware\Core\System\SystemConfig\SystemConfigService;
use Symfony\Component\HttpFoundation\JsonResponse;
use Symfony\Component\HttpFoundation\Request;
use Symfony\Component\Routing\Attribute\Route;

#[Route(path: '/api/_action/webwikinger-plenty/v1', defaults: [PlatformRequest::ATTRIBUTE_ROUTE_SCOPE => [ApiRouteScope::ID]])]
final class ShipmentController
{
    private const ORDER_TRANSITIONS = ['in_progress' => 'process', 'completed' => 'complete', 'cancelled' => 'cancel'];
    private const DELIVERY_TRANSITIONS = ['cancelled' => 'cancel', 'returned' => 'retour'];

    public function __construct(
        private readonly Connection $database,
        private readonly EntityRepository $deliveries,
        private readonly StateMachineRegistry $states,
        private readonly OrderOutbox $outbox,
        private readonly SystemConfigService $configuration,
    ) {
    }

    #[Route(path: '/orders/{orderId}/shipment', name: 'api.action.webwikinger_plenty.shipment',
        defaults: ['_acl' => ['order:read', 'order:update', 'order_delivery:update']], requirements: ['orderId' => '[a-f0-9]{32}'], methods: ['PUT'])]
    public function apply(string $orderId, Request $request, Context $context): JsonResponse
    {
        $input = json_decode($request->getContent(), true);
        $channel = $input['salesChannelId'] ?? null;
        $expectedDelivery = $input['deliveryId'] ?? null;
        $plentyOrderId = $input['plentyOrderId'] ?? null;
        $tracking = $input['trackingCodes'] ?? null;
        $desired = $input['deliveryState'] ?? null;
        if ($context->getVersionId() !== Defaults::LIVE_VERSION || !is_string($channel) || !Uuid::isValid($channel)
            || !is_string($expectedDelivery) || !Uuid::isValid($expectedDelivery)
            || !is_string($plentyOrderId) || preg_match('/\A[1-9][0-9]{0,30}\z/', $plentyOrderId) !== 1
            || !in_array($desired, [OrderDeliveryStates::STATE_SHIPPED, OrderDeliveryStates::STATE_PARTIALLY_SHIPPED], true)
            || !is_array($tracking) || array_values($tracking) !== $tracking || count($tracking) > 100) {
            return new JsonResponse(['error' => 'shipment_input_invalid'], 422);
        }
        foreach ($tracking as $code) {
            if (!is_string($code) || $code !== trim($code) || preg_match('/\A[^\x00-\x1F\x7F]{1,128}\z/u', $code) !== 1) {
                return new JsonResponse(['error' => 'shipment_tracking_invalid'], 422);
            }
        }
        if (!$this->hasReceipt($orderId, $channel, $plentyOrderId)) {
            return new JsonResponse(['error' => 'shipment_destination_unverified'], 409);
        }

        return $this->database->transactional(function () use ($orderId, $channel, $expectedDelivery, $tracking, $desired, $context): JsonResponse {
            $id = Uuid::fromHexToBytes($orderId);
            $version = Uuid::fromHexToBytes($context->getVersionId());
            $orderState = $this->lockOrder($id, $version, $channel);
            if ($orderState === null) {
                return new JsonResponse(['error' => 'shipment_destination_unverified'], 409);
            }
            if (!in_array($orderState, ['open', 'in_progress', 'completed'], true)) {
                return new JsonResponse(['error' => 'shipment_delivery_state_conflict'], 409);
            }
            $delivery = $this->lockDelivery($id, $version);
            if ($delivery === null) {
                return new JsonResponse(['error' => 'shipment_delivery_not_unique'], 409);
            }
            $deliveryId = Uuid::fromBytesToHex($delivery['id']);
            if ($deliveryId !== $expectedDelivery) {
                return new JsonResponse(['error' => 'shipment_destination_unverified'], 409);
            }
            $state = $this->database->fetchOne('SELECT technical_name FROM state_machine_state WHERE id = ?',
                [$delivery['state_id']], [ParameterType::BINARY]);
            if (!in_array($state, [OrderDeliveryStates::STATE_OPEN, OrderDeliveryStates::STATE_PARTIALLY_SHIPPED,
                OrderDeliveryStates::STATE_SHIPPED], true)) {
                return new JsonResponse(['error' => 'shipment_delivery_state_conflict'], 409);
            }
            $existing = json_decode($delivery['tracking_codes'] ?? '[]', true, 512, JSON_THROW_ON_ERROR) ?? [];
            if (!is_array($existing) || array_values($existing) !== $existing) {
                return new JsonResponse(['error' => 'shipment_tracking_invalid'], 409);
            }
            $merged = array_merge($existing, array_values(array_unique(array_diff($tracking, $existing))));
            $advance = $state !== $desired && $state !== OrderDeliveryStates::STATE_SHIPPED;
            if ($merged !== $existing) {
                $this->deliveries->update([['id' => $deliveryId, 'trackingCodes' => $merged]], $context);
            }
            if ($advance) {
                $action = $desired === OrderDeliveryStates::STATE_SHIPPED ? 'ship' : 'ship_partially';
                $this->states->transition(new Transition(OrderDeliveryDefinition::ENTITY_NAME, $deliveryId, $action, 'stateId'), $context);
            }

            return new JsonResponse(['orderId' => $orderId, 'deliveryId' => $deliveryId, 'deliveryState' => $advance ? $desired : $state,
                'trackingCodes' => $merged, 'changed' => $advance || $merged !== $existing]);
        });
    }

    #[Route(path: '/orders/{orderId}/status', name: 'api.action.webwikinger_plenty.order_status',
        defaults: ['_acl' => ['order:read', 'order:update']], requirements: ['orderId' => '[a-f0-9]{32}'], methods: ['PUT'])]
    public function orderStatus(string $orderId, Request $request, Context $context): JsonResponse
    {
        return $this->status($orderId, $request, $context, false);
    }

    #[Route(path: '/orders/{orderId}/delivery-status', name: 'api.action.webwikinger_plenty.delivery_status',
        defaults: ['_acl' => ['order:read', 'order_delivery:update']], requirements: ['orderId' => '[a-f0-9]{32}'], methods: ['PUT'])]
    public function deliveryStatus(string $orderId, Request $request, Context $context): JsonResponse
    {
        return $this->status($orderId, $request, $context, true);
    }

    private function status(string $orderId, Request $request, Context $context, bool $isDelivery): JsonResponse
    {
        $input = json_decode($request->getContent(), true);
        $channel = $input['salesChannelId'] ?? null;
        $plentyOrderId = $input['plentyOrderId'] ?? null;
        $desired = $input['state'] ?? null;
        $expectedDelivery = $input['deliveryId'] ?? null;
        $transitions = $isDelivery ? self::DELIVERY_TRANSITIONS : self::ORDER_TRANSITIONS;
        if ($context->getVersionId() !== Defaults::LIVE_VERSION || !is_string($channel) || !Uuid::isValid($channel)
            || !is_string($plentyOrderId) || preg_match('/\A[1-9][0-9]{0,30}\z/', $plentyOrderId) !== 1
            || !is_string($desired) || !isset($transitions[$desired])
            || ($isDelivery && (!is_string($expectedDelivery) || !Uuid::isValid($expectedDelivery)))) {
            return new JsonResponse(['error' => 'order_status_input_invalid'], 422);
        }
        if (!$this->hasReceipt($orderId, $channel, $plentyOrderId)) {
            return new JsonResponse(['error' => 'order_status_destination_unverified'], 409);
        }

        return $this->database->transactional(function () use ($orderId, $channel, $expectedDelivery, $desired, $transitions, $context, $isDelivery): JsonResponse {
            $id = Uuid::fromHexToBytes($orderId);
            $version = Uuid::fromHexToBytes($context->getVersionId());
            $current = $this->lockOrder($id, $version, $channel);
            if ($current === null) {
                return new JsonResponse(['error' => 'order_status_destination_unverified'], 409);
            }
            if ($isDelivery) {
                $delivery = $this->lockDelivery($id, $version);
                if ($delivery === null) {
                    return new JsonResponse(['error' => 'shipment_delivery_not_unique'], 409);
                }
                if (Uuid::fromBytesToHex($delivery['id']) !== $expectedDelivery) {
                    return new JsonResponse(['error' => 'order_status_destination_unverified'], 409);
                }
                $current = $this->database->fetchOne('SELECT technical_name FROM state_machine_state WHERE id = ?',
                    [$delivery['state_id']], [ParameterType::BINARY]);
            }
            $entity = $isDelivery ? OrderDeliveryDefinition::ENTITY_NAME : OrderDefinition::ENTITY_NAME;
            $entityId = $isDelivery ? $expectedDelivery : $orderId;
            $changed = $current !== $desired;
            if ($changed) {
                $action = $transitions[$desired];
                $available = $this->states->getAvailableTransitions($entity, $entityId, 'stateId', $context);
                $allowed = array_filter($available, static fn ($transition): bool => $transition->getActionName() === $action
                    && $transition->getToStateMachineState()?->getTechnicalName() === $desired);
                if (count($allowed) !== 1) {
                    return new JsonResponse(['error' => 'order_status_transition_unavailable'], 409);
                }
                $result = $this->states->transition(new Transition($entity, $entityId, $action, 'stateId'), $context);
                if ($result->get('toPlace')?->getTechnicalName() !== $desired) {
                    throw new \RuntimeException('The Shopware order status did not match the confirmed transition.');
                }
            }

            return new JsonResponse(['orderId' => $orderId, 'entityId' => $entityId, 'state' => $desired, 'changed' => $changed]);
        });
    }

    private function hasReceipt(string $orderId, string $channel, string $plentyOrderId): bool
    {
        $reference = $this->outbox->reference($orderId);

        return $reference !== null && $reference['salesChannelId'] === $channel && $reference['plentyOrderId'] === $plentyOrderId
            && $this->configuration->getBool(OrderPlacedSubscriber::CONFIG_KEY, $channel);
    }

    private function lockOrder(string $id, string $version, string $channel): ?string
    {
        $row = $this->database->fetchAssociative('SELECT shop_order.sales_channel_id, state.technical_name FROM `order` AS shop_order
            INNER JOIN state_machine_state AS state ON state.id = shop_order.state_id
            WHERE shop_order.id = ? AND shop_order.version_id = ? FOR UPDATE',
            [$id, $version], [ParameterType::BINARY, ParameterType::BINARY]);

        return $row !== false && $row['sales_channel_id'] === Uuid::fromHexToBytes($channel) ? $row['technical_name'] : null;
    }

    private function lockDelivery(string $id, string $version): ?array
    {
        $rows = $this->database->fetchAllAssociative('SELECT id, state_id, tracking_codes FROM order_delivery
            WHERE order_id = ? AND order_version_id = ? AND version_id = ? LIMIT 2 FOR UPDATE',
            [$id, $version, $version], [ParameterType::BINARY, ParameterType::BINARY, ParameterType::BINARY]);

        return count($rows) === 1 ? $rows[0] : null;
    }
}

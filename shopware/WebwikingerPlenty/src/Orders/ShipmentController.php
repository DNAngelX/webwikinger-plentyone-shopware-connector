<?php
// SPDX-License-Identifier: GPL-3.0-only

declare(strict_types=1);

namespace Webwikinger\Plenty\Orders;

use Doctrine\DBAL\Connection;
use Doctrine\DBAL\ParameterType;
use Shopware\Core\Checkout\Order\Aggregate\OrderDelivery\OrderDeliveryDefinition;
use Shopware\Core\Checkout\Order\Aggregate\OrderDelivery\OrderDeliveryStates;
use Shopware\Core\Checkout\Order\Aggregate\OrderTransaction\OrderTransactionDefinition;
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
    private const PAYMENT_TRANSITIONS = ['paid_partially' => ['paid_partially', 'pay_partially'], 'paid' => ['paid', 'pay'],
        'refunded_partially' => ['refund_partially'], 'refunded' => ['refund']];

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

    #[Route(path: '/orders/{orderId}/payment-status', name: 'api.action.webwikinger_plenty.payment_status',
        defaults: ['_acl' => ['order:read', 'order_transaction:read', 'order_transaction:update']],
        requirements: ['orderId' => '[a-f0-9]{32}'], methods: ['PUT'])]
    public function paymentStatus(string $orderId, Request $request, Context $context): JsonResponse
    {
        $input = json_decode($request->getContent(), true);
        $channel = $input['salesChannelId'] ?? null;
        $plentyOrderId = $input['plentyOrderId'] ?? null;
        $transactionId = $input['transactionId'] ?? null;
        $method = $input['paymentMethodId'] ?? null;
        $currency = $input['currency'] ?? null;
        $grossMinor = $input['grossMinor'] ?? null;
        $desired = $input['state'] ?? null;
        $invalid = new JsonResponse(['error' => 'payment_status_destination_unverified'], 409);
        if ($context->getVersionId() !== Defaults::LIVE_VERSION || !is_string($plentyOrderId)
            || preg_match('/\A[1-9][0-9]{0,30}\z/', $plentyOrderId) !== 1
            || !is_string($channel) || !Uuid::isValid($channel) || !is_string($transactionId) || !Uuid::isValid($transactionId)
            || !is_string($method) || !Uuid::isValid($method) || !is_string($currency) || preg_match('/\A[A-Z]{3}\z/', $currency) !== 1
            || !is_int($grossMinor) || $grossMinor < 1 || $grossMinor > 99999999999 || !is_string($desired)
            || !isset(self::PAYMENT_TRANSITIONS[$desired])) {
            return new JsonResponse(['error' => 'payment_status_input_invalid'], 422);
        }
        if (!$this->hasReceipt($orderId, $channel, $plentyOrderId)) {
            return $invalid;
        }

        return $this->database->transactional(function () use ($orderId, $channel, $transactionId, $method, $currency, $grossMinor, $desired, $context, $invalid): JsonResponse {
            $id = Uuid::fromHexToBytes($orderId);
            $version = Uuid::fromHexToBytes($context->getVersionId());
            $orderState = $this->lockOrder($id, $version, $channel);
            if ($orderState === null || ($orderState === 'cancelled' && str_starts_with($desired, 'paid'))) {
                return $invalid;
            }
            $order = $this->database->fetchAssociative('SELECT shop_order.amount_total, shop_order.primary_order_transaction_id, currency.iso_code
                FROM `order` AS shop_order INNER JOIN currency ON currency.id = shop_order.currency_id
                WHERE shop_order.id = ? AND shop_order.version_id = ?', [$id, $version], [ParameterType::BINARY, ParameterType::BINARY]);
            $found = $this->database->fetchAllAssociative('SELECT id, payment_method_id, state_id, amount FROM order_transaction
                WHERE order_id = ? AND order_version_id = ? AND version_id = ? LIMIT 2 FOR UPDATE',
                [$id, $version, $version], [ParameterType::BINARY, ParameterType::BINARY, ParameterType::BINARY]);
            if (count($found) !== 1) {
                return new JsonResponse(['error' => 'payment_status_transaction_not_unique'], 409);
            }
            $transaction = $found[0];
            $transactionBytes = Uuid::fromHexToBytes($transactionId);
            $amount = json_decode($transaction['amount'], true, 512, JSON_THROW_ON_ERROR)['totalPrice'] ?? null;
            if ($order === false || $order['iso_code'] !== $currency || $transaction['id'] !== $transactionBytes
                || ($order['primary_order_transaction_id'] !== null && $order['primary_order_transaction_id'] !== $transactionBytes)
                || $transaction['payment_method_id'] !== Uuid::fromHexToBytes($method)
                || !is_numeric($amount) || abs((float) $amount * 100 - $grossMinor) > 0.0001
                || abs((float) $order['amount_total'] * 100 - $grossMinor) > 0.0001) {
                return $invalid;
            }
            if ($this->database->fetchOne('SELECT 1 FROM order_transaction_capture
                WHERE order_transaction_id = ? AND order_transaction_version_id = ? LIMIT 1 FOR UPDATE',
                [$transactionBytes, $version], [ParameterType::BINARY, ParameterType::BINARY]) !== false) {
                return new JsonResponse(['error' => 'payment_status_provider_owned'], 409);
            }
            $current = $this->database->fetchOne('SELECT technical_name FROM state_machine_state WHERE id = ?',
                [$transaction['state_id']], [ParameterType::BINARY]);
            $changed = $current !== $desired;
            if ($changed && !$this->transitionTo(OrderTransactionDefinition::ENTITY_NAME, $transactionId, self::PAYMENT_TRANSITIONS[$desired], $desired, $context)) {
                return new JsonResponse(['error' => 'payment_status_transition_unavailable'], 409);
            }

            return new JsonResponse(['orderId' => $orderId, 'entityId' => $transactionId, 'state' => $desired, 'changed' => $changed]);
        });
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
            if ($changed && !$this->transitionTo($entity, $entityId, [$transitions[$desired]], $desired, $context)) {
                return new JsonResponse(['error' => 'order_status_transition_unavailable'], 409);
            }

            return new JsonResponse(['orderId' => $orderId, 'entityId' => $entityId, 'state' => $desired, 'changed' => $changed]);
        });
    }

    private function transitionTo(string $entity, string $entityId, array $actions, string $desired, Context $context): bool
    {
        $available = $this->states->getAvailableTransitions($entity, $entityId, 'stateId', $context);
        foreach ($actions as $action) {
            $matches = array_filter($available, static fn ($transition): bool => $transition->getActionName() === $action
                && $transition->getToStateMachineState()?->getTechnicalName() === $desired);
            if (count($matches) !== 1) {
                continue;
            }
            $result = $this->states->transition(new Transition($entity, $entityId, $action, 'stateId'), $context);
            if ($result->get('toPlace')?->getTechnicalName() !== $desired) {
                throw new \RuntimeException('The Shopware status did not match the confirmed transition.');
            }

            return true;
        }

        return false;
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

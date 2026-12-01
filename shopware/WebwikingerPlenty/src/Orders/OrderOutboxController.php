<?php
// SPDX-License-Identifier: GPL-3.0-only

declare(strict_types=1);

namespace Webwikinger\Plenty\Orders;

use Shopware\Core\Checkout\Order\OrderEntity;
use Shopware\Core\Defaults;
use Shopware\Core\Framework\Context;
use Shopware\Core\Framework\DataAbstractionLayer\EntityRepository;
use Shopware\Core\Framework\DataAbstractionLayer\Search\Criteria;
use Shopware\Core\Framework\Routing\ApiRouteScope;
use Shopware\Core\PlatformRequest;
use Shopware\Core\System\SystemConfig\SystemConfigService;
use Symfony\Component\HttpFoundation\JsonResponse;
use Symfony\Component\HttpFoundation\Request;
use Symfony\Component\Routing\Attribute\Route;

#[Route(
    path: '/api/_action/webwikinger-plenty/v1',
    defaults: [PlatformRequest::ATTRIBUTE_ROUTE_SCOPE => [ApiRouteScope::ID]]
)]
final class OrderOutboxController
{
    private const ID_PATTERN = '[a-f0-9]{32}';

    public function __construct(
        private readonly EntityRepository $orders,
        private readonly SystemConfigService $configuration,
        private readonly OrderOutbox $outbox,
        private readonly OrderAddressOutbox $addressChanges,
        private readonly OrderPaymentMethodOutbox $paymentMethodChanges,
        private readonly OrderCancellationOutbox $cancellations,
    ) {
    }

    #[Route(path: '/health', name: 'api.action.webwikinger_plenty.health',
        defaults: ['_acl' => ['order:read']], methods: ['GET'])]
    public function health(): JsonResponse
    {
        return new JsonResponse(['protocol' => 1, 'orderOutbox' => true, 'orderPayments' => true, 'orderCaptures' => true, 'orderRefunds' => true,
            'orderAddressChanges' => true, 'orderPaymentMethodChanges' => true, 'orderCancellations' => true, 'orderBackendLink' => true]);
    }

    #[Route(path: '/channels/{salesChannelId}/pending-payments', name: 'api.action.webwikinger_plenty.pending_payments',
        defaults: ['_acl' => ['order:read']], requirements: ['salesChannelId' => self::ID_PATTERN], methods: ['GET'])]
    public function pendingPayments(string $salesChannelId, Request $request): JsonResponse
    {
        return $this->paymentQueue($salesChannelId, $request, 'payments');
    }

    #[Route(path: '/channels/{salesChannelId}/pending-captures', name: 'api.action.webwikinger_plenty.pending_captures',
        defaults: ['_acl' => ['order:read']], requirements: ['salesChannelId' => self::ID_PATTERN], methods: ['GET'])]
    public function pendingCaptures(string $salesChannelId, Request $request): JsonResponse
    {
        return $this->paymentQueue($salesChannelId, $request, 'captures');
    }

    #[Route(path: '/channels/{salesChannelId}/pending-refunds', name: 'api.action.webwikinger_plenty.pending_refunds',
        defaults: ['_acl' => ['order:read']], requirements: ['salesChannelId' => self::ID_PATTERN], methods: ['GET'])]
    public function pendingRefunds(string $salesChannelId, Request $request): JsonResponse
    {
        return $this->paymentQueue($salesChannelId, $request, 'refunds');
    }

    #[Route(path: '/channels/{salesChannelId}/pending-address-changes', name: 'api.action.webwikinger_plenty.pending_address_changes',
        defaults: ['_acl' => ['order:read']], requirements: ['salesChannelId' => self::ID_PATTERN], methods: ['GET'])]
    public function pendingAddressChanges(string $salesChannelId, Request $request): JsonResponse
    {
        return $this->pendingChanges($salesChannelId, $request, $this->addressChanges, 'order_address');
    }

    #[Route(path: '/channels/{salesChannelId}/pending-payment-method-changes', name: 'api.action.webwikinger_plenty.pending_payment_method_changes',
        defaults: ['_acl' => ['order:read']], requirements: ['salesChannelId' => self::ID_PATTERN], methods: ['GET'])]
    public function pendingPaymentMethodChanges(string $salesChannelId, Request $request): JsonResponse
    {
        return $this->pendingChanges($salesChannelId, $request, $this->paymentMethodChanges, 'order_payment_method');
    }

    #[Route(path: '/channels/{salesChannelId}/pending-cancellation-changes', name: 'api.action.webwikinger_plenty.pending_cancellations',
        defaults: ['_acl' => ['order:read']], requirements: ['salesChannelId' => self::ID_PATTERN], methods: ['GET'])]
    public function pendingCancellations(string $salesChannelId, Request $request): JsonResponse
    {
        return $this->pendingChanges($salesChannelId, $request, $this->cancellations, 'order_cancellation');
    }

    #[Route(path: '/channels/{salesChannelId}/orders/{orderId}/cancellation-source', name: 'api.action.webwikinger_plenty.cancellation_source',
        defaults: ['_acl' => ['order:read']], requirements: ['salesChannelId' => self::ID_PATTERN, 'orderId' => self::ID_PATTERN], methods: ['GET'])]
    public function cancellationSource(string $salesChannelId, string $orderId): JsonResponse
    {
        $enabled = $this->configuration->getBool(OrderPlacedSubscriber::CONFIG_KEY, $salesChannelId);
        return new JsonResponse(['orderId' => $orderId, 'salesChannelId' => $salesChannelId,
            'sourceVersion' => $enabled ? $this->cancellations->sourceVersion($salesChannelId, $orderId) : null]);
    }

    private function pendingChanges(string $salesChannelId, Request $request, OrderChangeOutbox $outbox, string $kind): JsonResponse
    {
        $limit = filter_var($request->query->get('limit', '50'), FILTER_VALIDATE_INT, ['options' => ['min_range' => 1, 'max_range' => 100]]);
        $after = filter_var($request->query->get('after', '0'), FILTER_VALIDATE_INT, ['options' => ['min_range' => 0]]);
        if ($limit === false || $after === false) {
            return new JsonResponse(['error' => 'invalid_' . $kind . '_queue_query'], 400);
        }
        $enabled = $this->configuration->getBool(OrderPlacedSubscriber::CONFIG_KEY, $salesChannelId);
        return new JsonResponse(['salesChannelId' => $salesChannelId, 'enabled' => $enabled]
            + ($enabled ? $outbox->pending($salesChannelId, $limit, $after) : ['entries' => [], 'nextCursor' => null]));
    }

    #[Route(path: '/orders/{orderId}/address-changes/confirm', name: 'api.action.webwikinger_plenty.confirm_address_change',
        defaults: ['_acl' => ['order:read', 'order:update']], requirements: ['orderId' => self::ID_PATTERN], methods: ['PUT'])]
    public function confirmAddressChange(string $orderId, Request $request, Context $context): JsonResponse
    {
        return $this->confirmChange($orderId, $request, $context, $this->addressChanges, 'order_address');
    }

    #[Route(path: '/orders/{orderId}/payment-method-changes/confirm', name: 'api.action.webwikinger_plenty.confirm_payment_method_change',
        defaults: ['_acl' => ['order:read', 'order:update']], requirements: ['orderId' => self::ID_PATTERN], methods: ['PUT'])]
    public function confirmPaymentMethodChange(string $orderId, Request $request, Context $context): JsonResponse
    {
        return $this->confirmChange($orderId, $request, $context, $this->paymentMethodChanges, 'order_payment_method');
    }

    #[Route(path: '/orders/{orderId}/cancellation-changes/confirm', name: 'api.action.webwikinger_plenty.confirm_cancellation',
        defaults: ['_acl' => ['order:read', 'order:update']], requirements: ['orderId' => self::ID_PATTERN], methods: ['PUT'])]
    public function confirmCancellation(string $orderId, Request $request, Context $context): JsonResponse
    {
        return $this->confirmChange($orderId, $request, $context, $this->cancellations, 'order_cancellation');
    }

    private function confirmChange(string $orderId, Request $request, Context $context, OrderChangeOutbox $outbox, string $kind): JsonResponse
    {
        $input = json_decode($request->getContent(), true);
        $channel = $input['salesChannelId'] ?? null;
        $target = $input['plentyOrderId'] ?? null;
        $source = $input['sourceVersion'] ?? null;
        if (!is_string($channel) || preg_match('/\A' . self::ID_PATTERN . '\z/', $channel) !== 1
            || !is_string($target) || preg_match('/\A[1-9][0-9]{0,15}\z/', $target) !== 1
            || !is_string($source) || preg_match('/\A[a-f0-9]{64}\z/', $source) !== 1) {
            return new JsonResponse(['error' => 'invalid_' . $kind . '_confirmation'], 422);
        }
        if ($context->getVersionId() !== Defaults::LIVE_VERSION
            || !$this->configuration->getBool(OrderPlacedSubscriber::CONFIG_KEY, $channel)
            || !$outbox->confirm($channel, $orderId, $target, $source)) {
            return new JsonResponse(['error' => $kind . '_confirmation_conflict'], 409);
        }

        return new JsonResponse(['orderId' => $orderId, 'salesChannelId' => $channel, 'plentyOrderId' => $target, 'sourceVersion' => $source]);
    }

    private function paymentQueue(string $salesChannelId, Request $request, string $kind): JsonResponse
    {
        $limit = filter_var($request->query->get('limit', '50'), FILTER_VALIDATE_INT, [
            'options' => ['min_range' => 1, 'max_range' => 100],
        ]);
        $after = filter_var($request->query->get('after', '0'), FILTER_VALIDATE_INT, ['options' => ['min_range' => 0]]);
        $methodList = $request->query->get('methods', '');
        $methods = explode(',', $methodList, 101);
        if ($limit === false || $after === false || count($methods) > 100
            || preg_match('/\A' . self::ID_PATTERN . '(?:,' . self::ID_PATTERN . ')*\z/', $methodList) !== 1) {
            return new JsonResponse(['error' => 'invalid_payment_queue_query'], 400);
        }
        $enabled = $this->configuration->getBool(OrderPlacedSubscriber::CONFIG_KEY, $salesChannelId);
        $entries = ['entries' => [], 'nextCursor' => null];
        if ($enabled) {
            $methods = array_unique($methods);
            $entries = match ($kind) {
                'payments' => $this->outbox->pendingPayments($salesChannelId, $methods, $limit, $after),
                'captures' => $this->outbox->pendingCaptures($salesChannelId, $methods, $limit, $after),
                'refunds' => $this->outbox->pendingRefunds($salesChannelId, $methods, $limit, $after),
            };
        }

        return new JsonResponse(['salesChannelId' => $salesChannelId, 'enabled' => $enabled] + $entries);
    }

    #[Route(path: '/channels/{salesChannelId}/pending-orders', name: 'api.action.webwikinger_plenty.pending_orders',
        defaults: ['_acl' => ['order:read']], requirements: ['salesChannelId' => self::ID_PATTERN], methods: ['GET'])]
    public function pending(string $salesChannelId, Request $request): JsonResponse
    {
        $limit = filter_var($request->query->get('limit', '50'), FILTER_VALIDATE_INT, [
            'options' => ['min_range' => 1, 'max_range' => 100],
        ]);
        if ($limit === false) {
            return new JsonResponse(['error' => 'invalid_limit'], 400);
        }
        $after = filter_var($request->query->get('after', '0'), FILTER_VALIDATE_INT, [
            'options' => ['min_range' => 0],
        ]);
        if ($after === false) {
            return new JsonResponse(['error' => 'invalid_order_cursor'], 400);
        }
        $enabled = $this->configuration->getBool(OrderPlacedSubscriber::CONFIG_KEY, $salesChannelId);

        return new JsonResponse([
            'salesChannelId' => $salesChannelId,
            'enabled' => $enabled,
        ] + ($enabled ? $this->outbox->pending($salesChannelId, $limit, $after) : ['entries' => [], 'nextCursor' => null]));
    }

    #[Route(path: '/channels/{salesChannelId}/order-overview', name: 'api.action.webwikinger_plenty.order_overview',
        defaults: ['_acl' => ['order:read']], requirements: ['salesChannelId' => self::ID_PATTERN], methods: ['GET'])]
    public function overview(string $salesChannelId, Request $request): JsonResponse
    {
        $status = $request->query->get('status', 'all');
        if (!in_array($status, ['all', 'pending', 'confirmed'], true)) {
            return new JsonResponse(['error' => 'invalid_order_status'], 400);
        }
        $limit = filter_var($request->query->get('limit', '25'), FILTER_VALIDATE_INT, [
            'options' => ['min_range' => 1, 'max_range' => 100],
        ]);
        if ($limit === false) {
            return new JsonResponse(['error' => 'invalid_limit'], 400);
        }
        $before = null;
        if ($request->query->has('before')) {
            $before = filter_var($request->query->get('before'), FILTER_VALIDATE_INT, [
                'options' => ['min_range' => 1],
            ]);
            if ($before === false) {
                return new JsonResponse(['error' => 'invalid_order_cursor'], 400);
            }
        }

        return new JsonResponse([
            'salesChannelId' => $salesChannelId,
            'enabled' => $this->configuration->getBool(OrderPlacedSubscriber::CONFIG_KEY, $salesChannelId),
        ] + $this->outbox->overview($salesChannelId, $status, $limit, $before));
    }

    #[Route(path: '/channels/{salesChannelId}/legacy-order-candidates', name: 'api.action.webwikinger_plenty.legacy_order_candidates',
        defaults: ['_acl' => ['order:read']], requirements: ['salesChannelId' => self::ID_PATTERN], methods: ['GET'])]
    public function legacyCandidates(string $salesChannelId, Request $request, Context $context): JsonResponse
    {
        if ($context->getVersionId() !== Defaults::LIVE_VERSION) {
            return new JsonResponse(['error' => 'live_order_required'], 409);
        }
        $limit = filter_var($request->query->get('limit', '25'), FILTER_VALIDATE_INT, [
            'options' => ['min_range' => 1, 'max_range' => 100],
        ]);
        if ($limit === false) {
            return new JsonResponse(['error' => 'invalid_limit'], 400);
        }
        $before = $request->query->get('before');
        if ($before !== null && (!is_string($before) || preg_match('/\A' . self::ID_PATTERN . '\z/', $before) !== 1)) {
            return new JsonResponse(['error' => 'invalid_order_cursor'], 400);
        }

        return new JsonResponse(['salesChannelId' => $salesChannelId] + $this->outbox->legacyCandidates($salesChannelId, $limit, $before));
    }

    #[Route(path: '/orders/{orderId}', name: 'api.action.webwikinger_plenty.order_reference',
        defaults: ['_acl' => ['order:read']], requirements: ['orderId' => self::ID_PATTERN], methods: ['GET'])]
    public function reference(string $orderId): JsonResponse
    {
        $reference = $this->outbox->reference($orderId);

        return $reference === null
            ? new JsonResponse(['error' => 'order_not_queued'], 404)
            : new JsonResponse($reference);
    }

    #[Route(path: '/orders/{orderId}/legacy-reference', name: 'api.action.webwikinger_plenty.legacy_order_source',
        defaults: ['_acl' => ['order:read']], requirements: ['orderId' => self::ID_PATTERN], methods: ['GET'])]
    public function legacySource(string $orderId): JsonResponse
    {
        $reference = $this->outbox->legacySource($orderId);
        if ($reference === null) {
            return new JsonResponse(['error' => 'legacy_order_reference_missing'], 404);
        }

        return isset($reference['conflict'])
            ? new JsonResponse(['error' => 'legacy_order_reference_conflict'], 409)
            : new JsonResponse($reference);
    }

    #[Route(path: '/orders/{orderId}/legacy-reference', name: 'api.action.webwikinger_plenty.adopt_legacy_order',
        defaults: ['_acl' => ['order:read', 'order:update']], requirements: ['orderId' => self::ID_PATTERN], methods: ['PUT'])]
    public function adoptLegacy(string $orderId, Request $request, Context $context): JsonResponse
    {
        if ($context->getVersionId() !== Defaults::LIVE_VERSION) {
            return new JsonResponse(['error' => 'live_order_required'], 409);
        }
        $input = json_decode($request->getContent(), true);
        $channel = $input['salesChannelId'] ?? null;
        $client = $input['plentyClientId'] ?? null;
        $plentyOrder = $input['plentyOrderId'] ?? null;
        $number = $input['orderNumber'] ?? null;
        $system = $input['plentySystemId'] ?? null;
        if (!is_string($channel) || preg_match('/\A' . self::ID_PATTERN . '\z/', $channel) !== 1
            || !is_int($client) || $client < 1 || $client > 2147483647
            || !is_int($plentyOrder) || $plentyOrder < 1 || $plentyOrder > 2147483647 || !self::validSystemId($system)
            || !is_string($number) || strlen($number) > 120 || $number === '' || trim($number) !== $number
            || preg_match('/[\x00-\x1f\x7f]/', $number) === 1) {
            return new JsonResponse(['error' => 'invalid_legacy_order_reference'], 422);
        }
        $reference = $this->outbox->adoptLegacy($orderId, $channel, $client, $plentyOrder, $number, $system);

        return $reference === null
            ? new JsonResponse(['error' => 'legacy_order_reference_conflict'], 409)
            : new JsonResponse($reference);
    }

    #[Route(path: '/orders/{orderId}/queue', name: 'api.action.webwikinger_plenty.queue_order',
        defaults: ['_acl' => ['order:read', 'order:update']], requirements: ['orderId' => self::ID_PATTERN], methods: ['POST'])]
    public function enqueue(string $orderId, Request $request, Context $context): JsonResponse
    {
        if ($context->getVersionId() !== Defaults::LIVE_VERSION) {
            return new JsonResponse(['error' => 'live_order_required'], 409);
        }
        $expectedChannel = $request->query->get('salesChannelId');
        if ($expectedChannel !== null && !preg_match('/\A' . self::ID_PATTERN . '\z/', $expectedChannel)) {
            return new JsonResponse(['error' => 'invalid_sales_channel'], 400);
        }
        $order = $this->orders->search(new Criteria([$orderId]), $context)->first();
        if (!$order instanceof OrderEntity) {
            return new JsonResponse(['error' => 'order_not_found'], 404);
        }
        $channelId = $order->getSalesChannelId();
        if ($expectedChannel !== null && $channelId !== $expectedChannel) {
            return new JsonResponse(['error' => 'order_sales_channel_mismatch'], 409);
        }
        if (!$this->configuration->getBool(OrderPlacedSubscriber::CONFIG_KEY, $channelId)) {
            return new JsonResponse(['error' => 'order_capture_disabled'], 409);
        }
        $this->outbox->enqueue($orderId, $channelId);

        return $this->reference($orderId);
    }

    #[Route(path: '/orders/{orderId}/confirm', name: 'api.action.webwikinger_plenty.confirm_order',
        defaults: ['_acl' => ['order:update']], requirements: ['orderId' => self::ID_PATTERN], methods: ['PUT'])]
    public function confirm(string $orderId, Request $request, Context $context): JsonResponse
    {
        $body = json_decode($request->getContent(), true);
        $plentyOrderId = $body['plentyOrderId'] ?? null;
        if (!is_string($plentyOrderId) || !preg_match('/\A[1-9][0-9]{0,30}\z/', $plentyOrderId)) {
            return new JsonResponse(['error' => 'invalid_plenty_order_id'], 400);
        }
        $system = $body['plentySystemId'] ?? null;
        $channel = $body['salesChannelId'] ?? null;
        if (!self::validSystemId($system) || (($channel !== null || $system !== null)
            && (!is_string($channel) || preg_match('/\A' . self::ID_PATTERN . '\z/', $channel) !== 1))) {
            return new JsonResponse(['error' => 'invalid_order_backend_link'], 422);
        }
        if ($context->getVersionId() !== Defaults::LIVE_VERSION) {
            return new JsonResponse(['error' => 'live_order_required'], 409);
        }
        $reference = $this->outbox->confirm($orderId, $plentyOrderId, $channel, $system);
        if ($reference === null) {
            return new JsonResponse(['error' => 'order_not_queued'], 404);
        }
        if ($reference['plentyOrderId'] !== $plentyOrderId || ($channel !== null && $reference['salesChannelId'] !== $channel)
            || ($system !== null && ($reference['plentySystemId'] ?? null) !== $system)) {
            return new JsonResponse(['error' => 'order_already_confirmed'], 409);
        }

        return new JsonResponse($reference);
    }

    private static function validSystemId($value): bool
    {
        return $value === null || (is_int($value) && $value >= 1 && $value <= 2147483647);
    }

    #[Route(path: '/orders/{orderId}/payments/{transactionId}/confirm', name: 'api.action.webwikinger_plenty.confirm_payment',
        defaults: ['_acl' => ['order:update']], requirements: ['orderId' => self::ID_PATTERN, 'transactionId' => self::ID_PATTERN], methods: ['PUT'])]
    public function confirmPayment(string $orderId, string $transactionId, Request $request): JsonResponse
    {
        return $this->confirmReceipt($orderId, $transactionId, $request, false);
    }

    #[Route(path: '/orders/{orderId}/captures/{captureId}/confirm', name: 'api.action.webwikinger_plenty.confirm_capture',
        defaults: ['_acl' => ['order:update']], requirements: ['orderId' => self::ID_PATTERN, 'captureId' => self::ID_PATTERN], methods: ['PUT'])]
    public function confirmCapture(string $orderId, string $captureId, Request $request): JsonResponse
    {
        return $this->confirmReceipt($orderId, $captureId, $request, true);
    }

    private function confirmReceipt(string $orderId, string $recordId, Request $request, bool $capture): JsonResponse
    {
        $body = json_decode($request->getContent(), true);
        $plentyOrderId = $body['plentyOrderId'] ?? null;
        if (!is_string($plentyOrderId) || !preg_match('/\A[1-9][0-9]{0,30}\z/', $plentyOrderId)) {
            return new JsonResponse(['error' => 'invalid_plenty_order_id'], 400);
        }
        $receipt = $capture ? $this->outbox->confirmCapture($orderId, $recordId, $plentyOrderId)
            : $this->outbox->confirmPayment($orderId, $recordId, $plentyOrderId);

        return $receipt === null ? new JsonResponse(['error' => 'payment_confirmation_conflict'], 409) : new JsonResponse($receipt);
    }

    #[Route(path: '/orders/{orderId}/refunds/{refundId}/confirm', name: 'api.action.webwikinger_plenty.confirm_refund',
        defaults: ['_acl' => ['order:update']], requirements: ['orderId' => self::ID_PATTERN, 'refundId' => self::ID_PATTERN], methods: ['PUT'])]
    public function confirmRefund(string $orderId, string $refundId, Request $request): JsonResponse
    {
        $body = json_decode($request->getContent(), true);
        $plentyOrderId = $body['plentyOrderId'] ?? null;
        $plentyCreditNoteId = $body['plentyCreditNoteId'] ?? null;
        foreach ([$plentyOrderId, $plentyCreditNoteId] as $id) {
            if (!is_string($id) || !preg_match('/\A[1-9][0-9]{0,30}\z/', $id)) {
                return new JsonResponse(['error' => 'invalid_refund_target_id'], 400);
            }
        }
        if ($plentyOrderId === $plentyCreditNoteId) {
            return new JsonResponse(['error' => 'invalid_refund_target_id'], 400);
        }
        $receipt = $this->outbox->confirmRefund($orderId, $refundId, $plentyOrderId, $plentyCreditNoteId);

        return $receipt === null ? new JsonResponse(['error' => 'refund_confirmation_conflict'], 409) : new JsonResponse($receipt);
    }
}

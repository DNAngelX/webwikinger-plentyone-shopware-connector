// SPDX-License-Identifier: GPL-3.0-only

import template from './orders.html.twig';
import './orders.css';
import deDE from './snippet/de-DE.json';
import enGB from './snippet/en-GB.json';

const { ApiService } = Shopware.Classes;

class WebwikingerPlentyService extends ApiService {
    constructor(httpClient, loginService) {
        super(httpClient, loginService, '_action/webwikinger-plenty/v1', 'application/json');
    }

    overview(channel, status, before) {
        if (status === 'legacy') {
            return this.httpClient.get(`${this.getApiBasePath()}/channels/${channel}/legacy-order-candidates`, {
                headers: this.getBasicHeaders(),
                params: { before: before ?? undefined },
            }).then(ApiService.handleResponse);
        }
        return this.httpClient.get(`${this.getApiBasePath()}/channels/${channel}/order-overview`, {
            headers: this.getBasicHeaders(),
            params: { status, before: before ?? undefined },
        }).then(ApiService.handleResponse);
    }

    queue(orderId, salesChannelId) {
        return this.httpClient.post(`${this.getApiBasePath()}/orders/${orderId}/queue`, {}, {
            headers: this.getBasicHeaders(),
            params: { salesChannelId },
        }).then(ApiService.handleResponse);
    }
}

Shopware.Application.addServiceProvider('webwikingerPlentyService', (container) => {
    const { httpClient } = Shopware.Application.getContainer('init');
    return new WebwikingerPlentyService(httpClient, container.loginService);
});

Shopware.Component.register('webwikinger-plenty-orders', {
    template,
    inject: ['acl', 'repositoryFactory', 'webwikingerPlentyService'],

    data() {
        return {
            channel: null,
            status: 'all',
            report: null,
            cursors: [null],
            requestNumber: 0,
            isLoading: false,
            isQueuing: false,
            orderNumber: '',
            loadError: false,
            queueMessage: '',
            queueError: false,
            legacyOrderIds: [],
        };
    },

    computed: {
        canQueue() {
            return this.acl.can('order.editor');
        },
        orderRepository() {
            return this.repositoryFactory.create('order');
        },
    },

    methods: {
        changeChannel(channel) {
            this.channel = channel;
            this.orderNumber = '';
            this.queueMessage = '';
            this.refresh();
        },
        refresh() {
            this.cursors = [null];
            return this.load();
        },
        async load() {
            const request = ++this.requestNumber;
            this.report = null;
            this.legacyOrderIds = [];
            this.loadError = false;
            this.isLoading = this.channel !== null;
            if (!this.isLoading) return;

            try {
                const report = await this.webwikingerPlentyService.overview(this.channel, this.status, this.cursors.at(-1));
                if (request === this.requestNumber) this.report = report;
            } catch {
                if (request === this.requestNumber) this.loadError = true;
            } finally {
                if (request === this.requestNumber) this.isLoading = false;
            }
        },
        nextPage() {
            if (!this.report?.nextCursor) return;
            this.cursors.push(this.report.nextCursor);
            return this.load();
        },
        previousPage() {
            if (this.cursors.length < 2) return;
            this.cursors.pop();
            return this.load();
        },
        downloadLegacyOrders() {
            if (this.status !== 'legacy' || !this.channel || !this.legacyOrderIds.length) return;
            const selection = { salesChannelId: this.channel, orderIds: this.legacyOrderIds };
            const url = URL.createObjectURL(new Blob([JSON.stringify(selection, null, 2) + '\n'], { type: 'application/json' }));
            const link = document.createElement('a');
            link.href = url;
            link.download = 'plentyone-legacy-orders.json';
            link.click();
            setTimeout(() => URL.revokeObjectURL(url), 1000);
        },
        async queueOrder() {
            const channel = this.channel;
            const orderNumber = this.orderNumber.trim();
            if (!channel || !orderNumber || this.isQueuing || !this.canQueue || !this.report?.enabled) return;

            this.isQueuing = true;
            this.queueMessage = '';
            this.queueError = false;
            try {
                const { Criteria } = Shopware.Data;
                const criteria = new Criteria(1, 2);
                criteria.addFilter(Criteria.equals('salesChannelId', channel));
                criteria.addFilter(Criteria.equals('orderNumber', orderNumber));
                const { data: ids } = await this.orderRepository.searchIds(criteria);
                if (this.channel !== channel) return;
                if (ids.length !== 1) {
                    this.queueError = true;
                    this.queueMessage = this.$t('webwikinger-plenty.noUniqueOrder');
                    return;
                }

                const reference = await this.webwikingerPlentyService.queue(ids[0], channel);
                if (this.channel !== channel) return;
                this.queueMessage = this.$t(reference.plentyOrderId
                    ? 'webwikinger-plenty.alreadyTransferred'
                    : 'webwikinger-plenty.queued');
                this.orderNumber = '';
                await this.refresh();
            } catch (error) {
                if (this.channel !== channel) return;
                const code = error.response?.data?.error;
                const message = {
                    order_capture_disabled: 'captureDisabled',
                    order_sales_channel_mismatch: 'channelMismatch',
                }[code] ?? 'queueFailed';
                this.queueError = true;
                this.queueMessage = this.$t('webwikinger-plenty.' + message);
                if (code === 'order_capture_disabled') await this.refresh();
            } finally {
                this.isQueuing = false;
            }
        },
        formatTime(value) {
            if (!value) return '—';
            const utc = value.replace(' ', 'T') + 'Z';
            return Shopware.Utils.format.date(utc, { month: 'short' }) || value;
        },
        plentyOrderUrl(entry) {
            const { plentyOrderId, plentySystemId } = entry;
            if (!Number.isInteger(plentySystemId) || plentySystemId < 1 || plentySystemId > 2147483647
                || typeof plentyOrderId !== 'string' || !/^[1-9][0-9]{0,30}$/.test(plentyOrderId)) return null;
            return `https://p${plentySystemId}.my.plentysystems.com/plenty/terra/order/order-ui/${plentyOrderId}`;
        },
    },
});

Shopware.Module.register('webwikinger-plenty', {
    type: 'plugin',
    name: 'WebwikingerPlenty',
    title: 'webwikinger-plenty.menu',
    color: '#315b79',
    icon: 'regular-shopping-bag',
    snippets: { 'de-DE': deDE, 'en-GB': enGB },
    routes: {
        orders: {
            component: 'webwikinger-plenty-orders',
            path: 'orders',
            meta: { privilege: 'order.viewer' },
        },
    },
    navigation: [{
        id: 'webwikinger-plenty-orders',
        parent: 'sw-order',
        path: 'webwikinger.plenty.orders',
        label: 'webwikinger-plenty.menu',
        privilege: 'order.viewer',
        position: 100,
    }],
});

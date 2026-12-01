// SPDX-License-Identifier: GPL-3.0-only

(() => {
    const panel = document.getElementById('image-queue');
    const form = document.getElementById('image-queue-filters');
    const status = document.getElementById('image-queue-status');
    const results = document.getElementById('image-queue-results');
    const rows = document.getElementById('image-queue-rows');
    const previous = document.getElementById('image-queue-prev');
    const next = document.getElementById('image-queue-next');
    const stateLabels = { waiting_for_product: 'Wartet auf Produkt', ready: 'Bereit', failed: 'Fehlgeschlagen',
        confirmed: 'Bestätigt', detach_ready: 'Zuordnung wird entfernt' };
    const locale = new Intl.DateTimeFormat('de-DE', { dateStyle: 'short', timeStyle: 'short' });
    let view = null;

    window.showImageQueueConnection = key => {
        if (view?.key === key) return;
        view = key ? { key, revision: null, page: 1, total: 0, filters: {}, busy: false, requests: new Map() } : null;
        panel.hidden = !view;
        form.reset();
        rows.replaceChildren();
        results.hidden = true;
        status.textContent = '';
        controls();
    };

    function controls() {
        for (const control of form.elements) control.disabled = !view || view.busy;
        previous.disabled = !view || view.busy || view.page <= 1;
        next.disabled = !view || view.busy || view.page * 25 >= view.total;
        for (const button of rows.querySelectorAll('button[data-retry]')) button.disabled = !view || view.busy;
    }

    function issueLink(variationId) {
        const issues = document.getElementById('issue-filters');
        issues.reset();
        issues.elements.namedItem('variationId').value = variationId;
        document.getElementById('issues').scrollIntoView({ block: 'start' });
        issues.requestSubmit();
    }

    function action(text, handler) {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = text;
        button.addEventListener('click', handler);
        return button;
    }

    function render(result) {
        if (view.revision !== result.revision) view.requests.clear();
        view.revision = result.revision;
        view.page = result.page;
        view.total = result.total;
        rows.replaceChildren();
        for (const product of result.products) {
            const row = rows.insertRow();
            row.insertCell().textContent = product.productNumber;
            const identity = row.insertCell();
            const id = document.createElement('div');
            id.textContent = 'Variante ' + product.variationId;
            const shopware = document.createElement('code');
            shopware.textContent = product.productId;
            identity.append(id, shopware);
            const list = document.createElement('ul');
            for (const image of product.entries) {
                const item = document.createElement('li');
                item.textContent = 'Bild ' + image.imageId + ' · ' + stateLabels[image.state];
                if (image.error) {
                    const error = document.createElement('small');
                    error.textContent = ' · ' + issueExplanation(image.error);
                    error.title = image.error;
                    item.append(error);
                }
                list.append(item);
            }
            row.insertCell().append(list);
            const actions = row.insertCell();
            if (product.retryStatus) {
                const progress = document.createElement('div');
                progress.textContent = product.retryStatus === 'running' ? 'Bildwiederholung in Arbeit' : 'Bildwiederholung vorgemerkt';
                actions.append(progress);
            } else if (result.status === 'active' && product.entries.some(image => image.state !== 'confirmed')) {
                const retry = action('Bilder erneut einplanen', () => enqueue(product.variationId));
                retry.dataset.retry = 'true';
                actions.append(retry);
            }
            if (product.entries.some(image => image.state === 'failed' || image.state === 'waiting_for_product')) {
                actions.append(action('Katalogfehler zur Variante', () => issueLink(product.variationId)));
            }
        }
        results.hidden = result.total === 0;
        if (result.observedAt === null) {
            status.textContent = result.revision ? 'Für diese Revision hat der Relay noch keinen Bildstatus gemeldet.' : 'Für diese Verbindung ist kein Entwurf freigegeben.';
        } else {
            status.textContent = result.total + ' Produktziele · Seite ' + result.page + ' · Letzte Meldung '
                + locale.format(new Date(result.observedAt * 1000));
        }
    }

    function path(current) {
        return '/connections/' + encodeURIComponent(current.key) + '/image-queue';
    }

    async function read(page) {
        const current = view;
        if (!current || current.busy) return;
        current.busy = true;
        controls();
        status.textContent = 'Bildstatus wird geladen …';
        try {
            const query = new URLSearchParams({ ...current.filters, page: String(page) });
            const result = await api(path(current) + '?' + query);
            if (view === current) render(result);
        } catch (error) {
            if (view === current) status.textContent = error.message;
        } finally {
            current.busy = false;
            if (view === current) controls();
        }
    }

    async function enqueue(variationId) {
        const current = view;
        if (!current?.revision || current.busy) return;
        const requestKey = current.requests.get(variationId) ?? crypto.randomUUID().replaceAll('-', '');
        current.requests.set(variationId, requestKey);
        current.busy = true;
        controls();
        status.textContent = 'Bildwiederholung wird vorgemerkt …';
        let queued = false;
        try {
            await api(path(current) + '/retries', { revision: current.revision, requestKey, variationIds: [variationId] });
            queued = true;
            current.requests.delete(variationId);
        } catch (error) {
            if (view === current) status.textContent = error.message;
        } finally {
            current.busy = false;
            if (view === current) controls();
        }
        if (queued && view === current) await read(current.page);
    }

    form.addEventListener('submit', event => {
        event.preventDefault();
        if (!view) return;
        view.filters = Object.fromEntries([...new FormData(form)].filter(([, value]) => value !== ''));
        read(1);
    });
    previous.addEventListener('click', () => read(view.page - 1));
    next.addEventListener('click', () => read(view.page + 1));
})();

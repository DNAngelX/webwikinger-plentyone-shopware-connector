// SPDX-License-Identifier: GPL-3.0-only

(() => {
    const panel = document.getElementById('legacy-product-candidates');
    const form = document.getElementById('legacy-product-selection');
    const load = document.getElementById('load-legacy-product-candidates');
    const previous = document.getElementById('prev-legacy-product-candidates');
    const next = document.getElementById('next-legacy-product-candidates');
    const download = document.getElementById('download-legacy-product-candidates');
    const preview = document.getElementById('check-legacy-products');
    const status = document.getElementById('legacy-product-candidate-status');
    const results = document.getElementById('legacy-product-candidate-results');
    const rows = document.getElementById('legacy-product-candidate-rows');
    const issueLabels = {
        variation_id_required: 'Varianten-ID fehlt im Katalog.',
        duplicate_catalogue_variation: 'Die Variante kommt auf dieser Katalogseite mehrfach vor.',
        product_number_invalid: 'Die Artikelnummer fehlt oder ist ungültig.',
        catalogue_variation_unavailable: 'Die Variante konnte in PlentyONE nicht bestätigt werden.',
    };
    const selected = new Map();
    let revision = null;
    let view = null;
    let busy = false;

    function controls() {
        load.disabled = busy || !revision;
        previous.disabled = busy || !view || view.page === 1;
        next.disabled = busy || !view?.nextPage;
        download.disabled = busy || selected.size === 0;
        preview.disabled = download.disabled || !window.canQueueLegacyProductReview?.(revision);
    }

    function showSelection() {
        status.textContent = 'Katalogseite ' + view.page + ' · ' + selected.size + ' ausgewählt';
        controls();
    }

    function show(result) {
        view = result;
        rows.replaceChildren();
        const available = new Set(result.entries.filter(row => row.issue === null).map(row => row.variationId));
        for (const [id, row] of selected) {
            if (row.page === result.page && !available.has(id)) selected.delete(id);
        }
        for (const { itemId, variationId, productNumber, issue } of result.entries) {
            const row = rows.insertRow();
            const pick = row.insertCell();
            if (issue === null) {
                const checkbox = document.createElement('input');
                checkbox.type = 'checkbox';
                checkbox.ariaLabel = 'Variante ' + variationId + ' für die Altprüfung auswählen';
                const existing = selected.get(variationId);
                if (existing && (existing.productNumber !== productNumber || existing.itemId !== itemId)) selected.delete(variationId);
                checkbox.checked = selected.has(variationId);
                checkbox.addEventListener('change', () => {
                    if (!checkbox.checked) selected.delete(variationId);
                    else if (selected.size < 100) selected.set(variationId, { itemId, variationId, productNumber, page: result.page });
                    else {
                        checkbox.checked = false;
                        status.textContent = 'Pro Auswahl sind bis zu 100 Varianten möglich.';
                        return;
                    }
                    showSelection();
                });
                pick.append(checkbox);
            }
            row.insertCell().textContent = itemId ?? '—';
            row.insertCell().textContent = variationId ?? '—';
            row.insertCell().textContent = productNumber ?? '—';
            row.insertCell().textContent = issue === null ? 'Für die Altprüfung verfügbar' : issueLabels[issue];
        }
        results.hidden = result.entries.length === 0;
        showSelection();
        if (results.hidden) status.textContent += ' · Keine Varianten auf dieser Seite.';
    }

    async function read(page) {
        const current = revision;
        if (!current || busy) return;
        busy = true;
        controls();
        status.textContent = 'Varianten werden geladen …';
        try {
            const result = await api('/setup/drafts/' + current + '/legacy-product-candidates?page=' + page);
            if (revision !== current) return;
            if (result.revision !== current || result.page !== page || !Array.isArray(result.entries)) {
                throw new Error('Die Variantenliste gehört nicht zum geöffneten Entwurf.');
            }
            show(result);
        } catch (error) {
            if (revision === current) status.textContent = error.message;
        } finally {
            busy = false;
            controls();
        }
    }

    load.addEventListener('click', () => read(1));
    previous.addEventListener('click', () => read(view.page - 1));
    next.addEventListener('click', () => read(view.nextPage));
    window.addEventListener('webwikinger:draft-loaded', ({ detail }) => {
        if (detail === revision) return;
        revision = detail;
        panel.hidden = !revision;
        selected.clear();
        view = null;
        results.hidden = true;
        status.textContent = '';
        controls();
    });

    window.addEventListener('webwikinger:legacy-product-job-updated', controls);

    function selection() {
        if (selected.size === 0 || !form.reportValidity()) return null;
        const fields = new FormData(form);
        const options = { legacyMarketId: Number(fields.get('market')), legacyAccountId: Number(fields.get('account')),
            includeMainCopies: fields.has('mainCopies'),
            ...(fields.has('encodedProductIds') ? { includeEncodedProductIds: true } : {}),
            ...(fields.has('variantOptions') ? { includeVariantOptions: true } : {}),
            ...(fields.has('productReferences') ? { includeProductReferences: true } : {}),
            items: [...selected.values()].map(({ itemId, variationId, productNumber }) => ({ itemId, variationId, productNumber })) };
        if (!Number.isFinite(options.legacyMarketId) || options.legacyMarketId <= 0
            || !Number.isSafeInteger(options.legacyAccountId) || options.legacyAccountId < 0) {
            status.textContent = 'Prüfe die Markt-ID und Konto-ID des Altconnectors.';
            return null;
        }
        return options;
    }

    form.addEventListener('submit', event => {
        event.preventDefault();
        const options = selection();
        if (options && !preview.disabled) window.queueLegacyProductReview(revision, options);
    });

    download.addEventListener('click', () => {
        const options = selection();
        if (!options) return;
        const url = URL.createObjectURL(new Blob([JSON.stringify(options, null, 2) + '\n'], { type: 'application/json' }));
        const link = document.createElement('a');
        link.href = url;
        link.download = 'shopware-altpruefung-' + revision.slice(0, 12) + '.json';
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
    });
})();

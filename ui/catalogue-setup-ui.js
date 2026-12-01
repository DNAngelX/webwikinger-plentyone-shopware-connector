// SPDX-License-Identifier: GPL-3.0-only

(() => {
    const form = document.getElementById('new-catalogue-form');
    const status = document.getElementById('new-catalogue-status');
    const report = document.getElementById('new-catalogue-report');
    const summary = document.getElementById('new-catalogue-summary');
    const mappingRows = document.getElementById('new-catalogue-mappings');
    const previewButton = document.getElementById('new-catalogue-preview');
    const applyButton = document.getElementById('new-catalogue-apply');
    const openButton = document.getElementById('new-catalogue-open');
    const labels = {
        variationId: 'Varianten-ID', parentVariationId: 'Hauptvarianten-ID', productNumber: 'Artikelnummer',
        name: 'Produktname', description: 'Beschreibung', active: 'Produktfreigabe', stock: 'Bestand',
        plentyTaxId: 'Steuergruppe', priceGross: 'Bruttoverkaufspreis', priceNet: 'Nettoverkaufspreis',
    };
    const messages = {
        administrator_required: 'Melde dich als PlentyONE-Administrator an.',
        connection_detached: 'Stelle die Verbindung wieder her, bevor du den Katalog anlegst.',
        connection_update_in_progress: 'PlentyONE bearbeitet diese Verbindung bereits. Versuche es in Kürze erneut.',
        catalogue_setup_review_stale: 'Die Vorschau passt nicht mehr zur Eingabe. Prüfe den Katalog erneut.',
        catalogue_setup_target_changed: 'Der Zielkatalog wurde gleichzeitig geändert. Prüfe seinen Inhalt und versuche es erneut.',
        catalogue_setup_target_ambiguous: 'Mehrere Kataloge tragen denselben Zielnamen. Wähle einen anderen Namen.',
        catalogue_setup_target_mismatch: 'Die vorhandene Katalogkopie ist aktiv oder verwendet eine andere Vorlage.',
        catalogue_setup_filter_conflict: 'Für diesen Katalog sind inzwischen andere Filter gespeichert.',
        catalogue_setup_write_unconfirmed: 'PlentyONE hat den gespeicherten Inhalt noch nicht bestätigt. Wiederhole die Anlage, um denselben Katalog zu prüfen.',
        catalogue_setup_filter_invalid: 'Prüfe die Artikel-IDs und Auftragsherkünfte.',
        catalogue_setup_mappings_invalid: 'Prüfe die Feldnamen und Quelllisten in der JSON-Datei.',
        catalogue_setup_source_invalid: 'Eine Quelle in der JSON-Datei hat ein ungültiges Format.',
        catalogue_setup_options_invalid: 'Prüfe Katalogname, Sprache und Lager-ID.',
        catalogue_setup_file_invalid: 'Wähle eine JSON-Datei mit den Feldnamen und Quellen. Die Datei darf höchstens 256 KB groß sein.',
    };
    let revision = null;
    let reviewed = null;
    let linkedRevision = null;
    let busy = false;

    function updateControls() {
        form.hidden = revision === null;
        for (const input of form.elements) input.disabled = busy;
        previewButton.disabled = busy || !revision;
        applyButton.hidden = reviewed === null;
        openButton.hidden = linkedRevision === null;
    }

    function reset() {
        reviewed = null;
        linkedRevision = null;
        report.hidden = true;
        status.textContent = revision ? '' : 'Speichere oder öffne zuerst einen Verbindungsentwurf.';
        updateControls();
    }

    function numbers(text, pattern) {
        if (!text.trim()) return [];
        const parts = text.split(',').map(part => part.trim());
        if (parts.some(part => !pattern.test(part))) throw new Error('catalogue_setup_filter_invalid');
        return parts.map(Number);
    }

    async function options(fields) {
        const file = fields.get('mappings');
        let mappings = {};
        if (file?.name) {
            try {
                if (file.size > 262144) throw new Error();
                mappings = JSON.parse(await file.text());
                if (!mappings || typeof mappings !== 'object' || Array.isArray(mappings)) throw new Error();
            } catch {
                throw new Error('catalogue_setup_file_invalid');
            }
        }
        const name = fields.get('name').trim();
        const shopwareLanguageId = fields.get('shopwareLanguageId').trim();
        return { ...(name ? { name } : {}), language: fields.get('language'),
            ...(shopwareLanguageId ? { shopwareLanguageId } : { warehouseId: Number(fields.get('warehouseId') || 0) }),
            itemIds: numbers(fields.get('itemIds'), /^[1-9][0-9]*$/),
            marketIds: numbers(fields.get('marketIds'), /^\d{1,10}(?:\.\d{1,6})?$/), mappings };
    }

    async function request(targetRevision, action, body) {
        const headers = { Accept: 'application/json', 'Content-Type': 'application/json' };
        const token = window.backendToken?.();
        if (token) headers.Authorization = 'Bearer ' + token;
        const response = await fetch('/rest/webwikinger-shopware/v1/setup/drafts/' + targetRevision + '/catalogue-setup/' + action, {
            method: 'POST', headers, credentials: 'same-origin', redirect: 'error', body: JSON.stringify(body),
            signal: AbortSignal.timeout(60000),
        });
        const data = await response.json().catch(() => null);
        if (!response.ok || !data) {
            const error = data?.error ?? (response.status === 401 ? 'administrator_required' : 'catalogue_setup_unavailable');
            throw new Error(error === 'catalogue_setup_field_conflict' ? error + ':' + data.field : error);
        }
        return data;
    }

    function explain(error) {
        const code = error?.message ?? '';
        if (code.startsWith('catalogue_setup_field_conflict:')) {
            const key = code.split(':')[1];
            return 'Die Zielzuordnung für „' + (labels[key] ?? key) + '“ wurde geändert.';
        }
        return messages[code] ?? 'Die Katalogeinrichtung konnte nicht abgeschlossen werden.';
    }

    function showPlan(plan) {
        const mappings = Object.entries(plan.mappings);
        summary.textContent = '„' + plan.targetName + '“ erhält ' + mappings.length + ' Feldzuordnungen. '
            + (plan.shopwareLanguageId ? 'Der Katalog ist für die Shopware-Sprache ' + plan.shopwareLanguageId + ' vorgesehen. ' : '')
            + (plan.usesContextualPrices ? 'Verkaufspreise kommen aus den Preisregeln des Entwurfs. '
                : plan.missingRequired.length ? 'Für den Produktlauf fehlen noch ' + plan.missingRequired.map(key => labels[key] ?? key).join(' und ') + '. ' : '')
            + (plan.filters.length ? 'Die Vorschau verwendet die gewählten Katalogfilter.' : 'Der Katalog enthält keine Auswahlfilter.');
        mappingRows.replaceChildren(...mappings.map(([key, sources]) => {
            const item = document.createElement('li');
            item.textContent = (labels[key] ?? key) + ' · ' + sources.map(source => source.fieldId ?? 'Eigener Wert').join(', ');
            return item;
        }));
        report.hidden = false;
    }

    window.addEventListener('webwikinger:draft-loaded', event => {
        revision = /^[a-f0-9]{64}$/.test(event.detail ?? '') ? event.detail : null;
        reset();
    });
    form.addEventListener('input', event => {
        if (event.target.name === 'shopwareLanguageId') {
            const warehouse = form.elements.namedItem('warehouseId');
            warehouse.closest('label').hidden = event.target.value.trim() !== '';
        }
        reset();
    });
    form.addEventListener('submit', async event => {
        event.preventDefault();
        if (!revision || busy) return;
        const source = revision;
        const fields = new FormData(form);
        reset();
        busy = true;
        updateControls();
        status.textContent = 'Katalogvorschau wird geladen.';
        try {
            const body = await options(fields);
            const plan = await request(source, 'preview', body);
            if (source !== revision) return;
            if (plan.draftRevision !== source || !/^[a-f0-9]{64}$/.test(plan.reviewId ?? '')) throw new Error();
            reviewed = { source, body, plan };
            showPlan(plan);
            status.textContent = 'Die Vorschau wurde geladen.';
        } catch (error) {
            if (source === revision) status.textContent = explain(error);
        } finally {
            busy = false;
            updateControls();
        }
    });
    applyButton.addEventListener('click', async () => {
        if (!reviewed || busy) return;
        const { source, body, plan } = reviewed;
        busy = true;
        updateControls();
        status.textContent = 'Inaktiver Katalog wird gespeichert.';
        try {
            const saved = await request(source, 'apply', { ...body, reviewId: plan.reviewId });
            if (source !== revision) return;
            if (saved.reviewId !== plan.reviewId || saved.active !== false || !/^[a-f0-9]{64}$/.test(saved.linkedRevision ?? '')) throw new Error();
            reviewed = null;
            linkedRevision = saved.linkedRevision;
            status.textContent = 'Der inaktive Katalog „' + saved.targetName + '“ ist mit einem neuen Entwurf verknüpft.';
        } catch (error) {
            if (source === revision) status.textContent = explain(error);
        } finally {
            busy = false;
            updateControls();
        }
    });
    openButton.addEventListener('click', () => {
        if (linkedRevision) window.dispatchEvent(new CustomEvent('webwikinger:open-draft', { detail: linkedRevision }));
    });
    updateControls();
})();

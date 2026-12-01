// SPDX-License-Identifier: GPL-3.0-only

(() => {
    const panel = document.getElementById('legacy-order-review');
    const form = document.getElementById('legacy-order-selection');
    const channel = form.elements.namedItem('channel');
    const file = form.elements.namedItem('selectionFile');
    const orders = form.elements.namedItem('orders');
    const preview = document.getElementById('preview-legacy-orders');
    const refresh = document.getElementById('refresh-legacy-orders');
    const apply = document.getElementById('apply-legacy-orders');
    const status = document.getElementById('legacy-order-status');
    const results = document.getElementById('legacy-order-results');
    const rows = document.getElementById('legacy-order-rows');
    const uuid = /^[a-f0-9]{32}$/;
    const errors = {
        order_legacy_job_changed: 'Ein anderer Prüfauftrag ist aktuell. Lade den Prüfstatus erneut.',
        order_legacy_selection_invalid: 'Gib bis zu 100 eindeutige Shopware-Bestell-IDs an.',
        order_legacy_selection_unverified: 'Mindestens eine gewählte Referenz ist im aktuellen Bericht nicht bestätigt.',
        order_legacy_pause_required: 'Pausiere die Verbindung und prüfe die Bestellreferenzen erneut.',
        order_legacy_connection_unverified: 'Öffne die freigegebene Revision der geprüften Shopware-Verbindung.',
        order_legacy_connection_changed: 'Der Verbindungsstand hat sich geändert. Lade die Revision und prüfe die Auswahl erneut.',
        order_legacy_review_changed: 'Eine Referenz hat sich seit der Prüfung geändert. Prüfe die Auswahl erneut.',
        order_legacy_channel_mismatch: 'Die Bestellung gehört nicht zum gewählten Verkaufskanal.',
        order_legacy_receipt_missing: 'Im Shopware-Altconnector ist kein Beleg vorhanden.',
        order_legacy_receipt_conflict: 'Vorhandene Referenzen widersprechen sich.',
        order_legacy_duplicate_target: 'Mehrere Shopware-Bestellungen verweisen auf denselben PlentyONE-Auftrag.',
        order_legacy_plenty_order_unverified: 'Auftrag, Herkunft oder Betrag stimmen in PlentyONE nicht mit dem Altbeleg überein.',
        order_legacy_reference_unavailable: 'Die externe Bestellreferenz konnte nicht bestätigt werden.',
        legacy_order_source_unverified: 'PlentyONE konnte die bestehende externe Referenz nicht bestätigen.',
        legacy_order_reference_conflict: 'In PlentyONE ist bereits eine andere Referenz gespeichert.',
        legacy_order_channel_mismatch: 'Die Herkunft des PlentyONE-Auftrags passt nicht zu diesem Verkaufskanal.',
        unexpected_shopware_target: 'Der Relay ist für eine andere Verbindung konfiguriert.',
        unexpected_shopware_installation: 'Der Relay hat eine andere Shopware-Installation vorgefunden.',
        'shopware_http_409:legacy_order_reference_conflict': 'Der Altconnector enthält widersprüchliche Belege.',
    };
    const labels = { verified: 'Bestätigt', already_referenced: 'In Shopware bereits bestätigt', migrated: 'In beiden Systemen bestätigt' };
    window.legacyOrderErrors = errors;
    let view = null;
    const pending = job => ['queued', 'running'].includes(job?.status);
    const path = current => '/connections/' + encodeURIComponent(current.key) + '/legacy-order-review';
    const requestKey = () => crypto.randomUUID().replaceAll('-', '');
    const sameScope = current => current.job?.scope.stateVersion === current.state?.stateVersion;
    const ready = current => Boolean(current?.state && current.state.revision === current.revision
        && (current.state.status === 'paused' || (current.state.status === 'active' && current.state.targetIdentity))
        && current.channels.length > 0);
    const selectable = current => ready(current) && sameScope(current) && current.state.status === 'paused'
        && current.job?.salesChannelId === channel.value && !pending(current.job);
    const validIds = ids => Array.isArray(ids) && ids.length > 0 && ids.length <= 100
        && ids.every(id => typeof id === 'string' && uuid.test(id)) && new Set(ids).size === ids.length;

    function controls(current) {
        const available = ready(current);
        const editing = available && !current.busy && !pending(current.job);
        channel.disabled = file.disabled = orders.disabled = !editing;
        preview.disabled = !editing || !current.loaded || !channel.value || !orders.value.trim();
        refresh.disabled = !available || current.busy;
        apply.disabled = !selectable(current) || current.busy || current.selected.size === 0;
    }

    function render(current, previousId) {
        const job = current.job;
        if (previousId !== job?.id) current.selected.clear();
        if (!job) status.textContent = !current.state.targetIdentity ? 'Der Relay bestätigt bei der ersten Prüfung die Shopware-Installation.'
            : current.state.status === 'active' ? 'Pausiere die Verbindung vor der Übernahme.' : '';
        else if (!sameScope(current) && !pending(job)) status.textContent = 'Der letzte Bericht gehört zu einem anderen Verbindungsstand. Prüfe die Auswahl erneut.';
        else if (job.status === 'failed') status.textContent = errors[job.error] ?? 'Der Relay konnte die Übernahme nicht abschließen (' + job.error + ').';
        else status.textContent = ({
            queued: 'Der Auftrag wartet auf den Shopware-Relay.',
            running: 'Der Relay prüft die Bestellreferenzen.',
            reviewed: current.state.status === 'paused' ? 'Wähle die bestätigten Referenzen aus.' : 'Pausiere die Verbindung und prüfe die Auswahl erneut.',
            applied: 'Die gewählten Referenzen wurden bestätigt.',
            partial: 'Mindestens eine Referenz konnte nicht bestätigt werden. Wähle die betroffenen Zeilen für einen erneuten Versuch aus.',
        })[job.status] ?? '';

        const outcomes = new Map((job?.result ?? []).map(row => [row.orderId, row]));
        rows.replaceChildren();
        for (const entry of job?.preview ?? []) {
            const outcome = outcomes.get(entry.orderId);
            const displayed = outcome ?? entry;
            const row = rows.insertRow();
            const pick = row.insertCell();
            if (selectable(current) && entry.status !== 'blocked' && outcome?.status !== 'migrated') {
                const checkbox = document.createElement('input');
                checkbox.type = 'checkbox';
                checkbox.ariaLabel = 'Bestellung ' + entry.orderNumber + ' übernehmen';
                checkbox.checked = current.selected.has(entry.orderId);
                checkbox.addEventListener('change', () => {
                    if (checkbox.checked) current.selected.add(entry.orderId);
                    else current.selected.delete(entry.orderId);
                    controls(current);
                });
                pick.append(checkbox);
            }
            row.insertCell().textContent = entry.orderNumber ?? entry.orderId;
            row.insertCell().textContent = entry.plentyOrderId ?? '—';
            row.insertCell().textContent = entry.currency ? new Intl.NumberFormat('de-DE', { style: 'currency', currency: entry.currency,
                minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(entry.grossMinor / 100) : '—';
            row.insertCell().textContent = labels[displayed.status] ?? errors[displayed.issue] ?? 'Prüfung offen (' + displayed.issue + ').';
        }
        results.hidden = rows.rows.length === 0;
    }

    async function perform(current, operation) {
        if (!ready(current) || current.busy || view !== current) return;
        clearTimeout(current.timer);
        current.busy = true;
        controls(current);
        try {
            const result = await operation();
            if (view !== current) return;
            const previousId = current.job?.id;
            current.job = result.job;
            if (!current.state.targetIdentity && current.job?.scope.targetIdentity && current.job.scope.revision === current.revision
                && current.job.scope.requestedStateVersion === current.state.stateVersion) {
                const state = await api('/connections/' + encodeURIComponent(current.key) + '/state');
                if (view !== current) return;
                if (state.revision === current.revision && state.stateVersion === current.job.scope.stateVersion) {
                    current.state = state;
                    window.dispatchEvent(new CustomEvent('webwikinger:legacy-order-bound', { detail: state }));
                }
            }
            current.loaded = true;
            if (current.job?.salesChannelId && !orders.value) {
                channel.value = current.job.salesChannelId;
                orders.value = current.job.orderIds.join('\n');
            }
            render(current, previousId);
        } catch (error) {
            if (view === current) status.textContent = error.message;
        } finally {
            current.busy = false;
            if (view === current) {
                controls(current);
                if (pending(current.job)) current.timer = setTimeout(() => perform(current, () => api(path(current))), 3000);
            }
        }
    }

    window.showLegacyOrderConnection = (state, draft) => {
        if (view?.key === draft?.key && view?.revision === draft?.revision && view?.state?.stateVersion === state?.stateVersion) return;
        clearTimeout(view?.timer);
        const previous = view;
        view = draft ? { key: draft.key, revision: draft.revision, channels: draft.channelAssignments, state,
            job: null, loaded: false, busy: false, selected: new Set(), timer: null } : null;
        panel.hidden = !view;
        rows.replaceChildren();
        results.hidden = true;
        if (!view || previous?.key !== view.key || previous.revision !== view.revision) {
            orders.value = '';
            file.value = '';
            channel.replaceChildren(...(view?.channels ?? []).map(row => new Option(
                row.shopwareSalesChannelId + ' · Herkunft ' + row.plentyReferrerId, row.shopwareSalesChannelId)));
        }
        status.textContent = view && !ready(view)
            ? 'Öffne die freigegebene Revision mit zugeordnetem Shopware-Verkaufskanal. Pausiere die Verbindung für die Erstprüfung.' : '';
        controls(view);
        const current = view;
        if (ready(current)) perform(current, () => api(path(current)));
    };

    file.addEventListener('change', async () => {
        const current = view;
        const selected = file.files[0];
        if (!selected) return;
        try {
            if (selected.size > 20000) throw new Error();
            const input = JSON.parse(await selected.text());
            if (view !== current) return;
            if (!validIds(input.orderIds) || !current.channels.some(row => row.shopwareSalesChannelId === input.salesChannelId)) throw new Error();
            channel.value = input.salesChannelId;
            orders.value = input.orderIds.join('\n');
            status.textContent = input.orderIds.length + ' Shopware-Bestellungen ausgewählt.';
            if (current.job) render(current, current.job.id);
        } catch {
            if (view === current) status.textContent = 'Die Datei enthält keine gültige Prüfauswahl für einen zugeordneten Verkaufskanal.';
        } finally {
            if (view === current) controls(current);
        }
    });
    form.addEventListener('input', () => controls(view));
    channel.addEventListener('change', () => {
        if (!view) return;
        view.selected.clear();
        if (view.job) render(view, view.job.id);
        controls(view);
    });
    form.addEventListener('submit', event => {
        event.preventDefault();
        const current = view;
        if (!current || preview.disabled) return;
        const orderIds = orders.value.trim().split(/[\s,;]+/);
        if (!validIds(orderIds)) {
            status.textContent = errors.order_legacy_selection_invalid;
            return;
        }
        perform(current, () => api(path(current) + '/preview', { salesChannelId: channel.value, orderIds, stateVersion: current.state.stateVersion,
            requestKey: requestKey(), expectedJobId: current.job?.id ?? null }));
    });
    refresh.addEventListener('click', () => {
        const current = view;
        if (ready(current)) perform(current, () => api(path(current)));
    });
    apply.addEventListener('click', () => {
        const current = view;
        if (!current || apply.disabled) return;
        perform(current, () => api(path(current) + '/apply', { orderIds: [...current.selected],
            requestKey: requestKey(), expectedJobId: current.job.id }));
    });
})();

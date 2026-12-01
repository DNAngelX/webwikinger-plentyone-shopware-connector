// SPDX-License-Identifier: GPL-3.0-only

(() => {
    const panel = document.getElementById('legacy-settings-migration');
    const form = document.getElementById('legacy-settings-form');
    const source = form.elements.namedItem('source');
    const referenceKind = form.elements.namedItem('referenceKind');
    const sources = document.getElementById('legacy-settings-sources');
    const preview = document.getElementById('legacy-settings-preview');
    const refresh = document.getElementById('legacy-settings-refresh');
    const status = document.getElementById('legacy-settings-status');
    const report = document.getElementById('legacy-settings-report');
    const rows = document.getElementById('legacy-settings-rows');
    const manual = document.getElementById('legacy-settings-manual');
    const apply = document.getElementById('legacy-settings-apply');
    const open = document.getElementById('legacy-settings-open');
    const next = document.getElementById('legacy-settings-next');
    const kindNames = { channel: 'Verkaufskanal und Auftragsherkunft', payment: 'Zahlungsart', shipping: 'Versandprofil',
        tax: 'Steuersatz', mediaFolder: 'Medienordner', customerGroup: 'Kundenklasse', priceContext: 'Verkaufspreis je Land',
        advancedPriceRule: 'Staffel- und Regelpreis', orderCancellationImport: 'Statusregeln für Stornos',
        category: 'Kategorie', manufacturer: 'Hersteller', deliveryTime: 'Lieferzeit', unit: 'Einheit' };
    const optionNames = { products: 'Produktlauf', images: 'Bilderlauf', stocks: 'Bestandslauf', prices: 'Preislauf',
        exportCrossSelling: 'Cross-Selling', activateMainWithActiveVariants: 'Hauptartikel bei aktiven Varianten aktivieren',
        exportMainVariationCopies: 'Variantenkopie', ignoreProductImageAvailability: 'Bildfreigaben beim Export ignorieren',
        fallbackToAllItemImages: 'Artikelbilder als Ersatz', exportManufacturerContacts: 'Hersteller-Kontaktdaten' };
    const mediaNames = { default: 'Produktbilder', manufacturer: 'Herstellerlogos', productFiles: 'Datei-Eigenschaften' };
    const resultNames = { matched: 'Übernehmbar', already_assigned: 'Bereits zugeordnet', existing_mapping_conflict: 'Konflikt mit dem Entwurf',
        legacy_mapping_ambiguous: 'Mehrdeutige Altzuordnung', invalid_legacy_mapping: 'Unvollständige Altzuordnung',
        plenty_reference_missing: 'PlentyONE-ID fehlt', shopware_reference_missing: 'Shopware-ID fehlt im Zielshop',
        legacy_plenty_client_mismatch: 'Anderer PlentyONE-Mandant', legacy_referrer_requires_review: 'Auftragsherkunft prüfen',
        legacy_price_channel_unverified: 'Verkaufskanal prüfen', legacy_price_rule_currency_requires_review: 'Währung der Preisregel prüfen',
        legacy_cancellation_status_invalid: 'Stornostatus prüfen', legacy_reference_name_mismatch: 'Bezeichnungen weichen ab' };
    const manualNames = { catalogue: 'Katalog', order_import_rules: 'Bestellimportregeln', job_schedules: 'Zeitpläne',
        advanced_prices: 'offene Preisregeln', non_product_media: 'weitere Medienordner' };
    const errors = {
        legacy_settings_unavailable: 'Die gespeicherten Altverbindungen konnten nicht gelesen werden.',
        legacy_settings_job_changed: 'Ein anderer Auftrag ist aktuell. Lade den Status und prüfe die Auswahl erneut.',
        legacy_settings_review_stale: 'Die alten Einstellungen oder das Ziel haben sich geändert. Prüfe die Zuordnungen erneut.',
        legacy_settings_selection_unverified: 'Mindestens eine Auswahl kann nicht übernommen werden.',
        legacy_price_channel_requires_selection: 'Wähle zu diesem Verkaufspreis auch die zugehörige Kanalzuordnung.',
        legacy_settings_source_missing: 'Die ausgewählte Altverbindung wurde nicht gefunden.',
        legacy_settings_source_ambiguous: 'Die Altverbindung wurde mehrfach gefunden. Prüfe die Quelle im alten Assistenten.',
        unexpected_shopware_target: 'Der Relay ist für einen anderen Shop oder eine andere Verbindung konfiguriert.',
        unexpected_shopware_installation: 'Der Relay hat eine andere Shopware-Installation vorgefunden.',
        legacy_reference_companion_required: 'Aktualisiere das Shopware-Gegenstück, um vorhandene Stammdaten zu prüfen.',
    };
    window.legacySettingsErrors = errors;
    let view = null;

    const path = current => '/connections/' + encodeURIComponent(current.key) + '/legacy-settings';
    const pending = job => ['queued', 'running'].includes(job?.status);
    const sameSource = current => (source.value === '' || Number(source.value) === current.job.legacyConnectionId)
        && referenceKind.value === (current.job.scan?.kind ?? '');
    const selectable = current => current.job?.status === 'reviewed' && current.job.baseRevision === current.revision && sameSource(current);
    const nextPage = current => (selectable(current) || (current.job?.status === 'saved'
        && current.job.draftRevision === current.revision && sameSource(current))) && current.job.report?.shopwareReferences?.nextCursor;

    function controls(current) {
        source.disabled = current.busy || pending(current.job);
        sources.disabled = source.disabled;
        referenceKind.disabled = source.disabled;
        preview.disabled = source.disabled || source.value === '';
        refresh.disabled = current.busy;
        apply.disabled = current.busy || !selectable(current) || current.ids.size === 0 || current.ids.size > 250;
        open.hidden = !current.job?.draftRevision || current.job.draftRevision === current.revision;
        next.hidden = !nextPage(current);
        next.disabled = current.busy;
    }

    function values(row) {
        if (row.kind === 'job' || row.kind === 'option') return row.enabled ? 'Eingeschaltet' : 'Ausgeschaltet';
        if (row.context) return `${row.context.countryCode} · ${row.context.currencyCode} · Kanal ${row.shopwareId}`;
        if (row.tiers) return `${row.tiers.length} Preisstufen · Regel ${row.shopwareId}`;
        if (row.settings) return `Bis Status ${row.settings.maxStatusId} · Kundenstorno ${row.settings.customerStatusId} · Ersatzstatus ${row.settings.fallbackStatusId}`;
        const from = row.kind === 'mediaFolder' ? mediaNames[row.plentyId] ?? row.plentyId : row.plentyId;
        const to = row.shopwareLabel ? `${row.shopwareLabel} · ${row.shopwareId}` : row.shopwareId;
        return [from, to].filter(Boolean).join(' → ');
    }

    function render(current, previousId) {
        const job = current.job;
        if (previousId !== job?.id) {
            current.ids.clear();
            referenceKind.value = job?.scan?.kind ?? '';
        }
        status.textContent = job?.status === 'failed' ? errors[job.error] ?? 'Der Relay konnte die Übernahme nicht abschließen.' : ({
            queued: 'Der Auftrag wartet auf den Shopware-Relay.', running: 'Der Shopware-Relay prüft Quelle und Ziel.',
            reviewed: job ? 'Altverbindung ' + job.legacyConnectionId + ' geprüft. Wähle die Zuordnungen für den neuen Entwurf aus.' : '',
            saved: 'Der neue Entwurf ist gespeichert und kann geöffnet werden.',
        }[job?.status] ?? 'Wähle die alte Verbindung als Quelle.');
        if (job?.status === 'reviewed' && job.baseRevision !== current.revision) {
            status.textContent = 'Dieser Prüfbericht gehört zu einem anderen Entwurf. Starte die Prüfung für den geöffneten Entwurf.';
        }
        const result = job?.report;
        report.hidden = !result;
        rows.replaceChildren();
        for (const record of result?.records ?? []) {
            const row = rows.insertRow();
            const label = kindNames[record.kind] ?? optionNames[record.job ?? record.option] ?? 'Weitere Einstellung';
            const cell = row.insertCell();
            if (selectable(current) && record.status === 'matched') {
                const checkbox = document.createElement('input');
                checkbox.type = 'checkbox';
                checkbox.setAttribute('aria-label', [label, values(record)].filter(Boolean).join(' · '));
                checkbox.checked = current.ids.has(record.id);
                checkbox.addEventListener('change', () => {
                    if (checkbox.checked) current.ids.add(record.id);
                    else current.ids.delete(record.id);
                    controls(current);
                });
                cell.append(checkbox);
            }
            row.insertCell().textContent = label;
            row.insertCell().textContent = values(record);
            row.insertCell().textContent = resultNames[record.status] ?? 'Manuell prüfen';
        }
        const outstanding = (result?.manualReview ?? []).map(item => manualNames[item]).filter(Boolean);
        manual.hidden = outstanding.length === 0;
        manual.textContent = outstanding.length ? 'Separat prüfen: ' + outstanding.join(', ') : '';
        controls(current);
    }

    function schedule(current) {
        clearTimeout(current.timer);
        if (view === current && pending(current.job)) current.timer = setTimeout(() => perform(current, () => api(path(current))), 5000);
    }

    async function perform(current, operation) {
        if (!current || current.busy) return;
        current.busy = true;
        controls(current);
        try {
            const result = await operation();
            if (view !== current || !result) return;
            const previousId = current.job?.id;
            current.job = result.job;
            render(current, previousId);
        } catch (error) {
            if (view === current) status.textContent = error.message;
        } finally {
            current.busy = false;
            if (view === current) controls(current);
            schedule(current);
        }
    }

    window.showLegacySettingsConnection = (key, revision) => {
        if (view?.key === key && view.revision === revision) return;
        clearTimeout(view?.timer);
        view = key && revision ? { key, revision, job: null, busy: false, ids: new Set(), timer: null } : null;
        panel.hidden = !view;
        report.hidden = true;
        rows.replaceChildren();
        source.replaceChildren(new Option('Altverbindungen laden', ''));
        referenceKind.value = '';
        if (view) perform(view, () => api(path(view)));
    };

    sources.addEventListener('click', () => {
        const current = view;
        perform(current, async () => {
            const result = await api('/legacy-settings/sources');
            if (view !== current) return;
            const options = result.sources.map(row => {
                const candidate = new Option('Altverbindung ' + row.legacyConnectionId + (row.status === 'ambiguous' ? ' · mehrdeutig' : ''), row.legacyConnectionId);
                candidate.disabled = row.status !== 'available';
                return candidate;
            });
            source.replaceChildren(new Option(options.length ? 'Altverbindung auswählen' : 'Keine Altverbindung gefunden', ''), ...options);
            const existing = options.find(option => Number(option.value) === current.job?.legacyConnectionId && !option.disabled);
            if (existing) source.value = existing.value;
            if (current.job?.scan) referenceKind.value = current.job.scan.kind;
        });
    });
    source.addEventListener('change', () => { if (view) render(view, view.job?.id); });
    referenceKind.addEventListener('change', () => { if (view) render(view, view.job?.id); });
    refresh.addEventListener('click', () => { const current = view; perform(current, () => api(path(current))); });
    function queuePreview(current, scan, sourceId = Number(source.value)) {
        perform(current, () => api(path(current) + '/preview', { revision: current.revision, legacyConnectionId: sourceId,
            requestKey: crypto.randomUUID().replaceAll('-', ''), expectedJobId: current.job?.id ?? null, ...(scan ? { scan } : {}) }));
    }
    form.addEventListener('submit', event => {
        event.preventDefault();
        const current = view;
        if (!current || preview.disabled) return;
        queuePreview(current, referenceKind.value ? { kind: referenceKind.value } : null);
    });
    next.addEventListener('click', () => {
        const current = view;
        if (!current || next.hidden || next.disabled) return;
        const scan = current.job.report.shopwareReferences;
        queuePreview(current, { kind: scan.kind, after: scan.nextCursor }, current.job.legacyConnectionId);
    });
    apply.addEventListener('click', () => {
        const current = view;
        if (!current || apply.disabled) return;
        perform(current, () => api(path(current) + '/apply', { reviewId: current.job.report.reviewId, ids: [...current.ids],
            requestKey: crypto.randomUUID().replaceAll('-', ''), expectedJobId: current.job.id }));
    });
    open.addEventListener('click', () => { if (view?.job?.draftRevision) openDraft(view.job.draftRevision); });
})();

// SPDX-License-Identifier: GPL-3.0-only

(() => {
    const refresh = document.getElementById('refresh-legacy-products');
    const apply = document.getElementById('apply-legacy-products');
    const open = document.getElementById('open-legacy-products');
    const status = document.getElementById('legacy-product-review-status');
    const results = document.getElementById('legacy-product-review-results');
    const rows = document.getElementById('legacy-product-review-rows');
    const kinds = { variationIds: 'Produkt', copyVariationIds: 'Variantenkopie', attributeValueIds: 'Variantenoption' };
    const references = { category: 'Kategorie', manufacturer: 'Hersteller', deliveryTime: 'Lieferzeit', unit: 'Einheit',
        tag: 'Tag', propertyOption: 'Eigenschaftsauswahl', dynamicProperty: 'Eigenschaftswert' };
    const labels = {
        matched: 'Übernehmbar', verified_pair: 'Paar bestätigt', already_assigned: 'Bereits zugeordnet',
        no_legacy_sku: 'Keine aktive SKU im gewählten Alt-Konto', legacy_sku_ambiguous: 'Mehrere alte Shopware-IDs gespeichert',
        target_missing: 'Produkt fehlt im Zielshop', target_number_mismatch: 'Die Artikelnummer im Zielshop weicht ab',
        draft_override_conflict: 'Konflikt mit einer bestehenden Zuordnung im Entwurf',
        target_matched_to_multiple_variations: 'Mehrere Varianten beanspruchen dieses Ziel',
        legacy_main_copy_requires_review: 'Als Variantenkopie prüfen', no_legacy_main_copy: 'Keine alte Variantenkopie gespeichert',
        legacy_main_copy_ambiguous: 'Mehrere alte Variantenkopien gefunden',
        legacy_main_copy_identity_invalid: 'IDs oder Artikelnummer der Variantenkopie sind ungültig',
        legacy_main_copy_source_unverified: 'Variantenoptionen in PlentyONE konnten nicht bestätigt werden',
        legacy_main_copy_parent_unverified: 'Shopware-Hauptartikel konnte nicht bestätigt werden',
        legacy_main_copy_variant_unverified: 'Shopware-Variantenkopie konnte nicht bestätigt werden',
        legacy_main_copy_mapping_conflict: 'Konflikt mit einer bestehenden Variantenkopie',
        encoded_product_scoped_sku_exists: 'Im gewählten Alt-Konto existiert ein SKU-Eintrag',
        encoded_product_source_unverified: 'Native PlentyONE-Variante oder Artikelnummer weicht ab',
        encoded_product_requires_variant_review: 'Untervariante oder Kopie über die alte SKU prüfen',
        encoded_product_missing: 'Keine passende numerische Produkt-ID im Zielshop',
        encoded_product_ambiguous: 'Mehrere numerische Produkt-IDs im Zielshop',
        encoded_product_sku_scope_conflict: 'Diese ID steht in einem anderen SKU-Eintrag',
        option_ambiguous: 'Mehrere passende Shopware-Optionen', option_unconfirmed: 'Variantenoption konnte nicht bestätigt werden',
        target_option_data_incomplete: 'Shopware-Option oder Optionsname fehlt',
        attribute_mapping_ambiguous: 'Attribut und Shopware-Optionsgruppe sind mehrdeutig',
        existing_mapping_conflict: 'Konflikt mit einer bestehenden Zuordnung',
        reference_unconfirmed: 'Keine übereinstimmende Shopware-Zuordnung',
        reference_ambiguous: 'Mehrere passende Stammdaten-Zuordnungen',
        shopware_reference_unavailable: 'Shopware-Stammdaten konnten nicht gelesen werden',
        plenty_reference_unavailable: 'PlentyONE-Stammdaten konnten nicht gelesen werden',
    };
    const errors = {
        legacy_product_job_changed: 'Ein anderer Prüfauftrag ist aktuell. Lade den Prüfstatus erneut.',
        legacy_product_review_stale: 'Quelle, Ziel oder Prüfauftrag haben sich geändert. Prüfe die Auswahl erneut.',
        legacy_product_review_selection_unverified: 'Mindestens eine ausgewählte Zuordnung ist nicht bestätigt.',
        invalid_legacy_product_review_selection: 'Prüfe die ausgewählten Zeilen.',
        legacy_product_report_limit: 'Der Bericht ist zu groß. Prüfe weniger Varianten auf einmal.',
        legacy_product_review_limit: 'Eine Zielliste hat ihre maximale Größe erreicht.',
        legacy_parent_override_required: 'Wähle auch den passenden Hauptartikel aus oder ordne ihn im Entwurf zuerst zu.',
        unexpected_shopware_target: 'Der Relay ist für einen anderen Shop oder eine andere Verbindung konfiguriert.',
        unexpected_shopware_installation: 'Der Relay hat eine andere Shopware-Installation vorgefunden.',
    };
    window.legacyProductErrors = errors;
    let view = null;
    const pending = job => ['queued', 'running'].includes(job?.status);
    const path = current => '/connections/' + encodeURIComponent(current.key) + '/legacy-products';
    const requestKey = () => crypto.randomUUID().replaceAll('-', '');
    const selectable = current => current.job?.status === 'reviewed' && current.job.baseRevision === current.revision;

    function controls(current) {
        refresh.disabled = !current || current.busy;
        apply.disabled = !current || current.busy || !selectable(current) || current.selected.size === 0;
        open.hidden = !current?.job?.draftRevision || current.job.draftRevision === current.revision;
        window.dispatchEvent(new Event('webwikinger:legacy-product-job-updated'));
    }

    function render(current, previousId) {
        const job = current.job;
        if (previousId !== job?.id) current.selected.clear();
        const sameRevision = job?.baseRevision === current.revision || job?.draftRevision === current.revision;
        const report = sameRevision ? job?.report : null;
        status.textContent = job?.status === 'failed'
            ? errors[job.error] ?? 'Der Relay konnte den Auftrag nicht abschließen (' + job.error + ').'
            : ({
                queued: 'Der Auftrag wartet auf den Shopware-Relay.',
                running: 'Der Shopware-Relay bearbeitet den Auftrag.',
                reviewed: sameRevision
                    ? report?.rows.length ? 'Für die Übernahme kannst du bestätigte Treffer auswählen.' : 'Die Prüfung hat keine Zuordnungen gefunden.'
                    : 'Der letzte Bericht gehört zu einem anderen Entwurf.',
                saved: current.revision === job?.draftRevision ? 'Dies ist der gespeicherte Entwurf.' : 'Die Auswahl ist in einem neuen Entwurf gespeichert.',
            })[job?.status] ?? '';

        rows.replaceChildren();
        for (const entry of report?.rows ?? []) {
            const row = rows.insertRow();
            const pick = row.insertCell();
            const kind = kinds[entry.kind] ?? references[String(entry.id).split(':')[0]] ?? 'Stammdaten';
            const rowKey = entry.kind + ':' + entry.id;
            if (selectable(current) && ['matched', 'verified_pair'].includes(entry.status) && entry.shopwareId) {
                const checkbox = document.createElement('input');
                checkbox.type = 'checkbox';
                checkbox.ariaLabel = kind + ' ' + entry.id + ' übernehmen';
                checkbox.checked = current.selected.has(rowKey);
                checkbox.addEventListener('change', () => {
                    if (checkbox.checked) current.selected.set(rowKey, entry);
                    else current.selected.delete(rowKey);
                    controls(current);
                });
                pick.append(checkbox);
            }
            row.insertCell().textContent = kind;
            row.insertCell().textContent = [entry.source, entry.id].filter(Boolean).join(' · ');
            row.insertCell().textContent = [entry.shopwareId, entry.copyId].filter(Boolean).join(' → ') || '—';
            row.insertCell().textContent = (labels[entry.status] ?? 'Prüfung offen (' + entry.status + ')')
                + (entry.evidence === 'encoded_product_id' ? ' · Numerische Alt-ID bestätigt' : '');
        }
        results.hidden = rows.rows.length === 0;
    }

    async function perform(current, operation) {
        if (!current || current.busy || view !== current) return;
        clearTimeout(current.timer);
        current.busy = true;
        controls(current);
        try {
            const result = await operation();
            if (view !== current) return;
            const previousId = current.job?.id;
            current.job = result.job;
            current.loaded = true;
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

    window.showLegacyProductConnection = (key, revision) => {
        if (view?.key === key && view.revision === revision) return;
        clearTimeout(view?.timer);
        view = key && revision ? { key, revision, job: null, loaded: false, busy: false, selected: new Map(), timer: null } : null;
        status.textContent = '';
        results.hidden = true;
        rows.replaceChildren();
        controls(view);
        const current = view;
        if (current) perform(current, () => api(path(current)));
    };

    window.canQueueLegacyProductReview = revision => Boolean(view && view.revision === revision && view.loaded && !view.busy && !pending(view.job));
    window.queueLegacyProductReview = (revision, selection) => {
        if (!window.canQueueLegacyProductReview(revision)) return;
        const current = view;
        perform(current, () => api(path(current) + '/preview', { revision, selection, requestKey: requestKey(),
            expectedJobId: current.job?.id ?? null }));
    };

    refresh.addEventListener('click', () => {
        const current = view;
        if (current) perform(current, () => api(path(current)));
    });
    apply.addEventListener('click', () => {
        const current = view;
        if (!current || apply.disabled) return;
        const selected = {};
        for (const { kind, id } of current.selected.values()) (selected[kind] ??= []).push(id);
        if (Object.values(selected).some(ids => ids.length > 250)) {
            status.textContent = 'Wähle höchstens 250 Zuordnungen je Typ auf einmal aus.';
            return;
        }
        perform(current, () => api(path(current) + '/apply', { reviewId: current.job.report.reviewId,
            requestKey: requestKey(), expectedJobId: current.job.id, ...selected }));
    });
    open.addEventListener('click', () => { if (view?.job?.draftRevision) openDraft(view.job.draftRevision); });
})();

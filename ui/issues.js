// SPDX-License-Identifier: GPL-3.0-only

const issuePanel = document.getElementById('issues');
const issueForm = document.getElementById('issue-filters');
const issueResults = document.getElementById('issue-results');
const issueRows = document.getElementById('issue-rows');
const issueStatus = document.getElementById('issue-status');
const issuePage = document.getElementById('issue-page');
const issuePrevious = document.getElementById('issue-prev');
const issueNext = document.getElementById('issue-next');
const issueSelected = document.getElementById('issue-selected');
const issueFiltered = document.getElementById('issue-filtered');
const issueConfirmation = document.getElementById('issue-confirmation');
const issueDeleteCount = document.getElementById('issue-delete-count');
const issueDelete = document.getElementById('issue-delete');
const issueCancel = document.getElementById('issue-cancel');
const issueRetry = document.getElementById('issue-retry');
const issueRetryHistory = document.getElementById('issue-retry-history');
const issueRetryRefresh = document.getElementById('issue-retry-refresh');
const issueRetryRows = document.getElementById('issue-retry-rows');
const issueRetryStatus = document.getElementById('issue-retry-status');

const issueRequestErrors = {
    invalid_issue_filter: 'Prüfe die Filterwerte und den Zeitraum.',
    invalid_issue_selection: 'Wähle mindestens einen Eintrag oder nutze „Alle Treffer löschen“.',
    issue_selection_changed: 'Die Treffer haben sich geändert. Lade die Liste und prüfe die Auswahl erneut.',
    issues_update_in_progress: 'Die Fehlerliste wird gerade aktualisiert. Versuche es gleich erneut.',
    issue_delete_failed: 'Die Löschung wurde unterbrochen. Lade die Liste und prüfe die verbleibenden Treffer.',
    retry_connection_not_active: 'Gib unter „Verbindung freigeben oder pausieren“ zuerst einen Entwurf für den Relay frei.',
    retry_issues_unavailable: 'Die Auswahl enthält behobene, entfernte oder nicht zuordenbare Fehler. Lade die Liste erneut.',
    retry_mixed_jobs: 'Wähle Fehler aus einem einzigen Job aus.',
    retry_job_disabled: 'Aktiviere den betreffenden Job im Entwurf und gib die neue Revision frei.',
    retry_selection_invalid: 'Wähle bis zu 25 offene Fehler für die Wiederholung aus.',
    retry_update_in_progress: 'Der Relay aktualisiert gerade Wiederholungen. Versuche es gleich erneut.',
};
const issueJobLabels = { catalogue: 'Katalog', 'price-stock': 'Preise und Bestände', images: 'Bilder' };
const issuePhaseLabels = { validation: 'Katalogprüfung', product: 'Produktabgleich', media: 'Bildabgleich' };
const issueRetryLabels = {
    queued: 'Vorgemerkt', running: 'Läuft', succeeded: 'Bestätigt', partial: 'Teilweise bestätigt',
    failed: 'Fehlgeschlagen', interrupted: 'Unterbrochen',
};
const retryOutcomeLabels = {
    confirmed: 'Bestätigt', waiting: 'Wartet auf das Shopware-Produkt',
    excluded: 'Vom aktuellen Export ausgeschlossen', missing: 'Im aktuellen Katalog nicht enthalten',
};
const issueActions = {
    variation_id_required: 'Ordne die Varianten-ID im Katalog zu.',
    parent_variation_id_invalid: 'Prüfe die Zuordnung der Hauptvarianten-ID.',
    product_number_invalid: 'Prüfe die Artikelnummer im Katalog.',
    name_required: 'Ordne den Produktnamen im Katalog zu.',
    tax_mapping_required: 'Ergänze die Steuerzuordnung in der Verbindung.',
    valid_price_required: 'Prüfe die Brutto- und Nettopreisfelder im Katalog.',
    product_visibility_source_unavailable: 'Die Märkte der Variante konnten in PlentyONE nicht vollständig gelesen werden. Prüfe die Variante und wiederhole den Produktlauf.',
    purchase_price_pair_invalid: 'Prüfe die beiden Einkaufspreisfelder im Katalog.',
    stock_invalid: 'Prüfe den Bestandswert und seine Zuordnung.',
    variant_options_required: 'Ergänze die Option der Variante.',
    duplicate_catalogue_entry: 'Prüfe doppelte Varianten-IDs und Artikelnummern im Export.',
    parent_export_excluded: 'Nimm die Hauptvariante in den Export auf.',
    main_copy_product_number_invalid: 'Die Artikelnummer ist mit dem Zusatz _COPY zu lang. Kürze die Artikelnummer im Katalog.',
    main_copy_source_unavailable: 'Die Attribute der Hauptvariante konnten in PlentyONE nicht gelesen werden. Prüfe die Variante und wiederhole den Lauf.',
    main_copy_source_changed: 'Die zugeordnete Hauptvariante erfüllt die Voraussetzungen der Variantenkopie nicht mehr. Prüfe die Attribute und Produktzuordnungen.',
};
const issueMessages = {
    product_visibility_manually_restricted: 'Mindestens ein zugeordneter Verkaufskanal nutzt in Shopware eine eingeschränkte Sichtbarkeit. Prüfe die Sichtbarkeit am Produkt.',
    mapped_product_number_mismatch: 'Die zugeordnete Produkt-ID gehört in Shopware zu einer anderen Artikelnummer. Prüfe die Produktzuordnung.',
    product_number_already_assigned: 'Die Artikelnummer ist bereits in Shopware vergeben. Prüfe die Produktzuordnung.',
    parent_not_confirmed: 'Die Hauptvariante fehlt in Shopware. Prüfe ihren Export und ihre Zuordnung.',
    price_stock_product_missing: 'Das Produkt fehlt in Shopware. Prüfe zuerst den Produktabgleich.',
    price_stock_product_number_mismatch: 'Die Produkt-ID gehört in Shopware zu einer anderen Artikelnummer. Prüfe die Produktzuordnung.',
    price_stock_price_inherited: 'Die Variante erbt ihren Preis. Prüfe die Preiszuordnung der Hauptvariante.',
    price_context_shopware_currency_mismatch: 'Die Shopware-Währungs-ID gehört nicht zum Währungscode der Preisregel. Prüfe die Währungszuordnung.',
    price_context_shopware_channel_missing: 'Der Verkaufskanal der Preisregel fehlt in Shopware. Prüfe die Kanalzuordnung.',
    product_price_write_mismatch: 'Shopware meldet nach dem Schreibvorgang einen abweichenden Preis. Prüfe die Produktpreise in Shopware.',
    price_stock_write_not_confirmed: 'Shopware hat die aktualisierten Preise oder Bestände nicht bestätigt. Prüfe das Produkt und wiederhole den Lauf.',
    advanced_price_shopware_currency_mismatch: 'Die Shopware-Währungs-ID der Preisstaffel gehört nicht zum gewählten Währungscode.',
    advanced_price_shopware_rule_missing: 'Die Regel der Preisstaffel fehlt in Shopware. Prüfe die Zuordnung.',
    advanced_price_companion_required: 'Aktualisiere das Shopware-Gegenstück, damit es Staffelpreise abgleichen kann.',
    advanced_price_write_unconfirmed: 'Shopware hat die Preisstaffeln nicht bestätigt. Prüfe das Produkt und wiederhole den Lauf.',
    purchase_price_shopware_currency_missing: 'Die zugeordnete Währung für Einkaufspreise fehlt in Shopware.',
    product_purchase_price_write_mismatch: 'Shopware meldet einen abweichenden Einkaufspreis. Prüfe die Einkaufspreise des Produkts.',
    variant_option_current_state_invalid: 'Die vorhandene Shopware-Variante gehört zu einem anderen Hauptartikel oder ihre Optionen sind nicht lesbar.',
    mapped_variant_option_conflict: 'Die manuell zugeordnete Shopware-Variante verwendet andere Optionen. Prüfe die Zielvariante oder korrigiere die Zuordnung.',
    variant_option_shopware_target_missing: 'Eine zugeordnete Variantenoption fehlt in Shopware. Prüfe die Zuordnung.',
    variant_option_shopware_group_conflict: 'Mehrere zugeordnete Optionen gehören zur selben Shopware-Gruppe. Je Variante ist eine Option pro Gruppe möglich.',
    variant_option_shopware_group_missing: 'Die eingestellte Shopware-Attributgruppe fehlt. Prüfe die Gruppen-ID.',
    variant_option_provisioning_conflict: 'Die automatische Variantenoption ist in der Zielgruppe mehrdeutig. Hinterlege die gewünschte Options-ID als Einzelzuordnung.',
    variant_option_provisioning_unconfirmed: 'Shopware hat die automatische Attributgruppe oder Option nicht bestätigt. Wiederhole den Produktlauf.',
    variant_option_write_mismatch: 'Shopware meldet nach dem Abgleich abweichende Optionen. Prüfe die Variante und wiederhole den Lauf.',
    main_copy_target_missing: 'Der Hauptartikel oder seine Variantenkopie fehlt in Shopware. Prüfe zuerst den Produktlauf und die Zuordnungen.',
    main_copy_target_conflict: 'Artikelnummern oder Elternbeziehung passen in Shopware nicht zur zugeordneten Variantenkopie.',
    image_product_number_mismatch: 'Das Bildziel gehört zu einer anderen Artikelnummer. Prüfe die Produktzuordnung.',
    image_origin_not_allowed: 'Die Bildquelle oder ein Weiterleitungsziel ist im Relay nicht freigegeben. Prüfe die Liste der HTTPS-Medienquellen.',
    image_redirect_invalid: 'Die Bildquelle liefert eine ungültige Weiterleitung. Prüfe die Originaldatei in PlentyONE.',
    image_redirect_limit: 'Die Bildquelle liefert zu viele Weiterleitungen. Prüfe die Originaldatei in PlentyONE.',
    image_assignment_conflict: 'Die Bildzuordnung ist in Shopware bereits anders belegt. Prüfe die Medien des Produkts.',
    image_assignment_mismatch: 'Shopware meldet eine abweichende Bildzuordnung. Prüfe die Medien des Produkts.',
};

let issueView = null;

function showIssuesConnection(key) {
    if (issueView?.key === key) return;
    issueView = key === null ? null : { key, filters: {}, page: 1, total: 0, selection: new Set(), retrySelection: new Map(),
        pending: null, retryRequest: null, busy: false, retryLoading: false };
    issueForm.reset();
    issueRows.replaceChildren();
    issueRetryRows.replaceChildren();
    issueRetryStatus.textContent = '';
    issueRetryHistory.open = false;
    issueResults.hidden = true;
    issuePanel.hidden = issueView === null;
    issueStatus.textContent = '';
    updateIssueActions();
}

function issuePath(view) {
    return '/connections/' + encodeURIComponent(view.key) + '/issues';
}

function updateIssueActions() {
    const view = issueView;
    for (const control of issueForm.elements) control.disabled = view?.busy ?? false;
    issuePrevious.disabled = !view || view.busy || view.page === 1;
    issueNext.disabled = !view || view.busy || view.page * 25 >= view.total;
    issueSelected.disabled = !view || view.busy || view.selection.size === 0;
    issueRetry.disabled = !view || view.busy || view.selection.size === 0 || view.selection.size > 25
        || view.retrySelection.size !== view.selection.size || new Set(view.retrySelection.values()).size !== 1;
    issueRetryRefresh.disabled = !view || view.retryLoading;
    issueFiltered.disabled = !view || view.busy || view.total === 0;
    issueDelete.disabled = !view || view.busy || !view.pending;
    issueCancel.disabled = !view || view.busy;
    issueConfirmation.hidden = !view?.pending;
    for (const box of issueRows.querySelectorAll('input')) {
        box.disabled = view.busy || (!box.checked && view.selection.size === 500);
    }
}

function issueExplanation(code) {
    if (Object.hasOwn(issueMessages, code)) return issueMessages[code];
    if (Object.hasOwn(catalogueIssueLabels, code)) return catalogueIssueLabels[code] + ' ' + issueActions[code];
    const productDetails = productDetailIssue(code);
    if (productDetails) return productDetails;
    const crossSelling = crossSellingIssue(code);
    if (crossSelling) return crossSelling;
    if (code.endsWith(':advanced_price_manual_conflict')) return 'Eine manuell gepflegte Preisstaffel überschneidet sich mit der geplanten Staffel. Prüfe die Regel und die Mengenbereiche.';
    if (code.endsWith(':advanced_price_scope_conflict')) return 'Eine andere Verbindung verwaltet eine überschneidende Preisstaffel für dieses Produkt.';
    if (code.endsWith(':advanced_price_product_mismatch')) return 'Die Artikelnummer stimmt in Shopware nicht mit dem Staffelpreis-Ziel überein.';
    if (code === 'dynamic_property_option_ambiguous' || code === 'dynamic_property_option_conflict') {
        return 'Ein Eigenschaftswert ist in der Shopware-Gruppe nicht eindeutig. Wähle die gewünschte Option in der Wertzuordnung.';
    }
    if (code === 'dynamic_property_option_write_unconfirmed') {
        return 'Shopware hat die automatische Eigenschaftsoption nicht bestätigt. Prüfe die Zielgruppe und starte den Lauf erneut.';
    }
    const association = /:(catalogue_association_target_missing|catalogue_association_scope_conflict):(category|propertyOption|tag|salesChannel)$/.exec(code);
    if (association) {
        const label = association[2] === 'salesChannel' ? 'Verkaufskanal' : productReferenceLabels[association[2]];
        return association[1] === 'catalogue_association_target_missing'
            ? 'Für „' + label + '“ fehlt das zugeordnete Ziel in Shopware. Prüfe die Zuordnung.'
            : 'Eine andere Verbindung verwaltet diese Zuordnung für „' + label + '“. Prüfe, welche Verbindung den Artikel führen soll.';
    }
    const http = /^(shopware|plenty)(?:_image|_token)?_http_(\d{3})/.exec(code);
    if (http) {
        const system = http[1] === 'shopware' ? 'Shopware' : 'PlentyONE';
        if (http[2] === '429' || http[2].startsWith('5')) return system + ' war vorübergehend nicht verfügbar. Prüfe den nächsten Lauf.';
        if (http[2] === '401' || http[2] === '403') return system + ' hat die Anfrage abgelehnt. Prüfe die Zugangsdaten und Rechte.';
        return system + ' hat die Anfrage mit HTTP ' + http[2] + ' abgelehnt. Prüfe die Zuordnung und die technischen Details.';
    }
    return 'Der Abgleich wurde für diesen Eintrag nicht bestätigt. Prüfe den Schritt und den technischen Fehlercode.';
}

function renderIssueRow(view, entry) {
    const row = issueRows.insertRow();
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.checked = view.selection.has(entry.id);
    box.setAttribute('aria-label', 'Fehler zu ' + (entry.productNumber || entry.variationId || 'unbekanntem Produkt') + ' auswählen');
    box.addEventListener('change', () => {
        if (box.checked) {
            view.selection.add(entry.id);
            if (entry.state === 'open' && entry.variationId) view.retrySelection.set(entry.id, entry.job);
        } else {
            view.selection.delete(entry.id);
            view.retrySelection.delete(entry.id);
        }
        view.pending = null;
        view.retryRequest = null;
        updateIssueActions();
    });
    if (box.checked) {
        view.retrySelection.delete(entry.id);
        if (entry.state === 'open' && entry.variationId) view.retrySelection.set(entry.id, entry.job);
    }
    row.insertCell().append(box);

    const product = row.insertCell();
    product.textContent = entry.productNumber || 'Ohne Artikelnummer';
    if (entry.variationId) {
        const variation = document.createElement('small');
        variation.textContent = 'Variante ' + entry.variationId;
        product.append(variation);
    }

    const reason = row.insertCell();
    const reasons = [...new Set(entry.errors.map(error => issueExplanation(error.code)))];
    for (const message of reasons) {
        const paragraph = document.createElement('p');
        paragraph.textContent = message;
        reason.append(paragraph);
    }
    const details = document.createElement('details');
    const summary = document.createElement('summary');
    summary.textContent = 'Technische Details';
    const codes = document.createElement('ul');
    for (const error of entry.errors) {
        const line = document.createElement('li');
        line.textContent = error.code + (error.imageId ? ' · Bild ' + error.imageId : '');
        codes.append(line);
    }
    if (entry.shopwareProductId) {
        const line = document.createElement('li');
        line.textContent = 'Shopware-ID ' + entry.shopwareProductId;
        codes.append(line);
    }
    details.append(summary, codes);
    reason.append(details);

    const status = row.insertCell();
    status.textContent = (entry.state === 'resolved' ? 'Behoben' : 'Offen') + ' · ' + (entry.severity === 'warning' ? 'Warnung' : 'Fehler');
    const job = document.createElement('small');
    job.textContent = issueJobLabels[entry.job] + ' · ' + issuePhaseLabels[entry.phase];
    status.append(job);
    row.insertCell().textContent = runDate.format(entry.lastSeenAt * 1000);
}

async function loadIssuePage(page, notice = '') {
    const view = issueView;
    if (!view || view.busy) return;
    view.busy = true;
    view.pending = null;
    issueStatus.textContent = 'Katalogfehler werden geladen …';
    updateIssueActions();
    try {
        const query = new URLSearchParams({ ...view.filters, page });
        const report = await api(issuePath(view) + '?' + query);
        if (issueView !== view) return;
        view.total = report.total;
        view.page = report.page;
        if (report.entries.length === 0 && page > 1 && report.total > 0) {
            view.busy = false;
            return await loadIssuePage(Math.ceil(report.total / 25), notice);
        }
        issueRows.replaceChildren();
        for (const entry of report.entries) renderIssueRow(view, entry);
        issueResults.hidden = report.total === 0;
        issuePage.textContent = 'Seite ' + view.page + ' von ' + Math.ceil(view.total / 25);
        const result = report.total === 0 ? 'Keine Treffer für diese Filter.' : report.total + ' Treffer';
        issueStatus.textContent = notice ? notice + ' ' + result : result;
    } catch (error) {
        if (issueView === view) {
            issueResults.hidden = true;
            issueStatus.textContent = error.message;
        }
    } finally {
        if (issueView === view) {
            view.busy = false;
            updateIssueActions();
        }
    }
}

issueForm.addEventListener('submit', event => {
    event.preventDefault();
    if (!issueView || issueView.busy) return;
    const filters = {};
    for (const [name, raw] of new FormData(issueForm)) {
        const value = raw.trim();
        if (!value) continue;
        filters[name] = name === 'since' || name === 'until'
            ? Math.floor(new Date(value + (name === 'since' ? 'T00:00:00' : 'T23:59:59')).getTime() / 1000)
            : value;
    }
    issueView.filters = filters;
    issueView.selection.clear();
    issueView.retrySelection.clear();
    issueView.retryRequest = null;
    loadIssuePage(1);
});

issueForm.addEventListener('input', () => {
    if (!issueView || issueView.busy) return;
    issueView.pending = null;
    issueView.selection.clear();
    issueView.retrySelection.clear();
    issueView.retryRequest = null;
    issueRows.replaceChildren();
    issueResults.hidden = true;
    issueStatus.textContent = '';
    updateIssueActions();
});

async function previewIssueDeletion(selected) {
    const view = issueView;
    if (!view || view.busy || (selected && view.selection.size === 0)) return;
    const selection = { filters: view.filters, ...(selected ? { ids: [...view.selection] } : {}) };
    view.busy = true;
    view.pending = null;
    updateIssueActions();
    try {
        const report = await api(issuePath(view) + '/delete-preview', selection);
        if (issueView !== view) return;
        if (report.count === 0) {
            issueStatus.textContent = 'Für diese Auswahl gibt es keine Einträge mehr.';
        } else {
            view.pending = { ...selection, confirmation: report.confirmation };
            const count = report.count === 1 ? '1 Katalogfehler' : report.count + ' Katalogfehler';
            const scope = selected ? 'der Auswahl' : 'für die angewendeten Filter';
            issueDeleteCount.textContent = count + ' ' + scope + ' endgültig aus der Fehlerliste löschen?';
        }
    } catch (error) {
        if (issueView === view) issueStatus.textContent = error.message;
    } finally {
        if (issueView === view) {
            view.busy = false;
            updateIssueActions();
            if (view.pending) issueDelete.focus();
        }
    }
}

issueDelete.addEventListener('click', async () => {
    const view = issueView;
    if (!view?.pending || view.busy) return;
    view.busy = true;
    updateIssueActions();
    try {
        const report = await api(issuePath(view) + '/delete', view.pending);
        if (issueView !== view) return;
        view.selection.clear();
        view.retrySelection.clear();
        view.retryRequest = null;
        view.busy = false;
        await loadIssuePage(view.page, report.removed === 1 ? '1 Eintrag gelöscht.' : report.removed + ' Einträge gelöscht.');
    } catch (error) {
        if (issueView === view) {
            view.pending = null;
            issueStatus.textContent = error.message;
        }
    } finally {
        if (issueView === view) {
            view.busy = false;
            updateIssueActions();
        }
    }
});

issuePrevious.addEventListener('click', () => loadIssuePage(issueView.page - 1));
issueNext.addEventListener('click', () => loadIssuePage(issueView.page + 1));
issueSelected.addEventListener('click', () => previewIssueDeletion(true));
issueFiltered.addEventListener('click', () => previewIssueDeletion(false));
issueCancel.addEventListener('click', () => {
    issueView.pending = null;
    updateIssueActions();
});

function retryPath(view) {
    return '/connections/' + encodeURIComponent(view.key) + '/catalogue-retries';
}

function renderRetry(row) {
    const item = document.createElement('li');
    const title = document.createElement('strong');
    title.textContent = issueJobLabels[row.job] + ' · ' + issueRetryLabels[row.status];
    const info = document.createElement('small');
    info.textContent = runDate.format(row.updatedAt * 1000) + ' · ' + row.variationIds.join(', ');
    item.append(title, info);
    if (row.result.interruption) {
        const cause = document.createElement('p');
        cause.textContent = row.result.interruption === 'retry_connection_changed'
            ? 'Die Freigabe wurde seit der Vormerkung geändert.'
            : 'Abbruchcode ' + row.result.interruption;
        item.append(cause);
    }
    if (row.result.outcomes?.length) {
        const outcomes = document.createElement('ul');
        for (const result of row.result.outcomes) {
            const line = document.createElement('li');
            line.textContent = result.variationId + ' · ' + (retryOutcomeLabels[result.status] ?? issueExplanation(result.code));
            outcomes.append(line);
        }
        item.append(outcomes);
    }
    return item;
}

async function loadIssueRetries(notice = '') {
    const view = issueView;
    if (!view || view.retryLoading) return;
    view.retryLoading = true;
    issueRetryStatus.textContent = notice || 'Wiederholungen werden geladen …';
    updateIssueActions();
    try {
        const report = await api(retryPath(view));
        if (issueView !== view) return;
        issueRetryRows.replaceChildren(...report.entries.map(renderRetry));
        issueRetryStatus.textContent = notice || (report.entries.length ? '' : 'Für diese Verbindung gibt es noch keine Wiederholungen.');
    } catch (error) {
        if (issueView === view) issueRetryStatus.textContent = error.message;
    } finally {
        if (issueView === view) {
            view.retryLoading = false;
            updateIssueActions();
        }
    }
}

issueRetry.addEventListener('click', async () => {
    const view = issueView;
    if (!view || issueRetry.disabled) return;
    view.busy = true;
    view.pending = null;
    view.retryRequest ??= { requestKey: crypto.randomUUID().replaceAll('-', ''), issueIds: [...view.selection] };
    issueRetryHistory.open = true;
    updateIssueActions();
    try {
        const retry = await api(retryPath(view), view.retryRequest);
        if (issueView !== view) return;
        issueRetryRows.replaceChildren(renderRetry(retry));
        issueRetryStatus.textContent = 'Der Relay übernimmt die Wiederholung bei seiner nächsten Abfrage.';
        view.selection.clear();
        view.retrySelection.clear();
        view.retryRequest = null;
        for (const box of issueRows.querySelectorAll('input')) box.checked = false;
    } catch (error) {
        if (issueView === view) issueRetryStatus.textContent = error.message;
    } finally {
        if (issueView === view) {
            view.busy = false;
            updateIssueActions();
        }
    }
});
issueRetryRefresh.addEventListener('click', () => loadIssueRetries());
issueRetryHistory.addEventListener('toggle', () => {
    if (issueRetryHistory.open && !issueView?.busy) loadIssueRetries();
});

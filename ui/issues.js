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

const issueRequestErrors = {
    invalid_issue_filter: 'Prüfe die Filterwerte und den Zeitraum.',
    invalid_issue_selection: 'Wähle mindestens einen Eintrag oder nutze „Alle Treffer löschen“.',
    issue_selection_changed: 'Die Treffer haben sich geändert. Lade die Liste und prüfe die Auswahl erneut.',
    issues_update_in_progress: 'Die Fehlerliste wird gerade aktualisiert. Versuche es gleich erneut.',
    issue_delete_failed: 'Die Löschung wurde unterbrochen. Lade die Liste und prüfe die verbleibenden Treffer.',
};
const issueJobLabels = { catalogue: 'Katalog', 'price-stock': 'Preise und Bestände', images: 'Bilder' };
const issuePhaseLabels = { validation: 'Katalogprüfung', product: 'Produktabgleich', media: 'Bildabgleich' };
const issueActions = {
    variation_id_required: 'Ordne die Varianten-ID im Katalog zu.',
    parent_variation_id_invalid: 'Prüfe die Zuordnung der Hauptvarianten-ID.',
    product_number_invalid: 'Prüfe die Artikelnummer im Katalog.',
    name_required: 'Ordne den Produktnamen im Katalog zu.',
    tax_mapping_required: 'Ergänze die Steuerzuordnung in der Verbindung.',
    valid_price_required: 'Prüfe die Brutto- und Nettopreisfelder im Katalog.',
    stock_invalid: 'Prüfe den Bestandswert und seine Zuordnung.',
    variant_options_required: 'Ergänze die Option der Variante.',
    duplicate_catalogue_entry: 'Prüfe doppelte Varianten-IDs und Artikelnummern im Export.',
    parent_export_excluded: 'Nimm die Hauptvariante in den Export auf.',
};
const issueMessages = {
    mapped_product_number_mismatch: 'Die zugeordnete Produkt-ID gehört in Shopware zu einer anderen Artikelnummer. Prüfe die Produktzuordnung.',
    product_number_already_assigned: 'Die Artikelnummer ist bereits in Shopware vergeben. Prüfe die Produktzuordnung.',
    parent_not_confirmed: 'Die Hauptvariante fehlt in Shopware. Prüfe ihren Export und ihre Zuordnung.',
    price_stock_product_missing: 'Das Produkt fehlt in Shopware. Prüfe zuerst den Produktabgleich.',
    price_stock_product_number_mismatch: 'Die Produkt-ID gehört in Shopware zu einer anderen Artikelnummer. Prüfe die Produktzuordnung.',
    price_stock_price_inherited: 'Die Variante erbt ihren Preis. Prüfe die Preiszuordnung der Hauptvariante.',
    image_product_number_mismatch: 'Das Bildziel gehört zu einer anderen Artikelnummer. Prüfe die Produktzuordnung.',
    image_assignment_conflict: 'Die Bildzuordnung ist in Shopware bereits anders belegt. Prüfe die Medien des Produkts.',
    image_assignment_mismatch: 'Shopware meldet eine abweichende Bildzuordnung. Prüfe die Medien des Produkts.',
};

let issueView = null;

function showIssuesConnection(key) {
    if (issueView?.key === key) return;
    issueView = key === null ? null : { key, filters: {}, page: 1, total: 0, selection: new Set(), pending: null, busy: false };
    issueForm.reset();
    issueRows.replaceChildren();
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
        if (box.checked) view.selection.add(entry.id);
        else view.selection.delete(entry.id);
        view.pending = null;
        updateIssueActions();
    });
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
    loadIssuePage(1);
});

issueForm.addEventListener('input', () => {
    if (!issueView || issueView.busy) return;
    issueView.pending = null;
    issueView.selection.clear();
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
        view.busy = false;
        await loadIssuePage(view.page, report.removed + ' Einträge gelöscht.');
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

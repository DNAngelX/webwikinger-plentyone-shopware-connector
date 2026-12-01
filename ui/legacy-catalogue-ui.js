// SPDX-License-Identifier: GPL-3.0-only

import { listLegacyCatalogues, migrateLegacyCatalogue, previewLegacyCatalogue } from './legacy-catalogue.js';

const form = document.getElementById('legacy-catalogue-form');
const source = form.elements.namedItem('source');
const link = form.elements.namedItem('linkDraft');
const load = document.getElementById('legacy-catalogue-load');
const inspect = document.getElementById('legacy-catalogue-preview');
const apply = document.getElementById('legacy-catalogue-apply');
const openDraft = document.getElementById('legacy-catalogue-open-draft');
const status = document.getElementById('legacy-catalogue-status');
const report = document.getElementById('legacy-catalogue-report');
const planText = document.getElementById('legacy-catalogue-plan');
const fieldList = document.getElementById('legacy-catalogue-fields');
const labels = {
    variationId: 'Varianten-ID', parentVariationId: 'Hauptvarianten-ID', plentyTaxId: 'Steuergruppe',
    productNumber: 'Artikelnummer', name: 'Produktname', description: 'Beschreibung', active: 'Produktfreigabe',
    stock: 'Bestand', isCloseout: 'Abverkauf', restockTime: 'Wiederbeschaffungszeit', minPurchase: 'Mindestbestellmenge',
    maxPurchase: 'Höchstbestellmenge', purchaseSteps: 'Bestellstaffelung', ean: 'EAN', releaseDate: 'Erscheinungsdatum',
    manufacturerNumber: 'Hersteller-Artikelnummer', metaTitle: 'Meta-Titel', metaDescription: 'Meta-Beschreibung',
    keywords: 'SEO-Schlagwörter', width: 'Breite', height: 'Höhe', length: 'Länge', weightGrams: 'Gewicht',
    purchaseUnit: 'Inhalt', packUnit: 'Verpackungseinheit', packUnitPlural: 'Verpackungseinheit Plural',
    referenceUnit: 'Grundeinheit', priceGross: 'Bruttoverkaufspreis', priceNet: 'Nettoverkaufspreis',
};
let openedRevision = null;
let reviewed = null;
let savedRevision = null;
let busy = false;

async function request(path, body, method = body === undefined ? 'GET' : 'POST', responseType = 'json') {
    const token = window.backendToken?.();
    const headers = { Accept: 'application/json' };
    if (token) headers.Authorization = 'Bearer ' + token;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const result = await fetch('/rest/' + path, { method, headers, mode: 'same-origin', credentials: 'same-origin',
        redirect: 'error', signal: AbortSignal.timeout(20000), body: body === undefined ? undefined : JSON.stringify(body) });
    if (!result.ok) throw new Error('plenty_http_' + result.status);
    if (responseType === 'status') {
        await result.body?.cancel();
        return true;
    }
    return result.json();
}

function message(error) {
    const text = error?.message ?? '';
    const errors = {
        plenty_http_401: 'Melde dich in PlentyONE an und lade die Seite erneut.',
        plenty_http_403: 'Die Anmeldung hat keine Berechtigung für diese Katalogaktion.',
        catalogue_migration_review_stale: 'Die Vorlage oder der Quellkatalog hat sich geändert. Erstelle eine neue Vorschau.',
        catalogue_migration_items_invalid: 'Gib ganze, positive Artikel-IDs ein, getrennt durch Kommas.',
        catalogue_migration_items_outside_source: 'Die gewählten Artikel liegen außerhalb des Quellkatalogfilters.',
        catalogue_migration_target_ambiguous: 'Mehrere Zielkataloge haben denselben Namen. Verwende einen anderen Namen für die Kopie.',
        catalogue_migration_target_mismatch: 'Die vorhandene Kopie hat einen anderen Status oder eine andere Vorlage.',
        catalogue_migration_target_filter_conflict: 'In der Kopie ist ein abweichender Filter hinterlegt.',
        catalogue_migration_target_changed: 'Die Kopie wurde zwischenzeitlich geändert. Erstelle eine neue Vorschau.',
        catalogue_migration_write_unconfirmed: 'PlentyONE hat den gespeicherten Kataloginhalt noch nicht bestätigt. Prüfe die Vorschau erneut.',
        catalogue_migration_filter_snapshot_stale: 'Die Filterdatei weicht von den aktuellen Filtern der Altvorlage ab.',
        catalogue_migration_filter_snapshot_invalid: 'Die Filterdatei gehört zu einem anderen Katalog oder hat ein ungültiges Format.',
        catalogue_migration_native_preview_failed: 'Die native PlentyONE-Vorschau konnte den gespeicherten Katalog nicht auslesen.',
    };
    if (text.startsWith('catalogue_migration_target_field_conflict:')) {
        const key = text.split(':')[1];
        return 'In der Kopie ist „' + (labels[key] ?? key) + ' bereits anders zugeordnet.';
    }
    return errors[text] ?? 'Die Katalogaktion konnte nicht abgeschlossen werden.';
}

function controls() {
    for (const [name, disabled] of [['source', source.options.length < 2], ['name', false], ['items', false],
        ['linkDraft', !openedRevision], ['filterSnapshot', false]]) {
        form.elements.namedItem(name).disabled = busy || disabled;
    }
    load.disabled = busy;
    inspect.disabled = busy || source.options.length < 2;
    apply.hidden = !reviewed || reviewed.report.unsupportedFilters.length > 0;
    apply.disabled = busy;
    openDraft.hidden = !savedRevision;
}

function reset() {
    reviewed = null;
    savedRevision = null;
    report.hidden = true;
    status.textContent = '';
    controls();
}

function show(review) {
    const count = review.mappings.length;
    const filterNames = { itemHasIds: 'Artikel-IDs', variationIsActive: 'Aktive Varianten',
        variationIsVisibleForAtLeastOneMarket: 'Sichtbare Absatzkanäle' };
    const filters = review.filters.map(filter => filterNames[filter.key] ?? filter.key);
    planText.textContent = count + ' Feldzuordnungen für „' + review.targetName + '“. '
        + (filters.length ? 'Übernommene Filter sind ' + filters.join(', ') + '.' : 'Die Vorschau umfasst den vollständigen Quellkatalog.');
    const items = [];
    if (review.missingRequired.length) {
        items.push('Vor dem ersten Produktlauf fehlen Zuordnungen für ' + review.missingRequired.map(key => labels[key] ?? key).join(', ') + '.');
    }
    if (review.unsupportedFilters.includes('legacy_template_scope')) {
        items.push('Für die Filter der Altvorlage fehlt der Zugriff. Lade die aus dem alten Plugin-Set exportierte Filterdatei.');
    }
    const unsupportedFilters = review.unsupportedFilters.filter(key => key !== 'legacy_template_scope');
    if (unsupportedFilters.length) {
        items.push('Die Quellfilter ' + unsupportedFilters.join(', ') + ' benötigen eine manuelle Übernahme.');
    }
    if (review.manual.some(row => row.reason === 'purchase_prices')) {
        items.push('Die Preisfelder des Altformats werden als Einkaufspreise übernommen. Hinterlege die Shopware-Währungs-ID in der Verbindung.');
    }
    if (review.manual.some(row => row.reason === 'purchase_price_pair')) {
        items.push('Ergänze den fehlenden Brutto- oder Netto-Einkaufspreis vor dem Abgleich.');
    }
    if (review.manual.some(row => row.reason === 'stock_buffer')) {
        items.push('Bestandsquelle und Puffer müssen gemeinsam geprüft werden.');
    }
    const unsupportedFields = review.manual.filter(row => row.reason === 'no_equivalent_field' || row.reason === 'duplicate_field_key');
    if (unsupportedFields.length) {
        items.push('Prüfe zusätzlich die Felder ' + unsupportedFields.map(row => row.field).join(', ') + '.');
    }
    items.push('Varianten benötigen zusätzlich Zuordnungen zu Shopware-Variantenoptionen.');
    for (const mapping of review.mappings) {
        items.push((labels[mapping.to] ?? mapping.to) + ' · ' + (mapping.from ? 'Quelle aus dem alten Katalog' : 'PlentyONE-Datenquelle'));
    }
    fieldList.replaceChildren(...items.map(text => {
        const item = document.createElement('li');
        item.textContent = text;
        return item;
    }));
    report.hidden = false;
}

async function run(operation) {
    if (busy) return;
    busy = true;
    controls();
    try {
        await operation();
    } catch (error) {
        status.textContent = message(error);
    } finally {
        busy = false;
        controls();
    }
}

load.addEventListener('click', () => run(async () => {
    reset();
    status.textContent = 'Quellkataloge werden geladen …';
    const rows = await listLegacyCatalogues(request);
    source.replaceChildren(new Option('Katalog auswählen', ''), ...rows.map(row =>
        new Option(row.name + (row.active ? ' · aktiv' : ' · inaktiv'), row.id)));
    status.textContent = rows.length ? '' : 'Es wurde kein Katalog aus dem alten Shopware-Connector gefunden.';
}));

form.addEventListener('input', reset);
form.addEventListener('submit', event => {
    event.preventDefault();
    const values = new FormData(form);
    const sourceId = values.get('source');
    if (!sourceId) return;
    const args = {
        name: values.get('name').trim() || undefined,
        itemIds: values.get('items').trim() ? values.get('items').split(',').map(value => value.trim()) : [],
        draftRevision: values.has('linkDraft') && openedRevision ? openedRevision : undefined,
    };
    run(async () => {
        reset();
        status.textContent = 'Zuordnungen werden geprüft …';
        const file = values.get('filterSnapshot');
        if (file?.size) {
            try {
                args.filterSnapshot = JSON.parse(await file.text());
            } catch {
                throw new Error('catalogue_migration_filter_snapshot_invalid');
            }
        }
        const result = await previewLegacyCatalogue(request, sourceId, args);
        reviewed = { sourceId, args, report: result.report };
        show(result.report);
        status.textContent = '';
    });
});

apply.addEventListener('click', () => run(async () => {
    if (!reviewed || reviewed.report.unsupportedFilters.length) return;
    const { sourceId, args, report } = reviewed;
    status.textContent = 'Inaktiver Katalog wird gespeichert …';
    const saved = await migrateLegacyCatalogue(request, sourceId, args, report.reviewId);
    reviewed = null;
    savedRevision = saved.linkedDraft ?? null;
    status.textContent = '„' + saved.targetName + '“ wurde gespeichert. Katalog-ID ' + saved.targetId + '.';
}));

window.addEventListener('webwikinger:draft-loaded', event => {
    if (openedRevision === event.detail) return;
    openedRevision = event.detail;
    if (!openedRevision) link.checked = false;
    reset();
});
openDraft.addEventListener('click', () => {
    if (savedRevision) window.dispatchEvent(new CustomEvent('webwikinger:open-draft', { detail: savedRevision }));
});

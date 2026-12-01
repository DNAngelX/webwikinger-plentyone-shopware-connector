// SPDX-License-Identifier: GPL-3.0-only

const maintenanceLookup = document.getElementById('maintenance-lookup');
const maintenanceKey = maintenanceLookup.elements.key;
const maintenanceStatus = document.getElementById('maintenance-status');
const maintenanceActions = document.getElementById('maintenance-actions');
const maintenanceDetach = document.getElementById('maintenance-detach');
const maintenanceRestore = document.getElementById('maintenance-restore');
const maintenancePlan = document.getElementById('maintenance-plan');
const maintenancePreview = document.getElementById('maintenance-preview');
const maintenancePlanStatus = document.getElementById('maintenance-plan-status');
const maintenanceCounts = document.getElementById('maintenance-counts');
const maintenanceConfirm = document.getElementById('maintenance-confirm');
const maintenancePurge = document.getElementById('maintenance-purge');
const maintenanceErrors = {
    cleanup_pause_first: 'Pausiere die Verbindung zuerst im Entwurf.',
    cleanup_detach_first: 'Trenne die pausierte Verbindung zuerst.',
    cleanup_restore_unavailable: 'Zu dieser Verbindung lässt sich keine Konfiguration wiederherstellen.',
    cleanup_work_still_running: 'Ein Lauf wird noch abgeschlossen. Prüfe danach erneut.',
    cleanup_already_started: 'Setze die bereits begonnene Bereinigung mit ihrem vorhandenen Plan fort.',
    cleanup_selection_invalid: 'Wähle mindestens einen Bereich für die Vorschau aus.',
    cleanup_confirmation_required: 'Gib zum Bestätigen genau den angezeigten Verbindungsschlüssel ein.',
    cleanup_plan_stale: 'Die Löschvorschau ist veraltet. Erstelle eine neue Vorschau.',
    cleanup_lock_expired: 'Die Bereinigung wurde unterbrochen. Lade ihren Status und setze sie mit demselben Plan fort.',
    connection_detached: 'Die Verbindung ist getrennt. Schreibzugriffe sind gesperrt.',
    connection_key_mismatch: 'Lade den gespeicherten Verbindungsschlüssel erneut.',
};
const maintenanceLabels = {
    automation: 'Zeitpläne', catalogueIssues: 'Katalogfehler', catalogueReceipts: 'Zugeordnete Empfangsbelege',
    drafts: 'Entwürfe mit Zuordnungen', retries: 'Wiederholungen', shipments: 'Versandmeldungen', runs: 'Laufprotokolle',
    orderStatuses: 'Statusmeldungen',
    orderDocuments: 'Belegübertragungen',
    imageQueue: 'Bilderwarteschlange',
    legacyOrderReferences: 'Migrierte Bestellreferenzen',
    legacySettingsJob: 'Prüfauftrag für alte Verbindungseinstellungen',
    legacyProductJob: 'Prüfauftrag für alte Produktzuordnungen',
    legacyOrderJob: 'Prüfauftrag für alte Bestellreferenzen',
    productMappingSets: 'Produktzuordnungslisten',
    productMappingBlocks: 'Blöcke in Produktzuordnungslisten',
};
const maintenanceStates = {
    unconfigured: 'Verbindung nicht eingerichtet', draft_only: 'Nur als Entwurf gespeichert', active: 'Verbindung aktiv',
    paused: 'Verbindung pausiert', detached: 'Verbindung getrennt', purged: 'Konfiguration entfernt',
};

let maintenanceView = null;
let maintenanceSuggestion = null;

function suggestMaintenanceConnection(key) {
    if (key && (!maintenanceKey.value || maintenanceKey.value === maintenanceSuggestion)) maintenanceKey.value = key;
    maintenanceSuggestion = key;
}

function updateMaintenanceConfirmation() {
    const view = maintenanceView;
    maintenancePurge.disabled = !view || view.busy || maintenanceConfirm.elements.confirmation.value.trim() !== view.key;
}

function renderMaintenance(view, report) {
    view.report = report;
    const plan = report.plan;
    const started = plan?.status === 'running' || plan?.status === 'partial';
    const retired = ['detached', 'purged'].includes(report.status);
    maintenanceStatus.textContent = maintenanceStates[report.status] ?? '';
    maintenanceActions.hidden = report.status === 'unconfigured';
    maintenanceDetach.hidden = retired;
    maintenanceDetach.disabled = !['paused', 'draft_only'].includes(report.status);
    maintenanceRestore.hidden = report.status !== 'detached';
    maintenanceRestore.disabled = started;
    maintenancePlan.hidden = !retired || started;
    maintenancePreview.hidden = !plan;
    maintenanceConfirm.hidden = !plan || !retired || !['planned', 'partial', 'running'].includes(plan.status);
    if (plan) {
        const messages = {
            planned: 'Löschvorschau für ' + report.connectionKey,
            partial: 'Bereinigung unterbrochen bei ' + (maintenanceLabels[plan.failedDataset] ?? 'einem Datenbestand') + '.',
            running: 'Die Bereinigung kann mit diesem Plan fortgesetzt werden.',
            complete: 'Die ausgewählten Connector-Daten wurden gelöscht.',
            stale: 'Diese Löschvorschau ist veraltet.',
        };
        maintenancePlanStatus.textContent = messages[plan.status];
        maintenanceCounts.replaceChildren();
        for (const [kind, count] of Object.entries(plan.counts)) {
            const row = document.createElement('li');
            const removed = plan.deleted[kind];
            row.textContent = (maintenanceLabels[kind] ?? kind) + ' · ' + (removed === undefined ? count : removed + ' gelöscht');
            maintenanceCounts.append(row);
        }
        maintenancePurge.textContent = started ? 'Bereinigung fortsetzen' : 'Ausgewählte Connector-Daten löschen';
    }
    updateMaintenanceConfirmation();
}

async function maintainConnection(view, action, body) {
    if (view.busy) return;
    view.busy = true;
    maintenanceActions.inert = true;
    maintenanceStatus.textContent = 'Verbindung wird geprüft …';
    updateMaintenanceConfirmation();
    try {
        const path = '/connections/' + encodeURIComponent(view.key) + '/maintenance';
        const report = await api(action ? path + '/' + action : path, body);
        if (maintenanceView !== view) return;
        const previousKey = view.key;
        view.key = report.connectionKey;
        if (maintenanceKey.value === previousKey) maintenanceKey.value = view.key;
        if (action !== 'purge' || report.plan?.status === 'complete') maintenanceConfirm.reset();
        renderMaintenance(view, report);
        if (action === 'detach' || action === 'restore' || action === 'purge') {
            refreshMaintenanceConnection(view.key, report.status);
        }
    } catch (error) {
        if (maintenanceView === view) maintenanceStatus.textContent = error.message;
    } finally {
        if (maintenanceView === view) {
            view.busy = false;
            maintenanceActions.inert = false;
            updateMaintenanceConfirmation();
        }
    }
}

maintenanceLookup.addEventListener('submit', event => {
    event.preventDefault();
    maintenanceView = { key: maintenanceKey.value.trim(), report: null, busy: false };
    maintenanceActions.hidden = true;
    maintenancePlan.reset();
    maintenanceConfirm.reset();
    maintainConnection(maintenanceView);
});
maintenanceDetach.addEventListener('click', () => maintainConnection(maintenanceView, 'detach',
    { expectedStateVersion: maintenanceView.report.stateVersion }));
maintenanceRestore.addEventListener('click', () => maintainConnection(maintenanceView, 'restore',
    { expectedStateVersion: maintenanceView.report.stateVersion }));
maintenancePlan.addEventListener('submit', event => {
    event.preventDefault();
    const groups = new FormData(maintenancePlan).getAll('groups');
    if (groups.length === 0) {
        maintenanceStatus.textContent = maintenanceErrors.cleanup_selection_invalid;
        return;
    }
    maintainConnection(maintenanceView, 'plan', { groups, expectedStateVersion: maintenanceView.report.stateVersion });
});
maintenanceConfirm.elements.confirmation.addEventListener('input', updateMaintenanceConfirmation);
maintenanceConfirm.addEventListener('submit', event => {
    event.preventDefault();
    if (!maintenancePurge.disabled) {
        maintainConnection(maintenanceView, 'purge', {
            planId: maintenanceView.report.plan.id, confirmConnectionKey: maintenanceConfirm.elements.confirmation.value.trim(),
        });
    }
});

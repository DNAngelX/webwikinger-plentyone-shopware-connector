// SPDX-License-Identifier: GPL-3.0-only

const automationSection = document.getElementById('automation');
const automationRelay = document.getElementById('automation-relay');
const automationStatus = document.getElementById('automation-status');
const automationJobs = document.getElementById('automation-jobs');
const automationRefresh = document.getElementById('automation-refresh');
const shipmentQueue = document.getElementById('shipment-queue');
const shipmentStatus = document.getElementById('shipment-status');
const shipmentButton = shipmentQueue.querySelector('button');
const feedbackActionSelect = shipmentQueue.elements.action;
const documentQueue = document.getElementById('document-queue');
const documentQueueStatus = document.getElementById('document-queue-status');
const documentQueueSelect = documentQueue.elements.documentType;
const documentQueueButton = documentQueue.querySelector('button');
const documentLabels = { invoice: 'Rechnung', delivery_note: 'Lieferschein', credit_note: 'Gutschrift', reversal_document: 'Stornobeleg' };
const feedbackActionLabels = {
    shipment: 'Versandstatus und Sendungsnummern', process: 'Bestellung in Bearbeitung setzen', complete: 'Bestellung abschließen',
    cancel: 'Bestellung stornieren', cancelDelivery: 'Lieferung stornieren', returnDelivery: 'Lieferung als retourniert melden',
    payment: 'Zahlungsstatus abgleichen',
};
const shipmentErrors = {
    shipment_source_invalid: 'Dieser Auftrag konnte nicht gefunden werden.',
    shipment_source_unverified: 'Der Auftrag konnte keinem importierten Shopware-Auftrag eindeutig zugeordnet werden.',
    shipment_connection_scope_mismatch: 'Aktion, Auftragsstatus oder Auftragsherkunft passen nicht zur freigegebenen Verbindung.',
    shipment_source_unavailable: 'Der Auftrag konnte gerade nicht gelesen werden. Versuche es erneut.',
    payment_status_method_unverified: 'Die Zahlungsart dieses PlentyONE-Auftrags konnte nicht eindeutig zugeordnet werden.',
    connection_update_in_progress: 'Die Verbindung wird gerade bearbeitet. Versuche es erneut.',
};
const automationErrors = {
    automation_settings_changed: 'Die Einstellungen wurden geändert. Lade den Status vor dem Speichern erneut.',
    automation_job_unavailable: 'Gib eine Verbindung mit diesem aktivierten Job frei.',
    automation_already_queued: 'Für diesen Job ist bereits ein manueller Start vorgemerkt.',
    automation_interval_invalid: 'Gib ein Intervall zwischen 1 und 10.080 Minuten ein.',
    automation_update_in_progress: 'Die Automatisierung wird gerade aktualisiert. Versuche es gleich erneut.',
    automation_release_changed: 'Die Freigabe wurde seit dem Start geändert.',
    automation_lease_expired: 'Der Relay hat seinen Laufstatus nicht rechtzeitig erneuert.',
};
const automationJobLabels = {
    catalogue: 'Produkte', 'price-stock': 'Preise und Bestände', images: 'Bilder', orders: 'Bestellungen', 'reference-data': 'Stammdaten',
    translations: 'Produktübersetzungen',
    'catalogue-retry': 'Katalogwiederholung',
};
const automationRunLabels = {
    completed: 'Abgeschlossen', no_work: 'Keine Arbeit', partial: 'Teilweise abgeschlossen', failed: 'Fehlgeschlagen', interrupted: 'Unterbrochen',
};

let automationView = null;

function showAutomationConnection(key) {
    if (automationView?.key === key) return;
    automationView = key === null ? null : { key, busy: false, manualKeys: new Map() };
    automationSection.hidden = automationView === null;
    automationRelay.textContent = '';
    automationStatus.textContent = '';
    automationJobs.replaceChildren();
    automationJobs.inert = false;
    automationRefresh.disabled = false;
    shipmentQueue.hidden = true;
    shipmentQueue.reset();
    shipmentStatus.textContent = '';
    shipmentButton.disabled = false;
    documentQueue.hidden = true;
    documentQueue.reset();
    documentQueueStatus.textContent = '';
    documentQueueButton.disabled = false;
    if (automationView) loadAutomation();
}

function automationPath(view) {
    return '/connections/' + encodeURIComponent(view.key) + '/automation';
}

function automationTime(timestamp) {
    return typeof timestamp === 'number' ? runDate.format(timestamp * 1000) : '–';
}

function catalogueRunDiagnosis(run) {
    const signals = run?.diagnosis ?? [];
    const groups = run?.catalogueIssueSummary?.entries ?? [];
    if (signals.length === 0 && groups.length === 0) return null;
    const diagnostic = document.createElement('div');
    diagnostic.className = 'run-diagnosis';
    const labels = {
        no_source_rows: 'Der Katalog hat für diesen Lauf keine Varianten geliefert. Prüfe Katalog und Filter.',
        no_changed_rows: 'Seit dem letzten Abgleich hat der Katalog keine geänderten Varianten geliefert.',
        all_rows_skipped: 'Alle gelesenen Varianten wurden für diesen Lauf übersprungen.',
        invalid_rows: 'Katalogzeilen konnten vor der Übertragung nicht bestätigt werden.',
        product_transfer_failed: 'Varianten konnten nicht übertragen werden.',
        images_waiting_for_product: 'Bilder warten auf ein bestätigtes Shopware-Produkt.',
        image_transfer_failed: 'Bildübertragungen sind fehlgeschlagen.',
        prices_and_stock_current: 'Für die bestätigten Varianten waren Preise und Bestände bereits aktuell.',
    };
    if (signals.length) {
        const list = document.createElement('ul');
        for (const { code, count, reason } of signals) {
            const item = document.createElement('li');
            item.textContent = code === 'interrupted'
                ? (automationErrors[reason] ?? catalogueErrors[reason] ?? issueExplanation(reason))
                : ((Number.isInteger(count) ? count + ' · ' : '') + (labels[code] ?? code));
            if (code === 'images_waiting_for_product' || code === 'image_transfer_failed') {
                const link = document.createElement('a');
                link.href = '#image-queue';
                link.textContent = 'Bilderwarteschlange öffnen';
                item.append(' ', link);
            }
            list.append(item);
        }
        diagnostic.append(list);
    }
    if (groups.length) {
        const phases = { validation: 'Katalogprüfung', product: 'Produktübertragung', media: 'Bilder' };
        const details = document.createElement('details');
        const summary = document.createElement('summary');
        summary.textContent = 'Häufige Ursachen';
        const list = document.createElement('ul');
        for (const { phase, code, count } of groups) {
            const item = document.createElement('li');
            item.textContent = count + ' · ' + (phases[phase] ?? phase) + ' · ' + issueExplanation(code);
            const reason = document.createElement('code');
            reason.textContent = code;
            item.append(document.createElement('br'), reason);
            list.append(item);
        }
        if (run.catalogueIssueSummary.otherCount > 0) {
            const more = document.createElement('li');
            more.textContent = run.catalogueIssueSummary.otherCount + ' weitere Beobachtungen';
            list.append(more);
        }
        const link = document.createElement('a');
        link.href = '#issues';
        link.textContent = 'Katalogfehler öffnen';
        details.append(summary, list, link);
        diagnostic.append(details);
    }

    return diagnostic;
}

function renderAutomation(view, report) {
    automationRelay.textContent = report.relayLastSeenAt
        ? 'Letzter Relay-Kontakt ' + automationTime(report.relayLastSeenAt)
        : 'Für diese Verbindung hat sich noch kein Relay gemeldet.';
    if (report.relayContact?.status === 'delayed') {
        automationRelay.textContent += ' · Vor ' + Math.floor(report.relayContact.ageSeconds / 60) + ' Min. Prüfe den Relay-Zeitplan.';
    }
    const active = report.active;
    if (active) {
        automationRelay.textContent += ' · ' + automationJobLabels[active.job]
            + (active.leaseExpired ? ' · Relay muss Laufstatus prüfen' : ' läuft seit ' + automationTime(active.startedAt));
    }

    automationJobs.replaceChildren(...report.jobs.map(job => automationCard(view, report, job)));
    const actions = [
        ...(report.shipmentExportAvailable ? ['shipment'] : []),
        ...(report.orderStatusActions ?? []).filter(action => Object.hasOwn(feedbackActionLabels, action)),
    ];
    const selection = feedbackActionSelect.value;
    feedbackActionSelect.replaceChildren(...actions.map(action => new Option(feedbackActionLabels[action], action)));
    if (actions.includes(selection)) feedbackActionSelect.value = selection;
    shipmentQueue.hidden = actions.length === 0;
    const documentTypes = (report.orderDocumentTypes ?? []).filter(type => Object.hasOwn(documentLabels, type));
    const currentType = documentQueueSelect.value;
    documentQueueSelect.replaceChildren(...documentTypes.map(type => new Option(documentLabels[type], type)));
    if (documentTypes.includes(currentType)) documentQueueSelect.value = currentType;
    documentQueue.hidden = documentTypes.length === 0;
}

function automationCard(view, report, job) {
    const card = document.createElement('article');
    card.className = 'automation-job';
    const heading = document.createElement('h3');
    heading.textContent = automationJobLabels[job.job];
    const status = document.createElement('small');
    const runnable = report.connectionStatus === 'active' && job.available;
    const supportsOrders = job.job !== 'orders' || report.relayOrderWrites;
    const pending = job.pendingManual?.currentRelease;
    if (!job.available) status.textContent = 'Im freigegebenen Entwurf nicht aktiv';
    else if (report.connectionStatus === 'detached') status.textContent = 'Verbindung getrennt';
    else if (!runnable) status.textContent = 'Verbindung pausiert';
    else if (!supportsOrders) status.textContent = 'Bestellimport am Relay noch nicht freigegeben';
    else if (pending) status.textContent = 'Manueller Start vorgemerkt';
    else status.textContent = job.intervalMinutes === null ? 'Zeitplan pausiert' : 'Alle ' + job.intervalMinutes + ' Minuten';
    card.append(heading, status);

    const times = document.createElement('dl');
    function pair(label, value) {
        const key = document.createElement('dt');
        const content = document.createElement('dd');
        key.textContent = label;
        content.textContent = value;
        times.append(key, content);
    }
    pair(pending ? 'Vorgemerkt am' : 'Nächster Start', runnable && supportsOrders
        ? automationTime(pending ? job.pendingManual.queuedAt : job.nextDueAt) : '–');
    pair('Letzter Versuch', automationTime(job.lastAttempt?.startedAt));
    pair('Zuletzt bestätigt', automationTime(job.lastConfirmedAt));
    pair('Letztes Ergebnis', automationRunLabels[job.lastAttempt?.status] ?? '–');
    card.append(times);
    const diagnostic = catalogueRunDiagnosis(job.lastRun);
    if (diagnostic) {
        if (job.lastRun.revision !== report.revision) {
            const previous = document.createElement('small');
            previous.textContent = 'Lauf aus einer früheren Freigabe';
            diagnostic.prepend(previous);
        }
        card.append(diagnostic);
    }

    const form = document.createElement('form');
    const interval = document.createElement('input');
    interval.type = 'number';
    interval.min = 1;
    interval.max = 10080;
    interval.step = 1;
    interval.required = true;
    interval.value = job.intervalMinutes ?? '';
    const label = document.createElement('label');
    label.textContent = 'Intervall in Minuten';
    label.append(interval);
    const actions = document.createElement('div');
    actions.className = 'actions';
    const save = document.createElement('button');
    save.type = 'submit';
    save.textContent = 'Zeitplan speichern';
    const pause = document.createElement('button');
    pause.type = 'button';
    pause.textContent = 'Zeitplan pausieren';
    pause.disabled = job.intervalMinutes === null;
    const start = document.createElement('button');
    start.type = 'button';
    start.textContent = 'Jetzt starten';
    start.disabled = !runnable || !supportsOrders || pending === true;
    actions.append(save, pause, start);
    form.append(label, actions);
    card.append(form);
    const selection = { job: job.job, expectedVersion: job.version };
    form.addEventListener('submit', event => {
        event.preventDefault();
        changeAutomation(view, 'settings', { ...selection, intervalMinutes: interval.valueAsNumber }, 'Zeitplan gespeichert.');
    });
    pause.addEventListener('click', () => changeAutomation(view, 'settings',
        { ...selection, intervalMinutes: null }, 'Zeitplan pausiert.'));
    start.addEventListener('click', () => {
        const requestKey = view.manualKeys.get(job.job) ?? crypto.randomUUID().replaceAll('-', '');
        view.manualKeys.set(job.job, requestKey);
        changeAutomation(view, 'start', { ...selection, requestKey }, 'Start für die nächste Relay-Abfrage vorgemerkt.');
    });

    const attempt = job.lastAttempt;
    if (attempt) {
        const details = document.createElement('details');
        const summary = document.createElement('summary');
        summary.textContent = 'Letzter Lauf';
        const result = document.createElement('p');
        const seconds = attempt.startedAt ? attempt.finishedAt - attempt.startedAt : null;
        result.textContent = (seconds === null ? '' : 'Dauer ' + seconds + ' s · ') + attempt.confirmed + ' bestätigt';
        details.append(summary, result);
        if (attempt.error && !job.lastRun?.diagnosis?.some(signal => signal.code === 'interrupted' && signal.reason === attempt.error)) {
            const error = document.createElement('p');
            error.textContent = automationErrors[attempt.error] ?? catalogueErrors[attempt.error] ?? attempt.error;
            details.append(error);
        }
        if (attempt.runId) {
            const link = document.createElement('a');
            link.href = '#runs';
            link.textContent = 'Laufprotokoll öffnen';
            link.addEventListener('click', () => loadRunHistory(attempt.runId));
            details.append(link);
        }
        card.append(details);
    }
    return card;
}

async function loadAutomation() {
    const view = automationView;
    if (!view || view.busy) return;
    automationRefresh.disabled = true;
    view.busy = true;
    automationStatus.textContent = 'Jobstatus wird geladen …';
    try {
        const report = await api(automationPath(view));
        if (automationView !== view) return;
        renderAutomation(view, report);
        automationStatus.textContent = '';
    } catch (error) {
        if (automationView === view) automationStatus.textContent = error.message;
    } finally {
        if (automationView === view) {
            view.busy = false;
            automationRefresh.disabled = false;
        }
    }
}

async function changeAutomation(view, action, settings, notice) {
    if (automationView !== view || view.busy) return;
    view.busy = true;
    automationRefresh.disabled = true;
    automationJobs.inert = true;
    automationStatus.textContent = '';
    try {
        const report = await api(automationPath(view) + '/' + action, settings);
        if (automationView !== view) return;
        if (action === 'start') view.manualKeys.delete(settings.job);
        renderAutomation(view, report);
        automationStatus.textContent = notice;
    } catch (error) {
        if (automationView === view) automationStatus.textContent = error.message;
    } finally {
        if (automationView === view) {
            view.busy = false;
            automationRefresh.disabled = false;
            automationJobs.inert = false;
        }
    }
}

automationRefresh.addEventListener('click', loadAutomation);

shipmentQueue.addEventListener('submit', async event => {
    event.preventDefault();
    const view = automationView;
    if (!view || shipmentButton.disabled) return;
    const sourceOrderId = shipmentQueue.elements.sourceOrderId.valueAsNumber;
    const action = feedbackActionSelect.value;
    if (view.shipmentRequest?.sourceOrderId !== sourceOrderId || view.shipmentRequest.action !== action) {
        view.shipmentRequest = { sourceOrderId, action, requestKey: crypto.randomUUID().replaceAll('-', '') };
    }
    shipmentButton.disabled = true;
    shipmentStatus.textContent = '';
    try {
        const shipments = action === 'shipment';
        const endpoint = '/connections/' + encodeURIComponent(view.key) + (shipments ? '/shipments' : '/order-status-updates');
        const { requestKey } = view.shipmentRequest;
        await api(endpoint, { sourceOrderId, requestKey, ...(shipments ? {} : { action }) });
        if (automationView !== view) return;
        view.shipmentRequest = null;
        shipmentQueue.reset();
        shipmentStatus.textContent = 'Rückmeldung vorgemerkt. Der nächste Bestelllauf prüft den aktuellen Auftrag.';
    } catch (error) {
        if (automationView === view) shipmentStatus.textContent = error.message;
    } finally {
        if (automationView === view) shipmentButton.disabled = false;
    }
});

documentQueue.addEventListener('submit', async event => {
    event.preventDefault();
    const view = automationView;
    if (!view || documentQueueButton.disabled) return;
    const sourceOrderId = documentQueue.elements.sourceOrderId.valueAsNumber;
    const documentId = documentQueue.elements.documentId.valueAsNumber;
    const documentType = documentQueueSelect.value;
    documentQueueButton.disabled = true;
    documentQueueStatus.textContent = '';
    try {
        const job = await api('/connections/' + encodeURIComponent(view.key) + '/order-documents', { sourceOrderId, documentId, documentType });
        if (automationView !== view) return;
        documentQueue.reset();
        documentQueueStatus.textContent = job.confirmedAt ? 'Dieser Beleg wurde bereits übertragen.' : 'Beleg für den nächsten Bestelllauf vorgemerkt.';
    } catch (error) {
        if (automationView === view) documentQueueStatus.textContent = error.message;
    } finally {
        if (automationView === view) documentQueueButton.disabled = false;
    }
});

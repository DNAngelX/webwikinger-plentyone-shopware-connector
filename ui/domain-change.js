// SPDX-License-Identifier: GPL-3.0-only

const domainPanel = document.getElementById('domain-change');
const domainForm = document.getElementById('domain-form');
const domainPlanButton = document.getElementById('domain-plan');
const domainRefreshButton = document.getElementById('domain-refresh');
const domainApplyButton = document.getElementById('domain-apply');
const domainSummary = document.getElementById('domain-summary');
const domainStatus = document.getElementById('domain-status');
const domainMissing = document.getElementById('domain-missing');
const domainErrors = {
    domain_connection_must_pause: 'Pausiere die Verbindung vor dem Domainwechsel.',
    domain_work_still_running: 'Ein Lauf wird noch abgeschlossen. Prüfe danach erneut.',
    domain_target_invalid: 'Gib eine vollständige Shopware-Adresse ein.',
    domain_target_unchanged: 'Diese Adresse ist bereits hinterlegt.',
    domain_plan_stale: 'Die Freigabe wurde geändert. Bereite den Wechsel erneut vor.',
    domain_proof_required: 'Die Prüfung fehlt oder ist abgelaufen. Lasse die neue Adresse am Relay erneut prüfen.',
    domain_database_mismatch: 'Die Adressen führen zu unterschiedlichen Shopware-Datenbanken. Für ein unabhängiges System ist eine neue Verbindung erforderlich.',
    domain_source_identity_changed: 'Die bisherige Adresse führt zu einer anderen Shopware-Installation.',
    domain_probe_address_mismatch: 'Die Adressen am Relay weichen vom Wechselplan ab.',
    domain_missing_targets: 'Mindestens eine hinterlegte Zuordnung fehlt am Ziel.',
};
const domainKinds = {
    salesChannel: 'Verkaufskanal', payment: 'Zahlungsart', shipping: 'Versandart', tax: 'Steuer',
    mediaFolder: 'Medienordner', customerGroup: 'Kundengruppe', currency: 'Währung', rule: 'Preisregel', product: 'Produkt',
    manufacturer: 'Hersteller', deliveryTime: 'Lieferzeit', unit: 'Maßeinheit',
    category: 'Kategorie', propertyOption: 'Eigenschaftsauswahl', propertyGroup: 'Eigenschaftsgruppe', tag: 'Tag',
};
let domainView = null;

function showDomainConnection(key) {
    if (domainView?.key === key) return;
    domainView = key === null ? null : { key, plan: null, working: false };
    domainPanel.open = false;
    domainForm.reset();
    domainSummary.textContent = '';
    domainStatus.textContent = '';
    domainMissing.replaceChildren();
    domainMissing.hidden = true;
    domainApplyButton.hidden = true;
}

function updateDomainControls() {
    const paused = connectionState?.status === 'paused';
    const view = domainView;
    domainPlanButton.disabled = !paused || !view || view.working;
    domainRefreshButton.disabled = !view || view.working;
    domainApplyButton.disabled = !paused || !view || view.working || view.plan?.status !== 'verified';
}

function showDomainPlan(view, plan) {
    view.plan = plan;
    domainSummary.textContent = plan ? (plan.sourceUrl ?? 'Bisherige LAN-Relay-Adresse') + ' → ' + plan.targetUrl : '';
    const descriptions = {
        pending: 'Der Relay prüft die gespeicherten Adressen und die bestehende Installation.',
        verified: 'Dieselbe Shopware-Installation und die hinterlegten Ziele wurden bestätigt.',
        applied: 'Die neue Adresse ist gespeichert. Die Verbindung ist bis zur Freigabe pausiert.',
        stale: domainErrors.domain_plan_stale,
    };
    domainStatus.textContent = plan?.status === 'mismatch'
        ? plan.issues.map(issue => domainErrors[issue] ?? issue).join(' ')
        : (descriptions[plan?.status] ?? '');
    domainMissing.replaceChildren();
    for (const missing of plan?.missing ?? []) {
        const row = document.createElement('li');
        row.textContent = (domainKinds[missing.kind] ?? missing.kind) + ' · ' + missing.id;
        domainMissing.append(row);
    }
    domainMissing.hidden = domainMissing.childElementCount === 0;
    domainApplyButton.hidden = plan?.status !== 'verified';
    updateDomainControls();
}

async function changeDomain(action, body) {
    const view = domainView;
    if (!view || view.working) return;
    view.working = true;
    updateDomainControls();
    try {
        const path = '/connections/' + encodeURIComponent(view.key) + '/domain-change';
        const reply = await api(action ? path + '/' + action : path, body);
        if (domainView !== view) return;
        showDomainPlan(view, reply.change);
        if (action === 'apply' && reply.change.appliedRevision) {
            await openDraft(reply.change.appliedRevision);
        }
    } catch (error) {
        if (domainView === view) domainStatus.textContent = error.message;
    } finally {
        if (domainView === view) {
            view.working = false;
            updateDomainControls();
        }
    }
}

domainPanel.addEventListener('toggle', () => {
    if (domainPanel.open) changeDomain();
});
domainRefreshButton.addEventListener('click', () => changeDomain());
domainForm.addEventListener('submit', event => {
    event.preventDefault();
    if (domainPlanButton.disabled) return;
    changeDomain('plan', { targetUrl: domainForm.elements.target.value.trim(), expectedStateVersion: connectionState.stateVersion });
});
domainApplyButton.addEventListener('click', () => {
    if (!domainApplyButton.disabled) changeDomain('apply', { planId: domainView.plan.id });
});

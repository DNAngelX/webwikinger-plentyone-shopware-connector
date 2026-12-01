// SPDX-License-Identifier: GPL-3.0-only

import { createHash } from 'node:crypto';
import { ShopwareAdmin, shopwareOrigin, shopwareAccessToken } from './shopware.mjs';
import { plentyApi as legacySettingsApi } from './plenty-session.mjs';
import { inspectLegacyNumericReferences, legacyReferenceScan } from './legacy-reference-recovery.mjs';

export { legacySettingsApi };

const wizardPath = 'wizards/psc-configuration-assistant/data';
const connector = 'webwikinger-shopware/v1/';
const uuid = /^[a-f0-9]{32}$/;
const hash = /^[a-f0-9]{64}$/;
const integer = value => /^[0-9]+$/.test(String(value ?? '')) && Number.isSafeInteger(Number(value));
const positiveInt = value => integer(value) && Number(value) > 0;
const fingerprint = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const mappings = {
    payment: ['match_pm', 'paymentMethodId', 'swPaymentMethodId'],
    shipping: ['match_sm', 'shippingMethodId', 'swShippingMethodId'],
    tax: ['match_tax', 'taxId', 'swTaxId'],
    mediaFolder: ['match_media', null, 'swMediaId'],
    customerGroup: ['match_class', 'classId', 'swClassId'],
};
const controls = { products: 'catalog_controls', images: 'images_controls', stocks: 'stock_controls', prices: 'price_controls' };
const options = { item_cross_selling: 'exportCrossSelling', variation_overwrite: 'activateMainWithActiveVariants',
    variation_copy: 'exportMainVariationCopies', import_all_images: 'ignoreProductImageAvailability',
    import_all_no_active_images: 'fallbackToAllItemImages' };
const cancellationFields = { maxStatusId: 'cancellation_status_block', customerStatusId: 'cancellation_status_by_customer',
    fallbackStatusId: 'cancellation_status_fallback' };
const mediaKeys = new Map([['product', 'default'], ['file_type_properties', 'productFiles'], ['manufacturer', 'manufacturer']]);
const bidirectional = new Set(['payment', 'shipping', 'channel']);

function entries(data) {
    if (data?.wizardKey !== 'psc-configuration-assistant' || !data.data || typeof data.data !== 'object') {
        throw new Error('legacy_settings_unavailable');
    }
    return Object.values(data.data).filter(row => row && positiveInt(row.configuration_id));
}

export async function listLegacySettings(read) {
    const records = entries(await read(wizardPath));
    const counts = new Map();
    for (const row of records) {
        const id = Number(row.configuration_id);
        counts.set(id, (counts.get(id) ?? 0) + 1);
    }
    return [...counts].sort(([left], [right]) => left - right)
        .map(([legacyConnectionId, count]) => ({ legacyConnectionId, status: count === 1 ? 'available' : 'ambiguous' }));
}

function flag(value) {
    if ([true, 1, '1', 'true'].includes(value)) return true;
    if ([false, 0, '0', 'false'].includes(value)) return false;
    return null;
}

function positiveDecimalId(value) {
    const text = String(value ?? '');
    const id = Number(text);
    return /^\d{1,12}(?:\.\d{1,6})?$/.test(text) && Number.isFinite(id) && id > 0 ? String(id) : null;
}

function legacyRows(source) {
    const rows = new Map();
    const add = row => rows.set(fingerprint(row), row);
    for (const [kind, [field, plentyKey, targetKey]] of Object.entries(mappings)) {
        for (const row of Array.isArray(source[field]) ? source[field] : []) {
            if (kind === 'mediaFolder' && !mediaKeys.has(row?.mediaType)) continue;
            const value = row?.[plentyKey];
            const plentyId = kind === 'mediaFolder' ? mediaKeys.get(row.mediaType) : (integer(value) ? String(Number(value)) : null);
            const shopwareId = uuid.test(row?.[targetKey] ?? '') ? row[targetKey] : null;
            let reason = null;
            if (plentyId === null || shopwareId === null || (['payment', 'shipping'].includes(kind) && !positiveInt(plentyId))
                || (kind === 'tax' && Number(plentyId) > 5)) {
                reason = 'invalid_legacy_mapping';
            }
            // In the old connector this flag controls the financial posting, not the method mapping on the order.
            const paymentStates = row?.payment_filter;
            const importPaid = !reason && kind === 'payment' && flag(row.paymentAllow) === true
                && (paymentStates == null || (Array.isArray(paymentStates) && (!paymentStates.length || paymentStates.includes('paid'))));
            add({ kind, plentyId, shopwareId, ...(importPaid ? { importPaid: true } : {}), ...(reason ? { reason } : {}) });
        }
    }
    for (const row of Array.isArray(source.channels) ? source.channels : []) {
        const plentyId = positiveDecimalId(row?.referrerValue);
        const shopwareId = uuid.test(row?.channelValue ?? '') ? row.channelValue : null;
        const plentyClientId = positiveInt(row?.webstoreValue) ? Number(row.webstoreValue) : null;
        const reason = !shopwareId || !plentyClientId ? 'invalid_legacy_mapping' : !plentyId ? 'legacy_referrer_requires_review' : null;
        add({ kind: 'channel', plentyId, shopwareId, plentyClientId, ...(reason ? { reason } : {}) });
    }
    for (const [kind, key] of Object.entries(controls)) {
        const enabled = flag(source[key]?.toggle);
        if (enabled !== null) add({ kind: 'job', job: kind, enabled });
    }
    for (const [sourceKey, option] of Object.entries(options)) {
        const enabled = flag(source[sourceKey]);
        if (enabled !== null) add({ kind: 'option', option, enabled });
    }
    const manufacturerContacts = flag(source.manufacturers_controls?.contact_fields);
    if (manufacturerContacts !== null) add({ kind: 'option', option: 'exportManufacturerContacts', enabled: manufacturerContacts });
    return [...rows].sort(([left], [right]) => left.localeCompare(right));
}

async function referenceIds(read, kind) {
    const ids = new Set();
    for (let page = 1; page <= 100; page++) {
        const result = await read(connector + 'reference/' + kind + '?page=' + page);
        if (result?.kind !== kind || result.page !== page || !Array.isArray(result.entries)
            || typeof result.hasNextPage !== 'boolean') throw new Error('legacy_plenty_reference_unavailable');
        for (const { id } of result.entries) {
            const canonical = ['referrer', 'orderStatus'].includes(kind) ? positiveDecimalId(id) : integer(id) ? String(Number(id)) : null;
            if (canonical !== null) ids.add(canonical);
        }
        if (!result.hasNextPage) return ids;
    }
    throw new Error('legacy_plenty_reference_incomplete');
}

async function cancellationRecord(source, configuration, read) {
    if (!Object.values(cancellationFields).some(field => Object.hasOwn(source, field))) return null;
    const ids = Object.fromEntries(Object.entries(cancellationFields).map(([field, legacy]) => [field, positiveDecimalId(source[legacy])]));
    let status = 'legacy_cancellation_status_invalid';
    let settings = null;
    if (Object.values(ids).every(id => id !== null)) {
        settings = Object.fromEntries(Object.entries(ids).map(([field, id]) => [field, Number(id)]));
        const nativeIds = await referenceIds(read, 'orderStatus');
        const existing = configuration.orderCancellationImport;
        status = Object.values(ids).some(id => !nativeIds.has(id)) ? 'plenty_reference_missing'
            : !existing ? 'matched' : Object.keys(settings).every(field => settings[field] === existing[field])
                ? 'already_assigned' : 'existing_mapping_conflict';
    }
    const record = { kind: 'orderCancellationImport', settings, status };
    return { id: fingerprint(record), ...record };
}

function mergeStatus(current, row) {
    const { kind, plentyId, shopwareId } = row;
    if (kind === 'job') return current.jobs[row.job] === row.enabled ? 'already_assigned' : 'matched';
    if (kind === 'option') return (current[row.option] ?? false) === row.enabled ? 'already_assigned' : 'matched';
    const existing = kind === 'channel'
        ? current.channelAssignments.map(x => ({ plentyId: String(x.plentyReferrerId), shopwareId: x.shopwareSalesChannelId }))
        : current.mappings[kind] ?? [];
    const same = existing.find(x => x.plentyId === plentyId && x.shopwareId === shopwareId);
    if (same) return kind === 'payment' && row.importPaid && same.importPaid !== true ? 'matched' : 'already_assigned';
    if (existing.some(x => x.plentyId === plentyId || (bidirectional.has(kind) && x.shopwareId === shopwareId))) {
        return 'existing_mapping_conflict';
    }
    return 'matched';
}

async function priceContextRecords(source, channels, current, shopware) {
    const channelRecords = new Map(channels.filter(row => row.kind === 'channel' && row.shopwareId
        && row.plentyClientId === current.plentyClientId).map(row => [row.shopwareId, row]));
    const ordered = [...new Set((Array.isArray(source.channels) ? source.channels : []).map(row => row?.channelValue))]
        .map(id => channelRecords.get(id)).filter(Boolean);
    if (!ordered.length) return [];
    const eligible = new Set(ordered.filter(row => ['matched', 'already_assigned'].includes(row.status)));
    const defaults = await shopware.salesChannelPriceDefaults([...eligible].map(row => row.shopwareId)).catch(error => {
        if (/^shopware_http_403(?::|$)/.test(error?.message ?? '')) return new Map();
        throw error;
    });
    const existing = current.priceContexts ?? [];
    return ordered.map((channel, index) => {
        const target = defaults.get(channel.shopwareId);
        const context = target ? { shopwareSalesChannelId: channel.shopwareId, ...target } : null;
        const status = !eligible.has(channel) ? 'legacy_price_channel_unverified'
            : context === null ? 'shopware_price_defaults_missing'
            : existing.some(row => row.shopwareSalesChannelId === channel.shopwareId && row.countryCode === context.countryCode
                && row.currencyCode === context.currencyCode && row.shopwareCurrencyId === context.shopwareCurrencyId) ? 'already_assigned'
            : existing.some(row => (row.currencyCode === context.currencyCode) !== (row.shopwareCurrencyId === context.shopwareCurrencyId))
                ? 'existing_mapping_conflict' : 'matched';
        const row = { kind: 'priceContext', priority: index + 1, plentyId: channel.plentyId, shopwareId: channel.shopwareId,
            channelRecordId: channel.status === 'matched' ? channel.id : null, context, status };
        return { id: fingerprint(row), ...row };
    });
}

async function legacyPriceTypes(read, ids) {
    const matches = new Map();
    for (let page = 1; page <= 100; page++) {
        const result = await read('items/sales_prices?itemsPerPage=100&page=' + page);
        if (!Array.isArray(result?.entries) || Number(result.page) !== page || typeof result.isLastPage !== 'boolean') {
            throw new Error('legacy_plenty_prices_unavailable');
        }
        for (const row of result.entries) {
            if (ids.has(Number(row.id))) {
                matches.set(Number(row.id), { type: row.type, currencies: new Set((row.currencies ?? []).map(item => item.currency)) });
            }
        }
        if (result.isLastPage || matches.size === ids.size) return matches;
    }
    throw new Error('legacy_plenty_reference_incomplete');
}

function legacyQuantity(value, max) {
    return positiveInt(value) && Number(value) <= max ? Number(value) : null;
}

const blankLegacyValue = value => value == null || value === '';
const orderTiers = rows => [...rows].sort((a, b) => (a.quantityEnd ?? 2147483647) - (b.quantityEnd ?? 2147483647)
    || a.shopwareCurrencyId.localeCompare(b.shopwareCurrencyId));

async function advancedPriceRecords(source, current, contexts, read, shopware) {
    if (!Array.isArray(source.match_rules) || source.match_rules.length === 0) return [];
    const rules = new Map();
    for (const row of source.match_rules) {
        const ruleId = uuid.test(row?.rule_id ?? '') ? row.rule_id : null;
        const quantityEnd = legacyQuantity(row?.rule_quantity, 2147483646);
        const salesPriceId = legacyQuantity(row?.sale_price_id, 2147483647);
        const listPriceId = legacyQuantity(row?.sale_price_list_id, 2147483647);
        const invalid = ruleId === null || salesPriceId === null
            || (quantityEnd === null && !blankLegacyValue(row?.rule_quantity))
            || (listPriceId === null && !blankLegacyValue(row?.sale_price_list_id));
        if (!rules.has(ruleId)) rules.set(ruleId, []);
        rules.get(ruleId).push({ quantityEnd, salesPriceId, listPriceId, invalid });
    }
    const eligible = [...rules].filter(([, rows]) => rows.length <= 100 && !rows.some(row => row.invalid));
    const currencies = new Map(contexts.map(row => [row.context?.shopwareCurrencyId, row.context?.currencyCode]));
    const usable = currencies.size === 1 && contexts.every(row => ['matched', 'already_assigned'].includes(row.status));
    const [[shopwareCurrencyId, currencyCode] = []] = currencies;
    const ids = new Set(eligible.flatMap(([, rows]) => rows.flatMap(row => [row.salesPriceId, row.listPriceId])).filter(Boolean));
    const [types, missing] = usable && eligible.length
        ? await Promise.all([legacyPriceTypes(read, ids), shopware.missingReferences('rule', eligible.map(([rule]) => rule))])
        : [new Map(), []];
    const allowed = (id, type) => {
        const price = types.get(id);
        return price?.type === type && (price.currencies.has(currencyCode) || price.currencies.has('-1'));
    };
    return [...rules].sort(([a], [b]) => String(a).localeCompare(String(b))).map(([ruleId, rows]) => {
        const existing = (current.advancedPrices ?? []).filter(row => row.ruleId === ruleId);
        const tiers = usable && !rows.some(row => row.invalid) ? orderTiers(rows.map(({ quantityEnd, salesPriceId, listPriceId }) =>
            ({ ruleId, quantityEnd, currencyCode, shopwareCurrencyId, salesPriceId, listPriceId }))) : [];
        let status = 'matched';
        if (rows.some(row => row.invalid)) status = 'invalid_legacy_price_rule';
        else if (rows.length > 100) status = 'legacy_price_rule_limit';
        else if (new Set(rows.map(row => row.quantityEnd)).size !== rows.length) status = 'legacy_price_rule_ambiguous';
        else if (!usable) status = 'legacy_price_rule_currency_requires_review';
        else if (missing.includes(ruleId)) status = 'shopware_reference_missing';
        else if (tiers.some(row => !allowed(row.salesPriceId, 'default') || (row.listPriceId !== null && !allowed(row.listPriceId, 'rrp')))) {
            status = 'legacy_price_rule_source_requires_review';
        } else if (existing.length) {
            status = JSON.stringify(orderTiers(existing)) === JSON.stringify(tiers) ? 'already_assigned' : 'existing_mapping_conflict';
        }
        const result = { kind: 'advancedPriceRule', shopwareId: ruleId, tiers, status };
        return { id: fingerprint(result), ...result };
    });
}

export async function inspectLegacySettings(draft, legacyConnectionId, targetOrigin, read, shopware, requestedScan) {
    const sourceId = Number(legacyConnectionId);
    const scan = legacyReferenceScan(requestedScan);
    if (!positiveInt(sourceId) || !hash.test(draft?.revision ?? '') || !draft.configuration) throw new Error('invalid_legacy_settings_selection');
    const sources = entries(await read(wizardPath)).filter(row => Number(row.configuration_id) === sourceId);
    if (sources.length !== 1) throw new Error(sources.length ? 'legacy_settings_source_ambiguous' : 'legacy_settings_source_missing');
    const [source] = sources;
    const current = draft.configuration;
    const rows = legacyRows(source);
    const scoped = rows.filter(([, row]) => !row.reason && row.shopwareId
        && (row.kind !== 'channel' || row.plentyClientId === current.plentyClientId));
    const targetTypes = new Map();
    const plentyTypes = new Set();
    for (const [, { kind, shopwareId }] of scoped) {
        const target = kind === 'channel' ? 'salesChannel' : kind;
        if (!targetTypes.has(target)) targetTypes.set(target, new Set());
        targetTypes.get(target).add(shopwareId);
        if (!['mediaFolder', 'tax'].includes(kind)) plentyTypes.add(kind === 'channel' ? 'referrer' : kind);
    }
    const [installationId, missingEntries, plentyEntries, cancellation] = await Promise.all([
        shopware.installationId(),
        Promise.all([...targetTypes].map(async ([kind, ids]) => [kind, new Set(await shopware.missingReferences(kind, [...ids]))])),
        Promise.all([...plentyTypes].map(async kind => [kind, await referenceIds(read, kind)])),
        cancellationRecord(source, current, read),
    ]);
    const missing = new Map(missingEntries);
    const plentyIds = new Map(plentyEntries);
    const proposed = scoped.map(([, row]) => row);
    const records = rows.map(([id, row]) => {
        const { kind, reason, ...data } = row;
        let status = reason;
        if (!status && row.shopwareId) {
            const target = kind === 'channel' ? 'salesChannel' : kind;
            const sourceKind = kind === 'channel' ? 'referrer' : kind;
            const ambiguous = proposed.some(other => other !== row && other.kind === kind
                && (other.plentyId === row.plentyId || (bidirectional.has(kind) && other.shopwareId === row.shopwareId)));
            if (kind === 'channel' && row.plentyClientId !== current.plentyClientId) status = 'legacy_plenty_client_mismatch';
            else if (ambiguous) status = 'legacy_mapping_ambiguous';
            else if (plentyIds.has(sourceKind) && !plentyIds.get(sourceKind).has(row.plentyId)) status = 'plenty_reference_missing';
            else if (missing.get(target)?.has(row.shopwareId)) status = 'shopware_reference_missing';
        }
        return { id, kind, ...data, status: status ?? mergeStatus(current, row) };
    });
    records.sort((a, b) => a.kind.localeCompare(b.kind) || String(a.plentyId ?? a.job ?? a.option ?? '').localeCompare(
        String(b.plentyId ?? b.job ?? b.option ?? '')) || a.id.localeCompare(b.id));
    const contexts = await priceContextRecords(source, records, current, shopware);
    const priceRules = await advancedPriceRecords(source, current, contexts, read, shopware);
    records.push(...contexts, ...priceRules);
    if (cancellation) records.push(cancellation);
    const references = scan ? await inspectLegacyNumericReferences(scan, current, read, shopware) : null;
    if (references) records.push(...references.records);
    const manualReview = ['catalogue', 'order_import_rules', 'job_schedules'];
    if (priceRules.some(row => !['matched', 'already_assigned'].includes(row.status))) manualReview.push('advanced_prices');
    if (Array.isArray(source.match_media) && source.match_media.some(row => !mediaKeys.has(row?.mediaType))) {
        manualReview.push('non_product_media');
    }
    const report = { legacyConnectionId: sourceId, connectionKey: current.connectionKey, baseRevision: draft.revision,
        installationId, records, manualReview, ...(references ? { shopwareReferences: references.page } : {}) };
    return { ...report, reviewId: fingerprint([targetOrigin, report]) };
}

export function withReviewedLegacySettings(draft, report, review) {
    if (report.reviewId !== review?.reviewId || report.baseRevision !== draft.revision) {
        throw new Error('legacy_settings_review_stale');
    }
    const { ids } = review;
    if (!Array.isArray(ids) || ids.length === 0 || ids.length > 250 || ids.some(id => !hash.test(id ?? ''))
        || new Set(ids).size !== ids.length) {
        throw new Error('invalid_legacy_settings_review_selection');
    }
    const allowed = new Map(report.records.filter(row => row.status === 'matched').map(row => [row.id, row]));
    if (ids.some(id => !allowed.has(id))) throw new Error('legacy_settings_selection_unverified');
    const config = structuredClone(draft.configuration);
    const selected = new Set(ids);
    const contexts = report.records.filter(row => row.kind === 'priceContext' && selected.has(row.id));
    const advancedPrices = report.records.filter(row => row.kind === 'advancedPriceRule' && selected.has(row.id))
        .flatMap(row => row.tiers);
    if (contexts.some(row => row.channelRecordId && !selected.has(row.channelRecordId))) {
        throw new Error('legacy_price_channel_requires_selection');
    }
    const mergedContexts = [...(config.priceContexts ?? []), ...contexts.map(row => row.context)];
    if (mergedContexts.length > 25) throw new Error('legacy_price_context_limit');
    const currencies = new Map(mergedContexts.map(row => [row.currencyCode, row.shopwareCurrencyId]));
    if (currencies.size !== new Set(mergedContexts.map(row => row.shopwareCurrencyId)).size
        || mergedContexts.some(row => currencies.get(row.currencyCode) !== row.shopwareCurrencyId)) {
        throw new Error('legacy_price_currency_conflict');
    }
    for (const id of [...ids].sort()) {
        const row = allowed.get(id);
        if (['priceContext', 'advancedPriceRule'].includes(row.kind)) continue;
        if (row.kind === 'job') config.jobs[row.job] = row.enabled;
        else if (row.kind === 'option') config[row.option] = row.enabled;
        else if (row.kind === 'orderCancellationImport') config.orderCancellationImport = row.settings;
        else if (row.kind === 'channel') config.channelAssignments.push({
            shopwareSalesChannelId: row.shopwareId, plentyReferrerId: Number(row.plentyId),
        });
        else {
            const rows = config.mappings[row.kind] ??= [];
            const matching = row.importPaid && rows.find(entry => entry.plentyId === row.plentyId && entry.shopwareId === row.shopwareId);
            if (matching) matching.importPaid = true;
            else rows.push({ plentyId: row.plentyId, shopwareId: row.shopwareId, ...(row.importPaid ? { importPaid: true } : {}) });
        }
    }
    if (contexts.length) config.priceContexts = mergedContexts;
    if (advancedPrices.length) {
        config.advancedPrices = [...(config.advancedPrices ?? []), ...advancedPrices];
        if (config.advancedPrices.length > 100) throw new Error('legacy_advanced_price_limit');
        const currencyIds = new Map(config.advancedPrices.map(row => [row.currencyCode, row.shopwareCurrencyId]));
        if (currencyIds.size !== new Set(config.advancedPrices.map(row => row.shopwareCurrencyId)).size
            || config.advancedPrices.some(row => currencyIds.get(row.currencyCode) !== row.shopwareCurrencyId)) {
            throw new Error('legacy_price_currency_conflict');
        }
    }
    return config;
}

export async function reviewLegacySettings(revision, legacyConnectionId, read, environment, review, scan) {
    if (!hash.test(revision ?? '') || !positiveInt(legacyConnectionId)) throw new Error('invalid_legacy_settings_selection');
    const drafts = connector + 'setup/drafts';
    const draft = await read(drafts + '/' + revision);
    const config = draft.configuration;
    if (draft.revision !== revision || !config) throw new Error('unexpected_connector_revision');
    const options = { allowPrivateHttp: config.transport === 'lanRelay' };
    const origin = shopwareOrigin(environment.SHOPWARE_CONNECTOR_URL, options);
    if (config.shopwareUrl === null
        ? environment.SHOPWARE_CONNECTOR_CONNECTION_KEY !== config.connectionKey
        : origin !== config.shopwareUrl) throw new Error('unexpected_shopware_target');
    const shopware = new ShopwareAdmin(origin, await shopwareAccessToken(origin, environment, options), options);
    const state = await read(connector + 'connections/' + encodeURIComponent(config.connectionKey) + '/state');
    const report = await inspectLegacySettings(draft, legacyConnectionId, origin, read, shopware, scan);
    if (state.targetIdentity && report.installationId !== state.targetIdentity) throw new Error('unexpected_shopware_installation');
    if (!review) return report;
    const candidate = withReviewedLegacySettings(draft, report, review);
    const expected = await read(connector + 'setup/preview', candidate);
    if (!hash.test(expected.revision ?? '') || expected.state !== 'draft'
        || expected.configuration?.connectionKey !== config.connectionKey) throw new Error('legacy_settings_draft_not_confirmed');
    const saved = await read(drafts, expected.configuration);
    if (saved.revision !== expected.revision || saved.state !== 'draft'
        || JSON.stringify(saved.configuration) !== JSON.stringify(expected.configuration)) {
        throw new Error('legacy_settings_draft_not_confirmed');
    }
    return { connectionKey: config.connectionKey, legacyConnectionId: Number(legacyConnectionId), baseRevision: revision,
        draftRevision: saved.revision, reviewId: review.reviewId, warnings: saved.warnings, released: false };
}

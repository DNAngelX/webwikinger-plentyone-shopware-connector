// SPDX-License-Identifier: GPL-3.0-only

import { randomBytes } from 'node:crypto';
import { ShopwareAdmin, shopwareAccessToken, shopwareOrigin } from './shopware.mjs';
import { mappingApi, mappingPages } from './product-mappings.mjs';

const connectionPattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;
const revisionPattern = /^[a-f0-9]{64}$/;

export async function inspectDomain(source, target, configuration, request = null) {
    const [sourceInstallation, targetInstallation] = await Promise.all([source.installationId(), target.installationId()]);
    const proofKey = randomBytes(32).toString('hex');
    const sourceProof = await source.domainProof(proofKey, true);
    const targetProof = await target.domainProof(proofKey);
    const missing = [];
    if (sourceInstallation === targetInstallation && sourceProof === targetProof) {
        const dynamicProperties = configuration.dynamicProperties ?? [];
        const groups = [
            ['salesChannel', configuration.channelAssignments.map(row => row.shopwareSalesChannelId)],
            ...['payment', 'shipping', 'tax', 'mediaFolder', 'customerGroup', 'manufacturer', 'deliveryTime', 'unit', 'tag'].map(kind =>
                [kind, (configuration.mappings[kind] ?? []).map(row => row.shopwareId)]),
            ['category', [configuration.shopwareCategoryRootId, ...(configuration.mappings.category ?? []).map(row => row.shopwareId)].filter(Boolean)],
            ['cmsPage', [configuration.shopwareCategoryCmsPageId].filter(Boolean)],
            ['propertyOption', [...(configuration.mappings.propertyOption ?? []), ...(configuration.mappings.variantOption ?? []),
                ...dynamicProperties.flatMap(rule => rule.values)].map(row => row.shopwareId)],
            ['propertyGroup', [...dynamicProperties, ...(configuration.variantAttributeGroups ?? [])].map(rule => rule.shopwareGroupId).filter(Boolean)],
            ['currency', [configuration.priceCurrencyId, configuration.purchasePriceCurrencyId,
                ...[...(configuration.priceContexts ?? []), ...(configuration.advancedPrices ?? [])].map(row => row.shopwareCurrencyId)].filter(Boolean)],
            ['language', (configuration.translationCatalogues ?? []).map(row => row.shopwareLanguageId)],
            ['rule', (configuration.advancedPrices ?? []).map(row => row.ruleId)],
            ['product', (configuration.productOverrides ?? []).map(row => row.shopwareId).filter(Boolean)],
        ];
        for (const [kind, ids] of groups) {
            if (ids.length === 0) continue;
            const absent = await target.missingReferences(kind, [...new Set(ids)]);
            missing.push(...absent.map(id => ({ kind, id })));
        }
        for (const [setId, inline] of [[configuration.productMappingSetId, new Set((configuration.productOverrides ?? []).map(row => row.variationId))],
            [configuration.productCopyMappingSetId, new Set()]]) {
            if (!setId || missing.length >= 100) continue;
            if (!request) throw new Error('domain_product_mapping_set_unavailable');
            for await (const entries of mappingPages(request, { ...configuration, productMappingSetId: setId })) {
                const ids = entries.filter(row => row.shopwareId && !inline.has(row.variationId)).map(row => row.shopwareId);
                const absent = ids.length ? await target.missingReferences('product', ids) : [];
                missing.push(...absent.map(id => ({ kind: 'product', id })));
                if (missing.length >= 100) break;
            }
        }
    }
    return { sourceInstallation, targetInstallation, sourceProof, targetProof, missing: missing.slice(0, 100) };
}

export async function verifyDomain(connectionKey, request, environment = process.env) {
    if (!connectionPattern.test(connectionKey ?? '') || environment.SHOPWARE_CONNECTOR_CONNECTION_KEY !== connectionKey) {
        throw new Error('domain_wrong_relay_connection');
    }
    if (!environment.SHOPWARE_CONNECTOR_URL || !environment.SHOPWARE_NEXT_URL) {
        throw new Error('domain_relay_addresses_required');
    }
    const path = 'connections/' + encodeURIComponent(connectionKey) + '/domain-change';
    const { change } = await request(path);
    if (!change || !['pending', 'mismatch', 'verified'].includes(change.status) || !revisionPattern.test(change.sourceRevision)) {
        throw new Error('domain_no_plan_to_verify');
    }
    const state = await request('connections/' + encodeURIComponent(connectionKey) + '/state');
    if (state.status !== 'paused' || state.revision !== change.sourceRevision || state.stateVersion !== change.stateVersion) {
        throw new Error('domain_connection_must_pause');
    }
    const draft = await request('setup/drafts/' + change.sourceRevision);
    if (draft.revision !== change.sourceRevision || draft.configuration?.connectionKey !== connectionKey) {
        throw new Error('domain_source_draft_invalid');
    }
    const config = draft.configuration;
    const options = { allowPrivateHttp: config.transport === 'lanRelay' };
    const sourceUrl = shopwareOrigin(environment.SHOPWARE_CONNECTOR_URL, options);
    const targetUrl = shopwareOrigin(environment.SHOPWARE_NEXT_URL, options);
    if ((config.shopwareUrl !== null && config.shopwareUrl !== sourceUrl) || change.targetUrl !== targetUrl || sourceUrl === targetUrl) {
        throw new Error('domain_probe_address_mismatch');
    }
    const destinationCredentials = {
        SHOPWARE_ACCESS_TOKEN: environment.SHOPWARE_NEXT_ACCESS_TOKEN,
        SHOPWARE_INTEGRATION_KEY: environment.SHOPWARE_NEXT_INTEGRATION_KEY,
        SHOPWARE_INTEGRATION_SECRET: environment.SHOPWARE_NEXT_INTEGRATION_SECRET,
    };
    const [sourceToken, targetToken] = await Promise.all([
        shopwareAccessToken(sourceUrl, environment, options), shopwareAccessToken(targetUrl, destinationCredentials, options),
    ]);
    const observation = await inspectDomain(new ShopwareAdmin(sourceUrl, sourceToken, options),
        new ShopwareAdmin(targetUrl, targetToken, options), config, path => request(path.slice(mappingApi.length)));

    return request(path + '/observe', { ...observation, planId: change.id, sourceUrl, targetUrl });
}

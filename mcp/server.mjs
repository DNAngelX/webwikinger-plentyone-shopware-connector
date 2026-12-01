// SPDX-License-Identifier: GPL-3.0-only

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { referenceKinds, ShopwareAdmin, shopwareAccessToken, shopwareOrigin } from "../relay/shopware.mjs";
import { verifyDomain } from "../relay/domain-probe.mjs";
import { legacySettingsApi, listLegacySettings, reviewLegacySettings } from "../relay/legacy-settings.mjs";
import { inspectPaymentCaptures } from "../relay/order-plan.mjs";
import { orderStatusActions } from "../relay/order-status.mjs";
import { orderDocumentTypes } from "../relay/order-document.mjs";
import { syncActiveOrderAddresses } from "../relay/order-address-change.mjs";
import { syncActiveOrderPaymentMethod } from "../relay/order-payment-method.mjs";
import { previewActiveOrderCancellation } from "../relay/order-cancellation.mjs";
import { verifyActiveOrderBackendLink } from "../relay/verify-order-backend-link.mjs";
import { providerReferenceTypes } from "../relay/order-payment-reference.mjs";
import { catalogueLegacyProductCandidates, reviewLegacyProducts } from "../relay/legacy-product-preflight.mjs";
import { legacyReferenceId } from "../relay/legacy-product-references.mjs";
import { reviewLegacyVisibility } from "../relay/legacy-visibility.mjs";
import { reviewLegacyOrders } from "../relay/legacy-orders.mjs";
import { captureLegacyCatalogueFilters, listLegacyCatalogues, migrateLegacyCatalogue, previewLegacyCatalogue } from "../ui/legacy-catalogue.js";

const endpoint = new URL(process.env.PLENTY_CONNECTOR_URL ?? "");
const token = process.env.PLENTY_CONNECTOR_TOKEN;
if (endpoint.protocol !== "https:" || endpoint.username || endpoint.password
    || endpoint.hash || endpoint.search || endpoint.pathname !== "/" || !token) {
    throw new Error("Provide an HTTPS PlentyONE origin and an OAuth access token in the environment.");
}
const apiRoot = new URL("/rest/webwikinger-shopware/v1/", endpoint);
const server = new McpServer({ name: "webwikinger-plentyone-shopware", version: "0.1.0" });
const key = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/);
const mapping = z.strictObject({ plentyId: key, shopwareId: key });
const mappingList = z.array(mapping).max(250).optional();
const shopwareId = z.string().regex(/^[a-f0-9]{32}$/);
const issueId = z.string().regex(/^[a-f0-9]{64}$/);
const orderStatusAction = z.enum(orderStatusActions);
const queuedStatusAction = z.enum([...orderStatusActions, 'payment', 'amazonPayReference']);
const orderDocumentType = z.enum(orderDocumentTypes);
const issueFilters = z.strictObject({
    job: z.enum(['catalogue', 'price-stock', 'images']).optional(),
    phase: z.enum(['validation', 'product', 'media']).optional(),
    state: z.enum(['all', 'open', 'resolved']).optional(),
    severity: z.enum(['warning', 'error']).optional(),
    variationId: z.number().int().positive().optional(),
    productNumber: z.string().min(1).max(64).optional(),
    reason: z.string().regex(/^[a-zA-Z0-9_:.]{1,140}$/).optional(),
    since: z.number().int().positive().optional(),
    until: z.number().int().positive().optional(),
});
const issueSelection = {
    connectionKey: key,
    filters: issueFilters.optional(),
    ids: z.array(issueId).min(1).max(500).optional(),
};

server.registerTool('image_queue_list', {
    description: 'Read the latest image journal observations for a connection, optionally filtered by variant and image state.',
    inputSchema: { connectionKey: key, page: z.number().int().min(1).max(10000).optional(), variationId: z.number().int().positive().optional(),
        status: z.enum(['waiting_for_product', 'ready', 'failed', 'confirmed', 'detach_ready']).optional() },
    annotations: { readOnlyHint: true },
}, ({ connectionKey, ...filters }) => call('connections/' + encodeURIComponent(connectionKey) + '/image-queue?'
    + new URLSearchParams(Object.entries(filters))));

server.registerTool('image_queue_retry', {
    description: 'Schedule the supported image job for selected variants with pending or failed image work.',
    inputSchema: { connectionKey: key, revision: issueId, requestKey: shopwareId,
        variationIds: z.array(z.number().int().positive()).min(1).max(25) },
    annotations: { destructiveHint: false, idempotentHint: true },
}, ({ connectionKey, ...input }) => call('connections/' + encodeURIComponent(connectionKey) + '/image-queue/retries', input));
const configuration = z.strictObject({
    connectionKey: key,
    label: z.string().trim().min(1).max(120),
    shopwareUrl: z.url().nullable().optional(),
    transport: z.enum(["direct", "lanRelay"]).optional(),
    plentyClientId: z.number().int().positive(),
    catalogueId: key.nullable().optional(),
    priceCurrencyId: z.string().regex(/^[a-f0-9]{32}$/).nullable().optional(),
    purchasePriceCurrencyId: shopwareId.nullable().optional(),
    shopwareCategoryRootId: shopwareId.nullable().optional(),
    shopwareCategoryCmsPageId: shopwareId.nullable().optional(),
    categoryCustomFields: z.array(z.strictObject({
        field: z.string().regex(/^[a-zA-Z_][a-zA-Z0-9_]{0,62}$/),
        source: z.enum(['id', 'name', 'description', 'shortDescription', 'metaTitle', 'metaDescription', 'metaKeywords']),
    })).max(16).optional(),
    priceContexts: z.array(z.strictObject({
        shopwareSalesChannelId: shopwareId,
        countryCode: z.string().regex(/^[A-Z]{2}$/),
        currencyCode: z.string().regex(/^[A-Z]{3}$/),
        shopwareCurrencyId: shopwareId,
    })).max(25).optional(),
    advancedPrices: z.array(z.strictObject({
        ruleId: shopwareId,
        quantityEnd: z.number().int().min(1).max(2147483646).nullable(),
        currencyCode: z.string().regex(/^[A-Z]{3}$/),
        shopwareCurrencyId: shopwareId,
        salesPriceId: z.number().int().min(1).max(2147483647),
        listPriceId: z.number().int().min(1).max(2147483647).nullable().optional(),
    })).max(100).optional(),
    exportCrossSelling: z.boolean().optional(),
    incrementalProducts: z.boolean().optional(),
    exportProductVisibility: z.boolean().optional(),
    activateMainWithActiveVariants: z.boolean().optional(),
    exportMainVariationCopies: z.boolean().optional(),
    exportCategoryImages: z.boolean().optional(),
    exportCategoryOrder: z.boolean().optional(),
    exportManufacturerContacts: z.boolean().optional(),
    ignoreProductImageAvailability: z.boolean().optional(),
    fallbackToAllItemImages: z.boolean().optional(),
    exportShipments: z.boolean().optional(),
    importOrderAddressChanges: z.boolean().optional(),
    importOrderPaymentMethodChanges: z.boolean().optional(),
    exportAmazonPayReference: z.boolean().optional(),
    orderStatusExports: z.partialRecord(orderStatusAction, z.number().positive()).optional(),
    orderCancellationImport: z.strictObject({ maxStatusId: z.number().positive(), customerStatusId: z.number().positive(),
        fallbackStatusId: z.number().positive() }).optional(),
    orderDocumentExports: z.array(orderDocumentType).max(4).optional(),
    channelAssignments: z.array(z.strictObject({
        shopwareSalesChannelId: key,
        plentyReferrerId: z.number().positive(),
    })).max(250).optional(),
    productOverrides: z.array(z.strictObject({
        variationId: z.number().int().positive(),
        shopwareId: z.string().regex(/^[a-f0-9]{32}$/).nullable(),
    })).max(250).optional(),
    productMappingSetId: issueId.optional(),
    productCopyMappingSetId: issueId.optional(),
    dynamicProperties: z.array(z.strictObject({
        propertyId: z.number().int().min(1).max(2147483647),
        language: z.string().regex(/^[a-z]{2}$/).optional(),
        shopwareGroupId: shopwareId.nullable().optional(),
        createShopwareGroup: z.boolean().optional(),
        values: z.array(z.strictObject({ value: z.string().trim().min(1).max(255), shopwareId })).max(1000).optional(),
    })).max(100).optional(),
    variantAttributeGroups: z.array(z.strictObject({
        attributeId: z.number().int().min(1).max(2147483647),
        shopwareGroupId: shopwareId.nullable().optional(),
        language: z.string().regex(/^[a-z]{2}$/).optional(),
    })).max(100).optional(),
    translationCatalogues: z.array(z.strictObject({ shopwareLanguageId: shopwareId, catalogueId: key })).max(25).optional(),
    orderImport: z.strictObject({
        locationId: z.number().int().positive(),
        warehouseId: z.number().int().positive(),
        statusId: z.number().positive(),
        currency: z.string().regex(/^[A-Z]{3}$/),
    }).optional(),
    mappings: z.strictObject({
        payment: z.array(mapping.extend({ importPaid: z.boolean().optional(), importCaptures: z.boolean().optional(),
            importRefunds: z.boolean().optional(), exportPaymentStatus: z.boolean().optional(),
            providerReferenceType: z.enum(providerReferenceTypes).optional() })).max(250).optional(),
        shipping: mappingList, tax: mappingList,
        mediaFolder: mappingList, customerGroup: mappingList, price: mappingList,
        manufacturer: mappingList, deliveryTime: mappingList, unit: mappingList,
        category: mappingList, propertyOption: mappingList, variantOption: mappingList, tag: mappingList,
    }).optional(),
    jobs: z.strictObject({
        products: z.boolean().optional(), images: z.boolean().optional(), orders: z.boolean().optional(),
        stocks: z.boolean().optional(), prices: z.boolean().optional(), referenceData: z.boolean().optional(),
    }).optional(),
});

async function call(path, body) {
    try {
        const headers = { Authorization: "Bearer " + token, Accept: "application/json" };
        const options = { headers, redirect: "error", signal: AbortSignal.timeout(15000) };
        if (body !== undefined) {
            options.method = "POST";
            headers["Content-Type"] = "application/json";
            options.body = JSON.stringify(body);
        }
        const response = await fetch(new URL(path, apiRoot), options);
        const data = await response.json().catch(() => null);
        const result = response.ok && data && typeof data === "object" ? data : {
            status: response.status,
            error: typeof data?.error === "string" && /^[a-z_]{1,60}$/.test(data.error) ? data.error : "request_failed",
            ...(typeof data?.field === "string" && /^[a-zA-Z_]{1,60}$/.test(data.field) ? { field: data.field } : {}),
        };
        return {
            content: [{ type: "text", text: JSON.stringify(result) }],
            structuredContent: result,
            isError: !response.ok || data === null,
        };
    } catch {
        return { isError: true, content: [{ type: "text", text: "PlentyONE did not return a usable response." }] };
    }
}

server.registerTool("setup_preview", {
    description: "Validate a proposed configuration without saving it or connecting to Shopware.",
    inputSchema: { configuration },
    annotations: { readOnlyHint: true },
}, input => call("setup/preview", input.configuration));

server.registerTool("setup_save_draft", {
    description: "Save a revision of a configuration draft. This action does not activate a connection.",
    inputSchema: { configuration },
    annotations: { destructiveHint: false, idempotentHint: true },
}, input => call("setup/drafts", input.configuration));

server.registerTool("setup_get_draft", {
    description: "Read a saved configuration draft by its revision.",
    inputSchema: { revision: z.string().regex(/^[a-f0-9]{64}$/) },
    annotations: { readOnlyHint: true },
}, input => call("setup/drafts/" + input.revision));

server.registerTool("setup_list_drafts", {
    description: "List draft revisions, optionally for a specific connection.",
    inputSchema: { connectionKey: key.optional(), page: z.number().int().min(1).max(10000).optional() },
    annotations: { readOnlyHint: true },
}, ({ connectionKey, page }) => {
    const query = new URLSearchParams({ page: String(page ?? 1) });
    if (connectionKey) query.set("connectionKey", connectionKey);
    return call("setup/drafts?" + query);
});

const productMappingEntry = z.strictObject({ variationId: z.number().int().min(1).max(2147483647), shopwareId: shopwareId.nullable() });
server.registerTool("product_mapping_store_block", {
    description: "Store one immutable block of product mappings for the connection of a saved draft.",
    inputSchema: { revision: issueId, sort: z.enum(['variationId', 'shopwareId']), entries: z.array(productMappingEntry).min(1).max(200) },
    annotations: { destructiveHint: false, idempotentHint: true },
}, ({ revision, ...block }) => call("setup/drafts/" + revision + "/product-mapping-blocks", block));

server.registerTool("product_mapping_seal_set", {
    description: "Check both sorted indexes and seal a complete immutable mapping set. Attach it in a separate draft update.",
    inputSchema: { revision: issueId, variationBlocks: z.array(issueId).min(1).max(250), productBlocks: z.array(issueId).max(250) },
    annotations: { destructiveHint: false, idempotentHint: true },
}, ({ revision, ...set }) => call("setup/drafts/" + revision + "/product-mapping-sets", set));

server.registerTool("product_mapping_read_page", {
    description: "Read a page of a saved product mapping set.",
    inputSchema: { connectionKey: key, setId: issueId, page: z.number().int().min(1).max(250).optional() },
    annotations: { readOnlyHint: true },
}, ({ connectionKey, setId, page }) => call("connections/" + encodeURIComponent(connectionKey) + "/product-mapping-sets/" + setId + "?page=" + (page ?? 1)));

server.registerTool("product_mapping_lookup", {
    description: "Find the effective mapping in a draft by PlentyONE variation ID, exact SKU or Shopware product ID. Supply one lookup field. Use role copy for the sellable copy.",
    inputSchema: { revision: issueId, variationId: z.number().int().positive().optional(), shopwareId: shopwareId.optional(),
        sku: z.string().min(1).max(64).optional(), role: z.enum(['main', 'copy']).optional() },
    annotations: { readOnlyHint: true },
}, ({ revision, ...ids }) => call("setup/drafts/" + revision + "/product-mapping?" +
    new URLSearchParams(Object.entries(ids).map(([field, value]) => [field, String(value)]))));

const productMappingRemovalIds = z.array(z.number().int().min(1).max(2147483647)).min(1).max(200);
server.registerTool("product_mapping_preview_removal", {
    description: "Preview product removals in a new draft. Use role copy to remove only the explicit copy assignments.",
    inputSchema: { revision: issueId, variationIds: productMappingRemovalIds, role: z.enum(['main', 'copy']).optional() },
    annotations: { readOnlyHint: true },
}, ({ revision, ...selection }) => call("setup/drafts/" + revision + "/product-mapping-removal-preview", selection));

server.registerTool("product_mapping_remove_from_draft", {
    description: "Confirm the selected mapping removals and save a new unpublished draft. No Shopware or PlentyONE products are deleted.",
    inputSchema: { revision: issueId, variationIds: productMappingRemovalIds, role: z.enum(['main', 'copy']).optional(), removalId: issueId },
    annotations: { destructiveHint: false, idempotentHint: true },
}, ({ revision, ...selection }) => call("setup/drafts/" + revision + "/product-mapping-removals", selection));

const productCopyEdit = { revision: issueId, variationId: z.number().int().min(1).max(2147483647), shopwareId };
server.registerTool("product_copy_mapping_preview", {
    description: "Review an explicit Shopware target for a sellable copy, including the parent and previous copy assignment.",
    inputSchema: productCopyEdit,
    annotations: { readOnlyHint: true },
}, ({ revision, ...change }) => call("setup/drafts/" + revision + "/product-copy-mapping/preview", change));

server.registerTool("product_copy_mapping_save", {
    description: "Save the reviewed copy assignment as a new unpublished draft.",
    inputSchema: { ...productCopyEdit, editId: issueId },
    annotations: { destructiveHint: false, idempotentHint: true },
}, ({ revision, ...change }) => call("setup/drafts/" + revision + "/product-copy-mapping/apply", change));

server.registerTool("catalogue_template", {
    description: "Get the PlentyONE template ID for the Shopware product catalogue.",
    annotations: { readOnlyHint: true },
}, () => call("catalogue/template"));

const catalogueFieldKey = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,199}$/);
const catalogueSetupSource = z.strictObject({
    type: z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,63}$/), fieldId: catalogueFieldKey.optional(),
    key: catalogueFieldKey.nullable().optional(), id: z.union([z.number().int().nonnegative(), catalogueFieldKey]).nullable().optional(),
    lang: z.string().optional(), value: z.string().max(8192).nullable().optional(), isCombined: z.boolean().optional(),
    fallbackCondition: z.string().optional(),
});
const catalogueSetupInput = {
    revision: issueId, name: z.string().trim().min(1).max(120).optional(),
    language: z.string().regex(/^[a-z]{2}$/).optional(), warehouseId: z.number().int().min(0).max(2147483647).optional(),
    shopwareLanguageId: shopwareId.optional(),
    itemIds: z.array(z.number().int().positive()).max(5000).optional(), marketIds: z.array(z.number().min(0).max(1e9)).max(100).optional(),
    mappings: z.record(z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,63}$/), z.array(catalogueSetupSource).min(1).max(16)).optional(),
};
server.registerTool("catalogue_setup_preview", {
    description: "Review the default and supplied source mappings for a new inactive PlentyONE product catalogue linked to a draft.",
    inputSchema: catalogueSetupInput,
    annotations: { readOnlyHint: true },
}, ({ revision, ...recipe }) => call("setup/drafts/" + revision + "/catalogue-setup/preview", recipe));

server.registerTool("catalogue_setup_apply", {
    description: "Apply a reviewed catalogue recipe, creating or reusing an inactive catalogue and saving a linked unpublished revision.",
    inputSchema: { ...catalogueSetupInput, reviewId: issueId },
    annotations: { destructiveHint: false, idempotentHint: true },
}, ({ revision, ...recipe }) => call("setup/drafts/" + revision + "/catalogue-setup/apply", recipe));

server.registerTool("catalogue_translation_preview", {
    description: "Read one native catalogue page of product translations for a configured Shopware language.",
    inputSchema: { revision: issueId, shopwareLanguageId: shopwareId, page: z.number().int().min(1).max(10000).optional(),
        catalogueReadKey: shopwareId.optional(), catalogueReadFingerprint: issueId.optional(), readAhead: z.boolean().optional() },
    annotations: { readOnlyHint: true },
}, ({ revision, shopwareLanguageId, page = 1, catalogueReadKey, catalogueReadFingerprint, readAhead }) => {
    const query = new URLSearchParams({ shopwareLanguageId, page: String(page) });
    if (catalogueReadKey) query.set('catalogueReadKey', catalogueReadKey);
    if (catalogueReadFingerprint) query.set('catalogueReadFingerprint', catalogueReadFingerprint);
    if (readAhead === false) query.set('readAhead', '0');
    return call('setup/drafts/' + revision + '/translation-preview?' + query);
});

server.registerTool("catalogue_reference_data_preview", {
    description: "Preview the manufacturers, delivery times, units and tags needed on one native catalogue page.",
    inputSchema: { revision: issueId, page: z.number().int().min(1).max(10000).optional(),
        catalogueReadKey: shopwareId.optional(), catalogueReadFingerprint: issueId.optional() },
    annotations: { readOnlyHint: true },
}, ({ revision, page, catalogueReadKey, catalogueReadFingerprint }) => {
    const query = new URLSearchParams({ page: String(page ?? 1) });
    if (catalogueReadKey) query.set("catalogueReadKey", catalogueReadKey);
    if (catalogueReadFingerprint) query.set("catalogueReadFingerprint", catalogueReadFingerprint);
    return call("setup/drafts/" + revision + "/reference-data-preview?" + query);
});

server.registerTool("catalogue_preview", {
    description: "Check the first 25 records or a specific native catalogue page referenced by a setup draft.",
    inputSchema: { revision: issueId, page: z.number().int().min(1).max(10000).optional(),
        job: z.enum(['catalogue', 'price-stock', 'images']).optional(), currencyId: shopwareId.optional(),
        catalogueFingerprint: issueId.optional(), updatedSince: z.number().int().positive().optional(),
        catalogueReadKey: shopwareId.optional(), catalogueReadFingerprint: issueId.optional() },
    annotations: { readOnlyHint: true },
}, ({ revision, page, job, currencyId, catalogueFingerprint, updatedSince, catalogueReadKey, catalogueReadFingerprint }) => {
    const query = new URLSearchParams();
    if (page) query.set('page', String(page));
    if (job) query.set('job', job);
    if (currencyId) query.set('currencyId', currencyId);
    if (catalogueFingerprint) query.set('catalogueFingerprint', catalogueFingerprint);
    if (updatedSince) query.set('updatedSince', String(updatedSince));
    if (catalogueReadKey) query.set('catalogueReadKey', catalogueReadKey);
    if (catalogueReadFingerprint) query.set('catalogueReadFingerprint', catalogueReadFingerprint);
    return call("setup/drafts/" + revision + "/catalogue-preview" + (query.size ? '?' + query : ''));
});

server.registerTool("catalogue_checkpoint", {
    description: "Read the last successful product export and the next export window for one Shopware installation.",
    inputSchema: { revision: issueId, installationId: shopwareId },
    annotations: { readOnlyHint: true },
}, ({ revision, installationId }) => call("setup/drafts/" + revision + "/catalogue-checkpoint?installationId=" + installationId));

server.registerTool("catalogue_list_issues", {
    description: "List stored catalogue, product and image issues for one connection. Dates are Unix seconds.",
    inputSchema: { connectionKey: key, filters: issueFilters.optional(), page: z.number().int().min(1).max(10000).optional() },
    annotations: { readOnlyHint: true },
}, ({ connectionKey, filters, page }) => {
    const query = new URLSearchParams({ ...filters, page: String(page ?? 1) });
    return call("connections/" + encodeURIComponent(connectionKey) + "/issues?" + query);
});

server.registerTool("catalogue_preview_issue_deletion", {
    description: "Preview the exact issue count and obtain a confirmation for the selected IDs or filters. Empty filters explicitly select all issues in the connection.",
    inputSchema: issueSelection,
    annotations: { readOnlyHint: true },
}, ({ connectionKey, ...selection }) => call("connections/" + encodeURIComponent(connectionKey) + "/issues/delete-preview", selection));

server.registerTool("catalogue_delete_issues", {
    description: "Delete catalogue issue records using an approved preview and the same selection. Review the preview before calling this tool.",
    inputSchema: { ...issueSelection, confirmation: issueId },
    annotations: { destructiveHint: true },
}, ({ connectionKey, ...selection }) => call("connections/" + encodeURIComponent(connectionKey) + "/issues/delete", selection));

server.registerTool("catalogue_enqueue_retry", {
    description: "Queue selected, open catalogue issues for one job on the active connection. The linked relay performs the retry on its next poll. Repeat the same 32-character request key when retrying the API call.",
    inputSchema: { connectionKey: key, requestKey: z.string().regex(/^[a-f0-9]{32}$/), issueIds: z.array(issueId).min(1).max(25) },
    annotations: { destructiveHint: false, idempotentHint: true },
}, ({ connectionKey, ...request }) => call("connections/" + encodeURIComponent(connectionKey) + "/catalogue-retries", request));

server.registerTool("catalogue_list_retries", {
    description: "Read requested catalogue retries and their per-variation outcomes.",
    inputSchema: { connectionKey: key, page: z.number().int().min(1).max(10000).optional() },
    annotations: { readOnlyHint: true },
}, ({ connectionKey, page }) => call("connections/" + encodeURIComponent(connectionKey) + "/catalogue-retries?page=" + (page ?? 1)));

server.registerTool("sync_list_runs", {
    description: "List connector runs with confirmation counts, catalogue and image diagnoses, and blocked order details.",
    inputSchema: { connectionKey: key, page: z.number().int().min(1).max(10000).optional() },
    annotations: { readOnlyHint: true },
}, ({ connectionKey, page }) => call("connections/" + encodeURIComponent(connectionKey) + "/runs?page=" + (page ?? 1)));

server.registerTool("sync_get_run", {
    description: "Read a specific connector run with its confirmed counts and diagnostic evidence.",
    inputSchema: { connectionKey: key, runId: issueId },
    annotations: { readOnlyHint: true },
}, ({ connectionKey, runId }) => call("connections/" + encodeURIComponent(connectionKey) + "/runs/" + runId));

const automationSelection = {
    connectionKey: key,
    job: z.enum(['catalogue', 'price-stock', 'images', 'orders', 'reference-data', 'translations']),
    expectedVersion: issueId.nullable(),
};

server.registerTool("automation_status", {
    description: "Read a connection's job schedules, relay contact age and the latest run diagnosis per job.",
    inputSchema: { connectionKey: key },
    annotations: { readOnlyHint: true },
}, ({ connectionKey }) => call("connections/" + encodeURIComponent(connectionKey) + "/automation"));

server.registerTool("automation_configure", {
    description: "Set a polling interval in minutes, or pause recurring starts with null. Read the current job version first.",
    inputSchema: { ...automationSelection, intervalMinutes: z.number().int().min(1).max(10080).nullable() },
    annotations: { destructiveHint: false },
}, ({ connectionKey, ...settings }) => call("connections/" + encodeURIComponent(connectionKey) + "/automation/settings", settings));

server.registerTool("automation_start", {
    description: "Queue one manual run of a job on the active release. Reuse the same request key after a missing response.",
    inputSchema: { ...automationSelection, requestKey: z.string().regex(/^[a-f0-9]{32}$/) },
    annotations: { destructiveHint: false, idempotentHint: true },
}, ({ connectionKey, ...command }) => call("connections/" + encodeURIComponent(connectionKey) + "/automation/start", command));

server.registerTool("setup_reference_data", {
    description: "Load PlentyONE reference data used during setup, including selections and free-value product properties.",
    inputSchema: {
        kind: z.enum(['client', 'referrer', 'payment', 'shipping', 'customerGroup', 'price', 'manufacturer', 'deliveryTime', 'unit', 'category', 'propertyOption', 'variantOption', 'dynamicProperty', 'tag', 'orderStatus']),
        page: z.number().int().min(1).max(10000).optional(),
        search: z.string().max(100).optional(),
    },
    annotations: { readOnlyHint: true },
}, ({ kind, page, search }) => {
    const query = new URLSearchParams({ page: String(page ?? 1) });
    if (search) query.set('search', search);
    return call('reference/' + kind + '?' + query);
});

server.registerTool("setup_connection_state", {
    description: "Read the active or paused configuration revision for a connection.",
    inputSchema: { connectionKey: key },
    annotations: { readOnlyHint: true },
}, ({ connectionKey }) => call("connections/" + encodeURIComponent(connectionKey) + "/state"));

server.registerTool("shipment_list", {
    description: "List pending shipments for a connection and Shopware sales channel, with optional pagination.",
    inputSchema: { connectionKey: key, salesChannelId: shopwareId, after: issueId.optional() },
    annotations: { readOnlyHint: true },
}, ({ connectionKey, salesChannelId, after }) => call("connections/" + encodeURIComponent(connectionKey) + "/shipments?"
    + new URLSearchParams({ salesChannelId, ...(after ? { after } : {}) })));

server.registerTool("shipment_enqueue", {
    description: "Queue a verified PlentyONE sales or delivery order for shipment processing. Reuse the request key when retrying the same request.",
    inputSchema: { connectionKey: key, sourceOrderId: z.number().int().min(1).max(2147483647), requestKey: shopwareId },
    annotations: { destructiveHint: false, idempotentHint: true },
}, ({ connectionKey, ...shipment }) => call("connections/" + encodeURIComponent(connectionKey) + "/shipments", shipment));

server.registerTool("order_status_list", {
    description: "List pending order, delivery and payment updates, including Amazon Pay reference handoffs.",
    inputSchema: { connectionKey: key, salesChannelId: shopwareId, after: issueId.optional() },
    annotations: { readOnlyHint: true },
}, ({ connectionKey, salesChannelId, after }) => call("connections/" + encodeURIComponent(connectionKey) + "/order-status-updates?"
    + new URLSearchParams({ salesChannelId, ...(after ? { after } : {}) })));

server.registerTool("order_status_enqueue", {
    description: "Queue an order update or an Amazon Pay reference handoff for a verified PlentyONE order. Reuse the request key on retry.",
    inputSchema: { connectionKey: key, action: queuedStatusAction, sourceOrderId: z.number().int().min(1).max(2147483647), requestKey: shopwareId },
    annotations: { destructiveHint: true, idempotentHint: true },
}, ({ connectionKey, ...update }) => call("connections/" + encodeURIComponent(connectionKey) + "/order-status-updates", update));

server.registerTool("order_document_list", {
    description: "List pending PlentyONE order documents for a Shopware sales channel. Returns IDs and types.",
    inputSchema: { connectionKey: key, salesChannelId: shopwareId, after: issueId.optional() },
    annotations: { readOnlyHint: true },
}, ({ connectionKey, salesChannelId, after }) => call("connections/" + encodeURIComponent(connectionKey) + "/order-documents?"
    + new URLSearchParams({ salesChannelId, ...(after ? { after } : {}) })));

server.registerTool("order_document_enqueue", {
    description: "Queue a verified PlentyONE document by its type, source order ID and document ID. The next order run can copy it to Shopware.",
    inputSchema: { connectionKey: key, documentType: orderDocumentType, sourceOrderId: z.number().int().min(1).max(2147483647),
        documentId: z.number().int().min(1).max(2147483647) },
    annotations: { destructiveHint: false, idempotentHint: true },
}, ({ connectionKey, ...document }) => call("connections/" + encodeURIComponent(connectionKey) + "/order-documents", document));

server.registerTool("setup_change_connection_state", {
    description: "Release a saved draft for guarded relay runs or pause a connection. Read its current state version first.",
    inputSchema: {
        connectionKey: key,
        status: z.enum(['active', 'paused']),
        expectedStateVersion: z.string().regex(/^[a-f0-9]{64}$/).nullable(),
        revision: z.string().regex(/^[a-f0-9]{64}$/).optional(),
    },
    annotations: { destructiveHint: false, idempotentHint: true },
}, ({ connectionKey, ...state }) => call("connections/" + encodeURIComponent(connectionKey) + "/state", state));

server.registerTool("domain_change_status", {
    description: "Read a connection's domain change plan and the relay verification result.",
    inputSchema: { connectionKey: key },
    annotations: { readOnlyHint: true },
}, ({ connectionKey }) => call("connections/" + encodeURIComponent(connectionKey) + "/domain-change"));

server.registerTool("domain_change_plan", {
    description: "Prepare a domain change for a paused connection. Read its current state version first.",
    inputSchema: { connectionKey: key, expectedStateVersion: issueId, targetUrl: z.url().max(250) },
    annotations: { destructiveHint: false, idempotentHint: true },
}, ({ connectionKey, ...plan }) => call("connections/" + encodeURIComponent(connectionKey) + "/domain-change/plan", plan));

server.registerTool("domain_change_apply", {
    description: "Apply a verified domain change and keep the resulting revision paused. Review the verified target before applying.",
    inputSchema: { connectionKey: key, planId: issueId },
    annotations: { destructiveHint: false, idempotentHint: true },
}, ({ connectionKey, planId }) => call("connections/" + encodeURIComponent(connectionKey) + "/domain-change/apply", { planId }));

server.registerTool("connection_maintenance_status", {
    description: "Read a connection's lifecycle and its connector-data cleanup preview or result.",
    inputSchema: { connectionKey: key },
    annotations: { readOnlyHint: true },
}, ({ connectionKey }) => call("connections/" + encodeURIComponent(connectionKey) + "/maintenance"));

server.registerTool("connection_detach_or_restore", {
    description: "Detach a paused or draft-only connection while retaining its data, or restore the detached connection.",
    inputSchema: { connectionKey: key, action: z.enum(['detach', 'restore']), expectedStateVersion: issueId.nullable() },
    annotations: { destructiveHint: false, idempotentHint: true },
}, ({ connectionKey, action, expectedStateVersion }) => call(
    "connections/" + encodeURIComponent(connectionKey) + "/maintenance/" + action, { expectedStateVersion },
));

server.registerTool("connection_cleanup_preview", {
    description: "Count the selected PlentyONE connector records on a detached connection and create a cleanup plan.",
    inputSchema: { connectionKey: key, expectedStateVersion: issueId,
        groups: z.array(z.enum(['configuration', 'catalogueErrors', 'retryQueue', 'runHistory', 'imageQueue'])).min(1).max(5) },
    annotations: { destructiveHint: false, idempotentHint: true },
}, ({ connectionKey, ...selection }) => call("connections/" + encodeURIComponent(connectionKey) + "/maintenance/plan", selection));

server.registerTool("connection_cleanup_apply", {
    description: "Permanently delete the selected PlentyONE connector records. Review the scoped preview before applying or resuming it.",
    inputSchema: { connectionKey: key, planId: issueId, confirmConnectionKey: key },
    annotations: { destructiveHint: true, idempotentHint: true },
}, ({ connectionKey, ...confirmation }) => call("connections/" + encodeURIComponent(connectionKey) + "/maintenance/purge", confirmation));

if (process.env.SHOPWARE_NEXT_URL) {
    server.registerTool("domain_change_verify", {
        description: "Verify both Shopware addresses using this relay's explicitly configured source and destination credentials.",
        inputSchema: { connectionKey: key },
        annotations: { destructiveHint: false, idempotentHint: true },
    }, async ({ connectionKey }) => {
        try {
            const result = await verifyDomain(connectionKey, async (path, body) => {
                const reply = await call(path, body);
                if (reply.isError) throw new Error(reply.structuredContent?.error ?? "domain_verification_failed");
                return reply.structuredContent;
            });
            return { structuredContent: result, content: [{ type: "text", text: JSON.stringify(result) }],
                isError: result.change?.status !== "verified" };
        } catch (error) {
            const safe = error instanceof Error && /^[a-zA-Z0-9_:.]{1,140}$/.test(error.message);
            return { isError: true, content: [{ type: "text", text: safe ? error.message : "domain_verification_failed" }] };
        }
    });
}

if (process.env.SHOPWARE_CONNECTOR_URL) {
    const connection = { allowPrivateHttp: process.env.SHOPWARE_ALLOW_PRIVATE_HTTP === '1' };
    const shopwareBase = shopwareOrigin(process.env.SHOPWARE_CONNECTOR_URL, connection);
    const shopwareId = z.string().regex(/^[a-f0-9]{32}$/);
    const shopwareCall = async (operation) => {
        try {
            const access = await shopwareAccessToken(shopwareBase, process.env, connection);
            const result = await operation(new ShopwareAdmin(shopwareBase, access, connection));
            return { structuredContent: result, content: [{ type: "text", text: JSON.stringify(result) }] };
        } catch (error) {
            const code = error instanceof Error && /^[a-zA-Z0-9_:.]{1,140}$/.test(error.message)
                ? error.message : 'shopware_request_failed';
            return { isError: true, content: [{ type: "text", text: code }] };
        }
    };
    server.registerTool("setup_shopware_reference_data", {
        description: "Load setup reference data from the Shopware instance configured for this MCP server.",
        inputSchema: {
            kind: z.enum(referenceKinds), page: z.number().int().min(1).max(10000).optional(),
            search: z.string().max(100).optional(),
        },
        annotations: { readOnlyHint: true },
    }, ({ kind, page, search }) => shopwareCall(shop => shop.listReferences(kind, page, search)));

    server.registerTool("shopware_order_overview", {
        description: "Read queued and confirmed Shopware orders for a sales channel. Use nextCursor as before for older records.",
        inputSchema: {
            salesChannelId: shopwareId,
            status: z.enum(['all', 'pending', 'confirmed']).optional(),
            limit: z.number().int().min(1).max(100).optional(),
            before: z.string().regex(/^[1-9]\d{0,18}$/).optional(),
        },
        annotations: { readOnlyHint: true },
    }, ({ salesChannelId, ...filters }) => shopwareCall(shop => shop.orderOverview(salesChannelId, filters)));

    server.registerTool("shopware_legacy_order_candidates", {
        description: "Find old Shopware order receipts scoped to one sales channel. Use the candidate order IDs for legacy_orders_preview. No records are changed.",
        inputSchema: { salesChannelId: shopwareId, limit: z.number().int().min(1).max(100).optional(), before: shopwareId.optional() },
        annotations: { readOnlyHint: true },
    }, ({ salesChannelId, ...filters }) => shopwareCall(shop => shop.legacyOrderCandidates(salesChannelId, filters)));

    const orderChangeInput = { connectionKey: key, salesChannelId: shopwareId, orderId: shopwareId };
    const orderChange = (operation, fallback) => async ({ connectionKey, salesChannelId, orderId }, apply) => {
        try {
            const result = await operation({ connection: connectionKey, channel: salesChannelId, orderId, apply }, { origin: endpoint, token });
            return { structuredContent: result, content: [{ type: "text", text: JSON.stringify(result) }] };
        } catch (error) {
            const code = /^[a-zA-Z0-9_]{1,140}$/.test(error?.message ?? '') ? error.message : fallback;
            return { isError: true, content: [{ type: "text", text: code }] };
        }
    };
    const orderAddresses = orderChange(syncActiveOrderAddresses, 'order_address_change_failed');
    server.registerTool("order_address_preview", {
        description: "Check which addresses changed on one transferred order. Results contain order IDs and address roles.",
        inputSchema: orderChangeInput,
        annotations: { readOnlyHint: true },
    }, input => orderAddresses(input, false));

    server.registerTool("shopware_pending_order_address_changes", {
        description: "Read the confirmed Shopware orders with address changes waiting for the PlentyONE order worker.",
        inputSchema: { salesChannelId: shopwareId, limit: z.number().int().min(1).max(100).optional(),
            after: z.string().regex(/^[1-9]\d{0,18}$/).optional() },
        annotations: { readOnlyHint: true },
    }, ({ salesChannelId, limit, after }) => shopwareCall(shop => shop.pendingOrderAddressChanges(salesChannelId, limit, after)));

    if (process.env.PLENTY_ORDER_JOURNAL) {
        server.registerTool("order_address_apply", {
            description: "Apply the current Shopware address changes to one eligible, already transferred PlentyONE order.",
            inputSchema: orderChangeInput,
            annotations: { destructiveHint: true, idempotentHint: true },
        }, input => orderAddresses(input, true));
    }

    const orderPaymentMethod = orderChange(syncActiveOrderPaymentMethod, 'order_payment_method_change_failed');
    server.registerTool("order_payment_method_preview", {
        description: "Compare the Shopware and PlentyONE payment methods for a transferred, unpaid order.",
        inputSchema: orderChangeInput,
        annotations: { readOnlyHint: true },
    }, input => orderPaymentMethod(input, false));

    server.registerTool("order_payment_method_apply", {
        description: "Update the payment method of an eligible unpaid PlentyONE order from Shopware.",
        inputSchema: orderChangeInput,
        annotations: { destructiveHint: true, idempotentHint: true },
    }, input => orderPaymentMethod(input, true));

    server.registerTool("shopware_pending_order_payment_method_changes", {
        description: "Read confirmed Shopware orders with payment-method changes waiting for the PlentyONE order worker.",
        inputSchema: { salesChannelId: shopwareId, limit: z.number().int().min(1).max(100).optional(),
            after: z.string().regex(/^[1-9]\d{0,18}$/).optional() },
        annotations: { readOnlyHint: true },
    }, ({ salesChannelId, limit, after }) => shopwareCall(shop => shop.pendingOrderPaymentMethodChanges(salesChannelId, limit, after)));

    const orderCancellation = orderChange(previewActiveOrderCancellation, 'order_cancellation_preview_failed');
    server.registerTool("order_cancellation_preview", {
        description: "Check whether a confirmed Shopware cancellation would change the status of the linked PlentyONE order.",
        inputSchema: orderChangeInput,
        annotations: { readOnlyHint: true },
    }, input => orderCancellation(input, false));

    server.registerTool("shopware_pending_order_cancellations", {
        description: "Read confirmed Shopware cancellations waiting for the PlentyONE order worker.",
        inputSchema: { salesChannelId: shopwareId, limit: z.number().int().min(1).max(100).optional(),
            after: z.string().regex(/^[1-9]\d{0,18}$/).optional() },
        annotations: { readOnlyHint: true },
    }, ({ salesChannelId, limit, after }) => shopwareCall(shop => shop.pendingOrderCancellations(salesChannelId, limit, after)));

    const backendLink = orderChange(verifyActiveOrderBackendLink, 'order_backend_link_failed');
    server.registerTool("order_backend_link_preview", {
        description: "Verify the PlentyONE order ID and backend system for a confirmed Shopware order using its active connection.",
        inputSchema: orderChangeInput,
        annotations: { readOnlyHint: true },
    }, input => backendLink(input, false));

    server.registerTool("order_backend_link_apply", {
        description: "Add the verified PlentyONE backend system to the Shopware receipt of an existing order.",
        inputSchema: orderChangeInput,
        annotations: { idempotentHint: true, destructiveHint: false },
    }, input => backendLink(input, true));

    server.registerTool("shopware_pending_order_payments", {
        description: "Read fully paid Shopware transactions pending transfer for existing PlentyONE orders. Requires companion 0.1.9 or later.",
        inputSchema: {
            salesChannelId: shopwareId, paymentMethodIds: z.array(shopwareId).min(1).max(100),
            limit: z.number().int().min(1).max(100).optional(), after: z.string().regex(/^[1-9]\d{0,18}$/).optional(),
        },
        annotations: { readOnlyHint: true },
    }, ({ salesChannelId, paymentMethodIds, limit, after }) => shopwareCall(shop => shop.pendingOrderPayments(salesChannelId, paymentMethodIds, limit, after)));

    server.registerTool("shopware_pending_order_captures", {
        description: "Read orders with confirmed provider captures pending transfer. Requires companion 0.1.11 or later.",
        inputSchema: {
            salesChannelId: shopwareId, paymentMethodIds: z.array(shopwareId).min(1).max(100),
            limit: z.number().int().min(1).max(100).optional(), after: z.string().regex(/^[1-9]\d{0,18}$/).optional(),
        },
        annotations: { readOnlyHint: true },
    }, ({ salesChannelId, paymentMethodIds, limit, after }) => shopwareCall(shop => shop.pendingOrderCaptures(salesChannelId, paymentMethodIds, limit, after)));

    server.registerTool("shopware_pending_order_refunds", {
        description: "Read orders with completed Shopware refunds pending transfer. Requires companion 0.1.12 or later.",
        inputSchema: {
            salesChannelId: shopwareId, paymentMethodIds: z.array(shopwareId).min(1).max(100),
            limit: z.number().int().min(1).max(100).optional(), after: z.string().regex(/^[1-9]\d{0,18}$/).optional(),
        },
        annotations: { readOnlyHint: true },
    }, ({ salesChannelId, paymentMethodIds, limit, after }) => shopwareCall(shop => shop.pendingOrderRefunds(salesChannelId, paymentMethodIds, limit, after)));

    server.registerTool("shopware_order_payment_evidence", {
        description: "Read captured and refunded amounts in minor currency units from the Shopware order, without customer data.",
        inputSchema: { salesChannelId: shopwareId, orderId: shopwareId },
        annotations: { readOnlyHint: true },
    }, ({ salesChannelId, orderId }) => shopwareCall(async shop => {
        const order = await shop.orderPaymentMetadata(orderId);
        if (order.salesChannelId !== salesChannelId) throw new Error('queued_order_channel_mismatch');
        const evidence = inspectPaymentCaptures(order);
        return { orderId, salesChannelId, ...evidence, captures: evidence.captures.map(capture => ({ ...capture,
            refunds: capture.refunds.map(refund => ({ ...refund, creditNoteExternalId: 'ww-sw-refund-' + refund.id })) })) };
    }));

    server.registerTool("shopware_queue_order", {
        description: "Queue an existing Shopware order for transfer in its enabled sales channel. The worker performs the transfer separately.",
        inputSchema: { salesChannelId: shopwareId, orderId: shopwareId },
        annotations: { destructiveHint: false, idempotentHint: true },
    }, ({ orderId, salesChannelId }) => shopwareCall(shop => shop.queueOrder(orderId, salesChannelId)));
}

const readLegacy = legacySettingsApi(endpoint, token);
const legacyTool = async operation => {
    try {
        const result = await operation();
        return { structuredContent: result, content: [{ type: "text", text: JSON.stringify(result) }] };
    } catch (error) {
        const safe = error instanceof Error && /^[a-zA-Z0-9_:.]{1,140}$/.test(error.message);
        return { isError: true, content: [{ type: "text", text: safe ? error.message : "legacy_settings_review_failed" }] };
    }
};
server.registerTool("legacy_settings_sources", {
    description: "List configuration IDs with saved legacy Shopware assistant settings in this PlentyONE system.",
    annotations: { readOnlyHint: true },
}, () => legacyTool(async () => ({ sources: await listLegacySettings(readLegacy) })));

const legacyJobKey = z.string().regex(/^[a-f0-9]{32}$/);
const legacyShopwareScan = z.strictObject({ kind: z.enum(['category', 'manufacturer', 'deliveryTime', 'unit']),
    after: z.string().regex(/^[0-9]0{21}[0-9]{10}$/).optional() }).optional();
server.registerTool("legacy_settings_job_status", {
    description: "Read the current queued migration review or saved draft for a connection.",
    inputSchema: { connectionKey: key }, annotations: { readOnlyHint: true },
}, ({ connectionKey }) => call('connections/' + encodeURIComponent(connectionKey) + '/legacy-settings'));

server.registerTool("legacy_settings_job_preview", {
    description: "Queue a read-only legacy settings review for the configured relay.",
    inputSchema: { connectionKey: key, revision: issueId, legacyConnectionId: z.number().int().min(1).max(2147483647),
        requestKey: legacyJobKey, expectedJobId: issueId.nullable(), scan: legacyShopwareScan },
    annotations: { destructiveHint: false, idempotentHint: true },
}, ({ connectionKey, ...body }) => call('connections/' + encodeURIComponent(connectionKey) + '/legacy-settings/preview', body));

server.registerTool("legacy_settings_job_apply", {
    description: "Queue a recheck and save the selected proposals as an inactive draft.",
    inputSchema: { connectionKey: key, reviewId: issueId, ids: z.array(issueId).min(1).max(250),
        requestKey: legacyJobKey, expectedJobId: issueId },
    annotations: { destructiveHint: false, idempotentHint: true },
}, ({ connectionKey, ...body }) => call('connections/' + encodeURIComponent(connectionKey) + '/legacy-settings/apply', body));

const catalogueSelection = { sourceId: key, name: z.string().trim().min(1).max(120).optional(),
    itemIds: z.array(z.number().int().positive()).optional(), draftRevision: issueId.optional(),
    filterSnapshot: z.strictObject({ sourceId: key, legacyTemplateId: key, unsupportedFilters: z.array(key),
        filters: z.array(z.strictObject({ key: z.literal('variationIsVisibleForAtLeastOneMarket'), values: z.array(z.number().nonnegative()) })),
    }).optional() };
server.registerTool("legacy_catalogue_sources", {
    description: "List PlentyONE catalogues based on the previous Shopware connector template.",
    annotations: { readOnlyHint: true },
}, () => legacyTool(async () => ({ catalogues: await listLegacyCatalogues(readLegacy) })));

server.registerTool("legacy_catalogue_capture_filters", {
    description: "Read a legacy catalogue template's built-in filters from the backend set that contains the previous connector.",
    inputSchema: { sourceId: key },
    annotations: { readOnlyHint: true },
}, ({ sourceId }) => legacyTool(() => captureLegacyCatalogueFilters(readLegacy, sourceId)));

server.registerTool("legacy_catalogue_preview", {
    description: "Preview the field mappings and filters that can be copied to a new inactive Shopware catalogue.",
    inputSchema: catalogueSelection,
    annotations: { readOnlyHint: true },
}, ({ sourceId, ...options }) => legacyTool(async () => (await previewLegacyCatalogue(readLegacy, sourceId, options)).report));

server.registerTool("legacy_catalogue_apply_review", {
    description: "Recheck the reviewed mappings and create an inactive Shopware catalogue. Optionally link it in a new unpublished draft.",
    inputSchema: { ...catalogueSelection, reviewId: issueId },
    annotations: { destructiveHint: false, idempotentHint: true },
}, ({ sourceId, reviewId, ...options }) => legacyTool(() => migrateLegacyCatalogue(readLegacy, sourceId, options, reviewId)));

server.registerTool("legacy_product_candidates", {
    description: "Read one page of migration candidates from a saved draft's native catalogue, with the original PlentyONE item and variation IDs.",
    inputSchema: { revision: issueId, page: z.number().int().min(1).max(10000).default(1) },
    annotations: { readOnlyHint: true },
}, ({ revision, page }) => legacyTool(() => catalogueLegacyProductCandidates(revision, page, readLegacy)));

const legacyMarket = {
    legacyMarketId: z.number().positive(),
    legacyAccountId: z.number().int().nonnegative(),
};
const legacyProductSource = {
    ...legacyMarket,
    items: z.array(z.strictObject({
        itemId: z.number().int().positive(), variationId: z.number().int().positive(),
        productNumber: z.string().min(1).max(64),
    })).min(1).max(100),
};
const productReviewFlags = {
    includeVariantOptions: z.boolean().optional(),
    includeProductReferences: z.boolean().optional(),
    includeMainCopies: z.boolean().optional(),
    includeEncodedProductIds: z.boolean().optional(),
};
const productSelection = { revision: issueId, selection: z.union([
    z.strictObject({ ...legacyProductSource, ...productReviewFlags }),
    z.strictObject({ ...legacyMarket, ...productReviewFlags, cataloguePage: z.number().int().min(1).max(10000) }),
]) };
const productReview = { reviewId: issueId, variationIds: z.array(z.number().int().positive()).max(100).optional(),
    copyVariationIds: z.array(z.number().int().positive()).max(100).optional(),
    attributeValueIds: z.array(z.number().int().positive()).max(250).optional(),
    referenceIds: z.array(z.string().regex(legacyReferenceId)).max(250).optional(), saveAsMappingSet: z.boolean().optional() };

server.registerTool("legacy_product_job_status", {
    description: "Read a connection's current product migration review or saved draft.",
    inputSchema: { connectionKey: key }, annotations: { readOnlyHint: true },
}, ({ connectionKey }) => call('connections/' + encodeURIComponent(connectionKey) + '/legacy-products'));

server.registerTool("legacy_product_job_preview", {
    description: "Queue a product migration review for the configured relay. Read the report with legacy_product_job_status.",
    inputSchema: { connectionKey: key, ...productSelection, requestKey: legacyJobKey, expectedJobId: issueId.nullable() },
    annotations: { destructiveHint: false, idempotentHint: true },
}, ({ connectionKey, ...body }) => call('connections/' + encodeURIComponent(connectionKey) + '/legacy-products/preview', body));

server.registerTool("legacy_product_job_apply", {
    description: "Queue a recheck and save selected product migration proposals in an unpublished draft.",
    inputSchema: { connectionKey: key, ...productReview, requestKey: legacyJobKey, expectedJobId: issueId },
    annotations: { destructiveHint: false, idempotentHint: true },
}, ({ connectionKey, ...body }) => call('connections/' + encodeURIComponent(connectionKey) + '/legacy-products/apply', body));

const legacyOrderIds = z.array(shopwareId).min(1).max(100);
server.registerTool("legacy_order_job_status", {
    description: "Read a connection's current historical order reference review and adoption results.",
    inputSchema: { connectionKey: key }, annotations: { readOnlyHint: true },
}, ({ connectionKey }) => call('connections/' + encodeURIComponent(connectionKey) + '/legacy-order-review'));

server.registerTool("legacy_order_job_preview", {
    description: "Queue an independently verified historical order reference review. Creates no orders, payments or references.",
    inputSchema: { connectionKey: key, stateVersion: issueId, salesChannelId: shopwareId, orderIds: legacyOrderIds,
        requestKey: legacyJobKey, expectedJobId: issueId.nullable() },
    annotations: { destructiveHint: false, idempotentHint: true },
}, ({ connectionKey, ...body }) => call('connections/' + encodeURIComponent(connectionKey) + '/legacy-order-review/preview', body));

server.registerTool("legacy_order_job_apply", {
    description: "Queue a recheck and adoption of the selected existing order references on a paused connection.",
    inputSchema: { connectionKey: key, orderIds: legacyOrderIds, requestKey: legacyJobKey, expectedJobId: issueId },
    annotations: { destructiveHint: false, idempotentHint: true },
}, ({ connectionKey, ...body }) => call('connections/' + encodeURIComponent(connectionKey) + '/legacy-order-review/apply', body));

if (process.env.SHOPWARE_CONNECTOR_URL) {
    const legacyOrderSelection = { connectionKey: key, salesChannelId: shopwareId, orderIds: legacyOrderIds };
    server.registerTool("legacy_orders_preview", {
        description: "Verify selected historical Shopware orders against their legacy receipts and existing PlentyONE orders. Creates no orders or payments.",
        inputSchema: legacyOrderSelection,
        annotations: { readOnlyHint: true },
    }, ({ connectionKey, salesChannelId, orderIds }) => legacyTool(() =>
        reviewLegacyOrders(connectionKey, salesChannelId, orderIds, readLegacy, process.env)));
    server.registerTool("legacy_orders_apply_review", {
        description: "Recheck the reviewed historical orders and adopt their references in both connectors while the connection is paused.",
        inputSchema: { ...legacyOrderSelection, reviewId: issueId },
        annotations: { destructiveHint: false, idempotentHint: true },
    }, ({ connectionKey, salesChannelId, orderIds, reviewId }) => legacyTool(() =>
        reviewLegacyOrders(connectionKey, salesChannelId, orderIds, readLegacy, process.env, reviewId)));
    const selection = { revision: issueId, legacyConnectionId: z.number().int().positive(), scan: legacyShopwareScan };
    server.registerTool("legacy_settings_preview", {
        description: "Review legacy assistant mappings, pricing rules and cancellation statuses using verified PlentyONE and Shopware references.",
        inputSchema: selection,
        annotations: { readOnlyHint: true },
    }, ({ revision, legacyConnectionId, scan }) => legacyTool(() =>
        reviewLegacySettings(revision, legacyConnectionId, readLegacy, process.env, undefined, scan)));
    server.registerTool("legacy_settings_save_review", {
        description: "Recheck and save selected legacy proposals to an inactive draft. Select the channel assignment when a price context requires it.",
        inputSchema: { ...selection, reviewId: issueId, ids: z.array(issueId).min(1).max(250) },
        annotations: { destructiveHint: false, idempotentHint: true },
    }, ({ revision, legacyConnectionId, scan, ...review }) => legacyTool(() =>
        reviewLegacySettings(revision, legacyConnectionId, readLegacy, process.env, review, scan)));
    server.registerTool("legacy_products_preview", {
        description: "Verify legacy product links and optionally inspect encoded product IDs, main-variation copies, variant options and references.",
        inputSchema: productSelection,
        annotations: { readOnlyHint: true },
    }, ({ revision, selection }) => legacyTool(() => reviewLegacyProducts(revision, selection, readLegacy, process.env)));
    server.registerTool("legacy_products_save_review", {
        description: "Recheck reviewed product, variant option and reference mappings and save selected proposals to an unpublished draft.",
        inputSchema: { ...productSelection, ...productReview },
        annotations: { destructiveHint: false, idempotentHint: true },
    }, ({ revision, selection, ...review }) => legacyTool(() => reviewLegacyProducts(revision, selection, readLegacy, process.env, review)));
    const legacyVisibilitySelection = { revision: issueId, selection: z.strictObject(legacyProductSource) };
    server.registerTool("legacy_visibility_preview", {
        description: "Compare existing Shopware product visibility with PlentyONE markets and identify eligible legacy ownership records.",
        inputSchema: legacyVisibilitySelection,
        annotations: { readOnlyHint: true },
    }, ({ revision, selection }) => legacyTool(() => reviewLegacyVisibility(revision, selection, readLegacy, process.env)));
    server.registerTool("legacy_visibility_adopt_review", {
        description: "Recheck the reviewed visibility records for a paused connection and record ownership only for selected eligible links.",
        inputSchema: { ...legacyVisibilitySelection, reviewId: issueId, visibilityIds: z.array(shopwareId).min(1).max(250) },
        annotations: { destructiveHint: false, idempotentHint: true },
    }, ({ revision, selection, ...approval }) => legacyTool(() => reviewLegacyVisibility(revision, selection, readLegacy, process.env, approval)));
}

await server.connect(new StdioServerTransport());

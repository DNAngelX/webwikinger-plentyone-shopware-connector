// SPDX-License-Identifier: GPL-3.0-only

import assert from 'node:assert/strict';
import { inspectDomain, verifyDomain } from '../relay/domain-probe.mjs';
import { assertShopwareInstallation } from '../relay/shopware.mjs';

const installationId = 'a'.repeat(32);
const nonce = 'b'.repeat(32);
const id = 'c'.repeat(32);
const config = {
    channelAssignments: [{ shopwareSalesChannelId: id }],
    mappings: { payment: [], shipping: [], tax: [{ shopwareId: id }, { shopwareId: id }], mediaFolder: [], customerGroup: [],
        manufacturer: [{ shopwareId: id }], deliveryTime: [{ shopwareId: id }], unit: [{ shopwareId: id }] },
    priceCurrencyId: null,
};
let proofKey;
const source = {
    installationId: async () => installationId,
    domainProof: async (key, issue) => {
        assert.match(key, /^[a-f0-9]{64}$/);
        assert.equal(issue, true);
        proofKey = key;
        return nonce;
    },
};
const checked = [];
const target = {
    installationId: async () => installationId,
    domainProof: async (key, issue) => {
        assert.equal(issue, undefined);
        assert.equal(key, proofKey);
        return nonce;
    },
    missingReferences: async (kind, ids) => {
        checked.push([kind, ids]);
        return kind === 'tax' || kind === 'unit' ? ids : [];
    },
};
const match = await inspectDomain(source, target, config);
assert.deepEqual(checked, [['salesChannel', [id]], ['tax', [id]], ['manufacturer', [id]], ['deliveryTime', [id]], ['unit', [id]]]);
assert.deepEqual(match.missing, [{ kind: 'tax', id }, { kind: 'unit', id }]);
assert.equal(match.targetProof, match.sourceProof);
const rootMapping = 'a'.repeat(64);
const copyMapping = 'b'.repeat(64);
const pairedConfiguration = { ...config, connectionKey: 'domain-test', productMappingSetId: rootMapping, productCopyMappingSetId: copyMapping };
const mappedIds = { [rootMapping]: '1'.repeat(32), [copyMapping]: '2'.repeat(32) };
const mappingPages = [];
const pairedDomain = await inspectDomain(source, { ...target, missingReferences: async (_, ids) => ids.filter(value => value === mappedIds[copyMapping]) },
    pairedConfiguration, async path => {
        const setId = path.match(/product-mapping-sets\/([a-f0-9]{64})\?page=1$/)?.[1];
        assert.ok(mappedIds[setId]);
        mappingPages.push(setId);
        return { connectionKey: pairedConfiguration.connectionKey, setId, page: 1, pages: 1, count: 1,
            entries: [{ variationId: 12, shopwareId: mappedIds[setId] }] };
    });
assert.deepEqual(mappingPages, [rootMapping, copyMapping]);
assert.deepEqual(pairedDomain.missing, [{ kind: 'product', id: mappedIds[copyMapping] }]);
const copied = await inspectDomain(source, {
    ...target, domainProof: async () => null, missingReferences: () => assert.fail('unverified installation was inspected'),
}, config);
assert.equal(copied.targetProof, null);
assert.equal(copied.targetInstallation, copied.sourceInstallation);
await assertShopwareInstallation(source, installationId);
await assert.rejects(assertShopwareInstallation(source, id), /shopware_installation_changed/);

const revision = 'd'.repeat(64);
const version = 'e'.repeat(64);
const environment = { SHOPWARE_CONNECTOR_CONNECTION_KEY: 'test', SHOPWARE_CONNECTOR_URL: 'https://old.example.test',
    SHOPWARE_NEXT_URL: 'https://new.example.test' };
const requests = [];
const request = async path => {
    requests.push(path);
    if (path.endsWith('/domain-change')) return { change: { status: 'pending', sourceRevision: revision, stateVersion: version,
        targetUrl: 'https://unexpected.example.test' } };
    if (path.endsWith('/state')) return { status: 'paused', revision, stateVersion: version };
    return { revision, configuration: { connectionKey: 'test', shopwareUrl: environment.SHOPWARE_CONNECTOR_URL, transport: 'direct' } };
};
await assert.rejects(verifyDomain('test', request, environment), /domain_probe_address_mismatch/);
assert.equal(requests.length, 3, 'Unexpected addresses are rejected before either Shopware login');
console.log('Domain change verification and installation guard passed.');

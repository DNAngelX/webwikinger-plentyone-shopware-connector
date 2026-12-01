// SPDX-License-Identifier: GPL-3.0-only

export const catalogueReadOperation = 'catalogue.read-ahead';
const fingerprintPattern = /^[a-f0-9]{64}$/;

export async function catalogueReadAheadEnabled(request, healthPath) {
    if (process.env.PLENTY_CATALOGUE_READ_AHEAD === '0') return false;
    const health = await request(healthPath);
    return health.operations?.includes(catalogueReadOperation) === true;
}

export function catalogueReadQuery(query, runKey, fingerprint) {
    query.set('catalogueReadKey', runKey);
    if (fingerprint) query.set('catalogueReadFingerprint', fingerprint);
}

export function validCatalogueRead(read, runKey, fingerprint) {
    return Boolean(read) && read.key === runKey && fingerprintPattern.test(read.fingerprint ?? '')
        && (!fingerprint || read.fingerprint === fingerprint)
        && typeof read.cacheHit === 'boolean' && Number.isSafeInteger(read.nativePagesRead) && read.nativePagesRead >= 0
        && (!read.cacheHit || read.nativePagesRead === 0);
}

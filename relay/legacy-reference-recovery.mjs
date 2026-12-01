// SPDX-License-Identifier: GPL-3.0-only

import { createHash } from 'node:crypto';
import { labels, sourceLabels } from './legacy-product-references.mjs';

export const legacyReferenceScanKinds = ['category', 'manufacturer', 'deliveryTime', 'unit'];
const encodedId = /^[0-9]0{21}[0-9]{10}$/;

export function legacyReferenceScan(input) {
    if (input === undefined) return null;
    if (!input || !legacyReferenceScanKinds.includes(input.kind) || Object.keys(input).some(key => !['kind', 'after'].includes(key))
        || (input.after !== undefined && !encodedId.test(input.after ?? ''))) {
        throw new Error('legacy_reference_scan_invalid');
    }
    return { kind: input.kind, ...(input.after ? { after: input.after } : {}) };
}

function nativeId(id) {
    const value = Number(id.slice(1));
    if (!encodedId.test(id) || value < 1 || value > 2147483647) throw new Error('legacy_reference_scan_unconfirmed');
    return value;
}

const alternatives = id => Array.from({ length: 10 }, (_, prefix) => String(prefix) + String(id).padStart(31, '0'));
const commonLabel = (left, right) => left.some(name => right.includes(name));

export async function inspectLegacyNumericReferences(input, configuration, read, shopware) {
    const { kind, after } = input;
    const page = await shopware.legacyNumericReferences(kind, after);
    const ids = [...new Set(page.ids.map(nativeId))];
    const [native, target] = await Promise.all([
        sourceLabels(kind, ids, configuration.plentyClientId, read),
        shopware.productReferenceNames(kind, ids.flatMap(alternatives)),
    ]);
    const known = configuration.mappings[kind] ?? [];
    const records = page.ids.map(shopwareId => {
        const id = nativeId(shopwareId);
        const plentyId = String(id);
        const from = native.get(id) ?? [];
        const targetNames = target.get(shopwareId) ?? [];
        const to = labels(targetNames);
        const existing = known.find(entry => entry.plentyId === plentyId);
        const occupied = known.some(entry => entry.plentyId !== plentyId && entry.shopwareId === shopwareId);
        const matches = alternatives(id).filter(candidate => commonLabel(from, labels(target.get(candidate) ?? [])));
        const status = to.length === 0 ? 'shopware_reference_missing'
            : from.length === 0 ? 'plenty_reference_missing'
                : !matches.includes(shopwareId) ? 'legacy_reference_name_mismatch'
                    : matches.length !== 1 ? 'legacy_mapping_ambiguous'
                        : occupied || (existing && existing.shopwareId !== shopwareId) ? 'existing_mapping_conflict'
                            : existing ? 'already_assigned' : 'matched';
        const label = targetNames.find(name => typeof name === 'string' && name.trim().length > 0)?.trim();
        const shopwareLabel = label && Buffer.byteLength(label) <= 255 && !/[\x00-\x1f\x7f]/.test(label) ? label : null;
        const row = { kind, plentyId, shopwareId, shopwareLabel, status };
        return { id: createHash('sha256').update(JSON.stringify(row)).digest('hex'), ...row };
    });

    return { records, page: { ...input, nextCursor: page.nextCursor } };
}

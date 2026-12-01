// SPDX-License-Identifier: GPL-3.0-only

export class CategoryOrderPlans {
    #groups = new Map();
    #observed = new Map();
    #conflicts = new Set();

    observe(plan) {
        if (plan.kind !== 'category' || plan.issue) return;
        const { shopwareId, position, fields: { parentId } } = plan;
        const previous = this.#observed.get(shopwareId);
        if (previous && (previous.position !== position || previous.fields.parentId !== parentId)) {
            this.#conflicts.add(previous.fields.parentId);
            this.#conflicts.add(parentId);
        }
        this.#observed.set(shopwareId, plan);
        if (!this.#groups.has(parentId)) this.#groups.set(parentId, new Map());
        this.#groups.get(parentId).set(shopwareId, plan);
    }

    *groups(categoryFailures) {
        for (const [parentId, plans] of this.#groups) {
            const categories = [...plans.values()];
            let issue = null;
            if (this.#conflicts.has(parentId)) issue = 'catalogue_category_order_source_changed';
            else if (categories.some(row => row.position === null)) issue = 'catalogue_category_order_position_missing';
            else if (categories.some(row => categoryFailures.get(row.shopwareId))) issue = 'catalogue_category_order_membership_changed';
            else if (categories.length > 5000) issue = 'catalogue_category_order_limit';
            if (!issue) categories.sort((left, right) => left.position - right.position || left.plentyId - right.plentyId);
            yield { parentId, categories, issue };
        }
    }
}

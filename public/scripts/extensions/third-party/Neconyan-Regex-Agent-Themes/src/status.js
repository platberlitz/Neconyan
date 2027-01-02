/** Script statuses, kept apart from drift.js so the closed drawer does not load the stock templates. */

export const STATUS = Object.freeze({
    PRISTINE: 'pristine',
    OUTDATED: 'outdated',
    STOCK: 'stock',
    FOREIGN: 'foreign',
    MISSING: 'missing',
    UPSTREAM_CHANGED: 'upstream-changed',
});

/**
 * Rolls per-script statuses into one verdict for an agent, worst-first, so the UI can show
 * a single badge per row.
 */
export function summarizeStatuses(statuses) {
    const order = [
        STATUS.UPSTREAM_CHANGED,
        STATUS.FOREIGN,
        STATUS.MISSING,
        STATUS.OUTDATED,
        STATUS.STOCK,
        STATUS.PRISTINE,
    ];
    for (const status of order) {
        if (statuses.includes(status)) {
            return status;
        }
    }
    return STATUS.PRISTINE;
}

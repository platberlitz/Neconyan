// Per-slot write revisions for campaign art slots and Library faces. Drawing
// jobs record the clock when they are accepted; a slot written after that
// (upload, clear, copy or another drawing) wins over the late picture. Jobs
// never outlive the process, so an in-memory clock is enough.
let clock = 0;
const writes = new Map();
const accountFloors = new Map();

export const slotKey = (root, campaignId, slot) => `c|${root}|${campaignId}|${slot}`;
export const faceKey = (root, setKey, face) => `l|${root}|${setKey}|${face}`;

export function revisionTick() {
    return clock;
}

export function markWritten(key) {
    clock += 1;
    writes.set(key, clock);
}

/**
 * Invalidate every outstanding write revision for one account (import/reset)
 * without touching any other account's keys.
 */
export function invalidateAccountRevisions(root) {
    if (!root) return clock;
    clock += 1;
    accountFloors.set(root, clock);
    const campaignPrefix = `c|${root}|`;
    const libraryPrefix = `l|${root}|`;
    for (const key of writes.keys()) {
        if (key.startsWith(campaignPrefix) || key.startsWith(libraryPrefix)) {
            writes.set(key, clock);
        }
    }
    return clock;
}

/** True when `key` was written or its account was invalidated after `tick`. */
export function writtenSince(key, tick) {
    if (!Number.isInteger(tick)) return false;
    if ((writes.get(key) ?? 0) > tick) return true;
    for (const [root, floor] of accountFloors) {
        if (floor > tick && (key.startsWith(`c|${root}|`) || key.startsWith(`l|${root}|`))) {
            return true;
        }
    }
    return false;
}

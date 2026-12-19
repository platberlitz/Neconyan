// Per-slot write revisions for campaign art slots and Library faces. Drawing
// jobs record the clock when they are accepted; a slot written after that
// (upload, clear, copy or another drawing) wins over the late picture. Jobs
// never outlive the process, so an in-memory clock is enough.
let clock = 0;
const writes = new Map();

export const slotKey = (root, campaignId, slot) => `c|${root}|${campaignId}|${slot}`;
export const faceKey = (root, setKey, face) => `l|${root}|${setKey}|${face}`;

export function revisionTick() {
    return clock;
}

export function markWritten(key) {
    clock += 1;
    writes.set(key, clock);
}

/** True when `key` was written after `tick`. A job without a tick never loses. */
export function writtenSince(key, tick) {
    return Number.isInteger(tick) && (writes.get(key) ?? 0) > tick;
}

import { roleplayLease } from '../roleplay-store.js';
import { purgeItemLocked } from './purge.js';
import {
    litterboxEnabled, readAllItems, readItem, readLitterboxSettings, readLitterboxState, writeLitterboxStateLocked,
} from './store.js';

const DAY = 24 * 60 * 60 * 1000;
export const LITTERBOX_NOTICE_MS = DAY;
/** How far the clock may slip back between two passes before every mark is dropped. */
const CLOCK_SLIP_MS = 5 * 60 * 1000;

const time = value => (Number.isFinite(value) && value > 0 ? value : null);

/** When an item is due and when it can leave, from its own date and what earlier passes saved. */
export function itemTiming(manifest, saved, retentionDays, now) {
    const firstSeenAt = Math.min(time(saved?.firstSeenAt) ?? now, now);
    const deletedAt = time(manifest.deletedAt) ?? firstSeenAt;
    // A date in the future comes from a wrong clock, so the item counts from when it was first seen.
    const clock = Math.max(deletedAt > now ? firstSeenAt : deletedAt, firstSeenAt);
    if (retentionDays === null) return { firstSeenAt, due: false, dueSince: null, leavesAt: null };
    const dueAt = clock + retentionDays * DAY;
    const due = now >= dueAt;
    const marked = time(saved?.dueSince);
    const dueSince = due && marked !== null && marked <= now ? marked : null;
    return { firstSeenAt, due, dueSince, leavesAt: (dueSince ?? Math.max(now, dueAt)) + LITTERBOX_NOTICE_MS };
}

/** Marks what is due and drops marks that no longer hold. It never deletes anything. */
export function markLitterboxLocked(lease, { now = Date.now() } = {}) {
    const { directories } = roleplayLease(lease).scope;
    const report = { times: new Map(), due: [], soon: 0 };
    if (!litterboxEnabled()) return report;
    const { retentionDays } = readLitterboxSettings(directories);
    const state = readLitterboxState(directories);
    const { items, unreadable } = readAllItems(directories);
    const wentBack = state.lastPassAt !== null && now < state.lastPassAt - CLOCK_SLIP_MS;
    const saved = {};
    for (const { id } of unreadable) {
        if (state.items[id]) saved[id] = { firstSeenAt: state.items[id].firstSeenAt };
    }
    for (const { id, manifest } of items) {
        const before = wentBack ? { firstSeenAt: state.items[id]?.firstSeenAt } : state.items[id];
        const timing = itemTiming(manifest, before, retentionDays, now);
        const committed = manifest.state === 'committed';
        const dueSince = committed && timing.due && !wentBack ? timing.dueSince ?? now : null;
        saved[id] = { firstSeenAt: timing.firstSeenAt, ...(dueSince === null ? {} : { dueSince }) };
        if (!committed) continue;
        report.times.set(id, {
            dueSince,
            leavesAt: dueSince === null ? timing.leavesAt : dueSince + LITTERBOX_NOTICE_MS,
        });
        if (dueSince === null) continue;
        report.soon++;
        if (now - dueSince >= LITTERBOX_NOTICE_MS) report.due.push(id);
    }
    const changed = JSON.stringify(saved) !== JSON.stringify(state.items);
    if (changed || wentBack || state.lastPassAt === null || now - state.lastPassAt > CLOCK_SLIP_MS) {
        writeLitterboxStateLocked(lease, { ...state, lastPassAt: now, items: saved });
    }
    return report;
}

/** Deletes one item for good when its time is really up. Everything is read again inside the lock. */
export function purgeDueItemLocked(lease, id, { now = Date.now(), kinds, context } = {}) {
    if (!litterboxEnabled()) return false;
    const { directories } = roleplayLease(lease).scope;
    let item;
    try {
        item = readItem(directories, id);
    } catch (error) {
        if (error?.code === 'LITTERBOX_ITEM_GONE' || error?.code === 'LITTERBOX_ITEM_UNREADABLE') return false;
        throw error;
    }
    if (item.manifest.state !== 'committed') return false;
    const { retentionDays } = readLitterboxSettings(directories);
    const state = readLitterboxState(directories);
    if (state.lastPassAt !== null && now < state.lastPassAt - CLOCK_SLIP_MS) return false;
    const { due, dueSince } = itemTiming(item.manifest, state.items[id], retentionDays, now);
    if (!due || dueSince === null || now - dueSince < LITTERBOX_NOTICE_MS) return false;
    purgeItemLocked(lease, id, kinds, context);
    return true;
}

/** How many items a timer of this length would make due now. */
export function countDueWith(directories, retentionDays, now = Date.now()) {
    const state = readLitterboxState(directories);
    return readAllItems(directories).items.filter(({ id, manifest }) => manifest.state === 'committed'
        && itemTiming(manifest, state.items[id], retentionDays, now).due).length;
}

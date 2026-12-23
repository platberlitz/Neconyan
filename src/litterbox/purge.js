import { roleplayLease } from '../roleplay-store.js';
import { beginPurgeLocked, finishPurge, readAllItems, readPurging, removeUnreadableLocked } from './store.js';

/**
 * Runs what the delete held back, then removes the files. The item has already left every list by now, and a removal
 * cut short comes back here at the next recovery, so every effect must be safe to run twice.
 */
export function finishPurgingLocked(lease, id, kinds, context) {
    const { directories } = roleplayLease(lease).scope;
    const item = readPurging(directories, id);
    // Restored and discarded items leave through the same folder name. Nothing of theirs is tidied up.
    if (item?.manifest.state === 'purging') kinds[item.manifest.kind]?.purgeEffectsLocked?.(lease, item, context);
    finishPurge(directories, id);
}

/** Deletes one item for good. A damaged one has no readable record, so only its files go. */
export function purgeItemLocked(lease, id, kinds, context) {
    const { directories } = roleplayLease(lease).scope;
    if (readAllItems(directories).unreadable.some(item => item.id === id)) {
        removeUnreadableLocked(lease, id);
        finishPurge(directories, id);
        return;
    }
    beginPurgeLocked(lease, id);
    finishPurgingLocked(lease, id, kinds, context);
}

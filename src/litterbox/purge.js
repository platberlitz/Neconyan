import fs from 'node:fs';

import { removeSharedForStories, storiesInUse } from '../mewmory/store.js';
import { roleplayLease } from '../roleplay-store.js';
import {
    beginPurgeLocked, finishPurge, mainRoleOf, originalPath, readAllItems, readLitterboxState, readPurging, removeUnreadableLocked, writeLitterboxStateLocked,
} from './store.js';

const PURGED_TARGETS_LIMIT = 500;

/** Leaves word for the Time Machine that the saved versions of this can go too. */
export function addPurgedTargetLocked(lease, { kind, target }, now = Date.now()) {
    const state = readLitterboxState(roleplayLease(lease).scope.directories);
    const others = state.purgedTargets.filter(line => line.kind !== kind || line.target !== target);
    state.purgedTargets = [...others, { kind, target, purgedAt: now }].slice(-PURGED_TARGETS_LIMIT);
    writeLitterboxStateLocked(lease, state);
}

const storyIdsOf = item => (item.manifest.mewmory?.stories ?? []).flatMap(story => [story.storyId, story.guardStoryId]).filter(Boolean);

function removeSharedMemories(directories, item, others) {
    const ids = storyIdsOf(item);
    if (!ids.length) return;
    const { items, unreadable } = others();
    // A damaged item may hold the same story, so nothing is removed while one is there.
    const inUse = unreadable.length ? null : storiesInUse(directories);
    for (const id of inUse ? items.flatMap(storyIdsOf) : []) inUse.add(id);
    removeSharedForStories(directories, ids, { inUse });
}

function tellTimeMachineLocked(lease, item, others) {
    const { kind, files, timeMachine } = item.manifest;
    if (!timeMachine) return;
    const main = files.find(file => file.role === mainRoleOf(kind));
    // A new one under the same name has the same saved versions, and so does another copy in the Litterbox.
    if (main && fs.existsSync(originalPath(item, main.path))) return;
    if (others().items.some(({ manifest }) => manifest.timeMachine?.kind === timeMachine.kind && manifest.timeMachine.target === timeMachine.target)) return;
    addPurgedTargetLocked(lease, timeMachine);
}

/**
 * Runs what the delete held back, then removes the files. The item has already left every list by now, and a removal
 * cut short comes back here at the next recovery, so every effect must be safe to run twice.
 */
export function finishPurgingLocked(lease, id, kinds, context) {
    const { directories } = roleplayLease(lease).scope;
    const item = readPurging(directories, id);
    // Restored and discarded items leave through the same folder name. Nothing of theirs is tidied up.
    if (item?.manifest.state === 'purging') {
        // Read only when something depends on it: emptying a full Litterbox comes past here for every item.
        let all = null;
        const others = () => (all ??= readAllItems(directories));
        kinds[item.manifest.kind]?.purgeEffectsLocked?.(lease, item, context);
        removeSharedMemories(directories, item, others);
        tellTimeMachineLocked(lease, item, others);
    }
    finishPurge(directories, id);
}

/** Deletes one item for good. A damaged one has no readable record, so only its files go. */
export function purgeItemLocked(lease, id, kinds, context) {
    const { directories } = roleplayLease(lease).scope;
    try {
        beginPurgeLocked(lease, id);
    } catch (error) {
        // A record that is missing altogether reads as gone. The next call says so too when there really is nothing.
        if (error?.code !== 'LITTERBOX_ITEM_UNREADABLE' && error?.code !== 'LITTERBOX_ITEM_GONE') throw error;
        removeUnreadableLocked(lease, id);
        finishPurge(directories, id);
        return;
    }
    finishPurgingLocked(lease, id, kinds, context);
}

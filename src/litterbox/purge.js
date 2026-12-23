import fs from 'node:fs';

import { removeSharedForStories } from '../mewmory/store.js';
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

const heldInLitterbox = (directories, { kind, target }) => readAllItems(directories).items
    .some(({ manifest }) => manifest.timeMachine?.kind === kind && manifest.timeMachine.target === target);

/** The same word after a delete that kept no copy. The delete itself is done, so a failure here is only logged. */
export function noteDeletedForGoodLocked(lease, timeMachine) {
    try {
        if (!heldInLitterbox(roleplayLease(lease).scope.directories, timeMachine)) addPurgedTargetLocked(lease, timeMachine);
    } catch (error) {
        console.error('Litterbox: could not leave word for the Time Machine.', error);
    }
}

const storyIdsOf = item => (item.manifest.mewmory?.stories ?? []).flatMap(story => [story.storyId, story.guardStoryId]).filter(Boolean);

function tellTimeMachineLocked(lease, item) {
    const { kind, files, timeMachine } = item.manifest;
    if (!timeMachine) return;
    const main = files.find(file => file.role === mainRoleOf(kind));
    // A new one under the same name has the same saved versions, and so does another copy in the Litterbox.
    if (main && fs.existsSync(originalPath(item, main.path))) return;
    if (heldInLitterbox(item.directories, timeMachine)) return;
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
        kinds[item.manifest.kind]?.purgeEffectsLocked?.(lease, item, context);
        removeSharedForStories(directories, storyIdsOf(item));
        tellTimeMachineLocked(lease, item);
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

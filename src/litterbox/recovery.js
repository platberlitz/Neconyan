import fs from 'node:fs';
import { roleplayLease } from '../roleplay-store.js';
import {
    beginPurgeLocked, commitItemLocked, discardItem, fileMatches, itemFolders, itemInProgress, originalPath, readAllItems, readItem,
    removeEmptyFolderLocked,
} from './store.js';
import { finishPurgingLocked } from './purge.js';

/** The one file whose absence proves that the delete ran. */
const MAIN_ROLES = Object.freeze({ character: 'card', chat: 'chat', 'group-chat': 'chat' });
export const mainRoleOf = kind => MAIN_ROLES[kind] ?? 'record';

const present = filename => fs.lstatSync(filename, { throwIfNoEntry: false }) !== undefined;

/** Compares the copies with the live files. Kinds whose records are not files answer for themselves. */
export function originalsState(item) {
    const main = mainRoleOf(item.manifest.kind);
    const files = item.manifest.files.map(file => {
        const live = originalPath(item, file.path);
        const there = present(live);
        return { file, there, equal: there && fileMatches(live, file) };
    });
    const mains = files.filter(entry => entry.file.role === main);
    if (mains.every(entry => !entry.there)) return 'main-gone';
    if (files.every(entry => entry.equal)) return 'all-present-and-equal';
    if (files.some(entry => !entry.there)) return 'main-present-children-missing';
    return 'changed';
}

/** True when removing the copy cannot lose anything: every file in it also exists, unchanged, in the library. */
function copyIsSpare(kind, lease, item, context) {
    if (kind?.originalsState) return kind.originalsState(lease, item, context) === 'all-present-and-equal';
    return item.manifest.files.every(file => fileMatches(originalPath(item, file.path), file));
}

/** Decides what becomes of a copy whose delete did not finish, from what is really left in the library. */
export function settleStagedLocked(lease, item, kind, context) {
    const state = kind?.originalsState ? kind.originalsState(lease, item, context) : originalsState(item);
    if (state === 'main-gone') {
        kind?.finishDeleteLocked?.(lease, item, context);
        commitItemLocked(lease, item);
        return 'committed';
    }
    if (state === 'main-present-children-missing') {
        if (!kind?.putBackMissingLocked) return 'waiting';
        kind.putBackMissingLocked(lease, item, context);
    }
    if (kind?.sameAfterPutBack?.(lease, item, context) || copyIsSpare(kind, lease, item, context)) {
        discardItem(item.directories, item.id);
        return state === 'all-present-and-equal' ? 'discarded' : 'putBack';
    }
    // The live files moved on after the copy was made. Both stay: the copy is only ever removed when it is spare.
    commitItemLocked(lease, item);
    return 'committed';
}

/**
 * Finishes whatever a stopped server left half done. Runs under the account lock, after the store has settled its own pending work.
 * One item that cannot be settled never stops the others.
 */
export function recoverLitterboxLocked(lease, directories, kinds = {}, context = {}) {
    if (roleplayLease(lease).scope.directories.root !== directories.root) throw new TypeError('The Litterbox belongs to another account.');
    const report = { discarded: [], committed: [], putBack: [], restored: [], purged: [], waiting: [], failed: [] };
    const attempt = (id, operation) => {
        try {
            const outcome = operation();
            if (outcome) report[outcome].push(id);
        } catch (error) {
            report.failed.push({ id, message: error?.message ?? String(error) });
            console.error('Litterbox: an item could not be recovered. It was left as it is.', id, error);
        }
    };
    const folders = itemFolders(directories);
    for (const { id } of folders.filter(folder => folder.purging)) {
        attempt(id, () => { finishPurgingLocked(lease, id, kinds, context); return 'purged'; });
    }
    const { items } = readAllItems(directories);
    const known = new Set(items.map(item => item.id));
    for (const { id, purging } of folders) {
        if (!purging && !known.has(id) && !itemInProgress(id)) attempt(id, () => removeEmptyFolderLocked(lease, id) ? 'discarded' : null);
    }
    for (const { id, manifest: { state } } of items) {
        if (itemInProgress(id)) continue;
        attempt(id, () => {
            const item = readItem(directories, id);
            const kind = kinds[item.manifest.kind];
            if (state === 'staging') { discardItem(directories, id); return 'discarded'; }
            if (state === 'staged') return settleStagedLocked(lease, item, kind, context);
            if (state === 'restoring') {
                if (!kind?.resumeRestoreLocked) return 'waiting';
                // A restore too large for one request goes on in its saved job instead.
                return kind.resumeRestoreLocked(lease, item, context) === false ? 'waiting' : 'restored';
            }
            if (state === 'purging') {
                beginPurgeLocked(lease, id);
                finishPurgingLocked(lease, id, kinds, context);
                return 'purged';
            }
            return null;
        });
    }
    return report;
}

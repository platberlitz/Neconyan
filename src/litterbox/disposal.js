import fs from 'node:fs';
import { settleRoleplayPendingLocked } from '../roleplay-lifecycle.js';
import { roleplayError, withRoleplayAccount } from '../roleplay-store.js';
import { settleStagedLocked } from './recovery.js';
import {
    commitItemLocked, copyIntoItem, copyIntoItemSync, createItem, discardItem, freeSpaceFor, itemInProgress, itemPathOf, itemReceipt, litterboxEnabled, markStaged, noRoom, readAllItems, releaseItem, sourceChanged,
} from './store.js';

/**
 * What a delete request asks for. 'internal' is a delete the app makes for its own work, such as the old file of a rename,
 * and leaves nothing behind.
 * @returns {'litterbox'|'for-good'|'internal'}
 */
export function disposalOf(request) {
    const value = request.body?.disposal;
    if (value === undefined || value === null) return litterboxEnabled() ? 'litterbox' : 'for-good';
    if (value === 'for-good' || value === 'internal') return value;
    throw roleplayError('LITTERBOX_DISPOSAL_INVALID', 'The delete choice is invalid.', 400);
}

export const diskFull = error => error?.code === 'ENOSPC' || error?.code === 'EDQUOT';

/** Answers a Litterbox refusal with its own words, or returns null so the route handles the error as it always has. */
export function sendLitterboxError(response, error) {
    if (!error?.code?.startsWith?.('LITTERBOX_')) return null;
    return response.status(error.status || 500).json({ error: error.message, code: error.code, ...(error.owner ? { owner: error.owner } : {}) });
}

/**
 * Moves small files to the Litterbox inside one account lock: copy, delete, commit.
 * @param {{directories: any, kind: string, label: string, origin?: object, batch?: string, files: {filename: string, role: string}[], linked?: object, timeMachine?: {kind: string, target: string}, kinds: object, remove: (item: any) => void}} options
 * `remove` deletes the originals and may add to `item.manifest.linked`.
 */
export function moveToLitterboxLocked(lease, { directories, kind, label, origin, batch, files, linked, timeMachine, kinds, remove }) {
    if (!freeSpaceFor(directories, files.reduce((total, { filename }) => total + fs.lstatSync(filename).size, 0))) throw noRoom(label);
    let item;
    try {
        item = createItem(directories, { kind, label, origin, batch });
        for (const { filename, role } of files) copyIntoItemSync(item, itemPathOf(directories, filename), role);
        markStaged(item, { linked, timeMachine });
    } catch (error) {
        if (item) discardItem(directories, item.id);
        throw diskFull(error) ? noRoom(label) : error;
    }
    try {
        remove(item);
        return commitItemLocked(lease, item);
    } catch (error) {
        // The delete may have got part of the way, so what is really left decides whether the copy stays.
        try {
            if (item.manifest.state === 'staged') settleStagedLocked(lease, item, kinds[kind]);
        } catch (settling) {
            console.error('Litterbox: a delete that failed will be settled later.', item.id, settling);
        }
        throw error;
    } finally {
        if (itemInProgress(item.id)) releaseItem(item);
    }
}

/**
 * Copies files that may be large, before the account is locked for the delete. `describe` adds what is known once the copies exist.
 * @param {{directories: any, kind: string, label: string, origin?: object, batch?: string, entries: {filename: string, role: string, extra?: object}[], describe?: (item: any) => object}} options
 */
export async function captureItem({ directories, kind, label, origin, batch, entries, describe = () => ({}) }) {
    let item;
    try {
        if (!freeSpaceFor(directories, entries.reduce((total, { filename }) => total + fs.lstatSync(filename).size, 0))) throw noRoom(label);
        item = createItem(directories, { kind, label, origin, batch });
        for (const { filename, role, extra } of entries) await copyIntoItem(item, itemPathOf(directories, filename), role, extra);
        markStaged(item, describe(item));
        return item;
    } catch (error) {
        if (item) discardItem(directories, item.id);
        if (error?.code === 'ENOENT') throw sourceChanged();
        throw diskFull(error) ? noRoom(label) : error;
    }
}

/** After a delete with a captured item failed. `item.deleting` tells whether the delete had begun. */
export function settleFailedMove(base, item, kinds, context) {
    try {
        if (item.manifest.state !== 'staged') return;
        if (!item.deleting) {
            discardItem(item.directories, item.id);
            return;
        }
        withRoleplayAccount(base, null, lease => {
            settleRoleplayPendingLocked(lease, context.host);
            settleStagedLocked(lease, item, kinds[item.manifest.kind], context);
        });
    } catch (error) {
        console.error('Litterbox: a delete that failed will be settled later.', item.id, error);
    } finally {
        if (itemInProgress(item.id)) releaseItem(item);
    }
}

/**
 * Runs one delete that may be a move. `capture` returns the copy, or null when the delete is for good.
 * `run` deletes and leaves the receipt in `move.receipt`; without one, the copy is settled again.
 */
export async function withMove(base, kinds, context, capture, run) {
    const move = { item: null, receipt: null };
    try {
        move.item = await capture();
        return await run(move);
    } finally {
        if (move.item && !move.receipt) settleFailedMove(base, move.item, kinds, context);
    }
}

/** A delete that is asked for again answers with the item its first try made. */
export function receiptOfOperation(directories, operationKey) {
    if (!operationKey) return null;
    const item = readAllItems(directories).items.find(({ manifest }) => manifest.origin?.operationKey === operationKey && manifest.state === 'committed');
    return item ? itemReceipt(item) : null;
}

/** The key a retry repeats, as far as it is one the store accepts. */
export function operationKeyOf(request) {
    const key = request.body?.roleplay?.operationKey;
    return typeof key === 'string' && key && key.length <= 200 ? key : null;
}

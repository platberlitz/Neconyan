import { roleplayAccountStamp, withRoleplayAccount } from '../roleplay-store.js';
import { requireNotebookId } from './paths.js';
import * as store from './store.js';
import * as transfer from './transfer.js';
import * as context from './context.js';
import * as assistant from './assistant.js';
import { stopObsidianRuntime } from './obsidian.js';

/** Removes everything the account keeps that still points at the notebook. */
function forgetReferencesLocked(lease, notebookId) {
    transfer.discardStagesForNotebookLocked(lease, notebookId);
    context.forgetContextNotebookLocked(lease, notebookId);
    assistant.forgetNotebookGrantsLocked(lease, notebookId);
    assistant.forgetNotebookProposalsLocked(lease, notebookId);
}

/**
 * Carries one deletion to its end inside a lease: the notebook's own files,
 * then the staged imports, grants, proposals and context records that point
 * at it, and the tombstone only after those are gone. Safe to run again for
 * a deletion that is already partly done.
 */
function finishLocked(lease, notebookId) {
    return store.finishNotebookDeletionLocked(lease, notebookId, forgetReferencesLocked);
}

/** Finishes every deletion an interruption left half done. Returns the notebook ids. */
export function recoverDeletedNotebooksLocked(lease) {
    return store.deletedNotebookIdsLocked(lease).map(notebookId => finishLocked(lease, notebookId).deleted);
}

/**
 * Deletes a notebook for good. One lease marks the deletion, so from then on
 * nothing can read or rebuild the notebook; the running Obsidian client stops
 * next, once the marker already forbids a new one; a last lease moves the
 * control folder aside, removes the content folder and prunes what points at
 * the notebook. An interruption at any point leaves a deletion that the next
 * list or delete finishes.
 */
export async function deleteNotebook(base, { operationId, notebookId }, { stamp = roleplayAccountStamp(base) } = {}) {
    requireNotebookId(notebookId);
    await withRoleplayAccount(base, stamp, lease => {
        recoverDeletedNotebooksLocked(lease);
        const prior = store.readOperationLocked(lease, operationId);
        const replayed = prior?.state === 'done' && prior.kind === 'delete-notebook';
        // A finished delete replays even though its notebook is already gone; it is marked and finished again otherwise.
        if (!replayed) store.markNotebookDeletionLocked(lease, { operationId, notebookId });
    });
    // With the marker on disk, a client that starts now is refused, and one still running finds nothing to watch.
    await stopObsidianRuntime(base, notebookId);
    const result = await withRoleplayAccount(base, stamp, lease => {
        const deleted = store.deleteNotebookLocked(lease, { operationId, notebookId, forgetReferences: forgetReferencesLocked });
        store.ensureDefaultNotebookLocked(lease);
        return { ...deleted, notebooks: store.listNotebooksLocked(lease), imports: transfer.listStagesLocked(lease) };
    });
    // A client that started before the marker landed has nothing left to watch.
    await stopObsidianRuntime(base, notebookId);
    return result;
}

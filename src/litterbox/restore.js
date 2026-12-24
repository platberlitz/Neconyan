import { roleplayError, roleplayLease } from '../roleplay-store.js';
import {
    beginRestoreLocked, finishRestoreLocked, freeSpaceFor, itemInProgress, markRestoreStepLocked, pageMustConfirm, readItem, refuseRestoreLocked, restoreDone,
} from './store.js';
import { formatLocaleSlots } from '../../public/scripts/localization-format.js';
import { uiText } from '../../public/scripts/ui-text.js';

const gone = () => roleplayError('LITTERBOX_ITEM_GONE', 'That item is no longer in the Litterbox.', 404);

/** What the page needs to put back the links only it can write, and to say what did not come back. */
export function restoreAnswer({ id, manifest }) {
    const { name, renamedFrom = null, recordId, report = [], steps, partial = false } = manifest.restore;
    const results = steps.flatMap(step => step.result?.report ?? []);
    return {
        ok: true, id, kind: manifest.kind, label: manifest.label, name, renamedFrom, origin: manifest.origin, counts: manifest.counts,
        ...(recordId ? { recordId } : {}),
        ...(partial ? { partial, linked: {} } : { linked: manifest.linked }), report: [...report, ...results],
    };
}

function runStepLocked(lease, item, step, kind, context) {
    let result;
    try { result = kind.runRestoreStepLocked(lease, item, step, context); } catch (error) {
        if (!item.manifest.restore.steps.some(entry => entry.done)) {
            try { refuseRestoreLocked(lease, item); } catch (refusal) { console.error('Litterbox: a refused restore could not be taken back.', item.id, refusal); }
        }
        throw error;
    }
    markRestoreStepLocked(lease, item, step.n, result ?? undefined);
}

function runRestoreLocked(lease, item, kind, context) {
    for (const step of item.manifest.restore.steps.filter(entry => !entry.done)) runStepLocked(lease, item, step, kind, context);
    const answer = restoreAnswer(item);
    // Links that only the page can write stay on record until it says they are written.
    if (!pageMustConfirm(item)) finishRestoreLocked(lease, item);
    return answer;
}

/** The item, its kind and, for one that waits, the plan to restore it. Every refusal comes from here. */
function planItemLocked(lease, id, options, kinds, context) {
    const { directories } = roleplayLease(lease).scope;
    const item = readItem(directories, id);
    if (itemInProgress(id) || !['committed', 'restoring'].includes(item.manifest.state)) throw gone();
    const kind = kinds[item.manifest.kind];
    if (!kind?.planRestoreLocked) throw roleplayError('LITTERBOX_INVALID', uiText('This item cannot be restored here.'), 409);
    if (item.manifest.state === 'restoring') return { item, kind, plan: null };
    if (!freeSpaceFor(directories, item.manifest.bytes)) {
        throw roleplayError('LITTERBOX_NO_ROOM', formatLocaleSlots(uiText('There is no room to restore ${0}. It is still in the Litterbox.'), item.manifest.label), 507);
    }
    return { item, kind, plan: kind.planRestoreLocked(lease, item, options ?? {}, context) };
}

function openRestoreLocked(lease, id, options, kinds, context, { saved = false } = {}) {
    const { item, kind, plan } = planItemLocked(lease, id, options, kinds, context);
    if (!plan) return { item, kind };
    const { steps, ...rest } = plan;
    return { item: beginRestoreLocked(lease, id, steps, { ...rest, ...(saved ? { saved } : {}) }), kind };
}

/** Puts one item back. Asking again after a cut connection goes on with the same restore. */
export function restoreItemLocked(lease, id, options, kinds, context) {
    const { item, kind } = openRestoreLocked(lease, id, options, kinds, context);
    return runRestoreLocked(lease, item, kind, context);
}

/** Refuses a restore that could not start, without starting it. */
export function checkRestoreLocked(lease, id, options, kinds, context) {
    return planItemLocked(lease, id, options, kinds, context).item;
}

/** One step of a restore that runs as a saved job. The answer is there once every step is done; the item stays until then. */
export function restoreStepLocked(lease, id, options, kinds, context) {
    const { item, kind } = openRestoreLocked(lease, id, options, kinds, context, { saved: true });
    const { steps } = item.manifest.restore;
    const next = steps.find(step => !step.done);
    if (next) runStepLocked(lease, item, next, kind, context);
    return {
        completed: steps.filter(step => step.done).length, total: steps.length, role: next?.role ?? null,
        answer: restoreDone(item) ? restoreAnswer(item) : null,
    };
}

/** The job has saved its answer, so an item without links for the page can go now. */
export function closeRestoreLocked(lease, id) {
    let item;
    try { item = readItem(roleplayLease(lease).scope.directories, id); } catch (error) {
        if (error.code === 'LITTERBOX_ITEM_GONE') return;
        throw error;
    }
    if (restoreDone(item) && !pageMustConfirm(item)) finishRestoreLocked(lease, item);
}

/** For recovery. False means its saved job goes on with it, or the page has still to confirm its links. */
export function resumeRestoreLocked(lease, item, kind, context) {
    if (restoreDone(item) ? pageMustConfirm(item) : item.manifest.restore.saved) return false;
    runRestoreLocked(lease, item, kind, context);
    return !pageMustConfirm(item);
}

/** The page has written its links. Saying so twice is harmless. */
export function confirmRestoreLocked(lease, id) {
    let item;
    try { item = readItem(roleplayLease(lease).scope.directories, id); } catch (error) {
        if (error.code === 'LITTERBOX_ITEM_GONE') return false;
        throw error;
    }
    if (item.manifest.state !== 'restoring' || !restoreDone(item)) throw roleplayError('LITTERBOX_INVALID', 'This item has not been restored yet.', 409);
    finishRestoreLocked(lease, item);
    return true;
}

/**
 * Replies the person asked for in this browser that have not ended yet, so a failure is told once. The list is in localStorage:
 * with several tabs open, or after a reload, only the page that takes a reply off it speaks. Two tabs can both read the list before
 * either has changed it, so the page that sent the reply speaks at once and any other waits an uneven moment and looks again
 * (native-jobs.js). An automatic message, or a reply asked for on another device, is never on it.
 */
const LIMIT = 20;
const keyFor = account => `neconyan-conversation-awaited-replies:${account}`;
/** What this page knows for itself: true for a reply the storage would not keep, false for one already dealt with. */
const here = new Map();
/** Replies this page sent since it was loaded. */
const sent = new Set();

function readSaved(account) {
    try {
        const ids = JSON.parse(globalThis.localStorage.getItem(keyFor(account)));
        return Array.isArray(ids) ? ids : [];
    } catch {
        return [];
    }
}

function save(account, ids) {
    try {
        globalThis.localStorage.setItem(keyFor(account), JSON.stringify(ids));
        return true;
    } catch {
        return false;
    }
}

export function awaitReply(jobId, account) {
    sent.add(jobId);
    if (save(account, [...readSaved(account).filter(id => id !== jobId), jobId].slice(-LIMIT))) here.delete(jobId);
    else here.set(jobId, true);
}

export function wasSentHere(jobId) {
    return sent.has(jobId);
}

export function isAwaited(jobId, account) {
    return here.get(jobId) ?? readSaved(account).includes(jobId);
}

/** @returns {boolean} True only for the first call, in the one page that takes the reply off the list. */
export function settleAwaited(jobId, account) {
    if (!isAwaited(jobId, account)) return false;
    here.set(jobId, false);
    save(account, readSaved(account).filter(id => id !== jobId));
    return true;
}

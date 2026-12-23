/**
 * This story's ideas: read from the server copy beside the story and saved back one change at a
 * time. They live apart from the passages and the chat's own data, so nothing here can reach a
 * prompt. Drawing them is `ideas-panel.js`, asking a model about them is `ideas-help.js`.
 */
import * as api from './api.js';
import { IDEAS_FULL, ideasProblem, normaliseIdeas } from './ideas-model.js';
import { createScopedSlice } from './scoped-slice.js';
import { assertCurrentSource, captureSource } from './state-contract.js';

export const IDEAS_CONFLICT = 'This story changed on another device. Reload it before you carry on - your unsaved text is still in the box.';
const NOT_LOADED = 'Your ideas didn\'t load. Check your connection and try again.';
const NOT_SAVED = 'That wasn\'t saved. Check your connection and try again.';
const OLD_SERVER = 'This server doesn\'t keep ideas yet. Update Neconyan on it, then try again.';

const slice = createScopedSlice('ideas', {
    getContext: () => api.ctx(),
    getHeaders: () => api.ctx().getRequestHeaders?.() ?? { 'Content-Type': 'application/json' },
    isActive: () => api.isEnabled(),
});
const listeners = new Set();
let known = null;
let queue = Promise.resolve();

/** Runs `listener` whenever the ideas change. Returns a function that stops it. */
export function onIdeasChange(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

function tell() {
    for (const listener of [...listeners]) {
        try {
            listener();
        } catch (error) {
            console.warn('[Story Mode] An ideas view could not refresh', error);
        }
    }
}

/** The open story's ideas as last read, or null before the first read. */
export function readIdeas() {
    return known && slice.valid(known.record) ? known.ideas : null;
}

/** Whether another device or tab saved ideas since they were read here. */
export function ideasConflicted() {
    return Boolean(known && slice.valid(known.record) && known.conflicted);
}

export async function loadIdeas() {
    const ready = readIdeas();
    if (ready) return ready;
    const source = captureSource(api.ctx());
    const record = slice.slot();
    let raw;
    try {
        raw = await slice.read(record);
    } catch (error) {
        assertCurrentSource(source, api.ctx());
        if (slice.valid(record)) slice.reset();
        console.warn('[Story Mode] The ideas could not be read', error);
        throw new Error(NOT_LOADED);
    }
    if (raw === undefined) throw new Error(OLD_SERVER);
    if (!readIdeas()) {
        known = { record, ideas: normaliseIdeas(raw), conflicted: false };
        tell();
    }
    return known.ideas;
}

/** Reads the saved ideas again, after a conflict or a failed save. */
export function reloadIdeas() {
    slice.reset();
    known = null;
    return loadIdeas();
}

async function apply(change, rebase) {
    const ideas = await loadIdeas();
    if (known.conflicted) {
        if (!rebase) throw new Error(IDEAS_CONFLICT);
        await reloadIdeas();
        return apply(change, false);
    }
    const next = change(ideas);
    if (next === ideas) return ideas;
    const problem = ideasProblem(next);
    if (problem) throw new Error(problem);
    const { record } = known;
    try {
        await slice.write(record, next);
    } catch (error) {
        if (!slice.valid(record)) throw error;
        if (error?.status === 409) {
            known = { ...known, conflicted: true };
            if (rebase) return apply(change, rebase);
            tell();
            throw new Error(IDEAS_CONFLICT);
        }
        // Whether this reached the server is unknown, so the next change starts from what is saved there.
        console.warn('[Story Mode] The ideas could not be saved', error);
        slice.reset();
        known = null;
        throw new Error(error?.status === 413 ? IDEAS_FULL : NOT_SAVED);
    }
    known = { record, ideas: next, conflicted: false };
    tell();
    return next;
}

/**
 * Saves `change(ideas)`, one at a time. Another device's save is never overwritten: it is reported,
 * and the writer reloads. `rebase` is for ideas a model has just sent, which only add to the list:
 * they go on top of the newer copy instead of being lost.
 */
export function changeIdeas(change, { rebase = false } = {}) {
    const source = captureSource(api.ctx());
    const run = queue.then(() => {
        assertCurrentSource(source, api.ctx());
        return apply(change, rebase);
    });
    queue = run.catch(() => {});
    return run;
}

/** Settles when every save asked for so far has finished. */
export const ideasSettled = () => queue;

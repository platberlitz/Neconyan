export const CREATOR_AUTOSAVE_DELAY = 500;
export const CREATOR_AUTOSAVE_MAX_WAIT = 5000;

/** Each edit pushes the account save back, but never past maxWait from the first unsaved edit. */
export function creatorAutosaveDelay(unsavedSince, now, { delay = CREATOR_AUTOSAVE_DELAY, maxWait = CREATOR_AUTOSAVE_MAX_WAIT } = {}) {
    return Math.max(0, Math.min(delay, unsavedSince + maxWait - now));
}

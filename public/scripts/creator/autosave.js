export const CREATOR_AUTOSAVE_DELAY = 500;
export const CREATOR_AUTOSAVE_MAX_WAIT = 5000;
export const CREATOR_RECOVERY_DELAY = 150;

/** Each edit pushes the account save back, but never past maxWait from the first unsaved edit. */
export function creatorAutosaveDelay(unsavedSince, now, { delay = CREATOR_AUTOSAVE_DELAY, maxWait = CREATOR_AUTOSAVE_MAX_WAIT } = {}) {
    return Math.max(0, Math.min(delay, unsavedSince + maxWait - now));
}

/**
 * The device copy and account save that typing still owes. Both wait for a pause so each key stays cheap,
 * but a page that closes or goes to the background cannot wait: flush() writes them at once.
 */
export class CreatorPendingWrites {
    /** remember writes the device copy; unsaved says whether edits still wait for an account save. */
    constructor({ remember, unsaved, onError }) {
        this.remember = remember;
        this.unsaved = unsaved;
        this.onError = onError;
        this.recoveryTimer = null;
        this.saveTimer = null;
        this.pendingSave = null;
    }

    /** Text keys rewrite the device copy after a short pause; other edits write it now. */
    recover(wait) {
        clearTimeout(this.recoveryTimer);
        this.recoveryTimer = null;
        if (!wait) return this.remember();
        this.recoveryTimer = setTimeout(() => {
            this.recoveryTimer = null;
            this.rememberNow();
        }, CREATOR_RECOVERY_DELAY);
    }

    rememberNow() {
        try { this.remember(); } catch (error) { this.onError(error); }
    }

    /** save runs once, with { keepalive: true } when the page is closing. */
    schedule(save, delay) {
        this.cancelSave();
        this.pendingSave = save;
        this.saveTimer = setTimeout(() => this.runSave(), delay);
    }

    cancelSave() {
        clearTimeout(this.saveTimer);
        this.saveTimer = null;
        this.pendingSave = null;
    }

    runSave(options = {}) {
        const save = this.pendingSave;
        this.cancelSave();
        save?.(options);
    }

    /** Pagehide often follows visibilitychange; the second call finds nothing left to write. */
    flush() {
        const recoveryPending = this.recoveryTimer !== null;
        clearTimeout(this.recoveryTimer);
        this.recoveryTimer = null;
        // A save rewrites the device copy before it sends, so one write covers both.
        if (this.pendingSave && this.unsaved()) this.runSave({ keepalive: true });
        else if (recoveryPending) this.rememberNow();
    }
}

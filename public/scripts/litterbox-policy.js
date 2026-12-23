/**
 * Whether deletes go to the Litterbox, and for how long. Kept free of imports so any delete dialog can ask.
 * Until the server has answered it says 'off', so no dialog promises a copy that may not be made.
 */
const policy = { enabled: false, retentionDays: 30, known: false };
const listeners = new Set();

export const isLitterboxOn = () => policy.known && policy.enabled;
export const litterboxTimer = () => policy.retentionDays;

export function setLitterboxPolicy({ enabled, retentionDays }) {
    policy.enabled = enabled === true;
    policy.retentionDays = Number.isInteger(retentionDays) ? retentionDays : null;
    policy.known = true;
    for (const listener of listeners) listener({ ...policy });
}

export function onLitterboxPolicy(listener) {
    listeners.add(listener);
    if (policy.known) listener({ ...policy });
    return () => listeners.delete(listener);
}

/** What a delete needs to know about where things go. `ticked` is the answer to the dialog's box, if it had one. */
class LitterboxMove {
    #kept = [];

    constructor({ ticked = false, batch = '', interactive = true } = {}) {
        this.ticked = ticked;
        this.interactive = interactive;
        /** Sent with every delete of this action, so the server keeps them together. */
        this.request = batch ? { batch } : {};
    }

    /** Remembers what the server says it kept. Answers of a server without the Litterbox have nothing to remember. */
    note(answer) {
        if (answer?.litterbox?.id) this.#kept.push(answer.litterbox);
    }

    get kept() {
        return [...this.#kept];
    }

    /** Offers Undo for everything kept. Resolves to false when there is nothing to undo, so the caller can say 'Deleted' itself. */
    async offerUndo() {
        if (!this.#kept.length) return false;
        try { (await import('./litterbox/undo-toast.js')).showUndoToast(this.kept); } catch (error) {
            console.error('[Litterbox] The Undo message could not be shown', error);
            return false;
        }
        return true;
    }
}

/**
 * Asks before a delete. `today` shows the permanent wording and is used while the Litterbox is off; it resolves to
 * false, true or `{ ticked }`. `ask` holds the wording for the Litterbox. Resolves to null, or to what the delete needs.
 */
export async function confirmDelete({ today, ask }) {
    if (!isLitterboxOn()) {
        const answer = await today();
        return answer ? new LitterboxMove({ ticked: answer.ticked === true }) : null;
    }
    const { askToMove } = await import('./litterbox/confirm.js');
    const answer = await askToMove(ask);
    return answer ? new LitterboxMove({ ticked: answer.ticked, batch: crypto.randomUUID?.() ?? '' }) : null;
}

/**
 * Runs one delete that throws when the server refuses it. `run` gets the extra fields for the request body.
 * When there is no room to keep a copy, nothing was deleted and the user decides. Resolves to null when it stays.
 */
export async function runDelete(move, run) {
    try { return await run(move?.request ?? {}); } catch (error) {
        if ((error.code ?? error.body?.code) !== 'LITTERBOX_NO_ROOM' || !move?.interactive) throw error;
        if (!await (await import('./litterbox/confirm.js')).askWithoutRoom()) return null;
        return run({ ...move.request, disposal: 'for-good' });
    }
}

/**
 * Sends one delete. `send` gets the extra fields for the request body and resolves to the response.
 * When there is no room to keep a copy, the server deletes nothing and the user decides.
 */
export async function sendDelete(move, send) {
    let response = await send(move?.request ?? {});
    if (response.status === 507 && move?.interactive) {
        const { code } = await response.clone().json().catch(() => ({}));
        if (code === 'LITTERBOX_NO_ROOM' && await (await import('./litterbox/confirm.js')).askWithoutRoom()) response = await send({ ...move.request, disposal: 'for-good' });
    }
    if (response.ok && move) move.note(await response.clone().json().catch(() => null));
    return response;
}

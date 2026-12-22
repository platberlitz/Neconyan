// Neconyan: the shared slot for a chat that belongs to no character and no group, such as a blank
// Meownuscript story. Whoever opens one supplies its source: where it is read from, where it is
// saved, and whether a model may be asked anything. The core chat code only asks this slot, so a
// chat without an owner never falls through to a character's file or to an Assistant chat. Kept
// dependency-free so the core and the extensions can import it without mock churn.

/**
 * @typedef {object} StandaloneChatSource
 * @property {string} id Chat id, unique in the account.
 * @property {string} title Name shown to the writer.
 * @property {(payload: { chat: object[], metadata: object, allowShrink: boolean }) => Promise<unknown>} save
 *   Stores the whole chat. Resolves only when the server confirmed it, rejects otherwise.
 * @property {() => Promise<object[]>} read Reads the saved chat: a header record, then its messages.
 * @property {(request: { type: string, quiet: boolean }) => boolean|Promise<boolean>} mayGenerate
 *   Whether a model may be asked for this chat.
 * @property {() => void} [submit] Handles the composer's Send, which has no one to talk to here.
 * @property {() => void} [closed] Called once when the chat is no longer open.
 */

/** @type {StandaloneChatSource|null} */
let openSource = null;

/** @returns {StandaloneChatSource|null} */
export function getStandaloneChat() {
    return openSource;
}

/** @returns {string|undefined} The open standalone chat's id. */
export function getStandaloneChatId() {
    return openSource?.id;
}

/** @param {StandaloneChatSource} source */
export function setStandaloneChat(source) {
    for (const method of ['save', 'read', 'mayGenerate']) {
        if (typeof source?.[method] !== 'function') throw new TypeError(`A standalone chat needs ${method}().`);
    }
    if (typeof source.id !== 'string' || !source.id) throw new TypeError('A standalone chat needs an id.');
    if (openSource && openSource !== source) closeStandaloneChat();
    openSource = source;
}

export function closeStandaloneChat() {
    const source = openSource;
    openSource = null;
    source?.closed?.();
}

/**
 * The group turn that is being written: who speaks, in what order, to whom and why.
 * Kept free of DOM and app state so Agents can read it without importing the group chat module.
 */

/** @type {{groupId: string, chatId: string, startIndex: number, speakers: {avatar: string, name: string}[], whisperTargets: string[], directorReason: string, index: number, open: boolean}|null} */
let currentTurn = null;
/** The longest Scene Director note a turn keeps for {{directorReason}}, in the page and on the server. */
export const MAX_DIRECTOR_REASON_LENGTH = 1000;
let talkBurstDepth = 0;
const burstEndListeners = new Set();

function text(value) {
    return typeof value === 'string' ? value.trim() : '';
}

/**
 * Records the start of a group turn.
 * @param {{groupId?: string, chatId?: string, startIndex?: number, speakers?: {avatar: string, name: string}[], whisperTargets?: string[], directorReason?: string}} turn
 * @returns {void}
 */
export function beginGroupTurn({ groupId = '', chatId = '', startIndex = 0, speakers = [], whisperTargets = [], directorReason = '' } = {}) {
    currentTurn = {
        groupId: String(groupId ?? ''),
        chatId: String(chatId ?? ''),
        startIndex: Number.isSafeInteger(startIndex) && startIndex >= 0 ? startIndex : 0,
        speakers: (Array.isArray(speakers) ? speakers : [])
            .filter(speaker => speaker && typeof speaker.avatar === 'string')
            .map(speaker => ({ avatar: speaker.avatar, name: text(speaker.name) || speaker.avatar })),
        whisperTargets: (Array.isArray(whisperTargets) ? whisperTargets : []).map(text).filter(Boolean),
        directorReason: text(directorReason).slice(0, MAX_DIRECTOR_REASON_LENGTH),
        index: -1,
        open: true,
    };
}

/**
 * Marks which member of the open turn is writing now.
 * @param {string} avatar Member avatar file name
 * @returns {void}
 */
export function markGroupTurnSpeaker(avatar) {
    if (!currentTurn?.open) {
        return;
    }
    const index = currentTurn.speakers.findIndex(speaker => speaker.avatar === avatar);
    if (index >= 0) {
        currentTurn.index = index;
    }
}

/**
 * Closes the open turn. Its record stays readable until the next turn starts.
 * @returns {void}
 */
export function finishGroupTurn() {
    if (currentTurn) {
        currentTurn.open = false;
    }
}

/** @returns {boolean} True while a group turn is being written */
export function isGroupTurnOpen() {
    return Boolean(currentTurn?.open);
}

/** @returns {typeof currentTurn} A copy of the latest group turn, or null */
export function getGroupTurn() {
    return currentTurn ? structuredClone(currentTurn) : null;
}

/**
 * The turn details for one reply, as Agent macros read them.
 * @param {{chatId?: string, messageIndex?: number, avatar?: string}} reply
 * @returns {{speakers: string[], index: number, whisperTargets: string[], directorReason: string}|null}
 */
export function groupTurnForMessage({ chatId = '', messageIndex = -1, avatar = '' } = {}) {
    const turn = currentTurn;
    if (!turn || !avatar || String(chatId ?? '') !== turn.chatId || !(messageIndex >= turn.startIndex)) {
        return null;
    }
    const index = turn.speakers.findIndex(speaker => speaker.avatar === avatar);
    if (index < 0) {
        return null;
    }
    return {
        speakers: turn.speakers.map(speaker => speaker.name),
        index,
        whisperTargets: [...turn.whisperTargets],
        directorReason: turn.directorReason,
    };
}

/** @returns {boolean} True while Let them talk is running several turns in a row */
export function isGroupTalkBurstActive() {
    return talkBurstDepth > 0;
}

/** @returns {void} */
export function beginGroupTalkBurst() {
    talkBurstDepth += 1;
}

/**
 * Ends a Let them talk run and tells listeners once the last one is over.
 * @param {{chatId?: string, groupId?: string}} [detail]
 * @returns {Promise<void>}
 */
export async function endGroupTalkBurst(detail = {}) {
    talkBurstDepth = Math.max(0, talkBurstDepth - 1);
    if (talkBurstDepth > 0) {
        return;
    }
    for (const listener of [...burstEndListeners]) {
        try {
            await listener(detail);
        } catch (error) {
            console.warn('[GroupChat] Let them talk listener failed:', error);
        }
    }
}

/**
 * Calls the listener each time a Let them talk run ends.
 * @param {(detail: {chatId?: string, groupId?: string}) => unknown} listener
 * @returns {() => void} Removes the listener
 */
export function onGroupTalkBurstEnded(listener) {
    burstEndListeners.add(listener);
    return () => burstEndListeners.delete(listener);
}

/** Test helper. @returns {void} */
export function resetGroupTurnState() {
    currentTurn = null;
    talkBurstDepth = 0;
    burstEndListeners.clear();
}

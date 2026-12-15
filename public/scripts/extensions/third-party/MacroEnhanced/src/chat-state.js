/**
 * Per-chat persistent state, stored under chat_metadata.MacroEnhanced and saved
 * inside the chat file by the host. The metadata object is reassigned by the host
 * on chat switches, so it is re-read from the context on every call. Never cache
 * the returned state across events.
 *
 * Reading is not writing: `peekChatState()` never creates the metadata block, and
 * `resolveMacroState()` gives previews a throwaway copy so a prompt preview, a
 * dry run or the Playground cannot store a value or queue a metadata save.
 */
import { MODULE_NAME } from './settings.js';
import { areVariablesReadOnly } from '../../../../variable-read-only.js';
import { notifyMacroDataChanged } from './data-events.js';

export const CHAT_STATE_VERSION = 3;

const MAX_COUNTED_RECENT = 32;

/** The four maps that hold stored macro values, keyed by user-chosen key. */
export const VALUE_KINDS = Object.freeze(['frozen', 'sticky', 'daily', 'rolls']);

export function emptyState() {
    return {
        version: CHAT_STATE_VERSION,
        frozen: {},
        sticky: {},
        daily: {},
        rolls: {},
        chatVars: {},
        counters: { userMessages: 0, charMessages: 0, swipes: 0, generations: 0, firstSeenAt: Date.now() },
        customMacros: [],
        pronouns: { user: '', char: '' },
    };
}

function migrate(state) {
    // v1 -> v2: added chatVars, the {{setchatvar}} namespace. Deliberately its own
    // map rather than the host's chat_metadata.variables: content routinely stores
    // scratch values with {{setvar}} under the same prefixes {{foreachChatVar}}
    // iterates, and a shared namespace would let those scratch keys show up as
    // loop items.
    //
    // v2 -> v3: added pronouns, the {{setpronouns}} per-chat override. repair()
    // creates it, so there is nothing to convert.
    state.version = CHAT_STATE_VERSION;
    return state;
}

function repair(state) {
    for (const kind of VALUE_KINDS) {
        if (!state[kind] || typeof state[kind] !== 'object' || Array.isArray(state[kind])) {
            state[kind] = {};
        }
    }
    if (!state.chatVars || typeof state.chatVars !== 'object' || Array.isArray(state.chatVars)) {
        state.chatVars = {};
    }
    if (!state.counters || typeof state.counters !== 'object') {
        state.counters = emptyState().counters;
    }
    for (const key of ['userMessages', 'charMessages', 'swipes', 'generations']) {
        if (!Number.isFinite(state.counters[key])) {
            state.counters[key] = 0;
        }
    }
    if (!Number.isFinite(state.counters.firstSeenAt)) {
        state.counters.firstSeenAt = Date.now();
    }
    if (!Array.isArray(state.customMacros)) {
        state.customMacros = [];
    }
    if (!state.pronouns || typeof state.pronouns !== 'object' || Array.isArray(state.pronouns)) {
        state.pronouns = { user: '', char: '' };
    }
    if (state.countedMessages !== undefined) {
        if (!state.countedMessages || typeof state.countedMessages !== 'object' || Array.isArray(state.countedMessages)) {
            delete state.countedMessages;
        } else {
            const first = typeof state.countedMessages.first === 'string' && state.countedMessages.first
                ? state.countedMessages.first
                : null;
            const recent = Array.isArray(state.countedMessages.recent)
                ? state.countedMessages.recent.filter(item => typeof item === 'string' && item).slice(-MAX_COUNTED_RECENT)
                : [];
            state.countedMessages = { first, recent };
        }
    }
    return state;
}

/** Normalise a private host snapshot without reading or saving browser state. */
export function normaliseMacroState(value) {
    return repair(migrate(value && typeof value === 'object' && !Array.isArray(value) ? value : emptyState()));
}

/** Whether there is a chat the state could belong to. */
function hasChatContext() {
    const ctx = SillyTavern.getContext();
    return !!ctx.chatMetadata && ctx.chatId !== undefined && ctx.chatId !== null;
}

/**
 * The stored state when it already exists, without creating anything. Never
 * mutates the returned object; callers that need a normalised shape should use
 * `getChatState()` (writers) or clone it first (previews).
 *
 * @returns {object|null}
 */
export function peekChatState() {
    const ctx = SillyTavern.getContext();
    const meta = ctx.chatMetadata;
    if (!meta || ctx.chatId === undefined || ctx.chatId === null) {
        return null;
    }
    const state = meta[MODULE_NAME];
    return state && typeof state === 'object' && !Array.isArray(state) ? state : null;
}

/**
 * The live per-chat state object, created lazily inside the current chat's
 * metadata. Returns null when no chat is loaded (there is nowhere to persist).
 * Every call is a write, so macro readers must use `peekChatState()` instead.
 *
 * @returns {object|null}
 */
export function getChatState() {
    const ctx = SillyTavern.getContext();
    const meta = ctx.chatMetadata;
    if (!meta || ctx.chatId === undefined || ctx.chatId === null) {
        return null;
    }
    if (!meta[MODULE_NAME] || typeof meta[MODULE_NAME] !== 'object' || Array.isArray(meta[MODULE_NAME])) {
        meta[MODULE_NAME] = emptyState();
    }
    const state = meta[MODULE_NAME];
    if (state.version !== CHAT_STATE_VERSION) {
        migrate(state);
    }
    // A real write starts a new preview generation; never keep serving a clone.
    readOnlySession = null;
    return repair(state);
}

/** Queues a background save of the chat metadata (safe across chat switches). */
export function touchChatState(kind = 'values') {
    SillyTavern.getContext().saveMetadataDebounced?.();
    notifyMacroDataChanged(kind);
}

/**
 * Read-only previews run one synchronous macro build. Writes inside that build
 * must be visible to later macros in the same build (so a `{{setchatvar}}`
 * followed by `{{getchatvar}}` behaves as it would for real), then vanish. One
 * clone is kept for the synchronous build and cleared in a microtask.
 */
let readOnlySession = null;
let readOnlyResetQueued = false;

function beginReadOnlySession() {
    if (!readOnlyResetQueued) {
        readOnlyResetQueued = true;
        queueMicrotask(() => {
            readOnlySession = null;
            readOnlyResetQueued = false;
        });
    }
    if (readOnlySession) {
        return readOnlySession;
    }
    const live = peekChatState();
    if (live) {
        readOnlySession = { state: repair(structuredClone(live)) };
    } else if (hasChatContext()) {
        readOnlySession = { state: emptyState() };
    } else {
        readOnlySession = { state: null };
    }
    return readOnlySession;
}

/**
 * The state a macro may use.
 *
 * - `sandbox`: the Playground overlay, shared by every evaluation in the session.
 * - `readonly`: a throwaway clone for a prompt preview or dry run. Reads see real
 *   values and sequential writes work inside the build, but nothing is stored,
 *   saved or announced.
 * - `live`: the real chat state. Only writers ask for this, and only they create
 *   the empty block.
 *
 * @param {object} [env] - Macro execution environment (`ctx.env`).
 * @param {object} [options]
 * @param {boolean} [options.write] - The caller will store a value.
 * @returns {{state: object|null, mode: 'sandbox'|'readonly'|'live', chatOpen: boolean}}
 */
export function resolveMacroState(env, { write = false } = {}) {
    if (env?.extra?.resolveEnhancedState) {
        return env.extra.resolveEnhancedState({ write });
    }
    const sandboxState = env?.extra?.meSandboxState;
    if (sandboxState) {
        return { state: sandboxState, mode: 'sandbox', chatOpen: true };
    }
    if (areVariablesReadOnly()) {
        return { state: beginReadOnlySession().state, mode: 'readonly', chatOpen: hasChatContext() };
    }
    readOnlySession = null;
    return {
        state: write ? getChatState() : peekChatState(),
        mode: 'live',
        chatOpen: hasChatContext(),
    };
}

function hashMessageText(text) {
    let hash = 2166136261;
    for (let i = 0; i < text.length; i += 1) {
        hash ^= text.charCodeAt(i);
        hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0).toString(16);
}

function messageSignature(kind, messageId, message) {
    const sendDate = typeof message.send_date === 'string' || typeof message.send_date === 'number'
        ? String(message.send_date)
        : '';
    const swipeId = Number.isInteger(message.swipe_id) ? String(message.swipe_id) : '';
    const text = typeof message.mes === 'string' ? message.mes : '';
    return `${kind}|${messageId}|${sendDate}|${swipeId}|${text.length}:${hashMessageText(text)}`;
}

function normaliseMessageEvent(event) {
    if (typeof event === 'number') {
        return { messageId: event };
    }
    return event && typeof event === 'object' ? event : {};
}

function resolveMessageForEvent(messageId) {
    if (!Number.isInteger(messageId) || messageId < 0) {
        return null;
    }
    const ctx = SillyTavern.getContext();
    const message = Array.isArray(ctx.chat) ? ctx.chat[messageId] : null;
    return message && typeof message === 'object' ? message : null;
}

function isMessageCounted(state, signature, isFirstMessage) {
    const counted = state?.countedMessages;
    if (!counted || typeof counted !== 'object' || Array.isArray(counted)) {
        return false;
    }
    if (isFirstMessage && counted.first === signature) {
        return true;
    }
    return Array.isArray(counted.recent) && counted.recent.includes(signature);
}

function rememberCountedMessage(state, signature, isFirstMessage) {
    if (!state.countedMessages || typeof state.countedMessages !== 'object' || Array.isArray(state.countedMessages)) {
        state.countedMessages = { first: null, recent: [] };
    }
    if (isFirstMessage) {
        state.countedMessages.first = signature;
    }
    const recent = Array.isArray(state.countedMessages.recent)
        ? state.countedMessages.recent.filter(item => typeof item === 'string' && item && item !== signature)
        : [];
    recent.push(signature);
    if (recent.length > MAX_COUNTED_RECENT) {
        recent.splice(0, recent.length - MAX_COUNTED_RECENT);
    }
    state.countedMessages.recent = recent;
}

function bumpCounter(key) {
    const state = getChatState();
    if (!state) {
        return false;
    }
    state.counters[key] += 1;
    touchChatState('values');
    return true;
}

function recordMessageCounter(counterKey, kind, event) {
    const { messageId, type, context } = normaliseMessageEvent(event);
    const isFirstMessage = kind === 'char' && type === 'first_message';
    // Reopening an existing one-message chat emits MESSAGE_RECEIVED('first_message', { freshChat: false }).
    // Skip it before reading/creating MacroEnhanced state so navigation never dirties chat metadata.
    if (isFirstMessage && context?.freshChat === false) {
        return false;
    }
    const message = resolveMessageForEvent(messageId);
    const signature = message ? messageSignature(kind, messageId, message) : null;
    if (signature) {
        const existing = peekChatState();
        if (existing && isMessageCounted(existing, signature, isFirstMessage)) {
            return false;
        }
    }
    const state = getChatState();
    if (!state) {
        return false;
    }
    if (signature && isMessageCounted(state, signature, isFirstMessage)) {
        return false;
    }
    state.counters[counterKey] += 1;
    if (signature) {
        rememberCountedMessage(state, signature, isFirstMessage);
    }
    touchChatState('values');
    return true;
}

/** Drop remembered signatures for deleted message slots without touching metadata if none exist. */
export function pruneCountedMessagesFrom(deletedIndex) {
    const state = peekChatState();
    const counted = state?.countedMessages;
    if (!counted || typeof counted !== 'object' || Array.isArray(counted)) {
        return;
    }
    const ctx = SillyTavern.getContext();
    const chatLength = Array.isArray(ctx.chat) ? ctx.chat.length : Number.POSITIVE_INFINITY;
    const rawIndex = Number.isInteger(deletedIndex) && deletedIndex >= 0 ? deletedIndex : Number.POSITIVE_INFINITY;
    const cutoff = Math.min(rawIndex, chatLength);
    if (!Number.isFinite(cutoff)) {
        return;
    }
    if (cutoff === 0) {
        counted.first = null;
    }
    if (Array.isArray(counted.recent)) {
        counted.recent = counted.recent.filter(sig => {
            if (typeof sig !== 'string') {
                return false;
            }
            const parts = sig.split('|');
            const idx = Number.parseInt(parts[1], 10);
            return Number.isInteger(idx) && idx < cutoff;
        });
    }
}

// Counters are maintained ONLY from chat events (index.js), never from macro
// handlers. Prompt builds and token-count dry runs must not drift them.
export function recordUserMessage(event) {
    return recordMessageCounter('userMessages', 'user', event);
}

export function recordCharMessage(event) {
    return recordMessageCounter('charMessages', 'char', event);
}

export function recordSwipe() {
    return bumpCounter('swipes');
}

export function recordGeneration() {
    return bumpCounter('generations');
}

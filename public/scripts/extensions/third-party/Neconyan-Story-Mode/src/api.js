/**
 * Everything that talks to the Neconyan host. The context is resolved fresh
 * on every call: getContext() copies chatId/characterId/chatMetadata by value.
 */
import {
    CARD_KEY,
    CHAT_KEY,
    EXTRA_KEY,
    PROMPT_DIRECTION_KEY,
    PROMPT_RULES_KEY,
    SETTINGS_KEY,
    adjustCuts,
    buildDirection,
    buildManuscript,
    buildRules,
    buildTransformPrompt,
    canRevertBlock,
    cleanTransformResult,
    contextWindow,
    countWords,
    extractReasonings,
    getCuts,
    normalizeSettings,
    planManuscriptRevisions,
    resolveEnabled,
    textRevision,
} from './core.js';
import { normalizeOutline } from './binder.js';
import { beatDirection, normalizeBeats, pendingBeatAt } from './beats.js';
import {
    ROLE_BEATS,
    ROLE_CONTINUATION,
    ROLE_SELECTION,
    ROLE_WORKSHOP,
    normalizeTemperature,
    normalizeWorkshopAssistantProfiles,
    resolveRoleRoute,
    resolveWorkshopRoute,
} from './routing.js';

/** extension_prompt_types.IN_CHAT / extension_prompt_roles.SYSTEM */
const IN_CHAT = 1;
const ROLE_SYSTEM = 0;
const RULES_DEPTH = 1;
const DIRECTION_DEPTH = 0;
let presentation = null;

export function ctx() {
    return globalThis.SillyTavern.getContext();
}

export function toast(kind, message) {
    globalThis.toastr?.[kind]?.(message);
}

// ---------------------------------------------------------------- settings

/** Read-only: defaults are filled in on the returned copy, never written into settings.json (only updateSettings writes). */
export function getSettings() {
    const raw = ctx().extensionSettings?.[SETTINGS_KEY];
    return { ...normalizeSettings(raw), ...studioSettings(raw) };
}

/** The Librarian's opt-in switches; both stay off unless the writer turns them on. */
const LIBRARIAN_SETTING_KEYS = Object.freeze(['librarianAutoRun', 'librarianAutoApplyLore']);

/** Bounded Studio keys kept beside the core settings: Workshop assistant connections, the global prompt blocks and the Librarian switches. */
function studioSettings(raw) {
    const out = {};
    const assistants = normalizeWorkshopAssistantProfiles(raw?.workshopAssistantProfiles);
    if (Object.keys(assistants).length) out.workshopAssistantProfiles = assistants;
    // prompt-blocks.js normalises and caps this (16 KiB) on every read and write.
    const config = raw?.promptConfig;
    if (config && typeof config === 'object' && !Array.isArray(config)) out.promptConfig = config;
    for (const key of LIBRARIAN_SETTING_KEYS) {
        if (raw?.[key] === true) out[key] = true;
    }
    return out;
}

export function updateSettings(patch) {
    const context = ctx();
    const merged = { ...getSettings(), ...patch };
    if (patch && Object.hasOwn(patch, 'promptConfig') && !patch.promptConfig) delete merged.promptConfig;
    const next = { ...normalizeSettings(merged), ...studioSettings(merged) };
    if (context.extensionSettings) {
        context.extensionSettings[SETTINGS_KEY] = next;
        context.saveSettingsDebounced?.();
    }
    return next;
}

// ---------------------------------------------------------------- per chat / per card

export function hasChat() {
    const context = ctx();
    return Boolean(context.chatId) || (Array.isArray(context.chat) && context.chat.length > 0);
}

/** The chat as plain prose, its word count, and a file name built from the character (or group) and today's date. */
export function manuscript() {
    const context = ctx();
    const text = buildManuscript(context.chat);
    const who = context.groupId
        ? context.groups?.find((group) => group?.id === context.groupId)?.name
        : context.name2;
    const safeName = String(who || 'Story').replace(/[\\/:*?"<>|]+/gu, '').trim() || 'Story';
    const date = new Date().toISOString().slice(0, 10);
    return { text, words: countWords(text, context.getCurrentLocale?.()), fileName: `${safeName} - ${date}.txt` };
}

export function getChatFlag() {
    const value = ctx().chatMetadata?.[CHAT_KEY]?.enabled;
    return typeof value === 'boolean' ? value : undefined;
}

export async function setChatFlag(enabled) {
    const context = ctx();
    const meta = context.chatMetadata;
    if (!meta) {
        return false;
    }
    const current = meta[CHAT_KEY] && typeof meta[CHAT_KEY] === 'object' ? meta[CHAT_KEY] : {};
    const previous = meta[CHAT_KEY];
    const next = { ...current, enabled: Boolean(enabled) };
    meta[CHAT_KEY] = next;
    try {
        if (await context.saveMetadata({ throwOnError: true }) !== true) {
            throw new Error('Your chat preference could not be saved.');
        }
    } catch (error) {
        if (meta[CHAT_KEY] === next) {
            if (previous === undefined) delete meta[CHAT_KEY];
            else meta[CHAT_KEY] = previous;
        }
        throw error;
    }
    presentation = null;
    return true;
}

/** This chat's structural data, normalised: headings, beats and the chat's own paper lock. Read-only. */
export function getStoryMeta() {
    const value = ctx().chatMetadata?.[CHAT_KEY];
    const source = value && typeof value === 'object' ? value : {};
    return {
        outline: normalizeOutline(source.outline),
        beats: normalizeBeats(source.beats),
        paper: typeof source.paper === 'string' && source.paper ? source.paper : null,
    };
}

/**
 * Replaces the outline, the beats or the chat's paper lock while keeping every
 * other key (the enabled flag included). Rolls back when the save fails.
 */
export async function updateStoryMeta(patch = {}) {
    const context = ctx();
    const meta = context.chatMetadata;
    if (!meta) {
        return false;
    }
    const current = meta[CHAT_KEY] && typeof meta[CHAT_KEY] === 'object' ? meta[CHAT_KEY] : {};
    const previous = meta[CHAT_KEY];
    const next = { ...current };
    if (Object.hasOwn(patch, 'outline')) {
        next.outline = normalizeOutline(patch.outline);
    }
    if (Object.hasOwn(patch, 'beats')) {
        next.beats = normalizeBeats(patch.beats);
    }
    if (Object.hasOwn(patch, 'paper')) {
        if (patch.paper) {
            next.paper = String(patch.paper);
        } else {
            delete next.paper;
        }
    }
    meta[CHAT_KEY] = next;
    try {
        if (await context.saveMetadata({ throwOnError: true }) !== true) {
            throw new Error('The story outline could not be saved.');
        }
    } catch (error) {
        if (meta[CHAT_KEY] === next) {
            if (previous === undefined) delete meta[CHAT_KEY];
            else meta[CHAT_KEY] = previous;
        }
        throw error;
    }
    return true;
}

/** Studio keys a module may keep in this chat's metadata. Each module normalises and caps its own value. */
const STUDIO_META_KEYS = Object.freeze(['prewriter', 'contextBudget', 'summaries', 'promptConfig']);

/** A raw Studio value from this chat's metadata (prewriter, contextBudget, summaries, promptConfig), or undefined. */
export function getStudioMeta(key) {
    if (!STUDIO_META_KEYS.includes(key)) return undefined;
    const value = ctx().chatMetadata?.[CHAT_KEY];
    return value && typeof value === 'object' ? value[key] : undefined;
}

/**
 * Writes Studio keys into this chat's metadata, keeping every other key; `undefined` or
 * null removes a key. Rolls back when the save fails.
 */
export async function setStudioMeta(patch = {}) {
    const context = ctx();
    const meta = context.chatMetadata;
    if (!meta) {
        return false;
    }
    const current = meta[CHAT_KEY] && typeof meta[CHAT_KEY] === 'object' ? meta[CHAT_KEY] : {};
    const previous = meta[CHAT_KEY];
    const next = { ...current };
    for (const key of STUDIO_META_KEYS) {
        if (!Object.hasOwn(patch, key)) continue;
        if (patch[key] === undefined || patch[key] === null) delete next[key];
        else next[key] = patch[key];
    }
    meta[CHAT_KEY] = next;
    try {
        if (await context.saveMetadata({ throwOnError: true }) !== true) {
            throw new Error('The Story Studio notes could not be saved.');
        }
    } catch (error) {
        if (meta[CHAT_KEY] === next) {
            if (previous === undefined) delete meta[CHAT_KEY];
            else meta[CHAT_KEY] = previous;
        }
        throw error;
    }
    return true;
}

/** A link chooses this page's presentation without changing the saved chat. */
export function presentChat(enabled) {
    if (!hasChat()) return false;
    const context = ctx();
    presentation = { metadata: context.chatMetadata, chatId: context.chatId, enabled: Boolean(enabled) };
    return true;
}

export function currentCharacter() {
    const context = ctx();
    if (context.groupId) {
        return null;
    }
    const id = context.characterId;
    if (id === undefined || id === null || id === '') {
        return null;
    }
    return context.characters?.[id] ?? null;
}

export function getCardConfig() {
    const character = currentCharacter();
    const config = character?.data?.extensions?.[CARD_KEY];
    if (!config || typeof config !== 'object') {
        return character ? { default: undefined, instruction: '' } : null;
    }
    return {
        default: typeof config.default === 'boolean' ? config.default : undefined,
        instruction: typeof config.instruction === 'string' ? config.instruction : '',
    };
}

let cardWrite = Promise.resolve();

/**
 * The host persists card fields with a merge, so a key can only be cleared by
 * writing an explicit empty value: `default: null` means "no preference".
 */
export async function setCardConfig(patch, character = currentCharacter()) {
    if (!character) {
        return false;
    }
    const avatar = character.avatar;
    const changes = { ...patch };
    const write = cardWrite.catch(() => {}).then(async () => {
        const context = ctx();
        if (currentCharacter() !== character || character.avatar !== avatar) {
            throw new Error('The selected character changed. Your draft was not saved.');
        }
        const characterId = context.characterId;
        const stored = character.data?.extensions?.[CARD_KEY];
        const current = stored && typeof stored === 'object'
            ? { default: typeof stored.default === 'boolean' ? stored.default : undefined, instruction: typeof stored.instruction === 'string' ? stored.instruction : '' }
            : { default: undefined, instruction: '' };
        const merged = { ...current, ...changes };
        const next = {
            default: typeof merged.default === 'boolean' ? merged.default : null,
            instruction: typeof merged.instruction === 'string' ? merged.instruction.trim() : '',
        };
        if (await context.writeExtensionField(characterId, CARD_KEY, next, { throwOnError: true }) !== true) {
            throw new Error('Your character preference could not be saved.');
        }
        return true;
    });
    cardWrite = write;
    return write;
}

export function isEnabled() {
    if (!hasChat()) {
        return false;
    }
    const context = ctx();
    if (presentation?.metadata === context.chatMetadata && presentation.chatId === context.chatId) return presentation.enabled;
    return resolveEnabled({
        chatFlag: getChatFlag(),
        cardDefault: getCardConfig()?.default,
        globalDefault: getSettings().defaultOn,
    });
}

// ---------------------------------------------------------------- prompt injections

export function setRules() {
    const settings = getSettings();
    const card = getCardConfig();
    const text = buildRules(card?.instruction || settings.rules, { lengthHint: settings.lengthHint });
    ctx().setExtensionPrompt(PROMPT_RULES_KEY, text, IN_CHAT, RULES_DEPTH, false, ROLE_SYSTEM);
}

export function clearRules() {
    ctx().setExtensionPrompt(PROMPT_RULES_KEY, '', IN_CHAT, RULES_DEPTH, false, ROLE_SYSTEM);
}

export function setDirection(text) {
    const value = buildDirection(text);
    ctx().setExtensionPrompt(PROMPT_DIRECTION_KEY, value, IN_CHAT, DIRECTION_DEPTH, false, ROLE_SYSTEM);
    return Boolean(value);
}

export function clearDirection() {
    ctx().setExtensionPrompt(PROMPT_DIRECTION_KEY, '', IN_CHAT, DIRECTION_DEPTH, false, ROLE_SYSTEM);
}

// ---------------------------------------------------------------- cuts (where the model's text starts in a block)

export function lastIndex() {
    const chat = ctx().chat;
    return Array.isArray(chat) ? chat.length - 1 : -1;
}

export function messageAt(index) {
    return ctx().chat?.[index] ?? null;
}

function storyExtra(message) {
    if (!message.extra || typeof message.extra !== 'object') {
        message.extra = {};
    }
    const existing = message.extra[EXTRA_KEY];
    if (!existing || typeof existing !== 'object') {
        message.extra[EXTRA_KEY] = {};
    }
    return message.extra[EXTRA_KEY];
}

function chatIdentity(context = ctx()) {
    return context.groupId
        ? `group:${context.groupId}:${context.chatId ?? ''}`
        : `character:${context.characterId ?? ''}:${context.chatId ?? ''}`;
}

/** The open chat's identity, `group:<id>:<chat>` or `character:<id>:<chat>`. */
export function chatKey() {
    return chatIdentity();
}

function captureChat() {
    const context = ctx();
    return { context, chat: context.chat, key: chatIdentity(context) };
}

function isCurrentChat(action) {
    const context = ctx();
    return chatIdentity(context) === action.key && context.chat === action.chat;
}

function pushMessageCut(message) {
    if (!message) {
        return null;
    }
    const cut = String(message.mes ?? '').length;
    const cuts = getCuts(message);
    if (cuts.at(-1) !== cut) {
        setCuts(message, [...cuts, cut]);
    }
    return cut;
}

export function dropCuts(index) {
    const message = messageAt(index);
    if (message) {
        setCuts(message, []);
    }
}

function setCuts(message, cuts) {
    if (cuts.length) {
        const state = { cuts: [...cuts], revision: textRevision(message.mes) };
        Object.assign(storyExtra(message), state);
    } else if (message.extra?.[EXTRA_KEY]) {
        delete message.extra[EXTRA_KEY].cuts;
        delete message.extra[EXTRA_KEY].revision;
        delete message.extra[EXTRA_KEY].continuations;
        if (!message.extra[EXTRA_KEY].reasonings?.length) {
            delete message.extra[EXTRA_KEY].reasonings;
        }
        if (Object.keys(message.extra[EXTRA_KEY]).length === 0) {
            delete message.extra[EXTRA_KEY];
        }
    }
    const swipeInfo = Array.isArray(message.swipe_info) && typeof message.swipe_id === 'number'
        ? message.swipe_info[message.swipe_id]
        : null;
    if (swipeInfo && typeof swipeInfo === 'object') {
        swipeInfo.extra ??= {};
        if (message.extra?.[EXTRA_KEY]) {
            swipeInfo.extra[EXTRA_KEY] = structuredClone(message.extra[EXTRA_KEY]);
        } else {
            delete swipeInfo.extra[EXTRA_KEY];
        }
    }
}

/** The host mirrors `mes` into the active swipe after every reply; keep that true after our own edits. */
function syncSwipe(message) {
    if (Array.isArray(message.swipes) && message.swipe_id !== undefined && message.swipe_id !== null) {
        message.swipes[message.swipe_id] = message.mes;
    }
    const info = message.swipe_info?.[message.swipe_id];
    if (info) {
        info.extra = structuredClone(message.extra ?? {});
        for (const field of ['send_date', 'gen_started', 'gen_finished']) {
            if (Object.hasOwn(message, field)) info[field] = message[field];
            else delete info[field];
        }
    }
}

export function getMessageReasonings(message) {
    return extractReasonings(message, EXTRA_KEY);
}

export function recordContinuationReasoning(message, { cut = 0, prevReasoning = null, prevDuration = null } = {}) {
    if (!message || typeof message !== 'object') {
        return;
    }
    const raw = typeof message.extra?.reasoning === 'string' ? message.extra.reasoning : '';
    const current = (prevReasoning && raw.startsWith(prevReasoning) ? raw.slice(prevReasoning.length) : raw).trim();
    const hasPrev = typeof prevReasoning === 'string' && Boolean(prevReasoning.trim());
    if (!current && !hasPrev) {
        return;
    }
    const extra = storyExtra(message);
    extra.reasonings ??= [];

    if (extra.reasonings.length === 0 && hasPrev) {
        extra.reasonings.push({
            cut: 0,
            text: prevReasoning.trim(),
            duration: typeof prevDuration === 'number' ? prevDuration : (Number(prevDuration) || null),
        });
    }

    if (!current) {
        return;
    }

    const last = extra.reasonings.at(-1);
    if (last && last.cut === cut && last.text === current) {
        return;
    }

    extra.reasonings.push({
        cut,
        text: current,
        duration: typeof message.extra?.reasoning_duration === 'number' ? message.extra.reasoning_duration : (Number(message.extra?.reasoning_duration) || null),
    });

    const swipeInfo = Array.isArray(message.swipe_info) && typeof message.swipe_id === 'number'
        ? message.swipe_info[message.swipe_id]
        : null;
    if (swipeInfo && typeof swipeInfo === 'object') {
        swipeInfo.extra ??= {};
        swipeInfo.extra[EXTRA_KEY] = structuredClone(extra);
    }
}

function hasCutMetadata(message) {
    const state = message?.extra?.[EXTRA_KEY];
    return Boolean(state && (Object.hasOwn(state, 'cuts') || Object.hasOwn(state, 'revision')));
}

function restoreMessage(message, snapshot, expected = message) {
    for (const key of new Set([...Object.keys(snapshot), ...Object.keys(expected)])) {
        if (sameMessage(message[key], expected[key])) {
            if (Object.hasOwn(snapshot, key)) Object.defineProperty(message, key, { value: structuredClone(snapshot[key]), writable: true, enumerable: true, configurable: true });
            else delete message[key];
        } else if (Object.hasOwn(message, key) && message[key] && typeof message[key] === 'object'
            && (snapshot[key] === undefined || (snapshot[key] && typeof snapshot[key] === 'object'))
            && (expected[key] === undefined || (expected[key] && typeof expected[key] === 'object'))
            && (!Array.isArray(message[key]) || (Array.isArray(snapshot[key]) && Array.isArray(expected[key])))) {
            restoreMessage(message[key], snapshot[key] ?? {}, expected[key] ?? {});
        }
    }
    if (Array.isArray(message) && Array.isArray(snapshot)) {
        while (message.length > snapshot.length && !Object.hasOwn(message, message.length - 1)) message.length--;
    }
}

/** Persist changed metadata only. Prose is recovered from the cut; Story arrays retain just their old lengths. */
function metadataUndo(before = {}, after = {}) {
    const changes = (old = {}, next = {}, skip = []) => [...new Set([...Object.keys(old), ...Object.keys(next)])]
        .filter(key => !skip.includes(key) && !sameMessage(old[key], next[key]))
        .map(key => {
            // Accumulated reasoning (or display text) already contains its previous value.
            if (typeof old[key] === 'string' && typeof next[key] === 'string' && next[key].startsWith(old[key])) {
                return [key, old[key].length, textRevision(old[key])];
            }
            return old[key] === undefined ? [key] : [key, structuredClone(old[key])];
        });
    const story = before.extra?.[EXTRA_KEY];
    const arrays = ['cuts', 'reasonings', 'continuations'];
    return {
        fields: changes(before, after, ['mes', 'swipes', 'swipe_info', 'extra']),
        extra: changes(before.extra, after.extra, [EXTRA_KEY]),
        extraPresent: Object.hasOwn(before, 'extra'),
        story: story ? {
            fields: changes(story, after.extra?.[EXTRA_KEY], arrays),
            lengths: Object.fromEntries(arrays.filter(key => Array.isArray(story[key])).map(key => [key, story[key].length])),
        } : null,
    };
}

function restoreMetadata(message, state) {
    message.extra ??= {};
    const story = state.story ? storyExtra(message) : null;
    for (const [target, changes] of [[message, state.fields], [message.extra, state.extra], [story, state.story?.fields ?? []]]) {
        if (!Array.isArray(changes)) throw new Error('The saved continuation details are damaged.');
        for (const change of changes) {
            if (!Array.isArray(change) || change.length < 1 || change.length > 3 || typeof change[0] !== 'string'
                || ['__proto__', 'prototype', 'constructor'].includes(change[0])
                || (target === message && ['mes', 'swipes', 'swipe_info', 'extra'].includes(change[0]))
                || (target === message.extra && change[0] === EXTRA_KEY)
                || (target === story && ['cuts', 'reasonings', 'continuations'].includes(change[0]))) {
                throw new Error('The saved continuation details are damaged.');
            }
            if (change.length === 1) delete target[change[0]];
            else if (change.length === 3) {
                const prefix = String(target[change[0]] ?? '').slice(0, change[1]);
                if (textRevision(prefix) !== change[2]) throw new Error('The saved continuation details no longer match the text.');
                target[change[0]] = prefix;
            } else target[change[0]] = structuredClone(change[1]);
        }
    }
    if (story) {
        for (const key of ['cuts', 'reasonings', 'continuations']) {
            if (Object.hasOwn(state.story.lengths, key)) {
                const length = state.story.lengths[key];
                if (!Number.isInteger(length) || length < 0 || length > (story[key]?.length ?? 0)) {
                    throw new Error('The saved continuation history is damaged.');
                }
                story[key] = (story[key] ?? []).slice(0, length);
            } else delete story[key];
        }
    } else {
        delete message.extra[EXTRA_KEY];
    }
    if (!state.extraPresent && Object.keys(message.extra).length === 0) delete message.extra;
}

function sameMessage(message, snapshot) {
    return JSON.stringify(message) === JSON.stringify(snapshot);
}

async function saveChat(action, options = {}) {
    if (!isCurrentChat(action)) throw new Error('The chat changed before it could be saved');
    if (await action.context.saveChat({ throwOnError: true, ...options }) !== true) {
        throw new Error('The story was not saved');
    }
}

async function saveRollback(action, options = {}) {
    try {
        await saveChat(action, options);
    } catch {
        // Leave recovery available if the server cannot acknowledge the restored state either.
    }
}

async function renderMessage(action, index, message) {
    if (isCurrentChat(action) && action.chat[index] === message) {
        try {
            await action.context.updateMessageBlock(index, message);
            action.context.swipe?.refresh?.();
        } catch (error) {
            console.warn('[Story Mode] could not refresh the restored block', error);
        }
    }
}

// ---------------------------------------------------------------- edit snapshots

const editSnapshots = new Map();

/** Remember a block's text when its editor opens; an unchanged close keeps its cuts. */
export function noteEditOpened(index) {
    const message = messageAt(index);
    if (message) {
        editSnapshots.set(Number(index), String(message.mes ?? ''));
    }
}

export function onMessageEdited(index) {
    const id = Number(index);
    const snapshot = editSnapshots.get(id);
    editSnapshots.delete(id);
    const message = messageAt(id);
    if (!message) {
        return false;
    }
    if (snapshot !== undefined && snapshot === String(message.mes ?? '')) {
        return false;
    }
    dropCuts(id);
    // Hand edits move the text, so earlier selection edits of this chat can no longer be placed.
    clearSelectionHistory();
    return true;
}

// ---------------------------------------------------------------- generation lifecycle

let inflight = null;
const hooks = { beforeGeneration: null, afterGeneration: null, busyChanged: null };

export function setHooks(partial) {
    Object.assign(hooks, partial);
}

const requestListeners = new Set();

/**
 * Listens to the Studio's own model requests (continue, beat, prewriter, refine, selection,
 * librarian, directions): once with `phase: 'start'` and once with `phase: 'end'`. Returns an unsubscribe.
 */
export function onStudioRequest(listener) {
    if (typeof listener !== 'function') return () => {};
    requestListeners.add(listener);
    return () => requestListeners.delete(listener);
}

function emitStudioRequest(entry) {
    for (const listener of requestListeners) {
        try {
            listener(entry);
        } catch (error) {
            console.warn('[Story Mode] a request listener failed', error);
        }
    }
}

const requestPreparers = new Set();

/**
 * Runs before every Continue, Retry and beat draft, after the direction is set and before the
 * request leaves: prompt blocks and chapter summaries refresh their page prompts here.
 * `preparer(info)` gets `{ kind, role, direction, guided, chatKey }`. Returns an unsubscribe.
 */
export function addRequestPreparer(preparer) {
    if (typeof preparer !== 'function') return () => {};
    requestPreparers.add(preparer);
    return () => requestPreparers.delete(preparer);
}

async function prepareRequest(info) {
    for (const preparer of requestPreparers) {
        try {
            await preparer(info);
        } catch (error) {
            console.warn('[Story Mode] a request preparer failed', error);
        }
    }
}

export function isInflight() {
    return inflight !== null;
}

/**
 * The host's own generating markers are the truth. GENERATION_ENDED is not a
 * reliable terminal: on the mobile shell it never arrived after a streamed
 * continue (verified live 2026-08-22), so a flag set on GENERATION_STARTED would stick.
 */
function hostGenerating() {
    if (typeof document === 'undefined') {
        return false;
    }
    return document.body?.dataset?.generating === 'true'
        || Boolean(document.getElementById?.('send_form')?.classList?.contains('sb-generating-controls'));
}

export function refreshBusy() {
    hooks.busyChanged?.(isBusy());
}

export function onGenerationStarted(type, _options, dryRun = false) {
    if (dryRun || type === 'quiet') {
        return;
    }
    if (!inflight) {
        clearRedo();
    }
    refreshBusy();
}

/** MESSAGE_SENT: the host just added the composer text as a user block; record where the model's text will start. */
export function onMessageSent(index) {
    const action = inflight;
    if (!action?.expectCut || !isCurrentChat(action)) {
        return;
    }
    const candidate = Number(index);
    const id = Number.isInteger(candidate) && action.chat?.[candidate] ? candidate : action.chat.length - 1;
    const message = action.chat?.[id];
    if (id !== action.expectedIndex || !message?.is_user) {
        return;
    }
    action.expectCut = false;
    action.mesid = id;
    action.message = message;
    action.before = structuredClone(message);
    pushMessageCut(message);
}

async function finalize(action) {
    mutating++;
    try {
        const { message, before } = action;
        if (!before || action.chat[action.mesid] !== message) {
            return;
        }
        if (!isCurrentChat(action)) {
            retainRecovery({ kind: 'snapshot', chat: action.chat, chatKey: action.key, index: action.mesid,
                message, before: structuredClone(message), after: action.rollback ?? before });
            return;
        }
        if (action.recovery) action.recovery.finalized = true;
        const prefix = String(before.mes ?? '');
        const rollback = action.rollback ?? before;
        const text = String(message.mes ?? '');
        const useful = action.swipe
            ? message.swipe_id >= (before.swipes?.length ?? 1) && text.trim() && text !== '...'
            : text.startsWith(prefix) && text.slice(prefix.length).trim();
        if (!action.swipe && !text.startsWith(prefix)) {
            action.error ??= new Error('The host changed the original text. The original block was restored.');
        }
        if (useful && !action.swipe) {
            recordContinuationReasoning(message, {
                cut: prefix.length,
                prevReasoning: before.extra?.reasoning,
                prevDuration: before.extra?.reasoning_duration,
            });
            setCuts(message, [...getCuts(before).filter(cut => cut < prefix.length), prefix.length]);
            syncSwipe(message);
            const state = {
                cut: prefix.length, revision: textRevision(prefix), message: metadataUndo(before, message),
                swipeId: message.swipe_id ?? null,
                swipe: metadataUndo(before.swipe_info?.[before.swipe_id], message.swipe_info?.[message.swipe_id]),
                hadSwipes: Array.isArray(before.swipes), hadSwipeInfo: Array.isArray(before.swipe_info),
            };
            storyExtra(message).continuations = [
                ...(before.extra?.[EXTRA_KEY]?.continuations ?? []),
                state,
            ];
            syncSwipe(message);
        } else if (useful && message.extra?.[EXTRA_KEY]) {
            delete message.extra[EXTRA_KEY].reasonings;
            syncSwipe(message);
        }
        // Record recovery before a save or a rollback can yield to host callbacks.
        const recovery = Object.assign(action.recovery ?? {}, {
            kind: 'snapshot', chat: action.chat, chatKey: action.key, index: action.mesid,
            message, before: rollback, after: useful ? structuredClone(message) : rollback,
        });
        const stack = redoStack(action.key);
        if (!stack.includes(recovery)) stack.push(recovery);
        if (!useful || action.error) restoreMessage(message, rollback);
        const attempted = structuredClone(message);
        try {
            await saveChat(action);
            action.success = Boolean(useful && !action.error && isCurrentChat(action) && action.chat[action.mesid] === message);
            dropRecovery(recovery);
        } catch (error) {
            action.error = error;
            retainRecovery(recovery, attempted);
            if (action.chat[action.mesid] === message) {
                restoreMessage(message, rollback, attempted);
                await saveRollback(action);
            }
        }
        await renderMessage(action, action.mesid, message);
    } catch (error) {
        action.error = error;
    } finally {
        mutating--;
        if (inflight === action) {
            inflight = null;
            if (action.success && isCurrentChat(action)) clearDirection();
        }
        if (isCurrentChat(action) && !action.success) {
            toast(action.error ? 'error' : 'info', action.error
                ? 'Story Mode could not complete the change. Check the story before trying again.'
                : 'No passage was added. Your direction is unchanged.');
        }
        hooks.afterGeneration?.(action);
    }
}

export async function finishOpenEdit() {
    if (typeof document === 'undefined') {
        return true;
    }
    const textarea = document.getElementById('curEditTextarea');
    const done = textarea?.closest('.mes')?.querySelector('.mes_edit_done');
    if (!textarea || !done) {
        return true;
    }
    done.click();
    const deadline = Date.now() + 2000;
    while (document.getElementById('curEditTextarea') && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 25));
    }
    const closed = !document.getElementById('curEditTextarea');
    if (!closed) {
        toast('info', 'Finish the open edit before changing the story.');
    }
    return closed;
}

// A synchronous lock so two quick taps on Continue/Retry/Undo/Redo cannot both start.
let busy = false;
let transformBusy = false;
let transformRequest = null;
let mutating = 0;

export function setTransformBusy(value) {
    transformBusy = Boolean(value);
    refreshBusy();
}

function hostSwiping() {
    return ctx().swipe?.state?.() === 'swiping';
}

export function isBusy() {
    return busy || transformBusy || transformRequest !== null || isInflight() || hostGenerating() || hostSwiping();
}

async function locked(action) {
    if (isBusy()) {
        return false;
    }
    busy = true;
    hooks.busyChanged?.(true);
    try {
        return await action();
    } catch (error) {
        console.error('[Story Mode] action failed', error);
        toast('error', 'The story change could not be saved. Your recovery has been retained.');
        return false;
    } finally {
        busy = false;
        hooks.busyChanged?.(isBusy());
    }
}

function composer() {
    return typeof document !== 'undefined' ? document.getElementById?.('send_textarea') ?? null : null;
}

function composerHasText(fallback) {
    const textarea = composer();
    return textarea ? String(textarea.value ?? '').length > 0 : Boolean(fallback);
}

/**
 * Continue the manuscript. With text in the composer the host adds it as the
 * user's block first (Generate consumes the textarea for type 'continue') and
 * then continues that block; with an empty composer it extends the last block.
 */
async function continueUnlocked({ hasText: hasTextHint = false, direction = '', preserveRedo = false, target = null, beatId = null, temperature = null, kind = '', guided = false } = {}) {
    if (isInflight()) {
        return false;
    }
    const action = { ...captureChat(), direction, success: false, expectCut: false, expectedIndex: -1, mesid: -1, message: null };
    // A caller drafting a beat names it, so the request uses the Scene Beats connection.
    if (typeof beatId === 'string' && beatId) action.beatId = beatId;
    const startedAt = Date.now();
    inflight = action;
    let started = false;
    try {
        if (!await finishOpenEdit() || !isCurrentChat(action)) {
            return false;
        }
        const { context, chat } = action;
        if (context.generationSupportsRequestControls !== true || hostSwiping()) return false;
        const hasText = target ? false : composerHasText(hasTextHint);
        const last = chat.length - 1;
        if (target && (chat !== target.chat || chat[last] !== target.message || !sameMessage(chat[last], target.before))) return false;
        action.rollback = target?.after;
        action.recovery = target;
        if (last < 0 && !hasText) {
            toast('info', 'Write something first, then continue.');
            return false;
        }
        if (hasText && context.groupId) {
            toast('info', 'Send that text first in group chats, then use Continue.');
            return false;
        }
        if (!hasText && context.chat[last]?.is_system) {
            toast('info', 'The last block is hidden from the model. Unhide it or write something first.');
            return false;
        }
        if (!preserveRedo) {
            clearRedo();
        }
        action.expectCut = hasText;
        action.expectedIndex = hasText ? chat.length : -1;
        action.mesid = hasText ? -1 : last;
        // A pending beat under the last block steers a plain Continue; it is a direction, never a user bubble.
        if (!direction && !hasText) {
            const beat = pendingBeatAt(getStoryMeta().beats, last);
            if (beat) {
                direction = beatDirection(beat);
                action.direction = direction;
                action.beatId = beat.id;
            }
        }
        if (direction) {
            setDirection(direction);
        } else {
            clearDirection();
        }
        if (!hasText) {
            action.message = chat[last];
            action.before = structuredClone(action.message);
            pushMessageCut(action.message);
        }
        started = true;
        hooks.beforeGeneration?.();
        const options = {
            suppressAutoContinue: true,
            suppressUserMessage: Boolean(target),
            maxOutputTokens: getSettings().maxTokens,
        };
        // Only the saved-passage job can read a connection bound to this role, so ask for that job explicitly.
        const route = continuationRoute(Boolean(action.beatId));
        if (route.connectionProfileId && !target) {
            Object.assign(options, route, { skipNativeRoleplay: false });
        }
        // The role's temperature rides on this request only (browser and saved-passage paths); presets stay untouched.
        const requestTemperature = normalizeTemperature(temperature) ?? route.temperature ?? null;
        if (requestTemperature !== null) options.temperature = requestTemperature;
        else delete options.temperature;
        const requestKind = kind || (action.beatId ? 'beat' : 'continue');
        const requestInfo = {
            kind: requestKind,
            role: action.beatId ? ROLE_BEATS : ROLE_CONTINUATION,
            connectionProfileId: options.connectionProfileId ?? null,
            presetName: options.presetName ?? null,
            temperature: requestTemperature,
            direction: action.direction || '',
            chatKey: action.key,
            startedAt,
        };
        await prepareRequest({ ...requestInfo, guided: Boolean(guided) });
        emitStudioRequest({ ...requestInfo, phase: 'start' });
        action.requestInfo = requestInfo;
        const outcome = await context.generate('continue', options);
        if (outcome?.native) {
            action.native = true;
            await finalizeNative(action, outcome);
        }
    } catch (error) {
        if (error?.name !== 'AbortError') {
            action.error = error;
            console.error('[Story Mode] continue failed', error);
        }
    } finally {
        if (started && !action.native) {
            await finalize(action);
        } else if (inflight === action) {
            inflight = null;
        }
        if (action.requestInfo) {
            emitStudioRequest({
                ...action.requestInfo,
                phase: 'end',
                success: action.success,
                error: action.error ? String(action.error?.message ?? action.error) : '',
                mesId: action.mesid,
                elapsedMs: Date.now() - startedAt,
            });
        }
    }
    return action.success;
}

/**
 * The durable server path. The passage is already saved: the server proved where it
 * joined the block it continued and reloaded the chat, so the cut comes from the
 * saved result instead of a local guess. Only Story Mode's own undo bookkeeping is
 * left to record, and it is written after the durable passage, never before it.
 */
async function finalizeNative(action, outcome) {
    mutating++;
    try {
        const { context } = action;
        const cut = Number(outcome?.result?.named?.cut);
        action.chat = context.chat;
        const message = action.chat[action.mesid];
        if (!message) {
            action.error = new Error('The saved passage is no longer in this chat.');
            return;
        }
        if (action.recovery) action.recovery.finalized = true;
        if (!Number.isSafeInteger(cut) || cut <= 0 || cut > String(message.mes ?? '').length) {
            action.error = new Error('The saved passage did not report where it was added.');
            return;
        }
        const prefix = String(action.before?.mes ?? '');
        if (prefix && !String(message.mes ?? '').startsWith(prefix)) {
            action.error = new Error('The saved passage does not continue the block it answered.');
        }
        if (!action.error) {
            recordContinuationReasoning(message, {
                cut,
                prevReasoning: action.before?.extra?.reasoning,
                prevDuration: action.before?.extra?.reasoning_duration,
            });
            setCuts(message, [...getCuts(action.before ?? {}).filter(entry => entry < cut), cut]);
            syncSwipe(message);
            const state = {
                cut, revision: textRevision(String(message.mes).slice(0, cut)), message: metadataUndo(action.before, message),
                swipeId: message.swipe_id ?? null,
                swipe: metadataUndo(action.before?.swipes?.[action.before?.swipe_id], message.swipe_info?.[message.swipe_id]),
                hadSwipes: Array.isArray(action.before?.swipes), hadSwipeInfo: Array.isArray(action.before?.swipe_info),
            };
            storyExtra(message).continuations = [...(action.before?.extra?.[EXTRA_KEY]?.continuations ?? []), state];
            syncSwipe(message);
        }
        const recovery = Object.assign(action.recovery ?? {}, {
            kind: 'snapshot', chat: action.chat, chatKey: action.key, index: action.mesid,
            message, before: action.rollback ?? action.before, after: structuredClone(message),
        });
        const stack = redoStack(action.key);
        if (!stack.includes(recovery)) stack.push(recovery);
        try {
            await saveChat(action);
            action.success = !action.error;
            dropRecovery(recovery);
        } catch (error) {
            action.error = error;
            retainRecovery(recovery, structuredClone(message));
        }
        await renderMessage(action, action.mesid, message);
    } catch (error) {
        action.error = error;
    } finally {
        mutating--;
        if (inflight === action) {
            inflight = null;
            if (action.success && chatIdentity(ctx()) === action.key) clearDirection();
        }
        if (chatIdentity(ctx()) === action.key && !action.success) {
            toast(action.error ? 'error' : 'info', action.error
                ? 'Story Mode could not complete the change. Check the story before trying again.'
                : 'No passage was added. Your direction is unchanged.');
        }
        hooks.afterGeneration?.(action);
    }
}

export function continueStory(options) {
    return locked(() => continueUnlocked(options));
}

// ---------------------------------------------------------------- retry / undo / redo

const redoByChat = new Map();

function redoStack(key = chatIdentity()) {
    if (!redoByChat.has(key)) {
        redoByChat.set(key, []);
    }
    return redoByChat.get(key);
}

export function clearRedo({ discardFailures = false } = {}) {
    for (const [key, stack] of redoByChat) {
        const retained = discardFailures ? [] : stack.filter(entry => entry.failed);
        if (retained.length) redoByChat.set(key, retained);
        else redoByChat.delete(key);
    }
}

function retainRecovery(entry, attempted = entry.before) {
    entry.failed = true;
    entry.attempted ??= structuredClone(attempted);
    const stack = redoStack(entry.chatKey);
    if (!stack.includes(entry)) stack.push(entry);
}

function dropRecovery(entry) {
    const stack = redoByChat.get(entry.chatKey);
    const index = stack?.indexOf(entry) ?? -1;
    if (index >= 0) stack.splice(index, 1);
}

function recoveryBase(entry, message) {
    return [entry.before, entry.attempted, entry.after].find(snapshot => snapshot && (sameMessage(message, snapshot)
        || (entry.failed && message && ['mes', 'is_user', 'is_system', 'swipe_id'].every(key => message[key] === snapshot[key]))));
}

export function canRedo() {
    return redoStack().length > 0;
}

export function canUndo() {
    return canRevertBlock(messageAt(lastIndex()));
}

function redoMatches(entry, chat, key) {
    if (!entry || (!entry.failed && entry.chat !== chat) || entry.chatKey !== key) {
        return false;
    }
    if (entry.kind === 'snapshot') {
        return (entry.failed || entry.index === chat.length - 1) && Boolean(recoveryBase(entry, chat[entry.index]));
    }
    if (entry.kind === 'message') {
        const previous = chat.at(-1);
        return entry.previous === null
            ? chat.length === 0
            : chat.length === entry.index
                && String(previous?.mes ?? '') === entry.previous.text
                && Boolean(previous?.is_user) === entry.previous.isUser
                && Boolean(previous?.is_system) === entry.previous.isSystem;
    }
    return false;
}

export function clearRedoIfDiverged() {
    if (mutating) return false;
    const context = ctx();
    const key = chatIdentity(context);
    const stack = redoByChat.get(key);
    if (stack?.length && !redoMatches(stack.at(-1), context.chat, key)) {
        const retained = stack.filter(entry => entry.failed);
        if (retained.length) redoByChat.set(key, retained);
        else redoByChat.delete(key);
        return true;
    }
    return false;
}

async function truncateLastContinuation(action) {
    const { chat } = action;
    const index = chat.length - 1;
    const message = chat[index];
    if (!message) {
        return null;
    }
    const cuts = getCuts(message);
    if (!cuts.length) {
        return null;
    }
    const cut = cuts.pop();
    const text = String(message.mes ?? '');
    if (cut >= text.length) {
        return null;
    }
    const after = structuredClone(message);
    const history = message.extra?.[EXTRA_KEY]?.continuations ?? [];
    if (!Array.isArray(history)) throw new Error('The saved continuation history is damaged.');
    const recorded = history.at(-1);
    let before;
    if (history.length) {
        if (recorded?.cut !== cut || recorded.revision !== textRevision(text.slice(0, cut))
            || !Array.isArray(recorded.message?.fields) || !Array.isArray(recorded.swipe?.fields)) {
            throw new Error('The saved continuation no longer matches the original text.');
        }
        before = structuredClone(message);
        before.mes = text.slice(0, cut);
        restoreMetadata(before, recorded.message);
        if (recorded.swipeId !== null) {
            if (before.swipes) before.swipes[recorded.swipeId] = before.mes;
            const info = before.swipe_info?.[recorded.swipeId];
            if (info) restoreMetadata(info, recorded.swipe);
        }
        if (!recorded.hadSwipes && before.swipes?.length === 1) delete before.swipes;
        if (!recorded.hadSwipeInfo && before.swipe_info?.length === 1) delete before.swipe_info;
    } else {
        // Shipped cuts lack snapshots. Their revision validates the text; recover available reasoning only.
        before = structuredClone(message);
        before.mes = text.slice(0, cut);
        const reasonings = before.extra?.[EXTRA_KEY]?.reasonings;
        const kept = Array.isArray(reasonings) ? reasonings.filter(reasoning => reasoning.cut < cut) : [];
        if (Array.isArray(reasonings)) {
            storyExtra(before).reasonings = kept;
        }
        if (kept.length) {
            before.extra.reasoning = kept.at(-1).text;
            before.extra.reasoning_duration = kept.at(-1).duration;
        } else {
            delete before.extra.reasoning;
            delete before.extra.reasoning_duration;
        }
        delete before.extra.reasoning_signature;
        delete before.extra.reasoning_tokens;
        setCuts(before, cuts);
        syncSwipe(before);
    }
    const entry = { kind: 'snapshot', chat, chatKey: action.key, index, message, before, after };
    redoStack(action.key).push(entry);
    mutating++;
    try {
        restoreMessage(message, before);
        await saveChat(action);
    } catch (error) {
        retainRecovery(entry, before);
        if (chat[index] === message) {
            restoreMessage(message, after, before);
            await saveRollback(action);
        }
        throw error;
    } finally {
        try { await renderMessage(action, index, message); } finally { mutating--; }
    }
    return entry;
}

export function undo() {
    return locked(async () => {
        if (isInflight()) {
            return false;
        }
        const action = captureChat();
        if (!await finishOpenEdit() || !isCurrentChat(action) || hostSwiping()) {
            return false;
        }
        const { context, chat } = action;
        const index = chat.length - 1;
        const message = chat[index];
        if (!message) {
            return false;
        }
        if (getCuts(message).length) {
            const removed = await truncateLastContinuation(action);
            return Boolean(removed);
        }
        if (hasCutMetadata(message)) {
            toast('info', 'This block changed since its continuation was recorded, so it cannot be undone safely.');
            return false;
        }
        if (!message.is_user && !message.is_system) {
            const copy = structuredClone(message);
            const previous = index > 0 ? {
                text: String(chat[index - 1]?.mes ?? ''),
                isUser: Boolean(chat[index - 1]?.is_user),
                isSystem: Boolean(chat[index - 1]?.is_system),
            } : null;
            const entry = { kind: 'message', chat, chatKey: action.key, index, previous, message: copy };
            redoStack(action.key).push(entry);
            mutating++;
            try {
                await context.deleteLastMessage();
                await saveChat(action, { allowShrink: true });
            } catch (error) {
                retainRecovery(entry);
                if (redoMatches(entry, chat, action.key)) {
                    chat.push(message);
                    Object.assign(entry, { kind: 'snapshot', message, before: copy, after: copy });
                    await saveRollback(action);
                    if (isCurrentChat(action)) context.addOneMessage(message);
                }
                throw error;
            } finally {
                mutating--;
                if (isCurrentChat(action)) context.swipe?.refresh?.();
            }
            return true;
        }
        toast('info', 'Nothing to undo: the last block is yours. Tap it to edit.');
        return false;
    });
}

export function redo() {
    return locked(async () => {
        if (isInflight()) {
            return false;
        }
        const action = captureChat();
        if (!await finishOpenEdit() || !isCurrentChat(action) || hostSwiping()) {
            return false;
        }
        const { context, chat } = action;
        const stack = redoStack(action.key);
        const entry = stack.at(-1);
        if (!entry) {
            return false;
        }
        if (!redoMatches(entry, chat, action.key)) {
            toast('info', 'The story changed since the undo, so there is nothing safe to put back.');
            return false;
        }
        mutating++;
        let before;
        let attempted;
        try {
            if (entry.kind === 'snapshot') {
                entry.message = chat[entry.index];
                before = structuredClone(entry.message);
                restoreMessage(entry.message, entry.after, recoveryBase(entry, entry.message));
            } else {
                chat.push(entry.message);
            }
            attempted = structuredClone(entry.message);
            await saveChat(action);
            dropRecovery(entry);
            if (entry.kind === 'message' && isCurrentChat(action)) context.addOneMessage(entry.message);
            return true;
        } catch (error) {
            retainRecovery(entry, attempted);
            if (entry.kind === 'snapshot' && chat[entry.index] === entry.message) {
                restoreMessage(entry.message, before, attempted);
                await saveRollback(action);
            } else if (entry.kind === 'message' && chat[entry.index] === entry.message) {
                if (chat.length === entry.index + 1 && sameMessage(entry.message, attempted)) {
                    chat.pop();
                    await saveRollback(action, { allowShrink: true });
                } else {
                    const preserved = structuredClone(entry.message);
                    Object.assign(entry, { kind: 'snapshot', before: preserved, after: preserved });
                }
            }
            throw error;
        } finally {
            try { await renderMessage(action, entry.index, entry.message); } finally { mutating--; }
        }
    });
}

export function retry() {
    return locked(async () => {
        if (isInflight()) {
            return false;
        }
        const action = captureChat();
        if (!await finishOpenEdit() || !isCurrentChat(action) || hostSwiping()) {
            return false;
        }
        const { context, chat } = action;
        const index = chat.length - 1;
        const message = chat[index];
        if (!message) {
            return false;
        }
        if (context.generationSupportsRequestControls !== true) return false;
        if (getCuts(message).length) {
            const removed = await truncateLastContinuation(action);
            if (!removed) return false;
            const result = isCurrentChat(action) && await continueUnlocked({ preserveRedo: true, target: removed });
            if (result) {
                clearRedo();
            } else if (!removed.finalized && chat[index] === message && sameMessage(message, removed.before)) {
                mutating++;
                try {
                    restoreMessage(message, removed.after);
                    removed.before = structuredClone(removed.after);
                    await saveChat(action);
                    dropRecovery(removed);
                } catch (error) {
                    retainRecovery(removed);
                    throw error;
                } finally {
                    try { await renderMessage(action, index, message); } finally { mutating--; }
                }
            }
            return result;
        }
        if (hasCutMetadata(message)) {
            toast('info', 'This block changed since its continuation was recorded, so it cannot be retried safely.');
            return false;
        }
        if (!message.is_user && !message.is_system) {
            if (context.swipe?.isAllowed?.() === false) {
                toast('info', 'Swipes are off or a generation is still running.');
                return false;
            }
            if (typeof context.swipe?.to !== 'function') return false;
            Object.assign(action, { message, mesid: index, before: structuredClone(message), direction: '', swipe: true, success: false });
            inflight = action;
            mutating++;
            try {
                hooks.beforeGeneration?.();
                await context.swipe.to(null, 'right', {
                    source: 'story-mode', message, forceSwipeId: message.swipes?.length ?? 1,
                    generationOptions: { suppressAutoContinue: true, suppressUserMessage: true, maxOutputTokens: getSettings().maxTokens },
                });
            } catch (error) {
                if (error?.name !== 'AbortError') action.error = error;
            } finally {
                try { await finalize(action); } finally { mutating--; }
            }
            if (action.success) clearRedo();
            return action.success;
        }
        toast('info', 'Nothing to retry yet: the last block is yours.');
        return false;
    });
}

// ---------------------------------------------------------------- in-chat agents gate

let agentStore = null;
let agentStoreLoad = null;

export function loadAgentStore() {
    agentStoreLoad ??= import('/scripts/extensions/in-chat-agents/agent-store.js')
        .then((mod) => {
            agentStore = ['getAgents', 'getEnabledAgents', 'setRuntimeAgentFilter', 'isAgentRuntimeAllowed'].every(key => typeof mod?.[key] === 'function') ? mod : null;
            return agentStore;
        })
        .catch(() => {
            agentStore = null;
            return null;
        });
    return agentStoreLoad;
}

/** Every agent the user has, for the settings list; null when In-Chat Agents is not available. */
export function listAgents(store = agentStore) {
    if (!store) {
        return null;
    }
    return store.getAgents().map((agent) => ({
        id: String(agent.id ?? ''),
        name: String(agent.name ?? '').trim() || 'Unnamed agent',
        enabled: typeof store.isAgentEnabledForCurrentScope === 'function' ? Boolean(store.isAgentEnabledForCurrentScope(agent)) : Boolean(agent.enabled),
        paused: !storyAgentAllowed(agent),
    })).filter((agent) => agent.id);
}

function storyAgentAllowed(agent) {
    const settings = getSettings();
    return !settings.agentGate || !isEnabled() || settings.allowedAgents.includes(String(agent.id));
}

/** Runtime-only: the predicate reads current settings even for queued or timer-driven calls. */
export function applyAgentGate(store = agentStore) {
    if (!store) {
        return [];
    }
    store.setRuntimeAgentFilter(SETTINGS_KEY, storyAgentAllowed);
    return listAgents(store).filter(agent => agent.enabled && agent.paused).map(agent => agent.id);
}

/** Removes only our runtime restriction, leaving all stored choices untouched. */
export function releaseAgentGate(store = agentStore) {
    store?.setRuntimeAgentFilter(SETTINGS_KEY, null);
}

// ---------------------------------------------------------------- saved-connection routing

/** The saved connection a continuation uses: Scene Beats when a beat steers it, otherwise Prose Continuation. */
export function continuationRoute(beatSteered = false) {
    return resolveRoleRoute(getSettings(), beatSteered ? ROLE_BEATS : ROLE_CONTINUATION);
}

/** The saved connection bound to a request role, or {} when the role follows the active connection. */
export function getRoleBinding(role) {
    return resolveRoleRoute(getSettings(), role);
}

/** A Workshop assistant's route: its own saved connection, else Workshop Brainstorming's, else the active one. */
export function getWorkshopRoute(assistant) {
    return resolveWorkshopRoute(getSettings(), assistant);
}

/** `{ temperature }` for Connection Manager's request body, or {} when the role inherits the preset's value. */
export function temperaturePayload(temperature) {
    const value = normalizeTemperature(temperature);
    return value === null ? {} : { temperature: value };
}

async function connectionService() {
    let service = ctx().ConnectionManagerRequestService ?? null;
    if (!service) {
        try {
            service = (await import('../../../shared.js')).ConnectionManagerRequestService ?? null;
        } catch {
            service = null;
        }
    }
    return service;
}

function replyText(raw) {
    return typeof raw === 'string' ? raw : String(raw?.content ?? raw?.text ?? raw?.message?.content ?? '');
}

const ROLE_LABELS = Object.freeze({
    prewriter: 'Prewriter',
    librarian: 'Librarian',
    beats: 'Scene Beats',
    selection: 'Selection Tools',
    workshop: 'Workshop Brainstorming',
    continuation: 'Prose Continuation',
});

/**
 * One Studio side request (prewriter brief, clarifying questions, directions, summaries) for `role`.
 * A role bound to a saved connection goes through Connection Manager with its preset and, when set,
 * its temperature in the request body; otherwise it runs in-process on the active connection.
 * Either way the reply keeps the thinking budget and stops on `signal`. Resolves to the reply text.
 */
export async function runRoleRequest(role, { systemPrompt = '', prompt = '', responseLength = 400, signal, kind = role, temperature = null, assistant = '' } = {}) {
    if (busy || isInflight() || hostGenerating() || hostSwiping() || transformRequest) {
        throw new Error('Wait for the current reply to finish, then try again.');
    }
    signal?.throwIfAborted();
    const route = role === ROLE_WORKSHOP && assistant ? resolveWorkshopRoute(getSettings(), assistant) : resolveRoleRoute(getSettings(), role);
    const requestTemperature = normalizeTemperature(temperature) ?? route.temperature ?? null;
    const request = {};
    transformRequest = request;
    const release = () => {
        if (transformRequest === request) {
            transformRequest = null;
            refreshBusy();
        }
    };
    signal?.addEventListener('abort', release, { once: true });
    refreshBusy();
    const startedAt = Date.now();
    const info = {
        kind,
        role,
        connectionProfileId: route.connectionProfileId ?? null,
        presetName: route.presetName ?? null,
        temperature: requestTemperature,
        prompt: `${systemPrompt}\n\n${prompt}`.trim(),
        chatKey: chatIdentity(),
        startedAt,
    };
    emitStudioRequest({ ...info, phase: 'start' });
    let text = '';
    let failure = null;
    try {
        let routed = null;
        if (route.connectionProfileId) {
            const service = await connectionService();
            if (service) {
                try {
                    routed = await service.sendRequest(
                        route.connectionProfileId,
                        [{ role: 'system', content: systemPrompt }, { role: 'user', content: prompt }],
                        responseLength,
                        { signal, extractData: true, includePreset: true, presetName: route.presetName },
                        temperaturePayload(requestTemperature),
                    );
                } catch (error) {
                    if (/^Profile not found/u.test(String(error?.message ?? ''))) {
                        throw new Error(`The saved connection for ${ROLE_LABELS[role] ?? 'this role'} no longer exists. Pick another in Role Routing.`);
                    }
                    if (error?.message !== 'Connection Manager is not available') throw error;
                }
            }
        }
        if (routed !== null) {
            text = replyText(routed);
        } else {
            const context = ctx();
            text = replyText(await context.generateRaw({ systemPrompt, prompt, responseLength, signal, preserveReasoningBudget: true, temperature: requestTemperature ?? null }));
        }
        signal?.throwIfAborted();
        return text;
    } catch (error) {
        failure = error;
        throw error;
    } finally {
        signal?.removeEventListener('abort', release);
        release();
        emitStudioRequest({
            ...info,
            phase: 'end',
            success: !failure,
            error: failure ? String(failure?.message ?? failure) : '',
            reply: text,
            elapsedMs: Date.now() - startedAt,
        });
    }
}

// ---------------------------------------------------------------- selection transforms

export async function runTransform({ kind, instruction = '', tone = '', value, start, end, signal }) {
    // The UI owns transformBusy across its dialog and request. Do not reject that reservation.
    if (busy || isInflight() || hostGenerating() || hostSwiping() || transformRequest) return '';
    signal?.throwIfAborted();
    const context = ctx();
    const window = contextWindow(value, start, end);
    if (!window.selection.trim()) {
        return '';
    }
    const request = {};
    transformRequest = request;
    const release = () => {
        if (transformRequest === request) {
            transformRequest = null;
            refreshBusy();
        }
    };
    signal?.addEventListener('abort', release, { once: true });
    refreshBusy();
    try {
        const { systemPrompt, prompt, responseLength } = buildTransformPrompt(kind, { ...window, instruction, tone });
        const raw = getSettings().transformsUseFullContext
            ? await context.generateQuietPrompt({ quietPrompt: `${systemPrompt}\n\n${prompt}`, skipWIAN: true, responseLength, signal, preserveReasoningBudget: true })
            : await context.generateRaw({ systemPrompt, prompt, responseLength, signal, preserveReasoningBudget: true });
        signal?.throwIfAborted();
        const result = cleanTransformResult(raw, window.selection);
        if (!result) return '';
        const leading = window.selection.match(/^\s*/u)?.[0] ?? '';
        const trailing = window.selection.match(/\s*$/u)?.[0] ?? '';
        return `${leading}${result}${trailing}`;
    } finally {
        signal?.removeEventListener('abort', release);
        release();
    }
}

/**
 * Rewrites a selected passage. When the Selection Tools role names a saved connection the request
 * goes through Connection Manager, which reads that profile and preset without changing the active
 * ones. Otherwise it runs in-process like the editor's rewrite row. Either way the reply keeps the
 * writer's thinking budget and stops on `signal`.
 * Returns the replacement passage, or '' when the request could not run or was stopped.
 */
export async function transformSelection(options) {
    const route = resolveRoleRoute(getSettings(), ROLE_SELECTION);
    if (route.connectionProfileId) {
        const routed = await runRoutedTransform(options, route);
        if (routed !== null) return routed;
    }
    return runTransform(options);
}

/**
 * The Connection Manager path. Resolves to null, so the caller uses the in-process path, only when
 * Connection Manager cannot run the request at all (not installed, disabled). A failed request throws.
 */
async function runRoutedTransform({ kind, instruction = '', tone = '', value, start, end, signal }, route) {
    if (busy || isInflight() || hostGenerating() || hostSwiping() || transformRequest) return null;
    signal?.throwIfAborted();
    const window = contextWindow(value, start, end);
    if (!window.selection.trim()) return '';
    const service = await connectionService();
    if (!service) {
        console.warn('[Story Mode] Connection Manager is unavailable; the selection rewrite used the active connection.');
        return null;
    }
    const request = {};
    transformRequest = request;
    const release = () => {
        if (transformRequest === request) {
            transformRequest = null;
            refreshBusy();
        }
    };
    signal?.addEventListener('abort', release, { once: true });
    refreshBusy();
    try {
        const { systemPrompt, prompt, responseLength } = buildTransformPrompt(kind, { ...window, instruction, tone });
        let raw;
        const startedAt = Date.now();
        const info = {
            kind: 'selection', role: ROLE_SELECTION, connectionProfileId: route.connectionProfileId, presetName: route.presetName ?? null,
            temperature: route.temperature ?? null, prompt: `${systemPrompt}\n\n${prompt}`, chatKey: chatIdentity(), startedAt,
        };
        emitStudioRequest({ ...info, phase: 'start' });
        try {
            // The role's temperature rides in the request body only; the saved preset keeps its own.
            raw = await service.sendRequest(
                route.connectionProfileId,
                [{ role: 'system', content: systemPrompt }, { role: 'user', content: prompt }],
                responseLength,
                { signal, extractData: true, includePreset: true, presetName: route.presetName },
                temperaturePayload(route.temperature),
            );
            emitStudioRequest({ ...info, phase: 'end', success: true, reply: replyText(raw), elapsedMs: Date.now() - startedAt });
        } catch (error) {
            emitStudioRequest({ ...info, phase: 'end', success: false, error: String(error?.message ?? error), elapsedMs: Date.now() - startedAt });
            if (error?.message === 'Connection Manager is not available') {
                console.warn('[Story Mode] Connection Manager is off; the selection rewrite used the active connection.');
                return null;
            }
            if (/^Profile not found/u.test(String(error?.message ?? ''))) {
                throw new Error('The saved connection for Selection Tools no longer exists. Pick another in Role Routing.');
            }
            throw error;
        }
        signal?.throwIfAborted();
        const result = cleanTransformResult(replyText(raw), window.selection);
        if (!result) return '';
        const leading = window.selection.match(/^\s*/u)?.[0] ?? '';
        const trailing = window.selection.match(/\s*$/u)?.[0] ?? '';
        return `${leading}${result}${trailing}`;
    } finally {
        signal?.removeEventListener('abort', release);
        release();
    }
}

// ---------------------------------------------------------------- selection edits

/** Chat identity -> the selection edits still open to undo, oldest first. Holds ranges only, never prose from other blocks. */
const selectionHistory = new Map();
const SELECTION_HISTORY_LIMIT = 40;

function rememberSelectionChange(key, change) {
    const stack = selectionHistory.get(key) ?? [];
    stack.push(change);
    while (stack.length > SELECTION_HISTORY_LIMIT) stack.shift();
    selectionHistory.set(key, stack);
}

/** Forgets the undoable selection edits of a chat (it changed by hand, or closed). */
export function clearSelectionHistory(key = chatIdentity()) {
    selectionHistory.delete(key);
}

export function canUndoSelectionEdit() {
    return (selectionHistory.get(chatIdentity())?.length ?? 0) > 0;
}

function clampRange(text, start, end) {
    const length = text.length;
    const from = Math.min(length, Math.max(0, Math.trunc(Number(start) || 0)));
    const to = Math.min(length, Math.max(from, Math.trunc(Number(end) || 0)));
    return { from, to };
}

async function applySelectionEditUnlocked({ index, start, end, replacement, expected, record = true }) {
    if (!await finishOpenEdit()) return null;
    const action = { ...captureChat() };
    const message = action.chat[Number(index)];
    if (!message) return null;
    const before = String(message.mes ?? '');
    const text = String(replacement ?? '');
    const { from, to } = clampRange(before, start, end);
    if (to === from && text === '') return null;
    const removed = before.slice(from, to);
    // The passage changed after the selection was read: its range no longer holds the same words.
    if (typeof expected === 'string' && removed !== expected) return null;
    const after = `${before.slice(0, from)}${text}${before.slice(to)}`;
    if (after === before) return null;
    const rollback = structuredClone(message);
    // Cuts are read against the text they were recorded for, then moved past the edit.
    const cuts = getCuts(message);
    message.mes = after;
    if (cuts.length) {
        setCuts(message, adjustCuts(cuts, from, to, text.length) ?? []);
    }
    syncSwipe(message);
    const attempted = structuredClone(message);
    try {
        await saveChat(action);
    } catch (error) {
        // An unsaved replacement would look kept until the next reload, so the passage goes back.
        if (action.chat[Number(index)] === message) {
            restoreMessage(message, rollback, attempted);
            await saveRollback(action);
        }
        throw error;
    } finally {
        await renderMessage(action, Number(index), message);
    }
    const change = { key: action.key, index: Number(index), start: from, end: from + text.length, removed, inserted: text };
    if (record) rememberSelectionChange(action.key, change);
    return change;
}

/**
 * Replaces a range of a stored block with new text and saves the chat. A continuation's cut after
 * the edit moves with the text; one inside the edited range is dropped, as after any manual edit.
 * With `expected`, nothing is applied unless the range still holds that text.
 * Resolves to the applied change, or null when nothing was applied.
 */
export async function applySelectionEdit({ index, start, end, replacement, expected }) {
    return locked(() => applySelectionEditUnlocked({ index, start, end, replacement, expected }));
}

/**
 * Applies range edits `{ index, from, to, text, removed }` in order, each against its block as the
 * earlier edits left it, and saves the chat once. Every range is checked before anything changes,
 * so a stale plan applies nothing. Resolves to the recorded changes, or null.
 */
async function applyBlockEditsUnlocked(edits) {
    if (!Array.isArray(edits) || edits.length === 0) return null;
    if (!await finishOpenEdit()) return null;
    const action = { ...captureChat() };
    const drafts = new Map();
    const changes = [];
    for (const edit of edits) {
        const index = Number(edit.index);
        const message = action.chat[index];
        if (!message) return null;
        const before = drafts.get(index) ?? String(message.mes ?? '');
        const { from, to } = clampRange(before, edit.from, edit.to);
        const text = String(edit.text ?? '');
        if (before.slice(from, to) !== String(edit.removed ?? '')) return null;
        drafts.set(index, `${before.slice(0, from)}${text}${before.slice(to)}`);
        changes.push({ key: action.key, index, start: from, end: from + text.length, removed: before.slice(from, to), inserted: text, from, to });
    }
    const touched = [...drafts.keys()].map((index) => {
        const message = action.chat[index];
        return { index, message, rollback: structuredClone(message), cuts: getCuts(message) };
    });
    for (const entry of touched) {
        let cuts = entry.cuts;
        for (const change of changes) {
            if (change.index !== entry.index || !cuts.length) continue;
            cuts = adjustCuts(cuts, change.from, change.to, change.inserted.length) ?? [];
        }
        entry.message.mes = drafts.get(entry.index);
        if (entry.cuts.length) setCuts(entry.message, cuts);
        syncSwipe(entry.message);
        entry.attempted = structuredClone(entry.message);
    }
    try {
        await saveChat(action);
    } catch (error) {
        let restored = false;
        for (const entry of touched) {
            if (action.chat[entry.index] !== entry.message) continue;
            restoreMessage(entry.message, entry.rollback, entry.attempted);
            restored = true;
        }
        if (restored) await saveRollback(action);
        throw error;
    } finally {
        for (const entry of touched) await renderMessage(action, entry.index, entry.message);
    }
    return changes.map(({ from, to, ...change }) => change);
}

/**
 * Applies Workshop revisions written against the continuous manuscript to the blocks that hold
 * the text, in one save. Nothing changes unless every revision still matches. The edits join the
 * selection Undo as one step. Resolves to `{ applied, results }`, or false while the story is busy.
 */
export async function applyManuscriptRevisions(revisions) {
    return locked(async () => {
        if (!await finishOpenEdit()) return { applied: 0, results: [] };
        const plan = planManuscriptRevisions(captureChat().chat, revisions);
        if (plan.edits.length === 0 || plan.results.some((result) => !result.applied)) {
            return { applied: 0, results: plan.results };
        }
        const changes = await applyBlockEditsUnlocked(plan.edits);
        if (!changes) return { applied: 0, results: plan.results };
        rememberSelectionChange(changes[0].key, { key: changes[0].key, group: changes });
        return { applied: changes.length, results: plan.results };
    });
}

/** Reverts a grouped change (newest edit first) in one save. */
async function undoGroupedChange(change) {
    const reverse = [...change.group].reverse().map((edit) => ({
        index: edit.index, from: edit.start, to: edit.end, text: edit.removed, removed: edit.inserted,
    }));
    return applyBlockEditsUnlocked(reverse);
}

/** Reverts the newest selection edit of this chat. Resolves to the reverted change, or null. */
export async function undoSelectionEdit() {
    return locked(async () => {
        const key = chatIdentity();
        const stack = selectionHistory.get(key) ?? [];
        while (stack.length > 0) {
            const change = stack.pop();
            if (Array.isArray(change.group)) {
                let reverted;
                try {
                    reverted = await undoGroupedChange(change);
                } catch (error) {
                    stack.push(change);
                    throw error;
                }
                if (reverted) return change;
                // A later hand edit moved the text: the older edits of this chat cannot be placed safely.
                stack.length = 0;
                break;
            }
            const message = messageAt(change.index);
            // A later hand edit moved the text: the older edits of this chat cannot be placed safely.
            if (!message || String(message.mes ?? '').slice(change.start, change.end) !== change.inserted) {
                stack.length = 0;
                break;
            }
            let reverted;
            try {
                reverted = await applySelectionEditUnlocked({
                    index: change.index, start: change.start, end: change.end, replacement: change.removed, expected: change.inserted, record: false,
                });
            } catch (error) {
                // The rewrite is still in place, so the same undo stays available.
                stack.push(change);
                throw error;
            }
            if (reverted) return change;
        }
        return null;
    });
}

// ---------------------------------------------------------------- slash command

let commandsRegistered = false;

export function registerCommands({ onToggle }) {
    if (commandsRegistered) {
        return true;
    }
    const context = ctx();
    const { SlashCommandParser, SlashCommand, SlashCommandArgument, ARGUMENT_TYPE } = context;
    if (!SlashCommandParser || !SlashCommand || !SlashCommandArgument) {
        return false;
    }
    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'story',
        callback: (_named, unnamed) => onToggle(String(unnamed ?? '')),
        returns: 'on or off',
        unnamedArgumentList: [
            SlashCommandArgument.fromProps({
                description: 'on, off or toggle',
                typeList: [ARGUMENT_TYPE?.STRING ?? 'string'],
                isRequired: false,
                enumList: ['on', 'off', 'toggle'],
            }),
        ],
        helpString: 'Turns Story Mode on or off for the current chat. With no argument it toggles.',
    }));
    commandsRegistered = true;
    return true;
}

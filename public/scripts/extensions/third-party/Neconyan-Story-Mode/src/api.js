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
    buildDirection,
    buildManuscript,
    buildRules,
    escapeMacros,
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
import { assertCurrentSource, captureSource, sourceIsCurrent } from './state-contract.js';
import { registerStoryCommand } from './shell.js';
import { confirmedRoleplayChat } from '../../../../roleplay-save-chain.js';
import { rewriteControlEvidence } from '../../../../story-rewrite-evidence.js';
import { canGroupMemberSee, readGroupSceneRules } from '../../../../group-chat-visibility.js';
import { requestState, systemPromptFor } from './prompt-blocks.js';
import { normalizeOutline } from './binder.js';
import { beatDirection, normalizeBeats, pendingBeatAt } from './beats.js';
import { activeConnection, askConsent, findConsent, normalizeConsents, sameUse, withConsent, withoutConsent } from './consent.js';
import {
    ROLE_BEATS,
    ROLE_CONTINUATION,
    ROLE_SELECTION,
    ROLE_WORKSHOP,
    assertRoleRoute,
    captureRoleRoute,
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
        : context.standaloneStory?.title ?? context.name2;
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
    // Older versions also saved `false` on every mode switch, so a deliberate choice carries its own mark.
    if (enabled) delete next.optedOut;
    else next.optedOut = true;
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

/** The most a story's own rules may hold, in characters. */
export const MAX_STORY_RULES = 16000;

/** Studio keys a module may keep in this chat's metadata. Each module normalises and caps its own value. */
const STUDIO_META_KEYS = Object.freeze(['prewriter', 'contextBudget', 'summaries', 'promptConfig', 'connectionConsent', 'cast', 'storyRules']);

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
            throw new Error('The Meownuscript notes could not be saved.');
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

// ---------------------------------------------------------------- which connection may be used

/** Whether the open story belongs to no character and no group. */
export function isBlankStory() {
    return Boolean(ctx().standaloneStory);
}

/** Why a role's saved connection cannot run here, or '' when it can. */
function routeProblem(context, role, route, side = false) {
    if (!route.connectionProfileId) return '';
    // Only a card story has the saved-passage job that reads a connection bound to prose.
    if (!side && context.standaloneStory && (role === ROLE_CONTINUATION || role === ROLE_BEATS)) return 'blank';
    try {
        assertRoleRoute(context, route);
        return '';
    } catch {
        return 'missing';
    }
}

function agreedTo(context, role, route) {
    const use = activeConnection(context);
    return Boolean(use && findConsent(getStudioMeta('connectionConsent'), { role, saved: route.connectionProfileId ?? null, use }));
}

function followActive(route) {
    return route.temperature === undefined ? {} : { temperature: route.temperature };
}

/**
 * A route the writer agreed to replace follows the active connection; every other route stays as saved.
 * `side` marks a request that carries its own prompt, which a blank story can send on any saved connection.
 */
export function effectiveRoute(role, route, { side = false } = {}) {
    const context = ctx();
    if (!routeProblem(context, role, route, side) || !agreedTo(context, role, route)) return route;
    return followActive(route);
}

/** The route a control should judge itself by: one that needs a question first counts as following the active connection. */
function askableRoute(role) {
    const context = ctx();
    const route = resolveRoleRoute(getSettings(), role);
    return routeProblem(context, role, route) && activeConnection(context) ? followActive(route) : route;
}

/** What a request for this role uses in the open story. */
export function roleRoute(role) {
    return effectiveRoute(role, resolveRoleRoute(getSettings(), role));
}

/**
 * Makes sure the writer chose the connection a request is about to use. A saved connection that can
 * run needs no question; a missing one, and a blank story's first use of the active connection, do.
 * Resolves to false when nothing may be sent.
 */
export async function ensureConnection(role, { route = resolveRoleRoute(getSettings(), role), ask = true, side = false } = {}) {
    const context = ctx();
    const problem = routeProblem(context, role, route, side);
    if (!problem && !(context.standaloneStory && !route.connectionProfileId)) return true;
    if (agreedTo(context, role, route)) return true;
    if (!ask) return false;
    const use = activeConnection(context);
    if (!use) {
        toast('info', 'Connect a model first. Nothing was sent.');
        return false;
    }
    const source = captureSource(context);
    const saved = route.connectionProfileId ?? null;
    if (!await askConsent(context, { role, saved, use, blank: Boolean(context.standaloneStory) })) return false;
    if (!sourceIsCurrent(source, ctx())) return false;
    if (!sameUse(activeConnection(ctx()), use)) {
        toast('info', 'The active connection changed. Nothing was sent.');
        return false;
    }
    try {
        await setStudioMeta({ connectionConsent: withConsent(getStudioMeta('connectionConsent'), { role, saved, use }) });
        hooks.consentChanged?.();
    } catch (error) {
        console.error('[Story Mode] a connection choice could not be saved', error);
        toast('error', 'Your choice could not be saved, so nothing was sent.');
        return false;
    }
    return sourceIsCurrent(source, ctx());
}

/** The connections this story may use in place of others. */
export function connectionConsents() {
    return normalizeConsents(getStudioMeta('connectionConsent'));
}

export function forgetConsent(consent) {
    const rest = withoutConsent(getStudioMeta('connectionConsent'), consent);
    return setStudioMeta({ connectionConsent: rest.length ? rest : null });
}

/** The host asks this before any request in a blank story, so nothing slips past the writer's choice. */
export async function mayGenerateHere({ quiet = false } = {}) {
    if (isInflight() || transformRequest !== null) return true;
    return ensureConnection(ROLE_CONTINUATION, { route: {}, ask: !quiet });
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
    return isStoryChat();
}

/** Whether the open chat is a story by its saved choices, whichever mode it is shown in right now. */
export function isStoryChat() {
    if (!hasChat()) {
        return false;
    }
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
    const text = [buildRules(card?.instruction || settings.rules, { lengthHint: settings.lengthHint }), escapeMacros(getStoryRules())].filter(Boolean).join('\n\n');
    ctx().setExtensionPrompt(PROMPT_RULES_KEY, text, IN_CHAT, RULES_DEPTH, false, ROLE_SYSTEM);
}

/** The open story's own rules, sent after the card's or the general ones. No other story has them. */
export function getStoryRules() {
    const value = getStudioMeta('storyRules');
    return typeof value === 'string' ? value.trim() : '';
}

export async function setStoryRules(text) {
    const value = String(text ?? '').trim();
    if (value === getStoryRules()) return true;
    if (value.length > MAX_STORY_RULES) throw new Error('This story\'s rules are full. Shorten them in Meownuscript\'s settings first.');
    if (await setStudioMeta({ storyRules: value || null }) === false) return false;
    if (isEnabled()) setRules();
    return true;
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
    const source = captureSource(context);
    return { context, chat: context.chat, key: source.key, source };
}

function isCurrentChat(action) {
    const context = ctx();
    return sourceIsCurrent(action.source, context);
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

export function restoreMessage(message, snapshot, expected = message) {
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
    const startedAt = Date.now();
    if (await action.context.saveChat({ throwOnError: true, ...options }) !== true) {
        throw new Error('The story was not saved');
    }
    hooks.chatSaved?.({ chat: action.chat, startedAt });
    assertCurrentSource(action.source, ctx());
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
const hooks = { beforeGeneration: null, afterGeneration: null, busyChanged: null, passageUnsaved: null, chatSaved: null, consentChanged: null, passagesAdded: null };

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

async function prepareRequest(info, source) {
    for (const preparer of requestPreparers) {
        assertCurrentSource(source, ctx());
        await preparer(info);
    }
    assertCurrentSource(source, ctx());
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
                ...(action.beatId ? { role: ROLE_BEATS, beatId: action.beatId, direction: action.direction } : {}),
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
            if (useful) hooks.passageUnsaved?.({ index: action.mesid, message: attempted, base: String(rollback.mes ?? '') });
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
                ? 'Meownuscript could not complete the change. Check the story before trying again.'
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
let afterUnlock = null;
let backgroundRequest = null;

export function onPassageUnlocked(callback) {
    afterUnlock = callback;
    return () => { if (afterUnlock === callback) afterUnlock = null; };
}

function preemptBackground() {
    backgroundRequest?.abort();
}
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
    preemptBackground();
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
        afterUnlock?.();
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
 * Adds the writer's own words as a new passage. No model is involved and no reply event fires.
 * The passage joins the page only once the save is confirmed, so a failed save leaves both the
 * story and the text box as they were. Resolves to `{ added, error }`.
 */
export function addOwnPassage(value) {
    const mes = String(value ?? '').replace(/^(?:[ \t]*\r?\n)+|\s+$/gu, '');
    let failure = null;
    return locked(async () => {
        if (!mes.trim() || !await finishOpenEdit()) return false;
        const action = captureChat();
        const { context, chat } = action;
        const message = { name: context.name1, is_user: true, is_system: false, send_date: new Date().toISOString(), mes, extra: {} };
        mutating++;
        chat.push(message);
        try {
            await saveChat(action);
        } catch (error) {
            failure = error;
            if (chat.at(-1) === message) chat.pop();
            return false;
        } finally {
            mutating--;
        }
        clearRedo();
        context.addOneMessage(message);
        context.swipe?.refresh?.();
        hooks.passagesAdded?.();
        return true;
    }).then(added => ({ added, error: failure }));
}

/**
 * Puts passages kept in this browser back into the story: over the text they replaced when it is
 * still there, else at the end. The story is left as it was when the save fails. Resolves to a boolean.
 * @param {{index: number, mes: string, name?: string, is_user?: boolean, base?: string|null}[]} passages
 */
export function putBackPassages(passages) {
    return locked(async () => {
        if (!await finishOpenEdit()) return false;
        const action = captureChat();
        const { context, chat } = action;
        const before = chat.length;
        const replaced = [];
        mutating++;
        try {
            for (const { index, mes, name, is_user: own, base } of passages) {
                const message = chat[index];
                if (typeof base === 'string' && message?.mes === base) {
                    replaced.push([message, structuredClone(message)]);
                    message.mes = mes;
                    if (Array.isArray(message.swipes)) message.swipes[message.swipe_id ?? 0] = mes;
                } else {
                    chat.push({
                        name: name || (own ? context.name1 : context.name2),
                        is_user: Boolean(own),
                        is_system: false,
                        send_date: new Date().toISOString(),
                        mes,
                        extra: {},
                    });
                }
            }
            await saveChat(action);
        } catch (error) {
            if (isCurrentChat(action)) {
                chat.length = before;
                for (const [message, saved] of replaced) restoreMessage(message, saved, structuredClone(message));
            }
            throw error;
        } finally {
            mutating--;
        }
        clearRedo();
        for (const [message] of replaced) await renderMessage(action, chat.indexOf(message), message);
        for (const message of chat.slice(before)) context.addOneMessage(message);
        context.swipe?.refresh?.();
        hooks.passagesAdded?.();
        return true;
    });
}

/** Saves the whole story again, after a save that was not confirmed. */
export async function saveAgain() {
    try {
        await saveChat(captureChat());
        return true;
    } catch (error) {
        console.warn('[Story Mode] the story could not be saved again', error);
        return false;
    }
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
        action.expectCut = hasText;
        action.expectedIndex = hasText ? chat.length : -1;
        action.mesid = hasText ? -1 : last;
        // A pending beat under the last block steers a plain Continue; it is a direction, never a user bubble.
        if (!direction && !hasText && !target) {
            const beat = pendingBeatAt(getStoryMeta().beats, last);
            if (beat) {
                direction = beatDirection(beat);
                action.direction = direction;
                action.beatId = beat.id;
            }
        }
        const requestRole = action.beatId ? ROLE_BEATS : ROLE_CONTINUATION;
        if (!await ensureConnection(requestRole) || !isCurrentChat(action)) return false;
        const options = {
            suppressAutoContinue: true,
            suppressUserMessage: Boolean(target),
            maxOutputTokens: getSettings().maxTokens,
        };
        // Only the saved-passage job can read a connection bound to this role, so ask for that job explicitly.
        const route = continuationRoute(Boolean(action.beatId));
        if (route.connectionProfileId) {
            Object.assign(options, route, { skipNativeRoleplay: false, getStoryControls: () => savedStoryEvidence(context, route) });
            options.validateStoryRoute = captureRoleRoute(ctx, route, () => {
                assertCurrentSource(action.source, ctx());
                if (!context.willRunNativeRoleplayWorkflow?.('continue', options)) {
                    throw new Error('This chat cannot continue on a saved connection. Choose Follow active in Role routing.');
                }
            });
        }
        // The role's temperature rides on this request only (browser and saved-passage paths); presets stay untouched.
        const requestTemperature = normalizeTemperature(temperature) ?? route.temperature ?? null;
        assertRoleRoute(context, { ...route, temperature: requestTemperature });
        if (requestTemperature !== null) options.temperature = requestTemperature;
        else delete options.temperature;
        const requestKind = kind || (action.beatId ? 'beat' : 'continue');
        const requestInfo = {
            kind: requestKind,
            role: requestRole,
            connectionProfileId: options.connectionProfileId ?? null,
            presetName: options.presetName ?? null,
            temperature: requestTemperature,
            direction: action.direction || '',
            chatKey: chatIdentity(context),
            startedAt,
        };
        const originalMessage = chat[last];
        const original = !hasText && structuredClone(originalMessage);
        if (direction) setDirection(direction);
        else clearDirection();
        await prepareRequest({ ...requestInfo, guided: Boolean(guided) }, action.source);
        options.validateStoryRoute?.();
        if (chat.length !== last + 1 || (!hasText && (chat[last] !== originalMessage || !sameMessage(chat[last], original)))) return false;
        if (!hasText) {
            action.message = chat[last];
            action.before = original;
            // The server records a bound passage boundary after its durable save.
            if (!route.connectionProfileId) pushMessageCut(action.message);
        }
        if (!preserveRedo && !route.connectionProfileId) clearRedo();
        started = true;
        hooks.beforeGeneration?.();
        emitStudioRequest({ ...requestInfo, phase: 'start' });
        action.requestInfo = requestInfo;
        const outcome = await context.generate('continue', options);
        if (route.connectionProfileId && outcome?.refused) {
            action.native = true;
            return false;
        }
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
        if (action.error && (!started || action.requestInfo?.connectionProfileId)) toast('error', action.error.message);
        if (started && !action.native && !(action.error && action.requestInfo?.connectionProfileId)) {
            await finalize(action);
        } else if (inflight === action) {
            inflight = null;
        }
        if (action.requestInfo) {
            emitStudioRequest({
                ...action.requestInfo,
                phase: 'end',
                success: action.success && isCurrentChat(action),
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
        if (!isCurrentChat(action)) return;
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
                ...(action.beatId ? { role: ROLE_BEATS, beatId: action.beatId, direction: action.direction } : {}),
                cut, revision: textRevision(String(message.mes).slice(0, cut)), message: metadataUndo(action.before, message),
                swipeId: message.swipe_id ?? null,
                swipe: metadataUndo(action.before?.swipe_info?.[action.before?.swipe_id], message.swipe_info?.[message.swipe_id]),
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
            if (action.success && isCurrentChat(action)) clearDirection();
        }
        if (isCurrentChat(action) && !action.success) {
            toast(action.error ? 'error' : 'info', action.error
                ? 'Meownuscript could not complete the change. Check the story before trying again.'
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

function redoStack(key = captureSource(ctx()).key) {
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
    const key = captureSource(context).key;
    const stack = redoByChat.get(key);
    if (stack?.length && !redoMatches(stack.at(-1), context.chat, key)) {
        const retained = stack.filter(entry => entry.failed);
        if (retained.length) redoByChat.set(key, retained);
        else redoByChat.delete(key);
        return true;
    }
    return false;
}

function continuationEntry(action) {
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
        if (cuts.length) {
            setCuts(before, cuts);
            syncSwipe(before);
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
    return { kind: 'snapshot', chat, chatKey: action.key, index, message, before, after };
}

async function truncateLastContinuation(action) {
    const entry = continuationEntry(action);
    if (!entry) return null;
    const { chat, index, message, before, after } = entry;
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

function retryOrigin(message) {
    const history = message?.extra?.[EXTRA_KEY]?.continuations;
    const last = Array.isArray(history) ? history.at(-1) : null;
    if (last?.role !== ROLE_BEATS || !last.beatId || !message.extra[EXTRA_KEY].cuts?.length) return { role: ROLE_CONTINUATION };
    return { role: ROLE_BEATS, beatId: last.beatId, direction: last.direction };
}

export const RETRY_SAVE_REASON = 'Wait for the passage to finish saving before retrying.';
export const RETRY_AVAILABILITY_EVENT = 'sbstory:retry-availability-changed';
const RETRY_SAVE_POLL_MS = 100;

let retrySaveWatch = null;

export function stopRetrySaveWatch() {
    if (retrySaveWatch !== null) {
        clearTimeout(retrySaveWatch);
        retrySaveWatch = null;
    }
}

function evaluateRetryAvailability() {
    const context = ctx();
    const index = context.chat?.length - 1;
    const message = context.chat?.[index];
    const { role } = retryOrigin(message);
    const refuse = reason => ({ available: false, reason, role });
    if (!message || !context.generationSupportsRequestControls) return refuse('Open a passage before retrying.');
    if (message.is_system || message.extra?.mewmoryKeepHidden || message.extra?.[EXTRA_KEY]?.compacted) return refuse('Open the last visible passage to retry it.');
    const route = askableRoute(role);
    const cuts = getCuts(message);
    if (cuts.length) {
        const history = message.extra[EXTRA_KEY].continuations ?? [];
        const record = Array.isArray(history) ? history.at(-1) : null;
        const cut = cuts.at(-1);
        const damaged = !Array.isArray(history) || (history.length > 0 && (record?.cut !== cut
            || record.revision !== textRevision(message.mes.slice(0, cut)) || !Array.isArray(record.message?.fields)
            || !Array.isArray(record.swipe?.fields) || (record.swipeId != null && record.swipeId !== message.swipe_id)));
        if (cut >= String(message.mes).length || damaged) {
            return refuse('This block changed since its continuation was recorded, so it cannot be retried safely.');
        }
        if (route.connectionProfileId) return refuse('Retry a continuation with Follow active. This profile can retry a whole model passage as a new version.');
        if (context.groupId || (context.mainApi && !['openai', 'textgenerationwebui'].includes(context.mainApi))) {
            return refuse('Retrying a continuation needs a solo Chat Completion or Text Completion connection.');
        }
        if (context.mainApi && !pageInspector) {
            void preparePageInspector();
            return refuse('Checking the active story prompt before Retry.');
        }
        const issue = pageInspector?.();
        if (issue) return refuse(issue);
    } else {
        if (hasCutMetadata(message)) return refuse('This block changed since its continuation was recorded, so it cannot be retried safely.');
        if (message.is_user || message.is_system) return refuse('Retry needs a model passage or a saved continuation.');
        const reason = context.swipe?.storyBlockReason?.(index, message);
        if (reason) return refuse(reason);
        if (!context.swipe?.to || context.swipe.isAllowed?.() === false) return refuse('Swipes are off or a generation is still running.');
        if (route.connectionProfileId && (!context.swipe.storyBlockReason || !context.willRunNativeRoleplayWorkflow?.('swipe', { skipNativeRoleplay: false }))) {
            return refuse('A saved connection can retry a whole model passage in a saved solo chat.');
        }
    }
    try {
        assertRoleRoute(context, route);
    } catch (error) { return refuse(error.message); }
    return { available: true, reason: '', role };
}

function watchRetrySave() {
    if (retrySaveWatch !== null || typeof globalThis.window?.dispatchEvent !== 'function') return;
    const tick = () => {
        retrySaveWatch = null;
        if (!globalThis.SillyTavern?.getContext) return;
        let next;
        try {
            next = evaluateRetryAvailability();
        } catch {
            return;
        }
        if (!next.available && next.reason === RETRY_SAVE_REASON) {
            watchRetrySave();
            return;
        }
        globalThis.window?.dispatchEvent(new Event(RETRY_AVAILABILITY_EVENT));
    };
    retrySaveWatch = setTimeout(tick, RETRY_SAVE_POLL_MS);
    retrySaveWatch.unref?.();
}

export function storyRetryAvailability() {
    const result = evaluateRetryAvailability();
    if (!result.available && result.reason === RETRY_SAVE_REASON) {
        watchRetrySave();
    } else {
        stopRetrySaveWatch();
    }
    return result;
}

export function retry() {
    return locked(async () => {
        if (isInflight()) {
            return false;
        }
        const action = captureChat();
        const { context, chat } = action;
        const index = chat.length - 1;
        const message = chat[index];
        if (!message || context.generationSupportsRequestControls !== true) return false;
        const availability = storyRetryAvailability();
        if (!availability.available) {
            toast('info', availability.reason);
            return false;
        }
        const { role, beatId, direction } = retryOrigin(message);
        if (!await ensureConnection(role) || !isCurrentChat(action) || chat.at(-1) !== message) return false;
        const route = roleRoute(role);
        const { mewmory_id: originalMemoryId, ...passage } = message;
        const snapshot = JSON.stringify(passage);
        let memoryId = originalMemoryId;
        const activeRoute = !route.connectionProfileId && context.guardActiveStoryRoute?.(() => {});
        const validateOrigin = captureRoleRoute(ctx, route, () => {
            if (activeRoute) activeRoute();
            assertCurrentSource(action.source, ctx());
            if (chat[index] !== message || chat.at(-1) !== message || !sameMessage(route, roleRoute(role))) {
                throw new Error('The passage or its route changed. Review it and retry.');
            }
        });
        const validate = () => {
            validateOrigin();
            // Saving an older passage can assign its first Mewmory ID. Pin that
            // ID as soon as the host supplies it, alongside the original fields.
            const { mewmory_id: currentId, ...currentPassage } = message;
            if (memoryId == null && typeof currentId === 'string' && /^[a-zA-Z0-9-]{1,80}$/.test(currentId)) memoryId = currentId;
            if (currentId !== memoryId || JSON.stringify(currentPassage) !== snapshot) throw new Error('The passage or its route changed. Review it and retry.');
        };
        if (!await finishOpenEdit()) return false;
        validate();
        if (!storyRetryAvailability().available) return false;
        if (getCuts(message).length) {
            const entry = continuationEntry(action);
            if (!entry) return false;
            const guidance = direction ?? (beatId ? beatDirection(getStoryMeta().beats?.find(beat => beat.id === beatId)) : '');
            if (guidance) setDirection(guidance);
            else clearDirection();
            const info = { kind: 'retry', role, direction: guidance, ...route, temperature: route.temperature ?? null,
                chatKey: chatIdentity(context), startedAt: Date.now() };
            await prepareRequest(info, action.source);
            validate();
            Object.assign(action, { message, mesid: index, before: entry.before, rollback: entry.after, beatId, direction: guidance });
            inflight = action;
            emitStudioRequest({ ...info, phase: 'start' });
            try {
                hooks.beforeGeneration?.();
                const result = await context.generate('continue', { suppressAutoContinue: true, suppressUserMessage: true,
                    maxOutputTokens: getSettings().maxTokens, ...route, skipNativeRoleplay: true, signal: action.source.signal,
                    storyRetryPrefix: entry.before, validateStoryRoute: validate });
                validate();
                if (!result?.storySuffix?.trim()) return false;
                const replacement = structuredClone(entry.before);
                replacement.mes += result.storySuffix;
                restoreMessage(message, replacement, entry.after);
                await finalize(action);
                if (action.success) clearRedo();
                return action.success === true;
            } finally {
                if (inflight === action) inflight = null;
                if (isCurrentChat(action)) clearDirection();
                emitStudioRequest({ ...info, phase: 'end', elapsedMs: Date.now() - info.startedAt, success: Boolean(action.success) });
            }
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
            const info = { kind: 'retry', role, ...route, temperature: route.temperature ?? null, chatKey: chatIdentity(context), startedAt: Date.now() };
            clearDirection();
            await prepareRequest(info, action.source);
            if (message !== chat[index] || !sameMessage(message, action.before)) return false;
            validate();
            if (!storyRetryAvailability().available) return false;
            inflight = action;
            mutating++;
            emitStudioRequest({ ...info, phase: 'start' });
            let native = false;
            try {
                hooks.beforeGeneration?.();
                const outcome = await context.swipe.to(null, 'right', {
                    source: 'story-mode', message, forceSwipeId: message.swipes?.length ?? 1,
                    generationOptions: {
                        ...route, validateStoryRoute: validate, ...(route.connectionProfileId ? { skipNativeRoleplay: false, getStoryControls: () => savedStoryEvidence(context, route) } : {}),
                        validateBrowserSwipe() {
                            validateOrigin();
                            const original = action.before;
                            const swipes = original.swipes ?? [original.mes];
                            if (message.mes !== '...' || message.swipe_id !== swipes.length || !sameMessage(swipes, message.swipes)
                                || original.name !== message.name || original.is_user !== message.is_user || original.is_system !== message.is_system) {
                                throw new Error('The passage or its route changed. Review it and retry.');
                            }
                        },
                        storySwipe: true, suppressAutoContinue: true, maxOutputTokens: getSettings().maxTokens,
                    },
                });
                native = Boolean(outcome?.native);
                if (native) {
                    const result = outcome?.result?.named;
                    const stored = ctx().chat[index];
                    action.success = Boolean(isCurrentChat(action) && outcome?.native && outcome.name === 'story.swipe'
                        && Number.isInteger(result?.index) && result.index === stored?.swipe_id && result.count === stored.swipes?.length);
                }
            } catch (error) {
                if (error?.name !== 'AbortError') {
                    action.error = error;
                    if (isCurrentChat(action)) toast('error', error.message);
                }
            } finally {
                try {
                    if (!native && !route.connectionProfileId) await finalize(action);
                    else if (inflight === action) inflight = null;
                } finally { mutating--; }
                emitStudioRequest({ ...info, phase: 'end', success: action.success && isCurrentChat(action), elapsedMs: Date.now() - info.startedAt });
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
    return roleRoute(beatSteered ? ROLE_BEATS : ROLE_CONTINUATION);
}

/** The saved connection bound to a request role, or {} when the role follows the active connection. */
export function getRoleBinding(role) {
    return effectiveRoute(role, resolveRoleRoute(getSettings(), role), { side: true });
}

/** A Workshop assistant's route: its own saved connection, else Workshop Brainstorming's, else the active one. */
export function getWorkshopRoute(assistant) {
    return effectiveRoute(ROLE_WORKSHOP, resolveWorkshopRoute(getSettings(), assistant));
}

/** Stops a side request, with a message its own status line can show, unless its connection may be used. */
export async function requireConnection(role, options = {}) {
    if (!await ensureConnection(role, { side: true, ...options })) {
        throw Object.assign(new Error('Nothing was sent.'), { name: 'AbortError' });
    }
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

export function buildRoleSystem(role, base) {
    return systemPromptFor(role, requestState({ role }), undefined, base);
}

function replyText(raw) {
    return typeof raw === 'string' ? raw : String(raw?.content ?? raw?.text ?? raw?.message?.content ?? '');
}

/**
 * One Studio side request (prewriter brief, clarifying questions, directions, summaries) for `role`.
 * A role bound to a saved connection goes through Connection Manager with its preset and, when set,
 * its temperature in the request body; otherwise it runs in-process on the active connection.
 * Either way the reply keeps the thinking budget and stops on `signal`. Resolves to the reply text.
 */
export async function runRoleRequest(role, { systemPrompt = '', prompt = '', responseLength = 400, signal, kind = role, temperature = null, assistant = '', background = false } = {}) {
    if (!background) preemptBackground();
    if (busy || isInflight() || hostGenerating() || hostSwiping() || transformRequest) {
        throw new Error('Wait for the current reply to finish, then try again.');
    }
    signal?.throwIfAborted();
    const saved = role === ROLE_WORKSHOP && assistant ? resolveWorkshopRoute(getSettings(), assistant) : resolveRoleRoute(getSettings(), role);
    if (!background) {
        await requireConnection(role, { route: saved });
        signal?.throwIfAborted();
        if (busy || isInflight() || hostGenerating() || hostSwiping() || transformRequest) {
            throw new Error('Wait for the current reply to finish, then try again.');
        }
    }
    const route = effectiveRoute(role, saved, { side: true });
    const requestTemperature = normalizeTemperature(temperature) ?? route.temperature ?? null;
    const source = captureSource(ctx());
    const validateStoryRoute = captureRoleRoute(ctx, route, () => assertCurrentSource(source, ctx()));
    const reservation = new AbortController();
    signal = AbortSignal.any([source.signal, reservation.signal, ...(signal ? [signal] : [])]);
    if (background && !route.connectionProfileId) throw new Error('Automatic summaries need a saved Librarian connection.');
    const request = {};
    if (background) backgroundRequest = reservation;
    else transformRequest = request;
    const release = () => {
        if (backgroundRequest === reservation) backgroundRequest = null;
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
        if (route.connectionProfileId) {
            const service = await connectionService();
            signal.throwIfAborted();
            assertCurrentSource(source, ctx());
            validateStoryRoute();
            if (!service) throw new Error('Enable Connection Manager or choose Follow active in Role routing.');
            text = replyText(await service.sendRequest(
                route.connectionProfileId,
                [{ role: 'system', content: systemPrompt }, { role: 'user', content: prompt }],
                responseLength,
                { signal, extractData: true, includePreset: true, presetName: route.presetName, validateStoryRoute },
                temperaturePayload(requestTemperature),
            ));
        } else {
            const context = ctx();
            assertRoleRoute(context, { temperature: requestTemperature });
            text = replyText(await context.generateRaw({ systemPrompt, prompt, responseLength, signal, preserveReasoningBudget: true, temperature: requestTemperature ?? null }));
        }
        assertCurrentSource(source, ctx());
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

function rewriteMessageRevision(message) {
    // A first save can assign a memory ID and materialize the default swipe for an unchanged passage.
    return JSON.stringify([message.mes, message.swipe_id ?? 0, message.swipes ?? [message.mes],
        Boolean(message.is_user), Boolean(message.is_system), message.name, message.extra?.story_mode, Boolean(message.extra?.mewmoryKeepHidden), message.extra?.group_scene]);
}

export function captureRewriteTarget({ index, start, end, surface, textarea, value }) {
    const context = ctx();
    const message = context.chat?.[index];
    if (!message) return null;
    return { source: captureSource(context), message, revision: rewriteMessageRevision(message), index, start, end, surface,
        value: String(value ?? message.mes), textarea };
}

export function rewriteTargetCurrent(target) {
    if (!target || !sourceIsCurrent(target.source, ctx()) || ctx().chat[target.index] !== target.message
        || rewriteMessageRevision(target.message) !== target.revision) return false;
    return !target.textarea || (target.textarea.isConnected && target.textarea.value === target.value);
}

export function rewriteVisible(message, context = ctx()) {
    if (!message || message.is_system || message.extra?.mewmoryKeepHidden || message.extra?.story_mode?.compacted) return false;
    if (!context.groupId) return true;
    const viewer = context.characters?.[context.characterId]?.avatar;
    if (!viewer) return !context.chatMetadata?.group_scene && !message.extra?.group_scene;
    return canGroupMemberSee(message, viewer, readGroupSceneRules(context.chatMetadata, context.chat));
}

const rewriteChoices = 'Choose Follow active for Selection or turn off story chat context for rewrites.';
let pageInspector;
let previewPageText;
let savePending;
let flushMetadataSave;
let lastSaveFailure;
let chatSaveNoticeKey;
let loadingInspector;
function preparePageInspector() {
    loadingInspector ??= Promise.all([import('../../../../neconyan-conversation/roleplay-workflows.js'), import('../../../../../script.js'), import('../../../../extensions.js'), import('../../../../save-failure-notices.js')]).then(([module, host, extensions, notices]) => {
        pageInspector = module.storyRewriteInterceptorIssue;
        previewPageText = module.previewStoryPageText;
        savePending = host.storyRewriteSavePending;
        flushMetadataSave = extensions.flushDebouncedMetadataSave;
        lastSaveFailure = notices.lastSaveFailure;
        chatSaveNoticeKey = notices.chatSaveNoticeKey;
    }, () => {
        pageInspector = () => 'The saved connection cannot inspect this story prompt.';
    }).finally(() => globalThis.window?.dispatchEvent(new Event('sbstory:role-routing-changed')));
    return loadingInspector;
}
function rewritePreset(context, api, name) {
    if (!name) return null;
    const preset = context.getPresetManager?.(api)?.getCompletionPresetByName?.(name);
    if (!preset) throw new Error('The selected prompt preset is missing. Review Role routing.');
    return preset;
}

function savedStoryEvidence(context, route) {
    const { profile, sampler, instruct } = savedRewriteControls(context, route);
    return rewriteControlEvidence(profile, sampler, instruct);
}

function savedRewriteControls(context, route) {
    const profile = context.extensionSettings.connectionManager.profiles.find(item => item.id === route.connectionProfileId);
    const backend = context.CONNECT_API_MAP?.[profile.api]?.selected;
    if (!['openai', 'textgenerationwebui'].includes(backend)) throw new Error('This connection cannot rebuild saved story chat context.', { cause: rewriteChoices });
    const sampler = rewritePreset(context, backend, route.presetName || (profile.exclude?.includes('preset') ? null : profile.preset));
    let instruct = null;
    if (backend === 'textgenerationwebui') {
        const named = rewritePreset(context, 'instruct', profile.exclude?.includes('instruct') ? null : profile.instruct);
        const inherited = context.powerUserSettings?.instruct ?? {};
        const state = profile.exclude?.includes('instruct-state') ? undefined : profile['instruct-state'];
        const enabled = state === undefined ? Boolean(named || (profile.exclude?.includes('instruct') && inherited.enabled))
            : ['true', 'on', '1'].includes(String(state).toLowerCase());
        instruct = { ...(named ?? inherited), enabled };
    }
    return { backend, profile, sampler, instruct };
}

export function storyRewriteAvailability(target = null) {
    const context = ctx();
    const settings = getSettings();
    const route = askableRoute(ROLE_SELECTION);
    const unavailable = (...reasons) => ({ available: false, reason: reasons.map(reason => context.translate?.(reason) ?? reason).join(' ') });
    try {
        assertRoleRoute(context, route);
        if (target && !rewriteTargetCurrent(target)) throw new Error('The passage changed. Select it again.');
        if (target && !rewriteVisible(target.message, context)) throw new Error('Select a passage visible to the model.');
        if (settings.transformsUseFullContext && context.chat?.some(item => !item.is_system && item.extra?.story_mode?.compacted)) {
            const reason = 'A compacted passage was unhidden in chat. Use Show passages in Meownuscript, or turn off story chat context for rewrites.';
            return unavailable(reason);
        }
        if (context.groupId && !context.characters?.[context.characterId]?.avatar
            && (context.chatMetadata?.group_scene || context.chat?.some(item => item.extra?.group_scene))) throw new Error('Choose a visible group speaker before rewriting private passages.');
        // A blank story has no saved chat for the server to rebuild, so it sends the passage and its neighbours.
        if (settings.transformsUseFullContext && route.connectionProfileId && !context.standaloneStory) {
            if (context.groupId) return unavailable('Saved story chat context requires a solo chat.', rewriteChoices);
            if (target?.surface === 'editor' && target.value !== target.message.mes) throw new Error('Save the open passage edit before using saved story chat context.');
            const locator = { group: false, chat: context.getCurrentChatId?.(), avatar: context.characters?.[context.characterId]?.avatar };
            if (!locator.avatar || !locator.chat) throw new Error('Open a confirmed saved solo chat before using story chat context.');
            savedRewriteControls(context, route);
            if (!pageInspector) {
                void preparePageInspector();
                const reason = 'Checking whether the saved connection can use this story prompt.';
                return unavailable(reason);
            }
            const issue = rewritePageIssue(context);
            if (issue) return unavailable(issue, rewriteChoices);
            // Last, so an unsaved story never hides a reason that saving can't fix.
            if (savePending?.()) return { ...unavailable('Wait for the story to finish saving before rewriting.'), unsaved: true };
            if (!confirmedRoleplayChat(locator)) return { ...unavailable('Open a confirmed saved solo chat before using story chat context.'), unsaved: true };
        }
        return { available: true, reason: '' };
    } catch (error) {
        return error.cause === rewriteChoices ? unavailable(error.message, rewriteChoices) : unavailable(error.message);
    }
}

/** What the rewrite controls show: an unsaved story doesn't turn them off, because a rewrite saves it before sending. */
export function storyRewriteControls(target = null) {
    const availability = storyRewriteAvailability(target);
    return availability.unsaved ? { available: true, reason: '' } : availability;
}

/**
 * Save an unsaved story before a rewrite reads its saved copy. `check` runs before every save and after the last,
 * because saving while a reply is being written could make the server refuse to store that reply.
 */
async function saveStoryForRewrite(target, check, onSaving) {
    check();
    const { available, unsaved } = storyRewriteAvailability(target);
    // A refused save leaves the older copy confirmed with nothing scheduled, so the host's record of it decides.
    const context = ctx();
    const failed = available && Boolean(lastSaveFailure?.(chatSaveNoticeKey?.(context.characters?.[context.characterId]?.avatar, context.getCurrentChatId?.())));
    if (!unsaved && !failed && !(available && flushMetadataSave?.())) return;
    onSaving?.(true);
    do {
        const saved = await ctx().saveChat();
        check();
        if (saved !== true) throw new Error('The story could not be saved, so nothing was sent.');
    } while (savePending());
    onSaving?.(false);
}

function rewritePageIssue(context) {
    const interceptor = pageInspector();
    if (interceptor) return interceptor;
    const vectors = context.extensionSettings?.vectors;
    if (vectors?.enabled_chats || vectors?.enabled_files || vectors?.enabled_world_info) return 'This story uses live vector retrieval.';
    let count = 0;
    let bytes = 0;
    for (const [key, entry] of Object.entries(context.extensionPrompts ?? {})) {
        if (!entry?.value?.trim() || Number(entry.position) === -1) continue;
        if (/^(?:3_vectors|4_vectors_data_bank|inchat_agent_|pathfinder_|customDepthWI|__STORY_STRING__|QUIET_PROMPT)/u.test(key)) return 'This story uses a live prompt that the saved connection cannot reproduce.';
        if (['2_floating_prompt', 'PERSONA_DESCRIPTION'].includes(key) || key.startsWith('DEPTH_PROMPT')) continue;
        if (entry.scan) return 'A live story prompt requires a World Info scan.';
        if (typeof entry.filter === 'function') return 'A live story prompt depends on a page filter.';
        if (!/^[a-zA-Z0-9_-]{1,120}$/u.test(key) || ![0, 1, 2].includes(Number(entry.position))
            || ![0, 1, 2].includes(Number(entry.role ?? 0)) || !Number.isSafeInteger(Number(entry.depth ?? 0))
            || Number(entry.depth ?? 0) < 0 || Number(entry.depth ?? 0) > 10000) return 'A live story prompt has an unsupported key, position, depth or role.';
        const value = previewPageText(entry.value);
        if (value === null) return 'A live story prompt contains an unresolved macro.';
        if (!value.trim()) continue;
        const size = new TextEncoder().encode(value).length;
        bytes += size;
        if (++count > 32 || size > 64 * 1024 || bytes > 120 * 1024) return 'The live story prompts exceed the saved connection’s page prompt limit.';
    }
    return '';
}

export async function runTransform({ kind, instruction = '', tone = '', value, start, end, signal }) {
    return transformSelection({ kind, instruction, tone, value, start, end, signal });
}

async function runRoutedTransform(route, request, signal, validateStoryRoute) {
    const service = await connectionService();
    signal.throwIfAborted();
    validateStoryRoute();
    if (!service) throw new Error('Enable Connection Manager or choose Follow active in Role routing.');
    const { prompt, systemPrompt, responseLength } = request;
    return service.sendRequest(route.connectionProfileId,
        [{ role: 'system', content: systemPrompt }, { role: 'user', content: prompt }],
        responseLength, { signal, extractData: true, includePreset: true, presetName: route.presetName, validateStoryRoute },
        temperaturePayload(route.temperature));
}

/** Keep the transform task with the selection's instructions on either transport. `onSaving` hears when a wait for the story to save starts and ends. */
export async function transformSelection({ kind, instruction = '', tone = '', value, start, end, signal, target = null, onSaving = null }) {
    preemptBackground();
    const replying = () => busy || isInflight() || hostGenerating() || hostSwiping() || transformRequest;
    if (replying()) return '';
    const context = ctx();
    const source = target?.source ?? captureSource(context);
    signal = signal ? AbortSignal.any([signal, source.signal]) : source.signal;
    signal.throwIfAborted();
    const window = contextWindow(value, start, end);
    if (!window.selection.trim()) return '';
    await requireConnection(ROLE_SELECTION);
    signal.throwIfAborted();
    if (replying()) return '';
    const route = roleRoute(ROLE_SELECTION);
    const checkActiveConnection = !route.connectionProfileId && context.guardActiveStoryRoute?.(() => {});
    const wantsFull = getSettings().transformsUseFullContext;
    const full = wantsFull && !(context.standaloneStory && route.connectionProfileId);
    if (full && route.connectionProfileId && !pageInspector) await preparePageInspector();
    signal.throwIfAborted();
    if (transformRequest) return '';
    if (full && route.connectionProfileId && target) {
        await saveStoryForRewrite(target, () => {
            signal.throwIfAborted();
            if (replying()) throw new Error('Wait for the current reply to finish, then try again.');
            if (!rewriteTargetCurrent(target) || target.neighboursChanged?.()) throw new Error('The selected passage or its neighbours changed. Select it again.');
        }, onSaving);
    }
    const availability = storyRewriteAvailability(target);
    if (!availability.available) throw new Error(availability.reason);
    const history = full && target ? context.chat.map(item => [item, item.mes, item.swipe_id ?? 0, Boolean(item.is_system), Boolean(item.extra?.mewmoryKeepHidden), Boolean(item.extra?.story_mode?.compacted)]) : null;
    const contextMetadata = () => {
        const { variables = {}, timedWorldInfo = {}, MacroEnhanced = {}, ...fields } = ctx().chatMetadata ?? {};
        delete fields.lastInContextMessageId;
        delete fields.tainted;
        delete fields.integrity;
        // Quiet compilation initializes these stores on first use, including Macro Enhanced's clock and generation count.
        const { counters = {}, ...macro } = MacroEnhanced;
        delete macro.version;
        const counts = { ...counters };
        delete counts.firstSeenAt;
        delete counts.generations;
        return JSON.stringify([fields, route.connectionProfileId ? variables : null, { sticky: {}, cooldown: {}, ...timedWorldInfo },
            { frozen: {}, sticky: {}, daily: {}, rolls: {}, chatVars: {}, customMacros: [], pronouns: { user: '', char: '' }, ...macro },
            { userMessages: 0, charMessages: 0, swipes: 0, ...counts }]);
    };
    const meta = history ? contextMetadata() : '';
    const validateStoryRoute = captureRoleRoute(ctx, route, () => {
        if (checkActiveConnection) checkActiveConnection();
        assertCurrentSource(source, ctx());
        if (target && (!rewriteTargetCurrent(target) || target.neighboursChanged?.())) throw new Error('The selected passage or its neighbours changed. Select it again.');
        if (history && (history.length !== ctx().chat.length || history.some(([item, text, swipe, hidden, memory, compacted], index) =>
            context.chat[index] !== item || item.mes !== text || (item.swipe_id ?? 0) !== swipe || Boolean(item.is_system) !== hidden
            || Boolean(item.extra?.mewmoryKeepHidden) !== memory || Boolean(item.extra?.story_mode?.compacted) !== compacted))) throw new Error('The story changed. Select the passage again.');
        if (history && meta !== contextMetadata()) throw new Error('The story prompt settings changed. Select the passage again.');
        if (getSettings().transformsUseFullContext !== wantsFull || JSON.stringify(roleRoute(ROLE_SELECTION)) !== JSON.stringify(route)) throw new Error('The Selection route changed. Review the rewrite settings.');
    });
    const request = buildTransformPrompt(kind, { ...window, instruction, tone });
    request.systemPrompt = [buildRoleSystem(ROLE_SELECTION), request.systemPrompt].filter(Boolean).join('\n\n');
    if (full && route.connectionProfileId && !target) throw new Error('Select a saved passage before using story chat context.');
    const reservation = {};
    transformRequest = reservation;
    const release = () => {
        if (transformRequest !== reservation) return;
        transformRequest = null;
        refreshBusy();
    };
    signal.addEventListener('abort', release, { once: true });
    refreshBusy();
    const { systemPrompt, prompt, responseLength } = request;
    const info = { kind: 'selection', role: ROLE_SELECTION, ...route, prompt: [systemPrompt, prompt].join('\n\n'), chatKey: chatIdentity(), startedAt: Date.now() };
    emitStudioRequest({ ...info, phase: 'start' });
    try {
        assertRoleRoute(ctx(), route);
        signal.throwIfAborted();
        const controls = { responseLength, signal, preserveReasoningBudget: true, ...temperaturePayload(route.temperature) };
        let raw;
        if (full) {
            const { applySummaries, summariesBefore, summaryBlock } = await import('./compaction.js');
            validateStoryRoute();
            const options = { quietPrompt: info.prompt, skipWIAN: true, ...controls, validateStoryRoute };
            if (route.connectionProfileId) {
                const { backend, profile, sampler, instruct } = savedRewriteControls(context, route);
                const controlSnapshot = JSON.stringify([profile, sampler, instruct]);
                const evidence = await rewriteControlEvidence(profile, sampler, instruct);
                validateStoryRoute();
                options.validateStoryRoute = () => {
                    validateStoryRoute();
                    if (savePending?.()) throw new Error('Wait for the story to finish saving before rewriting.');
                    const live = savedRewriteControls(ctx(), route);
                    if (JSON.stringify([live.profile, live.sampler, live.instruct]) !== controlSnapshot) throw new Error('The saved Selection controls changed. Review Role routing.');
                };
                options.storyRewrite = { owner: source.handle, epoch: source.epoch, profileId: route.connectionProfileId,
                    backend, presetName: route.presetName ?? '', temperature: route.temperature ?? null, controls: evidence,
                    target: { index: target.index, start: target.start, end: target.end, selected: target.value.slice(target.start, target.end), swipe: target.message.swipe_id ?? 0 },
                    summary: summaryBlock(summariesBefore(null)) };
            } else applySummaries();
            raw = await context.generateQuietPrompt(options);
        } else if (route.connectionProfileId) raw = await runRoutedTransform(route, request, signal, validateStoryRoute);
        else raw = await context.generateRaw({ systemPrompt, prompt, ...controls, validateStoryRoute });
        validateStoryRoute();
        signal.throwIfAborted();
        const text = replyText(raw);
        emitStudioRequest({ ...info, phase: 'end', success: true, reply: text, elapsedMs: Date.now() - info.startedAt });
        const result = cleanTransformResult(text, window.selection);
        if (!result) return '';
        return `${window.selection.match(/^\s*/u)[0]}${result}${window.selection.match(/\s*$/u)[0]}`;
    } catch (cause) {
        // The send check's wording stops being true when the save ends, and the surfaces keep this message.
        const error = cause.message === 'Wait for the story to finish saving before rewriting.'
            ? new Error('A save interrupted the rewrite. Try again.', { cause }) : cause;
        emitStudioRequest({ ...info, phase: 'end', success: false, error: error.message, elapsedMs: Date.now() - info.startedAt });
        throw error;
    } finally {
        signal.removeEventListener('abort', release);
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
export function clearSelectionHistory(key = captureSource(ctx()).key) {
    selectionHistory.delete(key);
}

export function forgetSourceHistory() {
    stopRetrySaveWatch();
    selectionHistory.clear();
    redoByChat.clear();
}

export function canUndoSelectionEdit() {
    return (selectionHistory.get(captureSource(ctx()).key)?.length ?? 0) > 0;
}

function clampRange(text, start, end) {
    const length = text.length;
    const from = Math.min(length, Math.max(0, Math.trunc(Number(start) || 0)));
    const to = Math.min(length, Math.max(from, Math.trunc(Number(end) || 0)));
    return { from, to };
}

// Rebase the offsets and saved metadata lengths together. Older cuts without a
// metadata snapshot still use the same mapping as the recorded continuations.
function replacePassageRange(message, from, to, replacement) {
    const cuts = getCuts(message);
    const state = message.extra?.[EXTRA_KEY];
    const delta = replacement.length - (to - from);
    const offset = cut => cut >= to ? cut + delta : cut;
    const removed = new Set(cuts.filter(cut => cut > from && cut < to));
    // Deleting exactly between two cuts merges their offsets. Keep the earlier
    // boundary and its original metadata recovery.
    if (replacement.length === 0 && from < to && cuts.includes(from) && cuts.includes(to)) removed.add(to);
    const survives = cut => !removed.has(cut) && (cut <= from || cut >= to);
    const text = String(message.mes ?? '');
    message.mes = text.slice(0, from) + replacement + text.slice(to);
    if (cuts.length) {
        const continuations = state.continuations ?? [];
        const reasonings = state.reasonings ?? [];
        const newCuts = cuts.filter(survives).map(offset);
        const priorArrays = { cuts, reasonings, continuations };
        const rebaseMetadata = meta => {
            if (!meta?.story) return;
            meta.story.fields = meta.story.fields.filter(([field]) => field !== 'revision');
            for (const [key, length] of Object.entries(meta.story.lengths)) {
                const entries = priorArrays[key];
                if (entries) meta.story.lengths[key] = entries.slice(0, length).filter(item => survives(item.cut ?? item)).length;
            }
        };
        if (state.continuations) state.continuations = continuations.filter(item => survives(item.cut)).map(item => {
            const next = structuredClone(item);
            next.cut = offset(item.cut);
            next.revision = textRevision(message.mes.slice(0, next.cut));
            rebaseMetadata(next.message);
            rebaseMetadata(next.swipe);
            return next;
        });
        if (state.reasonings) state.reasonings = reasonings.filter(item => survives(item.cut)).map(item => ({ ...item, cut: offset(item.cut) }));
        setCuts(message, [...new Set(newCuts)]);
    }
    syncSwipe(message);
}

function passageHistory(message) {
    const state = message.extra?.[EXTRA_KEY] ?? {};
    return Object.fromEntries(['revision', 'cuts', 'continuations', 'reasonings']
        .filter(key => Object.hasOwn(state, key)).map(key => [key, structuredClone(state[key])]));
}

function restorePassageHistory(message, history) {
    if (!history) return;
    const state = storyExtra(message);
    for (const key of ['revision', 'cuts', 'continuations', 'reasonings']) {
        if (Object.hasOwn(history, key)) state[key] = structuredClone(history[key]);
        else delete state[key];
    }
    if (!Object.keys(state).length) delete message.extra[EXTRA_KEY];
    syncSwipe(message);
}

async function applySelectionEditUnlocked({ index, start, end, replacement, expected, target, record = true, undoHistory = null }) {
    const action = captureChat();
    if (!await finishOpenEdit() || !isCurrentChat(action) || (target && !rewriteTargetCurrent(target))) return null;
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
    replacePassageRange(message, from, to, text);
    if (undoHistory && sameMessage(passageHistory(rollback), undoHistory.after) && textRevision(after) === undoHistory.revision) {
        restorePassageHistory(message, undoHistory.before);
    }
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
    if (record) {
        change.history = { before: passageHistory(rollback), after: passageHistory(attempted), revision: textRevision(before) };
        rememberSelectionChange(action.key, change);
    }
    return change;
}

/**
 * Replaces a range of a stored block with new text and saves the chat. A continuation's cut after
 * the edit moves with the text; one inside the edited range is dropped, as after any manual edit.
 * With `expected`, nothing is applied unless the range still holds that text.
 * Resolves to the applied change, or null when nothing was applied.
 */
export async function applySelectionEdit({ index, start, end, replacement, expected, target }) {
    return locked(() => applySelectionEditUnlocked({ index, start, end, replacement, expected, target }));
}

/**
 * Applies range edits `{ index, from, to, text, removed }` in order, each against its block as the
 * earlier edits left it, and saves the chat once. Every range is checked before anything changes,
 * so a stale plan applies nothing. Resolves to the recorded changes, or null.
 */
async function applyBlockEditsUnlocked(edits) {
    if (!Array.isArray(edits) || edits.length === 0) return null;
    const action = captureChat();
    if (!await finishOpenEdit() || !isCurrentChat(action)) return null;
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
        changes.push({ key: action.key, index, start: from, end: from + text.length, removed: before.slice(from, to), inserted: text, from, to, undoHistory: edit.undoHistory });
    }
    const touched = [...drafts.keys()].map((index) => {
        const message = action.chat[index];
        return { index, message, rollback: structuredClone(message) };
    });
    for (const entry of touched) {
        for (const change of changes) {
            if (change.index !== entry.index) continue;
            const before = passageHistory(entry.message);
            const revision = textRevision(entry.message.mes);
            replacePassageRange(entry.message, change.from, change.to, change.inserted);
            if (change.undoHistory && sameMessage(before, change.undoHistory.after) && textRevision(entry.message.mes) === change.undoHistory.revision) {
                restorePassageHistory(entry.message, change.undoHistory.before);
            }
            change.history = { before, after: passageHistory(entry.message), revision };
        }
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
        const action = captureChat();
        if (!await finishOpenEdit() || !isCurrentChat(action)) return { applied: 0, results: [] };
        const plan = planManuscriptRevisions(action.chat, revisions);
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
        index: edit.index, from: edit.start, to: edit.end, text: edit.removed, removed: edit.inserted, undoHistory: edit.history,
    }));
    return applyBlockEditsUnlocked(reverse);
}

/** Reverts the newest selection edit of this chat. Resolves to the reverted change, or null. */
export async function undoSelectionEdit() {
    return locked(async () => {
        const key = captureSource(ctx()).key;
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
                    index: change.index, start: change.start, end: change.end, replacement: change.removed, expected: change.inserted, record: false, undoHistory: change.history,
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

export function registerCommands({ onToggle }) {
    // index.js registers /meownuscript at startup; this only hands it the loaded module's handler.
    return registerStoryCommand({ onToggle });
}

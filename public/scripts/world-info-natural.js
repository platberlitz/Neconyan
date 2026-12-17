// Neconyan: natural activation for World Info. It brings an eligible entry into a reply
// even when its keywords have not appeared, so new people, places and ideas can enter the
// story. Browser and server scans share these rules, and the server replays the same
// recorded random draws. Kept dependency-free apart from the shared eligibility rules.

import {
    getNaturalActivationRejection,
    worldInfoEntryIdentityKey,
    parseWorldInfoEntryIdentityKey,
} from './world-info-eligibility.js';

export const NATURAL_SETTINGS_KEY = 'world_info_natural';
export const NATURAL_REPLY_EXTRA_KEY = 'neconyan_natural_lore';
export const NATURAL_SETTINGS_VERSION = 1;
export const NATURAL_MODES = Object.freeze(['off', 'random', 'ai']);
export const NATURAL_KEYWORD_MODES = Object.freeze(['keep', 'replace']);
export const NATURAL_MODEL_SOURCES = Object.freeze(['profile', 'decision', 'main']);
export const NATURAL_LIMITS = Object.freeze({
    chance: Object.freeze({ min: 0, max: 100 }),
    maxEntries: Object.freeze({ min: 1, max: 3 }),
    repeatAfter: Object.freeze({ min: 0, max: 50 }),
});
export const NATURAL_REPLY_TRIGGERS = Object.freeze(['normal', 'continue', 'swipe', 'regenerate']);
export const NATURAL_GENTLE_INTRODUCTION_NOTE = '[Background the story can bring in when it fits. Introduce it gradually through the scene rather than all at once.]';

export const DEFAULT_NATURAL_SETTINGS = Object.freeze({
    version: NATURAL_SETTINGS_VERSION,
    mode: 'off',
    keywordMode: 'keep',
    chance: 15,
    maxEntries: 1,
    repeatAfter: 10,
    modelSource: 'profile',
    profileId: '',
    decisionPreset: '',
    reuseOnSwipe: true,
    gentleIntroduction: true,
});

const SETTING_KEYS = Object.freeze(Object.keys(DEFAULT_NATURAL_SETTINGS));
const MAX_TEXT = 200;

function clampInteger(value, { min, max }, fallback) {
    const number = typeof value === 'string' && value.trim() ? Number(value) : value;
    if (typeof number !== 'number' || !Number.isFinite(number)) {
        return fallback;
    }
    return Math.min(max, Math.max(min, Math.round(number)));
}

function pick(value, allowed, fallback) {
    return allowed.includes(value) ? value : fallback;
}

function cleanText(value) {
    return typeof value === 'string' ? value.trim().slice(0, MAX_TEXT) : '';
}

/**
 * A complete, clamped copy of the natural activation settings. Unknown or broken values fall
 * back to the defaults, so a stored object from an older or newer build never breaks a scan.
 * @param {unknown} value
 * @returns {typeof DEFAULT_NATURAL_SETTINGS}
 */
export function normalizeNaturalSettings(value) {
    const source = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
    const defaults = DEFAULT_NATURAL_SETTINGS;
    return {
        version: NATURAL_SETTINGS_VERSION,
        mode: pick(source.mode, NATURAL_MODES, defaults.mode),
        keywordMode: pick(source.keywordMode, NATURAL_KEYWORD_MODES, defaults.keywordMode),
        chance: clampInteger(source.chance, NATURAL_LIMITS.chance, defaults.chance),
        maxEntries: clampInteger(source.maxEntries, NATURAL_LIMITS.maxEntries, defaults.maxEntries),
        repeatAfter: clampInteger(source.repeatAfter, NATURAL_LIMITS.repeatAfter, defaults.repeatAfter),
        modelSource: pick(source.modelSource, NATURAL_MODEL_SOURCES, defaults.modelSource),
        profileId: cleanText(source.profileId),
        decisionPreset: cleanText(source.decisionPreset),
        reuseOnSwipe: typeof source.reuseOnSwipe === 'boolean' ? source.reuseOnSwipe : defaults.reuseOnSwipe,
        gentleIntroduction: typeof source.gentleIntroduction === 'boolean' ? source.gentleIntroduction : defaults.gentleIntroduction,
    };
}

/**
 * Strict check for settings carried in a server snapshot: exactly the normalised shape.
 * @param {unknown} value
 * @returns {boolean}
 */
export function isValidNaturalSettings(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        return false;
    }
    const keys = Object.keys(value);
    if (keys.length !== SETTING_KEYS.length || !SETTING_KEYS.every(key => Object.hasOwn(value, key))) {
        return false;
    }
    const normalized = normalizeNaturalSettings(value);
    return SETTING_KEYS.every(key => normalized[key] === value[key]);
}

/**
 * @param {unknown} settings
 * @returns {boolean} Whether natural activation can bring entries in at all.
 */
export function isNaturalActivationOn(settings) {
    return normalizeNaturalSettings(settings).mode !== 'off';
}

/**
 * Whether ordinary keyword matching gives way to natural activation for eligible entries.
 * @param {unknown} settings
 */
export function isNaturalKeywordReplacementOn(settings) {
    const normalized = normalizeNaturalSettings(settings);
    return normalized.mode !== 'off' && normalized.keywordMode === 'replace';
}

/**
 * A keyword policy: true means the entry's keywords no longer activate it because natural
 * activation brings it in instead. Entries excluded from natural activation keep their
 * keywords. Constant, sticky, decorated and forced entries never reach the keyword check.
 * @param {unknown} settings
 * @param {object} [context] From `createWorldInfoCardContext`.
 * @returns {(entry: object) => boolean}
 */
export function createNaturalKeywordPolicy(settings, context) {
    if (!isNaturalKeywordReplacementOn(settings)) {
        return () => false;
    }
    return entry => getNaturalActivationRejection(entry, context) === null;
}

function compareUid(a, b) {
    const left = Number(a);
    const right = Number(b);
    if (Number.isFinite(left) && Number.isFinite(right) && left !== right) {
        return left - right;
    }
    return a < b ? -1 : (a > b ? 1 : 0);
}

/**
 * Stable order for the natural pool, by lorebook name then entry UID, so the same recorded
 * draws pick the same entries on the browser and the server.
 * @param {{ book: string, uid: string }} a
 * @param {{ book: string, uid: string }} b
 */
export function compareNaturalCandidates(a, b) {
    if (a.book !== b.book) {
        return a.book < b.book ? -1 : 1;
    }
    return compareUid(a.uid, b.uid);
}

/**
 * The entries natural activation may offer this reply, in stable order.
 * @param {object[]} entries Prepared scan entries (with `world`).
 * @param {{ context?: object, recentKeys?: Iterable<string>, isBlocked?: (entry: object) => boolean }} [options]
 * @returns {{ key: string, book: string, uid: string, entry: object }[]}
 */
export function collectNaturalPool(entries, { context, recentKeys = [], isBlocked = () => false } = {}) {
    const recent = new Set(recentKeys);
    const seen = new Set();
    const pool = [];
    for (const entry of Array.isArray(entries) ? entries : []) {
        const key = worldInfoEntryIdentityKey(entry?.world, entry?.uid);
        if (!key || seen.has(key) || recent.has(key)) {
            continue;
        }
        if (getNaturalActivationRejection(entry, context) !== null || isBlocked(entry)) {
            continue;
        }
        seen.add(key);
        pool.push({ key, book: String(entry.world), uid: String(entry.uid), entry });
    }
    return pool.sort(compareNaturalCandidates);
}

function draw(random) {
    const value = random();
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value >= 1) {
        throw new RangeError('Natural activation random source must return a number from 0 up to 1.');
    }
    return value;
}

/**
 * Picks this reply's natural entries. One chance roll per reply (none at 0%, skipped at 100%),
 * then a partial Fisher-Yates shuffle without replacement up to `maxEntries`. A last
 * remaining slot needs no draw. Reused (swipe, continue) and AI-chosen keys skip the dice.
 * @param {object} options
 * @param {{ key: string }[]} options.pool From `collectNaturalPool`.
 * @param {unknown} options.settings
 * @param {() => number} [options.random]
 * @param {string[]|null} [options.reuseKeys]
 * @param {string[]|null} [options.chosenKeys] Keys an AI chooser picked (Let AI choose).
 * @returns {{ reason: string, selected: { key: string }[], draws: number }}
 */
export function selectNaturalEntries({ pool, settings, random = Math.random, reuseKeys = null, chosenKeys = null }) {
    const normalized = normalizeNaturalSettings(settings);
    const candidates = Array.isArray(pool) ? pool : [];
    const byKey = new Map(candidates.map(item => [item.key, item]));
    const fromKeys = keys => [...new Set(keys)].map(key => byKey.get(key)).filter(Boolean).slice(0, normalized.maxEntries);
    if (normalized.mode === 'off') {
        return { reason: 'off', selected: [], draws: 0 };
    }
    if (Array.isArray(reuseKeys)) {
        return { reason: 'reused', selected: fromKeys(reuseKeys), draws: 0 };
    }
    if (normalized.mode === 'ai') {
        if (Array.isArray(chosenKeys)) {
            return { reason: 'chosen', selected: fromKeys(chosenKeys), draws: 0 };
        }
        return { reason: candidates.length ? 'ai_unavailable' : 'empty_pool', selected: [], draws: 0 };
    }
    if (!candidates.length) {
        return { reason: 'empty_pool', selected: [], draws: 0 };
    }
    if (normalized.chance <= 0) {
        return { reason: 'chance_zero', selected: [], draws: 0 };
    }
    let draws = 0;
    if (normalized.chance < 100) {
        draws++;
        if (!(draw(random) * 100 < normalized.chance)) {
            return { reason: 'chance_missed', selected: [], draws };
        }
    }
    const order = candidates.slice();
    const count = Math.min(normalized.maxEntries, order.length);
    for (let index = 0; index < count; index++) {
        const remaining = order.length - index;
        if (remaining > 1) {
            draws++;
            const swap = index + Math.floor(draw(random) * remaining);
            [order[index], order[swap]] = [order[swap], order[index]];
        }
    }
    return { reason: 'selected', selected: order.slice(0, count), draws };
}

/**
 * The prompt text for a naturally introduced entry.
 * @param {string} content
 * @param {unknown} settings
 */
export function applyNaturalIntroduction(content, settings) {
    const text = String(content ?? '');
    return normalizeNaturalSettings(settings).gentleIntroduction && text.trim()
        ? `${NATURAL_GENTLE_INTRODUCTION_NOTE}\n${text}`
        : text;
}

/**
 * A choice 'Let AI choose' made for one reply: the fingerprint of its inputs and the keys it
 * picked (possibly none).
 * @param {unknown} value
 * @returns {value is { fingerprint: string, keys: string[] }}
 */
export function isValidNaturalChoice(value) {
    return Boolean(value && typeof value === 'object' && !Array.isArray(value)
        && Object.keys(value).sort().join() === 'fingerprint,keys'
        && typeof value.fingerprint === 'string' && /^[a-f0-9]{14}$/.test(value.fingerprint)
        && Array.isArray(value.keys) && value.keys.length <= NATURAL_LIMITS.maxEntries.max
        && value.keys.every(key => typeof key === 'string' && parseWorldInfoEntryIdentityKey(key) !== null)
        && new Set(value.keys).size === value.keys.length);
}

/**
 * @param {Iterable<unknown>} identities `[book, uid]` tuples or identity keys.
 * @param {unknown} [choice] The AI choice behind these entries, kept so a swipe with the same
 *  inputs can reuse it.
 * @returns {{ version: 1, entries: [string, string][], choice?: { fingerprint: string, keys: string[] } }}
 */
export function createNaturalReplyLore(identities, choice = null) {
    const entries = [];
    const seen = new Set();
    for (const item of identities ?? []) {
        const identity = Array.isArray(item) ? parseWorldInfoEntryIdentityKey(worldInfoEntryIdentityKey(item[0], item[1]))
            : parseWorldInfoEntryIdentityKey(item);
        const key = identity ? JSON.stringify(identity) : '';
        if (key && !seen.has(key)) {
            seen.add(key);
            entries.push(identity);
        }
    }
    return isValidNaturalChoice(choice)
        ? { version: 1, entries, choice: { fingerprint: choice.fingerprint, keys: [...choice.keys] } }
        : { version: 1, entries };
}

/**
 * The AI choice recorded on a reply, or null.
 * @param {object} message
 */
export function readNaturalReplyChoice(message) {
    const value = message?.extra?.[NATURAL_REPLY_EXTRA_KEY];
    return value && value.version === 1 && isValidNaturalChoice(value.choice)
        ? { fingerprint: value.choice.fingerprint, keys: [...value.choice.keys] }
        : null;
}

/**
 * Identity keys recorded on a reply, or an empty list.
 * @param {object} message
 * @returns {string[]}
 */
export function readNaturalReplyLore(message) {
    const value = message?.extra?.[NATURAL_REPLY_EXTRA_KEY];
    if (!value || value.version !== 1 || !Array.isArray(value.entries)) {
        return [];
    }
    return [...new Set(value.entries
        .map(item => Array.isArray(item) && item.length === 2 ? worldInfoEntryIdentityKey(item[0], item[1]) : '')
        .filter(Boolean))];
}

/**
 * Whether a reply carries a natural record (even an empty one).
 * @param {object} message
 */
export function hasNaturalReplyLore(message) {
    const value = message?.extra?.[NATURAL_REPLY_EXTRA_KEY];
    return Boolean(value && value.version === 1 && Array.isArray(value.entries));
}

function isAssistantReply(message) {
    return Boolean(message && typeof message === 'object' && !message.is_user && !message.is_system);
}

/**
 * Repeat protection and swipe reuse from the chat. The last `repeatAfter` completed assistant
 * replies block their natural entries. When the reply is a swipe, regeneration or
 * continuation of the last assistant message, that message is the one being replaced, so it
 * does not count. A continuation (or a swipe with reuse on) keeps exactly the entries that
 * reply recorded, including none, so it never draws new lore; a reply without a record
 * (natural activation was off) allows a fresh draw. With 'Let AI choose', a swipe does not
 * keep the entries outright: it offers the recorded choice, which the scan reuses only when
 * the conversation, the candidates' text and the settings still match (`reuseChoice`).
 * @param {object[]} messages Chat messages, oldest first.
 * @param {{ trigger?: string, settings?: unknown }} [options]
 * @returns {{ recentKeys: string[], reuseKeys: string[]|null, reuseChoice: { fingerprint: string, keys: string[] }|null }}
 */
export function getNaturalReplyHistory(messages, { trigger = 'normal', settings } = {}) {
    const normalized = normalizeNaturalSettings(settings);
    const list = Array.isArray(messages) ? messages : [];
    let end = list.length;
    let reuseKeys = null;
    let reuseChoice = null;
    if (['swipe', 'regenerate', 'continue'].includes(trigger) && isAssistantReply(list[end - 1])) {
        const last = list[end - 1];
        if (trigger === 'swipe' && normalized.reuseOnSwipe && normalized.mode === 'ai') {
            reuseChoice = readNaturalReplyChoice(last);
        } else if ((trigger === 'continue' || (trigger === 'swipe' && normalized.reuseOnSwipe))
            && hasNaturalReplyLore(last)) {
            reuseKeys = readNaturalReplyLore(last);
        }
        end--;
    }
    const recent = new Set();
    let counted = 0;
    for (let index = end - 1; index >= 0 && counted < normalized.repeatAfter; index--) {
        if (!isAssistantReply(list[index])) {
            continue;
        }
        counted++;
        for (const key of readNaturalReplyLore(list[index])) {
            recent.add(key);
        }
    }
    return { recentKeys: [...recent], reuseKeys, reuseChoice };
}

/**
 * Strict check for the natural part of a server snapshot.
 * @param {unknown} value
 */
export function isValidNaturalSnapshot(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        return false;
    }
    // Snapshots from before 'Let AI choose' carry no reuseChoice.
    const keys = Object.keys(value).sort().join(',');
    if (keys !== 'recentKeys,reuseKeys,settings' && keys !== 'recentKeys,reuseChoice,reuseKeys,settings') {
        return false;
    }
    const validKeys = list => Array.isArray(list) && list.length <= 5000
        && list.every(key => typeof key === 'string' && parseWorldInfoEntryIdentityKey(key) !== null);
    return isValidNaturalSettings(value.settings) && validKeys(value.recentKeys)
        && (value.reuseKeys === null || validKeys(value.reuseKeys))
        && (!Object.hasOwn(value, 'reuseChoice') || isValidNaturalChoice(value.reuseChoice));
}

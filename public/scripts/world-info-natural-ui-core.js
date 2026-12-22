// Neconyan: pure helpers for the natural activation settings and the per-card excluded
// entries picker. The DOM side lives in world-info-natural-ui.js, which is loaded lazily;
// world-info.js uses the move helper when an entry changes lorebook.

import { worldInfoEntryIdentityKey } from './world-info-eligibility.js';
import { getCardExclusionStatus, getEntryTitle, normalizeCardEntryExclusions, suggestCardEntryExclusions } from './world-info-card-exclusions.js';
import { NATURAL_KEYWORD_MODES, NATURAL_LIMITS, NATURAL_MODEL_SOURCES, NATURAL_MODES, normalizeNaturalSettings } from './world-info-natural.js';

export const EXCLUSION_PICKER_PAGE_SIZE = 150;
export const EXCLUSION_PREVIEW_LENGTH = 140;
export const LINKED_BOOKS_FILTER = '__linked__';

const STATUS_ORDER = Object.freeze({ changed: 0, missing: 1, ok: 2 });

function cleanText(value) {
    if (typeof value === 'number' && Number.isFinite(value)) {
        return String(value);
    }
    return typeof value === 'string' ? value : '';
}

/**
 * Lower-cased, accent-free text for search.
 * @param {unknown} value
 */
export function foldPickerText(value) {
    return cleanText(value).normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

/**
 * A one-line preview of an entry's content.
 * @param {unknown} content
 * @param {number} [max]
 */
export function getEntryPreview(content, max = EXCLUSION_PREVIEW_LENGTH) {
    const text = cleanText(content).replace(/\s+/g, ' ').trim();
    if (text.length <= max) {
        return text;
    }
    return `${text.slice(0, Math.max(0, max - 1)).trimEnd()}\u2026`;
}

/**
 * Splits the lorebook list into this card's linked books (in link order) and every other book.
 * Linked books that no longer exist are left out.
 * @param {unknown[]} allBooks
 * @param {unknown[]} linkedBooks
 * @returns {{ linked: string[], other: string[] }}
 */
export function orderPickerBooks(allBooks, linkedBooks) {
    const all = [...new Set((Array.isArray(allBooks) ? allBooks : []).map(cleanText).filter(Boolean))];
    const available = new Set(all);
    const linked = [...new Set((Array.isArray(linkedBooks) ? linkedBooks : []).map(cleanText).filter(name => available.has(name)))];
    const linkedSet = new Set(linked);
    return { linked, other: all.filter(name => !linkedSet.has(name)) };
}

function entryList(entries) {
    if (Array.isArray(entries)) {
        return entries.filter(entry => entry && typeof entry === 'object');
    }
    return entries && typeof entries === 'object' ? Object.values(entries).filter(entry => entry && typeof entry === 'object') : [];
}

function compareEntries(a, b) {
    const left = Number(a.displayIndex);
    const right = Number(b.displayIndex);
    const leftOrder = Number.isFinite(left) ? left : Number.MAX_SAFE_INTEGER;
    const rightOrder = Number.isFinite(right) ? right : Number.MAX_SAFE_INTEGER;
    if (leftOrder !== rightOrder) {
        return leftOrder - rightOrder;
    }
    return Number(a.uid) - Number(b.uid);
}

/**
 * One row per entry of each loaded book, plus a 'missing' row for every remembered exclusion
 * whose entry or book is gone.
 * @param {{ books?: { name: string, entries: object|object[] }[], stored?: { book: string, uid: string, title?: string }[] }} options
 * @returns {{ key: string, book: string, uid: string, title: string, storedTitle: string, preview: string, keys: string, status: 'ok'|'changed'|'missing', stored: boolean, order: number }[]}
 */
export function buildExclusionPickerRows({ books = [], stored = [] } = {}) {
    const storedByKey = new Map();
    for (const item of Array.isArray(stored) ? stored : []) {
        const key = worldInfoEntryIdentityKey(item?.book, item?.uid);
        if (key && !storedByKey.has(key)) {
            storedByKey.set(key, item);
        }
    }
    const rows = [];
    const seen = new Set();
    let order = 0;
    for (const book of Array.isArray(books) ? books : []) {
        const name = cleanText(book?.name);
        if (!name) {
            continue;
        }
        for (const entry of entryList(book.entries).sort(compareEntries)) {
            const key = worldInfoEntryIdentityKey(name, entry.uid);
            if (!key || seen.has(key)) {
                continue;
            }
            seen.add(key);
            const remembered = storedByKey.get(key);
            rows.push({
                key,
                book: name,
                uid: cleanText(entry.uid),
                title: getEntryTitle(entry),
                storedTitle: cleanText(remembered?.title),
                preview: getEntryPreview(entry.content),
                keys: Array.isArray(entry.key) ? entry.key.map(cleanText).filter(Boolean).join(', ') : '',
                status: remembered ? getCardExclusionStatus(remembered, entry) : 'ok',
                stored: Boolean(remembered),
                order: order++,
            });
        }
    }
    for (const [key, item] of storedByKey) {
        if (seen.has(key)) {
            continue;
        }
        rows.push({
            key,
            book: cleanText(item.book),
            uid: cleanText(item.uid),
            title: cleanText(item.title),
            storedTitle: cleanText(item.title),
            preview: '',
            keys: '',
            status: 'missing',
            stored: true,
            order: order++,
        });
    }
    return rows;
}

/**
 * Rows to show for the current search and filters. Remembered exclusions that need a look
 * ('changed' or 'missing') ignore the lorebook filter, so they are never hidden by it.
 * @param {ReturnType<typeof buildExclusionPickerRows>} rows
 * @param {{ query?: string, books?: Iterable<string>|null, excludedOnly?: boolean, selected?: Set<string> }} [options]
 */
export function filterExclusionPickerRows(rows, { query = '', books = null, excludedOnly = false, selected = new Set() } = {}) {
    const words = foldPickerText(query).split(/\s+/).filter(Boolean);
    const scope = books ? new Set(books) : null;
    return (Array.isArray(rows) ? rows : []).filter(row => {
        if (excludedOnly && !selected.has(row.key)) {
            return false;
        }
        if (scope && !scope.has(row.book) && row.status === 'ok') {
            return false;
        }
        if (!words.length) {
            return true;
        }
        const haystack = foldPickerText([row.title, row.book, row.keys, row.preview, row.storedTitle].join(' '));
        return words.every(word => haystack.includes(word));
    });
}

/**
 * Flagged rows first, then by lorebook order and the entries' own order.
 * @param {ReturnType<typeof buildExclusionPickerRows>} rows
 * @param {{ bookOrder?: string[] }} [options]
 */
export function sortExclusionPickerRows(rows, { bookOrder = [] } = {}) {
    const bookIndex = new Map((Array.isArray(bookOrder) ? bookOrder : []).map((name, index) => [name, index]));
    const position = name => bookIndex.has(name) ? bookIndex.get(name) : Number.MAX_SAFE_INTEGER;
    return [...(Array.isArray(rows) ? rows : [])].sort((a, b) => (STATUS_ORDER[a.status] - STATUS_ORDER[b.status])
        || (position(a.book) - position(b.book))
        || (a.order - b.order));
}

/**
 * The exclusions to save: every chosen row with its current title, so a later title change can be noticed.
 * @param {ReturnType<typeof buildExclusionPickerRows>} rows
 * @param {Iterable<string>} selected Identity keys
 * @returns {{ book: string, uid: string, title: string }[]}
 */
export function buildExclusionSelection(rows, selected) {
    const chosen = new Set(selected ?? []);
    const result = [];
    for (const row of Array.isArray(rows) ? rows : []) {
        if (chosen.has(row.key)) {
            chosen.delete(row.key);
            result.push({ book: row.book, uid: row.uid, title: row.title || row.storedTitle });
        }
    }
    return result;
}

/**
 * Suggestions for this card from its linked lorebooks, leaving out entries it already excludes.
 * @param {{ names?: unknown[], books?: { name: string, entries: object|object[] }[], excludedKeys?: Iterable<string> }} options
 */
export function buildPickerSuggestions({ names = [], books = [], excludedKeys = [] } = {}) {
    const entries = [];
    for (const book of Array.isArray(books) ? books : []) {
        const name = cleanText(book?.name);
        if (!name) {
            continue;
        }
        for (const entry of entryList(book.entries).sort(compareEntries)) {
            entries.push({ ...entry, book: name });
        }
    }
    return suggestCardEntryExclusions({ names, entries, excluded: excludedKeys }).map(item => ({
        ...item,
        key: worldInfoEntryIdentityKey(item.book, item.uid),
    }));
}

/**
 * Follows an entry moved to another lorebook: every card that excluded it keeps excluding it
 * under its new book and UID.
 * @param {unknown} store
 * @param {unknown} fromBook
 * @param {unknown} fromUid
 * @param {unknown} toBook
 * @param {unknown} toUid
 */
export function moveEntryInCardExclusions(store, fromBook, fromUid, toBook, toUid) {
    const current = normalizeCardEntryExclusions(store);
    const from = worldInfoEntryIdentityKey(fromBook, fromUid);
    const to = worldInfoEntryIdentityKey(toBook, toUid);
    if (!from || !to || from === to) {
        return current;
    }
    const target = { book: cleanText(toBook), uid: cleanText(toUid) };
    return normalizeCardEntryExclusions({
        ...current,
        cards: current.cards.map(card => ({
            avatar: card.avatar,
            entries: card.entries.map(entry => worldInfoEntryIdentityKey(entry.book, entry.uid) === from ? { ...entry, ...target } : entry),
        })),
    });
}

/**
 * Which groups of natural activation controls apply to these settings.
 * @param {unknown} settings
 */
export function getNaturalControlVisibility(settings) {
    const { mode, modelSource } = normalizeNaturalSettings(settings);
    const on = mode !== 'off';
    const ai = mode === 'ai';
    return {
        on,
        random: mode === 'random',
        ai,
        profile: ai && modelSource === 'profile',
        decision: ai && modelSource === 'decision',
        main: ai && modelSource === 'main',
    };
}

const NUMBER_FIELDS = Object.freeze({ chance: NATURAL_LIMITS.chance, maxEntries: NATURAL_LIMITS.maxEntries, repeatAfter: NATURAL_LIMITS.repeatAfter });
const CHOICE_FIELDS = Object.freeze({ mode: NATURAL_MODES, keywordMode: NATURAL_KEYWORD_MODES, modelSource: NATURAL_MODEL_SOURCES });
const BOOLEAN_FIELDS = Object.freeze(['reuseOnSwipe', 'gentleIntroduction']);
const TEXT_FIELDS = Object.freeze(['profileId', 'decisionPreset']);

export const NATURAL_FORM_FIELDS = Object.freeze([...Object.keys(CHOICE_FIELDS), ...Object.keys(NUMBER_FIELDS), ...BOOLEAN_FIELDS, ...TEXT_FIELDS]);

/**
 * Turns one form control's value into a settings patch, or null when the value is unusable
 * (an empty or unknown choice, a number that is not a number).
 * @param {string} field
 * @param {unknown} value Raw value: a string from a select or number input, a boolean from a checkbox.
 * @returns {object|null}
 */
export function readNaturalFormField(field, value) {
    if (Object.hasOwn(CHOICE_FIELDS, field)) {
        return CHOICE_FIELDS[field].includes(value) ? { [field]: value } : null;
    }
    if (Object.hasOwn(NUMBER_FIELDS, field)) {
        const text = cleanText(value).trim();
        const number = text ? Number(text) : NaN;
        if (!Number.isFinite(number)) {
            return null;
        }
        const { min, max } = NUMBER_FIELDS[field];
        return { [field]: Math.min(max, Math.max(min, Math.round(number))) };
    }
    if (BOOLEAN_FIELDS.includes(field)) {
        return { [field]: value === true || value === 'true' };
    }
    if (TEXT_FIELDS.includes(field)) {
        return { [field]: cleanText(value).trim() };
    }
    return null;
}

/**
 * The value each form control shows for these settings.
 * @param {unknown} settings
 * @returns {Record<string, string|boolean>}
 */
export function getNaturalFormValues(settings) {
    const normalized = normalizeNaturalSettings(settings);
    const values = {};
    for (const field of NATURAL_FORM_FIELDS) {
        const value = normalized[field];
        values[field] = typeof value === 'boolean' ? value : String(value);
    }
    return values;
}

/**
 * Whether a decision preset calls an online service, which needs an API key. Local ones do not.
 * @param {{ endpoint: string }|null|undefined} preset
 */
export function decisionPresetNeedsKey(preset) {
    return Boolean(preset) && !['127.0.0.1', 'localhost', '[::1]'].includes(new URL(preset.endpoint).hostname);
}

/**
 * What the read-only model line says for these settings, before translation.
 * @param {unknown} settings
 * @param {{ profiles?: { id: string, name?: string, model?: string }[], presets?: { id: string, shortLabel?: string, label?: string, model?: string }[], mainModel?: string }} [sources]
 * @returns {{ state: 'ready'|'choose'|'missing', source: 'profile'|'decision'|'main', model: string, name: string }}
 */
export function describeNaturalModel(settings, { profiles = [], presets = [], mainModel = '' } = {}) {
    const { modelSource, profileId, decisionPreset } = normalizeNaturalSettings(settings);
    if (modelSource === 'profile') {
        if (!profileId) {
            return { state: 'choose', source: modelSource, model: '', name: '' };
        }
        const profile = (Array.isArray(profiles) ? profiles : []).find(item => item?.id === profileId);
        return profile
            ? { state: 'ready', source: modelSource, model: cleanText(profile.model).trim(), name: cleanText(profile.name).trim() || profileId }
            : { state: 'missing', source: modelSource, model: '', name: profileId };
    }
    if (modelSource === 'decision') {
        if (!decisionPreset) {
            return { state: 'choose', source: modelSource, model: '', name: '' };
        }
        const preset = (Array.isArray(presets) ? presets : []).find(item => item?.id === decisionPreset);
        return preset
            ? { state: 'ready', source: modelSource, model: cleanText(preset.model), name: cleanText(preset.shortLabel || preset.label) }
            : { state: 'missing', source: modelSource, model: '', name: decisionPreset };
    }
    const model = cleanText(mainModel).trim();
    return { state: model ? 'ready' : 'choose', source: 'main', model, name: '' };
}

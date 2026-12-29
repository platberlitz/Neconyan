/**
 * Validation, real-model defaults and plain-word labels for Scratchpad lorebook
 * activation settings. Kept free of DOM imports; the only core import is the pure
 * `parseWorldInfoKeyRegex` from `../world-info-scan-core.js`, so both browser
 * modules and tests can load it cleanly.
 */
import { parseWorldInfoKeyRegex } from '../world-info-scan-core.js';
import { uiText } from '../ui-text.js';
import { formatLocaleSlots } from '../localization-format.js';

export const LOREBOOK_POSITIONS = Object.freeze({
    0: 'Before Char Defs',
    1: 'After Char Defs',
    2: 'Before AN',
    3: 'After AN',
    4: 'At Depth',
    5: 'Before EM',
    6: 'After EM',
    7: 'Outlet',
});

export const LOREBOOK_ROLES = Object.freeze({
    0: 'System',
    1: 'User',
    2: 'Assistant',
});

export const LOREBOOK_SELECTIVE_LOGIC = Object.freeze({
    0: 'AND ANY',
    1: 'NOT ALL',
    2: 'NOT ANY',
    3: 'AND ALL',
});

export const LOREBOOK_ACTIVATION_FIELDS = Object.freeze([
    'keys',
    'keysecondary',
    'selective',
    'selectiveLogic',
    'constant',
    'probability',
    'useProbability',
    'order',
    'position',
    'role',
    'outletName',
    'depth',
    'scanDepth',
    'caseSensitive',
    'matchWholeWords',
    'excludeRecursion',
    'preventRecursion',
    'delayUntilRecursion',
    'group',
    'groupOverride',
    'groupWeight',
    'useGroupScoring',
    'ignoreBudget',
    'sticky',
    'cooldown',
    'delay',
    'disable',
]);

// Activation fields beyond the legacy keys/constant fields handled by formatEntry.
export const EXTRA_ACTIVATION_FIELDS = Object.freeze(
    LOREBOOK_ACTIVATION_FIELDS.filter(field => field !== 'keys' && field !== 'constant'),
);

export const LOREBOOK_EDITABLE_FIELDS = Object.freeze([
    'title',
    'content',
    ...LOREBOOK_ACTIVATION_FIELDS,
]);

// Storage keys a proposal can never set or clear: edits keep the entry's own value.
export const LOREBOOK_PRESERVED_FIELDS = Object.freeze(['agentBlacklisted', 'excludeNaturalActivation', 'characterFilter']);

// Proposal field name -> storage key on a World Info entry (public/scripts/world-info-entry.js).
export const LOREBOOK_STORAGE_KEY = Object.freeze({
    title: 'comment',
    keys: 'key',
    content: 'content',
    keysecondary: 'keysecondary',
    selective: 'selective',
    selectiveLogic: 'selectiveLogic',
    constant: 'constant',
    probability: 'probability',
    useProbability: 'useProbability',
    order: 'order',
    position: 'position',
    role: 'role',
    outletName: 'outletName',
    depth: 'depth',
    scanDepth: 'scanDepth',
    caseSensitive: 'caseSensitive',
    matchWholeWords: 'matchWholeWords',
    excludeRecursion: 'excludeRecursion',
    preventRecursion: 'preventRecursion',
    delayUntilRecursion: 'delayUntilRecursion',
    group: 'group',
    groupOverride: 'groupOverride',
    groupWeight: 'groupWeight',
    useGroupScoring: 'useGroupScoring',
    ignoreBudget: 'ignoreBudget',
    sticky: 'sticky',
    cooldown: 'cooldown',
    delay: 'delay',
    disable: 'disable',
});

// Matches newWorldInfoEntryDefinition in public/scripts/world-info-entry.js.
export const LOREBOOK_FIELD_DEFAULTS = Object.freeze({
    title: '',
    keys: Object.freeze([]),
    content: '',
    keysecondary: Object.freeze([]),
    selective: true,
    selectiveLogic: 0,
    constant: false,
    probability: 100,
    useProbability: true,
    order: 100,
    position: 0,
    role: 0,
    outletName: '',
    depth: 4,
    scanDepth: null,
    caseSensitive: null,
    matchWholeWords: null,
    excludeRecursion: false,
    preventRecursion: false,
    delayUntilRecursion: 0,
    group: '',
    groupOverride: false,
    groupWeight: 100,
    useGroupScoring: null,
    ignoreBudget: false,
    sticky: null,
    cooldown: null,
    delay: null,
    disable: false,
});

// Labels matching the lorebook editor controls in public/index.html.
export const LOREBOOK_FIELD_LABELS = Object.freeze({
    keys: 'Primary Keywords',
    keysecondary: 'Optional Filter',
    selective: 'Selective',
    selectiveLogic: 'Logic',
    constant: 'Constant',
    probability: 'Trigger probability',
    useProbability: 'Use Probability',
    order: 'Order',
    position: 'Position',
    role: 'Role',
    outletName: 'Outlet Name',
    depth: 'Depth',
    scanDepth: 'Scan Depth',
    caseSensitive: 'Case-Sensitive',
    matchWholeWords: 'Whole Words',
    excludeRecursion: 'Non-recursable',
    preventRecursion: 'Prevent further recursion',
    delayUntilRecursion: 'Delay until recursion',
    group: 'Inclusion Group',
    groupOverride: 'Prioritize',
    groupWeight: 'Group Weight',
    useGroupScoring: 'Group Scoring',
    ignoreBudget: 'Ignore budget',
    sticky: 'Sticky',
    cooldown: 'Cooldown',
    delay: 'Delay',
    disable: 'Status',
});

const MAX_LIST_ITEMS = 200;
const MAX_KEY_LENGTH = 500;
const MAX_GROUP_LENGTH = 300;
const MAX_OUTLET_LENGTH = 120;

const ALLOWED_ADD_KEYS = new Set(['type', 'action', 'book', 'reason', 'uid', ...LOREBOOK_EDITABLE_FIELDS]);
const ALLOWED_EDIT_KEYS = new Set(['type', 'action', 'book', 'uid', 'reason', ...LOREBOOK_EDITABLE_FIELDS]);
const ALLOWED_DELETE_KEYS = new Set(['type', 'action', 'book', 'uid', 'reason', 'content']);

function isStrictInteger(value) {
    return typeof value === 'number' && Number.isInteger(value);
}

function keywordLengthMessage(label) {
    return `Each keyword in ${label} must be ${MAX_KEY_LENGTH} characters or fewer.`;
}

function keywordLengthCaption(field) {
    return { kind: 'keyword-length', field, limit: MAX_KEY_LENGTH };
}

function keywordCountMessage(label) {
    return formatLocaleSlots(uiText('${0} cannot have more than ${1} items.'), label, MAX_LIST_ITEMS);
}

function validateKeywordArray(value, field, { allowCommaString = false } = {}, fail) {
    const label = field === 'keys' ? 'Lorebook keys' : 'Lorebook keysecondary';
    const tooLong = () => fail(keywordLengthMessage(label), keywordLengthCaption(field));
    if (allowCommaString && typeof value === 'string') {
        const list = splitLorebookKeywords(value);
        if (list.length > MAX_LIST_ITEMS) fail(keywordCountMessage(label));
        if (list.some(item => item.length > MAX_KEY_LENGTH)) tooLong();
        return list;
    }
    if (!Array.isArray(value)) fail(formatLocaleSlots(uiText('${0} must be a list of strings.'), label));
    if (value.length > MAX_LIST_ITEMS) fail(keywordCountMessage(label));
    const clean = [];
    for (const item of value) {
        if (typeof item !== 'string') fail(formatLocaleSlots(uiText('${0} must contain only strings.'), label));
        const trimmed = item.trim();
        if (trimmed.length > MAX_KEY_LENGTH) tooLong();
        if (trimmed) clean.push(trimmed);
    }
    return clean;
}

function isItemEnd(value, at) {
    while (at < value.length && /\s/.test(value[at])) at += 1;
    return at >= value.length || value[at] === ',';
}

function isItemStart(value, at) {
    while (at > 0 && /\s/.test(value[at - 1])) at -= 1;
    return at === 0 || value[at - 1] === ',';
}

/**
 * True when the slice `[from, to)` ends with a stored keyword that begins after
 * one of its commas, so the slice is two keywords rather than one regex.
 */
function endsOnStoredKeyword(value, from, to, stored) {
    return stored.some(key => {
        const start = to - key.length;
        return start > from && isItemStart(value, start) && value.startsWith(key, start);
    });
}

/**
 * Splits a comma-separated keyword string or Keys line with the rule the World
 * Info editor documents: parts are separated by commas, a `/regex/flags` part
 * may contain commas, and a slash inside a plain keyword is ordinary. A
 * slash-delimited part counts as a regex only when it stands alone and the
 * whole slice compiles.
 *
 * `storedKeys` are the keywords the line was written from. One that still stands
 * alone on the line is taken whole, so `/me` and `/gm` stored as two keywords stay
 * two although `/me, /gm` also reads as one regex. New text is read by the
 * documented rule alone.
 */
export function splitLorebookKeywords(line, storedKeys = []) {
    const value = String(line ?? '');
    const stored = [...new Set((Array.isArray(storedKeys) ? storedKeys : []).map(key => String(key).trim()).filter(Boolean))];
    // Items are looked up whole, so a long line costs no more than before.
    const whole = new Set(stored.filter(key => !key.includes(',')));
    const spanning = stored.filter(key => key.includes(',') && parseWorldInfoKeyRegex(key));
    // Only a key that contains a slash can end a regex slice after a comma.
    const tails = stored.filter(key => key.includes('/'));
    const keys = [];
    let index = 0;
    while (index < value.length) {
        while (index < value.length && /\s/.test(value[index])) index += 1;
        if (index >= value.length) break;
        const comma = value.indexOf(',', index);
        const item = (comma < 0 ? value.slice(index) : value.slice(index, comma)).trim();
        const anchor = spanning.find(key => value.startsWith(key, index) && isItemEnd(value, index + key.length))
            ?? (whole.has(item) ? item : undefined);
        if (anchor) {
            keys.push(anchor);
            const after = value.indexOf(',', index + anchor.length);
            index = after < 0 ? value.length : after + 1;
            continue;
        }
        let end = -1;
        if (value[index] === '/') {
            let escaped = false;
            for (let cursor = index + 1; cursor < value.length; cursor += 1) {
                if (escaped) { escaped = false; continue; }
                if (value[cursor] === '\\') { escaped = true; continue; }
                if (value[cursor] === '/') { end = cursor; break; }
            }
        }
        if (end >= 0) {
            let flagEnd = end + 1;
            while (flagEnd < value.length && 'gimsuy'.includes(value[flagEnd])) flagEnd += 1;
            const candidate = value.slice(index, flagEnd);
            const next = value.slice(flagEnd).trimStart()[0];
            if (parseWorldInfoKeyRegex(candidate) && (next === undefined || next === ',') && !endsOnStoredKeyword(value, index, flagEnd, tails)) {
                keys.push(candidate);
                const after = value.indexOf(',', flagEnd);
                index = after < 0 ? value.length : after + 1;
                continue;
            }
        }
        if (item) keys.push(item);
        index = comma < 0 ? value.length : comma + 1;
    }
    return keys;
}

/**
 * Applies the proposed-key limit to the keywords an edited Keys line added or
 * changed. `fallbackKeys` is a multiset keyed on the trimmed text: each matching
 * occurrence is exempt once and keeps its stored spelling. The 200-key cap only
 * refuses growth past the stored entry's own count.
 */
export function validateEditedLorebookKeywords(keys, fallbackKeys, storedCount = 0, fail) {
    const remaining = new Map();
    for (const key of Array.isArray(fallbackKeys) ? fallbackKeys : []) {
        const trimmed = String(key).trim();
        const originals = remaining.get(trimmed) ?? [];
        originals.push(key);
        remaining.set(trimmed, originals);
    }
    if (keys.length > MAX_LIST_ITEMS && keys.length > storedCount) {
        fail(keywordCountMessage('Lorebook keys'));
    }
    const result = [];
    for (const key of keys) {
        const originals = remaining.get(key);
        if (originals?.length) {
            result.push(originals.shift());
            continue;
        }
        if (key.length > MAX_KEY_LENGTH) fail(keywordLengthMessage('Lorebook keys'), keywordLengthCaption('keys'));
        result.push(key);
    }
    return result;
}

function validateBoolean(value, name, fail) {
    if (typeof value !== 'boolean') fail(`Lorebook ${name} must be true or false.`);
    return value;
}

function validateTriStateBoolean(value, name, fail) {
    if (value !== null && typeof value !== 'boolean') {
        fail(`Lorebook ${name} must be true, false, or null to use the book default.`);
    }
    return value;
}

function validateIntegerRange(value, name, min, max, fail) {
    if (!isStrictInteger(value) || value < min || value > max) {
        fail(`Lorebook ${name} must be a whole number from ${min} to ${max}.`);
    }
    return value;
}

function validateNullableIntegerRange(value, name, min, max, defaultLabel, fail) {
    if (value === null) return null;
    if (!isStrictInteger(value) || value < min || value > max) {
        fail(`Lorebook ${name} must be a whole number from ${min} to ${max}, or null for ${defaultLabel}.`,
            { kind: 'lorebook-nullable-range', field: name, min, max, defaultKind: defaultLabel === 'off' ? 'off' : 'default' });
    }
    return value;
}

/**
 * Validates one activation setting on a lorebook add/edit proposal.
 * Rejects wrong types, unknown enum values and out-of-range numbers without coercion.
 */
export function validateLorebookField(field, value, fail) {
    switch (field) {
        case 'keys':
            return validateKeywordArray(value, 'keys', { allowCommaString: true }, fail);
        case 'keysecondary':
            return validateKeywordArray(value, 'keysecondary', { allowCommaString: false }, fail);
        case 'selective':
        case 'constant':
        case 'useProbability':
        case 'excludeRecursion':
        case 'preventRecursion':
        case 'groupOverride':
        case 'ignoreBudget':
        case 'disable':
            return validateBoolean(value, field, fail);
        case 'caseSensitive':
        case 'matchWholeWords':
        case 'useGroupScoring':
            return validateTriStateBoolean(value, field, fail);
        case 'selectiveLogic':
            if (!isStrictInteger(value) || !Object.hasOwn(LOREBOOK_SELECTIVE_LOGIC, value)) {
                fail('Lorebook selectiveLogic must be 0 (AND ANY), 1 (NOT ALL), 2 (NOT ANY) or 3 (AND ALL).');
            }
            return value;
        case 'probability':
            return validateIntegerRange(value, 'probability', 0, 100, fail);
        case 'order':
            return validateIntegerRange(value, 'order', 0, 9999, fail);
        case 'position':
            if (!isStrictInteger(value) || !Object.hasOwn(LOREBOOK_POSITIONS, value)) {
                fail('Lorebook position must be an integer from 0 to 7.');
            }
            return value;
        case 'role':
            if (value === null) return null;
            if (!isStrictInteger(value) || !Object.hasOwn(LOREBOOK_ROLES, value)) {
                fail('Lorebook role must be 0 (System), 1 (User), 2 (Assistant) or null.');
            }
            return value;
        case 'outletName':
            if (typeof value !== 'string' || value.length > MAX_OUTLET_LENGTH) {
                fail(`Lorebook outletName must be text up to ${MAX_OUTLET_LENGTH} characters.`, { kind: 'outletName-length', limit: MAX_OUTLET_LENGTH });
            }
            return value.trim();
        case 'depth':
            return validateIntegerRange(value, 'depth', 0, 1000, fail);
        case 'scanDepth':
            return validateNullableIntegerRange(value, 'scanDepth', 0, 1000, 'the book default', fail);
        case 'delayUntilRecursion':
            if (typeof value === 'boolean') return value;
            if (isStrictInteger(value) && value >= 0 && value <= 1000) return value;
            fail('Lorebook delayUntilRecursion must be false, true, or a whole number from 0 to 1000.');
            return false;
        case 'group':
            if (typeof value !== 'string' || value.length > MAX_GROUP_LENGTH) {
                fail(`Lorebook group must be text up to ${MAX_GROUP_LENGTH} characters.`, { kind: 'group-length', limit: MAX_GROUP_LENGTH });
            }
            return value.trim();
        case 'groupWeight':
            return validateIntegerRange(value, 'groupWeight', 1, 999999, fail);
        case 'sticky':
            return validateNullableIntegerRange(value, 'sticky', 1, 10000, 'off', fail);
        case 'cooldown':
            return validateNullableIntegerRange(value, 'cooldown', 1, 10000, 'off', fail);
        case 'delay':
            return validateNullableIntegerRange(value, 'delay', 1, 10000, 'off', fail);
        default:
            fail(`Unsupported lorebook field: ${field}.`);
            return undefined;
    }
}

/**
 * Checks that a lorebook proposal contains no unknown or disallowed keys for its action.
 */
export function assertAllowedLorebookKeys(value, action, fail) {
    const allowed = action === 'add' ? ALLOWED_ADD_KEYS : action === 'edit' ? ALLOWED_EDIT_KEYS : ALLOWED_DELETE_KEYS;
    for (const key of Object.keys(value)) {
        if (!allowed.has(key)) fail(`Unsupported lorebook field: ${key}.`);
    }
}

/**
 * Reads a field's current effective value from a stored World Info entry,
 * matching the real editor and template defaults when absent.
 */
export function readLorebookField(entry, field) {
    const storageKey = LOREBOOK_STORAGE_KEY[field];
    const raw = entry?.[storageKey];
    switch (field) {
        case 'title':
            return String(raw ?? '').trim();
        case 'content':
            return String(raw ?? '');
        case 'keys':
        case 'keysecondary':
            return Array.isArray(raw) ? raw.map(item => String(item ?? '').trim()).filter(Boolean) : [];
        case 'selective':
            return raw === undefined ? true : Boolean(raw);
        case 'useProbability':
            return raw === undefined ? true : Boolean(raw);
        case 'constant':
        case 'excludeRecursion':
        case 'preventRecursion':
        case 'groupOverride':
        case 'ignoreBudget':
        case 'disable':
            return Boolean(raw);
        case 'caseSensitive':
        case 'matchWholeWords':
        case 'useGroupScoring':
            return typeof raw === 'boolean' ? raw : null;
        case 'selectiveLogic':
            return Number.isInteger(raw) && Object.hasOwn(LOREBOOK_SELECTIVE_LOGIC, raw) ? raw : LOREBOOK_FIELD_DEFAULTS.selectiveLogic;
        case 'probability':
            return typeof raw === 'number' && Number.isFinite(raw) ? raw : LOREBOOK_FIELD_DEFAULTS.probability;
        case 'order':
            return typeof raw === 'number' && Number.isFinite(raw) ? raw : LOREBOOK_FIELD_DEFAULTS.order;
        case 'position':
            return Number.isInteger(raw) && Object.hasOwn(LOREBOOK_POSITIONS, raw) ? raw : LOREBOOK_FIELD_DEFAULTS.position;
        case 'role':
            return raw === null ? null : (Number.isInteger(raw) && Object.hasOwn(LOREBOOK_ROLES, raw) ? raw : LOREBOOK_FIELD_DEFAULTS.role);
        case 'outletName':
            return String(raw ?? '').trim();
        case 'depth':
            return typeof raw === 'number' && Number.isFinite(raw) ? raw : LOREBOOK_FIELD_DEFAULTS.depth;
        case 'scanDepth':
            return typeof raw === 'number' && Number.isFinite(raw) ? raw : null;
        case 'delayUntilRecursion':
            if (raw === true) return 1;
            if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) return Math.floor(raw);
            return 0;
        case 'group':
            return String(raw ?? '').trim();
        case 'groupWeight':
            return typeof raw === 'number' && Number.isFinite(raw) ? raw : LOREBOOK_FIELD_DEFAULTS.groupWeight;
        case 'sticky':
        case 'cooldown':
        case 'delay':
            return typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? raw : null;
        default:
            return raw;
    }
}

function normaliseForCompare(field, value) {
    if (field === 'delayUntilRecursion') {
        if (value === true) return 1;
        if (typeof value === 'number' && Number.isFinite(value) && value > 0) return Math.floor(value);
        return 0;
    }
    return value;
}

export function lorebookFieldEqual(field, left, right) {
    const a = normaliseForCompare(field, left);
    const b = normaliseForCompare(field, right);
    if (Array.isArray(a) && Array.isArray(b)) {
        return a.length === b.length && a.every((item, index) => item === b[index]);
    }
    return a === b;
}

/**
 * Formats one activation field value in plain words matching the lorebook editor.
 * `formatter` replaces these English words with a translation while the field
 * and its raw value are still known.
 */
export function formatLorebookFieldValue(field, value, formatter = null) {
    if (typeof formatter === 'function') return formatter(field, value);
    switch (field) {
        case 'keys':
        case 'keysecondary':
            return Array.isArray(value) && value.length ? value.join(', ') : 'None';
        case 'selective':
        case 'useProbability':
        case 'excludeRecursion':
        case 'preventRecursion':
        case 'groupOverride':
        case 'ignoreBudget':
            return value ? 'Yes' : 'No';
        case 'constant':
            return value ? 'Always active' : 'Keyword-triggered';
        case 'disable':
            return value ? 'Disabled' : 'Enabled';
        case 'caseSensitive':
        case 'matchWholeWords':
        case 'useGroupScoring':
            return value === null ? 'Use global' : value ? 'Yes' : 'No';
        case 'selectiveLogic':
            return LOREBOOK_SELECTIVE_LOGIC[value] ?? String(value);
        case 'probability':
            return `${value}%`;
        case 'position':
            return LOREBOOK_POSITIONS[value] ?? String(value);
        case 'role':
            return value === null ? 'Unset' : (LOREBOOK_ROLES[value] ?? String(value));
        case 'outletName':
        case 'group':
            return value ? String(value) : 'None';
        case 'scanDepth':
            return value === null ? 'Use global setting' : String(value);
        case 'delayUntilRecursion': {
            const level = normaliseForCompare('delayUntilRecursion', value);
            return level === 0 ? 'Off' : `Level ${level}`;
        }
        case 'sticky':
            return value === null ? 'Non-sticky' : String(value);
        case 'cooldown':
            return value === null ? 'No cooldown' : String(value);
        case 'delay':
            return value === null ? 'No delay' : String(value);
        default:
            return String(value ?? '');
    }
}

/**
 * Builds the list of changed activation settings for a review card.
 * Unchanged settings are never listed. An optional formatter object carries
 * `value(field, raw)` and `label(field, englishLabel)` presentation hooks.
 */
export function describeLorebookSettingChanges(currentEntry, patch, { isAdd = false, includeTitle = false, formatter = null } = {}) {
    const formatValue = typeof formatter === 'function' ? formatter : formatter?.value;
    const formatLabel = value => formatter?.label ? formatter.label(value, LOREBOOK_FIELD_LABELS[value]) : LOREBOOK_FIELD_LABELS[value];
    const rows = [];
    if (includeTitle && Object.hasOwn(patch, 'title')) {
        const beforeTitle = readLorebookField(currentEntry, 'title');
        if (beforeTitle !== patch.title) {
            rows.push({
                field: 'title',
                label: formatter?.label ? formatter.label('title', 'Title') : 'Title',
                before: formatLorebookFieldValue('title', beforeTitle, formatValue),
                after: formatLorebookFieldValue('title', patch.title, formatValue),
            });
        }
    }
    for (const field of LOREBOOK_ACTIVATION_FIELDS) {
        if (!Object.hasOwn(patch, field)) continue;
        // On add, keys are already shown in the editable text preview.
        if (isAdd && field === 'keys') continue;
        const beforeValue = readLorebookField(currentEntry, field);
        const afterValue = patch[field];
        if (lorebookFieldEqual(field, beforeValue, afterValue)) continue;
        rows.push({
            field,
            label: formatLabel(field),
            before: formatLorebookFieldValue(field, beforeValue, formatValue),
            after: formatLorebookFieldValue(field, afterValue, formatValue),
        });
    }
    return rows;
}

/**
 * Applies validated activation settings onto a real World Info entry object,
 * matching public/scripts/world-info.js storage conventions.
 */
export function applyLorebookActivationFields(entry, patch) {
    for (const field of LOREBOOK_ACTIVATION_FIELDS) {
        if (!Object.hasOwn(patch, field)) continue;
        const storageKey = LOREBOOK_STORAGE_KEY[field];
        const value = patch[field];
        if (field === 'keys' || field === 'keysecondary') {
            entry[storageKey] = [...value];
        } else if (field === 'constant') {
            entry.constant = value;
            if (value) entry.vectorized = false;
        } else if (field === 'delayUntilRecursion') {
            if (value === false || value === 0) entry.delayUntilRecursion = false;
            else if (value === true || value === 1) entry.delayUntilRecursion = true;
            else entry.delayUntilRecursion = value;
        } else {
            entry[storageKey] = value;
        }
    }
    if (Object.hasOwn(patch, 'position') && !Object.hasOwn(patch, 'role')) {
        if (patch.position === 4 && (entry.role === null || entry.role === undefined)) entry.role = 0;
        if (patch.position !== 4) entry.role = null;
    }
}

/**
 * Stable JSON snapshot of every editable field on an entry for staleness checks.
 */
export function snapshotLorebookEntry(entry) {
    const state = {};
    for (const field of LOREBOOK_EDITABLE_FIELDS) {
        state[field] = readLorebookField(entry, field);
    }
    return JSON.stringify(state);
}

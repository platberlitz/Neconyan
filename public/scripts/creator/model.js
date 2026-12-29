/** Creator documents retain the complete imported card, including unknown extensions. */
export const CREATOR_SCHEMA = 1;
import { creatorTargetsSignature } from './formats.js';
import { isAcceptableCreatorMediaValue } from './media-url.js';
import { getCharacterNickname } from '../character-names.js';
import { translate } from './captions.js';
import { formatLocaleSlots } from '../localization-format.js';
import { uiText } from '../ui-text.js';
export const TEXT_FIELDS = Object.freeze(['name', 'description', 'personality', 'scenario', 'first_mes', 'mes_example', 'creator_notes', 'system_prompt', 'post_history_instructions', 'creator', 'character_version']);
export const OPTIONAL_TEXT_FIELDS = Object.freeze(['nickname']);
export const ALL_TEXT_FIELDS = Object.freeze(['name', ...OPTIONAL_TEXT_FIELDS, ...TEXT_FIELDS.slice(1)]);
export const PROPOSAL_FIELDS = Object.freeze([...ALL_TEXT_FIELDS, 'depth_prompt', 'alternate_greetings']);
export const validCreatorProposalValue = (field, value) => field === 'alternate_greetings'
    ? Array.isArray(value) && value.length <= 100 && value.every(item => typeof item === 'string' && item.length <= 100000) && value.join('').length <= 1000000
    : typeof value === 'string' && value.length <= (field === 'nickname' ? 200 : 100000);
export const creatorTextValue = (draft, field) => field === 'depth_prompt' ? draft.card.data.extensions?.depth_prompt?.prompt ?? '' : draft.card.data[field] ?? (field === 'alternate_greetings' ? [] : '');
export const FACT_SECTIONS = Object.freeze(['identity', 'appearance', 'traits', 'goals', 'limits', 'relationships', 'history', 'voice', 'scenario']);
export const STYLES = Object.freeze(['purachina', 'plain', 'plist', 'alichat', 'hybrid', 'custom']);
const copy = value => structuredClone(value);
let textEditKey = null;
const textEdits = new WeakMap();
export const creatorTextEditKey = () => textEditKey;
export function withCreatorTextEdit(key, operation) {
    const previous = textEditKey;
    textEditKey = key;
    try { return operation(); } finally { textEditKey = previous; }
}

/** Complete the public CCv3 fields without rebuilding or discarding imported metadata. */
export function creatorCardV3(card = {}) {
    const document = copy(card);
    document.spec = 'chara_card_v3';
    document.spec_version = '3.0';
    if (!document.data || typeof document.data !== 'object' || Array.isArray(document.data)) document.data = {};
    for (const field of TEXT_FIELDS) {
        if (document.data[field] === undefined) document.data[field] = String(document[field === 'creator_notes' ? 'creatorcomment' : field] ?? '');
        if (typeof document.data[field] !== 'string') throw new Error(formatLocaleSlots(uiText('The character ${0} must be text.'), field));
    }
    if (document.data.nickname !== undefined && typeof document.data.nickname !== 'string') throw new Error(uiText('The character nickname must be text.'));
    normalizeCreatorNickname(document);
    for (const field of ['alternate_greetings', 'group_only_greetings', 'tags']) {
        if (document.data[field] === undefined) document.data[field] = copy(document[field] ?? []);
        if (!Array.isArray(document.data[field]) || document.data[field].some(value => typeof value !== 'string')) throw new Error(formatLocaleSlots(uiText('The character ${0} must be a list of text values.'), field));
    }
    if (document.data.extensions === undefined) document.data.extensions = copy(document.extensions ?? {});
    if (!document.data.extensions || typeof document.data.extensions !== 'object' || Array.isArray(document.data.extensions)) throw new Error(uiText('The character extensions must be an object.'));
    for (const field of ['name', 'description', 'personality', 'scenario', 'first_mes', 'mes_example', 'tags']) {
        if (Object.hasOwn(document, field)) document[field] = copy(document.data[field]);
    }
    if (Object.hasOwn(document, 'creatorcomment')) document.creatorcomment = document.data.creator_notes;
    return document;
}

/**
 * Sets the Character name ({{char}}). A blank value removes it, along with the root-level
 * copy older cards may carry, which readers would otherwise fall back to.
 */
export function setCreatorNickname(card, value) {
    if (typeof value === 'string' && value.trim()) {
        card.data.nickname = value;
        if (Object.hasOwn(card, 'nickname')) card.nickname = value;
        return;
    }
    delete card.data.nickname;
    delete card.nickname;
}

/** Trims the Character name and keeps a legacy root-level copy in step with `data.nickname`. */
export function normalizeCreatorNickname(card) {
    if (card.data.nickname !== undefined || Object.hasOwn(card, 'nickname')) setCreatorNickname(card, getCharacterNickname(card));
}

export function createCreatorDraft({ id, card, avatar = null, revision = null, extraBooks = [] }) {
    // Imported comparison baselines keep their original format until publication.
    const original = copy(card ?? creatorCardV3());
    const document = copy(original);
    if (!document.data || typeof document.data !== 'object' || Array.isArray(document.data)) document.data = {};
    for (const field of TEXT_FIELDS) {
        if (document.data[field] === undefined) document.data[field] = String(document[field === 'creator_notes' ? 'creatorcomment' : field] ?? '');
    }
    normalizeCreatorNickname(document);
    return {
        schema: CREATOR_SCHEMA, id, source: { avatar, revision, original, extraBooks: copy(extraBooks) }, card: document, additionalBooks: copy(extraBooks),
        facts: [], style: 'plain', rawAhead: false, privateNotes: '', dossier: '', locks: [], books: [],
        media: [], selectedMedia: null, proposals: [], journal: null,
        view: { section: 'identity', selection: null }, history: [], future: [],
        // Read-only library lorebooks that every AI request may read for setting context. They never join `books`.
        referenceBooks: [], includeGlobalLorebooks: false, webSearch: false,
    };
}

export function validateCreatorDraft(draft) {
    if (!draft || draft.schema !== CREATOR_SCHEMA || !/^[a-zA-Z0-9_-]{1,64}$/.test(draft.id ?? '')) throw new Error(uiText('This Catelier draft format is not supported.'));
    if (!draft.card?.data || typeof draft.card.data !== 'object' || Array.isArray(draft.card.data)) throw new Error(uiText('The character data is missing.'));
    for (const key of ['facts', 'locks', 'books', 'media', 'proposals', 'history', 'future']) {
        if (!Array.isArray(draft[key])) throw new Error(formatLocaleSlots(uiText('The draft ${0} must be a list.'), key));
    }
    if (draft.history.length > 50 || draft.future.length > 50) throw new Error(uiText('The draft undo history is too large.'));
    if (draft.dossier !== undefined && (typeof draft.dossier !== 'string' || draft.dossier.length > 100000)) throw new Error('Keep the dossier within 100,000 characters.');
    // Older drafts may lack a style; they keep behaving as Natural description.
    if (draft.style !== undefined && draft.style !== '' && !STYLES.includes(draft.style)) throw new Error(uiText('This draft uses an unsupported writing format.'));
    if (!draft.source || typeof draft.source !== 'object' || !draft.view || typeof draft.view.section !== 'string') throw new Error(uiText('The draft source or workspace settings are missing.'));
    for (const field of TEXT_FIELDS) {
        if (typeof draft.card.data[field] !== 'string' || draft.card.data[field].length > 100000) throw new Error(formatLocaleSlots(uiText('The character ${0} must be text within 100,000 characters.'), field));
    }
    if (draft.card.data.nickname !== undefined && (typeof draft.card.data.nickname !== 'string' || draft.card.data.nickname.length > 200)) {
        throw new Error(uiText('Keep Character name ({{char}}) within 200 characters.'));
    }
    if (typeof draft.privateNotes !== 'string' || !draft.locks.every(field => PROPOSAL_FIELDS.includes(field))) throw new Error(uiText('The draft notes or field locks are invalid.'));
    if (!draft.facts.every(fact => fact && typeof fact.id === 'string' && FACT_SECTIONS.includes(fact.section) && typeof fact.text === 'string' && ['decided', 'tentative', 'open'].includes(fact.status))) throw new Error(uiText('The guided facts are invalid.'));
    if (!draft.books.every(book => book && typeof book.id === 'string' && typeof book.name === 'string' && ['linked', 'copy', 'embedded'].includes(book.mode) && book.data?.entries && typeof book.data.entries === 'object' && !Array.isArray(book.data.entries))) throw new Error(uiText('The draft lorebooks are invalid.'));
    if (!draft.media.every(item => item && typeof item === 'object' && !Array.isArray(item) && isAcceptableCreatorMediaValue(item.dataUrl))) throw new Error(uiText('The draft portraits are invalid.'));
    if (draft.additionalBooks !== undefined && (!Array.isArray(draft.additionalBooks) || !draft.additionalBooks.every(name => typeof name === 'string'))) throw new Error(uiText('The additional lorebook names are invalid.'));
    // Reference lorebooks and web search are draft settings; older drafts simply lack them.
    if (draft.referenceBooks !== undefined && (!Array.isArray(draft.referenceBooks) || draft.referenceBooks.length > 50 || !draft.referenceBooks.every(name => typeof name === 'string' && name.length <= 200))) throw new Error(uiText('The reference lorebook names are invalid.'));
    if (draft.includeGlobalLorebooks !== undefined && typeof draft.includeGlobalLorebooks !== 'boolean') throw new Error(uiText('The global lorebook setting is invalid.'));
    if (draft.webSearch !== undefined && typeof draft.webSearch !== 'boolean') throw new Error(uiText('The web search setting is invalid.'));
    return draft;
}

function snapshot(draft) {
    return copy(Object.fromEntries(Object.entries(draft).filter(([key]) => !['history', 'future', 'journal', 'media', 'selectedMedia'].includes(key))));
}

/*
 * Undo and redo keep reverse patches instead of whole drafts, so a large lorebook is never copied into
 * every step. The newest step on each stack may be as large as CREATOR_UNDO_STEP_LIMIT, so removing or
 * adding a big lorebook can still be undone and redone; the older steps share CREATOR_UNDO_LIMIT and
 * the oldest go first. Undo top, redo top and both tails together stay below the 24 MB save limit.
 * The open tab, portraits and the publication journal are not part of undo.
 */
export const CREATOR_UNDO_LIMIT = 1024 * 1024;
export const CREATOR_UNDO_STEP_LIMIT = 8 * 1024 * 1024;
const UNDO_DEPTH = 50;
const UNDO_EXCLUDED = new Set(['history', 'future', 'journal', 'media', 'selectedMedia', 'view']);
const undoBytes = new WeakMap();
const skippedUndo = new WeakMap();
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const own = (value, key) => Object.hasOwn(value, key) ? value[key] : undefined;
const definedKeys = value => Object.keys(value).filter(key => value[key] !== undefined);
const isUndoPatch = entry => isRecord(entry) && entry.$creatorPatch === 1 && isRecord(entry.o);
const mark = patch => ({ $creatorPatch: 1, ...patch });

function setKey(target, key, value) {
    if (key === '__proto__') Object.defineProperty(target, key, { value, writable: true, enumerable: true, configurable: true });
    else target[key] = value;
    return target;
}

function undoState(draft) {
    const state = {};
    for (const key of definedKeys(draft)) if (!UNDO_EXCLUDED.has(key)) setKey(state, key, draft[key]);
    return state;
}

function sameKeys(a, b) {
    const keys = definedKeys(a);
    const other = definedKeys(b);
    return keys.length === other.length && keys.every((key, index) => key === other[index]);
}

function sameValue(a, b) {
    if (a === b) return true;
    if (Array.isArray(a)) {
        if (!Array.isArray(b) || a.length !== b.length) return false;
        for (let index = 0; index < a.length; index++) if (!sameValue(a[index] ?? null, b[index] ?? null)) return false;
        return true;
    }
    if (!isRecord(a) || !isRecord(b)) return false;
    // Typing in a large draft compares every lorebook entry, so the common case avoids extra arrays.
    const keys = Object.keys(a);
    const other = Object.keys(b);
    let plain = keys.length === other.length;
    for (let index = 0; plain && index < keys.length; index++) {
        const key = keys[index];
        if (key !== other[index] || a[key] === undefined || b[key] === undefined) plain = false;
        else if (!sameValue(a[key], b[key])) return false;
    }
    if (plain) return true;
    if (!sameKeys(a, b)) return false;
    for (const key of definedKeys(a)) if (!sameValue(a[key], b[key])) return false;
    return true;
}

function diffObject(from, to) {
    const fromKeys = Object.keys(from);
    const toKeys = Object.keys(to);
    let changes = null;
    let resized = false;
    for (const key of fromKeys) {
        if (from[key] === undefined) continue;
        const target = own(to, key);
        if (target === undefined) {
            setKey(changes ??= {}, key, { d: 1 });
            resized = true;
            continue;
        }
        const patch = diffValue(from[key], target);
        if (patch) setKey(changes ??= {}, key, patch);
    }
    for (const key of toKeys) {
        if (to[key] === undefined || own(from, key) !== undefined) continue;
        setKey(changes ??= {}, key, { v: copy(to[key]) });
        resized = true;
    }
    // Key order is preserved because several checks compare serialised records.
    let reorder = false;
    if (resized) {
        const order = {};
        for (const key of fromKeys) if (from[key] !== undefined && own(to, key) !== undefined) setKey(order, key, 1);
        for (const key of toKeys) if (to[key] !== undefined) setKey(order, key, 1);
        const keys = definedKeys(to);
        reorder = Object.keys(order).some((key, index) => key !== keys[index]);
    } else if (fromKeys.length !== toKeys.length || fromKeys.some((key, index) => key !== toKeys[index])) {
        reorder = !sameKeys(from, to);
    }
    if (!changes && !reorder) return undefined;
    return reorder ? { o: changes ?? {}, k: definedKeys(to) } : { o: changes };
}

function diffArray(from, to) {
    const limit = Math.min(from.length, to.length);
    let start = 0;
    while (start < limit && sameValue(from[start] ?? null, to[start] ?? null)) start++;
    if (start === from.length && start === to.length) return undefined;
    let end = 0;
    while (end < limit - start && sameValue(from[from.length - 1 - end] ?? null, to[to.length - 1 - end] ?? null)) end++;
    const count = from.length - start - end;
    if (count === to.length - start - end) {
        return { a: [start, end, count], e: Array.from({ length: count }, (_, index) => diffValue(from[start + index] ?? null, to[start + index] ?? null) ?? 0) };
    }
    return { a: [start, end, count], r: copy(to.slice(start, to.length - end).map(item => item ?? null)) };
}

function diffValue(from, to) {
    if (from === to) return undefined;
    if (Array.isArray(from) && Array.isArray(to)) return diffArray(from, to);
    if (isRecord(from) && isRecord(to)) return diffObject(from, to);
    return { v: copy(to ?? null) };
}

function mismatch() {
    throw new Error(uiText('This undo step no longer matches the draft.'));
}

function applyPatch(value, patch) {
    if (!isRecord(patch)) mismatch();
    if (Object.hasOwn(patch, 'v')) return copy(patch.v);
    if (isRecord(patch.o)) {
        if (!isRecord(value)) mismatch();
        const result = {};
        for (const key of definedKeys(value)) {
            const change = own(patch.o, key);
            if (!change) setKey(result, key, value[key]);
            else if (!change.d) setKey(result, key, applyPatch(value[key], change));
        }
        for (const key of Object.keys(patch.o)) {
            const change = patch.o[key];
            if (own(value, key) !== undefined || change?.d) continue;
            if (!isRecord(change) || !Object.hasOwn(change, 'v')) mismatch();
            setKey(result, key, copy(change.v));
        }
        if (!Array.isArray(patch.k)) return result;
        const ordered = {};
        for (const key of [...patch.k, ...Object.keys(result)]) if (Object.hasOwn(result, key) && !Object.hasOwn(ordered, key)) setKey(ordered, key, result[key]);
        return ordered;
    }
    if (Array.isArray(patch.a)) {
        const [start, end, count] = patch.a;
        if (!Array.isArray(value) || ![start, end, count].every(Number.isInteger) || start + end + count !== value.length) mismatch();
        const middle = Array.isArray(patch.r) ? copy(patch.r) : Array.isArray(patch.e) && patch.e.length === count
            ? patch.e.map((change, index) => change ? applyPatch(value[start + index] ?? null, change) : value[start + index])
            : mismatch();
        return [...value.slice(0, start), ...middle, ...value.slice(value.length - end)];
    }
    return mismatch();
}

function entryBytes(entry) {
    if (!undoBytes.has(entry)) undoBytes.set(entry, new TextEncoder().encode(JSON.stringify(entry)).length);
    return undoBytes.get(entry);
}

/** Keeps the newest step up to its own limit and the older steps up to the shared cap, dropping the oldest first. */
function boundedUndo(entries) {
    const recent = entries.slice(-UNDO_DEPTH);
    if (!recent.length || entryBytes(recent.at(-1)) > CREATOR_UNDO_STEP_LIMIT) return [];
    let bytes = 0;
    const kept = [recent.at(-1)];
    for (const entry of recent.slice(0, -1).reverse()) {
        bytes += entryBytes(entry);
        if (bytes > CREATOR_UNDO_LIMIT) break;
        kept.unshift(entry);
    }
    return kept;
}

/**
 * The steps that still apply after a change too large to keep as a step went in. A step that touches
 * the same part of the draft as that change would undo the wrong thing, so it and older steps go.
 */
function applicableUndo(state, entries, change) {
    const touched = new Set(Object.keys(change.o));
    const kept = [];
    let current = state;
    for (const entry of [...entries].reverse()) {
        if (Object.keys(entry.o).some(key => touched.has(key))) break;
        try {
            current = applyPatch(current, entry);
        } catch {
            break;
        }
        kept.unshift(entry);
    }
    return boundedUndo(kept);
}

function undoChain(draft, entries) {
    let state = undoState(draft);
    const patches = [];
    for (const entry of [...entries].reverse()) {
        if (!isRecord(entry)) break;
        let target;
        try {
            target = isUndoPatch(entry) ? applyPatch(state, entry) : undoState(entry);
        } catch {
            break;
        }
        const patch = diffValue(state, target);
        if (patch) patches.unshift(mark(patch));
        state = target;
    }
    return boundedUndo(patches);
}

/** Converts older whole-draft undo steps into patches and applies the undo byte cap. */
export function normalizeCreatorDraft(draft) {
    if (!isRecord(draft) || !Array.isArray(draft.history) || !Array.isArray(draft.future)) return draft;
    const legacy = entries => entries.some(entry => !isUndoPatch(entry));
    const history = legacy(draft.history) ? undoChain(draft, draft.history) : boundedUndo(draft.history);
    const future = legacy(draft.future) ? undoChain(draft, draft.future) : boundedUndo(draft.future);
    if (history.length === draft.history.length && future.length === draft.future.length && history.every((entry, index) => entry === draft.history[index]) && future.every((entry, index) => entry === draft.future[index])) return draft;
    return { ...draft, history, future };
}

const hasIds = list => list.every(item => isRecord(item) && typeof item.id === 'string') && new Set(list.map(item => item.id)).size === list.length;

/**
 * `undone` is what an undo step restores from `base`; `change` is an edit made after that step without
 * a step of its own. The result restores the step but keeps the edit. Where both touch the same value,
 * the later edit wins.
 */
function keepChange(undone, base, change) {
    if (!change) return undone;
    if (undone === base || sameValue(undone, base)) return applyPatch(base, change);
    if (isRecord(change.o) && isRecord(undone) && isRecord(base)) {
        const result = {};
        for (const key of definedKeys(undone)) if (!own(change.o, key)?.d) setKey(result, key, undone[key]);
        for (const key of Object.keys(change.o)) {
            if (!change.o[key].d) setKey(result, key, keepChange(own(undone, key), own(base, key), change.o[key]));
        }
        if (!Array.isArray(change.k)) return result;
        const ordered = {};
        for (const key of [...change.k, ...Object.keys(result)]) if (Object.hasOwn(result, key) && !Object.hasOwn(ordered, key)) setKey(ordered, key, result[key]);
        return ordered;
    }
    const changed = applyPatch(base, change);
    if (Array.isArray(undone) && Array.isArray(base) && Array.isArray(changed)) {
        if (hasIds(undone) && hasIds(base) && hasIds(changed)) return keepListChange(undone, base, changed);
        if (Array.isArray(change.e) && undone.length === base.length) {
            const [start, end] = change.a;
            return undone.map((item, index) => index < start || index >= base.length - end || !change.e[index - start] ? item : keepChange(item ?? null, base[index] ?? null, change.e[index - start]));
        }
    }
    return changed;
}

/**
 * Lists of items with ids, such as proposals, merge item by item. An item the later edit added or
 * rewrote stays even where the undo step would remove it, so Undo never drops writing that arrived after it.
 */
function keepListChange(undone, base, changed) {
    const before = new Map(base.map(item => [item.id, item]));
    const after = new Map(changed.map(item => [item.id, item]));
    const result = [];
    for (const item of undone) {
        if (!after.has(item.id)) {
            if (!before.has(item.id)) result.push(item);
            continue;
        }
        const old = before.get(item.id);
        result.push(old ? keepChange(item, old, diffValue(old, after.get(item.id))) : after.get(item.id));
    }
    const placed = new Set(result.map(item => item.id));
    changed.forEach((item, index) => {
        if (placed.has(item.id) || (before.has(item.id) && sameValue(before.get(item.id), item))) return;
        const previous = changed.slice(0, index).reverse().find(other => placed.has(other.id));
        result.splice(previous ? result.findIndex(other => other.id === previous.id) + 1 : 0, 0, item);
        placed.add(item.id);
    });
    return result;
}

/** Rewrites each step so it still restores only the author's own edit after `change`, an edit without a step of its own. */
function rebaseUndo(entries, before, change) {
    if (!entries.length || !change) return entries;
    const rebased = [];
    let base = before;
    let moved = applyPatch(before, change);
    let delta = change;
    let index = entries.length - 1;
    for (; index >= 0 && delta; index--) {
        let undone;
        try {
            undone = applyPatch(base, entries[index]);
        } catch {
            return boundedUndo(rebased);
        }
        const kept = keepChange(undone, base, delta);
        const patch = diffValue(moved, kept);
        if (patch) rebased.unshift(mark(patch));
        delta = diffValue(undone, kept);
        base = undone;
        moved = kept;
    }
    return boundedUndo([...entries.slice(0, index + 1), ...rebased]);
}

/** 'undo' when the edit that produced this draft was too large to keep as an undo step, 'redo' when an undo could not keep its redo step, otherwise null. */
export const creatorUndoSkipped = draft => skippedUndo.get(draft) ?? null;

export function editCreatorDraft(draft, operation, { record = true } = {}) {
    const current = normalizeCreatorDraft(draft);
    const next = { ...snapshot(current), journal: current.journal, media: (current.media ?? []).map(item => ({ ...item })), selectedMedia: current.selectedMedia };
    operation(next);
    const before = undoState(current);
    const after = undoState(next);
    const previous = textEdits.get(draft);
    let history = current.history;
    let future = current.future;
    let skipped = false;
    let stepped = false;
    if (record) {
        let merge = Boolean(textEditKey && previous?.key === textEditKey && Date.now() - previous.time < 1500 && history.length);
        let base = before;
        if (merge) {
            try {
                base = applyPatch(before, history.at(-1));
            } catch {
                merge = false;
            }
        }
        const kept = merge ? history.slice(0, -1) : history;
        const patch = diffValue(after, base);
        const entry = patch && mark(patch);
        skipped = Boolean(entry) && entryBytes(entry) > CREATOR_UNDO_STEP_LIMIT;
        // A change too large to undo goes in without wiping the steps before it.
        history = skipped ? applicableUndo(after, kept, entry) : entry ? boundedUndo([...kept, entry]) : kept;
        stepped = Boolean(entry) && !skipped;
        if (patch || merge) future = [];
    } else {
        // Catelier's own writing, account settings and server results have no step, and Undo and Redo keep them.
        const change = diffValue(before, after);
        history = rebaseUndo(history, before, change);
        future = rebaseUndo(future, before, change);
    }
    next.history = history;
    next.future = future;
    if (skipped) skippedUndo.set(next, 'undo');
    // The next keystroke merges into the newest step, so only a keystroke that left a step of its own may claim it.
    if (textEditKey && stepped) textEdits.set(next, { key: textEditKey, time: Date.now() });
    return validateCreatorDraft(next);
}

export function undoCreatorDraft(draft, redo = false) {
    const current = normalizeCreatorDraft(draft);
    const from = redo ? 'future' : 'history';
    const to = redo ? 'history' : 'future';
    if (!current[from].length) return draft;
    const state = undoState(current);
    let target;
    try {
        target = applyPatch(state, current[from].at(-1));
    } catch {
        throw new Error(`This ${redo ? 'redo' : 'undo'} step no longer matches the draft. Your current text is unchanged.`);
    }
    const inverse = diffValue(target, state);
    const entry = inverse && mark(inverse);
    const tooLarge = Boolean(entry) && entryBytes(entry) > CREATOR_UNDO_STEP_LIMIT;
    const stacks = { [from]: current[from].slice(0, -1), [to]: tooLarge ? applicableUndo(target, current[to], entry) : entry ? boundedUndo([...current[to], entry]) : current[to] };
    const result = {};
    for (const key of Object.keys(current)) {
        if (Object.hasOwn(stacks, key)) setKey(result, key, stacks[key]);
        else if (UNDO_EXCLUDED.has(key)) setKey(result, key, current[key]);
        else if (own(target, key) !== undefined) setKey(result, key, copy(target[key]));
    }
    for (const key of Object.keys(target)) if (!Object.hasOwn(result, key)) setKey(result, key, copy(target[key]));
    if (tooLarge) skippedUndo.set(result, redo ? 'undo' : 'redo');
    return result;
}

export function setCreatorField(draft, field, value, { generated = false } = {}) {
    if (!ALL_TEXT_FIELDS.includes(field)) throw new Error('Choose a supported character field.');
    if (generated && draft.locks.includes(field)) throw new Error(uiText('Unlock this field before accepting generated changes.'));
    if (typeof value !== 'string') throw new Error('Character text must be a string.');
    return editCreatorDraft(draft, next => {
        if (field === 'nickname') {
            setCreatorNickname(next.card, value);
            return;
        }
        next.card.data[field] = value;
        const alias = field === 'creator_notes' ? 'creatorcomment' : field;
        if (Object.hasOwn(next.card, alias)) next.card[alias] = value;
        if (['description', 'personality', 'scenario'].includes(field)) next.rawAhead = true;
    });
}

const FACT_LABELS = Object.freeze({ identity: 'identity', appearance: 'appearance', traits: 'traits', goals: 'goals', limits: 'limits', relationships: 'relationships', history: 'history', voice: 'voice', scenario: 'scenario' });
const INTERVIEW_ORDER = Object.freeze([['identity', 'Brief introduction?'], ['traits', 'Personality?'], ['appearance', 'Appearance?'], ['history', 'Your past?'], ['relationships', 'The people around you?'], ['voice', 'How do you talk?'], ['limits', 'What won’t you do?'], ['goals', 'What do you want?']]);
const PROFILE_ORDER = Object.freeze([['persona', ['identity', 'traits', 'voice', 'limits', 'goals']], ['backstory', ['history']], ['appearance', ['appearance']], ['relationships', ['relationships']]]);
const listItem = text => String(text).trim().replace(/[;.\s]+$/, '');
const grouped = (facts, sections) => facts.filter(fact => sections.includes(fact.section)).map(fact => listItem(fact.text)).filter(Boolean);

/** Readable bracketed profile: one `Name's label: a, b;` line per section, blank lines between, no trailing semicolon. */
export function creatorProfileText(name, sections) {
    const lines = sections.filter(([, items]) => items.length).map(([label, items]) => `${name}'s ${label}: ${items.join(', ')}`);
    return lines.length ? `[\n${lines.join(';\n\n')}\n]` : '';
}

/** Deterministic rendering never invents facts or overwrites raw text. */
export function renderCreatorFacts(draft, style = draft.style) {
    if (!STYLES.includes(style)) throw new Error('Choose a supported writing format.');
    if (style === 'custom') throw new Error(uiText('Use Generate or Dossier conversion to apply your custom instructions.'));
    const facts = draft.facts.filter(fact => fact.visibility !== 'private' && fact.status === 'decided' && String(fact.text ?? '').trim());
    const realName = String(draft.card.data.nickname ?? '').trim() || String(draft.card.data.name ?? '').trim();
    const name = realName || '{{char}}';
    const capital = text => text.charAt(0).toLocaleUpperCase() + text.slice(1);
    const plain = FACT_SECTIONS.map(section => grouped(facts, [section])).map((items, index) => items.length ? `${capital(FACT_LABELS[FACT_SECTIONS[index]])}: ${items.join('. ')}.` : '').filter(Boolean).join('\n\n');
    const plist = creatorProfileText(name, FACT_SECTIONS.map(section => [FACT_LABELS[section], grouped(facts, [section])]));
    const interview = facts.map(fact => `Interviewer: Tell me about your ${fact.section}.\n{{char}}: ${fact.text}`).join('\n\n');
    let fields;
    if (style === 'purachina') {
        const speaker = realName || 'Character';
        const answers = INTERVIEW_ORDER.flatMap(([section, question]) => {
            const items = facts.filter(fact => fact.section === section).map(fact => String(fact.text).trim());
            return items.length ? [`\`Interviewer\`: ${question}\n\`${speaker}\`: ${items.join(' ')}`] : [];
        });
        fields = { description: answers.join('\n\n'), depth_prompt: creatorProfileText(name, PROFILE_ORDER.map(([label, sections]) => [label, grouped(facts, sections)])) };
        const scenario = facts.filter(fact => fact.section === 'scenario').map(fact => String(fact.text).trim()).join(' ');
        if (scenario) fields.scenario = scenario;
    } else if (style === 'alichat') fields = { mes_example: interview };
    else if (style === 'hybrid') fields = { description: plist, mes_example: interview };
    else fields = { [style === 'plist' && draft.writing?.plistDestination === 'depth_prompt' ? 'depth_prompt' : 'description']: style === 'plist' ? plist : plain };
    return { style, version: 1, fields, kept: facts.map(fact => fact.id), excluded: draft.facts.filter(fact => !facts.includes(fact)).map(fact => fact.id) };
}

/** Every proposed field keeps its exact before-value, so late replies cannot overwrite edits. */
export function creatorProposal(draft, fields, label) {
    const changes = Object.entries(fields).map(([field, after]) => {
        if (!PROPOSAL_FIELDS.includes(field) || !validCreatorProposalValue(field, after)) throw new Error('The proposal contains an unsupported field.');
        return { field, before: copy(field === 'alternate_greetings' ? draft.card.data[field] ?? [] : creatorTextValue(draft, field)), after: copy(after) };
    });
    return { id: globalThis.crypto.randomUUID(), draftId: draft.id, label, changes };
}

export function acceptCreatorProposal(draft, proposal, selected = proposal.changes.map(change => change.field)) {
    if (proposal.draftId !== draft.id) throw new Error(uiText('This proposal belongs to another draft.'));
    if (proposal.formatBefore !== undefined && proposal.formatBefore !== draft.style) throw new Error(uiText('The writing format changed. Review a fresh conversion.'));
    if (proposal.targetsBefore !== undefined && proposal.targetsBefore !== creatorTargetsSignature(draft)) throw new Error(uiText('The conversion targets changed. Review a fresh conversion.'));
    if (proposal.dossierBefore !== undefined && proposal.dossierBefore !== (draft.dossier ?? '')) throw new Error(uiText('The dossier changed. Convert the updated dossier before applying these fields.'));
    const changes = proposal.changes.filter(change => selected.includes(change.field));
    for (const change of changes) {
        if (!PROPOSAL_FIELDS.includes(change.field) || !validCreatorProposalValue(change.field, change.after)) throw new Error('The proposal contains an unsupported field.');
        if (draft.locks.includes(change.field)) throw new Error(formatLocaleSlots(translate('The ${0} field is locked.'), change.field));
        const current = change.field === 'alternate_greetings' ? draft.card.data.alternate_greetings ?? [] : creatorTextValue(draft, change.field);
        if (JSON.stringify(current) !== JSON.stringify(change.before)) throw new Error(formatLocaleSlots(translate('The ${0} field changed. Review a fresh proposal.'), change.field));
    }
    return editCreatorDraft(draft, next => {
        for (const change of changes) {
            if (change.field === 'depth_prompt') {
                next.card.data.extensions ??= {};
                next.card.data.extensions.depth_prompt = { depth: 4, role: 'system', ...next.card.data.extensions.depth_prompt, prompt: change.after };
                continue;
            }
            if (change.field === 'nickname') {
                setCreatorNickname(next.card, String(change.after ?? '').trim());
                continue;
            }
            next.card.data[change.field] = copy(change.after);
            const alias = change.field === 'creator_notes' ? 'creatorcomment' : change.field;
            if (Object.hasOwn(next.card, alias)) next.card[alias] = copy(change.after);
        }
        if (proposal.id) {
            next.proposals = next.proposals.flatMap(item => {
                if (item.id !== proposal.id) return [item];
                const remaining = proposal.changes.filter(change => !selected.includes(change.field));
                const retained = { ...copy(proposal), changes: remaining };
                for (const change of changes) {
                    if (retained.plan) {
                        retained.plan.before ??= {};
                        retained.plan.before[change.field] = copy(change.after);
                        retained.plan.accepted ??= {};
                        retained.plan.accepted[change.field] = copy(change.after);
                    }
                }
                const unfinished = retained.plan && retained.plan.next < retained.plan.steps.length;
                return remaining.length || unfinished ? [retained] : [];
            });
        }
    });
}

/** Accept one alternative without publishing the other proposed greetings. */
export function acceptCreatorGreeting(draft, proposal, index) {
    const change = proposal.changes.find(item => item.field === 'alternate_greetings');
    if (!change || !Number.isInteger(index) || index < 0 || index >= change.after.length || change.acceptedGreetings?.includes(index)) throw new Error(uiText('This greeting is no longer available to accept.'));
    const acceptedGreetings = [...(change.acceptedGreetings ?? []), index].sort((a, b) => a - b);
    const greetingBase = change.greetingBase ?? change.before;
    const after = copy(greetingBase);
    for (const accepted of acceptedGreetings) {
        if (accepted < after.length) after[accepted] = change.after[accepted];
        else after.push(change.after[accepted]);
    }
    const selected = { ...copy(proposal), changes: [{ ...copy(change), after }] };
    // Keep the other changes and the writing plan in the same undoable edit.
    const result = acceptCreatorProposal(draft, { ...selected, id: null });
    const retained = copy(proposal);
    if (retained.plan) {
        retained.plan.before ??= {};
        retained.plan.before.alternate_greetings = copy(after);
        retained.plan.accepted ??= {};
        retained.plan.accepted.alternate_greetings = copy(after);
    }
    retained.changes = retained.changes.flatMap(item => item.field !== 'alternate_greetings' ? [item]
        : acceptedGreetings.length === change.after.length ? [] : [{ ...item, before: copy(after), greetingBase: copy(greetingBase), acceptedGreetings }]);
    result.proposals = result.proposals.flatMap(item => item.id !== proposal.id ? [item]
        : retained.changes.length || (retained.plan && retained.plan.next < retained.plan.steps.length) ? [retained] : []);
    return result;
}

const loreText = value => String(value ?? '').replace(/\s+/g, ' ').trim();
const loreSignature = entry => JSON.stringify([loreText(entry.content), [...new Set((Array.isArray(entry.key) ? entry.key : []).map(key => loreText(key).toLocaleLowerCase()))].sort()]);

/** Characters of full lorebook entries an assistant prompt carries before large books are trimmed. */
export const CREATOR_LORE_BUDGET = 64000;
/** Characters of title-and-keys listings for the entries a trimmed prompt leaves out. */
export const CREATOR_LORE_INDEX_BUDGET = 16000;
const LORE_INDEX_KEYS = 5;
export const CREATOR_LORE_NOTE = 'The lorebooks are too large to send whole. "entries" holds always-on entries and the ones that match the character or the current request; "index" lists the other entries by title and keys only; "unlisted" counts entries left out entirely.';
const LORE_OWNED_NOTE = 'Each lorebook says who owns it: "owned": "card" books belong to the character card; "owned": "reference" books are read-only background setting context the author is consulting. Treat reference lore as canon to stay consistent with, never propose edits to it, and do not add it to the card.';
// Marks belong to the word they sit on, as in Devanagari vowel signs.
const loreBoundary = /[\p{L}\p{M}\p{N}_]/u;
const loreUnspaced = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}]/u;
const loreFold = value => loreText(value).normalize('NFKC').toLocaleLowerCase();
const loreSize = value => JSON.stringify(value).length;

function loreTerms(entry) {
    const terms = [...(Array.isArray(entry.key) ? entry.key : []), entry.comment]
        .filter(term => typeof term === 'string' && !/^\/.+\/[a-z]*$/.test(term.trim()))
        .map(loreFold)
        // One character is a whole word in Chinese, Japanese, Korean and Thai, such as '猫'.
        .filter(term => term.length >= 2 || loreUnspaced.test(term));
    return [...new Set(terms)];
}

/** Whole-word match; scripts written without spaces match anywhere. */
function loreMentions(text, term) {
    for (let index = text.indexOf(term); index >= 0; index = text.indexOf(term, index + 1)) {
        const before = text[index - 1] ?? ' ';
        const after = text[index + term.length] ?? ' ';
        const open = loreUnspaced.test(term[0]) || !loreBoundary.test(before);
        const close = loreUnspaced.test(term.at(-1)) || !loreBoundary.test(after);
        if (open && close) return true;
    }
    return false;
}

/**
 * Entries from the card's attached books and from read-only reference books. Disabled entries, entries hidden
 * from agents and detached books never reach an assistant prompt. The attached copy of a book wins over a
 * reference book of the same name, and an entry repeated across books appears once.
 */
function loreCandidates(draft, skipBooks, referenceBooks) {
    const seen = new Set();
    const books = new Map();
    const candidates = [];
    for (const book of draft.books.filter(book => !book.detached && skipBooks.includes(book.id))) {
        for (const entry of Object.values(book.data?.entries ?? {})) if (entry) seen.add(loreSignature(entry));
    }
    const sources = [
        // Card books that share a name merge under that name, as they always have.
        ...draft.books.filter(book => !book.detached && !skipBooks.includes(book.id)).map(book => ({ name: book.name, entries: book.data?.entries, owned: 'card', shared: true })),
        // A library book that shares a name with a card book is left out: the card's own version wins.
        ...(referenceBooks ?? []).map(book => ({ name: book?.name, entries: book?.data?.entries, owned: 'reference', shared: false })),
    ];
    for (const source of sources) {
        const name = String(source.name ?? '');
        const id = loreText(name).toLocaleLowerCase();
        if (!books.has(id)) books.set(id, { name, owned: source.owned });
        else if (!source.shared) continue;
        for (const entry of Object.values(source.entries ?? {})) {
            if (!entry || entry.disable === true || entry.agentBlacklisted) continue;
            const signature = loreSignature(entry);
            if (seen.has(signature)) continue;
            seen.add(signature);
            const item = { uid: entry.uid, comment: entry.comment, key: entry.key, content: entry.content };
            candidates.push({ book: id, entry, item, order: candidates.length, size: loreSize(item) });
        }
    }
    return { books, candidates };
}

const loreBookShape = ({ name, owned, entries, index, unlisted }) => ({ name, owned, entries, ...(index?.length ? { index } : {}), ...(unlisted ? { unlisted } : {}) });

/**
 * Lorebook entries for assistant prompts. A book linked to the card and its portable copy usually share a name and
 * entries, so books with the same name are listed once and repeated entries appear once.
 * Books that fit `budget` (characters of the listed entries) go in whole. Larger ones keep their always-on entries,
 * then the entries whose keys or titles appear in `focus` (the request at hand) or the character text, and list
 * the rest by title and keys within `indexBudget`. A budget of Infinity always sends every entry.
 * `referenceBooks` are read-only library books ({ name, data }) that supply setting context; each book says
 * whether the card owns it (`owned: 'card'`) or it is background (`owned: 'reference'`).
 */
export function creatorAssistantLorebooks(draft, { budget = CREATOR_LORE_BUDGET, indexBudget = CREATOR_LORE_INDEX_BUDGET, skipBooks = [], focus = '', referenceBooks = [] } = {}) {
    const { books, candidates } = loreCandidates(draft, skipBooks, referenceBooks);
    const total = candidates.reduce((sum, candidate) => sum + candidate.size, 0);
    if (total <= budget) {
        const whole = new Map([...books].map(([id, book]) => [id, { name: book.name, owned: book.owned, entries: [] }]));
        for (const candidate of candidates) whole.get(candidate.book).entries.push(candidate.item);
        return [...whole.values()].filter(book => book.entries.length).map(loreBookShape);
    }
    const focusText = loreFold(focus);
    const characterText = loreFold(ALL_TEXT_FIELDS.map(field => draft.card.data[field] ?? '').join('\n'));
    const chosen = new Set();
    let used = 0;
    const take = candidate => {
        if (used + candidate.size > budget) return;
        chosen.add(candidate);
        used += candidate.size;
    };
    candidates.filter(candidate => candidate.entry.constant === true).forEach(take);
    candidates
        .filter(candidate => !chosen.has(candidate))
        .map(candidate => {
            const terms = loreTerms(candidate.entry);
            const asked = terms.filter(term => focusText && loreMentions(focusText, term)).length;
            const known = terms.filter(term => loreMentions(characterText, term)).length;
            return { candidate, score: asked * 4 + known };
        })
        .filter(item => item.score > 0)
        .sort((a, b) => b.score - a.score || a.candidate.order - b.candidate.order)
        .forEach(item => take(item.candidate));
    const result = new Map([...books].map(([id, book]) => [id, { name: book.name, owned: book.owned, entries: [], index: [], unlisted: 0 }]));
    let indexed = 0;
    for (const candidate of candidates) {
        const book = result.get(candidate.book);
        if (chosen.has(candidate)) {
            book.entries.push(candidate.item);
            continue;
        }
        const keys = (Array.isArray(candidate.entry.key) ? candidate.entry.key : []).filter(key => typeof key === 'string' && key.trim()).slice(0, LORE_INDEX_KEYS);
        // An entry without a uid cannot be asked for later, so it stays off the index.
        const listing = { uid: candidate.entry.uid, comment: candidate.entry.comment, key: keys };
        const size = loreSize(listing);
        if (listing.uid === undefined || listing.uid === null || indexed + size > indexBudget) {
            book.unlisted++;
            continue;
        }
        indexed += size;
        book.index.push(listing);
    }
    return [...result.values()]
        .filter(book => book.entries.length || book.index.length || book.unlisted)
        .map(loreBookShape);
}

/**
 * `focus` is the text of the request being written, such as an Interview question and the turns before it,
 * so trimmed lorebooks keep the entries it mentions.
 */
export function creatorAssistantContext(draft, { includePrivate = false, loreBudget = CREATOR_LORE_BUDGET, skipBooks = [], focus = '', referenceBooks = [] } = {}) {
    const lorebooks = creatorAssistantLorebooks(draft, { budget: loreBudget, skipBooks, focus, referenceBooks });
    const note = creatorLorebookNote(lorebooks);
    return {
        character: Object.fromEntries(ALL_TEXT_FIELDS.map(field => [field, draft.card.data[field] ?? ''])),
        facts: copy(draft.facts.filter(fact => includePrivate || fact.visibility !== 'private')),
        lorebooks,
        ...(note ? { lorebookNote: note } : {}),
        ...(includePrivate ? { privateNotes: draft.privateNotes } : {}),
    };
}

/**
 * The note that explains a prompt's lorebook list: how trimmed books are listed and who owns each book.
 * Builders that place lorebooks outside `creatorAssistantContext` add it next to their list.
 */
export function creatorLorebookNote(lorebooks) {
    const trimmed = (lorebooks ?? []).some(book => book.index || book.unlisted);
    const referenced = (lorebooks ?? []).some(book => book.owned === 'reference');
    return [trimmed ? CREATOR_LORE_NOTE : '', referenced ? LORE_OWNED_NOTE : ''].filter(Boolean).join(' ');
}

// Neconyan: per-card lorebook entry exclusions. A card can say 'I already cover these
// entries', and they then stay out of every reply with that card, Pawthfinder included.
// Choices belong to the account (world_info.cardEntryExclusions), never to the shared
// lorebook and never to charLore, which is pruned when a card's extra books are emptied.
// Kept dependency-free: callers pass cast names and entries in as plain data.

import { worldInfoEntryIdentityKey } from './world-info-eligibility.js';

export const CARD_ENTRY_EXCLUSIONS_KEY = 'cardEntryExclusions';
export const CARD_ENTRY_EXCLUSIONS_VERSION = 1;
const MAX_CARDS = 5000;
const MAX_ENTRIES_PER_CARD = 2000;
const MAX_TITLE_LENGTH = 200;

function cleanText(value) {
    if (typeof value === 'number' && Number.isFinite(value)) {
        return String(value);
    }
    return typeof value === 'string' ? value : '';
}

function cleanTitle(value) {
    return cleanText(value).replace(/\s+/g, ' ').trim().slice(0, MAX_TITLE_LENGTH);
}

/**
 * @returns {{ version: 1, cards: { avatar: string, entries: { book: string, uid: string, title: string }[] }[] }}
 */
export function createEmptyCardEntryExclusions() {
    return { version: CARD_ENTRY_EXCLUSIONS_VERSION, cards: [] };
}

function normalizeEntries(entries) {
    const seen = new Set();
    const result = [];
    for (const item of Array.isArray(entries) ? entries : []) {
        const book = cleanText(item?.book);
        const uid = cleanText(item?.uid);
        const key = worldInfoEntryIdentityKey(book, uid);
        if (!key || seen.has(key)) {
            continue;
        }
        seen.add(key);
        result.push({ book, uid, title: cleanTitle(item?.title) });
        if (result.length >= MAX_ENTRIES_PER_CARD) {
            break;
        }
    }
    return result;
}

/**
 * Validates and copies a stored value; anything unreadable becomes an empty store.
 * @param {unknown} value
 */
export function normalizeCardEntryExclusions(value) {
    const store = createEmptyCardEntryExclusions();
    if (!value || typeof value !== 'object' || Number(value.version) !== CARD_ENTRY_EXCLUSIONS_VERSION || !Array.isArray(value.cards)) {
        return store;
    }
    const cards = new Map();
    for (const card of value.cards) {
        const avatar = cleanText(card?.avatar);
        if (!avatar) {
            continue;
        }
        const entries = normalizeEntries([...(cards.get(avatar) ?? []), ...(Array.isArray(card?.entries) ? card.entries : [])]);
        if (entries.length) {
            cards.set(avatar, entries);
        } else {
            cards.delete(avatar);
        }
        if (cards.size >= MAX_CARDS) {
            break;
        }
    }
    store.cards = [...cards].map(([avatar, entries]) => ({ avatar, entries }));
    return store;
}

/**
 * @param {unknown} store
 * @param {unknown} avatar
 * @returns {{ book: string, uid: string, title: string }[]}
 */
export function getCardEntryExclusions(store, avatar) {
    const name = cleanText(avatar);
    if (!name) {
        return [];
    }
    const card = normalizeCardEntryExclusions(store).cards.find(item => item.avatar === name);
    return card ? card.entries.map(entry => ({ ...entry })) : [];
}

/**
 * @param {unknown} store
 * @param {unknown} avatar
 * @returns {string[]} Identity keys, see `worldInfoEntryIdentityKey`.
 */
export function getCardExcludedEntryKeys(store, avatar) {
    return getCardEntryExclusions(store, avatar).map(entry => worldInfoEntryIdentityKey(entry.book, entry.uid));
}

/**
 * A short stable fingerprint of one card's exclusions, for cache keys.
 * @param {unknown} store
 * @param {unknown} avatar
 */
export function getCardEntryExclusionRevision(store, avatar) {
    const keys = getCardExcludedEntryKeys(store, avatar).sort();
    let hash = 0x811c9dc5;
    const text = JSON.stringify(keys);
    for (let index = 0; index < text.length; index++) {
        hash ^= text.charCodeAt(index);
        hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    return `${keys.length}:${hash.toString(36)}`;
}

function mapCards(store, mapper) {
    const current = normalizeCardEntryExclusions(store);
    const cards = [];
    for (const card of current.cards) {
        const next = mapper(card);
        if (next && next.avatar && next.entries.length) {
            cards.push(next);
        }
    }
    return normalizeCardEntryExclusions({ version: CARD_ENTRY_EXCLUSIONS_VERSION, cards });
}

/**
 * Replaces one card's exclusions. An empty list removes the card.
 * @param {unknown} store
 * @param {unknown} avatar
 * @param {{ book: unknown, uid: unknown, title?: unknown }[]} entries
 */
export function setCardEntryExclusions(store, avatar, entries) {
    const name = cleanText(avatar);
    const current = normalizeCardEntryExclusions(store);
    if (!name) {
        return current;
    }
    const next = normalizeEntries(entries);
    const cards = current.cards.filter(card => card.avatar !== name);
    if (next.length) {
        cards.push({ avatar: name, entries: next });
    }
    return normalizeCardEntryExclusions({ version: CARD_ENTRY_EXCLUSIONS_VERSION, cards });
}

/**
 * Follows a card file rename. Exclusions already stored under the new name are kept and merged.
 */
export function renameCardInExclusions(store, oldAvatar, newAvatar) {
    const from = cleanText(oldAvatar);
    const to = cleanText(newAvatar);
    const current = normalizeCardEntryExclusions(store);
    if (!from || !to || from === to) {
        return current;
    }
    const moved = current.cards.find(card => card.avatar === from);
    if (!moved) {
        return current;
    }
    const existing = current.cards.find(card => card.avatar === to);
    const cards = current.cards.filter(card => card.avatar !== from && card.avatar !== to);
    cards.push({ avatar: to, entries: [...(existing?.entries ?? []), ...moved.entries] });
    return normalizeCardEntryExclusions({ version: CARD_ENTRY_EXCLUSIONS_VERSION, cards });
}

/** Removes a deleted card's exclusions. */
export function removeCardFromExclusions(store, avatar) {
    const name = cleanText(avatar);
    return mapCards(store, card => card.avatar === name ? null : card);
}

/** Follows a lorebook rename. */
export function renameBookInExclusions(store, oldBook, newBook) {
    const from = cleanText(oldBook);
    const to = cleanText(newBook);
    if (!from || !to || from === to) {
        return normalizeCardEntryExclusions(store);
    }
    return mapCards(store, card => ({
        avatar: card.avatar,
        entries: card.entries.map(entry => entry.book === from ? { ...entry, book: to } : entry),
    }));
}

/** Removes exclusions that point at a deleted lorebook. */
export function removeBookFromExclusions(store, book) {
    const name = cleanText(book);
    return mapCards(store, card => ({ avatar: card.avatar, entries: card.entries.filter(entry => entry.book !== name) }));
}

/**
 * Removes exclusions that point at a deleted entry, so a later entry that reuses the UID
 * starts visible instead of inheriting the old choice.
 */
export function removeEntryFromExclusions(store, book, uid) {
    const key = worldInfoEntryIdentityKey(book, uid);
    return mapCards(store, card => ({
        avatar: card.avatar,
        entries: card.entries.filter(entry => worldInfoEntryIdentityKey(entry.book, entry.uid) !== key),
    }));
}

/**
 * Keeps the remembered title in step with an ordinary edit of the entry's title, so the
 * exclusion follows the same concept.
 */
export function updateEntryTitleInExclusions(store, book, uid, title) {
    const key = worldInfoEntryIdentityKey(book, uid);
    const nextTitle = cleanTitle(title);
    return mapCards(store, card => ({
        avatar: card.avatar,
        entries: card.entries.map(entry => worldInfoEntryIdentityKey(entry.book, entry.uid) === key ? { ...entry, title: nextTitle } : entry),
    }));
}

/**
 * Whether any card excludes this entry (cheap check before saving settings).
 */
export function isEntryInExclusions(store, book, uid) {
    const key = worldInfoEntryIdentityKey(book, uid);
    return Boolean(key) && normalizeCardEntryExclusions(store).cards
        .some(card => card.entries.some(entry => worldInfoEntryIdentityKey(entry.book, entry.uid) === key));
}

/** Whether any card has an exclusion in this lorebook. */
export function isBookInExclusions(store, book) {
    const name = cleanText(book);
    return Boolean(name) && normalizeCardEntryExclusions(store).cards.some(card => card.entries.some(entry => entry.book === name));
}

/**
 * Whether two stores hold the same exclusions.
 */
export function areCardEntryExclusionsEqual(left, right) {
    return JSON.stringify(normalizeCardEntryExclusions(left)) === JSON.stringify(normalizeCardEntryExclusions(right));
}

/**
 * @param {object} entry
 * @returns {string}
 */
export function getEntryTitle(entry) {
    const comment = cleanTitle(entry?.comment);
    if (comment) {
        return comment;
    }
    const keys = Array.isArray(entry?.key) ? entry.key.map(cleanTitle).filter(Boolean) : [];
    return keys.join(', ');
}

/**
 * Lower-cased, accent-free and punctuation-free text for comparing names.
 * @param {unknown} value
 */
export function normalizeName(value) {
    return cleanText(value)
        .normalize('NFKD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/['\u2019`]s\b/g, '')
        .replace(/[^\p{L}\p{N}]+/gu, ' ')
        .trim();
}

/**
 * How a remembered exclusion relates to the lorebook as it is now.
 * - 'ok': the entry exists with the remembered title (or no title was remembered).
 * - 'changed': the UID now holds an entry with another title; the exclusion still applies
 *   and the picker asks the user to confirm it, since a reused UID may be another concept.
 * - 'missing': the entry or its book is gone.
 * @param {{ title?: string }} exclusion
 * @param {object|null|undefined} liveEntry
 * @returns {'ok'|'changed'|'missing'}
 */
export function getCardExclusionStatus(exclusion, liveEntry) {
    if (!liveEntry || typeof liveEntry !== 'object') {
        return 'missing';
    }
    const remembered = normalizeName(exclusion?.title);
    const current = normalizeName(getEntryTitle(liveEntry));
    return !remembered || remembered === current ? 'ok' : 'changed';
}

const MULTI_CONCEPT_PATTERN = /\s(?:&|and|x|vs\.?|with)\s|[&+/,;\u00d7]|\s-\s/i;

/**
 * Whether a title names more than one concept ('Kaveh & Alhaitham', 'Kaveh x Alhaitham',
 * 'Sumeru, Aaru Village'). Those are relationship or overview entries, which a card about
 * one of them does not cover on its own.
 * @param {unknown} title
 */
export function isMultiConceptTitle(title) {
    return MULTI_CONCEPT_PATTERN.test(cleanText(title));
}

function isDistinctiveName(name) {
    return name.length >= 3 || /[^\x00-\x7f]/.test(name);
}

/**
 * High-confidence suggestions of entries a card already covers. A suggestion needs either
 * an entry title equal to one of the card's names, or a plain (non-selective) entry whose
 * primary keys all name the same one person. Directional relationship entries (selective
 * with secondary keys) and titles that name several concepts are never suggested.
 * @param {{
 *   names?: unknown[],
 *   entries?: { book: string, uid: unknown, comment?: string, key?: unknown[], keysecondary?: unknown[], selective?: boolean, disable?: boolean }[],
 *   excluded?: Iterable<string>,
 * }} options `names` are the display name, cast names and aliases and the names split from
 * the card name. `excluded` holds identity keys already chosen.
 * @returns {{ book: string, uid: string, title: string, name: string, reason: 'title'|'keys' }[]}
 */
export function suggestCardEntryExclusions({ names = [], entries = [], excluded = [] } = {}) {
    const nameLookup = new Map();
    for (const group of Array.isArray(names) ? names : []) {
        const variants = (Array.isArray(group) ? group : [group]).map(cleanTitle).filter(Boolean);
        const person = variants[0];
        for (const display of variants) {
            const normalized = normalizeName(display);
            if (normalized && isDistinctiveName(normalized) && !nameLookup.has(normalized)) {
                nameLookup.set(normalized, person);
            }
        }
    }
    if (!nameLookup.size) {
        return [];
    }
    const skip = new Set(excluded ?? []);
    const seen = new Set();
    const suggestions = [];
    for (const entry of Array.isArray(entries) ? entries : []) {
        const book = cleanText(entry?.book);
        const key = worldInfoEntryIdentityKey(book, entry?.uid);
        if (!key || skip.has(key) || seen.has(key) || entry.disable == true) {
            continue;
        }
        const title = getEntryTitle(entry);
        if (!title || isMultiConceptTitle(title)) {
            continue;
        }
        const secondary = Array.isArray(entry.keysecondary) ? entry.keysecondary.map(normalizeName).filter(Boolean) : [];
        if (entry.selective && secondary.length) {
            continue;
        }
        let match = null;
        const normalizedTitle = normalizeName(title);
        if (nameLookup.has(normalizedTitle)) {
            match = { name: nameLookup.get(normalizedTitle), reason: 'title' };
        } else {
            const rawKeys = Array.isArray(entry.key) ? entry.key.map(cleanText).filter(Boolean) : [];
            const primary = rawKeys.map(normalizeName).filter(Boolean);
            if (primary.length && !rawKeys.some(isMultiConceptTitle) && primary.every(item => nameLookup.has(item))) {
                const people = new Set(primary.map(item => nameLookup.get(item)));
                if (people.size === 1) {
                    match = { name: [...people][0], reason: 'keys' };
                }
            }
        }
        if (match) {
            seen.add(key);
            suggestions.push({ book, uid: cleanText(entry.uid), title, ...match });
        }
    }
    return suggestions;
}

/**
 * Collects the names a card goes by, for `suggestCardEntryExclusions`: one group per person.
 * `castGroups` holds one array per cast member (name first, then aliases), so aliases count
 * as that person; the display name and each name split from it are their own groups.
 * @param {{ displayName?: unknown, castGroups?: unknown[][], splitNames?: unknown[] }} options
 * @returns {string[][]}
 */
export function collectCardSuggestionNames({ displayName = '', castGroups = [], splitNames = [] } = {}) {
    const groups = [];
    const seen = new Set();
    const rawGroups = [
        [displayName],
        ...(Array.isArray(castGroups) ? castGroups : []).map(group => Array.isArray(group) ? group : [group]),
        ...(Array.isArray(splitNames) ? splitNames : []).map(name => [name]),
    ];
    for (const rawGroup of rawGroups) {
        const group = [];
        for (const raw of rawGroup) {
            const name = cleanTitle(raw);
            const normalized = normalizeName(name);
            if (name && normalized && !seen.has(normalized)) {
                seen.add(normalized);
                group.push(name);
            }
        }
        if (group.length) {
            groups.push(group);
        }
    }
    return groups;
}

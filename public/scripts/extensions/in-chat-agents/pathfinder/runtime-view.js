// Neconyan: the card-scoped view of a lorebook that Pawthfinder works with. Entries the
// speaking card cannot see (its character filter rejects the card, or the card excludes the
// entry) are left out of trees, searches, reads and write targets. Stored books, cached
// canonical trees and saved waypoint layouts are never changed: every view is a copy.
// Kept free of browser globals and server modules, so the page and the server share it.

import {
    createWorldInfoCardContext,
    createWorldInfoEligibilityPredicate,
    getPathfinderRejection,
    isCardExcludedEntry,
    passesCharacterFilter,
} from '../../../world-info-eligibility.js';
import { getCardExcludedEntryKeys, normalizeCardEntryExclusions } from '../../../world-info-card-exclusions.js';

const CACHE_KEY_VERSION = 1;

function cleanText(value) {
    return typeof value === 'string' ? value : (typeof value === 'number' && Number.isFinite(value) ? String(value) : '');
}

function exclusionRevision(keys) {
    let hash = 0x811c9dc5;
    const text = JSON.stringify(keys);
    for (let index = 0; index < text.length; index++) {
        hash ^= text.charCodeAt(index);
        hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    return `${keys.length}:${hash.toString(36)}`;
}

/**
 * The card Pawthfinder serves: the speaking card, or in a group the speaking member. A dual
 * card ('Kaveh & Alhaitham.png') is one card with its own exclusions.
 * @param {{ avatar?: string, characterFile?: string, tags?: unknown[], exclusions?: unknown, excludedEntries?: Iterable<unknown> }} [options]
 * `exclusions` is the account store (`world_info.cardEntryExclusions`); `excludedEntries`
 * (identity keys or `[book, uid]` tuples) wins when both are given.
 */
export function createPathfinderCardScope({ avatar = '', characterFile, tags = [], exclusions, excludedEntries } = {}) {
    const cleanAvatar = cleanText(avatar);
    const source = excludedEntries ?? getCardExcludedEntryKeys(normalizeCardEntryExclusions(exclusions), cleanAvatar);
    const context = createWorldInfoCardContext({
        avatar: cleanAvatar,
        characterFile,
        tags: Array.isArray(tags) ? tags : [],
        excludedEntries: source,
    });
    const keys = [...context.excluded].sort();
    return Object.freeze({
        scoped: Boolean(context.avatar || context.characterFile),
        avatar: context.avatar,
        characterFile: context.characterFile,
        tags: Object.freeze([...context.tags].sort()),
        excludedEntries: Object.freeze(keys),
        exclusionRevision: exclusionRevision(keys),
        context,
    });
}

const EMPTY_SCOPE = createPathfinderCardScope();

/** A scope for no card: character filters still apply, nothing is excluded. */
export function getEmptyPathfinderCardScope() {
    return EMPTY_SCOPE;
}

function isScope(value) {
    return Boolean(value && typeof value === 'object' && value.context?.excluded instanceof Set);
}

function scopeOrEmpty(scope) {
    return isScope(scope) ? scope : EMPTY_SCOPE;
}

/**
 * Reads the speaking card from a `SillyTavern.getContext()` value. During group generation
 * `characterId` is the speaking member. Without a selected card the scope is empty.
 * @param {object|null|undefined} ctx
 */
export function resolvePathfinderCardScopeFromContext(ctx) {
    const character = ctx?.characters?.[ctx?.characterId];
    const avatar = cleanText(character?.avatar);
    if (!avatar) {
        return EMPTY_SCOPE;
    }
    const tags = ctx?.tagMap?.[avatar];
    return createPathfinderCardScope({
        avatar,
        tags: Array.isArray(tags) ? tags : [],
        exclusions: ctx?.worldInfoSettings?.cardEntryExclusions,
    });
}

let currentScope = null;

/** Pins the scope tools and retrieval use; `null` returns to reading the live context. */
export function setPathfinderCardScope(scope) {
    currentScope = isScope(scope) ? scope : null;
}

/** @returns {object|null} The pinned scope, or null when none is pinned. */
export function getPathfinderCardScope() {
    return currentScope;
}

/**
 * Whether Pawthfinder may see an entry while serving this card.
 * @param {string} bookName
 * @param {object} entry
 * @param {object} [scope]
 */
export function isPathfinderEntryVisible(bookName, entry, scope) {
    return getPathfinderRejection(entry, scopeOrEmpty(scope).context, bookName) === null;
}

/**
 * Whether the card itself hides an entry (character filter or card exclusion). Disabled
 * entries are not card-hidden, so writes that may touch them can still ask this.
 * @param {string} bookName
 * @param {object} entry
 * @param {object} [scope]
 */
export function isPathfinderEntryHiddenFromCard(bookName, entry, scope) {
    if (!entry || typeof entry !== 'object') {
        return false;
    }
    const { context } = scopeOrEmpty(scope);
    return !passesCharacterFilter(entry, context) || isCardExcludedEntry(context, bookName, entry.uid);
}

/**
 * A one-argument predicate, safe to hand to `Array.prototype.filter`.
 * @param {string} bookName
 * @param {object} [scope]
 * @returns {(entry: object) => boolean}
 */
export function createPathfinderEntryFilter(bookName, scope) {
    return createWorldInfoEligibilityPredicate('pathfinder', scopeOrEmpty(scope).context, bookName);
}

/**
 * UIDs (as strings) of the entries in a book this card may see.
 * @param {string} bookName
 * @param {object} bookData
 * @param {object} [scope]
 * @returns {Set<string>}
 */
export function getPathfinderVisibleUids(bookName, bookData, scope) {
    const visible = new Set();
    const entries = bookData?.entries;
    if (!entries || typeof entries !== 'object') {
        return visible;
    }
    for (const [key, entry] of Object.entries(entries)) {
        if (!entry || typeof entry !== 'object') continue;
        const uid = entry.uid ?? key;
        if (isPathfinderEntryVisible(bookName, entry.uid === undefined ? { ...entry, uid } : entry, scope)) {
            visible.add(String(uid));
        }
    }
    return visible;
}

function visibilityTest(isVisibleUid) {
    if (typeof isVisibleUid === 'function') {
        return uid => Boolean(isVisibleUid(uid));
    }
    if (isVisibleUid instanceof Set) {
        return uid => isVisibleUid.has(uid) || isVisibleUid.has(String(uid));
    }
    return () => false;
}

const COUNT_FIELDS = Object.freeze(['entryCount', 'count', 'totalEntries']);

function pruneNode(node, isVisible, depth) {
    if (!node || typeof node !== 'object' || depth > 64) {
        return null;
    }
    const sourceEntries = Array.isArray(node.entries) ? node.entries : [];
    const sourceChildren = Array.isArray(node.children) ? node.children : [];
    const entries = sourceEntries.filter(uid => isVisible(uid));
    const children = [];
    for (const child of sourceChildren) {
        const pruned = pruneNode(child, isVisible, depth + 1);
        if (pruned) children.push(pruned);
    }
    const copy = { ...node, entries, children };
    const total = countEntries(copy);
    // A branch that held lore and now holds none would only advertise hidden lore by name.
    if (depth > 0 && total === 0 && countEntries(node) > 0) {
        return null;
    }
    for (const field of COUNT_FIELDS) {
        if (Object.hasOwn(copy, field)) {
            copy[field] = field === 'count' || field === 'entryCount' ? entries.length : total;
        }
    }
    return copy;
}

function countEntries(node, depth = 0) {
    if (!node || typeof node !== 'object' || depth > 64) return 0;
    const entries = Array.isArray(node.entries) ? node.entries.length : 0;
    const children = Array.isArray(node.children) ? node.children : [];
    return children.reduce((sum, child) => sum + countEntries(child, depth + 1), entries);
}

/**
 * A pruned deep copy of a waypoint tree. Entries the test rejects are dropped; a waypoint whose
 * branch held entries and is left with none is dropped too, so its title cannot hint at hidden
 * lore. Waypoints that never held entries stay (they are move targets). Count
 * fields, where a tree carries them, are recomputed. The source tree is never modified.
 * @param {object|null} tree
 * @param {((uid: unknown) => boolean)|Set<unknown>} isVisibleUid
 * @returns {object|null}
 */
export function filterPathfinderTreeView(tree, isVisibleUid) {
    if (!tree || typeof tree !== 'object') {
        return null;
    }
    return pruneNode(tree, visibilityTest(isVisibleUid), 0);
}

function normalizePermissions(value) {
    if (!value || typeof value !== 'object') {
        return value === undefined ? null : String(value);
    }
    if (Array.isArray(value)) {
        return value.map(normalizePermissions);
    }
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, normalizePermissions(value[key])]));
}

/**
 * Key for a cached view: the book and its revision, the speaking card, its tags, its
 * exclusion revision and the book permissions in force.
 * @param {{ book?: string, bookRevision?: unknown, scope?: object, permissions?: unknown }} options
 */
export function getPathfinderRuntimeCacheKey({ book = '', bookRevision = '', scope, permissions } = {}) {
    const card = scopeOrEmpty(scope);
    return JSON.stringify([
        CACHE_KEY_VERSION,
        cleanText(book),
        bookRevision === undefined || bookRevision === null ? '' : String(bookRevision),
        card.avatar,
        card.characterFile,
        card.tags,
        card.exclusionRevision,
        normalizePermissions(permissions),
    ]);
}

/**
 * A shallow copy of a book whose `entries` holds only what this card may see. The copy shares
 * entry objects with the source, so callers must not edit them or save the copy.
 * @param {string} bookName
 * @param {object} bookData
 * @param {object} [scope]
 */
export function filterPathfinderBookView(bookName, bookData, scope) {
    if (!bookData || typeof bookData !== 'object' || !bookData.entries || typeof bookData.entries !== 'object') {
        return bookData ?? null;
    }
    const visible = getPathfinderVisibleUids(bookName, bookData, scope);
    const entries = {};
    for (const [key, entry] of Object.entries(bookData.entries)) {
        if (entry && typeof entry === 'object' && visible.has(String(entry.uid ?? key))) {
            entries[key] = entry;
        }
    }
    return { ...bookData, entries };
}

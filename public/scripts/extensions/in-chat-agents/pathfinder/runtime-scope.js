// Neconyan: page-side glue for the card-scoped Pawthfinder view. It resolves the speaking card
// from the live context and remembers, in memory only, which entry data each canonical tree
// was built from. Views are fresh pruned copies (canonical trees can be edited in place, so a
// cached copy could go stale); canonical trees and saved layouts stay untouched.

import { getTree } from './tree-store.js';
import {
    filterPathfinderTreeView,
    getPathfinderCardScope,
    getPathfinderVisibleUids,
    isPathfinderEntryHiddenFromCard,
    resolvePathfinderCardScopeFromContext,
} from './runtime-view.js';

const treeSources = new WeakMap();

/**
 * The card Pawthfinder serves right now: a pinned scope, or the live speaking card.
 * Read it again at each step of long work, as the speaker can change.
 */
export function getActivePathfinderCardScope() {
    return getPathfinderCardScope()
        ?? resolvePathfinderCardScopeFromContext(globalThis.window?.SillyTavern?.getContext?.());
}

function entrySnapshot(entry, key) {
    return {
        uid: entry.uid ?? key,
        disable: entry.disable,
        agentBlacklisted: entry.agentBlacklisted,
        characterFilter: entry.characterFilter === undefined ? undefined : structuredClone(entry.characterFilter),
    };
}

/**
 * Records the entry data a canonical tree was derived from, so its card views can be built
 * without reloading the book. Call it whenever a tree is built or rebuilt from book data.
 * @param {object} tree
 * @param {object} bookData
 */
export function attachPathfinderTreeEntries(tree, bookData) {
    if (!tree || typeof tree !== 'object' || !bookData?.entries || typeof bookData.entries !== 'object') {
        return;
    }
    const entries = {};
    for (const [key, entry] of Object.entries(bookData.entries)) {
        if (entry && typeof entry === 'object') entries[key] = entrySnapshot(entry, key);
    }
    treeSources.set(tree, { entries });
}

export function hasPathfinderTreeEntries(tree) {
    return Boolean(tree && treeSources.has(tree));
}

/**
 * The card's view of a book's cached tree, or null when no tree is cached. A tree whose
 * source entries were never recorded shows no entries (it fails closed).
 * @param {string} bookName
 * @param {object} [scope]
 * @param {object|null} [tree] Canonical tree; defaults to the cached one.
 */
export function getPathfinderTreeView(bookName, scope = getActivePathfinderCardScope(), tree = getTree(bookName)) {
    if (!tree) return null;
    const source = treeSources.get(tree);
    const visible = source ? getPathfinderVisibleUids(bookName, source, scope) : new Set();
    return filterPathfinderTreeView(tree, uid => visible.has(String(uid)));
}

/**
 * Whether a write tool must treat this entry as missing for the card it serves.
 * @param {string} bookName
 * @param {object} entry
 * @param {object|null} [scope] null means a user action with no card restriction.
 */
export function isEntryHiddenFromScope(bookName, entry, scope) {
    return Boolean(scope) && isPathfinderEntryHiddenFromCard(bookName, entry, scope);
}

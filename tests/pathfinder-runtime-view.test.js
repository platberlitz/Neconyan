import { describe, expect, test } from '@jest/globals';
import {
    createPathfinderCardScope,
    createPathfinderEntryFilter,
    filterPathfinderBookView,
    filterPathfinderTreeView,
    getEmptyPathfinderCardScope,
    getPathfinderCardScope,
    getPathfinderRuntimeCacheKey,
    getPathfinderVisibleUids,
    isPathfinderEntryHiddenFromCard,
    isPathfinderEntryVisible,
    resolvePathfinderCardScopeFromContext,
    setPathfinderCardScope,
} from '../public/scripts/extensions/in-chat-agents/pathfinder/runtime-view.js';
import { getCardEntryExclusionRevision } from '../public/scripts/world-info-card-exclusions.js';

const key = (book, uid) => JSON.stringify([book, String(uid)]);

function book() {
    return { name: 'Lore', extensions: { neconyan_pathfinder: { version: 1, tree: { id: 'root', name: 'Root', description: '', children: [] } } }, entries: {
        1: { uid: 1, comment: 'Harbour', content: 'Open lore.' },
        2: { uid: 2, comment: 'Vault', content: 'Only Other Card.', characterFilter: { names: ['Other Card'], tags: [], isExclude: false } },
        3: { uid: 3, comment: 'Bob', content: 'Not for Alice.', characterFilter: { names: ['Alice'], tags: [], isExclude: true } },
        4: { uid: 4, comment: 'Study', content: 'Tagged cards only.', characterFilter: { names: [], tags: ['tag-a'], isExclude: false } },
        5: { uid: 5, comment: 'Covered', content: 'Alice already covers this.' },
        6: { uid: 6, comment: 'Off', content: 'Disabled.', disable: true },
        7: { uid: 7, comment: 'Agents no', content: 'Blacklisted.', agentBlacklisted: true },
    } };
}

function tree() {
    return {
        id: 'node_root', localId: 'root', name: 'Root', description: 'Top-level waypoint map', entries: [1], totalEntries: 7,
        children: [
            { id: 'node_a', localId: 'a', name: 'Places', description: 'Places waypoint', entries: [2, 4], count: 2, children: [
                { id: 'node_a1', localId: 'a1', name: 'Vault wing', description: 'Named after the vault', entries: [2], children: [] },
            ] },
            { id: 'node_b', localId: 'b', name: 'Bob and friends', description: 'Bob waypoint', entries: [3, 5], children: [] },
            { id: 'node_c', localId: 'c', name: 'New waypoint', description: '', entries: [], children: [] },
        ],
    };
}

const alice = (extra = {}) => createPathfinderCardScope({ avatar: 'Alice.png', tags: ['tag-a'], excludedEntries: [key('Lore', 5)], ...extra });

describe('Pawthfinder card scope', () => {
    test('derives the card file from the avatar and reads exclusions from the account store', () => {
        const store = { version: 1, cards: [
            { avatar: 'Alice.png', entries: [{ book: 'Lore', uid: 5, title: 'Covered' }] },
            { avatar: 'Bob.png', entries: [{ book: 'Lore', uid: 1, title: 'Harbour' }] },
        ] };
        const scope = createPathfinderCardScope({ avatar: 'Alice.png', tags: ['tag-b', 'tag-a'], exclusions: store });
        expect(scope.scoped).toBe(true);
        expect(scope.characterFile).toBe('Alice');
        expect(scope.tags).toEqual(['tag-a', 'tag-b']);
        expect(scope.excludedEntries).toEqual([key('Lore', 5)]);
        expect(Object.isFrozen(scope)).toBe(true);
        expect(createPathfinderCardScope({ avatar: 'Alice.png', exclusions: store, excludedEntries: [['Lore', 1]] }).excludedEntries)
            .toEqual([key('Lore', 1)]);
    });

    test('resolves the speaking card, its tags and exclusions from the page context', () => {
        const ctx = {
            characters: [{ avatar: 'Bob.png' }, { avatar: 'Alice.png' }],
            characterId: 1,
            tagMap: { 'Alice.png': ['tag-a'] },
            worldInfoSettings: { cardEntryExclusions: { version: 1, cards: [{ avatar: 'Alice.png', entries: [{ book: 'Lore', uid: '5' }] }] } },
        };
        const scope = resolvePathfinderCardScopeFromContext(ctx);
        expect(scope.avatar).toBe('Alice.png');
        expect(scope.tags).toEqual(['tag-a']);
        expect(scope.excludedEntries).toEqual([key('Lore', 5)]);
        // In a group the speaking member is characterId.
        expect(resolvePathfinderCardScopeFromContext({ ...ctx, characterId: 0 }).avatar).toBe('Bob.png');
        expect(resolvePathfinderCardScopeFromContext({ ...ctx, characterId: undefined })).toBe(getEmptyPathfinderCardScope());
        expect(resolvePathfinderCardScopeFromContext(null).scoped).toBe(false);
    });

    test('a dual card uses its own exclusions whoever speaks within it', () => {
        const store = { version: 1, cards: [
            { avatar: 'Kaveh & Alhaitham.png', entries: [{ book: 'Lore', uid: '1' }] },
            { avatar: 'Kaveh.png', entries: [{ book: 'Lore', uid: '4' }] },
        ] };
        const scope = resolvePathfinderCardScopeFromContext({ characters: [{ avatar: 'Kaveh & Alhaitham.png' }], characterId: 0,
            tagMap: {}, worldInfoSettings: { cardEntryExclusions: store } });
        expect(scope.characterFile).toBe('Kaveh & Alhaitham');
        expect(scope.excludedEntries).toEqual([key('Lore', 1)]);
        expect(isPathfinderEntryVisible('Lore', book().entries[1], scope)).toBe(false);
        expect(isPathfinderEntryVisible('Lore', { uid: 9, characterFilter: { names: ['Kaveh & Alhaitham'] } }, scope)).toBe(true);
        expect(isPathfinderEntryVisible('Lore', { uid: 9, characterFilter: { names: ['Kaveh'] } }, scope)).toBe(false);
    });

    test('pins and clears a scope', () => {
        const scope = alice();
        setPathfinderCardScope(scope);
        expect(getPathfinderCardScope()).toBe(scope);
        setPathfinderCardScope({ not: 'a scope' });
        expect(getPathfinderCardScope()).toBeNull();
    });
});

describe('Pawthfinder entry visibility', () => {
    test('applies character names, tags, exclusions and the agent rules', () => {
        const entries = book().entries;
        const visible = Object.values(entries).filter(entry => isPathfinderEntryVisible('Lore', entry, alice())).map(entry => entry.uid);
        expect(visible).toEqual([1, 4]);
        const untagged = alice({ tags: [] });
        expect(isPathfinderEntryVisible('Lore', entries[4], untagged)).toBe(false);
        expect(isPathfinderEntryVisible('Lore', entries[5], alice({ excludedEntries: [] }))).toBe(true);
        // Exclusions belong to one book: the same UID elsewhere stays visible.
        expect(isPathfinderEntryVisible('Other Lore', entries[5], alice())).toBe(true);
    });

    test('the filter takes one argument, so Array.filter cannot pass an index as the card', () => {
        const entries = Object.values(book().entries);
        const filter = createPathfinderEntryFilter('Lore', alice());
        expect(filter.length).toBe(1);
        expect(entries.filter(filter).map(entry => entry.uid)).toEqual([1, 4]);
        expect(entries.filter(createPathfinderEntryFilter('Lore')).map(entry => entry.uid)).toEqual([1, 3, 5]);
    });

    test('card-hidden is separate from disabled, so writes can still reach disabled entries', () => {
        const entries = book().entries;
        expect(isPathfinderEntryHiddenFromCard('Lore', entries[6], alice())).toBe(false);
        expect(isPathfinderEntryHiddenFromCard('Lore', entries[5], alice())).toBe(true);
        expect(isPathfinderEntryHiddenFromCard('Lore', entries[2], alice())).toBe(true);
        expect(isPathfinderEntryHiddenFromCard('Lore', null, alice())).toBe(false);
    });

    test('an excluded or filtered entry is indistinguishable from an unknown UID in the book view', () => {
        const source = book();
        const before = structuredClone(source);
        const view = filterPathfinderBookView('Lore', source, alice());
        expect(source).toEqual(before);
        expect(Object.keys(view.entries)).toEqual(['1', '4']);
        expect(view.extensions).toBe(source.extensions);
        const find = uid => Object.values(view.entries).find(entry => entry.uid === uid) ?? null;
        for (const uid of [2, 3, 5, 6, 7]) expect(find(uid)).toEqual(find(99));
        expect(JSON.stringify(view)).not.toMatch(/Vault|Bob|Covered|Alice already/);
        expect(getPathfinderVisibleUids('Lore', source, alice())).toEqual(new Set(['1', '4']));
    });
});

describe('Pawthfinder tree view', () => {
    test('prunes hidden entries and branches they emptied without touching the canonical tree', () => {
        const canonical = tree();
        const before = structuredClone(canonical);
        const visible = getPathfinderVisibleUids('Lore', book(), alice());
        const view = filterPathfinderTreeView(canonical, uid => visible.has(String(uid)));
        expect(canonical).toEqual(before);
        expect(view).not.toBe(canonical);
        expect(view.entries).toEqual([1]);
        expect(view.children.map(node => node.name)).toEqual(['Places', 'New waypoint']);
        expect(view.children[0].entries).toEqual([4]);
        expect(view.children[0].children).toEqual([]);
        expect(view.children[0].id).toBe('node_a');
        expect(view.children[0].localId).toBe('a');
        expect(JSON.stringify(view)).not.toMatch(/Vault wing|Bob and friends|Named after the vault/);
        view.children[0].entries.push(99);
        expect(canonical.children[0].entries).toEqual([2, 4]);
    });

    test('drops a branch whose lore is all hidden even when it keeps an empty sub-waypoint', () => {
        const canonical = tree();
        canonical.children[1].children.push({ id: 'node_b1', localId: 'b1', name: 'Bob notes', description: '', entries: [], children: [] });
        const view = filterPathfinderTreeView(canonical, new Set([1, 4]));
        expect(view.children.map(node => node.name)).toEqual(['Places', 'New waypoint']);
        expect(canonical.children[1].children).toHaveLength(1);
    });

    test('recomputes the counts a tree carries', () => {
        const view = filterPathfinderTreeView(tree(), new Set([1, '4']));
        expect(view.totalEntries).toBe(2);
        expect(view.children[0].count).toBe(1);
    });

    test('keeps the root and already empty waypoints when nothing is visible', () => {
        const view = filterPathfinderTreeView(tree(), () => false);
        expect(view.entries).toEqual([]);
        expect(view.children.map(node => node.name)).toEqual(['New waypoint']);
        expect(filterPathfinderTreeView(null, () => true)).toBeNull();
    });

    test('calls the visibility test with a single argument', () => {
        const calls = [];
        filterPathfinderTreeView(tree(), (...args) => { calls.push(args.length); return true; });
        expect(new Set(calls)).toEqual(new Set([1]));
    });
});

describe('Pawthfinder runtime cache key', () => {
    const base = { book: 'Lore', bookRevision: 3, scope: alice(), permissions: { read: true, write: true } };
    const cacheKey = options => getPathfinderRuntimeCacheKey({ ...base, ...options });

    test('changes with the card, its tags, its exclusions, the book revision and permissions', () => {
        const original = cacheKey();
        expect(cacheKey()).toBe(original);
        expect(cacheKey({ scope: alice({ avatar: 'Bob.png' }) })).not.toBe(original);
        expect(cacheKey({ scope: alice({ tags: ['tag-b'] }) })).not.toBe(original);
        expect(cacheKey({ scope: alice({ excludedEntries: [key('Lore', 4)] }) })).not.toBe(original);
        expect(cacheKey({ bookRevision: 4 })).not.toBe(original);
        expect(cacheKey({ book: 'Other' })).not.toBe(original);
        expect(cacheKey({ permissions: { read: true, write: false } })).not.toBe(original);
    });

    test('ignores tag order and permission key order', () => {
        const original = cacheKey();
        expect(cacheKey({ scope: alice({ tags: ['tag-a'] }) })).toBe(original);
        expect(cacheKey({ permissions: { write: true, read: true } })).toBe(original);
        expect(cacheKey({ scope: createPathfinderCardScope({ avatar: 'Alice.png', tags: ['tag-a'], excludedEntries: [['Lore', '5']] }) })).toBe(original);
    });

    test('tracks the stored exclusion revision', () => {
        const store = { version: 1, cards: [{ avatar: 'Alice.png', entries: [{ book: 'Lore', uid: '5' }] }] };
        const changed = { version: 1, cards: [{ avatar: 'Alice.png', entries: [{ book: 'Lore', uid: '5' }, { book: 'Lore', uid: '6' }] }] };
        expect(getCardEntryExclusionRevision(store, 'Alice.png')).not.toBe(getCardEntryExclusionRevision(changed, 'Alice.png'));
        const before = createPathfinderCardScope({ avatar: 'Alice.png', exclusions: store });
        const after = createPathfinderCardScope({ avatar: 'Alice.png', exclusions: changed });
        expect(before.exclusionRevision).not.toBe(after.exclusionRevision);
        expect(getPathfinderRuntimeCacheKey({ book: 'Lore', scope: before })).not.toBe(getPathfinderRuntimeCacheKey({ book: 'Lore', scope: after }));
    });
});

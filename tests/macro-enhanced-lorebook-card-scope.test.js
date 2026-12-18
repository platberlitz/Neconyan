import { beforeEach, describe, expect, test } from '@jest/globals';
import {
    clearCache,
    findEntry,
    getCardScope,
    getEnabledEntries,
    indexBook,
} from '../public/scripts/extensions/third-party/MacroEnhanced/src/lorebook-cache.js';

function book(entries) {
    return { entries: Object.fromEntries(entries.map(entry => [entry.uid, entry])) };
}

function context({ exclusions = [], tags = [] } = {}) {
    return {
        characters: [{ avatar: 'Kaveh & Alhaitham.png', data: { extensions: { world: 'Genshin Impact' } } }],
        characterId: 0,
        tagMap: { 'Kaveh & Alhaitham.png': tags },
        worldInfoSettings: {
            globalSelect: [],
            charLore: [],
            cardEntryExclusions: {
                version: 1,
                cards: exclusions.length ? [{ avatar: 'Kaveh & Alhaitham.png', entries: exclusions }] : [],
            },
        },
        chatMetadata: {},
    };
}

describe('MacroEnhanced lorebook card scope', () => {
    beforeEach(() => {
        clearCache();
        indexBook('Genshin Impact', book([
            { uid: 1, comment: 'Kaveh', content: 'Shared Kaveh entry.' },
            { uid: 2, comment: 'Kaveh', content: 'Second Kaveh entry.' },
            { uid: 3, comment: 'Sumeru', content: 'City.' },
            { uid: 4, comment: 'Secret', content: 'Hidden by name.', characterFilter: { names: ['Kaveh & Alhaitham'], tags: [], isExclude: true } },
            { uid: 5, comment: 'Tagged', content: 'Needs a tag.', characterFilter: { names: [], tags: ['scholars'], isExclude: false } },
            { uid: 6, comment: 'Off', content: 'Disabled.', disable: true },
        ]));
    });

    test('builds the card scope from the account exclusions and tags', () => {
        const scope = getCardScope(context({ exclusions: [{ book: 'Genshin Impact', uid: '1', title: 'Kaveh' }], tags: ['scholars'] }));
        expect(scope.avatar).toBe('Kaveh & Alhaitham.png');
        expect(scope.characterFile).toBe('Kaveh & Alhaitham');
        expect(scope.tags).toEqual(['scholars']);
        expect([...scope.excluded]).toEqual([JSON.stringify(['Genshin Impact', '1'])]);
    });

    test('lookups skip excluded and filtered entries and fall back to a visible duplicate', () => {
        const ctx = context({ exclusions: [{ book: 'Genshin Impact', uid: '1', title: 'Kaveh' }] });
        expect(findEntry(ctx, 'Kaveh', 'Genshin Impact').entry.uid).toBe(2);
        expect(findEntry(ctx, '1', 'Genshin Impact').entry).toBeNull();
        expect(findEntry(ctx, 'Secret', 'Genshin Impact').entry).toBeNull();
        expect(findEntry(ctx, 'Tagged', 'Genshin Impact').entry).toBeNull();
        expect(findEntry(ctx, 'Sumeru', 'Genshin Impact').entry.uid).toBe(3);
    });

    test('enabled entries follow the card scope when a context is given', () => {
        const ctx = context({ exclusions: [{ book: 'Genshin Impact', uid: '2', title: 'Kaveh' }], tags: ['scholars'] });
        expect(getEnabledEntries(['Genshin Impact'], ctx).map(({ entry }) => entry.uid)).toEqual([1, 3, 5]);
        expect(getEnabledEntries(['Genshin Impact']).map(({ entry }) => entry.uid)).toEqual([1, 2, 3, 4, 5]);
    });
});

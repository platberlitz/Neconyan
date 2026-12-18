import { describe, expect, test } from '@jest/globals';
import {
    areCardEntryExclusionsEqual,
    collectCardSuggestionNames,
    createEmptyCardEntryExclusions,
    getCardEntryExclusionRevision,
    getCardEntryExclusions,
    getCardExcludedEntryKeys,
    getCardExclusionStatus,
    getEntryTitle,
    isBookInExclusions,
    isEntryInExclusions,
    isMultiConceptTitle,
    normalizeCardEntryExclusions,
    normalizeName,
    removeBookFromExclusions,
    removeCardFromExclusions,
    removeEntryFromExclusions,
    renameBookInExclusions,
    renameCardInExclusions,
    setCardEntryExclusions,
    suggestCardEntryExclusions,
    updateEntryTitleInExclusions,
} from '../public/scripts/world-info-card-exclusions.js';

const CARD = 'Kaveh & Alhaitham.png';

function store() {
    return setCardEntryExclusions(createEmptyCardEntryExclusions(), CARD, [
        { book: 'Genshin Impact', uid: 12, title: 'Kaveh' },
        { book: 'Genshin Impact', uid: '13', title: '  Alhaitham  ' },
    ]);
}

describe('stored shape', () => {
    test('matches the documented version 1 layout', () => {
        expect(store()).toEqual({
            version: 1,
            cards: [{
                avatar: CARD,
                entries: [
                    { book: 'Genshin Impact', uid: '12', title: 'Kaveh' },
                    { book: 'Genshin Impact', uid: '13', title: 'Alhaitham' },
                ],
            }],
        });
    });

    test('unreadable values become an empty store', () => {
        for (const value of [null, 'x', { version: 2, cards: [] }, { version: 1 }, { version: 1, cards: 'x' }]) {
            expect(normalizeCardEntryExclusions(value)).toEqual({ version: 1, cards: [] });
        }
    });

    test('normalising drops bad items, merges duplicate cards and dedupes entries', () => {
        const value = normalizeCardEntryExclusions({
            version: 1,
            cards: [
                { avatar: CARD, entries: [{ book: 'B', uid: 1 }, { book: 'B', uid: '1', title: 'dup' }, { book: '', uid: 2 }] },
                { avatar: '', entries: [{ book: 'B', uid: 3 }] },
                { avatar: 'Empty.png', entries: [] },
                { avatar: CARD, entries: [{ book: 'B', uid: 4, title: 'x'.repeat(300) }] },
            ],
        });
        expect(value.cards).toHaveLength(1);
        expect(value.cards[0].entries.map(entry => entry.uid)).toEqual(['1', '4']);
        expect(value.cards[0].entries[1].title).toHaveLength(200);
    });

    test('reads keys and entries for one card only', () => {
        expect(getCardExcludedEntryKeys(store(), CARD)).toEqual(['["Genshin Impact","12"]', '["Genshin Impact","13"]']);
        expect(getCardExcludedEntryKeys(store(), 'Other.png')).toEqual([]);
        expect(getCardEntryExclusions(store(), '')).toEqual([]);
        const copy = getCardEntryExclusions(store(), CARD);
        copy[0].title = 'changed';
        expect(getCardEntryExclusions(store(), CARD)[0].title).toBe('Kaveh');
    });

    test('an empty list removes the card', () => {
        expect(setCardEntryExclusions(store(), CARD, []).cards).toEqual([]);
    });

    test('revisions change with the chosen entries, not their order', () => {
        const reordered = setCardEntryExclusions(store(), CARD, [
            { book: 'Genshin Impact', uid: 13 },
            { book: 'Genshin Impact', uid: 12 },
        ]);
        expect(getCardEntryExclusionRevision(reordered, CARD)).toBe(getCardEntryExclusionRevision(store(), CARD));
        const fewer = setCardEntryExclusions(store(), CARD, [{ book: 'Genshin Impact', uid: 12 }]);
        expect(getCardEntryExclusionRevision(fewer, CARD)).not.toBe(getCardEntryExclusionRevision(store(), CARD));
        expect(getCardEntryExclusionRevision(store(), 'Other.png')).toMatch(/^0:/);
    });

    test('equality compares normalised content', () => {
        expect(areCardEntryExclusionsEqual(store(), JSON.parse(JSON.stringify(store())))).toBe(true);
        expect(areCardEntryExclusionsEqual(store(), createEmptyCardEntryExclusions())).toBe(false);
    });
});

describe('identity lifecycle', () => {
    test('a card rename moves its exclusions and merges with any under the new name', () => {
        const withTarget = setCardEntryExclusions(store(), 'Pair.png', [{ book: 'Other', uid: 1 }]);
        const renamed = renameCardInExclusions(withTarget, CARD, 'Pair.png');
        expect(getCardExcludedEntryKeys(renamed, CARD)).toEqual([]);
        expect(getCardExcludedEntryKeys(renamed, 'Pair.png')).toEqual([
            '["Other","1"]', '["Genshin Impact","12"]', '["Genshin Impact","13"]',
        ]);
        expect(renameCardInExclusions(store(), 'Missing.png', 'Pair.png')).toEqual(store());
    });

    test('deleting a card removes its exclusions', () => {
        expect(removeCardFromExclusions(store(), CARD).cards).toEqual([]);
    });

    test('a lorebook rename follows the book and a delete prunes it', () => {
        const renamed = renameBookInExclusions(store(), 'Genshin Impact', 'Teyvat');
        expect(getCardExcludedEntryKeys(renamed, CARD)).toEqual(['["Teyvat","12"]', '["Teyvat","13"]']);
        expect(isBookInExclusions(renamed, 'Genshin Impact')).toBe(false);
        expect(isBookInExclusions(renamed, 'Teyvat')).toBe(true);
        expect(removeBookFromExclusions(renamed, 'Teyvat').cards).toEqual([]);
    });

    test('deleting an entry prunes it so a reused UID starts visible', () => {
        const pruned = removeEntryFromExclusions(store(), 'Genshin Impact', 12);
        expect(getCardExcludedEntryKeys(pruned, CARD)).toEqual(['["Genshin Impact","13"]']);
        expect(isEntryInExclusions(pruned, 'Genshin Impact', '12')).toBe(false);
        expect(isEntryInExclusions(pruned, 'Genshin Impact', '13')).toBe(true);
    });

    test('an ordinary title edit keeps the exclusion and its remembered title in step', () => {
        const edited = updateEntryTitleInExclusions(store(), 'Genshin Impact', 12, 'Kaveh the architect');
        expect(getCardEntryExclusions(edited, CARD)[0]).toEqual({ book: 'Genshin Impact', uid: '12', title: 'Kaveh the architect' });
        expect(getCardExclusionStatus(getCardEntryExclusions(edited, CARD)[0], { comment: 'Kaveh the architect' })).toBe('ok');
    });

    test('a UID that now holds another concept is flagged, not silently trusted', () => {
        const [kaveh] = getCardEntryExclusions(store(), CARD);
        expect(getCardExclusionStatus(kaveh, { comment: 'Kaveh' })).toBe('ok');
        expect(getCardExclusionStatus(kaveh, { comment: 'kaveh' })).toBe('ok');
        expect(getCardExclusionStatus(kaveh, { comment: 'Nahida' })).toBe('changed');
        expect(getCardExclusionStatus(kaveh, null)).toBe('missing');
        expect(getCardExclusionStatus({ title: '' }, { comment: 'Anything' })).toBe('ok');
    });
});

describe('names and titles', () => {
    test('entry titles fall back to the primary keys', () => {
        expect(getEntryTitle({ comment: ' Kaveh ', key: ['k'] })).toBe('Kaveh');
        expect(getEntryTitle({ comment: '', key: ['Kaveh', ' ', 'architect'] })).toBe('Kaveh, architect');
        expect(getEntryTitle({})).toBe('');
    });

    test('name comparison ignores case, accents, possessives and punctuation', () => {
        expect(normalizeName('Kāveh’s')).toBe('kaveh');
        expect(normalizeName('  Al-Haitham!! ')).toBe('al haitham');
    });

    test('multi-concept titles are recognised', () => {
        for (const title of ['Kaveh & Alhaitham', 'Kaveh and Alhaitham', 'Kaveh x Alhaitham', 'Sumeru, Aaru Village', 'Kaveh/Alhaitham', 'Kaveh vs Alhaitham', 'Kaveh - Alhaitham']) {
            expect(isMultiConceptTitle(title)).toBe(true);
        }
        for (const title of ['Kaveh', 'Alexander', 'Sandrone', 'Xiao']) {
            expect(isMultiConceptTitle(title)).toBe(false);
        }
    });
});

describe('cast-assisted suggestions', () => {
    const names = collectCardSuggestionNames({
        displayName: 'Kaveh & Alhaitham',
        castGroups: [['Kaveh', 'The Architect'], ['Alhaitham', 'Haitham']],
        splitNames: ['Kaveh', 'Alhaitham'],
    });

    test('collects one group per person with aliases and no duplicates', () => {
        expect(names).toEqual([['Kaveh & Alhaitham'], ['Kaveh', 'The Architect'], ['Alhaitham', 'Haitham']]);
    });

    const entries = [
        { book: 'Genshin Impact', uid: 0, comment: 'Kaveh', key: ['Kaveh'] },
        { book: 'Genshin Impact', uid: 1, comment: 'Alhaitham', key: ['Alhaitham', 'scribe'] },
        { book: 'Genshin Impact', uid: 2, comment: 'Sumeru', key: ['Sumeru'] },
        { book: 'Genshin Impact', uid: 3, comment: 'Kaveh and Alhaitham', key: ['Kaveh', 'Alhaitham'] },
        { book: 'Genshin Impact', uid: 4, comment: 'Kaveh', key: ['Kaveh'], selective: true, keysecondary: ['Alhaitham'] },
        { book: 'Genshin Impact', uid: 5, comment: 'Scribe of the Akademiya', key: ['Haitham', 'Alhaitham'] },
        { book: 'Genshin Impact', uid: 6, comment: 'Their house', key: ['Kaveh', 'Haitham'] },
        { book: 'Genshin Impact', uid: 7, comment: 'Kaveh', key: ['Kaveh'], disable: true },
        { book: 'Genshin Impact', uid: 8, comment: '', key: ['The Architect'] },
        { book: 'Genshin Impact', uid: 9, comment: 'Mehrak', key: ['Kaveh & Alhaitham'] },
        { book: 'Other', uid: 0, comment: 'Kaveh', key: ['Kaveh'], selective: true, keysecondary: [] },
    ];

    test('suggests exact titles and single-person keys, never relationships or overviews', () => {
        const suggestions = suggestCardEntryExclusions({ names, entries });
        expect(suggestions.map(item => [item.book, item.uid, item.name, item.reason])).toEqual([
            ['Genshin Impact', '0', 'Kaveh', 'title'],
            ['Genshin Impact', '1', 'Alhaitham', 'title'],
            ['Genshin Impact', '5', 'Alhaitham', 'keys'],
            ['Genshin Impact', '8', 'Kaveh', 'title'],
            ['Other', '0', 'Kaveh', 'title'],
        ]);
    });

    test('skips entries already excluded', () => {
        const suggestions = suggestCardEntryExclusions({ names, entries, excluded: ['["Genshin Impact","0"]'] });
        expect(suggestions.some(item => item.uid === '0' && item.book === 'Genshin Impact')).toBe(false);
    });

    test('ignores very short Latin names and returns nothing without names', () => {
        const short = suggestCardEntryExclusions({ names: [['Al']], entries: [{ book: 'B', uid: 1, comment: 'Al', key: ['Al'] }] });
        expect(short).toEqual([]);
        expect(suggestCardEntryExclusions({ names: [], entries })).toEqual([]);
        const cjk = suggestCardEntryExclusions({ names: [['魈']], entries: [{ book: 'B', uid: 1, comment: '魈', key: ['魈'] }] });
        expect(cjk.map(item => item.uid)).toEqual(['1']);
    });
});

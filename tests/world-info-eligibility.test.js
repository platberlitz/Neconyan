import { describe, expect, test } from '@jest/globals';
import {
    WORLD_INFO_ELIGIBILITY_REASONS as REASONS,
    createWorldInfoCardContext,
    createWorldInfoEligibilityPredicate,
    getNaturalActivationRejection,
    getPathfinderRejection,
    getWorldInfoEligibilityRejection,
    getWorldInfoScanRejection,
    isCardExcludedEntry,
    normalizeCharacterFilter,
    parseWorldInfoEntryIdentityKey,
    passesCharacterFilter,
    worldInfoEntryIdentity,
    worldInfoEntryIdentityKey,
} from '../public/scripts/world-info-eligibility.js';

const card = createWorldInfoCardContext({
    avatar: 'Kaveh & Alhaitham.png',
    tags: ['sumeru'],
    excludedEntries: [['Genshin Impact', 12], '["Genshin Impact","13"]', 'not a key', ['', 3]],
});

function entry(uid, fields = {}) {
    return { uid, world: 'Genshin Impact', key: ['k'], content: `Lore ${uid}`, ...fields };
}

describe('entry identity', () => {
    test('is a book and string UID tuple, never an ambiguous joined string', () => {
        expect(worldInfoEntryIdentity('Genshin Impact', 12)).toEqual(['Genshin Impact', '12']);
        expect(worldInfoEntryIdentityKey('a.b', 'c')).not.toBe(worldInfoEntryIdentityKey('a', 'b.c'));
        expect(worldInfoEntryIdentityKey('Book', 0)).toBe('["Book","0"]');
        expect(worldInfoEntryIdentity('', 1)).toBeNull();
        expect(worldInfoEntryIdentity('Book', null)).toBeNull();
        expect(worldInfoEntryIdentityKey('Book', undefined)).toBe('');
    });

    test('parses its own keys and rejects anything else', () => {
        expect(parseWorldInfoEntryIdentityKey('["Book","4"]')).toEqual(['Book', '4']);
        expect(parseWorldInfoEntryIdentityKey('Book.4')).toBeNull();
        expect(parseWorldInfoEntryIdentityKey('["Book"]')).toBeNull();
        expect(parseWorldInfoEntryIdentityKey('[broken')).toBeNull();
        expect(parseWorldInfoEntryIdentityKey(42)).toBeNull();
    });
});

describe('character filters', () => {
    test('normalise to names, tags and a strict exclude flag', () => {
        expect(normalizeCharacterFilter(null)).toEqual({ names: [], tags: [], isExclude: false });
        expect(normalizeCharacterFilter({ names: ['A', '', 3], tags: 'x', isExclude: 'yes' }))
            .toEqual({ names: ['A', '3'], tags: [], isExclude: false });
    });

    test('names compare with the card file name without its extension', () => {
        expect(card.characterFile).toBe('Kaveh & Alhaitham');
        expect(passesCharacterFilter(entry(1, { characterFilter: { names: ['Kaveh & Alhaitham'] } }), card)).toBe(true);
        expect(passesCharacterFilter(entry(1, { characterFilter: { names: ['Kaveh & Alhaitham.png'] } }), card)).toBe(false);
        expect(passesCharacterFilter(entry(1, { characterFilter: { names: ['Kaveh & Alhaitham'], isExclude: true } }), card)).toBe(false);
        expect(passesCharacterFilter(entry(1, { characterFilter: { names: ['Nahida'], isExclude: true } }), card)).toBe(true);
    });

    test('a card with no tags has an empty tag list, the same in every scan', () => {
        const untagged = createWorldInfoCardContext({ avatar: 'Plain.png' });
        const include = entry(1, { characterFilter: { tags: ['sumeru'] } });
        const exclude = entry(2, { characterFilter: { tags: ['sumeru'], isExclude: true } });
        expect(passesCharacterFilter(include, untagged)).toBe(false);
        expect(passesCharacterFilter(exclude, untagged)).toBe(true);
        expect(passesCharacterFilter(include, card)).toBe(true);
        expect(passesCharacterFilter(exclude, card)).toBe(false);
    });

    test('names and tags must both pass', () => {
        const filtered = entry(1, { characterFilter: { names: ['Kaveh & Alhaitham'], tags: ['mondstadt'] } });
        expect(passesCharacterFilter(filtered, card)).toBe(false);
    });
});

describe('card exclusions', () => {
    test('accept identity keys and tuples and drop malformed items', () => {
        expect([...card.excluded].sort()).toEqual(['["Genshin Impact","12"]', '["Genshin Impact","13"]']);
        expect(Object.isFrozen(card)).toBe(true);
    });

    test('match the exact book and UID', () => {
        expect(isCardExcludedEntry(card, 'Genshin Impact', '12')).toBe(true);
        expect(isCardExcludedEntry(card, 'Genshin Impact', 12)).toBe(true);
        expect(isCardExcludedEntry(card, 'Other Book', 12)).toBe(false);
        expect(isCardExcludedEntry(null, 'Genshin Impact', 12)).toBe(false);
    });

    test('are a hard veto in every eligibility kind', () => {
        for (const kind of ['scan', 'natural', 'pathfinder']) {
            expect(getWorldInfoEligibilityRejection(kind, entry(12), card)).toBe(REASONS.CARD_EXCLUDED);
            expect(getWorldInfoEligibilityRejection(kind, entry(12, { constant: true }), card)).not.toBeNull();
        }
    });

    test('use the explicit book before the entry world', () => {
        const loose = { uid: 12, content: 'x' };
        expect(getWorldInfoScanRejection(loose, card)).toBeNull();
        expect(getWorldInfoScanRejection(loose, card, 'Genshin Impact')).toBe(REASONS.CARD_EXCLUDED);
        expect(getPathfinderRejection({ uid: 13, bookName: 'Genshin Impact' }, card)).toBe(REASONS.CARD_EXCLUDED);
    });
});

describe('eligibility kinds', () => {
    test('World Info scans reject only missing, disabled and card-filtered entries', () => {
        expect(getWorldInfoScanRejection(null, card)).toBe(REASONS.MISSING);
        expect(getWorldInfoScanRejection(entry(1, { disable: true }), card)).toBe(REASONS.DISABLED);
        expect(getWorldInfoScanRejection(entry(1, { characterFilter: { tags: ['other'] } }), card)).toBe(REASONS.CHARACTER_FILTER);
        expect(getWorldInfoScanRejection(entry(1, { agentBlacklisted: true, excludeNaturalActivation: true, constant: true }), card)).toBeNull();
    });

    test('natural activation adds its own reasons', () => {
        expect(getNaturalActivationRejection(entry(1, { agentBlacklisted: true }), card)).toBe(REASONS.AGENT_BLACKLISTED);
        expect(getNaturalActivationRejection(entry(1, { excludeNaturalActivation: true }), card)).toBe(REASONS.NATURAL_EXCLUDED);
        expect(getNaturalActivationRejection(entry(1, { constant: true }), card)).toBe(REASONS.CONSTANT);
        expect(getNaturalActivationRejection(entry(1, { automationId: 'auto-1' }), card)).toBe(REASONS.AUTOMATION);
        expect(getNaturalActivationRejection(entry(1, { decorators: ['@@dont_activate'] }), card)).toBe(REASONS.DONT_ACTIVATE);
        expect(getNaturalActivationRejection(entry(1, { content: '   ' }), card)).toBe(REASONS.EMPTY);
        expect(getNaturalActivationRejection(entry(1, { content: 5 }), card)).toBe(REASONS.EMPTY);
        expect(getNaturalActivationRejection({ world: 'Genshin Impact', content: 'x' }, card)).toBe(REASONS.EMPTY);
    });

    test('natural activation allows keyless entries', () => {
        expect(getNaturalActivationRejection(entry(1, { key: [] }), card)).toBeNull();
        expect(getNaturalActivationRejection(entry(1, { decorators: ['@@dont_activate', '@@activate'] }), card)).toBeNull();
    });

    test('Pawthfinder rejects blacklisted entries but keeps natural-excluded and constant ones', () => {
        expect(getPathfinderRejection(entry(1, { agentBlacklisted: true }), card)).toBe(REASONS.AGENT_BLACKLISTED);
        expect(getPathfinderRejection(entry(1, { disable: true }), card)).toBe(REASONS.DISABLED);
        expect(getPathfinderRejection(entry(1, { excludeNaturalActivation: true, constant: true }), card)).toBeNull();
        expect(getPathfinderRejection(entry(1, { characterFilter: { names: ['Kaveh & Alhaitham'], isExclude: true } }), card))
            .toBe(REASONS.CHARACTER_FILTER);
    });

    test('unknown kinds throw', () => {
        expect(() => getWorldInfoEligibilityRejection('vector', entry(1))).toThrow(TypeError);
        expect(() => createWorldInfoEligibilityPredicate('vector')).toThrow(TypeError);
    });
});

describe('predicates', () => {
    test('stay bound to their card when handed straight to Array.filter', () => {
        const entries = [entry(1), entry(12), entry(2, { disable: true }), entry(3, { agentBlacklisted: true })];
        expect(entries.filter(createWorldInfoEligibilityPredicate('scan', card)).map(item => item.uid)).toEqual([1, 3]);
        expect(entries.filter(createWorldInfoEligibilityPredicate('pathfinder', card)).map(item => item.uid)).toEqual([1]);
        expect(entries.filter(createWorldInfoEligibilityPredicate('natural', card, 'Genshin Impact')).map(item => item.uid)).toEqual([1]);
    });

    test('work without a card', () => {
        const entries = [entry(1), entry(12)];
        expect(entries.filter(createWorldInfoEligibilityPredicate('scan')).map(item => item.uid)).toEqual([1, 12]);
    });
});

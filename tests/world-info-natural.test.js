import { describe, expect, test } from '@jest/globals';
import { createWorldInfoCardContext } from '../public/scripts/world-info-eligibility.js';
import {
    DEFAULT_NATURAL_SETTINGS,
    NATURAL_GENTLE_INTRODUCTION_NOTE,
    NATURAL_REPLY_EXTRA_KEY,
    applyNaturalIntroduction,
    collectNaturalPool,
    compareNaturalCandidates,
    createNaturalKeywordPolicy,
    createNaturalReplyLore,
    getNaturalReplyHistory,
    hasNaturalReplyLore,
    isNaturalActivationOn,
    isNaturalKeywordReplacementOn,
    isValidNaturalChoice,
    isValidNaturalSettings,
    isValidNaturalSnapshot,
    normalizeNaturalSettings,
    readNaturalReplyChoice,
    readNaturalReplyLore,
    selectNaturalEntries,
} from '../public/scripts/world-info-natural.js';

const random = (settings) => normalizeNaturalSettings({ mode: 'random', ...settings });

function sequence(...values) {
    const queue = [...values];
    const source = () => {
        if (!queue.length) {
            throw new Error('Unexpected random draw');
        }
        return queue.shift();
    };
    source.remaining = () => queue.length;
    return source;
}

function entry(world, uid, fields = {}) {
    return { world, uid, key: ['k'], content: `${world} ${uid}`, ...fields };
}

function pool(count) {
    return collectNaturalPool(Array.from({ length: count }, (_, index) => entry('Book', index)));
}

function reply(keys, fields = {}) {
    return { is_user: false, mes: 'reply', extra: keys ? { [NATURAL_REPLY_EXTRA_KEY]: createNaturalReplyLore(keys) } : {}, ...fields };
}

describe('settings', () => {
    test('default to off with the documented values', () => {
        expect(normalizeNaturalSettings()).toEqual({
            version: 1, mode: 'off', keywordMode: 'keep', chance: 15, maxEntries: 1, repeatAfter: 10,
            modelSource: 'profile', profileId: '', decisionPreset: '', reuseOnSwipe: true, gentleIntroduction: true,
        });
        expect(DEFAULT_NATURAL_SETTINGS.mode).toBe('off');
    });

    test('clamp numbers, accept numeric text and fall back on unknown values', () => {
        expect(normalizeNaturalSettings({
            mode: 'sometimes', keywordMode: 'replace', chance: '150', maxEntries: 0, repeatAfter: 12.6,
            modelSource: 'decision', profileId: `  ${'p'.repeat(250)}`, reuseOnSwipe: 'no', gentleIntroduction: false, extra: 1,
        })).toEqual({
            version: 1, mode: 'off', keywordMode: 'replace', chance: 100, maxEntries: 1, repeatAfter: 13,
            modelSource: 'decision', profileId: 'p'.repeat(200), decisionPreset: '', reuseOnSwipe: true, gentleIntroduction: false,
        });
        expect(normalizeNaturalSettings({ chance: -5, maxEntries: 9, repeatAfter: 'x' })).toMatchObject({ chance: 0, maxEntries: 3, repeatAfter: 10 });
    });

    test('strict validation accepts only the exact normalised shape', () => {
        expect(isValidNaturalSettings(normalizeNaturalSettings({ mode: 'random' }))).toBe(true);
        expect(isValidNaturalSettings({ ...normalizeNaturalSettings(), chance: 101 })).toBe(false);
        expect(isValidNaturalSettings({ ...normalizeNaturalSettings(), chance: '15' })).toBe(false);
        expect(isValidNaturalSettings({ ...normalizeNaturalSettings(), extra: true })).toBe(false);
        expect(isValidNaturalSettings([])).toBe(false);
    });

    test('report whether natural activation and keyword replacement are on', () => {
        expect(isNaturalActivationOn({ mode: 'off' })).toBe(false);
        expect(isNaturalActivationOn({ mode: 'ai' })).toBe(true);
        expect(isNaturalKeywordReplacementOn({ mode: 'off', keywordMode: 'replace' })).toBe(false);
        expect(isNaturalKeywordReplacementOn({ mode: 'random', keywordMode: 'replace' })).toBe(true);
    });
});

describe('keyword policy', () => {
    const card = createWorldInfoCardContext({ avatar: 'Nova.png', excludedEntries: [['Book', 9]] });

    test('suppresses keywords only for natural-eligible entries when replacing', () => {
        const policy = createNaturalKeywordPolicy({ mode: 'random', keywordMode: 'replace' }, card);
        expect(policy(entry('Book', 1))).toBe(true);
        expect(policy(entry('Book', 2, { excludeNaturalActivation: true }))).toBe(false);
        expect(policy(entry('Book', 3, { agentBlacklisted: true }))).toBe(false);
        expect(policy(entry('Book', 9))).toBe(false);
    });

    test('keeps every keyword when keeping keywords or when off', () => {
        expect(createNaturalKeywordPolicy({ mode: 'random', keywordMode: 'keep' }, card)(entry('Book', 1))).toBe(false);
        expect(createNaturalKeywordPolicy({ mode: 'off', keywordMode: 'replace' }, card)(entry('Book', 1))).toBe(false);
    });
});

describe('pool', () => {
    test('is ordered by book then numeric UID and skips duplicates, recent and ineligible entries', () => {
        const card = createWorldInfoCardContext({ avatar: 'Nova.png', excludedEntries: [['B', 4]] });
        const result = collectNaturalPool([
            entry('B', 10), entry('A', 2), entry('B', 9), entry('A', 2), entry('B', 4),
            entry('A', 3, { constant: true }), entry('A', 5, { key: [] }), entry('A', 6),
            entry('A', 7, { automationId: 'auto' }), entry('C', 1, { excludeNaturalActivation: true }),
        ], { context: card, recentKeys: ['["A","6"]'] });
        expect(result.map(item => item.key)).toEqual(['["A","2"]', '["A","5"]', '["B","9"]', '["B","10"]']);
    });

    test('honours an extra blocking rule', () => {
        const result = collectNaturalPool([entry('A', 1), entry('A', 2)], { isBlocked: item => item.uid === 1 });
        expect(result.map(item => item.uid)).toEqual(['2']);
    });

    test('compares UIDs that are not numbers as text', () => {
        expect(compareNaturalCandidates({ book: 'A', uid: 'b' }, { book: 'A', uid: 'a' })).toBeGreaterThan(0);
        expect(compareNaturalCandidates({ book: 'A', uid: '2' }, { book: 'A', uid: '10' })).toBeLessThan(0);
    });
});

describe('random selection', () => {
    test('rolls the chance once and misses without touching the pool', () => {
        const source = sequence(0.5);
        expect(selectNaturalEntries({ pool: pool(4), settings: random({ chance: 15 }), random: source }))
            .toEqual({ reason: 'chance_missed', selected: [], draws: 1 });
        expect(source.remaining()).toBe(0);
    });

    test('0% never draws and 100% skips the chance draw', () => {
        expect(selectNaturalEntries({ pool: pool(4), settings: random({ chance: 0 }), random: sequence() }))
            .toEqual({ reason: 'chance_zero', selected: [], draws: 0 });
        const result = selectNaturalEntries({ pool: pool(4), settings: random({ chance: 100 }), random: sequence(0.5) });
        expect(result.reason).toBe('selected');
        expect(result.draws).toBe(1);
        expect(result.selected.map(item => item.uid)).toEqual(['2']);
    });

    test('samples without replacement with a partial Fisher-Yates shuffle', () => {
        const result = selectNaturalEntries({ pool: pool(4), settings: random({ chance: 50, maxEntries: 3 }), random: sequence(0.1, 0.99, 0, 0.5) });
        expect(result.draws).toBe(4);
        expect(result.selected.map(item => item.uid)).toEqual(['3', '1', '0']);
        expect(new Set(result.selected.map(item => item.key)).size).toBe(3);
    });

    test('a last remaining entry needs no draw and a small pool caps the count', () => {
        const result = selectNaturalEntries({ pool: pool(2), settings: random({ chance: 100, maxEntries: 3 }), random: sequence(0.9) });
        expect(result.selected.map(item => item.uid)).toEqual(['1', '0']);
        expect(result.draws).toBe(1);
        const single = selectNaturalEntries({ pool: pool(1), settings: random({ chance: 100 }), random: sequence() });
        expect(single).toMatchObject({ reason: 'selected', draws: 0 });
    });

    test('an empty pool draws nothing', () => {
        expect(selectNaturalEntries({ pool: [], settings: random({ chance: 50 }), random: sequence() }))
            .toEqual({ reason: 'empty_pool', selected: [], draws: 0 });
    });

    test('is deterministic for the same draws', () => {
        const run = () => selectNaturalEntries({ pool: pool(6), settings: random({ chance: 40, maxEntries: 2 }), random: sequence(0.2, 0.7, 0.3) });
        expect(run()).toEqual(run());
    });

    test('rejects a broken random source', () => {
        for (const value of [1, -0.1, Number.NaN, '0.5']) {
            expect(() => selectNaturalEntries({ pool: pool(2), settings: random({ chance: 50 }), random: () => value })).toThrow(RangeError);
        }
    });

    test('off draws nothing', () => {
        expect(selectNaturalEntries({ pool: pool(2), settings: { mode: 'off' }, random: sequence() }))
            .toEqual({ reason: 'off', selected: [], draws: 0 });
    });
});

describe('reused and chosen selections', () => {
    test('reuse keeps eligible recorded entries without dice, including none', () => {
        const items = pool(3);
        expect(selectNaturalEntries({ pool: items, settings: random({ maxEntries: 1 }), random: sequence(), reuseKeys: ['["Book","2"]', '["Gone","1"]'] }))
            .toMatchObject({ reason: 'reused', draws: 0, selected: [{ uid: '2' }] });
        expect(selectNaturalEntries({ pool: items, settings: random(), random: sequence(), reuseKeys: [] }))
            .toEqual({ reason: 'reused', selected: [], draws: 0 });
    });

    test('Let AI choose waits for chosen keys', () => {
        const settings = normalizeNaturalSettings({ mode: 'ai', maxEntries: 2 });
        expect(selectNaturalEntries({ pool: pool(3), settings, random: sequence() }))
            .toEqual({ reason: 'ai_unavailable', selected: [], draws: 0 });
        expect(selectNaturalEntries({ pool: [], settings, random: sequence() }))
            .toEqual({ reason: 'empty_pool', selected: [], draws: 0 });
        const chosen = selectNaturalEntries({ pool: pool(3), settings, random: sequence(), chosenKeys: ['["Book","1"]', '["Book","1"]', '["Book","0"]', '["Book","2"]'] });
        expect(chosen.reason).toBe('chosen');
        expect(chosen.selected.map(item => item.uid)).toEqual(['1', '0']);
    });
});

describe('gentle introduction', () => {
    test('prefixes the note when on and leaves empty text alone', () => {
        expect(applyNaturalIntroduction('Kaveh lore.', {})).toBe(`${NATURAL_GENTLE_INTRODUCTION_NOTE}\nKaveh lore.`);
        expect(applyNaturalIntroduction('Kaveh lore.', { gentleIntroduction: false })).toBe('Kaveh lore.');
        expect(applyNaturalIntroduction('  ', {})).toBe('  ');
    });
});

describe('reply records and history', () => {
    test('records deduped tuples from keys or tuples', () => {
        const record = createNaturalReplyLore([['Book', 1], '["Book","1"]', '["Other","2"]', 'junk', ['', 3]]);
        expect(record).toEqual({ version: 1, entries: [['Book', '1'], ['Other', '2']] });
        expect(readNaturalReplyLore({ extra: { [NATURAL_REPLY_EXTRA_KEY]: record } })).toEqual(['["Book","1"]', '["Other","2"]']);
        expect(readNaturalReplyLore({ extra: { [NATURAL_REPLY_EXTRA_KEY]: { version: 2, entries: [['a', 'b']] } } })).toEqual([]);
        expect(hasNaturalReplyLore({ extra: { [NATURAL_REPLY_EXTRA_KEY]: createNaturalReplyLore([]) } })).toBe(true);
        expect(hasNaturalReplyLore({ extra: {} })).toBe(false);
    });

    test('blocks entries from the last repeatAfter completed assistant replies only', () => {
        const chat = [
            reply(['["Book","1"]']),
            { is_user: true, mes: 'hi' },
            reply(['["Book","2"]']),
            { is_system: true, mes: 'note', extra: { [NATURAL_REPLY_EXTRA_KEY]: createNaturalReplyLore(['["Book","9"]']) } },
            reply(['["Book","3"]']),
        ];
        const history = getNaturalReplyHistory(chat, { settings: { repeatAfter: 2 } });
        expect(history.recentKeys.sort()).toEqual(['["Book","2"]', '["Book","3"]']);
        expect(history.reuseKeys).toBeNull();
        expect(getNaturalReplyHistory(chat, { settings: { repeatAfter: 0 } }).recentKeys).toEqual([]);
    });

    test('the reply being regenerated or swiped does not count', () => {
        const chat = [reply(['["Book","1"]']), { is_user: true }, reply(['["Book","2"]'])];
        expect(getNaturalReplyHistory(chat, { trigger: 'regenerate', settings: {} })).toEqual({ recentKeys: ['["Book","1"]'], reuseKeys: null, reuseChoice: null });
        expect(getNaturalReplyHistory(chat, { trigger: 'swipe', settings: { reuseOnSwipe: false } }))
            .toEqual({ recentKeys: ['["Book","1"]'], reuseKeys: null, reuseChoice: null });
    });

    test('swipes with reuse and continuations keep exactly what the reply recorded', () => {
        const chat = [reply(['["Book","1"]']), reply(['["Book","2"]'])];
        expect(getNaturalReplyHistory(chat, { trigger: 'swipe', settings: {} }).reuseKeys).toEqual(['["Book","2"]']);
        expect(getNaturalReplyHistory(chat, { trigger: 'continue', settings: { reuseOnSwipe: false } }).reuseKeys).toEqual(['["Book","2"]']);
        expect(getNaturalReplyHistory([reply([])], { trigger: 'continue', settings: {} }).reuseKeys).toEqual([]);
        expect(getNaturalReplyHistory([reply(null)], { trigger: 'swipe', settings: {} }).reuseKeys).toBeNull();
    });

    test('a swipe after a user message is an ordinary reply', () => {
        const chat = [reply(['["Book","1"]']), { is_user: true }];
        expect(getNaturalReplyHistory(chat, { trigger: 'swipe', settings: {} })).toEqual({ recentKeys: ['["Book","1"]'], reuseKeys: null, reuseChoice: null });
    });

    test('Let AI choose offers a swipe the recorded choice instead of the entries', () => {
        const choice = { fingerprint: '0123456789abcd', keys: ['["Book","2"]'] };
        const chosenReply = { is_user: false, mes: 'reply', extra: { [NATURAL_REPLY_EXTRA_KEY]: createNaturalReplyLore(['["Book","2"]'], choice) } };
        const chat = [reply(['["Book","1"]']), { is_user: true }, chosenReply];
        const ai = { mode: 'ai' };
        expect(getNaturalReplyHistory(chat, { trigger: 'swipe', settings: ai })).toEqual({ recentKeys: ['["Book","1"]'], reuseKeys: null, reuseChoice: choice });
        expect(getNaturalReplyHistory(chat, { trigger: 'swipe', settings: { ...ai, reuseOnSwipe: false } }).reuseChoice).toBeNull();
        // A continuation still keeps exactly the recorded entries, and a reply without a choice offers none.
        expect(getNaturalReplyHistory(chat, { trigger: 'continue', settings: ai }).reuseKeys).toEqual(['["Book","2"]']);
        expect(getNaturalReplyHistory([reply(['["Book","2"]'])], { trigger: 'swipe', settings: ai })).toEqual({ recentKeys: [], reuseKeys: null, reuseChoice: null });
    });

    test('records keep a valid choice and drop a malformed one', () => {
        const choice = { fingerprint: '0123456789abcd', keys: [] };
        expect(createNaturalReplyLore([], choice)).toEqual({ version: 1, entries: [], choice });
        expect(createNaturalReplyLore([], { fingerprint: 'nope', keys: [] })).toEqual({ version: 1, entries: [] });
        expect(createNaturalReplyLore([], { ...choice, keys: ['Book.1'] })).toEqual({ version: 1, entries: [] });
        expect(readNaturalReplyChoice({ extra: { [NATURAL_REPLY_EXTRA_KEY]: { version: 1, entries: [], choice: { ...choice, extra: 1 } } } })).toBeNull();
        expect(isValidNaturalChoice({ fingerprint: '0123456789abcd', keys: ['["Book","1"]', '["Book","1"]'] })).toBe(false);
    });
});

describe('snapshot validation', () => {
    const valid = { settings: normalizeNaturalSettings({ mode: 'random' }), recentKeys: ['["Book","1"]'], reuseKeys: null };

    test('accepts the exact shape', () => {
        expect(isValidNaturalSnapshot(valid)).toBe(true);
        expect(isValidNaturalSnapshot({ ...valid, reuseKeys: [] })).toBe(true);
        expect(isValidNaturalSnapshot({ ...valid, reuseChoice: { fingerprint: '0123456789abcd', keys: ['["Book","1"]'] } })).toBe(true);
    });

    test('rejects extra keys, bad keys and bad settings', () => {
        expect(isValidNaturalSnapshot({ ...valid, extra: 1 })).toBe(false);
        expect(isValidNaturalSnapshot({ ...valid, recentKeys: ['Book.1'] })).toBe(false);
        expect(isValidNaturalSnapshot({ ...valid, reuseKeys: 'x' })).toBe(false);
        expect(isValidNaturalSnapshot({ ...valid, reuseChoice: null })).toBe(false);
        expect(isValidNaturalSnapshot({ ...valid, reuseChoice: { fingerprint: 'short', keys: [] } })).toBe(false);
        expect(isValidNaturalSnapshot({ ...valid, settings: { mode: 'random' } })).toBe(false);
        expect(isValidNaturalSnapshot(null)).toBe(false);
    });
});

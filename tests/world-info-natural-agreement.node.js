import assert from 'node:assert/strict';
import test from 'node:test';

import { scanWorldInfo } from '../src/generation/world-info-scan.js';
import { traceLorebooks } from '../public/scripts/scratchpad/checks/lorebook-trace.js';
import { prepareWorldInfoEntries } from '../public/scripts/world-info-scan-core.js';
import { createRng } from '../public/scripts/extensions/third-party/Neconyan-WorldInfo-Lab/src/simulator/matching.js';

function makeEntry(uid, overrides = {}) {
    return {
        uid,
        world: 'Sumeru',
        comment: `Entry ${uid}`,
        key: [`word${uid}`],
        keysecondary: [],
        content: `Lore for entry ${uid}.`,
        constant: false,
        selective: false,
        selectiveLogic: 0,
        order: 100 - uid,
        position: 0,
        depth: 4,
        scanDepth: null,
        caseSensitive: null,
        matchWholeWords: null,
        excludeRecursion: false,
        preventRecursion: false,
        delayUntilRecursion: 0,
        probability: 100,
        useProbability: true,
        group: '',
        groupOverride: false,
        groupWeight: 100,
        useGroupScoring: null,
        ignoreBudget: false,
        sticky: null,
        cooldown: null,
        delay: null,
        triggers: [],
        characterFilter: null,
        disable: false,
        agentBlacklisted: false,
        excludeNaturalActivation: false,
        ...overrides,
    };
}

const ENTRIES = [
    makeEntry(0, { comment: 'Keyword Match', key: ['bazaar'] }),
    makeEntry(1, { comment: 'Keyless', key: [] }),
    makeEntry(2, { comment: 'Unmatched' }),
    makeEntry(3, { comment: 'Also Unmatched' }),
    makeEntry(4, { comment: 'Natural Excluded', key: ['bazaar'], excludeNaturalActivation: true }),
    makeEntry(5, { comment: 'Agent Blacklisted', agentBlacklisted: true }),
    makeEntry(6, { comment: 'Card Excluded' }),
    makeEntry(7, { comment: 'Automated', automationId: 'tracker' }),
    makeEntry(8, { comment: 'Recently Used' }),
    makeEntry(9, { comment: 'Filtered', characterFilter: { isExclude: true, names: ['kaveh'], tags: [] } }),
    makeEntry(10, { comment: 'Coin Flip', probability: 50 }),
];
const MESSAGES = ['Kaveh: Meet me at the bazaar.'];
const EXCLUDED = ['["Sumeru","6"]'];
const RECENT = ['["Sumeru","8"]'];
const countTokens = text => Math.ceil(String(text ?? '').length / 4);

async function runServer(settings, seed) {
    return scanWorldInfo({
        entries: prepareWorldInfoEntries({ globalLore: ENTRIES.map(item => structuredClone(item)) }, 0),
        chat: [...MESSAGES],
        chatLength: MESSAGES.length,
        metadata: {},
        settings: {
            world_info_depth: 2,
            world_info_budget: 100,
            world_info_budget_cap: 0,
            world_info_min_activations: 0,
            world_info_min_activations_depth_max: 0,
            world_info_recursive: false,
            world_info_max_recursion_steps: 0,
            world_info_case_sensitive: false,
            world_info_match_whole_words: false,
            world_info_use_group_scoring: false,
            world_info_overflow_alert: false,
        },
        global: { trigger: 'normal', characterFile: 'kaveh', characterTags: [] },
        maxContext: 8000,
        countTokens: async text => countTokens(text),
        substitute: value => String(value ?? ''),
        random: createRng(seed),
        excludedEntries: EXCLUDED,
        natural: { settings, recentKeys: RECENT, reuseKeys: null, run: true },
    });
}

async function runTrace(settings, seed) {
    return traceLorebooks({
        books: [{ name: 'Sumeru', source: 'global', raw: { entries: Object.fromEntries(ENTRIES.map(item => [item.uid, structuredClone(item)])) } }],
        messages: [...MESSAGES],
        settings: { depth: 2, budgetPercent: 100, recursive: false },
        maxContext: 8000,
        character: { filename: 'kaveh', tags: [], tagsAvailable: true },
        hasChatMessages: true,
        tokenCount: countTokens,
        seed,
        excludedEntries: EXCLUDED,
        natural: { settings, recentKeys: RECENT, reuseKeys: null, run: true },
    });
}

const uids = list => list.map(item => item.uid).sort((a, b) => a - b);

for (const [label, settings] of [
    ['keep keywords, one entry', { mode: 'random', keywordMode: 'keep', chance: 60, maxEntries: 1 }],
    ['keep keywords, three entries', { mode: 'random', keywordMode: 'keep', chance: 100, maxEntries: 3 }],
    ['replace keywords, two entries', { mode: 'random', keywordMode: 'replace', chance: 50, maxEntries: 2 }],
]) {
    test(`seeded natural activation agrees between the server scan and the Lab trace (${label})`, async () => {
        for (let seed = 1; seed <= 40; seed++) {
            const server = await runServer(settings, seed);
            const trace = await runTrace(settings, seed);
            assert.deepStrictEqual(uids(trace.activated), uids(server.activated), `seed ${seed}`);
            assert.deepStrictEqual(trace.natural, server.natural, `seed ${seed}`);
            for (const key of server.natural.selected) {
                assert.ok(['1', '2', '3', '10'].includes(JSON.parse(key)[1]) || (settings.keywordMode === 'replace' && JSON.parse(key)[1] === '0'),
                    `seed ${seed} chose an ineligible entry ${key}`);
            }
        }
    });
}

test('the natural pool never offers excluded, blacklisted, automated, filtered or recent entries', async () => {
    const settings = { mode: 'random', keywordMode: 'replace', chance: 100, maxEntries: 3 };
    const seen = new Set();
    for (let seed = 1; seed <= 60; seed++) {
        const server = await runServer(settings, seed);
        for (const key of server.natural.selected) seen.add(JSON.parse(key)[1]);
        assert.ok(server.activated.every(item => ![5, 6, 7, 8, 9].includes(item.uid)), `seed ${seed}`);
        assert.ok(server.activated.some(item => item.uid === 4), 'natural-excluded entries keep their keywords');
    }
    assert.deepStrictEqual([...seen].sort(), ['0', '1', '10', '2', '3']);
});

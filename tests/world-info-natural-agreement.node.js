import assert from 'node:assert/strict';
import test from 'node:test';

import { scanWorldInfo } from '../src/generation/world-info-scan.js';
import { traceLorebooks } from '../public/scripts/scratchpad/checks/lorebook-trace.js';
import { prepareWorldInfoEntries } from '../public/scripts/world-info-scan-core.js';
import { createWorldInfoTokenBudget, getTokenBoundKind } from '../public/scripts/world-info-token-budget.js';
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

// 'Let AI choose': the real browser scan (sliced from world-info.js into a sandbox) and the
// server scan build the same chooser request and reach the same result for the same answer.
const { readFileSync } = await import('node:fs');
const vm = await import('node:vm');
const { matchesWorldInfoEntry } = await import('../public/scripts/world-info-scan-core.js');
const policy = await import('../public/scripts/world-info-policy.js');
const eligibility = await import('../public/scripts/world-info-eligibility.js');
const naturalRules = await import('../public/scripts/world-info-natural.js');
const { resolveNaturalChoice } = await import('../public/scripts/world-info-natural-chooser.js');

function browserCheckWorldInfo(entries, naturalSettings) {
    const source = readFileSync(new URL('../public/scripts/world-info.js', import.meta.url), 'utf8');
    const body = source.match(/^export (async function checkWorldInfo\([\s\S]*?^})/m)[1];
    class WorldInfoBuffer {
        constructor(chat) { this.chat = chat; }
        addInject() {}
        getExternallyActivated() { return null; }
        get() { return `\x01${this.chat.join('\n\x01')}`; }
        hasRecurse() { return false; }
        getDepth() { return 0; }
        advanceScan() {}
        addRecurse() {}
        resetExternalEffects() {}
        getScore() { return 0; }
    }
    const context = vm.createContext({
        console: { debug: () => {}, log: () => {}, warn: () => {}, error: () => {} },
        getContext: () => ({ extensionPrompts: {}, tagMap: {} }), getExtensionPromptByName: async () => null,
        WorldInfoBuffer, WorldInfoTimedEffects: class { checkTimedEffects() {} isEffectActive() { return false; } setTimedEffects() {} cleanUp() {} },
        scan_state: { NONE: 0, INITIAL: 1, RECURSION: 2, MIN_ACTIVATIONS: 3 },
        world_info_budget: 100, world_info_budget_cap: 0, world_info_recursive: false, world_info_max_recursion_steps: 0,
        world_info_min_activations: 0, world_info_min_activations_depth_max: 0, world_info_overflow_alert: false,
        world_info_case_sensitive: false, world_info_match_whole_words: false, world_info_use_group_scoring: false,
        world_info_position: { before: 0, after: 1, EMTop: 2, EMBottom: 3, ANTop: 4, ANBottom: 5, atDepth: 6, outlet: 7 },
        wi_anchor_position: { before: 0, after: 1 }, regex_placement: {}, extension_prompt_roles: { SYSTEM: 0 }, DEFAULT_DEPTH: 4, shouldWIAddPrompt: false,
        getSortedEntries: async () => entries, getTokenCountAsync: async text => countTokens(text), createWorldInfoTokenBudget, getTokenBoundKind, getTokenizerModel: () => 'gpt-4o', main_api: 'openai', filterByInclusionGroups: () => {},
        passesWorldInfoProbability: () => true, matchesWorldInfoEntry, substituteParams: value => value, getRegexedString: content => content,
        sortFn: (a, b) => (b.order ?? 0) - (a.order ?? 0), defaultGlobalScanData: { trigger: 'normal' },
        event_types: { WORLD_INFO_ACTIVATED: 'wi' }, eventSource: { emit: async () => {} }, toastr: { warning: () => {} },
        isKeywordActivationSuppressed: policy.isKeywordActivationSuppressed, isEntryRetrievedElsewhere: policy.isEntryRetrievedElsewhere,
        composeKeywordActivationPolicies: policy.composeKeywordActivationPolicies, resolveNaturalChoice,
        getWorldInfoCardContext: () => eligibility.createWorldInfoCardContext({ avatar: 'kaveh.png', characterFile: 'kaveh', tags: [], excludedEntries: EXCLUDED }),
        getWorldInfoScanRejection: eligibility.getWorldInfoScanRejection, worldInfoEntryIdentityKey: eligibility.worldInfoEntryIdentityKey,
        world_info_natural: naturalSettings, createNaturalKeywordPolicy: naturalRules.createNaturalKeywordPolicy,
        collectNaturalPool: naturalRules.collectNaturalPool, selectNaturalEntries: naturalRules.selectNaturalEntries,
        applyNaturalIntroduction: naturalRules.applyNaturalIntroduction,
    });
    vm.runInContext(body, context);
    return context.checkWorldInfo;
}

for (const [label, answer] of [
    ['a chosen entry', request => ({ ok: true, keys: [request.candidates.find(item => item.title === 'Unmatched').key] })],
    ['no entry', () => ({ ok: true, keys: [] })],
    ['a timeout', () => ({ ok: false, reason: 'timeout' })],
    ['a malformed answer', () => ({ ok: true, keys: ['["Sumeru","6"]'] })],
]) {
    test(`Let AI choose agrees between the browser and the server scan (${label})`, async () => {
        const settings = naturalRules.normalizeNaturalSettings({ mode: 'ai', keywordMode: 'replace', maxEntries: 2, profileId: 'p' });
        const asked = { browser: [], server: [] };
        const choose = side => async request => {
            asked[side].push(request);
            return answer(request);
        };
        const browserEntries = prepareWorldInfoEntries({ globalLore: ENTRIES.map(item => structuredClone(item)) }, 0);
        const browser = await browserCheckWorldInfo(browserEntries, settings)([...MESSAGES], 8000, false, { trigger: 'normal' },
            { natural: { settings, recentKeys: RECENT, reuseKeys: null, choose: choose('browser') } });
        const server = await scanWorldInfo({
            entries: prepareWorldInfoEntries({ globalLore: ENTRIES.map(item => structuredClone(item)) }, 0),
            chat: [...MESSAGES], chatLength: MESSAGES.length, metadata: {},
            settings: { world_info_depth: 2, world_info_budget: 100, world_info_budget_cap: 0, world_info_min_activations: 0,
                world_info_min_activations_depth_max: 0, world_info_recursive: false, world_info_max_recursion_steps: 0,
                world_info_case_sensitive: false, world_info_match_whole_words: false, world_info_use_group_scoring: false },
            global: { trigger: 'normal', characterFile: 'kaveh', characterTags: [] }, maxContext: 8000,
            countTokens: async text => countTokens(text), substitute: value => String(value ?? ''), random: () => 0.5,
            excludedEntries: EXCLUDED, natural: { settings, recentKeys: RECENT, reuseKeys: null, run: true, choose: choose('server') },
        });
        assert.equal(asked.browser.length, 1);
        // The sandbox has its own Object prototype, so compare plain JSON.
        const plain = value => JSON.parse(JSON.stringify(value));
        assert.deepStrictEqual(plain(asked.browser), plain(asked.server));
        assert.deepStrictEqual(plain(browser.natural), plain(server.natural));
        assert.deepStrictEqual([...browser.allActivatedEntries].map(entry => entry.uid).sort((a, b) => a - b), uids(server.activated));
        const offered = asked.server[0].candidates.map(item => item.title);
        for (const hidden of ['Card Excluded', 'Agent Blacklisted', 'Automated', 'Recently Used', 'Filtered', 'Natural Excluded']) {
            assert.equal(offered.includes(hidden), false, `${hidden} was offered`);
        }
    });
}

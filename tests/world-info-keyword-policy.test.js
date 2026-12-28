/* eslint-disable playwright/no-standalone-expect -- These are parameterised Jest tests. */
import { afterEach, beforeEach, describe, expect, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { event_types } from '../public/scripts/events.js';
import { createWorldInfoTokenBudget, getTokenBoundKind } from '../public/scripts/world-info-token-budget.js';

const source = readFileSync(new URL('../public/scripts/world-info.js', import.meta.url), 'utf8');

function functionSource(name) {
    const match = source.match(new RegExp(`^(?:export )?((?:async )?function ${name}\\([\\s\\S]*?^})`, 'm'));
    if (!match) throw new Error(`Missing function ${name}`);
    return match[1];
}

const { composeKeywordActivationPolicies, isEntryRetrievedElsewhere, isKeywordActivationSuppressed, setKeywordActivationPolicy, setRetrievedEntryPolicy } = await import('../public/scripts/world-info-policy.js');
const { resolveNaturalChoice } = await import('../public/scripts/world-info-natural-chooser.js');
const { createWorldInfoCardContext, getWorldInfoScanRejection, worldInfoEntryIdentityKey } = await import('../public/scripts/world-info-eligibility.js');
const {
    applyNaturalIntroduction, collectNaturalPool, createNaturalKeywordPolicy, normalizeNaturalSettings, selectNaturalEntries,
    NATURAL_GENTLE_INTRODUCTION_NOTE,
} = await import('../public/scripts/world-info-natural.js');

function chatText() {
    return 'We enter the town and follow the river.';
}

function entryFixture() {
    return [
        { uid: 0, world: 'Book A', key: ['town'], content: 'Town lore.', constant: false, position: 0, order: 100, probability: 100, decorators: [] },
        { uid: 1, world: 'Book A', key: ['always'], content: 'Constant lore.', constant: true, position: 0, order: 100, probability: 100, decorators: [] },
        { uid: 2, world: 'Other', key: ['river'], content: 'River lore.', constant: false, position: 0, order: 100, probability: 100, decorators: [] },
    ];
}

function installContext(entries, matchesWorldInfoEntry, { natural = normalizeNaturalSettings(), card = {}, probability = () => true } = {}) {
    const scan_state = { NONE: 0, INITIAL: 1, RECURSION: 2, MIN_ACTIVATIONS: 3 };
    class WorldInfoBuffer {
        constructor(chat) { this.chat = chat; this.recurseTexts = []; }
        addInject() {}
        getExternallyActivated() { return null; }
        get() { return this.chat.map(message => message.mes).join(' '); }
        hasRecurse() { return this.recurseTexts.length > 0; }
        getDepth() { return 0; }
        advanceScan() {}
        addRecurse(text) { this.recurseTexts.push(text); }
        resetExternalEffects() {}
        getScore() { return 0; }
    }
    class WorldInfoTimedEffects {
        checkTimedEffects() {}
        isEffectActive() { return false; }
        setTimedEffects() {}
        cleanUp() {}
    }
    const context = vm.createContext({
        console: { debug: () => {}, log: () => {}, warn: () => {}, error: () => {} },
        getContext: () => ({ extensionPrompts: {}, tagMap: {} }),
        getExtensionPromptByName: async () => null,
        WorldInfoBuffer, WorldInfoTimedEffects, scan_state,
        world_info_budget: 25, world_info_budget_cap: 0, world_info_recursive: false,
        world_info_max_recursion_steps: 0, world_info_min_activations: 0,
        world_info_min_activations_depth_max: 0, world_info_overflow_alert: false,
        world_info_case_sensitive: false, world_info_match_whole_words: false,
        world_info_use_group_scoring: false,
        world_info_position: { before: 0, after: 1, EMTop: 2, EMBottom: 3, ANTop: 4, ANBottom: 5, atDepth: 6, outlet: 7 },
        wi_anchor_position: { before: 0, after: 1 }, regex_placement: {}, extension_prompt_roles: { SYSTEM: 0 },
        DEFAULT_DEPTH: 4, shouldWIAddPrompt: false,
        getSortedEntries: async () => entries,
        getTokenCountAsync: async text => text.length,
        createWorldInfoTokenBudget,
        getTokenBoundKind,
        getTokenizerModel: () => 'gpt-4o',
        main_api: 'openai',
        filterByInclusionGroups: () => {},
        passesWorldInfoProbability: probability,
        matchesWorldInfoEntry,
        substituteParams: value => value,
        getRegexedString: content => content,
        sortFn: (a, b) => (a.order ?? 0) - (b.order ?? 0),
        getCharaFilename: () => 'char', getTagKeyForEntity: () => null, characters: [], this_chid: null,
        defaultGlobalScanData: { trigger: 0 },
        event_types,
        eventSource: { emit: async () => {} },
        toastr: { warning: () => {} },
        isKeywordActivationSuppressed,
        isEntryRetrievedElsewhere,
        composeKeywordActivationPolicies,
        resolveNaturalChoice,
        getWorldInfoCardContext: () => createWorldInfoCardContext({ avatar: 'char.png', ...card }),
        getWorldInfoScanRejection,
        worldInfoEntryIdentityKey,
        world_info_natural: natural,
        createNaturalKeywordPolicy,
        collectNaturalPool,
        selectNaturalEntries,
        applyNaturalIntroduction,
    });
    vm.runInContext(functionSource('checkWorldInfo'), context);
    return context;
}

function matchKeywords(entry, text) {
    return entry.key.some(keyword => text.includes(keyword));
}

async function scan(entries, policy, options = {}) {
    setKeywordActivationPolicy(policy ?? null);
    const context = installContext(entries, matchKeywords, options);
    return context.checkWorldInfo([{ mes: chatText() }], 4096, options.dryRun ?? false, { trigger: 0 }, options.scanOptions ?? {});
}

function sequence(...values) {
    const queue = [...values];
    return () => {
        if (!queue.length) throw new Error('Unexpected random draw');
        return queue.shift();
    };
}

function naturalFixture() {
    return [
        ...entryFixture(),
        { uid: 3, world: 'Book A', key: [], content: 'Keyless lore.', constant: false, position: 0, order: 100, probability: 100, decorators: [] },
        { uid: 4, world: 'Book A', key: ['harbour'], content: 'Harbour lore.', constant: false, position: 0, order: 100, probability: 100, decorators: [] },
        { uid: 5, world: 'Book A', key: ['vault'], content: 'Vault lore.', excludeNaturalActivation: true, constant: false, position: 0, order: 100, probability: 100, decorators: [] },
    ];
}

describe('World Info keyword activation policy', () => {
    beforeEach(() => {
        setKeywordActivationPolicy(null);
        setRetrievedEntryPolicy(null);
    });

    afterEach(() => {
        setKeywordActivationPolicy(null);
        setRetrievedEntryPolicy(null);
    });

    test('activates keyword entries normally when no policy is registered', async () => {
        const result = await scan(entryFixture());
        expect(result.worldInfoBefore).toContain('Town lore.');
        expect(result.worldInfoBefore).toContain('Constant lore.');
        expect(result.worldInfoBefore).toContain('River lore.');
        expect(result.allActivatedEntries.size).toBe(3);
    });

    test('a policy veto removes only keyword activation for covered entries', async () => {
        const result = await scan(entryFixture(), entry => entry.world === 'Book A');
        expect(result.worldInfoBefore).not.toContain('Town lore.');
        expect(result.worldInfoBefore).toContain('Constant lore.');
        expect(result.worldInfoBefore).toContain('River lore.');
        const activated = Array.from(result.allActivatedEntries).map(entry => entry.uid);
        expect(activated).toEqual([1, 2]);
    });

    test('skipping token counts takes the same entries in the same order, with macros filled in once each', async () => {
        const run = async model => {
            const entries = Array.from({ length: 40 }, (_, index) => ({
                uid: index, world: 'Book A', key: [], content: `{{roll}} lore ${index}. ${'x'.repeat(index % 7 === 4 ? 600 : 5)}`,
                constant: true, position: 0, order: 100 - index, probability: 100, decorators: [],
            }));
            const context = installContext(entries, matchKeywords);
            const rolled = [];
            let counts = 0;
            context.getTokenizerModel = () => model;
            context.getTokenCountAsync = async text => { counts++; return text.length; };
            context.substituteParams = value => value.replace('{{roll}}', () => `Roll ${rolled.push(value)}`);
            const result = await context.checkWorldInfo([{ mes: chatText() }], 4096, false, { trigger: 0 }, {});
            return { rolled, counts, taken: Array.from(result.allActivatedEntries).map(entry => entry.uid), text: result.worldInfoBefore };
        };
        const { counts, ...skipping } = await run('gpt-4o');
        const { counts: everyCount, ...counting } = await run('command-r');

        expect(skipping).toEqual(counting);
        expect(new Set(skipping.rolled).size).toBe(skipping.rolled.length);
        expect(skipping.taken.length).toBeGreaterThan(0);
        expect(skipping.taken.length).toBeLessThan(40);
        expect(counts).toBeLessThan(everyCount);
    });

    test('a policy that covers nothing changes nothing', async () => {
        const result = await scan(entryFixture(), () => false);
        expect(result.worldInfoBefore).toContain('Town lore.');
        expect(result.worldInfoBefore).toContain('Constant lore.');
        expect(result.worldInfoBefore).toContain('River lore.');
    });
    test('random natural activation brings in one open entry with a gentle note', async () => {
        const natural = normalizeNaturalSettings({ mode: 'random', chance: 15, maxEntries: 1 });
        const random = sequence(0.1, 0.6);
        const result = await scan(naturalFixture(), null, { natural, scanOptions: { natural: { recentKeys: [], reuseKeys: null, random } } });
        expect(result.natural).toEqual({ reason: 'selected', selected: ['["Book A","4"]'], accepted: ['["Book A","4"]'], draws: 2 });
        expect(result.worldInfoBefore).toContain(`${NATURAL_GENTLE_INTRODUCTION_NOTE}\nHarbour lore.`);
        expect(result.worldInfoBefore).not.toContain('Keyless lore.');
        expect(result.worldInfoBefore).not.toContain('Vault lore.');
        expect(result.worldInfoBefore).toContain('Town lore.');
    });

    test('a missed chance roll draws once and adds nothing', async () => {
        const natural = normalizeNaturalSettings({ mode: 'random', chance: 15 });
        const result = await scan(naturalFixture(), null, { natural, scanOptions: { natural: { recentKeys: [], reuseKeys: null, random: sequence(0.5) } } });
        expect(result.natural).toMatchObject({ reason: 'chance_missed', accepted: [], draws: 1 });
        expect(result.worldInfoBefore).not.toContain('Harbour lore.');
    });

    test('0% never draws and 100% skips the chance draw', async () => {
        const zero = await scan(naturalFixture(), null, {
            natural: normalizeNaturalSettings({ mode: 'random', chance: 0 }),
            scanOptions: { natural: { recentKeys: [], reuseKeys: null, random: sequence() } },
        });
        expect(zero.natural).toMatchObject({ reason: 'chance_zero', draws: 0 });
        const full = await scan(naturalFixture(), null, {
            natural: normalizeNaturalSettings({ mode: 'random', chance: 100, maxEntries: 2, gentleIntroduction: false }),
            scanOptions: { natural: { recentKeys: [], reuseKeys: null, random: sequence(0, 0) } },
        });
        expect(full.natural).toMatchObject({ reason: 'selected', draws: 1 });
        expect(full.natural.accepted).toEqual(['["Book A","3"]', '["Book A","4"]']);
        expect(full.worldInfoBefore).toContain('Keyless lore.');
        expect(full.worldInfoBefore).not.toContain(NATURAL_GENTLE_INTRODUCTION_NOTE);
    });

    test('recent entries and dry runs stay out of natural activation', async () => {
        const natural = normalizeNaturalSettings({ mode: 'random', chance: 100 });
        const recent = await scan(naturalFixture(), null, {
            natural, scanOptions: { natural: { recentKeys: ['["Book A","3"]'], reuseKeys: null, random: sequence() } },
        });
        expect(recent.natural.accepted).toEqual(['["Book A","4"]']);
        const dry = await scan(naturalFixture(), null, {
            natural, dryRun: true, scanOptions: { natural: { recentKeys: [], reuseKeys: null, random: sequence() } },
        });
        expect(dry.natural).toMatchObject({ reason: 'off', selected: [], accepted: [], draws: 0 });
        expect(dry.worldInfoBefore).not.toContain('Harbour lore.');
    });

    test('swipe reuse keeps the earlier selection without drawing', async () => {
        const natural = normalizeNaturalSettings({ mode: 'random', chance: 15 });
        const result = await scan(naturalFixture(), null, {
            natural, scanOptions: { natural: { recentKeys: [], reuseKeys: ['["Book A","3"]'], random: sequence() } },
        });
        expect(result.natural).toMatchObject({ reason: 'reused', accepted: ['["Book A","3"]'], draws: 0 });
    });

    test('a natural entry rejected by probability is not replaced by another draw', async () => {
        const natural = normalizeNaturalSettings({ mode: 'random', chance: 100 });
        const result = await scan(naturalFixture(), null, {
            natural,
            probability: entry => entry.uid !== 3,
            scanOptions: { natural: { recentKeys: [], reuseKeys: null, random: sequence(0) } },
        });
        expect(result.natural).toMatchObject({ reason: 'selected', selected: ['["Book A","3"]'], accepted: [], draws: 1 });
        expect(result.worldInfoBefore).not.toContain('Harbour lore.');
    });

    test('keyword replacement composes with Pawthfinder and spares excluded entries', async () => {
        const entries = naturalFixture();
        entries[5].key = ['river'];
        const natural = normalizeNaturalSettings({ mode: 'random', keywordMode: 'replace', chance: 0 });
        const result = await scan(entries, null, { natural });
        expect(result.worldInfoBefore).not.toContain('Town lore.');
        expect(result.worldInfoBefore).not.toContain('River lore.');
        expect(result.worldInfoBefore).toContain('Vault lore.');
        expect(result.worldInfoBefore).toContain('Constant lore.');
        const both = await scan(entries, entry => entry.uid === 5, { natural });
        expect(both.worldInfoBefore).not.toContain('Vault lore.');
        expect(both.worldInfoBefore).toContain('Constant lore.');
    });

    test('keyword replacement with natural activation off keeps keywords', async () => {
        const natural = normalizeNaturalSettings({ mode: 'off', keywordMode: 'replace' });
        const result = await scan(naturalFixture(), null, { natural });
        expect(result.worldInfoBefore).toContain('Town lore.');
        expect(result.worldInfoBefore).toContain('River lore.');
    });

    test('card exclusions veto keyword and constant entries', async () => {
        const result = await scan(entryFixture(), null, { card: { excludedEntries: [['Book A', 0], ['Book A', '1']] } });
        expect(result.worldInfoBefore).not.toContain('Town lore.');
        expect(result.worldInfoBefore).not.toContain('Constant lore.');
        expect(result.worldInfoBefore).toContain('River lore.');
    });

    test('tag filters treat a card with no tags as an empty tag list', async () => {
        const entries = entryFixture();
        entries[0].characterFilter = { names: [], tags: ['hero'], isExclude: false };
        entries[2].characterFilter = { names: [], tags: ['hero'], isExclude: true };
        const result = await scan(entries, null, { card: { tags: [] } });
        expect(result.worldInfoBefore).not.toContain('Town lore.');
        expect(result.worldInfoBefore).toContain('River lore.');
        const tagged = await scan(entries, null, { card: { tags: ['hero'] } });
        expect(tagged.worldInfoBefore).toContain('Town lore.');
        expect(tagged.worldInfoBefore).not.toContain('River lore.');
    });

    test('name filters use the card file name', async () => {
        const entries = entryFixture();
        entries[0].characterFilter = { names: ['char'], tags: [], isExclude: true };
        entries[2].characterFilter = { names: ['someone-else'], tags: [], isExclude: false };
        const result = await scan(entries);
        expect(result.worldInfoBefore).not.toContain('Town lore.');
        expect(result.worldInfoBefore).not.toContain('River lore.');
        expect(result.worldInfoBefore).toContain('Constant lore.');
    });

    describe('Let AI choose', () => {
        const ai = (extra = {}) => normalizeNaturalSettings({ mode: 'ai', keywordMode: 'replace', maxEntries: 1, profileId: 'p', ...extra });

        test('a chosen entry joins the reply and the choice is reported for recording', async () => {
            const requests = [];
            const result = await scan(naturalFixture(), null, { natural: ai(), scanOptions: { natural: { recentKeys: [], reuseKeys: null,
                choose: async request => { requests.push(request); return { ok: true, keys: [request.candidates.find(item => item.title === 'harbour').key] }; } } } });
            expect(requests).toHaveLength(1);
            expect(requests[0].candidates.map(item => item.id)).toEqual(['c1', 'c2', 'c3', 'c4']);
            expect(result.natural).toMatchObject({ reason: 'chosen', accepted: ['["Book A","4"]'], choice: { fingerprint: requests[0].fingerprint, keys: ['["Book A","4"]'] } });
            expect(result.natural.failure).toBeUndefined();
            expect(result.worldInfoBefore).toContain('Harbour lore.');
            // Replaced keywords stay replaced when the choice succeeds.
            expect(result.worldInfoBefore).not.toContain('Town lore.');
        });

        test('a failed choice lets the reply go ahead with the keywords natural activation replaced', async () => {
            for (const outcome of [{ ok: false, reason: 'timeout' }, { ok: false, reason: 'cancelled' }, { ok: true, keys: ['["Elsewhere","1"]'] }]) {
                let calls = 0;
                const result = await scan(naturalFixture(), null, { natural: ai(), scanOptions: { natural: { recentKeys: [], reuseKeys: null,
                    choose: async () => { calls++; return outcome; } } } });
                expect(calls).toBe(1);
                expect(result.natural).toMatchObject({ reason: 'ai_unavailable', accepted: [], keywordsRestored: true });
                expect(result.natural.failure).toBe(outcome.ok ? 'invalid_reply' : outcome.reason);
                expect(result.worldInfoBefore).toContain('Town lore.');
                expect(result.worldInfoBefore).toContain('River lore.');
            }
            const thrown = await scan(naturalFixture(), null, { natural: ai(), scanOptions: { natural: { recentKeys: [], reuseKeys: null,
                choose: async () => { throw new Error('network'); } } } });
            expect(thrown.natural).toMatchObject({ failure: 'request_failed', keywordsRestored: true });
            // Pawthfinder's own suppression still applies after natural activation gives the keywords back.
            const pawthfinder = await scan(naturalFixture(), entry => entry.uid === 2, { natural: ai(), scanOptions: { natural: { recentKeys: [], reuseKeys: null,
                choose: async () => ({ ok: false, reason: 'request_failed' }) } } });
            expect(pawthfinder.worldInfoBefore).toContain('Town lore.');
            expect(pawthfinder.worldInfoBefore).not.toContain('River lore.');
        });

        test('a swipe reuses a matching recorded choice without asking again', async () => {
            let first;
            const original = await scan(naturalFixture(), null, { natural: ai(), scanOptions: { natural: { recentKeys: [], reuseKeys: null,
                choose: async request => { first = request; return { ok: true, keys: [request.candidates[0].key] }; } } } });
            const choice = original.natural.choice;
            let calls = 0;
            const swipe = await scan(naturalFixture(), null, { natural: ai(), scanOptions: { natural: { recentKeys: [], reuseKeys: null, reuseChoice: choice,
                choose: async () => { calls++; return { ok: true, keys: [] }; } } } });
            expect(calls).toBe(0);
            expect(swipe.natural).toMatchObject({ reason: 'chosen', accepted: choice.keys, choice });
            // A different entry text is a different revision, so the recorded choice is not reused.
            const edited = naturalFixture();
            edited.find(entry => entry.uid === Number(JSON.parse(first.candidates[0].key)[1])).content = 'Rewritten lore.';
            await scan(edited, null, { natural: ai(), scanOptions: { natural: { recentKeys: [], reuseKeys: null, reuseChoice: choice,
                choose: async () => { calls++; return { ok: true, keys: [] }; } } } });
            expect(calls).toBe(1);
        });

        test('entries Pawthfinder already retrieves are not offered again', async () => {
            setRetrievedEntryPolicy(entry => entry.world === 'Book A' && entry.uid === 4);
            let offered = [];
            await scan(naturalFixture(), null, { natural: ai(), scanOptions: { natural: { recentKeys: [], reuseKeys: null,
                choose: async request => { offered = request.candidates.map(item => item.key); return { ok: true, keys: [] }; } } } });
            expect(offered).not.toContain('["Book A","4"]');
            expect(offered.length).toBeGreaterThan(0);
            const random = await scan(naturalFixture(), null, { natural: normalizeNaturalSettings({ mode: 'random', chance: 100, maxEntries: 3 }),
                scanOptions: { natural: { recentKeys: [], reuseKeys: null, random: () => 0 } } });
            expect(random.natural.selected).not.toContain('["Book A","4"]');
        });

        test('no request is made when nothing is eligible or a continuation reuses its entries', async () => {
            let calls = 0;
            const choose = async () => { calls++; return { ok: true, keys: [] }; };
            const reused = await scan(naturalFixture(), null, { natural: ai(), scanOptions: { natural: { recentKeys: [], reuseKeys: ['["Book A","3"]'], choose } } });
            expect(reused.natural).toMatchObject({ reason: 'reused', accepted: ['["Book A","3"]'] });
            const empty = await scan(entryFixture().filter(entry => entry.constant), null, { natural: ai(), scanOptions: { natural: { recentKeys: [], reuseKeys: null, choose } } });
            expect(empty.natural.reason).toBe('empty_pool');
            expect(calls).toBe(0);
        });
    });

    test('Kaveh & Alhaitham with Pawthfinder on: the excluded solo entries never activate or reach natural activation', async () => {
        const entry = (uid, comment, key, extra = {}) => ({ uid, world: 'Genshin Impact', comment, key, content: `LORE-${uid}: ${comment}.`,
            constant: false, position: 0, order: 100, probability: 100, decorators: [], ...extra });
        const entries = [
            entry(0, 'Kaveh', ['town']),
            entry(1, 'Alhaitham', ['river']),
            entry(2, 'Sumeru', ['town']),
            entry(3, 'Kaveh and Alhaitham', ['roommates']),
            entry(4, 'Akademiya', []),
            entry(5, 'Pinned Kaveh', [], { constant: true }),
        ];
        const card = { avatar: 'Kaveh & Alhaitham.png', excludedEntries: [['Genshin Impact', 0], ['Genshin Impact', 1], ['Genshin Impact', 5]] };
        const natural = normalizeNaturalSettings({ mode: 'random', chance: 100, maxEntries: 3, gentleIntroduction: false });
        // Pawthfinder on, its retrieval succeeded with Sumeru, and 'Suppress keyword activation' is on.
        setRetrievedEntryPolicy(item => item.world === 'Genshin Impact' && item.uid === 2);
        const on = await scan(entries, item => item.world === 'Genshin Impact', { card, natural,
            scanOptions: { natural: { recentKeys: [], reuseKeys: null, random: () => 0 } } });
        expect([...on.allActivatedEntries].map(item => item.uid).sort()).toEqual([3, 4]);
        expect(on.natural.selected.sort()).toEqual(['["Genshin Impact","3"]', '["Genshin Impact","4"]']);
        for (const hidden of ['LORE-0', 'LORE-1', 'LORE-5']) expect(on.worldInfoBefore).not.toContain(hidden);
        // Pawthfinder off: keywords match the solo entries' keys, and the card still vetoes them.
        setRetrievedEntryPolicy(null);
        const off = await scan(entries, null, { card, natural, scanOptions: { natural: { recentKeys: [], reuseKeys: null, random: () => 0 } } });
        expect([...off.allActivatedEntries].map(item => item.uid).sort()).toEqual([2, 3, 4]);
        for (const hidden of ['LORE-0', 'LORE-1', 'LORE-5']) expect(off.worldInfoBefore).not.toContain(hidden);
        expect(off.worldInfoBefore).toContain('LORE-2');
    });
});

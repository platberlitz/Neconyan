import { describe, expect, it } from '@jest/globals';

import { buildCharacter } from '../src/boxes-and-kitties/rules/character.js';
import { seedCommitFor } from '../src/boxes-and-kitties/rules/dice.js';
import { sealChoice } from '../src/boxes-and-kitties/rules/stakes.js';
import { emptyAdventure } from '../src/boxes-and-kitties/rules/adventure.js';
import { adventureTerms, rulesTerms } from '../src/boxes-and-kitties/rules/version.js';
import { publicCampaign, publicChoice } from '../src/boxes-and-kitties/store/public.js';
import { createInitialState } from '../src/boxes-and-kitties/store/state.js';
import { CAMPAIGN_ID, SEED, makeWorld } from './boxes-and-kitties-fixtures.js';

const MARKERS = [
    'MARKER-NPC-SECRET',
    'MARKER-HIDDEN-FACT',
    'MARKER-CALAMITY',
    'MARKER-FINALE',
    'MARKER-ENDING',
    'MARKER-AFFORDANCE',
    'MARKER-LORE',
    'MARKER-RESEARCH',
    'MARKER-DIGEST',
    'MARKER-PROMPT-CACHE',
    'MARKER-SUMMARY',
    'MARKER-FLAG-LABEL',
    'MARKER-NEW-STATE-FIELD',
    'MARKER-NEW-WORLD-FIELD',
    'MARKER-PROVIDER',
    'MARKER-BURNED',
    'MARKER-SIGN-KEY',
];

function markedWorld() {
    const world = makeWorld();
    world.public = {
        title: 'The Lantern Below',
        pitch: 'The lighthouse is lit and nobody is inside.',
        setting: 'A wet harbour town.',
        playerRole: 'An insurance assessor.',
        objective: 'Put the lamp out.',
        cover: null,
        genreLabel: 'Cosmic horror',
        madeWith: 'MARKER-PROVIDER',
    };
    world.sealed.digest = 'MARKER-DIGEST';
    world.sealed.loreDigest = 'MARKER-LORE';
    world.sealed.researchDigest = 'MARKER-RESEARCH';
    world.sealed.cast = [
        { id: 'ada', name: 'Ada Marsh', role: 'harbourmaster', disposition: 'wary', secret: 'MARKER-NPC-SECRET', health: 777, key: true },
        { id: 'tom', name: 'Tom Gull', role: 'fisher', disposition: 'neutral', secret: 'MARKER-NPC-SECRET', location: 'tide-caves' },
    ];
    world.sealed.facts[0].text = 'MARKER-HIDDEN-FACT';
    world.sealed.calamities[0].mustDepict = 'MARKER-CALAMITY';
    world.sealed.calamities[1].title = 'MARKER-CALAMITY';
    world.sealed.finale = [{ id: 'fin-1', skill: 'lore', text: 'MARKER-FINALE', stakes: ['nerve'], reward: ['progress'] }];
    world.sealed.endings = [{ id: 'end-keeper', class: 'pyrrhic', priority: 1, title: 'MARKER-ENDING', when: { flag: 'lamp_extinguished' } }];
    world.sealed.locations[0].affordances = [{ id: 'aff-1', skill: 'notice', band: 'easy', risk: 'low', stakes: ['time'], reward: ['info'], text: 'MARKER-AFFORDANCE' }];
    world.sealed.flags.push({ id: 'keeper_seen', label: 'MARKER-FLAG-LABEL' });
    world.madeBy = { provider: 'MARKER-PROVIDER' };
    world.extraSealed = 'MARKER-NEW-WORLD-FIELD';
    return world;
}

function campaignFor() {
    return {
        schema: 'bk.campaign/1',
        id: CAMPAIGN_ID,
        title: 'The Lantern Below',
        createdAt: '2026-12-09T10:00:00.000Z',
        seed: SEED,
        signKey: 'MARKER-SIGN-KEY',
        frozen: {
            ...rulesTerms(),
            tier: 'feral',
            length: 'standard',
            genre: 'cosmic-horror',
            secondaryGenre: null,
            scenario: { id: 'the-lantern-below', source: 'bundled', hash: 'MARKER-DIGEST' },
            gm: { id: 'default-gm', kind: 'bundled', hash: 'MARKER-DIGEST', provider: 'MARKER-PROVIDER' },
            limits: { rerollsPerTurn: 1, rerollsPerCampaign: 6, secondWinds: 0, turnCap: 30, speech: { maxChars: 280 } },
            seedCommit: seedCommitFor(SEED),
            worldHash: 'MARKER-DIGEST',
        },
        voice: null,
        art: null,
    };
}

function offeredChoices(state, world) {
    const ctx = { state, world, tierId: 'feral', turn: state.turn, set: 0, seed: SEED, campaignId: CAMPAIGN_ID };
    const raw = [
        { text: 'Slip past the harbour office window', skill: 'stealth', band: 'standard', risk: 'medium', stakes: ['harm'], reward: ['progress'], flagOnFailure: 'keeper_seen' },
        { text: 'Study the lamp room from the stairs', skill: 'notice', band: 'easy', risk: 'low', stakes: ['time'], reward: ['info'] },
        { text: 'Ask Ada who holds the lighthouse keys', skill: 'persuade', band: 'standard', risk: 'low', stakes: ['relationship'], reward: ['ally'], npc: 'ada' },
    ];
    return raw.map((choice, index) => sealChoice(choice, { ...ctx, index }));
}

function markedState(world) {
    const sheet = buildCharacter({ name: 'Pip', archetype: 'scout' }, 'feral');
    const state = createInitialState({ sheet, world, tierId: 'feral', lengthId: 'standard' });
    state.seq = 4;
    state.headHash = 'a'.repeat(64);
    state.choices.offered = offeredChoices(state, world);
    state.choices.burned = [{ set: 0, ids: ['t1s0c9'], intents: ['MARKER-BURNED'], sealed: { failure: [{ type: 'flag.set', id: 'MARKER-BURNED' }] } }];
    state.promptCache = { system: 'MARKER-PROMPT-CACHE' };
    state.summary = { text: 'MARKER-SUMMARY', throughTurn: 3 };
    state.meta = { usage: { provider: 'MARKER-PROVIDER', tokens: 12 } };
    state.newSecretField = 'MARKER-NEW-STATE-FIELD';
    state.current = { sealedOutcome: 'MARKER-NEW-STATE-FIELD' };
    return state;
}

function leakedMarkers(view) {
    const text = JSON.stringify(view);
    return MARKERS.filter(marker => text.includes(marker));
}

describe('Boxes & Kitties public projection', () => {
    it('never sends sealed fields, secrets, prompt caches or unknown fields', () => {
        const world = markedWorld();
        const state = markedState(world);
        const persona = {
            name: 'Pip',
            title: 'Lamp keeper',
            description: 'MARKER-PERSONA-DESCRIPTION',
            notes: [{ id: 'rival', name: 'Rival', description: 'MARKER-NOTE-TEXT' }],
            campaignNotes: 'MARKER-CAMPAIGN-NOTES',
            card: 'MARKER-PROMPT-CACHE',
            portrait: 'portrait.png',
            portraitFrom: { kind: 'note', id: 'rival' },
            sourceHashes: { avatar: 'abcdef0123456789', description: 'MARKER-HASH' },
        };
        const view = publicCampaign(campaignFor(), world, state, persona, { public: { cover: 'cover.png' }, sealed: 'MARKER-DIGEST' });
        const text = JSON.stringify(view);

        expect(leakedMarkers(view)).toEqual([]);
        for (const marker of ['MARKER-PERSONA-DESCRIPTION', 'MARKER-NOTE-TEXT', 'MARKER-CAMPAIGN-NOTES', 'MARKER-PROMPT-CACHE', 'MARKER-HASH']) expect(text).not.toContain(marker);
        expect(text).not.toContain(SEED);
        expect(text).not.toContain('"sealed"');
        expect(text).not.toContain('"criticalFailure"');
        expect(text).not.toContain('"partial"');
        expect(text).not.toContain('promptCache');
        expect(text).not.toContain('"secret"');
        expect(text).not.toContain('777');
        expect(view.frozen.seedCommit).toBe(seedCommitFor(SEED));
        expect(view.assets).toEqual({ cover: 'cover.png' });
        expect(view.persona).toEqual({
            name: 'Pip',
            title: 'Lamp keeper',
            notes: ['Rival'],
            portraitFrom: 'note',
            portraitUrl: `/api/boxes-and-kitties/campaigns/${encodeURIComponent(view.id)}/portrait?v=abcdef012345`,
        });
    });

    it('sends the offered choices as words, odds and modifiers only', () => {
        const world = markedWorld();
        const state = markedState(world);
        const view = publicCampaign(campaignFor(), world, state);
        const offered = view.state.choices.offered;

        expect(offered).toHaveLength(3);
        for (const choice of offered) {
            expect(Object.keys(choice).sort()).toEqual(['band', 'chance', 'id', 'item', 'kind', 'modifiers', 'npc', 'reward', 'risk', 'skill', 'source', 'stakes', 'target', 'text']);
        }
        expect(offered[0]).toMatchObject({ id: 't1s0c0', skill: 'stealth', band: 'standard', risk: 'medium', stakes: ['harm'], reward: ['progress'], kind: 'act' });
        expect(offered[0].modifiers).toEqual(state.choices.offered[0].modifiers);
        expect(offered[0].target).toBe(state.choices.offered[0].target);
        expect(offered[0].chance).toBe(state.choices.offered[0].chance);
        expect(offered[2].npc).toBe('ada');
        expect(JSON.stringify(offered)).not.toContain('keeper_seen');
        expect(publicChoice(state.choices.offered[1])).toEqual(offered[1]);
        expect(view.state.choices.rerollsLeft).toBe(6);
    });

    it('hides the offered choices outside awaiting-choice', () => {
        const world = markedWorld();
        const state = markedState(world);
        for (const phase of ['narrating', 'rerolling', 'awaiting-advance', 'paused-error', 'ending']) {
            state.phase = phase;
            expect(publicCampaign(campaignFor(), world, state).state.choices.offered).toEqual([]);
        }
    });

    it('shows only present NPCs with a disposition word', () => {
        const world = markedWorld();
        const state = markedState(world);
        const view = publicCampaign(campaignFor(), world, state);

        expect(view.state.npcs).toEqual([{ id: 'ada', name: 'Ada Marsh', role: 'harbourmaster', sprite: null, expression: null, disposition: 'wary', alive: true }]);
        expect(JSON.stringify(view)).not.toContain('Tom Gull');
        expect(view.state.scene).toEqual({ title: 'The Quay', location: 'quay', locationName: 'The Quay', artCue: null });
    });

    it('sends a fact only after it has been revealed', () => {
        const world = markedWorld();
        const state = markedState(world);
        expect(JSON.stringify(publicCampaign(campaignFor(), world, state))).not.toContain('MARKER-HIDDEN-FACT');

        state.revealedFacts = ['f1'];
        const view = publicCampaign(campaignFor(), world, state);
        expect(view.state.revealedFacts).toEqual([{ id: 'f1', text: 'MARKER-HIDDEN-FACT' }]);
    });

    it('keeps the sheet, clocks and counters readable', () => {
        const world = markedWorld();
        const state = markedState(world);
        state.sheet.statuses = [{ id: 'wounded', since: 1 }];
        state.sheet.scars = [{ group: 'combat', source: 'physical', turn: 1 }];
        state.sheet.inventory = [{ key: 'rope-1', name: 'Coil of rope', tags: ['tool'], bonus: { skill: 'athletics', value: 10 }, uses: null, damaged: false, rank: 99, secretNote: 'MARKER-NEW-STATE-FIELD' }];
        const view = publicCampaign(campaignFor(), world, state);

        expect(view.state.sheet.statuses).toEqual([{ id: 'wounded', label: expect.any(String), since: 1 }]);
        expect(view.state.sheet.inventory).toEqual([{ key: 'rope-1', name: 'Coil of rope', tags: ['tool'], bonus: { skill: 'athletics', value: 10 }, uses: null, consumable: null, damaged: false }]);
        expect(Object.keys(view.state.sheet.skills)).toHaveLength(12);
        expect(view.state.clocks).toEqual({ doom: { now: 1, max: 8 }, objective: { now: 0, max: 5 } });
        expect(view.frozen).toMatchObject({ tier: 'feral', length: 'standard', scenario: { id: 'the-lantern-below', source: 'bundled' }, gm: { id: 'default-gm', kind: 'bundled' } });
        expect(leakedMarkers(view)).toEqual([]);
    });

    it('reports unlimited rerolls as null', () => {
        const world = markedWorld();
        const state = markedState(world);
        const campaign = campaignFor();
        campaign.frozen.limits.rerollsPerCampaign = null;
        expect(publicCampaign(campaign, world, state).state.choices.rerollsLeft).toBeNull();
        campaign.frozen.limits.rerollsPerCampaign = 2;
        state.choices.campaignRerollsUsed = 5;
        expect(publicCampaign(campaign, world, state).state.choices.rerollsLeft).toBe(0);
    });

    it('preserves speaker and expression on NPC aside lines across opening, turns, battle and epilogue', () => {
        const world = markedWorld();
        const state = markedState(world);
        state.opening = {
            text: 'Fog over the quay.',
            lines: [
                { tag: 'narrate', text: 'Fog over the quay.' },
                { tag: 'aside', text: 'Mind the wet timber.' },
                { tag: 'aside', speaker: 'ada', expression: 'wary', text: 'Nobody told the harbourmaster.' },
            ],
        };
        state.turns = [{
            n: 1,
            at: 1700000000000,
            sceneId: 'quay',
            choice: { id: 'c1', text: 'Inspect latch', kind: 'act' },
            ruling: { outcome: 'success', summary: 'Latch lifts.' },
            narration: 'Latch lifts.',
            lines: [
                { tag: 'narrate', text: 'The latch lifts cleanly.' },
                { tag: 'aside', speaker: 'ada', expression: 'smug', text: 'She oiled it yesterday.' },
            ],
        }];
        state.epilogue = {
            kind: 'victory',
            text: 'The harbour clears.',
            lines: [
                { tag: 'narrate', text: 'The harbour clears.' },
                { tag: 'aside', speaker: 'ada', expression: 'pleased', text: 'About time.' },
            ],
        };
        const view = publicCampaign(campaignFor(), world, state);
        expect(view.state.opening.lines[1]).toEqual({ tag: 'aside', text: 'Mind the wet timber.' });
        expect(view.state.opening.lines[2]).toEqual({ tag: 'aside', speaker: 'ada', expression: 'wary', text: 'Nobody told the harbourmaster.' });
        expect(view.state.turns[0].lines[1]).toEqual({ tag: 'aside', speaker: 'ada', expression: 'smug', text: 'She oiled it yesterday.' });
        expect(view.state.epilogue.lines[1]).toEqual({ tag: 'aside', speaker: 'ada', expression: 'pleased', text: 'About time.' });
    });

    it('sends the roll check with its exact keys on turns and while the GM writes, and nothing sealed beside it', () => {
        const world = markedWorld();
        const state = markedState(world);
        const card = state.choices.offered[1];
        const check = {
            die: 'd100', rating: 30, modifiers: [{ source: 'band:easy', value: 15 }], target: 45, chance: 45, clamped: false,
            critTo: 1, failFrom: 98, margin: 3, dice: [42], kept: 0, edge: null, sealed: card.sealed, secret: 'MARKER-NEW-STATE-FIELD',
        };
        const keys = ['chance', 'clamped', 'critTo', 'dice', 'die', 'edge', 'failFrom', 'kept', 'margin', 'modifiers', 'rating', 'target'];
        state.phase = 'narrating';
        state.current = { turn: 1, choiceId: card.id, roll: 42, target: 45, outcome: 'PARTIAL SUCCESS', skill: 'notice', check, sealed: card.sealed };
        const writing = publicCampaign(campaignFor(), world, state).state.pendingCheck;
        expect(Object.keys(writing).sort()).toEqual([...keys, 'choiceId', 'outcome', 'roll', 'skill', 'turn'].sort());
        expect(writing).toMatchObject({ turn: 1, choiceId: card.id, roll: 42, outcome: 'PARTIAL SUCCESS', target: 45, dice: [42] });

        state.phase = 'awaiting-choice';
        state.current = null;
        state.turns = [{ n: 1, roll: 42, target: 45, outcome: 'PARTIAL SUCCESS', narration: 'The lamp flickers.', check }, { n: 2, roll: 7, target: 40, outcome: 'SUCCESS', narration: 'Old turn.' }];
        const view = publicCampaign(campaignFor(), world, state);
        expect(view.state.pendingCheck).toBeUndefined();
        expect(Object.keys(view.state.turns[0].check).sort()).toEqual(keys);
        expect(view.state.turns[1]).not.toHaveProperty('check');
        expect(leakedMarkers(view)).toEqual([]);
        expect(JSON.stringify(view)).not.toContain('"sealed"');
    });

    it('sends the adventure rules as pockets, quick uses and found leads: no definition, condition or unsolved step leaks', () => {
        const world = markedWorld();
        const state = markedState(world);
        const secret = ['MARKER-PUZZLE-HIDDEN', 'MARKER-PUZZLE-TRIGGER', 'MARKER-PUZZLE-WHEN', 'MARKER-PUZZLE-UNSOLVED', 'MARKER-PUZZLE-POINTER', 'MARKER-PUZZLE-RECIPE', 'MARKER-PUZZLE-ROUTE', 'MARKER-TOPIC', 'MARKER-TALK-OPEN'];
        const step = (id, marker) => ({ id, trigger: { type: 'show', npc: 'ada', item: marker }, when: { flag: 'MARKER-PUZZLE-WHEN' }, effects: [{ type: 'flag.set', id: marker }], reveal: id === 'a' ? 'Ada nods at the stamped seal.' : marker });
        const def = (id, title) => ({
            id, title, goal: `${title} goal`, act: 1, pattern: 'fetch-and-show',
            steps: [step('a', 'MARKER-PUZZLE-TRIGGER'), step('b', 'MARKER-PUZZLE-UNSOLVED')],
            routes: { skill: { step: 'b', skill: 'MARKER-PUZZLE-ROUTE' } },
            hints: [['Nudge for a', 'MARKER-PUZZLE-POINTER'], ['Look near the tide tables', 'MARKER-PUZZLE-POINTER']],
            recipes: [{ a: 'MARKER-PUZZLE-RECIPE', b: 'oil', makes: 'torch' }],
        });
        state.adventure = {
            ...emptyAdventure(adventureTerms()),
            pockets: [{ key: 'brass-key', name: 'Brass key', tags: ['key'], secret: 'MARKER-NEW-STATE-FIELD' }],
            primed: [{ source: 'whetstone', value: 10, group: 'combat', left: 2 }],
            leftBehind: [{ key: 'crate', name: 'Heavy crate' }],
            puzzles: {
                hidden: { def: { ...def('hidden', 'MARKER-PUZZLE-HIDDEN') }, steps: {}, hints: {}, status: 'hidden', foundTurn: null },
                seal: { def: def('seal', 'The harbour seal'), steps: { a: { turn: 1, by: 'show' } }, hints: { b: 0 }, status: 'open', foundTurn: 1 },
            },
            talk: { npc: 'ada', turn: 1, exchange: 1, patience: 3, open: ['MARKER-TALK-OPEN'], spent: ['MARKER-TOPIC'], reply: null },
            topics: { ada: { spent: ['MARKER-TOPIC'] } },
        };
        const adventure = publicCampaign(campaignFor(), world, state).state.adventure;
        expect(adventure).toMatchObject({ pockets: [{ key: 'brass-key', name: 'Brass key', tags: ['key'] }], quick: { left: 1, max: 1 }, leftBehind: ['Heavy crate'], talk: { npc: 'ada', exchange: 1, patience: 3 } });
        expect(adventure.leads).toEqual([{ id: 'seal', title: 'The harbour seal', goal: 'The harbour seal goal', solved: false, foundTurn: 1, done: [{ id: 'a', text: 'Ada nods at the stamped seal.' }], hints: [{ step: 'b', texts: ['Look near the tide tables'] }], nextHint: { level: 'pointer', costs: [{ type: 'resolve', value: -2 }], free: false } }]);
        const text = JSON.stringify(publicCampaign(campaignFor(), world, state));
        expect(secret.filter(marker => text.includes(marker))).toEqual([]);
        expect(text).not.toContain('MARKER-NEW-STATE-FIELD');
        state.adventure = null;
        expect(publicCampaign(campaignFor(), world, state).state).not.toHaveProperty('adventure');
    });

    it('sends a conversation as its lines, patience, reply and roll: never the topic tree, a line\'s rows or what it leads to', () => {
        const world = markedWorld();
        const state = markedState(world);
        const check = { die: 'd100', rating: 30, modifiers: [], target: 45, chance: 45, clamped: false, critTo: 1, failFrom: 98, margin: 3, dice: [42], kept: 0, edge: null, secret: 'MARKER-TALK-CHECK' };
        state.mode = 'dialogue';
        state.adventure = {
            ...emptyAdventure(adventureTerms()),
            talk: {
                npc: 'ada', turn: 1, exchange: 1, patience: 2, max: 3, open: ['MARKER-TALK-OPEN'], spent: ['press'],
                reply: { topic: 'press', text: 'Ada lowers her voice.', source: 'model' },
                check: { slot: 'talk:1', roll: 42, target: 45, outcome: 'SUCCESS', skill: 'persuade', check },
                log: [{ topic: 'press', kind: 'ask', label: 'Press Ada', cost: 1, reply: 'Ada lowers her voice.', outcome: 'SUCCESS', secret: 'MARKER-TALK-LOG' }],
                lastChoiceId: 't1d0l0', lastTyped: 'MARKER-TALK-TYPED',
            },
        };
        const line = {
            id: 't1d1l0', text: 'Ask Ada what is going on here', kind: 'ask', skill: 'persuade', band: 'standard', risk: 'low', stakes: ['relationship'], reward: [],
            target: 45, chance: 45, modifiers: [], npc: 'ada', source: 'dialogue', line: { topic: 'ask-here', new: false, leads: 'MARKER-TALK-STEP' },
            sealed: { success: [{ type: 'fact.reveal', id: 'MARKER-TALK-SEALED' }] },
        };
        state.choices = { ...state.choices, source: 'dialogue', offered: [line], talks: [{ id: 't1s0k0', text: 'Talk: Ada', kind: 'talk', npc: 'ada', talk: { npc: 'ada', new: true, why: 'MARKER-TALK-CHIP' } }] };
        const view = publicCampaign(campaignFor(), world, state);
        const talk = view.state.adventure.talk;
        expect(Object.keys(talk).sort()).toEqual(['check', 'exchange', 'lines', 'max', 'name', 'npc', 'patience', 'reply']);
        expect(talk).toMatchObject({ npc: 'ada', exchange: 1, patience: 2, max: 3, reply: { topic: 'press', text: 'Ada lowers her voice.', source: 'model' } });
        expect(talk.lines).toEqual([{ topic: 'press', kind: 'ask', label: 'Press Ada', reply: 'Ada lowers her voice.', outcome: 'SUCCESS' }]);
        expect(talk.check).toMatchObject({ target: 45, dice: [42] });
        expect(view.state.choices.offered[0].line).toEqual({ topic: 'ask-here', new: false });
        expect(view.state.choices.talks).toEqual([expect.objectContaining({ id: 't1s0k0', kind: 'talk', npc: 'ada', talk: { new: true } })]);
        const text = JSON.stringify(view);
        expect(['MARKER-TALK-CHECK', 'MARKER-TALK-LOG', 'MARKER-TALK-TYPED', 'MARKER-TALK-STEP', 'MARKER-TALK-SEALED', 'MARKER-TALK-CHIP', 'MARKER-TALK-OPEN'].filter(marker => text.includes(marker))).toEqual([]);
        expect(text).not.toContain('"sealed"');
    });
});

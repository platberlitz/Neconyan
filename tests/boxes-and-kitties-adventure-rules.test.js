import { describe, expect, it } from '@jest/globals';

import { adventureOn, emptyAdventure, isKeyItem, quickState } from '../src/boxes-and-kitties/rules/adventure.js';
import { buildCharacter } from '../src/boxes-and-kitties/rules/character.js';
import { applyEffect, applyEffects } from '../src/boxes-and-kitties/rules/effects.js';
import { evaluateCondition } from '../src/boxes-and-kitties/rules/endings.js';
import { INVENTORY_SLOTS } from '../src/boxes-and-kitties/rules/constants.js';
import { POCKETS_MAX, QUICK_USES, WRONG_TRIES_PER_TURN } from '../src/boxes-and-kitties/rules/tables/adventure-v1.js';
import { adventureTerms } from '../src/boxes-and-kitties/rules/version.js';
import { buildBatch, genesisHash } from '../src/boxes-and-kitties/store/events.js';
import { reduce, reduceAll } from '../src/boxes-and-kitties/store/reducer.js';
import { createInitialState } from '../src/boxes-and-kitties/store/state.js';
import { CAMPAIGN_ID, makeWorld } from './boxes-and-kitties-fixtures.js';

const AT = '2026-12-18T10:00:00.000Z';

function initialState(tierId = 'alley-cat') {
    const sheet = buildCharacter({ name: 'Pip', archetype: 'scout' }, tierId);
    return createInitialState({ sheet, world: makeWorld(), tierId, lengthId: 'standard' });
}

function chain(batches) {
    let head = { seq: 0, hash: genesisHash(CAMPAIGN_ID) };
    const records = [];
    for (const events of batches) {
        const batch = buildBatch({ head, events: events.map(([type, data, turn = 1]) => ({ type, data, turn })), at: AT });
        records.push(...batch.records);
        head = { seq: batch.seq, hash: batch.hash };
    }
    return records;
}

function withRules(batches = [], tierId = 'alley-cat') {
    return reduceAll(chain([
        [['campaign.begun', { campaignId: CAMPAIGN_ID, state: initialState(tierId) }, 0], ['adventure.enabled', { ...adventureTerms(), source: 'begin' }, 0]],
        ...batches,
    ]));
}

function adventureState(tierId = 'alley-cat') {
    const state = initialState(tierId);
    state.adventure = emptyAdventure(adventureTerms());
    return state;
}

const PUZZLE = {
    id: 'pz-tides',
    title: 'The harbour tide book',
    goal: 'Find who moved the tide book.',
    steps: [
        { id: 's1', trigger: { type: 'show', npc: 'ada', item: 'brass-key' }, when: { item: 'brass-key' }, effects: [], reveal: 'Ada knows the key.' },
        { id: 's2', trigger: { type: 'line', npc: 'ada', topic: 'tides' }, when: { step: 'pz-tides:s1' }, effects: [], reveal: 'SECRET-UNSOLVED-REVEAL' },
    ],
    hints: [['Nudge one', 'Pointer one', 'Answer one'], ['SECRET-NUDGE-TWO', 'SECRET-POINTER-TWO', 'SECRET-ANSWER-TWO']],
    recipes: [{ a: 'cloth', b: 'oil', makes: 'SECRET-RECIPE' }],
};

describe('Boxes & Kitties adventure rules state', () => {
    it('turns on once with its own version and hash, and a second enable changes nothing', () => {
        const state = withRules([[['adventure.enabled', { ...adventureTerms(), source: 'opt-in', requestId: 'again' }]]]);
        expect(adventureOn(state)).toBe(true);
        expect(state.adventure).toMatchObject({ v: 1, ...adventureTerms(), source: 'begin', requestId: null, pockets: [], primed: [], talk: null });
        expect(state.adventure.counters).toEqual({ item: 0, puzzle: 0, talk: 0 });
    });

    it('reads a campaign without the rules, or a cached state without the key, as rules off', () => {
        const off = reduceAll(chain([[['campaign.begun', { campaignId: CAMPAIGN_ID, state: initialState() }, 0]]]));
        expect(off.adventure).toBeNull();
        expect(adventureOn(off)).toBe(false);
        const cached = { ...off };
        delete cached.adventure;
        expect(adventureOn(cached)).toBe(false);
        expect(quickState(cached, 'alley-cat')).toMatchObject({ max: 1, left: 1, used: 0 });
        for (const type of ['item.acted', 'puzzle.found', 'puzzle.advanced', 'dialogue.started', 'dialogue.line', 'dialogue.ended', 'choices.resealed']) {
            const [record] = chain([[['campaign.begun', { campaignId: CAMPAIGN_ID, state: initialState() }, 0]], [[type, { id: 'x', npc: 'ada', topic: 't', key: 'k', choices: [] }]]]).slice(1);
            const next = reduce(cached, { ...record, seq: off.seq + 1, prev: off.headHash });
            expect(next.adventure).toBeNull();
            expect(next.mode).toBe('exploration');
        }
    });

    it('gives each tier its quick uses per turn and per Battle round, and three wrong tries per turn', () => {
        expect(QUICK_USES).toEqual({ housecat: 2, 'alley-cat': 1, feral: 1, ironcat: 1 });
        expect(WRONG_TRIES_PER_TURN).toBe(3);
        const house = withRules([[['item.acted', { action: 'use', key: 'tonic', result: 'applied', quick: true }]]], 'housecat');
        expect(quickState(house, 'housecat')).toMatchObject({ max: 2, used: 1, left: 1 });
        const alley = withRules([[['item.acted', { action: 'use', key: 'tonic', result: 'applied', quick: true }], ['item.acted', { action: 'show', key: 'key', npc: 'ada', result: 'no-match', wrong: true }]]]);
        expect(quickState(alley, 'alley-cat')).toMatchObject({ max: 1, used: 1, left: 0, wrong: 1, wrongLeft: 2 });
        const nextTurn = { ...alley, turn: alley.turn + 1 };
        expect(quickState(nextTurn, 'alley-cat')).toMatchObject({ left: 1, wrong: 0, wrongLeft: 3 });
        const battle = { ...alley, mode: 'battle', battle: { round: 2 } };
        expect(quickState(battle, 'alley-cat')).toMatchObject({ left: 1, wrong: 1 });
    });

    it('keeps the uses of a turn on its narrated record, then starts the next turn clean', () => {
        const state = withRules([
            [['item.acted', { action: 'use', key: 'tonic', result: 'applied', quick: true }], ['item.acted', { action: 'combine', key: 'cloth', withKey: 'oil', result: 'matched', made: 'torch' }]],
            [['choice.locked', { turn: 1, set: 0, choiceId: 't1s0c0' }], ['turn.narrated', { turn: 1, narration: 'Pip moves on.', source: 'template' }]],
        ]);
        expect(state.turns.at(-1).itemActs).toEqual([
            { turn: 1, action: 'use', key: 'tonic', result: 'applied' },
            { turn: 1, action: 'combine', key: 'cloth', result: 'matched', withKey: 'oil', made: 'torch' },
        ]);
        expect(state.adventure.acts).toEqual([]);
        expect(state.adventure.counters.item).toBe(2);
    });

    it('spends primed bonuses on the check that used them, and Edge once', () => {
        const state = withRules([
            [['item.acted', { action: 'use', key: 'coffee', result: 'applied', quick: true, prime: [{ source: 'coffee', value: 10, group: 'utility', left: 2 }, { source: 'bone-die', edge: 'edge', value: 0, left: 1 }] }]],
            [
                ['choice.locked', { turn: 1, set: 0, choiceId: 't1s0c0' }],
                ['roll.resolved', { turn: 1, choiceId: 't1s0c0', slot: 'check', roll: 30, target: 60, outcome: 'SUCCESS', skill: 'notice', check: { modifiers: [{ source: 'primed:coffee', value: 10 }], edge: 'edge', dice: [30, 70], kept: 0 } }],
            ],
        ]);
        expect(state.adventure.primed).toEqual([{ source: 'coffee', value: 10, group: 'utility', left: 1 }]);
        const unused = withRules([
            [['item.acted', { action: 'use', key: 'coffee', result: 'applied', quick: true, prime: [{ source: 'coffee', value: 10, group: 'utility', left: 2 }] }]],
            [['choice.locked', { turn: 1, set: 0, choiceId: 't1s0c0' }], ['roll.resolved', { turn: 1, choiceId: 't1s0c0', slot: 'check', roll: 30, target: 50, outcome: 'SUCCESS', skill: 'brawl', check: { modifiers: [] } }]],
        ]);
        expect(unused.adventure.primed[0].left).toBe(2);
    });

    it('opens a lead when found, records steps and hints, and marks it solved', () => {
        const state = withRules([
            [['puzzle.authored', { puzzle: PUZZLE }]],
            [['puzzle.found', { id: 'pz-tides', turn: 1 }]],
            [['puzzle.hinted', { id: 'pz-tides', step: 's1', level: 'pointer' }], ['puzzle.hinted', { id: 'pz-tides', step: 's1', level: 'nudge' }], ['puzzle.hinted', { id: 'pz-tides', step: 's1', level: 'shout' }]],
            [['puzzle.advanced', { id: 'pz-tides', step: 's1', by: 'show', turn: 1 }]],
        ]);
        const puzzle = state.adventure.puzzles['pz-tides'];
        expect(puzzle).toMatchObject({ status: 'open', foundTurn: 1, hints: { s1: 1 }, steps: { s1: { turn: 1, by: 'show' } } });
        expect(evaluateCondition({ step: 'pz-tides:s1' }, state)).toBe(true);
        expect(evaluateCondition({ step: 's2' }, state)).toBe(false);
        expect(evaluateCondition({ puzzle: 'pz-tides', solved: false }, state)).toBe(true);
        const solved = reduceAll(chain([[['puzzle.advanced', { id: 'pz-tides', step: 's2', by: 'line', solved: true, turn: 2 }]]]).map(record => ({ ...record, seq: record.seq + state.seq, prev: record.seq === 1 ? state.headHash : record.prev })), state);
        expect(solved.adventure.puzzles['pz-tides'].status).toBe('solved');
        expect(evaluateCondition({ puzzle: 'pz-tides' }, solved)).toBe(true);
        expect(evaluateCondition({ all: [{ step: 's2' }, { puzzle: 'pz-tides', solved: true }] }, solved)).toBe(true);
    });

    it('runs one conversation as a mode with patience, spent topics and a return to exploring', () => {
        const state = withRules([
            [['dialogue.started', { npc: 'ada', patience: 3, open: ['tides', 'lamp'], turn: 1 }]],
            [['dialogue.line', { topic: 'tides', cost: 1, opens: ['chart-room'], once: true }], ['dialogue.replied', { topic: 'tides', text: 'The tides lie.' }]],
        ]);
        expect(state.mode).toBe('dialogue');
        expect(state.adventure.talk).toMatchObject({ npc: 'ada', exchange: 1, patience: 2, open: ['lamp', 'chart-room'], spent: ['tides'], reply: { topic: 'tides', text: 'The tides lie.' } });
        expect(state.adventure.topics.ada.spent).toEqual(['tides']);
        const ended = reduceAll(chain([[['dialogue.ended', { reason: 'left' }]]]).map(record => ({ ...record, seq: record.seq + state.seq })), state);
        expect(ended.mode).toBe('exploration');
        expect(ended.adventure.talk).toBeNull();
        expect(ended.adventure.lastTalk).toEqual({
            npc: 'ada',
            exchanges: 1,
            reason: 'left',
            lastChoiceId: null,
            lastTyped: null,
            log: [{ topic: 'tides', kind: '', label: '', cost: 1, reply: 'The tides lie.', outcome: null }],
        });
        // The conversation was the turn: its wrap-up is narrated next.
        expect(ended.phase).toBe('narrating');
        expect(ended.pending).toMatchObject({ kind: 'turn' });
    });

    it('checks the new condition leaves against what the hero carries and knows', () => {
        const state = adventureState();
        state.sheet.inventory.push({ key: 'tonic-1', name: 'Salt tonic', tags: ['consumable'], uses: 1 });
        state.adventure.pockets.push({ key: 'brass-key', name: 'Brass key', tags: ['key'] });
        state.revealedFacts = ['f1'];
        expect(evaluateCondition({ item: 'tonic-1' }, state)).toBe(true);
        expect(evaluateCondition({ item: 'brass-key' }, state)).toBe(true);
        expect(evaluateCondition({ item: 'lamp-oil' }, state)).toBe(false);
        expect(evaluateCondition({ fact: 'f1' }, state)).toBe(true);
        expect(evaluateCondition({ fact: 'f2' }, state)).toBe(false);
        expect(evaluateCondition({ puzzle: 'missing' }, state)).toBe(false);
        const off = initialState();
        expect(evaluateCondition({ item: 'brass-key' }, off)).toBe(false);
        expect(evaluateCondition({ step: 's1' }, off)).toBe(false);
        expect(evaluateCondition({ puzzle: 'missing', solved: false }, off)).toBe(true);
    });
});

describe('Boxes & Kitties adventure items in effects', () => {
    it('puts every key item in Pockets, past the old twelve, and never in the gear slots', () => {
        expect(POCKETS_MAX).toBe(12);
        const state = adventureState();
        expect(isKeyItem({ kind: 'key' })).toBe(true);
        expect(isKeyItem({ tags: ['key'] })).toBe(true);
        for (let index = 0; index < POCKETS_MAX + 2; index += 1) {
            applyEffect(state, { type: 'item.add', item: { key: `key-${index}`, name: `Key ${index}`, tags: ['key'] } });
        }
        expect(state.adventure.pockets).toHaveLength(POCKETS_MAX + 2);
        expect(state.adventure.pockets.map(item => item.key)).toContain(`key-${POCKETS_MAX + 1}`);
        applyEffect(state, { type: 'item.add', item: { key: 'key-0', name: 'Key 0', tags: ['key'] } });
        expect(state.adventure.pockets).toHaveLength(POCKETS_MAX + 2);
        expect(state.sheet.inventory.some(item => item.key.startsWith('key-'))).toBe(false);
        applyEffect(state, { type: 'item.lose', key: 'key-0' });
        expect(state.adventure.pockets).toHaveLength(POCKETS_MAX + 2);
        applyEffect(state, { type: 'item.lose', key: 'key-0', pocket: true });
        expect(state.adventure.pockets.map(item => item.key)).not.toContain('key-0');
    });

    it('leaves gear past the eight slots behind with the rules on, and drops it as before with them off', () => {
        const state = adventureState();
        state.sheet.inventory = [];
        for (let index = 0; index < INVENTORY_SLOTS + 1; index += 1) {
            applyEffect(state, { type: 'item.add', item: { key: `gear-${index}`, name: `Gear ${index}`, tags: [] } });
        }
        expect(state.sheet.inventory).toHaveLength(INVENTORY_SLOTS);
        expect(state.adventure.leftBehind.map(item => item.name)).toEqual([`Gear ${INVENTORY_SLOTS}`]);
        const off = initialState();
        off.sheet.inventory = [];
        for (let index = 0; index < INVENTORY_SLOTS + 1; index += 1) {
            applyEffect(off, { type: 'item.add', item: { key: `gear-${index}`, name: `Gear ${index}`, tags: ['key'] } });
        }
        expect(off.sheet.inventory).toHaveLength(INVENTORY_SLOTS);
        expect(off.adventure ?? null).toBeNull();
    });

    it('keeps adventure changes inside the effect draft, so a refused batch changes nothing', () => {
        const state = adventureState();
        const before = structuredClone(state);
        const after = applyEffects(state, [{ type: 'item.add', item: { key: 'brass-key', name: 'Brass key', tags: ['key'] } }]);
        expect(after.adventure.pockets.map(item => item.key)).toEqual(['brass-key']);
        expect(state).toEqual(before);
    });
});

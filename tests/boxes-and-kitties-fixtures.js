// Shared fixtures for the Boxes & Kitties rules tests.

import { buildCharacter } from '../src/boxes-and-kitties/rules/character.js';
import { LENGTHS, TIERS } from '../src/boxes-and-kitties/rules/tables/v1.js';

export const SEED = '0f1e2d3c4b5a69788796a5b4c3d2e1f00f1e2d3c4b5a69788796a5b4c3d2e1f0';
export const CAMPAIGN_ID = 'abcdefghijklmnopqrst';

export function makeWorld(overrides = {}) {
    return {
        public: { title: 'Test World' },
        sealed: {
            locations: [
                { id: 'quay', name: 'The Quay', tags: ['harbour'], worseExit: 'tide-caves', affordances: [] },
                { id: 'tide-caves', name: 'Tide Caves', tags: ['caves'], affordances: [] },
            ],
            cast: [{ id: 'ada', name: 'Ada Marsh', role: 'harbourmaster', disposition: 'wary' }],
            acts: [
                {
                    n: 1, title: 'One', objectiveSegments: 5, turnBudget: 8, lootTable: [
                        { id: 'rope', name: 'Coil of rope', tags: ['tool'], bonus: { skill: 'athletics', value: 10 }, uses: null },
                        { id: 'tonic', name: 'Salt tonic', tags: ['consumable'], uses: 1, consumable: 'heal-8' },
                        { id: 'lens', name: 'Brass lens', tags: ['tool'], bonus: { skill: 'notice', value: 5 }, uses: null },
                    ],
                },
                { n: 2, title: 'Two', objectiveSegments: 5, turnBudget: 8, lootTable: [] },
                { n: 3, title: 'Three', objectiveSegments: 5, turnBudget: 8, lootTable: [] },
            ],
            flags: [{ id: 'guards_alerted', label: 'Guards alerted' }, { id: 'lamp_extinguished', label: 'Lamp out' }],
            calamities: [
                { id: 'cal-01', stake: 'gear', minor: false, title: 'The rope gives way', effects: [{ type: 'item.lose', pick: 'best-tool' }, { type: 'health', value: -4 }], mustDepict: 'The rope snaps.' },
                { id: 'cal-02', stake: 'harm', minor: true, title: 'A bad fall', effects: [{ type: 'health', value: -3 }], mustDepict: 'You fall.' },
                { id: 'cal-03', stake: 'time', minor: true, title: 'The tide turns', effects: [{ type: 'doom', value: 1 }], mustDepict: 'Water rises.' },
            ],
            facts: [
                { id: 'f1', text: 'The lamp oil is fresh.', hidden: true },
                { id: 'f2', text: 'Ada has a key.', hidden: true },
                { id: 'f3', text: 'The town is wet.', hidden: false },
            ],
            endings: [],
            finale: [],
        },
        ...overrides,
    };
}

export function makeState({ tierId = 'alley-cat', lengthId = 'standard', archetype = 'scout', ...rest } = {}) {
    const sheet = buildCharacter({ name: 'Pip', archetype }, tierId);
    const length = LENGTHS[lengthId];
    return {
        seq: 1,
        turn: 1,
        act: 1,
        phase: 'awaiting-choice',
        sheet,
        clocks: {
            doom: { now: TIERS[tierId].startDoom, max: length.doomMax },
            objective: { now: 0, max: length.objectiveSegments },
            extra: { actTurns: 0, calamitiesUsed: [] },
        },
        scene: { title: 'Quay', location: 'quay', npcsPresent: ['ada'] },
        npcs: { ada: { alive: true, disposition: -1 } },
        flags: {},
        revealedFacts: [],
        ...rest,
    };
}

export function makeCtx(state, extra = {}) {
    return {
        state,
        world: makeWorld(),
        tierId: 'alley-cat',
        turn: state.turn,
        set: 0,
        index: 0,
        seed: SEED,
        campaignId: CAMPAIGN_ID,
        ...extra,
    };
}

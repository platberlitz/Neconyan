import { describe, expect, it } from '@jest/globals';

import { effectLines } from '../public/scripts/boxes-and-kitties/shared/labels.js';
import { buildCharacter } from '../src/boxes-and-kitties/rules/character.js';
import { EVENT_TYPES } from '../src/boxes-and-kitties/store/event-types.js';
import { buildBatch, genesisHash } from '../src/boxes-and-kitties/store/events.js';
import { HANDLED_EVENT_TYPES, STATE_SCHEMA, reduce, reduceAll } from '../src/boxes-and-kitties/store/reducer.js';
import { createInitialState } from '../src/boxes-and-kitties/store/state.js';
import { CAMPAIGN_ID, makeWorld } from './boxes-and-kitties-fixtures.js';
import { newGame, startBattle } from './boxes-and-kitties-play-harness.js';

const AT = '2026-12-09T10:00:00.000Z';

function initialState() {
    const sheet = buildCharacter({ name: 'Pip', archetype: 'scout' }, 'alley-cat');
    return createInitialState({ sheet, world: makeWorld(), tierId: 'alley-cat', lengthId: 'standard' });
}

const CHOICES = [
    { id: 't1s0c0', text: 'Study the quay before moving', skill: 'notice', band: 'easy', risk: 'low', kind: 'act', stakes: ['time'], reward: ['info'], target: 55 },
    { id: 't1s0c1', text: 'Slip along the harbour wall', skill: 'stealth', band: 'standard', risk: 'medium', kind: 'act', stakes: ['harm'], reward: ['progress'], target: 43 },
    { id: 't1s0c2', text: 'Ask Ada about the lamp', skill: 'persuade', band: 'standard', risk: 'low', kind: 'act', stakes: ['relationship'], reward: ['ally'], target: 32, npc: 'ada' },
];

/**
 * Builds a chained log from batches of [type, data, turn] entries.
 */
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

function fullCampaignLog() {
    return chain([
        [['campaign.begun', { campaignId: CAMPAIGN_ID, state: initialState() }, 0]],
        [['opening.narrated', { narration: 'The lamp burns.', source: 'template' }, 0], ['choices.offered', { turn: 1, set: 0, source: 'template', choices: CHOICES }]],
        [['choices.reroll-spent', { set: 0 }]],
        [['choices.offered', { turn: 1, set: 1, source: 'fallback', choices: CHOICES.map(choice => ({ ...choice, id: choice.id.replace('s0', 's1') })) }]],
        [
            ['choice.locked', { turn: 1, set: 1, choiceId: 't1s1c1', spokenDialogue: 'Quietly now.', speechGuard: { status: 'code-only', flags: [] } }],
            ['roll.resolved', { turn: 1, choiceId: 't1s1c1', slot: 'check', roll: 99, target: 43, outcome: 'CRITICAL FAILURE', skill: 'stealth', fallback: true }],
            ['calamity.drawn', { cardId: 'cal-02', slot: 'calamity:10', stake: 'harm', title: 'A slip on the stones', mustDepict: 'The fall.' }],
            ['effects.applied', { stage: 'outcome', effects: [{ type: 'health', value: -40, source: 'physical' }, { type: 'secondWind.spend', source: 'physical' }, { type: 'scar.add', group: 'combat', source: 'physical' }, { type: 'doom', value: 1, source: 'critical' }] }],
            ['secondwind.spent', { source: 'physical', group: 'combat', left: 0 }],
        ],
        [['job.failed', { kind: 'turn', code: 'provider_timeout' }]],
        [['paused', { from: 'narrating' }]],
        [['resumed', { kind: 'turn', attempt: 2 }]],
        [
            ['turn.narrated', { turn: 1, narration: 'Pip falls hard.', source: 'template', journal: ['Fell on the quay.'] }],
            ['scene.updated', { scene: { title: 'Tide caves', location: 'tide-caves' } }],
            ['summary.updated', { text: 'Pip fell.', throughTurn: 1 }],
        ],
        [['act.completed', { act: 1, offers: [{ id: 'hardy' }] }, 2]],
        [['advance.chosen', { act: 1, advanceId: 'hardy', rest: 1, nextAct: 2, objectiveMax: 5, training: { stealth: 30, lore: 5, flying: 9 }, maxHealth: 4 }, 2], ['effects.applied', { stage: 'advance', effects: [{ type: 'health', value: 8 }] }, 2]],
        [['asset.assigned', { slot: 'cover', asset: { id: 'art-1' } }, 2], ['table.changed', { table: { voice: 'calm' } }, 2]],
        [['ending.triggered', { class: 'forfeit', id: 'forfeit', title: 'Walked away', cause: 'Pip walked away.', turn: 2, at: AT }, 2]],
        [['epilogue.narrated', { text: 'The lamp still burns.', source: 'template', epitaph: 'Pip, turn 2.' }, 2]],
        [['campaign.sealed', { sealedAt: AT }, 2]],
    ]);
}

describe('Boxes & Kitties reducer', () => {
    it('handles exactly the closed list of event types', () => {
        expect([...HANDLED_EVENT_TYPES].sort()).toEqual([...EVENT_TYPES].sort());
        expect(EVENT_TYPES).toContain('batch.end');
        for (const type of ['message.edited', 'turn.rewound', 'choice.undone', 'effects.reverted', 'character.revived']) {
            expect(EVENT_TYPES).not.toContain(type);
        }
    });

    it('throws on unknown types, missing records and logs that do not begin with campaign.begun', () => {
        const state = reduceAll(fullCampaignLog().slice(0, 2));
        expect(() => reduce(state, { type: 'message.edited', seq: 3, hash: 'x', data: {} })).toThrow(expect.objectContaining({ code: 'unknown_event', status: 500 }));
        expect(() => reduce(state, null)).toThrow(expect.objectContaining({ code: 'unknown_event' }));
        expect(() => reduce(null, { type: 'opening.narrated', seq: 1, hash: 'x', data: {} })).toThrow(expect.objectContaining({ code: 'no_campaign' }));
    });

    it('never changes the state it is given', () => {
        const records = fullCampaignLog();
        let state = reduce(null, records[0]);
        for (const record of records.slice(1)) {
            const before = JSON.stringify(state);
            const next = reduce(state, record);
            expect(JSON.stringify(state)).toBe(before);
            expect(next).not.toBe(state);
            state = next;
        }
    });

    it('replays deterministically: the same log always gives the same state', () => {
        const records = fullCampaignLog();
        const first = reduceAll(records);
        const second = reduceAll(JSON.parse(JSON.stringify(records)));
        expect(second).toEqual(first);
        const prefix = reduceAll(records.slice(0, 10));
        expect(reduceAll(records.slice(10), prefix)).toEqual(first);
    });

    it('tracks seq, head hash and event count from the records', () => {
        const records = fullCampaignLog();
        const state = reduceAll(records);
        const last = records[records.length - 1];
        expect(state.schema).toBe(STATE_SCHEMA);
        expect(state.seq).toBe(last.seq);
        expect(state.headHash).toBe(last.hash);
        expect(state.eventCount).toBe(records.length);
    });

    it('applies every event type along the way', () => {
        const records = fullCampaignLog();
        const at = type => {
            const index = records.findIndex(record => record.type === type);
            return reduceAll(records.slice(0, index + 1));
        };

        const begun = at('campaign.begun');
        expect(begun.status).toBe('active');
        expect(begun.turns).toEqual([]);
        expect(begun.counters).toEqual({ criticalFailures: 0, criticalSuccesses: 0, rerollsUsed: 0, secondWindsUsed: 0, fallbackTurns: 0, calloutsTotal: 0 });

        expect(at('opening.narrated').opening).toEqual({ text: 'The lamp burns.', source: 'template' });

        const offered = at('choices.offered');
        expect(offered.phase).toBe('awaiting-choice');
        expect(offered.choices.offered.map(choice => choice.id)).toEqual(['t1s0c0', 't1s0c1', 't1s0c2']);
        expect(offered.turnSets).toHaveLength(1);
        expect(offered.turnSets[0].choices[0]).toEqual({ id: 't1s0c0', text: 'Study the quay before moving', skill: 'notice', band: 'easy', risk: 'low', kind: 'act', target: 55 });

        const rerolled = at('choices.reroll-spent');
        expect(rerolled.phase).toBe('rerolling');
        expect(rerolled.choices.turnRerollsUsed).toBe(1);
        expect(rerolled.choices.campaignRerollsUsed).toBe(1);
        expect(rerolled.choices.burned).toEqual([{ set: 0, ids: ['t1s0c0', 't1s0c1', 't1s0c2'], intents: ['notice|info', 'stealth|progress', 'persuade|ally'] }]);
        expect(rerolled.turnSets[0].burned).toBe(true);
        expect(rerolled.pending).toEqual({ kind: 'reroll', jobId: null, failures: 0, attempt: 1 });

        const secondSet = reduceAll(records.slice(0, records.findIndex(record => record.type === 'choices.offered' && record.data.set === 1) + 1));
        expect(secondSet.choices.set).toBe(1);
        expect(secondSet.choices.turnRerollsUsed).toBe(1);
        expect(secondSet.choices.source).toBe('fallback');
        expect(secondSet.turnSets.map(set => set.set)).toEqual([0, 1]);
        expect(secondSet.pending).toBeNull();

        const locked = at('choice.locked');
        expect(locked.phase).toBe('narrating');
        expect(locked.current).toMatchObject({ turn: 1, set: 1, choiceId: 't1s1c1', spoken: 'Quietly now.' });
        expect(locked.pending).toEqual({ kind: 'turn', jobId: null, failures: 0, attempt: 1 });

        const rolled = at('roll.resolved');
        expect(rolled.current).toMatchObject({ roll: 99, target: 43, outcome: 'CRITICAL FAILURE', skill: 'stealth', slot: 'check' });
        expect(rolled.clocks.extra.actTurns).toBe(1);
        expect(rolled.clocks.extra.skillsUsed).toEqual({ stealth: 1 });
        expect(rolled.counters.criticalFailures).toBe(1);
        expect(rolled.counters.fallbackTurns).toBe(1);

        const drawn = at('calamity.drawn');
        expect(drawn.clocks.extra.calamitiesUsed).toEqual(['cal-02']);
        expect(drawn.current.calamity).toEqual({ cardId: 'cal-02', title: 'A slip on the stones', mustDepict: 'The fall.' });

        const applied = at('effects.applied');
        expect(applied.sheet.health).toEqual({ now: 1, max: begun.sheet.health.max - 4 });
        expect(applied.sheet.secondWinds).toBe(0);
        expect(applied.sheet.scars).toEqual([{ group: 'combat', source: 'physical', turn: 1 }]);
        expect(applied.clocks.doom.now).toBe(begun.clocks.doom.now + 1);
        expect(applied.current.effects).toHaveLength(4);

        expect(at('secondwind.spent').counters.secondWindsUsed).toBe(1);

        const failed = at('job.failed');
        expect(failed.pending).toMatchObject({ kind: 'turn', failures: 1, jobId: null, lastError: 'provider_timeout' });

        const paused = at('paused');
        expect(paused.phase).toBe('paused-error');
        expect(paused.pausedFrom).toBe('narrating');

        const resumed = at('resumed');
        expect(resumed.phase).toBe('narrating');
        expect(resumed.pausedFrom).toBeNull();
        expect(resumed.pending).toEqual({ kind: 'turn', jobId: null, failures: 0, attempt: 2 });

        const narrated = at('turn.narrated');
        expect(narrated.turn).toBe(2);
        expect(narrated.phase).toBe('awaiting-choice');
        expect(narrated.current).toBeNull();
        expect(narrated.pending).toBeNull();
        expect(narrated.turnSets).toEqual([]);
        expect(narrated.journal).toEqual(['Fell on the quay.']);
        expect(narrated.turns).toHaveLength(1);
        expect(narrated.turns[0]).toMatchObject({ n: 1, act: 1, chosen: 't1s1c1', spoken: 'Quietly now.', roll: 99, target: 43, outcome: 'CRITICAL FAILURE', narration: 'Pip falls hard.', narrationSource: 'template' });
        expect(narrated.turns[0].choiceSets.map(set => [set.set, set.burned])).toEqual([[0, true], [1, false]]);

        expect(at('scene.updated').scene).toMatchObject({ title: 'Tide caves', location: 'tide-caves', npcsPresent: begun.scene.npcsPresent });
        expect(at('summary.updated').summary).toEqual({ text: 'Pip fell.', throughTurn: 1 });
        expect(at('act.completed').advance).toEqual({ act: 1, offers: [{ id: 'hardy' }] });

        const advanced = at('advance.chosen');
        expect(advanced.act).toBe(2);
        expect(advanced.advance).toBeNull();
        expect(advanced.clocks.objective).toEqual({ now: 0, max: 5 });
        expect(advanced.clocks.extra).toMatchObject({ actTurns: 0, skillsUsed: {}, timeCritAct: null });
        expect(advanced.lastAdvance).toEqual({ act: 1, advanceId: 'hardy', rest: 1 });
        const beforeAdvance = at('act.completed');
        expect(advanced.sheet.skills.stealth).toBe(40);
        expect(advanced.sheet.skills.lore).toBe(beforeAdvance.sheet.skills.lore + 5);
        expect(advanced.sheet.skills).not.toHaveProperty('flying');
        expect(advanced.sheet.health.max).toBe(beforeAdvance.sheet.health.max + 4);
        expect(advanced.sheet.health.now).toBe(beforeAdvance.sheet.health.now);

        const afterAdvanceEffects = reduceAll(records.slice(0, records.findIndex(record => record.type === 'effects.applied' && record.data.stage === 'advance') + 1));
        expect(afterAdvanceEffects.sheet.health.now).toBe(9);

        expect(at('asset.assigned').assets).toEqual({ cover: { id: 'art-1' } });
        expect(at('table.changed').table).toMatchObject({ voice: 'calm', art: null, customPrompt: '', writeForPlayer: false });
        expect(at('table.changed').table.prose).toEqual({
            directorStyle: 'standard',
            styleBudget: 'auto',
            groundedRules: 'auto',
            groundedInline: false,
            groundedInlineText: '',
            banDefaultNames: true,
            banExtendedNames: true,
            extraBannedNames: [],
            allowNames: [],
            extraBannedPhrases: [],
            polishMode: 'auto',
        });
        expect(at('table.changed').table.tropeGuard).toEqual({
            enabled: false,
            tropes: [],
            mode: 'prevent-and-check',
            autoRewrite: false,
            showCard: true,
        });

        const ending = at('ending.triggered');
        expect(ending.status).toBe('ending');
        expect(ending.phase).toBe('ending');
        expect(ending.ending).toEqual({ class: 'forfeit', id: 'forfeit', title: 'Walked away', cause: 'Pip walked away.', turn: 2, at: AT });
        expect(ending.pending).toEqual({ kind: 'epilogue', jobId: null, failures: 0, attempt: 1 });

        const epilogue = at('epilogue.narrated');
        expect(epilogue.epilogue).toEqual({ text: 'The lamp still burns.', source: 'template', epitaph: 'Pip, turn 2.' });
        expect(epilogue.pending).toBeNull();

        const sealed = at('campaign.sealed');
        expect(sealed.status).toBe('archived');
        expect(sealed.phase).toBe('sealed');
        expect(sealed.sealedAt).toBe(AT);
    });

    it('treats batch.end as a marker only', () => {
        const records = fullCampaignLog();
        const index = records.findIndex(record => record.type === 'batch.end');
        const before = reduceAll(records.slice(0, index));
        const after = reduceAll(records.slice(0, index + 1));
        const strip = value => Object.fromEntries(Object.entries(value).filter(([key]) => !['seq', 'headHash', 'eventCount'].includes(key)));
        const restBefore = strip(before);
        const restAfter = strip(after);
        expect(restAfter).toEqual(restBefore);
        expect(after.eventCount).toBe(before.eventCount + 1);
    });

    it('keeps only the most recent thirty turns in state', () => {
        const batches = [[['campaign.begun', { campaignId: CAMPAIGN_ID, state: initialState() }, 0]]];
        for (let turn = 1; turn <= 33; turn += 1) {
            batches.push([['turn.narrated', { turn, narration: `Turn ${turn}.`, source: 'template' }, turn]]);
        }
        const state = reduceAll(chain(batches));
        expect(state.turns).toHaveLength(30);
        expect(state.turns[0].n).toBe(4);
        expect(state.turns[29].n).toBe(33);
        expect(state.turn).toBe(34);
    });

    it('lists a clue once on the ruling card when a later stage reveals it again', () => {
        const records = chain([
            [['campaign.begun', { campaignId: CAMPAIGN_ID, state: initialState() }, 0]],
            [['choices.offered', { turn: 1, set: 0, source: 'template', choices: CHOICES }]],
            [
                ['choice.locked', { turn: 1, set: 0, choiceId: 't1s0c0' }],
                ['roll.resolved', { turn: 1, choiceId: 't1s0c0', slot: 'check', roll: 12, target: 55, outcome: 'SUCCESS', skill: 'notice' }],
                ['effects.applied', { stage: 'roll', effects: [{ type: 'fact.reveal', id: 'f1' }] }],
                ['effects.applied', { stage: 'outcome', effects: [{ type: 'fact.reveal', id: 'f1' }, { type: 'doom', value: 1 }] }],
                ['turn.narrated', { turn: 1, narration: 'The oil smells new.', source: 'template' }],
            ],
        ]);
        const state = reduceAll(records);
        const [turn] = state.turns;
        expect(turn.effects).toEqual([{ type: 'fact.reveal', id: 'f1' }, { type: 'doom', value: 1 }]);
        expect(state.revealedFacts.filter(id => id === 'f1')).toHaveLength(1);
        expect(effectLines(turn.effects)).toEqual(['A clue comes to light', 'Doom plus 1']);
    });

    it('folds the clues of one ruling into a single line', () => {
        const reveal = id => ({ type: 'fact.reveal', id });
        expect(effectLines([reveal('f1'), reveal('f1')])).toEqual(['A clue comes to light']);
        expect(effectLines([reveal('f1'), { type: 'doom', value: 1 }, reveal('f2')])).toEqual(['Two clues come to light', 'Doom plus 1']);
        expect(effectLines([reveal('f1'), reveal('f2'), reveal('f3')])).toEqual(['Several clues come to light']);
    });

    it('refuses effects outside the closed list while replaying', () => {
        const records = chain([
            [['campaign.begun', { campaignId: CAMPAIGN_ID, state: initialState() }, 0]],
            [['effects.applied', { stage: 'outcome', effects: [{ type: 'revive' }] }]],
        ]);
        expect(() => reduceAll(records)).toThrow(expect.objectContaining({ code: 'bad_effect' }));
    });
});

describe('Boxes & Kitties battle close snapshot', () => {
    it('shows the round the battle ended on, even when the battle had already moved on', () => {
        const { game, state } = newGame({ seedText: 'close-round', party: { companion: 'beau' } });
        const started = startBattle({ game, state }, 'quay-wreckers');
        const running = { ...started, battle: { ...started.battle, round: 5, lastReport: 'round 4 report' }, current: {} };
        const ended = reduce(running, {
            seq: running.seq + 1,
            type: 'battle.ended',
            turn: running.turn,
            data: { encounterId: 'quay-wreckers', name: 'The Wreckers', frame: 'fight', result: 'defeat', rounds: 4, turns: 2, loyalty: {}, downs: {}, holds: null, noCost: false },
        });
        expect(ended.battles.at(-1).rounds).toBe(4);
        expect(ended.current.battleClose.snapshot.round).toBe(4);

        const settled = reduce({ ...started, battle: { ...started.battle, round: 3, lastReport: 'round 3 report' }, current: {} }, {
            seq: started.seq + 1,
            type: 'battle.ended',
            turn: started.turn,
            data: { encounterId: 'quay-wreckers', name: 'The Wreckers', frame: 'fight', result: 'victory', rounds: 3, turns: 1, loyalty: {}, downs: {}, holds: null, noCost: false },
        });
        expect(settled.current.battleClose.snapshot.round).toBe(3);
    });
});

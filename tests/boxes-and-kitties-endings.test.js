import { afterAll, describe, expect, it } from '@jest/globals';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { clone } from '../src/boxes-and-kitties/rules/canonical.js';
import { buildCharacter } from '../src/boxes-and-kitties/rules/character.js';
import { OUTCOMES } from '../src/boxes-and-kitties/rules/outcome.js';
import { TIERS, TIER_ORDER } from '../src/boxes-and-kitties/rules/tables/v1.js';
import {
    GENERIC_ENDINGS,
    WIN_CLASSES,
    causeText,
    evaluateCondition,
    evaluateEnding,
    finaleClass,
    isPyrrhic,
    pickEnding,
} from '../src/boxes-and-kitties/rules/endings.js';
import * as tm from '../src/boxes-and-kitties/rules/turn-machine.js';
import { LANTERN_BELOW_WORLD } from '../src/boxes-and-kitties/content/the-lantern-below.js';
import { commitEvents, createCampaign, loadCampaign } from '../src/boxes-and-kitties/store/campaign-store.js';
import { featureRoot } from '../src/boxes-and-kitties/store/paths.js';
import { readRegister } from '../src/boxes-and-kitties/store/register.js';
import { campaignSeed } from '../src/boxes-and-kitties/store/secret.js';
import { buildChronicle, readArchive, sealCampaign, verifyArchive } from '../src/boxes-and-kitties/store/seal.js';
import { beginEvents, startEncounter } from '../src/boxes-and-kitties/rules/battle-flow.js';
import { buildBatch, genesisHash } from '../src/boxes-and-kitties/store/events.js';
import { reduceAll } from '../src/boxes-and-kitties/store/reducer.js';
import { createInitialState } from '../src/boxes-and-kitties/store/state.js';
import { rulesTerms } from '../src/boxes-and-kitties/rules/version.js';
import { battlePick, newGame, run, seedFrom } from './boxes-and-kitties-play-harness.js';

const temporary = [];
afterAll(() => {
    for (const dir of temporary) fs.rmSync(dir, { recursive: true, force: true });
});

function expectPlayError(work, status, code) {
    let caught = null;
    try {
        work();
    } catch (error) {
        caught = error;
    }
    expect(caught).not.toBeNull();
    expect({ status: caught.status, code: caught.code }).toEqual({ status, code });
}

function rig(state, effects) {
    const next = clone(state);
    for (const choice of next.choices.offered) {
        for (const key of Object.keys(choice.sealed)) choice.sealed[key] = clone(effects);
    }
    return next;
}

function chooseRigged(state, game, effects) {
    const rigged = rig(state, effects);
    return run(rigged, game, tm.choose, { seq: rigged.seq, choiceId: rigged.choices.offered[0].id });
}

const LETHAL = [{ type: 'health', value: -500, source: 'physical' }];

function baseState(mutate = () => {}) {
    const state = clone(newGame().state);
    mutate(state);
    return state;
}

describe('ending conditions', () => {
    const state = baseState(s => {
        s.flags.lamp_extinguished = true;
        s.npcs.ada.disposition = 1;
        s.sheet.scars.push({ group: 'combat', source: 'physical', turn: 1 });
    });

    it('reads flags, stats, NPCs and the logical forms', () => {
        expect(evaluateCondition({ flag: 'lamp_extinguished' }, state)).toBe(true);
        expect(evaluateCondition({ flag: 'journal_read' }, state)).toBe(false);
        expect(evaluateCondition({ stat: 'scars', op: '>=', value: 1 }, state)).toBe(true);
        expect(evaluateCondition({ stat: 'scars', op: '==', value: 2 }, state)).toBe(false);
        expect(evaluateCondition({ stat: 'turn', op: '<=', value: 1 }, state)).toBe(true);
        expect(evaluateCondition({ stat: 'act', op: '==', value: 1 }, state)).toBe(true);
        expect(evaluateCondition({ stat: 'health', op: '>=', value: 1 }, state)).toBe(true);
        expect(evaluateCondition({ npc: 'ada', alive: true }, state)).toBe(true);
        expect(evaluateCondition({ npc: 'ada', op: '>=', value: 1 }, state)).toBe(true);
        expect(evaluateCondition({ npc: 'nobody', alive: true }, state)).toBe(false);
        expect(evaluateCondition({ all: [{ flag: 'lamp_extinguished' }, { stat: 'scars', op: '>=', value: 1 }] }, state)).toBe(true);
        expect(evaluateCondition({ any: [{ flag: 'journal_read' }, { stat: 'doom', op: '>=', value: 0 }] }, state)).toBe(true);
        expect(evaluateCondition({ not: { flag: 'lamp_extinguished' } }, state)).toBe(false);
    });

    it('treats unknown shapes, stats and operators as false', () => {
        expect(evaluateCondition(null, state)).toBe(false);
        expect(evaluateCondition('lamp_extinguished', state)).toBe(false);
        expect(evaluateCondition({ stat: 'charm', op: '>=', value: 0 }, state)).toBe(false);
        expect(evaluateCondition({ stat: 'doom', op: '>', value: -1 }, state)).toBe(false);
        expect(evaluateCondition({ stat: 'doom', op: '>=', value: 'zero' }, state)).toBe(false);
        expect(evaluateCondition({ mystery: true }, state)).toBe(false);
    });
});

describe('branching endings', () => {
    it('picks the scenario endings of The Lantern Below', () => {
        const lit = baseState();
        expect(pickEnding(LANTERN_BELOW_WORLD, 'defeat', lit)).toMatchObject({ class: 'defeat', id: 'end-sea' });

        const out = baseState(s => {
            s.flags.lamp_extinguished = true;
        });
        expect(pickEnding(LANTERN_BELOW_WORLD, 'defeat', out)).toEqual({ class: 'defeat', id: 'defeat', title: GENERIC_ENDINGS.defeat });
        expect(pickEnding(LANTERN_BELOW_WORLD, 'pyrrhic', out).id).toBe('pyrrhic');

        out.sheet.scars.push({ group: 'social', source: 'nerve', turn: 1 });
        expect(pickEnding(LANTERN_BELOW_WORLD, 'pyrrhic', out)).toMatchObject({ id: 'end-keeper', title: 'The New Keeper' });

        out.flags.ada_trusts_you = true;
        expect(pickEnding(LANTERN_BELOW_WORLD, 'victory', out).id).toBe('end-dawn');
        out.flags.journal_read = true;
        expect(pickEnding(LANTERN_BELOW_WORLD, 'triumph', out).id).toBe('end-lamp');
    });

    it('prefers higher priority, then the lowest id, and falls back to a generic ending per class', () => {
        const world = clone(LANTERN_BELOW_WORLD);
        world.sealed.endings = [
            { id: 'end-b', class: 'victory', priority: 5, title: 'B' },
            { id: 'end-a', class: 'victory', priority: 5, title: 'A' },
            { id: 'end-c', class: 'victory', priority: 9, title: 'C', when: { flag: 'journal_read' } },
        ];
        const state = baseState();
        expect(pickEnding(world, 'victory', state).id).toBe('end-a');
        state.flags.journal_read = true;
        expect(pickEnding(world, 'victory', state).id).toBe('end-c');
        for (const cls of Object.keys(GENERIC_ENDINGS)) {
            expect(pickEnding(world, cls, state).class).toBe(cls);
        }
        expect(() => pickEnding(world, 'stalemate', state)).toThrow(RangeError);
        expect(WIN_CLASSES).toEqual(['triumph', 'victory', 'pyrrhic']);
    });
});

describe('finale and pyrrhic rules', () => {
    it('maps finale outcomes to classes', () => {
        const fresh = baseState();
        expect(finaleClass(OUTCOMES.CRITICAL_SUCCESS, fresh, LANTERN_BELOW_WORLD)).toBe('triumph');
        expect(finaleClass(OUTCOMES.SUCCESS, fresh, LANTERN_BELOW_WORLD)).toBe('victory');
        expect(finaleClass(OUTCOMES.PARTIAL_SUCCESS, fresh, LANTERN_BELOW_WORLD)).toBe('pyrrhic');
        expect(finaleClass(OUTCOMES.FAILURE, fresh, LANTERN_BELOW_WORLD)).toBe('defeat');
        expect(finaleClass(OUTCOMES.CRITICAL_FAILURE, fresh, LANTERN_BELOW_WORLD)).toBe('defeat');
    });

    it('turns a success pyrrhic on each cost', () => {
        expect(isPyrrhic(baseState(), LANTERN_BELOW_WORLD)).toBe(false);
        const scarred = baseState(s => {
            s.sheet.scars = [{ group: 'combat' }, { group: 'social' }];
        });
        expect(isPyrrhic(scarred, LANTERN_BELOW_WORLD)).toBe(true);
        const allyDead = baseState(s => {
            s.npcs.ada.alive = false;
        });
        expect(isPyrrhic(allyDead, LANTERN_BELOW_WORLD)).toBe(true);
        const lateDoom = baseState(s => {
            s.clocks.doom.now = Math.ceil(s.clocks.doom.max * 0.75);
        });
        expect(isPyrrhic(lateDoom, LANTERN_BELOW_WORLD)).toBe(true);
        const flagged = baseState(s => {
            s.flags.pyrrhic = true;
        });
        expect(isPyrrhic(flagged, LANTERN_BELOW_WORLD)).toBe(true);
        expect(finaleClass(OUTCOMES.SUCCESS, flagged, LANTERN_BELOW_WORLD)).toBe('pyrrhic');
    });
});

describe('ending triggers', () => {
    it('follows the trigger order: health, resolve, doom, forfeit, finale', () => {
        const everything = baseState(s => {
            s.sheet.health.now = 0;
            s.sheet.resolve.now = 0;
            s.clocks.doom.now = s.clocks.doom.max;
        });
        expect(evaluateEnding(everything, LANTERN_BELOW_WORLD, { forfeit: true }).class).toBe('death');
        everything.sheet.health.now = 5;
        expect(evaluateEnding(everything, LANTERN_BELOW_WORLD, { forfeit: true }).class).toBe('broken');
        everything.sheet.resolve.now = 5;
        expect(evaluateEnding(everything, LANTERN_BELOW_WORLD, { forfeit: true }).class).toBe('defeat');
        everything.clocks.doom.now = 0;
        expect(evaluateEnding(everything, LANTERN_BELOW_WORLD, { forfeit: true }).class).toBe('forfeit');
        expect(evaluateEnding(everything, LANTERN_BELOW_WORLD, { finale: { outcome: OUTCOMES.CRITICAL_SUCCESS } }).class).toBe('triumph');
        expect(evaluateEnding(everything, LANTERN_BELOW_WORLD, {})).toBeNull();
    });

    it('turns Health 0 into broken under gentle stakes', () => {
        const fallen = baseState(s => {
            s.sheet.health.now = 0;
        });
        expect(evaluateEnding(fallen, LANTERN_BELOW_WORLD, { signatureId: 'gentle-stakes' }).class).toBe('broken');
        expect(evaluateEnding(fallen, LANTERN_BELOW_WORLD, { signatureId: 'forbidden-knowledge' }).class).toBe('death');
    });

    it('writes the cause in plain words', () => {
        const state = baseState();
        expect(causeText('death', {
            state,
            world: LANTERN_BELOW_WORLD,
            source: 'physical',
            check: { skill: 'athletics', target: 22, outcome: OUTCOMES.CRITICAL_FAILURE },
        })).toBe('Killed by a hard blow in Saltmere Quay, turn 1, on a critical failure at Athletics 22');
        expect(causeText('broken', { state, world: LANTERN_BELOW_WORLD, source: 'nerve' })).toBe('Broken by terror in Saltmere Quay, turn 1');
        expect(causeText('defeat', { state, world: LANTERN_BELOW_WORLD })).toBe('The doom clock filled in Saltmere Quay, turn 1');
        expect(causeText('defeat', {
            state,
            world: LANTERN_BELOW_WORLD,
            check: { skill: 'lore', target: 31, outcome: OUTCOMES.FAILURE, finale: true },
        })).toBe('Lost the final stand in Saltmere Quay, turn 1, on a failure at Lore 31');
        expect(causeText('forfeit', { state, world: LANTERN_BELOW_WORLD })).toBe('Walked away on turn 1');
        expect(causeText('victory', { state, world: LANTERN_BELOW_WORLD })).toBe('Ended the story in Saltmere Quay, turn 1');
    });
});

describe('permadeath and Second Winds', () => {
    it.each(TIER_ORDER)('%s grants its Second Winds, then the next lethal hit is death', tierId => {
        const winds = TIERS[tierId].secondWinds;
        expect(winds).toBe({ housecat: 2, 'alley-cat': 1, feral: 0, ironcat: 0 }[tierId]);
        let { game, state } = newGame({ tierId });
        const maxHealth = state.sheet.health.max;
        for (let used = 0; used < winds; used++) {
            const hit = chooseRigged(state, game, LETHAL);
            expect(hit.events.map(e => e.type)).toContain('secondwind.spent');
            expect(hit.state.status).toBe('active');
            expect(hit.state.sheet.health.now).toBe(1);
            expect(hit.state.sheet.scars).toHaveLength(used + 1);
            expect(hit.state.sheet.scars[used].group).toBe('combat');
            expect(hit.state.sheet.health.max).toBe(maxHealth - 4 * (used + 1));
            expect(hit.state.sheet.secondWinds).toBe(winds - used - 1);
            state = run(hit.state, game, tm.turnJob).state;
        }
        const fatal = chooseRigged(state, game, LETHAL);
        expect(fatal.events.map(e => e.type)).not.toContain('secondwind.spent');
        expect(fatal.events.at(-1).type).toBe('ending.triggered');
        expect(fatal.state.status).toBe('ending');
        expect(fatal.state.ending).toMatchObject({ class: 'death', turn: winds + 1 });
        expect(fatal.state.ending.cause).toMatch(new RegExp(`^Killed by a hard blow in .+, turn ${winds + 1}`));
        expect(fatal.state.counters.secondWindsUsed).toBe(winds);

        const dead = fatal.state;
        expectPlayError(() => tm.reroll(dead, game, { seq: dead.seq }), 409, 'campaign_sealed');
        expectPlayError(() => tm.forfeit(dead, game, { seq: dead.seq, confirm: 'forfeit' }), 409, 'campaign_sealed');
        expectPlayError(() => tm.resume(dead, game, { seq: dead.seq }), 409, 'campaign_sealed');
        expectPlayError(() => tm.advance(dead, game, { seq: dead.seq, advanceId: 'hardy' }), 409, 'campaign_sealed');
        expectPlayError(() => tm.turnJob(dead, game), 409, 'wrong_phase');
        const other = dead.choices.offered.find(choice => choice.id !== dead.current.choiceId);
        if (other) expectPlayError(() => tm.choose(dead, game, { seq: dead.seq, choiceId: other.id }), 409, 'choice_locked');

        const epilogue = run(dead, game, tm.epilogueJob);
        expect(epilogue.state.epilogue.source).toBe('template');
        expect(epilogue.state.epilogue.text).toContain('They find your notes');
        expect(epilogue.state.turns.at(-1).n).toBe(winds + 1);
    });

    it('never offers a revive: no effect brings a dead character back', () => {
        const { game, state } = newGame({ tierId: 'feral' });
        const fatal = chooseRigged(state, game, [...LETHAL, { type: 'health', value: 50, source: 'rest' }]);
        expect(fatal.state.ending.class).toBe('death');
        expect(fatal.state.sheet.health.now).toBe(0);
        const applied = fatal.events.find(event => event.type === 'effects.applied').data.effects;
        expect(applied.some(effect => effect.type === 'health' && effect.value > 0)).toBe(false);
    });
});

describe('other ending classes through play', () => {
    it('ends broken when Resolve runs out', () => {
        const { game, state } = newGame({ tierId: 'housecat' });
        const hit = chooseRigged(state, game, [{ type: 'resolve', value: -100, source: 'nerve' }]);
        expect(hit.state.ending).toMatchObject({ class: 'broken', turn: 1 });
        expect(hit.state.ending.cause).toMatch(/^Broken by despair in Saltmere Quay, turn 1(, on a (critical )?failure at Survival \d+)?$/);
    });

    it('ends in defeat when the doom clock fills', () => {
        const { game, state } = newGame();
        const hit = chooseRigged(state, game, [{ type: 'doom', value: 50, source: 'time' }]);
        expect(hit.state.ending).toMatchObject({ class: 'defeat', id: 'end-sea', cause: 'The doom clock filled in Saltmere Quay, turn 1' });
    });

    it('Cosy Mystery cannot kill: Health 0 is a permanent broken ending', () => {
        const { game, state } = newGame({ tierId: 'feral', signatureId: 'gentle-stakes', genreId: 'cosy-mystery' });
        const hit = chooseRigged(state, game, LETHAL);
        expect(hit.state.status).toBe('ending');
        expect(hit.state.ending.class).toBe('broken');
        expectPlayError(() => tm.reroll(hit.state, game, { seq: hit.state.seq }), 409, 'campaign_sealed');
        const epilogue = run(hit.state, game, tm.epilogueJob).state;
        expect(epilogue.epilogue.text).not.toContain('They find your notes');
    });

    it('gentle stakes move physical harm onto Resolve when choices are sealed', () => {
        const { state } = newGame({ tierId: 'feral', signatureId: 'gentle-stakes', genreId: 'cosy-mystery' });
        const harmful = state.choices.offered.find(choice => choice.stakes.includes('harm'));
        expect(harmful).toBeDefined();
        const failure = harmful.sealed.failure;
        expect(failure.some(effect => effect.type === 'resolve' && effect.source === 'gentle-stakes')).toBe(true);
    });

    it('a crafted finale ends with the scenario ending of its class', () => {
        const { game, state } = newGame();
        const ready = clone(state);
        ready.flags.lamp_extinguished = true;
        ready.flags.journal_read = true;
        ready.flags.ada_trusts_you = true;
        const ending = evaluateEnding(ready, game.world, { finale: { outcome: OUTCOMES.CRITICAL_SUCCESS }, check: { skill: 'lore', target: 40, outcome: OUTCOMES.CRITICAL_SUCCESS } });
        expect(ending).toMatchObject({ class: 'triumph', id: 'end-lamp', turn: 1 });
        const victory = evaluateEnding(ready, game.world, { finale: { outcome: OUTCOMES.SUCCESS } });
        expect(victory).toMatchObject({ class: 'victory', id: 'end-dawn' });
    });
});

describe('sealed archive', () => {
    it('stores a death, narrates the epilogue and seals a verified archive', () => {
        const base = fs.mkdtempSync(path.join(os.tmpdir(), 'neconyan-bk-endings-'));
        temporary.push(base);
        const root = featureRoot(path.join(base, 'default-user'));
        const tierId = 'ironcat';
        const lengthId = 'standard';
        const sheet = buildCharacter({ name: 'Pip', archetype: 'scout' }, tierId);
        const initialState = createInitialState({ sheet, world: LANTERN_BELOW_WORLD, tierId, lengthId });
        const frozen = {
            ...rulesTerms(),
            tier: tierId,
            length: lengthId,
            genre: 'cosmic-horror',
            secondaryGenre: null,
            scenario: { id: 'the-lantern-below', source: 'bundled', hash: null },
            gm: { id: 'default-gm', kind: 'bundled', hash: null },
            limits: { rerollsPerTurn: 0, rerollsPerCampaign: 0, secondWinds: 0, turnCap: 30, speech: { maxChars: 280 } },
        };
        const at = '2026-12-09T10:00:00.000Z';
        const created = createCampaign(root, { title: 'The Lantern Below', frozen, world: LANTERN_BELOW_WORLD, initialState, at, shadowDir: null });
        const game = {
            campaignId: created.id,
            seed: campaignSeed(created.dir),
            tierId,
            lengthId,
            signatureId: 'forbidden-knowledge',
            genreId: 'cosmic-horror',
            world: LANTERN_BELOW_WORLD,
            at,
        };
        const commit = (state, events) => commitEvents(root, created.id, state, events, { at, shadowDir: null });

        let state = commit(created.state, tm.openingEvents(created.state, game));
        const quiet = rig(state, []);
        state = commit(state, tm.choose(quiet, game, { seq: state.seq, choiceId: quiet.choices.offered[0].id }).events);
        state = commit(state, tm.turnJob(state, game).events);
        const lethal = rig(state, LETHAL);
        state = commit(state, tm.choose(lethal, game, { seq: state.seq, choiceId: lethal.choices.offered[0].id }).events);
        expect(state.ending.class).toBe('death');
        state = commit(state, tm.epilogueJob(state, game).events);
        expect(loadCampaign(root, created.id).rebuilt).toBe(false);

        const sealed = sealCampaign(root, created.id, { at, shadowDir: null });
        expect(sealed.state.status).toBe('archived');
        expect(verifyArchive(root, created.id)).toEqual({ verified: true, status: 'verified', problems: [] });
        const { chronicle } = readArchive(root, created.id);
        expect(chronicle.ending).toMatchObject({ class: 'death', turn: 2 });
        expect(chronicle.turns.map(turn => turn.n)).toEqual([1, 2]);
        expect(chronicle.epilogue.text).toContain('They find your notes');
        expect(chronicle.summary.turns).toBe(2);
        expect(readRegister(root).campaigns[created.id]).toMatchObject({ status: 'archived', ending: { class: 'death' } });
        expect(() => loadCampaign(root, created.id)).toThrow(expect.objectContaining({ status: 404 }));
    });
});

describe('chronicle turn count', () => {
    function recordedGame() {
        const records = [];
        const game = {
            campaignId: 'abcdefghijklmnopqrst', seed: seedFrom('turn-count'), tierId: 'alley-cat', lengthId: 'standard',
            signatureId: 'none', genreId: 'cosmic-horror', world: LANTERN_BELOW_WORLD, at: '2026-12-09T10:00:00.000Z',
        };
        const commit = (state, events) => {
            const batch = buildBatch({ head: { seq: state?.seq ?? 0, hash: state?.headHash ?? genesisHash(game.campaignId) }, events, at: game.at });
            records.push(...batch.records);
            return reduceAll(batch.records, state);
        };
        const sheet = buildCharacter({ name: 'Pip', archetype: 'scout' }, game.tierId);
        const initial = createInitialState({ sheet, world: LANTERN_BELOW_WORLD, tierId: game.tierId, lengthId: game.lengthId });
        let state = commit(null, [{ type: 'campaign.begun', turn: 0, data: { campaignId: game.campaignId, state: initial } }]);
        state = commit(state, beginEvents(state, game, { companion: 'beau' }));
        state = commit(state, tm.openingEvents(state, game));
        return { game, records, commit, state };
    }

    const chronicleOf = (game, records) => buildChronicle({
        campaign: { id: game.campaignId, title: 'Turn count', frozen: {} },
        world: LANTERN_BELOW_WORLD,
        records,
        seedReveal: 'reveal',
    });

    it('counts every completed turn once, a whole battle as one turn and an inherited prefix once', () => {
        const { game, records, commit, state: opened } = recordedGame();
        let state = commit(opened, tm.choose(opened, game, { seq: opened.seq, choiceId: opened.choices.offered[0].id }).events);
        state = commit(state, tm.turnJob(state, game).events);
        state = commit(state, startEncounter(state, game, { id: 'x', kind: 'encounter', encounterId: 'quay-wreckers' }, { spoken: null, speechGuard: null }).events);
        let rounds = 0;
        while (state.mode === 'battle' && state.status === 'active') {
            expect(rounds++).toBeLessThan(30);
            state = commit(state, tm.choose(state, game, { seq: state.seq, ...battlePick(state) }).events);
            if (state.phase === 'narrating' && state.status === 'active') state = commit(state, tm.turnJob(state, game).events);
        }
        expect(rounds).toBeGreaterThan(1);
        expect(state.battles.at(-1).rounds).toBe(rounds);

        const chronicle = chronicleOf(game, records);
        const rolls = records.filter(record => record.type === 'roll.resolved').length;
        expect(chronicle.turns).toHaveLength(2);
        expect(rolls).toBeLessThan(chronicle.turns.length);
        expect(chronicle.summary.turns).toBe(chronicle.turns.length);

        const continued = clone(records);
        continued[0].data.prefixTurns = clone(chronicle.turns);
        continued[0].data.prefixResolvedTurns = 0;
        const next = chronicleOf(game, continued);
        expect(next.turns).toHaveLength(4);
        expect(next.summary.turns).toBe(4);
    });
});

import { describe, expect, it } from '@jest/globals';

import { MAX_REROLLS_PER_TURN } from '../src/boxes-and-kitties/rules/constants.js';
import { clone } from '../src/boxes-and-kitties/rules/canonical.js';
import { intentKey, validateChoiceSet } from '../src/boxes-and-kitties/rules/stakes.js';
import { TIERS, TIER_ORDER } from '../src/boxes-and-kitties/rules/tables/v1.js';
import * as tm from '../src/boxes-and-kitties/rules/turn-machine.js';
import { commit, newGame, run } from './boxes-and-kitties-play-harness.js';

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

// Sealed rows with no effects, so a turn passes without changing the sheet.
function calm(state) {
    const next = clone(state);
    for (const choice of next.choices.offered) {
        for (const key of Object.keys(choice.sealed)) choice.sealed[key] = [];
    }
    return next;
}

function quietTurn(state, game) {
    const ready = calm(state);
    const chosen = run(ready, game, tm.choose, { seq: ready.seq, choiceId: ready.choices.offered[0].id });
    return run(chosen.state, game, tm.turnJob).state;
}

function rerollOnce(state, game) {
    const spent = run(state, game, tm.reroll, { seq: state.seq });
    return run(spent.state, game, tm.rerollJob).state;
}

describe('one reroll per turn', () => {
    it('keeps the per-turn constant at one and no tier above it', () => {
        expect(MAX_REROLLS_PER_TURN).toBe(1);
        for (const tierId of TIER_ORDER) expect(TIERS[tierId].rerollsPerTurn).toBeLessThanOrEqual(MAX_REROLLS_PER_TURN);
    });

    it('burns the offered set, deals a fresh one and refuses a second reroll with reroll_spent', () => {
        const { game, state } = newGame();
        const burnedIds = state.choices.offered.map(choice => choice.id);
        const burnedIntents = state.choices.offered.map(intentKey);
        const spent = run(state, game, tm.reroll, { seq: state.seq });
        expect(spent.events.map(entry => entry.type)).toEqual(['choices.reroll-spent']);
        expect(spent.state).toMatchObject({ phase: 'rerolling', seq: state.seq + 1 });
        expect(spent.state.pending).toMatchObject({ kind: 'reroll', failures: 0 });
        expect(spent.state.choices.turnRerollsUsed).toBe(1);
        expect(spent.state.choices.campaignRerollsUsed).toBe(1);
        expect(spent.state.choices.burned).toEqual([{ set: 0, ids: burnedIds, intents: burnedIntents }]);

        const dealt = run(spent.state, game, tm.rerollJob);
        const fresh = dealt.state;
        expect(fresh.phase).toBe('awaiting-choice');
        expect(fresh.choices.set).toBe(1);
        expect(fresh.choices.offered.map(choice => choice.id).every(id => /^t1s1c\d$/.test(id))).toBe(true);
        expect(fresh.choices.offered.some(choice => burnedIntents.includes(intentKey(choice)))).toBe(false);
        expect(validateChoiceSet(fresh.choices.offered, { tierId: game.tierId, burned: state.choices.offered })).toEqual([]);
        expect(fresh.turnSets.map(entry => [entry.set, entry.burned])).toEqual([[0, true], [1, false]]);

        expectPlayError(() => tm.reroll(fresh, game, { seq: fresh.seq }), 409, 'reroll_spent');
        expectPlayError(() => tm.choose(fresh, game, { seq: fresh.seq, choiceId: burnedIds[0] }), 400, 'unknown_choice');
        const chosen = run(fresh, game, tm.choose, { seq: fresh.seq, choiceId: fresh.choices.offered[0].id });
        expect(chosen.ruling.choiceId).toBe(fresh.choices.offered[0].id);
    });

    it('treats a retried reroll request as the same request while the new set is being dealt', () => {
        const { game, state } = newGame();
        const spent = run(state, game, tm.reroll, { seq: state.seq });
        const retry = tm.reroll(spent.state, game, { seq: state.seq });
        expect(retry.duplicate).toBe(true);
        expect(retry.events).toEqual([]);
        expectPlayError(() => tm.reroll(spent.state, game, { seq: spent.state.seq }), 409, 'reroll_spent');
        expectPlayError(() => tm.choose(spent.state, game, { seq: spent.state.seq, choiceId: state.choices.offered[0].id }), 409, 'wrong_phase');
    });

    it('refuses a stale sequence number and a reroll while the turn is being narrated', () => {
        const { game, state } = newGame();
        expectPlayError(() => tm.reroll(state, game, { seq: state.seq - 1 }), 409, 'stale_seq');
        expectPlayError(() => tm.reroll(state, game, {}), 409, 'stale_seq');
        const chosen = run(state, game, tm.choose, { seq: state.seq, choiceId: state.choices.offered[0].id });
        expectPlayError(() => tm.reroll(chosen.state, game, { seq: chosen.state.seq }), 409, 'wrong_phase');
    });

    it('resets the per-turn reroll when the next turn deals its first set', () => {
        const { game, state } = newGame();
        const rerolled = rerollOnce(state, game);
        expect(rerolled.choices.turnRerollsUsed).toBe(1);
        const next = quietTurn(rerolled, game);
        expect(next.turn).toBe(2);
        expect(next.choices).toMatchObject({ set: 0, turnRerollsUsed: 0, campaignRerollsUsed: 1, burned: [] });
        const again = rerollOnce(next, game);
        expect(again.choices).toMatchObject({ set: 1, turnRerollsUsed: 1, campaignRerollsUsed: 2 });
        expect(again.counters.rerollsUsed).toBe(2);
    });

    it('choices.resealed never refunds a reroll', () => {
        const { game, state } = newGame();
        const rerolled = rerollOnce(state, game);
        const before = clone(rerolled.choices);
        const resealed = rerolled.choices.offered.map(choice => ({ id: choice.id, target: Math.min(95, choice.target + 10), chance: choice.chance, modifiers: [...choice.modifiers, { source: 'primed:whetstone', value: 10 }] }));
        const after = commit(rerolled, [{ type: 'choices.resealed', turn: rerolled.turn, data: { turn: rerolled.turn, set: rerolled.choices.set, choices: resealed } }], game);
        expect(after.choices).toMatchObject({ set: before.set, turnRerollsUsed: 1, campaignRerollsUsed: before.campaignRerollsUsed, burned: before.burned });
        expect(after.choices.offered.map(choice => choice.id)).toEqual(before.offered.map(choice => choice.id));
        expect(after.choices.offered.map(choice => choice.target)).toEqual(resealed.map(choice => choice.target));
        expect(after.turnSets.map(entry => [entry.set, entry.burned])).toEqual([[0, true], [1, false]]);
        expect(after.counters.rerollsUsed).toBe(rerolled.counters.rerollsUsed);
        expectPlayError(() => tm.reroll(after, game, { seq: after.seq }), 409, 'reroll_spent');
        const stale = commit(after, [{ type: 'choices.resealed', turn: after.turn, data: { turn: after.turn, set: 0, choices: rerolled.choices.offered } }], game);
        expect(stale.choices.offered.map(choice => choice.target)).toEqual(resealed.map(choice => choice.target));
    });
});

describe('tier-scaled rerolls', () => {
    it('lets Housecat and Alley Cat reroll every turn without a campaign budget', () => {
        for (const tierId of ['housecat', 'alley-cat']) {
            const { game, state: start } = newGame({ tierId });
            let state = start;
            for (let turn = 1; turn <= 10; turn += 1) {
                state = rerollOnce(state, game);
                expect(state.choices.campaignRerollsUsed).toBe(turn);
                state = quietTurn(state, game);
            }
            expect(state.status).toBe('active');
        }
    });

    it('gives Feral six rerolls over a standard campaign, then answers reroll_unavailable', () => {
        const { game, state: start } = newGame({ tierId: 'feral' });
        expect(TIERS.feral.rerollsPerCampaign.standard).toBe(6);
        let state = start;
        for (let turn = 1; turn <= 6; turn += 1) {
            state = quietTurn(rerollOnce(state, game), game);
        }
        expect(state.choices.campaignRerollsUsed).toBe(6);
        expect(state.choices.turnRerollsUsed).toBe(0);
        expectPlayError(() => tm.reroll(state, game, { seq: state.seq }), 409, 'reroll_unavailable');
    });

    it('scales the Feral budget with campaign length', () => {
        const { game, state } = newGame({ tierId: 'feral', lengthId: 'short' });
        let current = state;
        for (let turn = 1; turn <= 3; turn += 1) current = quietTurn(rerollOnce(current, game), game);
        expectPlayError(() => tm.reroll(current, game, { seq: current.seq }), 409, 'reroll_unavailable');
    });

    it('never lets Ironcat reroll', () => {
        const { game, state } = newGame({ tierId: 'ironcat' });
        expectPlayError(() => tm.reroll(state, game, { seq: state.seq }), 409, 'reroll_unavailable');
        expect(state.choices.turnRerollsUsed).toBe(0);
    });
});

describe('finale rerolls', () => {
    it('deals the two unseen finale choices first and keeps the set a finale', () => {
        const { game, state } = newGame();
        const ready = clone(state);
        ready.act = 3;
        ready.clocks.objective = { now: 4, max: 4 };
        ready.choices.offered = [];
        const finale = commit(ready, [tm.offerEvent(ready, game, 0)], game);
        const first = finale.choices.offered.map(choice => choice.affordance);
        const all = game.world.sealed.finale.map(entry => entry.id);
        const unseen = all.filter(id => !first.includes(id));
        expect(unseen).toHaveLength(2);

        const rerolled = rerollOnce(finale, game);
        expect(rerolled.choices.finale).toBe(true);
        expect(rerolled.choices.set).toBe(1);
        const second = rerolled.choices.offered.map(choice => choice.affordance);
        expect(second).toHaveLength(3);
        expect(second.slice(0, 2).sort()).toEqual([...unseen].sort());
        expect(rerolled.choices.offered.every(choice => choice.kind === 'finale')).toBe(true);
        expect(validateChoiceSet(rerolled.choices.offered, { tierId: game.tierId, finale: true })).toEqual([]);
        expectPlayError(() => tm.reroll(rerolled, game, { seq: rerolled.seq }), 409, 'reroll_spent');
    });
});

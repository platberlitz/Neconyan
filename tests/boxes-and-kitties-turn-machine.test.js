import { describe, expect, it } from '@jest/globals';

import { rollFor } from '../src/boxes-and-kitties/rules/dice.js';
import { LENGTHS, TIERS } from '../src/boxes-and-kitties/rules/tables/v1.js';
import { validateChoiceSet } from '../src/boxes-and-kitties/rules/stakes.js';
import * as tm from '../src/boxes-and-kitties/rules/turn-machine.js';
import { clone } from '../src/boxes-and-kitties/rules/canonical.js';
import { CAMPAIGN_ID, PLAYERS, commit, newGame, run } from './boxes-and-kitties-play-harness.js';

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

// Replaces every sealed row of every offered choice, so the roll no longer matters.
function rig(state, effects) {
    const next = clone(state);
    for (const choice of next.choices.offered) {
        for (const key of Object.keys(choice.sealed)) choice.sealed[key] = clone(effects);
    }
    return next;
}

function types(events) {
    return events.map(entry => entry.type);
}

function firstId(state) {
    return state.choices.offered[0].id;
}

// Plays one turn through the committed log: choose, then the turn job.
function playTurn(state, game, choiceId = firstId(state)) {
    const chosen = run(state, game, tm.choose, { seq: state.seq, choiceId });
    if (chosen.state.status !== 'active') return chosen.state;
    return run(chosen.state, game, tm.turnJob).state;
}

function completeAct(state, game) {
    const rigged = rig(state, [{ type: 'objective', value: 20 }]);
    const chosen = run(rigged, game, tm.choose, { seq: rigged.seq, choiceId: firstId(rigged) });
    expect(types(chosen.events)).toContain('act.completed');
    return run(chosen.state, game, tm.turnJob).state;
}

describe('opening', () => {
    it('opens on turn one with a valid template set', () => {
        const { game, state } = newGame();
        expect(state).toMatchObject({ seq: 2, status: 'active', phase: 'awaiting-choice', turn: 1, act: 1 });
        expect(state.opening.source).toBe('template');
        expect(state.opening.text).toContain('Saltmere');
        const offered = state.choices.offered;
        expect(offered.length).toBeGreaterThanOrEqual(3);
        expect(offered.length).toBeLessThanOrEqual(5);
        expect(offered.map(choice => choice.id)).toEqual(offered.map((_, index) => `t1s0c${index}`));
        expect(validateChoiceSet(offered, { tierId: game.tierId })).toEqual([]);
        expect(state.choices.source).toBe('template');
    });
});

describe('choose and narrate', () => {
    it('locks, rolls and narrates a turn', () => {
        const { game, state } = newGame();
        const choiceId = firstId(state);
        const chosen = run(state, game, tm.choose, { seq: state.seq, choiceId, say: '  Evening,   all.  ' });
        expect(types(chosen.events).slice(0, 2)).toEqual(['choice.locked', 'roll.resolved']);
        expect(types(chosen.events)).toContain('effects.applied');
        const roll = rollFor(game.seed, CAMPAIGN_ID, 1, 'check');
        expect(chosen.ruling).toMatchObject({ turn: 1, choiceId, roll, skill: state.choices.offered[0].skill });
        expect(chosen.ruling.line).toContain(`rolled ${roll} vs ${state.choices.offered[0].target}`);
        expect(chosen.state).toMatchObject({ seq: 3, phase: 'narrating', turn: 1 });
        expect(chosen.state.pending).toMatchObject({ kind: 'turn', failures: 0 });
        expect(chosen.state.current.spoken).toBe('Evening, all.');
        expect(chosen.state.current.speechGuard).toEqual({ status: 'code-only', flags: [] });

        const narrated = run(chosen.state, game, tm.turnJob);
        expect(types(narrated.events)[0]).toBe('turn.narrated');
        expect(types(narrated.events).at(-1)).toBe('choices.offered');
        expect(narrated.state).toMatchObject({ seq: 4, phase: 'awaiting-choice', turn: 2, current: null, pending: null });
        expect(narrated.state.turns).toHaveLength(1);
        expect(narrated.state.turns[0]).toMatchObject({ n: 1, chosen: choiceId, roll, narrationSource: 'template' });
        expect(narrated.state.turns[0].spoken).toBe('Evening, all.');
        // The table draws the line itself, so the narration never repeats it.
        expect(narrated.state.turns[0].narration).not.toContain('Evening, all.');
        expect(narrated.state.choices.offered[0].id).toBe('t2s0c0');
    });

    it('returns the saved ruling for a repeated choice and refuses a different one', () => {
        const { game, state } = newGame();
        const choiceId = firstId(state);
        const chosen = run(state, game, tm.choose, { seq: state.seq, choiceId });
        const again = tm.choose(chosen.state, game, { seq: state.seq, choiceId, say: 'A different line' });
        expect(again.duplicate).toBe(true);
        expect(again.events).toEqual([]);
        expect(again.ruling).toEqual(chosen.ruling);
        expectPlayError(() => tm.choose(chosen.state, game, { seq: chosen.state.seq, choiceId: state.choices.offered[1].id }), 409, 'choice_locked');
    });

    it('refuses stale sequence numbers, unknown choices and bad speech before anything is written', () => {
        const { game, state } = newGame();
        const choiceId = firstId(state);
        expectPlayError(() => tm.choose(state, game, { seq: state.seq - 1, choiceId }), 409, 'stale_seq');
        expectPlayError(() => tm.choose(state, game, { choiceId }), 409, 'stale_seq');
        expectPlayError(() => tm.choose(state, game, { seq: state.seq, choiceId: 't9s0c0' }), 400, 'unknown_choice');
        expectPlayError(() => tm.choose(state, game, { seq: state.seq, choiceId, say: 'x'.repeat(281) }), 400, 'say_too_long');
        expectPlayError(() => tm.choose(state, game, { seq: state.seq, choiceId, say: 'Hello <b>there</b>' }), 400, 'say_markup');
        expectPlayError(() => tm.choose(state, game, { seq: state.seq, choiceId, say: 42 }), 400, 'bad_say');
        expect(tm.choose(state, game, { seq: state.seq, choiceId, say: 'y'.repeat(280) }).after.current.spoken).toHaveLength(280);
    });

    it('refuses commands in the wrong phase', () => {
        const { game, state } = newGame();
        expectPlayError(() => tm.turnJob(state, game), 409, 'wrong_phase');
        expectPlayError(() => tm.rerollJob(state, game), 409, 'wrong_phase');
        expectPlayError(() => tm.advance(state, game, { seq: state.seq, advanceId: 'hardy' }), 409, 'wrong_phase');
        expectPlayError(() => tm.epilogueJob(state, game), 409, 'wrong_phase');
        expectPlayError(() => tm.resume(state, game, { seq: state.seq }), 409, 'not_paused');
        const chosen = run(state, game, tm.choose, { seq: state.seq, choiceId: firstId(state) }).state;
        expectPlayError(() => tm.reroll(chosen, game, { seq: chosen.seq }), 409, 'wrong_phase');
        expectPlayError(() => tm.forfeit(chosen, game, { seq: chosen.seq, confirm: 'forfeit' }), 409, 'wrong_phase');
        expectPlayError(() => tm.advance(chosen, game, { seq: chosen.seq, advanceId: 'hardy' }), 409, 'wrong_phase');
    });

    it('is deterministic: the same seed and picks give the same log', () => {
        const play = () => {
            let { game, state } = newGame({ seedText: 'determinism' });
            for (let turn = 0; turn < 6 && state.status === 'active'; turn++) state = playTurn(state, game);
            return state;
        };
        const a = play();
        const b = play();
        expect(a.headHash).toBe(b.headHash);
        expect(a).toEqual(b);
    });
});

describe('act boundaries and advances', () => {
    it('completes an act, waits for an advance and starts the next act', () => {
        const { game, state } = newGame();
        const waiting = completeAct(state, game);
        expect(waiting).toMatchObject({ phase: 'awaiting-advance', act: 1, turn: 2 });
        expect(waiting.advance.offers.map(offer => offer.id)).toEqual(['train-most', 'train-two', 'hardy']);
        expectPlayError(() => tm.choose(waiting, game, { seq: waiting.seq, choiceId: 't2s0c0' }), 409, 'wrong_phase');
        expectPlayError(() => tm.advance(waiting, game, { seq: waiting.seq, advanceId: 'fly' }), 400, 'unknown_offer');
        expectPlayError(() => tm.advance(waiting, game, { seq: waiting.seq, advanceId: 'hardy', rest: -1 }), 400, 'bad_rest');
        expectPlayError(() => tm.advance(waiting, game, { seq: waiting.seq, advanceId: 'hardy', rest: 1.5 }), 400, 'bad_rest');
        expectPlayError(() => tm.advance(waiting, game, { seq: waiting.seq - 1, advanceId: 'hardy' }), 409, 'stale_seq');

        const hurt = clone(waiting);
        hurt.sheet.health.now = 10;
        const supplies = hurt.sheet.supplies;
        const advanced = run(hurt, game, tm.advance, { seq: hurt.seq, advanceId: 'hardy', rest: 5 });
        expect(types(advanced.events)).toEqual(['effects.applied', 'advance.chosen', 'effects.applied', 'scene.updated', 'choices.offered']);
        const rested = Math.min(2, supplies);
        expect(advanced.state.sheet.supplies).toBe(supplies - rested);
        expect(advanced.state.sheet.health.max).toBe(waiting.sheet.health.max + 4);
        expect(advanced.state.sheet.health.now).toBe(10 + rested * TIERS[game.tierId].restHealthPerSupply + 8);
        expect(advanced.state).toMatchObject({ act: 2, phase: 'awaiting-choice', advance: null });
        expect(advanced.state.clocks.objective).toEqual({ now: 0, max: 5 });
        expect(advanced.state.clocks.extra.actTurns).toBe(0);
        expect(advanced.state.scene).toMatchObject({ location: 'tide-caves', act: 2, stage: 0 });
        expect(advanced.state.choices.offered[0].id).toBe('t2s0c0');
    });

    it('applies training advances and pays the marked penalty at the boundary', () => {
        const { game, state } = newGame();
        const waiting = clone(completeAct(state, game));
        waiting.sheet.statuses.push({ id: 'marked', since: 1 });
        const offer = waiting.advance.offers.find(entry => entry.id === 'train-two');
        const skills = Object.keys(offer.training);
        expect(skills).toHaveLength(2);
        const doom = waiting.clocks.doom.now;
        const advanced = run(waiting, game, tm.advance, { seq: waiting.seq, advanceId: 'train-two' }).state;
        for (const skill of skills) expect(advanced.sheet.skills[skill]).toBe(waiting.sheet.skills[skill] + offer.training[skill]);
        expect(advanced.clocks.doom.now).toBe(doom + 1);
        expect(advanced.sheet.statuses.map(status => status.id)).not.toContain('marked');
    });

    it('hides the Health advance even at an existing fight-free chapter break', () => {
        const { game, state } = newGame();
        const waiting = { ...completeAct(state, game), kamige: { systems: { fights: false } } };
        expect(waiting.advance.offers.some(offer => offer.id === 'hardy')).toBe(true);
        expectPlayError(() => tm.advance(waiting, game, { seq: waiting.seq, advanceId: 'hardy' }), 400, 'unknown_offer');
    });

    it('ends in defeat when the boundary penalty fills the doom clock', () => {
        const { game, state } = newGame();
        const waiting = clone(completeAct(state, game));
        waiting.sheet.statuses.push({ id: 'marked', since: 1 });
        waiting.clocks.doom.now = waiting.clocks.doom.max - 1;
        const advanced = run(waiting, game, tm.advance, { seq: waiting.seq, advanceId: 'hardy' });
        expect(types(advanced.events).at(-1)).toBe('ending.triggered');
        expect(advanced.state.status).toBe('ending');
        expect(advanced.state.ending.class).toBe('defeat');
    });
});

describe('job failures, pause and resume', () => {
    it('pauses after three failed attempts and resumes the same job', () => {
        const { game, state } = newGame();
        let current = run(state, game, tm.choose, { seq: state.seq, choiceId: firstId(state) }).state;
        current = run(current, game, tm.jobFailed, 'turn', 'provider_down').state;
        current = run(current, game, tm.jobFailed, 'turn', 'provider_down').state;
        expect(current).toMatchObject({ phase: 'narrating', pending: { failures: 2 } });
        const third = run(current, game, tm.jobFailed, 'turn', 'provider_down');
        expect(types(third.events)).toEqual(['job.failed', 'paused']);
        current = third.state;
        expect(current.phase).toBe('paused-error');
        expectPlayError(() => tm.turnJob(current, game), 409, 'wrong_phase');
        expectPlayError(() => tm.resume(current, game, { seq: current.seq + 1 }), 409, 'stale_seq');
        current = run(current, game, tm.resume, { seq: current.seq }).state;
        expect(current).toMatchObject({ phase: 'narrating', pending: { kind: 'turn', failures: 0, attempt: 2 } });
        current = run(current, game, tm.turnJob).state;
        expect(current).toMatchObject({ phase: 'awaiting-choice', turn: 2 });
    });

    it('lets a paused campaign be forfeited', () => {
        const { game, state } = newGame();
        let current = run(state, game, tm.choose, { seq: state.seq, choiceId: firstId(state) }).state;
        for (let i = 0; i < 3; i++) current = run(current, game, tm.jobFailed, 'turn').state;
        current = run(current, game, tm.forfeit, { seq: current.seq, confirm: 'forfeit' }).state;
        expect(current.ending.class).toBe('forfeit');
    });
});

describe('forfeit and the epilogue', () => {
    it('forfeits on confirmation, then refuses every move', () => {
        const { game, state } = newGame();
        expectPlayError(() => tm.forfeit(state, game, { seq: state.seq, confirm: 'yes' }), 400, 'bad_confirm');
        const ended = run(state, game, tm.forfeit, { seq: state.seq, confirm: 'forfeit' }).state;
        expect(ended).toMatchObject({ status: 'ending', phase: 'ending' });
        expect(ended.ending).toMatchObject({ class: 'forfeit', id: 'forfeit', turn: 1, cause: 'Walked away on turn 1' });
        expectPlayError(() => tm.choose(ended, game, { seq: ended.seq, choiceId: 't1s0c0' }), 409, 'campaign_sealed');
        expectPlayError(() => tm.reroll(ended, game, { seq: ended.seq }), 409, 'campaign_sealed');
        expectPlayError(() => tm.forfeit(ended, game, { seq: ended.seq, confirm: 'forfeit' }), 409, 'campaign_sealed');
        expectPlayError(() => tm.resume(ended, game, { seq: ended.seq }), 409, 'campaign_sealed');
        const epilogue = run(ended, game, tm.epilogueJob);
        expect(types(epilogue.events)).toEqual(['epilogue.narrated']);
        expect(epilogue.state.epilogue).toMatchObject({ source: 'template', epitaph: 'Pip, turn 1.' });
        expect(epilogue.state.epilogue.text).toContain('Walked Away');
        expect(tm.epilogueJob(epilogue.state, game).events).toEqual([]);
    });

    it('narrates the final turn before the epilogue when a choice ended the story', () => {
        const { game, state } = newGame({ tierId: 'ironcat' });
        const rigged = rig(state, [{ type: 'health', value: -200, source: 'physical' }]);
        const chosen = run(rigged, game, tm.choose, { seq: rigged.seq, choiceId: firstId(rigged) });
        expect(types(chosen.events).at(-1)).toBe('ending.triggered');
        const epilogue = run(chosen.state, game, tm.epilogueJob);
        expect(types(epilogue.events)).toEqual(['turn.narrated', 'epilogue.narrated']);
        expect(epilogue.state.turns).toHaveLength(1);
        expect(epilogue.state.turn).toBe(1);
        expect(epilogue.state.epilogue.text).toContain('They find your notes');
    });
});

describe('the finale', () => {
    it('offers the sealed finale when the last objective fills and resolves it to an ending', () => {
        const { game, state } = newGame();
        const ready = clone(state);
        ready.act = 3;
        ready.clocks.objective = { now: 4, max: 4 };
        ready.choices.offered = [];
        const finale = commit(ready, [tm.offerEvent(ready, game, 0)], game);
        expect(finale.choices.finale).toBe(true);
        expect(finale.choices.offered).toHaveLength(3);
        expect(finale.choices.offered.every(choice => choice.kind === 'finale')).toBe(true);
        expect(validateChoiceSet(finale.choices.offered, { tierId: game.tierId, finale: true })).toEqual([]);
        const chosen = run(finale, game, tm.choose, { seq: finale.seq, choiceId: firstId(finale) });
        const roll = rollFor(game.seed, CAMPAIGN_ID, finale.turn, 'finale');
        expect(chosen.ruling.roll).toBe(roll);
        expect(chosen.state.status).toBe('ending');
        expect(['triumph', 'victory', 'pyrrhic', 'defeat', 'death']).toContain(chosen.state.ending.class);
    });

    it('forces a harder finale once the turn cap is reached', () => {
        const { game, state } = newGame();
        const late = clone(state);
        const cap = LENGTHS[game.lengthId].turnCap;
        late.turn = cap + 1;
        const offer = tm.offerEvent(late, game, 0);
        expect(offer.data.finale).toBe(true);
        const calm = clone(late);
        calm.act = 3;
        calm.turn = 5;
        calm.clocks.objective = { now: 4, max: 4 };
        const normal = tm.offerEvent(calm, game, 0);
        const order = ['trivial', 'easy', 'standard', 'hard', 'severe', 'desperate'];
        expect(order.indexOf(offer.data.choices[0].band)).toBe(order.indexOf(normal.data.choices[0].band) + 2);
    });
});

describe('whole campaigns with zero model calls', () => {
    it.each(['housecat', 'alley-cat', 'feral', 'ironcat'])('plays %s to a sealed-ready ending through the committed log', tierId => {
        let { game, state } = newGame({ tierId, seedText: `whole-${tierId}` });
        const cap = LENGTHS[game.lengthId].turnCap;
        let commands = 0;
        while (state.status === 'active') {
            commands++;
            expect(commands).toBeLessThan(200);
            const seq = state.seq;
            if (state.phase === 'awaiting-choice') {
                state = run(state, game, tm.choose, { seq, choiceId: PLAYERS.greedy(state, game).choiceId }).state;
                if (state.status === 'active') state = run(state, game, tm.turnJob).state;
            } else {
                state = run(state, game, tm.advance, { seq, advanceId: 'hardy', rest: 2 }).state;
            }
            expect(state.seq).toBeGreaterThan(seq);
        }
        state = run(state, game, tm.epilogueJob).state;
        expect(state.status).toBe('ending');
        expect(state.epilogue.source).toBe('template');
        expect(state.turn).toBeLessThanOrEqual(cap + 1);
        expect(state.turns.at(-1).n).toBe(state.turn);
        expect(state.turns.every(turn => turn.narrationSource === 'template')).toBe(true);
    });
});

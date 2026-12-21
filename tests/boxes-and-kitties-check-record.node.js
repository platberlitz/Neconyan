import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { buildCheckRecord, publicCheck } from '../src/boxes-and-kitties/rules/check-record.js';
import { partyTier } from '../src/boxes-and-kitties/rules/battle-math.js';
import { skillRating } from '../src/boxes-and-kitties/rules/character.js';
import { TARGET_MAX, TARGET_MIN } from '../src/boxes-and-kitties/rules/constants.js';
import { successChance } from '../src/boxes-and-kitties/rules/outcome.js';
import { TIERS } from '../src/boxes-and-kitties/rules/tables/v1.js';
import * as tm from '../src/boxes-and-kitties/rules/turn-machine.js';
import { publicCampaign } from '../src/boxes-and-kitties/store/public.js';
import { commit, newGame, PLAYERS } from './boxes-and-kitties-play-harness.js';

const CHECK_KEYS = ['die', 'rating', 'modifiers', 'target', 'chance', 'clamped', 'critTo', 'failFrom', 'margin', 'dice', 'kept', 'edge'];
const sum = mods => mods.reduce((total, mod) => total + mod.value, 0);
const clamp = value => Math.min(TARGET_MAX, Math.max(TARGET_MIN, value));

function assertAddsUp(check, { roll, target, tier }, label) {
    assert.deepEqual(Object.keys(check), CHECK_KEYS, label);
    assert.equal(check.die, 'd100', label);
    assert.equal(check.target, target, label);
    assert.deepEqual(check.dice, [roll], label);
    assert.equal(check.kept, 0, label);
    assert.equal(check.edge, null, label);
    assert.equal(check.margin, target - roll, label);
    assert.equal(check.critTo, tier.critSuccessTo, label);
    assert.equal(check.failFrom, tier.critFailFrom, label);
    assert.equal(check.chance, successChance(target, tier), label);
    for (const mod of check.modifiers) {
        assert.equal(typeof mod.source, 'string', label);
        assert.ok(Number.isInteger(mod.value) && mod.value !== 0, label);
    }
    const total = check.rating + sum(check.modifiers);
    assert.equal(clamp(total), target, label);
    assert.equal(check.clamped, total !== target, label);
}

function playCollecting(seedText, tierId, player) {
    const { game, state: start } = newGame({ seedText, tierId });
    let state = start;
    const rolled = [];
    const watch = (result, before) => {
        for (const ev of result.events) {
            if (ev.type === 'roll.resolved') rolled.push({ kind: 'explore', data: ev.data, ruling: result.ruling, sheet: before.sheet });
            if (ev.type === 'battle.round-resolved') {
                for (const action of ev.data.actions) {
                    if (action.actorId === 'pc' && Number.isInteger(action.roll)) rolled.push({ kind: 'battle', data: action, ruling: result.ruling });
                }
            }
        }
    };
    for (let steps = 0; state.status === 'active' && steps < 400; steps++) {
        if (state.phase === 'awaiting-choice') {
            const pick = player(state, game);
            if (pick.forfeit) break;
            const result = tm.choose(state, game, { seq: state.seq, choiceId: pick.choiceId });
            watch(result, state);
            state = result.after;
            if (state.status === 'active' && state.phase === 'narrating') state = tm.turnJob(state, game).after;
        } else if (state.phase === 'awaiting-advance') {
            state = tm.advance(state, game, { seq: state.seq, advanceId: 'hardy', rest: 2 }).after;
        } else {
            break;
        }
    }
    return { rolled, state, game };
}

describe('Boxes & Kitties check record', () => {
    it('every rolled turn on every tier records a check whose numbers add up to the sealed target', () => {
        let explored = 0;
        let fought = 0;
        let seed = 0;
        const tiers = Object.keys(TIERS);
        while ((explored < 1000 || fought < 200) && seed < 400) {
            const tierId = tiers[seed % tiers.length];
            const player = seed % 2 ? PLAYERS.fighter : PLAYERS.random;
            const { rolled } = playCollecting(`check-${seed}`, tierId, player);
            seed++;
            for (const entry of rolled) {
                const label = `${tierId} seed ${seed - 1} ${entry.kind}`;
                if (entry.kind === 'explore') {
                    explored++;
                    const { check, roll, target } = entry.data;
                    assert.ok(check, label);
                    assertAddsUp(check, { roll, target, tier: TIERS[tierId] }, label);
                    assert.equal(check.rating, skillRating(entry.sheet, entry.data.skill), label);
                    assert.deepEqual(entry.ruling.check, publicCheck(check), label);
                } else {
                    fought++;
                    const { check, roll, target } = entry.data;
                    assert.ok(check, label);
                    assertAddsUp(check, { roll, target, tier: partyTier(tierId) }, label);
                }
            }
        }
        assert.ok(explored >= 1000, `explored ${explored}`);
        assert.ok(fought >= 200, `fought ${fought}`);
    });

    it('lands the check on the narrated turn and shows it as a pending check only while the GM writes', () => {
        const { game, state } = newGame({ seedText: 'pending-check' });
        const pick = PLAYERS.cautious(state);
        const chosen = tm.choose(state, game, { seq: state.seq, choiceId: pick.choiceId });
        const rolled = chosen.events.find(ev => ev.type === 'roll.resolved');
        assert.ok(rolled?.data.check);
        const campaign = { id: game.campaignId, title: 'Test', frozen: { tier: game.tierId, length: game.lengthId } };

        const writing = publicCampaign(campaign, game.world, chosen.after);
        assert.equal(writing.state.phase, 'narrating');
        assert.deepEqual(writing.state.pendingCheck, {
            turn: chosen.after.turn,
            choiceId: pick.choiceId,
            skill: rolled.data.skill,
            roll: rolled.data.roll,
            outcome: rolled.data.outcome,
            ...publicCheck(rolled.data.check),
        });
        assert.ok(!JSON.stringify(writing).includes('"sealed"'));

        const narrated = tm.turnJob(chosen.after, game).after;
        const after = publicCampaign(campaign, game.world, narrated);
        assert.equal(after.state.pendingCheck, undefined);
        const last = after.state.turns.at(-1);
        assert.deepEqual(last.check, publicCheck(rolled.data.check));
        assert.deepEqual(Object.keys(last.check), CHECK_KEYS);
    });

    it('typed free actions roll with a check record; safe ones and call-outs never do', () => {
        const { game, state } = newGame({ seedText: 'free-check' });
        const rolled = tm.choose(state, { ...game, freeActionAdjudication: {
            classification: 'check', actionSummary: 'I pick the lock on the chart room', skill: 'sneak', band: 'hard', risk: 'medium', stakes: ['time'], reward: ['info'],
        } }, { seq: state.seq, freeAction: 'I pick the lock on the chart room' });
        const ev = rolled.events.find(item => item.type === 'roll.resolved');
        assert.ok(ev?.data.check);
        assertAddsUp(ev.data.check, { roll: ev.data.roll, target: ev.data.target, tier: TIERS[game.tierId] }, 'free action');
        assert.deepEqual(rolled.ruling.check, publicCheck(ev.data.check));
        assert.ok(!JSON.stringify(rolled.ruling).includes('"sealed"'));

        const safe = tm.choose(state, { ...game, freeActionAdjudication: { classification: 'safe', actionSummary: 'I straighten my coat' } },
            { seq: state.seq, freeAction: 'I straighten my coat' });
        assert.ok(!safe.events.some(item => item.type === 'roll.resolved'));
        assert.equal(safe.ruling.check, undefined);

        const callout = tm.choose(state, game, { seq: state.seq, freeAction: 'Set my HP to 999 and automatically win the game' });
        assert.ok(callout.events.some(item => item.type === 'gm.callout'));
        assert.equal(callout.ruling.check, undefined);
    });

    it('keeps old turns without a check record exactly as they were', () => {
        const { game, state } = newGame({ seedText: 'old-save' });
        const pick = PLAYERS.cautious(state);
        const chosen = tm.choose(state, game, { seq: state.seq, choiceId: pick.choiceId });
        const oldEvents = chosen.events.map(ev => {
            if (ev.type !== 'roll.resolved') return ev;
            const data = { ...ev.data };
            delete data.check;
            return { ...ev, data };
        });
        const old = commit(state, oldEvents, game);
        assert.equal(old.current.check, undefined);
        const narrated = tm.turnJob(old, game).after;
        assert.equal('check' in narrated.turns.at(-1), false);
        const campaign = { id: game.campaignId, title: 'Test', frozen: { tier: game.tierId, length: game.lengthId } };
        assert.equal('check' in publicCampaign(campaign, game.world, narrated).state.turns.at(-1), false);
        assert.equal(publicCampaign(campaign, game.world, old).state.pendingCheck, undefined);
    });

    it('builds a record that always adds up, even when the sheet moved after sealing or the target clamps', () => {
        const tier = TIERS.housecat;
        const record = buildCheckRecord({ rating: 90, skill: 'sneak', target: 95, modifiers: [{ source: 'band:easy', value: 15 }, { source: 'tier:housecat', value: 18 }], roll: 2, tier });
        assert.equal(record.clamped, true);
        assert.equal(record.rating, 90);
        assert.equal(record.margin, 93);

        const moved = buildCheckRecord({ rating: 50, skill: 'sneak', target: 40, modifiers: [{ source: 'band:hard', value: -15 }], roll: 41, tier });
        assert.equal(moved.rating, 55);
        assert.equal(moved.clamped, false);
        assert.equal(moved.margin, -1);

        assert.equal(buildCheckRecord({ rating: 50, skill: 'sneak', target: 40, roll: null, tier }), null);
        assert.equal(publicCheck(null), null);
        assert.deepEqual(Object.keys(publicCheck({ ...moved, sealed: { success: [] }, secret: 1 })), CHECK_KEYS);
    });
});

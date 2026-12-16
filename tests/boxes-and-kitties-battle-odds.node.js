// Battle card odds against the roll: the chance a card shows must come from
// the same target the resolver rolls against, wrong-position penalty included.
import assert from 'node:assert/strict';
import test from 'node:test';

import { moveCheck, powerPositionModifier } from '../src/boxes-and-kitties/rules/battle-ai.js';
import { buildDeck, cardCheck } from '../src/boxes-and-kitties/rules/battle-deck.js';
import { clone } from '../src/boxes-and-kitties/rules/canonical.js';
import { WRONG_POSITION } from '../src/boxes-and-kitties/rules/tables/battle-v1.js';
import * as tm from '../src/boxes-and-kitties/rules/turn-machine.js';
import { newGame, startBattle } from './boxes-and-kitties-play-harness.js';

const CLOSE_ATTACK = Object.freeze({
    id: 'probe-thrust', name: 'Probe Thrust', kind: 'attack', skill: 'melee', band: 'solid',
    target: 'single', range: 'close', cost: 0, cooldown: 0, rider: null, drawback: 'recoil',
});

function fight(seedText = 'odds') {
    const { game, state } = newGame({ tierId: 'alley-cat', seedText, party: { companion: 'beau' } });
    return { game, state: startBattle({ game, state }, 'quay-wreckers') };
}

function deckFor(state, game) {
    return buildDeck(state.battle, { sheet: state.sheet, tierId: game.tierId, ctx: { seed: game.seed, campaignId: game.campaignId, turn: state.turn, set: 0 } });
}

test('a close-range attack power names the wrong-position penalty on its card', () => {
    const { game, state } = fight();
    assert.equal(state.battle.frame, 'fight');
    const battle = clone(state.battle);
    const sheet = clone(state.sheet);
    sheet.skills.melee = 40;
    const pc = battle.actors.pc;
    pc.powers = [CLOSE_ATTACK];
    const foe = Object.values(battle.actors).find(actor => actor.side === 'foe');
    const card = { type: 'power', powerId: CLOSE_ATTACK.id, skill: CLOSE_ATTACK.skill, targetId: foe.id, harmBand: 'solid' };

    pc.position = 'mid';
    const away = cardCheck({ battle, sheet, pc, tierId: game.tierId, card });
    assert.deepEqual(away.modifiers.find(entry => entry.source === 'position'), { source: 'position', value: WRONG_POSITION });

    pc.position = 'close';
    const near = cardCheck({ battle, sheet, pc, tierId: game.tierId, card });
    assert.equal(near.modifiers.some(entry => entry.source === 'position'), false);
    assert.equal(near.target - away.target, -WRONG_POSITION);
    assert.ok(away.chance < near.chance);
});

test('the rule is shared: powers only, attacks only, close range only, fights only', () => {
    const actor = { position: 'far' };
    assert.deepEqual(powerPositionModifier(actor, CLOSE_ATTACK, 'fight'), { source: 'position', value: WRONG_POSITION });
    assert.equal(powerPositionModifier({ position: 'close' }, CLOSE_ATTACK, 'fight'), null);
    assert.equal(powerPositionModifier(actor, CLOSE_ATTACK, 'chase'), null);
    assert.equal(powerPositionModifier(actor, { ...CLOSE_ATTACK, kind: 'control' }, 'fight'), null);
    assert.equal(powerPositionModifier(actor, { ...CLOSE_ATTACK, range: 'mid' }, 'fight'), null);
    assert.equal(powerPositionModifier(actor, null, 'fight'), null);
});

test('a party member weighs its close-range attack power with the same penalty', () => {
    const { game, state } = fight('odds-member');
    const battle = clone(state.battle);
    const member = Object.values(battle.actors).find(actor => actor.kind === 'member');
    assert.ok(member, 'the companion joins the fight');
    member.powers = [CLOSE_ATTACK];
    const foe = Object.values(battle.actors).find(actor => actor.side === 'foe');
    const move = { type: 'power', powerId: CLOSE_ATTACK.id, targetId: foe.id };
    member.position = 'close';
    const near = moveCheck(battle, member, move, game.tierId);
    member.position = 'far';
    const away = moveCheck(battle, member, move, game.tierId);
    assert.equal(near.target - away.target, -WRONG_POSITION);
});

test('every played card rolls against the target its card showed', () => {
    let checked = 0;
    let powers = 0;
    for (let seed = 0; seed < 24; seed++) {
        let { game, state } = fight(`odds-${seed}`);
        for (let round = 1; state.mode === 'battle' && state.status === 'active' && round <= 20; round++) {
            if (round % 2 === 1) {
                state = clone(state);
                state.battle.actors.pc.position = 'close';
                state.choices.offered = deckFor(state, game);
            }
            const offered = state.choices.offered;
            const cards = offered.filter(choice => choice.card?.type === 'power');
            const pick = cards[round % Math.max(1, cards.length)] || offered[round % offered.length];
            const result = tm.choose(state, game, { seq: state.seq, choiceId: pick.id });
            const rolled = JSON.stringify(result.events).match(/"actorId":"pc"[^{}]*?"target":(\d+)/);
            if (pick.target != null && rolled) {
                checked++;
                if (pick.card.type === 'power') powers++;
                assert.equal(Number(rolled[1]), pick.target, `seed ${seed} round ${round}: ${pick.text}`);
            }
            state = result.after;
            if (state.phase === 'narrating' && state.status === 'active') state = tm.turnJob(state, game).after;
        }
    }
    assert.ok(checked > 100, `checked ${checked} cards`);
    assert.ok(powers > 20, `checked ${powers} power cards`);
});

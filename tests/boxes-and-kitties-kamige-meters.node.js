// The meters of a kamige: one to four of them, their ranges, and how far one scene may move them.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { resolveEffects } from '../src/boxes-and-kitties/rules/effects.js';
import { actOnItem, resealOffered } from '../src/boxes-and-kitties/rules/items.js';
import { allowedMove, movedInScene } from '../src/boxes-and-kitties/rules/meters.js';
import { leadCards } from '../src/boxes-and-kitties/rules/puzzles.js';
import { signatureFor } from '../src/boxes-and-kitties/rules/signature.js';
import { stakeCost } from '../src/boxes-and-kitties/rules/stakes.js';
import { kamigeWorld, newKamige, toNextScene } from './boxes-and-kitties-kamige-fixture.js';

const HEART = { id: 'heart', name: 'Heart', icon: 'heart', role: 'closeness' };
const TRUST = { id: 'trust', name: 'Trust', icon: 'shield', role: 'safety' };
const RUMOUR = { id: 'rumour', name: 'Rumour', icon: 'eye' };
const DREAD = { id: 'dread', name: 'Dread', icon: 'moon' };

function game(meters) {
    const world = structuredClone(kamigeWorld('short'));
    world.sealed.kamige.meters = meters;
    return newKamige({ world });
}

/** Resolves effects as the table does, and keeps the state they leave. */
function move(play, effects, extra = {}) {
    const ctx = {
        seed: play.game.seed, campaignId: play.game.campaignId, turn: play.state.turn, world: play.game.world,
        tierId: play.game.tierId, noSecondWind: true, signature: signatureFor('none'), ...extra,
    };
    const resolved = resolveEffects(play.state, effects, ctx);
    play.state = resolved.state;
    return resolved.effects;
}

const add = (meter, amount, npc) => ({ type: 'meter.add', meter, amount, ...(npc ? { npc } : {}) });
const ada = play => play.state.kamige.bonds.ada.values;

describe('Kamige meters', () => {
    it('moves a person by two at most in a scene, each way and each meter for itself', () => {
        const play = game([HEART, TRUST]);
        assert.deepEqual(move(play, [add('heart', 2, 'ada'), add('heart', 1, 'ada')]), [add('heart', 2, 'ada')]);
        move(play, [add('trust', 2, 'ada'), add('heart', 2, 'martin')]);
        assert.deepEqual([ada(play).heart, ada(play).trust, play.state.kamige.bonds.martin.values.heart], [2, 2, 2]);
        move(play, [add('heart', -1, 'ada'), add('heart', -2, 'ada')]);
        assert.equal(ada(play).heart, 0, 'two down as well, and no more');
        assert.deepEqual(movedInScene(play.state.kamige, add('heart', 1, 'ada')), { up: 2, down: 2 });
    });

    it('cuts a move that would go over, and drops one with no room left', () => {
        const play = game([HEART]);
        move(play, [add('heart', 1, 'ada')]);
        assert.equal(allowedMove(play.state.kamige, add('heart', 2, 'ada')), 1);
        assert.deepEqual(move(play, [add('heart', 2, 'ada'), add('heart', 1, 'ada')]), [add('heart', 1, 'ada')]);
    });

    it('gives a story meter its own two points, and the next scene fresh ones', () => {
        const play = game([HEART, RUMOUR, DREAD]);
        move(play, [add('rumour', 2), add('rumour', 2), add('dread', 1)]);
        assert.deepEqual([play.state.kamige.story.rumour, play.state.kamige.story.dread], [2, 1]);
        play.state.kamige.moved = {};
        move(play, [add('rumour', 2)]);
        assert.equal(play.state.kamige.story.rumour, 4);
    });

    it('keeps every meter inside its range: none below nothing but Safety, down to minus five', () => {
        const play = game([HEART, TRUST, RUMOUR, DREAD]);
        for (let scene = 0; scene < 8; scene++) {
            play.state.kamige.moved = {};
            move(play, [add('heart', -2, 'ada'), add('trust', -2, 'ada'), add('rumour', 2), add('dread', -2)]);
        }
        assert.deepEqual([ada(play).heart ?? 0, ada(play).trust], [0, -5]);
        assert.deepEqual([play.state.kamige.story.rumour, play.state.kamige.story.dread ?? 0], [10, 0]);
    });

    it('starts again with every scene the player opens', () => {
        const play = game([HEART, TRUST, RUMOUR]);
        move(play, [add('heart', 2, 'ada')]);
        const first = play.state.kamige.scene.id;
        toNextScene(play);
        assert.notEqual(play.state.kamige.scene.id, first);
        assert.deepEqual(play.state.kamige.moved, {});
    });

    it('spreads the harm of failed checks over the scenes of a longer chapter, and leaves campaigns alone', () => {
        const { state, game: { world } } = game([HEART]);
        const harm = (lengthId, tierId, own = state) => -stakeCost('harm', { risk: 'high', stakes: ['harm'], reward: [] }, false, { state: own, world, tierId, lengthId })[0].value;
        assert.deepEqual(['short', 'standard', 'long', 'epic'].map(length => harm(length, 'alley-cat')), [9, 9, 7, 5]);
        assert.equal(harm('epic', 'alley-cat', { ...state, kamige: undefined }), 9);
        const tiers = ['housecat', 'alley-cat', 'feral', 'ironcat'].map(tier => harm('epic', tier));
        assert.deepEqual(tiers, [...tiers].sort((a, b) => a - b), 'a harder difficulty never hurts less');
    });

    it('keeps that smaller harm on the cards an item use seals again, and on a lead\'s own card', () => {
        const healthLost = card => card.sealed.failure.find(effect => effect.type === 'health').value;
        for (const [lengthId, lost] of [['standard', -9], ['long', -7], ['epic', -5]]) {
            const play = newKamige({ lengthId });
            const brew = { key: 'brew', name: 'Strong brew', tags: ['consumable'], uses: 1, consumable: 'boost-15' };
            play.state = play.step(play.state, [{ type: 'effects.applied', turn: play.state.turn, data: { stage: 'item', effects: [{ type: 'item.add', item: brew }] } }]);
            const risky = play.state.choices.offered.find(card => card.sealed && Number.isInteger(card.target));
            Object.assign(risky, { risk: 'high', stakes: ['harm'] });
            play.state = play.step(play.state, actOnItem(play.state, play.game, { requestId: 'brew', verb: 'use', itemKey: 'brew' }).events);
            play.state = play.step(play.state, [resealOffered(play.state, play.game)]);
            const sealed = play.state.choices.offered.find(card => card.id === risky.id);
            assert.ok(sealed.modifiers.some(entry => entry.source === 'primed:brew'));
            assert.equal(healthLost(sealed), lost, `${lengthId} card`);

            const at = structuredClone(play.state);
            const lead = at.adventure.puzzles['pz-1'];
            lead.status = 'open';
            Object.assign(lead.def.routes.skill, { risk: 'high', stakes: ['harm'] });
            at.scene.location = lead.def.routes.skill.site;
            assert.equal(healthLost(leadCards(at, play.game)[0]), lost, `${lengthId} lead`);
        }
    });
});

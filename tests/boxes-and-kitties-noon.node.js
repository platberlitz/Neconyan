import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { decisionsOf } from '../src/boxes-and-kitties/rules/routes.js';
import * as tm from '../src/boxes-and-kitties/rules/turn-machine.js';
import { bundledKamige } from '../src/boxes-and-kitties/scenarios.js';
import { newKamige, nextCard, playKamige, press } from './boxes-and-kitties-kamige-fixture.js';

const KRIS = 'mecha-kris';
const SORAIA = 'soraia-bento';
const KOVACS = 'dr-oren-kovacs';
const { world } = bundledKamige().entries['noon-at-midnight'];
const { kamige } = world.sealed;
const sceneOf = id => kamige.chart.scenes.find(scene => scene.id === id);

/** Hears every line and favours a particular companion and level of Heat. */
function reader(weights) {
    const worth = ({ decision: { scene, decision, option } }) => {
        const current = sceneOf(scene);
        const { effects = [], tags = [], npc } = decisionsOf(kamige, current)
            .find(entry => entry.id === decision).options.find(entry => entry.id === option);
        let score = 0;
        for (const effect of effects.filter(entry => entry.type === 'meter.add')) {
            score += (weights[effect.npc ?? 'heat'] ?? 0) * effect.amount;
        }
        for (const id of current.present) {
            const person = kamige.people[id];
            if (!person) continue;
            const liked = tags.filter(tag => person.likes.includes(tag)).length;
            const disliked = tags.filter(tag => person.dislikes.includes(tag)).length;
            score += (weights[id] ?? 0) * (liked - disliked);
        }
        return score + (npc && weights[npc] > 0 ? 0.5 : 0);
    };
    return (_cards, state) => nextCard(state, world, answers => answers.reduce((best, card) => (worth(card) > worth(best) ? card : best)));
}

function finish(weights, { lose = false, wearDown = false } = {}) {
    const play = newKamige({ world, lengthId: 'standard', tierId: 'housecat', seedText: 'worked' });
    const pick = reader(weights);
    if (!lose && !wearDown) return playKamige(play, pick, { solve: true });
    const inFinale = state => sceneOf(state.kamige.scene?.id)?.kind === 'finale' && state.phase === 'awaiting-choice';
    const atKip = state => state.kamige.testimony?.id === 'kip-on-the-catwalk';
    playKamige(play, pick, { solve: true, tell: false, until: wearDown ? atKip : inFinale });
    for (let n = 0; play.state.status === 'active'; n++) {
        assert.ok(n < (wearDown ? 600 : 40), 'the reader reaches an ending');
        const live = play.state.kamige.testimony;
        if (!live || play.state.choices.offered.some(card => card.kind === 'press')) {
            if (play.state.phase === 'awaiting-choice') press(play, pick([], play.state));
            else playKamige(play, pick, { tell: false, until: state => state.phase === 'awaiting-choice' });
            continue;
        }
        const record = kamige.testimonies.find(entry => entry.id === live.id);
        const open = record.contradictions.find((_entry, at) => !live.broken.includes(at));
        const wrong = play.state.revealedFacts.find(id => id !== open.evidence.fact);
        assert.ok(wrong, 'the reader has another known fact');
        const result = tm.present(play.state, play.game, { requestId: `wrong-${n}`, statement: open.statement, evidence: { fact: wrong } });
        play.state = play.step(play.state, result.events);
    }
    return playKamige(play, pick);
}

describe('Noon at Midnight', () => {
    const routes = [
        ['route-mecha-kris', { [KRIS]: 1, heat: 1.4 }, 'the-stall-goes-dark-mecha-kris', 'one-weather-penny', 'twelve-mouths'],
        ['soraia', { [SORAIA]: 1, heat: 1.4 }, 'the-stall-goes-dark-soraia', 'frost-on-the-shelf', 'uncatalogued'],
        ['kovacs', { [KOVACS]: 1, heat: 1.4 }, 'the-stall-goes-dark-kovacs', 'interest-tab', 'paid-in-full'],
        ['own', { [KRIS]: -1, [SORAIA]: -1, [KOVACS]: -1, heat: 3 }, 'the-stall-goes-dark', 'crate-fee', 'noon-at-midnight'],
    ];
    for (const [route, weights, hot, lost, clean] of routes) {
        it(`plays the two high Heat outcomes on ${route}`, () => {
            const wonGame = finish(weights);
            const lostGame = finish(weights, { lose: true });
            for (const [play, expected] of [[wonGame, hot], [lostGame, lost]]) {
                assert.equal(play.state.kamige.route, route);
                assert.ok(play.state.kamige.story.heat >= 7);
                assert.equal(play.log.find(event => event.type === 'ending.triggered')?.data.id, expected);
                assert.ok(play.log.some(event => event.type === 'turn.narrated' && event.data.source === 'script'));
                assert.ok(play.log.some(event => event.type === 'epilogue.narrated'));
            }
            assert.equal(wonGame.log.find(event => event.type === 'ending.triggered').data.title, 'The Stall Goes Dark');
            assert.equal(wonGame.log.filter(event => event.type === 'testimony.ended').at(-1).data.reason, 'solved');
            assert.equal(lostGame.log.filter(event => event.type === 'testimony.ended').at(-1).data.reason, 'failed');
        });

        it(`reaches the quieter ending on ${route}`, () => {
            const play = finish({ ...weights, heat: -0.4 });
            assert.equal(play.state.kamige.route, route);
            assert.ok(play.state.kamige.story.heat < 7);
            assert.equal(play.log.find(event => event.type === 'ending.triggered')?.data.id, clean);
        });
    }

    it('can use up all its Resolve before any route ends', () => {
        const play = finish({ [KRIS]: 1, heat: -0.4 }, { wearDown: true });
        const ending = play.log.find(event => event.type === 'ending.triggered')?.data;
        assert.equal(ending?.id, 'early-resolve');
        assert.equal(ending.title, 'Nothing Left to Give');
        assert.equal(play.state.sheet.resolve.now, 0);
    });

    it('writes one guest into the opening and remembers four records of the same ending', () => {
        const solo = newKamige({ world, lengthId: 'standard' });
        const guests = newKamige({ world, lengthId: 'standard', guest: 'Rowan Kite' });
        assert.doesNotMatch(solo.state.opening.text, /Rowan Kite/);
        assert.match(guests.state.opening.text, /Rowan Kite has the next stool along/);
        assert.equal(guests.state.kamige.guest, 'Rowan Kite');
        assert.doesNotMatch(solo.state.opening.text, /Berta calls you by the wrong name|bucket under the counter/);
        for (const [, , hot] of routes) {
            const carried = { telling: 2, endings: [hot], routes: [], scenes: [], facts: [] };
            const again = newKamige({ world, lengthId: 'standard', carried });
            assert.match(again.state.opening.text, /Berta calls you by the wrong name/);
            assert.match(again.state.opening.text, /bucket under the counter/);
        }
    });
});

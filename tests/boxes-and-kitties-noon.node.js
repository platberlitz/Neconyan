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

// These two cool routes depend on explicit answers as well as the bond.
const QUIET_ANSWERS = {
    soraia: {
        'noon-company': 'soraia', 'eyes-up': 'soraia',
        'clamp-on-the-plate': 'lie', 'what-you-promise': 'nobody',
        'ten-minutes': 'soraia', 'twelve-chits-upfront': 'gloves', 'box-on-the-shelf': 'soraia',
        'bench-hour': 'soraia', 'knee-first': 'coat', 'four-minutes-over': 'soraia',
        'curfew-hour': 'soraia', 'before-you-ask': 'wait', 'four-chits': 'pay',
        'sweeping-hour': 'soraia', 'who-walks': 'soraia',
        'late-wave': 'wave', 'not-supposed-to': 'safe', 'spare-gloves': 'soraia',
        'twelfth-hat': 'gentle', 'who-says-it': 'with-you', 'half-past-four': 'soraia',
    },
    kovacs: {
        'noon-company': 'kris', 'eyes-up': 'stool',
        'clamp-on-the-plate': 'lie', 'what-you-promise': 'nobody',
        'ten-minutes': 'lap', 'twelve-chits-upfront': 'pay', 'box-on-the-shelf': 'say',
        'bench-hour': 'kovacs', 'knee-first': 'lamp', 'four-minutes-over': 'kovacs',
        'curfew-hour': 'kovacs', 'before-you-ask': 'wait', 'four-chits': 'pay',
        'sweeping-hour': 'kovacs', 'who-walks': 'kovacs',
        'stand-where-he-says': 'wash', 'the-same-sign': 'nothing', 'decided-not-to-ask': 'humble',
        'only-lock': 'cost', 'an-hour-of-his': 'kovacs', 'two-on-the-step': 'patient', 'speak-or-not': 'speak',
    },
};

/** Hears every line and favours a particular companion and level of Heat. */
function reader(weights, chosen) {
    if (chosen) {
        return (_cards, state) => nextCard(state, world, answers => {
            const { decision } = answers[0].decision;
            const card = answers.find(({ decision: answer }) => answer.option === chosen[decision]);
            assert.ok(card, `expected answer ${chosen[decision]} for ${decision}`);
            return card;
        });
    }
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

function finish(weights, { lose = false, wearDown = false, chosen } = {}) {
    const play = newKamige({ world, lengthId: 'standard', tierId: 'housecat', seedText: 'worked' });
    const pick = reader(weights, chosen);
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
            const play = finish({ ...weights, heat: -0.4 }, { chosen: QUIET_ANSWERS[route] });
            assert.equal(play.state.kamige.route, route);
            assert.equal(play.log.find(event => event.type === 'ending.triggered')?.data.id, clean);
            assert.equal(play.log.filter(event => event.type === 'testimony.ended').at(-1).data.reason, 'solved');
            const heat = play.state.kamige.story.heat ?? 0;
            assert.ok(heat < 7, `${route} finished with ${heat} Heat`);
            if (QUIET_ANSWERS[route]) assert.equal(heat, 0);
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

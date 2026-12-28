// What moves a bond, and what follows from it: the stage word one rung a scene,
// the drift, the attitude, likes and dislikes found by play, and being left alone.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { attitudeOf, driftOf, isComplicated, stageStep } from '../src/boxes-and-kitties/rules/bonds.js';
import { resolveEffects } from '../src/boxes-and-kitties/rules/effects.js';
import { bondStage } from '../src/boxes-and-kitties/rules/kamige-conditions.js';
import { signatureFor } from '../src/boxes-and-kitties/rules/signature.js';
import { KAMIGE_TABLES } from '../src/boxes-and-kitties/rules/tables/kamige-v1.js';
import * as tm from '../src/boxes-and-kitties/rules/turn-machine.js';
import { kamigeWorld, newKamige, nextChapter, press, toNextScene } from './boxes-and-kitties-kamige-fixture.js';

const HEART = { id: 'heart', name: 'Heart', icon: 'heart', role: 'closeness' };
const TRUST = { id: 'trust', name: 'Trust', icon: 'shield', role: 'safety' };

function game({ tierId, edit = () => {} } = {}) {
    const world = structuredClone(kamigeWorld('short'));
    edit(world.sealed.kamige, world);
    return newKamige({ world, ...(tierId ? { tierId } : {}) });
}

function resolve(play, effects, extra = {}) {
    const resolved = resolveEffects(play.state, effects, {
        seed: play.game.seed, campaignId: play.game.campaignId, turn: play.state.turn, world: play.game.world,
        tierId: play.game.tierId, noSecondWind: true, signature: signatureFor('none'), ...extra,
    });
    play.state = resolved.state;
    return resolved.effects;
}

const ada = play => play.state.kamige.bonds.ada;
const regard = (value, source) => ({ type: 'npc.disposition', npc: 'ada', value, ...(source ? { source } : {}) });

describe('Kamige bonds', () => {
    it('names every stage of the table from the figures, warm and cold', () => {
        for (const stage of KAMIGE_TABLES.stages) {
            const heart = Math.max(stage.closeness ?? 0, Math.min(10, stage.from - (stage.safety ?? 0)));
            assert.equal(bondStage({ heart, trust: Math.max(stage.safety ?? 0, stage.from - heart) }, [HEART, TRUST]), stage.id);
        }
        KAMIGE_TABLES.coldStages.forEach((stage, index) => assert.equal(bondStage({ heart: 9, trust: -1 - index }, [HEART, TRUST]), stage.id));
        assert.equal(bondStage({ rumour: 4 }, [{ id: 'rumour', name: 'Rumour', icon: 'eye' }]), null, 'no closeness and no safety, so no word');
    });

    it('gives the attitude the rest of the game reads', () => {
        const words = ['nemesis', 'hostile', 'wary', 'stranger', 'familiar', 'friendly', 'close', 'confidant', 'devoted'];
        assert.deepEqual(words.map(attitudeOf), [-2, -2, -1, 0, 0, 1, 1, 2, 2]);
    });

    it('moves the word one rung a scene, however far the figures went', () => {
        const kamige = { meters: [HEART, TRUST], bonds: { ada: { values: { heart: 8, trust: 5 }, stage: 'stranger' } } };
        assert.deepEqual(stageStep(kamige, 'ada'), { npc: 'ada', from: 'stranger', to: 'noticed' });
        kamige.bonds.ada.stage = 'close';
        assert.equal(stageStep(kamige, 'ada'), null);
        kamige.bonds.ada.values = { heart: 0, trust: -3 };
        assert.equal(stageStep(kamige, 'ada').to, 'friendly', 'and one rung down');
    });

    it('keeps the top word back until half the story is over', () => {
        const kamige = { meters: [HEART], past: Array(12).fill('scene'), bonds: { ada: { values: { heart: 10 }, stage: 'intimate' } } };
        assert.equal(stageStep(kamige, 'ada', 'epic'), null);
        kamige.past.push('scene');
        assert.equal(stageStep(kamige, 'ada', 'epic').to, 'devoted');
    });

    it('changes the word when a scene closes, and tells which scene did it', () => {
        const play = game();
        const { id } = play.state.kamige.scene;
        toNextScene(play, answers => answers.find(card => card.decision.option === 'warm') ?? answers[0]);
        const steps = play.log.filter(entry => entry.type === 'bond.stage');
        assert.deepEqual(steps.map(entry => entry.data), [{ npc: 'ada', from: 'stranger', to: 'noticed', scene: id }]);
        assert.deepEqual(ada(play).last, { scene: id, from: 'stranger', to: 'noticed' });
        assert.ok(ada(play).history.at(-1) > 0);
    });

    it('reads the drift from the last three scenes', () => {
        assert.deepEqual([[1], [1, 0], [0, 0, 0], [2, -1, 1], [1, 1, -2], [0, 0, -1], []].map(driftOf),
            ['warming', 'holding', 'settled', 'churning', 'falling-out', 'cooling', 'holding']);
    });

    it('calls a bond complicated when the two meters stand five apart', () => {
        const of = values => isComplicated({ meters: [HEART, TRUST], bonds: { ada: { values } } }, 'ada');
        assert.deepEqual([of({ heart: 6, trust: 1 }), of({ heart: 5, trust: 1 }), of({ heart: 1, trust: -4 })], [true, false, true]);
    });

    it('turns a gift, help and a failure into meters, and leaves the attitude to the word', () => {
        const play = game();
        const before = play.state.npcs.ada.disposition;
        assert.deepEqual(resolve(play, [regard(1, 'gift')]), [{ type: 'meter.add', meter: 'heart', npc: 'ada', amount: 1 }]);
        assert.deepEqual(resolve(play, [regard(1)]), [{ type: 'meter.add', meter: 'trust', npc: 'ada', amount: 1 }]);
        assert.deepEqual(resolve(play, [regard(-2)]), [{ type: 'meter.add', meter: 'trust', npc: 'ada', amount: -2 }]);
        assert.equal(play.state.npcs.ada.disposition, before);
    });

    it('moves nothing for a typed action, and keeps the ordinary attitude for everybody else', () => {
        const play = game();
        assert.deepEqual(resolve(play, [regard(-1)], { typed: true }), []);
        const other = Object.keys(play.state.npcs).find(npc => !play.state.kamige.bonded.includes(npc));
        assert.deepEqual(resolve(play, [{ ...regard(1), npc: other }]), [{ ...regard(1), npc: other }]);
    });

    it('finds out what somebody likes from the answers that show it', () => {
        const tagged = (likes, dislikes) => game({ edit: kamige => {
            kamige.people = { ada: { likes, dislikes } };
            kamige.chart.scenes[0].decisions[0].options.forEach(option => { option.effects = []; option.tags = ['honest', 'blunt']; });
        } });
        const liked = tagged(['honest'], ['formal']);
        toNextScene(liked);
        assert.deepEqual([ada(liked).values.heart, ada(liked).known], [1, { likes: ['honest'], dislikes: [] }]);
        const mixed = tagged(['honest'], ['blunt']);
        toNextScene(mixed);
        assert.deepEqual(ada(mixed).known, { likes: ['honest'], dislikes: ['blunt'] });
        assert.equal(ada(mixed).values.heart, 0);
    });

    it('only points to a line whose approach somebody would like', () => {
        const play = game({ edit: kamige => {
            kamige.people = { ada: { likes: ['patient'], dislikes: [] } };
            const line = kamige.talks[kamige.chart.scenes[0].id].find(entry => entry.id.endsWith('-may'));
            line.effects = [];
            line.tags = ['patient'];
        } });
        press(play, play.state.choices.talks[0]);
        const result = tm.choose(play.state, play.game, { seq: play.state.seq, say: 'Tell them a small thing in c1s1' });
        assert.ok(result.dialogue.pointed.choiceId);
        if (result.events.length) play.state = play.step(play.state, result.events);
        assert.equal(ada(play).values.heart ?? 0, 0);
        press(play, play.state.choices.offered.find(card => card.id === result.dialogue.pointed.choiceId));
        assert.equal(ada(play).values.heart, 1);
    });

    it('gives nothing away for a typed line when the meter has no room left to move', () => {
        const full = { likes: play => { ada(play).values.heart = 10; }, dislikes: play => { ada(play).values.heart = 0; } };
        const spent = play => { play.state.kamige.moved = { 'ada:heart': [2, 2] }; };
        for (const [taste, limit] of [['likes', full.likes], ['likes', spent], ['dislikes', full.dislikes], ['dislikes', spent]]) {
            const play = game({ edit: kamige => {
                kamige.people = { ada: { likes: [], dislikes: [], [taste]: ['patient'] } };
                const line = kamige.talks[kamige.chart.scenes[0].id].find(entry => entry.id.endsWith('-may'));
                line.effects = [];
                line.tags = ['patient'];
            } });
            press(play, play.state.choices.talks[0]);
            limit(play);
            const typed = tm.choose(play.state, play.game, { seq: play.state.seq, say: 'Tell them a small thing in c1s1' });
            assert.ok(typed.dialogue.pointed?.choiceId, taste);
            assert.deepEqual(typed.after.kamige.bonds.ada.known ?? { likes: [], dislikes: [] }, { likes: [], dislikes: [] });
            if (typed.events.length) play.state = play.step(play.state, typed.events);
            press(play, play.state.choices.offered.find(card => card.id === typed.dialogue.pointed.choiceId));
            assert.deepEqual(ada(play).known[taste], ['patient'], 'pressing it still tells');
        }
    });

    it('gives nothing away for a typed line in a story where no meter says how close somebody is', () => {
        const play = game({ edit: kamige => {
            kamige.meters = [{ id: 'rumour', name: 'Rumour', icon: 'eye' }];
            kamige.people = { ada: { likes: ['patient'], dislikes: [] } };
            kamige.chart.scenes.flatMap(scene => scene.decisions).forEach(decision => decision.options.forEach(option => { option.effects = []; }));
            Object.values(kamige.talks).flat().forEach(line => { line.effects = line.effects.filter(effect => effect.type !== 'meter.add'); });
            kamige.talks[kamige.chart.scenes[0].id].find(entry => entry.id.endsWith('-may')).tags = ['patient'];
        } });
        press(play, play.state.choices.talks[0]);
        const typed = tm.choose(play.state, play.game, { seq: play.state.seq, say: 'Tell them a small thing in c1s1' });
        assert.ok(typed.dialogue.pointed?.choiceId);
        assert.ok(!typed.events.some(entry => entry.type === 'effects.applied'));
    });

    it('minds a whole chapter without a word only from Familiar up, and only on the two harder difficulties', () => {
        const heart = (tierId, stage, spoken) => {
            const play = game({ tierId });
            while (play.state.phase !== 'awaiting-advance') toNextScene(play);
            Object.assign(ada(play), { stage, spoken, values: { heart: 5, trust: 1 } });
            play.state.kamige.moved = {};
            nextChapter(play);
            return ada(play).values.heart;
        };
        assert.equal(heart('feral', 'familiar', 0), 4);
        assert.equal(heart('ironcat', 'close', 0), 4);
        assert.equal(heart('feral', 'familiar', 1), 5, 'they talked');
        assert.equal(heart('feral', 'acquaintance', 0), 5);
        assert.equal(heart('alley-cat', 'familiar', 0), 5);
    });

    it('starts from the figures the story gives a person', () => {
        const play = game({ edit: kamige => { kamige.people = { ada: { start: { heart: 2, trust: 3 } } }; } });
        assert.deepEqual([ada(play).values, ada(play).stage], [{ heart: 2, trust: 3 }, 'familiar']);
        assert.equal(play.state.kamige.bonds.martin.stage, 'stranger');
    });
});

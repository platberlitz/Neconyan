import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import * as tm from '../src/boxes-and-kitties/rules/turn-machine.js';
import { resolveEffects } from '../src/boxes-and-kitties/rules/effects.js';
import { actOnItem } from '../src/boxes-and-kitties/rules/items.js';
import { signatureFor } from '../src/boxes-and-kitties/rules/signature.js';
import { finaleDue } from '../src/boxes-and-kitties/rules/arc.js';
import { softScenePatch, validateSoftDiff } from '../src/boxes-and-kitties/soft-state.js';
import { narrateJobEvents } from '../src/boxes-and-kitties/turn-job.js';
import { commit } from './boxes-and-kitties-play-harness.js';
import { cardsOf, kamigeWorld, newKamige, playKamige, press, SCENES_PER_CHAPTER } from './boxes-and-kitties-kamige-fixture.js';

const kinds = state => cardsOf(state).map(card => card.kind);
const inTalk = state => Boolean(state.adventure.talk);
const lineCard = (state, id) => state.choices.offered.find(card => card.line?.topic === `line-${id}`);
const topicCards = state => state.choices.offered.filter(card => card.line);

/** Talks through the open scene's needed line, then leaves the talk if it is still open. */
function hearScene(play) {
    const { id } = play.state.kamige.scene;
    press(play, play.state.choices.talks[0]);
    press(play, lineCard(play.state, `${id}-must`));
    if (inTalk(play.state)) press(play, play.state.choices.offered.at(-1));
}

/** Presses the straight way through: talk, the needed line, a named answer, go on. */
const straight = option => (cards, state) => {
    if (inTalk(state)) return lineCard(state, `${state.kamige.scene.id}-must`) ?? cards.at(-1);
    return cards.find(card => card.decision?.option === option)
        ?? cards.find(card => card.kind === 'scene-on')
        ?? (state.kamige.scene.kind === 'finale' ? cards[0] : cards.find(card => card.kind === 'talk'));
};

const opened = log => log.filter(event => event.type === 'scene.opened').map(event => event.data.scene);

/** A world whose scene has been changed by `edit`. */
function worldWith(id, edit) {
    const world = structuredClone(kamigeWorld());
    edit(world.sealed.kamige.chart.scenes.find(scene => scene.id === id), world.sealed.kamige);
    return world;
}

describe('Kamige scenes', () => {
    it('plays from the first scene to an ending with no model, chapter by chapter', () => {
        const { log, state } = playKamige(newKamige(), straight('warm'));
        assert.deepEqual(opened(log), [1, 2, 3].flatMap(act => [`c${act}s1`, `c${act}s2a`, `c${act}s3`, `c${act}s4`]));
        assert.equal(log.filter(event => event.type === 'act.completed').length, 2);
        assert.equal(log.filter(event => event.type === 'ending.triggered').length, 1);
        assert.notEqual(state.status, 'active');
    });

    it('shows or skips a scene by an earlier answer and keeps the order', () => {
        const { log } = playKamige(newKamige(), straight('loud'));
        assert.deepEqual(opened(log), [1, 2, 3].flatMap(act => [`c${act}s1`, `c${act}s2b`, `c${act}s3`, `c${act}s4`]));
    });

    it('gives the same record for the same answers, to the last hash', () => {
        const games = [0, 1].map(() => playKamige(newKamige({ lengthId: 'standard' }), straight('honest')));
        assert.equal(games[0].state.headHash, games[1].state.headHash);
        assert.deepEqual(games[0].log, games[1].log);
        const other = playKamige(newKamige({ lengthId: 'standard' }), straight('warm'));
        assert.notEqual(other.state.headHash, games[0].state.headHash);
    });

    it('ends a chapter with its last scene, not with a full goal clock', () => {
        const play = newKamige();
        play.state.clocks.objective = play.state.clocks.objectiveMax;
        hearScene(play);
        press(play, cardsOf(play.state).find(card => card.kind === 'decision'));
        assert.equal(play.state.phase, 'awaiting-choice');
        assert.equal(play.state.act, 1);
        assert.equal(play.state.kamige.scene.id, 'c1s2a');
    });

    it('is never pushed into the finale by the number of turns', () => {
        const { state } = newKamige();
        assert.equal(finaleDue(state, 'short', 9999).due, false);
    });

    it('asks for what the scene needs before its question', () => {
        const play = newKamige();
        assert.deepEqual([...new Set(kinds(play.state))].sort(), ['act', 'talk']);
        assert.equal(play.state.choices.decision, undefined);
        hearScene(play);
        assert.equal(play.state.choices.decision.prompt, 'What do you do about c1s1?');
        assert.equal(play.state.choices.offered.filter(card => card.kind === 'decision').length, 3);
    });

    it('decides without dice, applies the answer and remembers it', () => {
        const play = newKamige();
        hearScene(play);
        const from = play.log.length;
        press(play, play.state.choices.offered.find(card => card.decision?.option === 'warm'));
        const turn = play.log.slice(from);
        assert.equal(turn.some(event => event.type === 'roll.resolved'), false);
        assert.deepEqual(turn.find(event => event.type === 'decision.made').data, { scene: 'c1s1', decision: 'c1s1-ask', option: 'warm' });
        assert.deepEqual(play.state.kamige.chose, { 'c1s1-ask': 'warm' });
        assert.equal(play.state.kamige.bonds.ada.values.heart, 1);
    });

    it('offers each of the scene\'s checked actions once, two at most, with a real roll', () => {
        const play = newKamige();
        const checks = () => play.state.choices.offered.filter(card => card.kind === 'act');
        assert.equal(checks().length, 2);
        assert.ok(checks().every(card => card.chance > 0 && card.target > 0));
        const [first] = checks();
        press(play, first);
        assert.ok(play.log.some(event => event.type === 'roll.resolved'));
        assert.equal(checks().length, 1);
        assert.notEqual(checks()[0].text, first.text);
    });

    it('cuts a talk short when patience runs out, and still hands over what the story needs', () => {
        const world = worldWith('c1s1', (scene, kamige) => {
            kamige.talks.c1s1[0].effects.push({ type: 'meter.add', meter: 'heart', npc: 'ada', amount: 2 });
        });
        const play = newKamige({ world });
        press(play, play.state.choices.talks[0]);
        for (let guard = 0; inTalk(play.state) && guard < 10; guard++) {
            const card = topicCards(play.state).find(entry => entry.line.topic !== 'line-c1s1-must' && entry.line.topic !== 'line-c1s1-may' && entry.kind !== 'leave' && /^ask|^tell/.test(entry.line.topic));
            // The usual lines may run dry; the optional line costs patience too.
            press(play, card ?? lineCard(play.state, 'c1s1-may'));
        }
        const ended = play.log.find(event => event.type === 'dialogue.ended');
        assert.equal(ended.data.reason, 'patience');
        assert.deepEqual(ended.data.cut, ['c1s1-must']);
        assert.equal(play.state.flags.journal_read, true);
        assert.ok((play.state.kamige.bonds.ada?.values.heart ?? 0) <= 1, 'the cut line brings nobody closer');
        assert.match(play.log.findLast(event => event.type === 'turn.narrated').data.narration, /^They cut it short\..*They tell you what matters in c1s1\./s);
        press(play, play.state.choices.offered.find(card => card.kind === 'decision'));
        assert.equal(play.log.find(event => event.type === 'scene.closed').data.cut, true);
    });

    it('waits when the player walks away, with the needed line still on offer', () => {
        const play = newKamige();
        for (let visit = 0; visit < 5; visit++) {
            press(play, play.state.choices.talks[0]);
            assert.ok(lineCard(play.state, 'c1s1-must'), `visit ${visit}`);
            press(play, play.state.choices.offered.at(-1));
            assert.equal(play.state.kamige.scene.id, 'c1s1');
            assert.equal(play.state.choices.decision, undefined);
        }
        hearScene(play);
        assert.equal(play.state.choices.decision.id, 'c1s1-ask');
    });

    it('goes on when the person a scene needs cannot speak', () => {
        const play = newKamige();
        const { state, game } = play;
        state.scene.npcsPresent = [];
        play.state = commit(state, [tm.offerEvent(state, game, 1)], game);
        const go = play.state.choices.offered.find(card => card.kind === 'scene-on');
        assert.equal(go.text, 'Go on without them');
        press(play, go);
        assert.equal(play.state.flags.journal_read, true);
        assert.equal(play.state.choices.decision.id, 'c1s1-ask');
    });

    it('keeps fights, trading, calamities and levels off unless the build turns them on', () => {
        const { state } = newKamige();
        assert.equal(state.trade, undefined);
        assert.equal(state.levels, undefined);
        for (const lengthId of Object.keys(SCENES_PER_CHAPTER)) {
            const { log } = playKamige(newKamige({ lengthId }), straight('warm'));
            assert.deepEqual(log.filter(event => /^(battle|calamity|trade|levels)\./.test(event.type)), []);
        }
    });

    it('holds its cards: no reroll, and no typed action in the finale', () => {
        const play = newKamige();
        assert.throws(() => tm.reroll(play.state, play.game, { seq: play.state.seq }), error => error.status === 409);
        const straightOn = straight('warm');
        while (play.state.kamige.scene.kind !== 'finale') {
            if (play.state.phase === 'awaiting-advance') play.state = play.step(play.state, tm.advance(play.state, play.game, { seq: play.state.seq, advanceId: 'hardy', rest: 2 }).events);
            else press(play, straightOn(cardsOf(play.state), play.state));
        }
        assert.equal(play.state.choices.finale, true);
        assert.ok(play.state.choices.offered.length >= 2);
    });

    it('never lets a model write the cards of a scene', async () => {
        const play = newKamige();
        const { game } = play;
        const locked = play.step(play.state, tm.choose(play.state, game, { seq: play.state.seq, choiceId: play.state.choices.offered[0].id }).events);
        const events = tm.turnJob(locked, game).events;
        const offer = events.find(event => event.type === 'choices.offered');
        assert.equal(offer.data.source, 'scene');
        const narrate = async batch => {
            const asked = [];
            const generate = async request => {
                asked.push(String(request.stepNamespace).split(':').at(-1));
                return { text: 'The lamps burn low and nobody speaks for a while.', model: 'mock' };
            };
            const loaded = { campaign: { id: game.campaignId, frozen: {} }, world: game.world, state: locked };
            const out = await narrateJobEvents({ loaded, events: batch, binding: { kind: 'profile', profileId: 'mock', fingerprint: 'f' }, generate, game, at: game.at });
            return { asked, offered: out.events.find(event => event.type === 'choices.offered').data };
        };

        const scene = await narrate(events);
        assert.ok(scene.asked.includes('narration'), 'the turn itself is still told by the model');
        assert.ok(!scene.asked.includes('choices'));
        assert.deepEqual(scene.offered, offer.data);

        // The same offer under an ordinary label does ask, so the check above can fail.
        const ordinary = await narrate(events.map(event => event === offer ? { ...event, data: { ...event.data, source: 'template' } } : event));
        assert.ok(ordinary.asked.includes('choices'));
    });

    it('keeps the people and the place of the scene whatever a model reports', async () => {
        const play = newKamige();
        const { game } = play;
        const chart = kamigeWorld().sealed.kamige.chart.scenes.find(scene => scene.id === 'c1s1');
        const check = play.state.choices.offered.find(card => card.sceneCard);
        const locked = play.step(play.state, tm.choose(play.state, game, { seq: play.state.seq, choiceId: check.id }).events);
        // The same turn in a campaign, which keeps today's behaviour: there a report may move the scene.
        const campaign = structuredClone(locked);
        delete campaign.kamige;
        const read = (raw, state) => validateSoftDiff(raw, { state, world: game.world }).value;
        const elsewhere = Object.values(game.world.sealed.locations).map(place => place.id)
            .find(id => id !== chart.place && read({ location: id }, campaign).location === id);
        assert.ok(elsewhere, 'there is somewhere a campaign could go');
        const template = tm.turnJob(locked, game).events;
        const report = where => [
            ' Pip crosses the wet boards.', '- The gulls watch.', '- The boards creak.', 'sceneTitle: An Empty Quay', `location: ${where}`, 'npcsPresent: ', 'mood: tense',
        ].join('\n');
        const after = events => events.reduce((state, event) => commit(state, [event], game), locked);
        const plain = after(template);
        for (const orchestration of ['swift', 'careful']) {
            const steps = [];
            const out = await narrateJobEvents({
                loaded: { campaign: { id: game.campaignId, frozen: {} }, world: game.world, state: locked },
                events: template,
                binding: { kind: 'profile', profileId: 'mock', fingerprint: 'f' },
                generate: async request => {
                    const step = String(request.stepNamespace).split(':').at(-1);
                    steps.push(step);
                    return { text: step.startsWith('scene') ? report(elsewhere) : 'The quay creaks under your boots and the gulls watch you go.', model: 'mock' };
                },
                orchestration,
                game,
                at: game.at,
            });
            assert.ok(steps.some(step => step.startsWith('scene')), `${orchestration}: the model was asked about the scene`);
            const told = after(out.events);
            assert.equal(told.scene.location, chart.place);
            assert.deepEqual(told.scene.npcsPresent, chart.present);
            assert.equal(told.scene.artCue?.mood, 'tense', `${orchestration}: the report itself was read`);
            assert.deepEqual(cardsOf(told), cardsOf(plain), `${orchestration}: the same cards are on offer`);
            assert.ok(told.choices.talks.length, 'the person the scene needs can still be spoken to');
        }
        const raw = { sceneTitle: 'An Empty Quay', location: elsewhere, npcsPresent: [] };
        assert.deepEqual(Object.keys(read(raw, locked)).sort(), ['sceneTitle', 'schema']);
        assert.deepEqual(softScenePatch({ ...read(raw, locked), ...raw }, locked, game.world), { title: 'An Empty Quay' });
        const moved = softScenePatch(read(raw, campaign), campaign, game.world);
        assert.equal(moved.location, elsewhere);
        assert.deepEqual(moved.npcsPresent, []);
    });

    it('moves a meter for a line the player presses, never for one they type', () => {
        const world = worldWith('c1s1', (scene, sealed) => {
            sealed.talks.c1s1.find(line => line.id === 'c1s1-may').effects = [
                { type: 'meter.add', meter: 'heart', npc: 'ada', amount: 1 },
                { type: 'meter.add', meter: 'rumour', amount: 1 },
                { type: 'flag.set', id: 'journal_read' },
            ];
        });
        const say = (how, adjudication) => {
            const play = newKamige({ world });
            press(play, play.state.choices.talks[0]);
            const card = lineCard(play.state, 'c1s1-may');
            const game = adjudication ? { ...play.game, freeActionAdjudication: adjudication } : play.game;
            const body = how === 'press' ? { choiceId: card.id } : { say: how };
            play.state = play.step(play.state, tm.choose(play.state, game, { seq: play.state.seq, ...body }).events);
            assert.ok(play.state.adventure.topics.ada.spent.includes('line-c1s1-may'), 'the line was said');
            assert.ok(JSON.stringify(play.state.flags).includes('journal_read'), 'its flag was set');
            return [play.state.kamige.bonds.ada?.values.heart ?? 0, play.state.kamige.story.rumour ?? 0];
        };
        assert.deepEqual(say('press'), [1, 1]);
        assert.deepEqual(say('Tell them a small thing in c1s1'), [0, 0], 'matched by its words');
        assert.deepEqual(say('I lean in and share something of my own', { topic: 'line-c1s1-may' }), [0, 0], 'matched by the model');
    });

    /** The first scene on the quay, where the first lead hands over a log to give back to Ada. */
    function quayWorld() {
        const world = worldWith('c1s1', scene => {
            scene.place = 'saltmere-quay';
            scene.checked = ['q-crowd'];
        });
        world.sealed.locations.find(place => place.id === 'saltmere-quay').affordances.find(action => action.id === 'q-crowd').stakes = ['position'];
        const lead = world.sealed.puzzles.find(puzzle => puzzle.id === 'pz-1');
        lead.steps[1] = { ...lead.steps[1], trigger: { ...lead.steps[1].trigger, type: 'give' } };
        return world;
    }

    /** Plays until the log is in hand, still in the first scene and in a talk with Ada. */
    function holdingLog(effects) {
        const play = newKamige({ world: quayWorld() });
        hearScene(play);
        assert.equal(play.state.kamige.scene.id, 'c1s1');
        assert.ok([...play.state.sheet.inventory, ...play.state.adventure.pockets].some(item => item.key === 'pz-1-k1'), 'the log is in hand');
        press(play, play.state.choices.talks[0]);
        assert.ok(inTalk(play.state));
        // No authored lead may move a meter yet, so the effects go on the lead in play.
        play.state = structuredClone(play.state);
        play.state.adventure.puzzles['pz-1'].def.steps[1].effects = effects;
        return play;
    }

    it('stays where the scene is after a checked action goes badly wrong', () => {
        const world = quayWorld();
        let fell = null;
        for (let n = 0; n < 400 && !fell; n++) {
            const play = newKamige({ world, seedText: `fall-${n}` });
            const card = play.state.choices.offered.find(choice => choice.stakes.includes('position'));
            assert.ok(card, 'the risky action is on offer');
            const { events } = tm.choose(play.state, play.game, { seq: play.state.seq, choiceId: card.id });
            if (events.find(event => event.type === 'roll.resolved')?.data.outcome === 'CRITICAL FAILURE') fell = play.step(play.state, events);
        }
        assert.ok(fell, 'one of the games fails critically');
        assert.ok(fell.sheet.statuses.some(status => status.id === 'cornered'), 'the failure still costs something');
        assert.equal(fell.scene.location, 'saltmere-quay');
    });

    it('ignores a move from any rule, which a campaign still makes', () => {
        const { state, game } = newKamige({ world: quayWorld() });
        const ctx = { ...game, turn: state.turn, noSecondWind: true, signature: signatureFor('none') };
        const move = [{ type: 'scene.move', location: 'tide-caves' }];
        assert.equal(resolveEffects(state, move, ctx).state.scene.location, 'saltmere-quay');
        const campaign = structuredClone(state);
        delete campaign.kamige;
        assert.equal(resolveEffects(campaign, move, ctx).state.scene.location, 'tide-caves');
    });

    it('changes how a bond stands for a line the player presses, never for one they type', () => {
        const world = worldWith('c1s1', (scene, sealed) => {
            sealed.talks.c1s1.find(line => line.id === 'c1s1-may').effects = [{ type: 'bond.condition', npc: 'ada', word: 'smitten' }];
        });
        const say = (body, adjudication = null) => {
            const play = newKamige({ world });
            press(play, play.state.choices.talks[0]);
            const chosen = body ?? { choiceId: lineCard(play.state, 'c1s1-may').id };
            const state = play.step(play.state, tm.choose(play.state, { ...play.game, freeActionAdjudication: adjudication }, { seq: play.state.seq, ...chosen }).events);
            assert.ok(state.adventure.topics.ada.spent.includes('line-c1s1-may'), 'the line was said');
            return state.kamige.bonds.ada?.condition ?? null;
        };
        assert.equal(say(null), 'smitten');
        assert.equal(say({ say: 'Tell them a small thing in c1s1' }), null);
        assert.equal(say({ say: 'I lean in and share something of my own' }, { topic: 'line-c1s1-may' }), null);
    });

    it('lets a typed gift do its work without moving a meter or a bond', () => {
        const effects = [{ type: 'flag.set', id: 'journal_read' }, { type: 'meter.add', meter: 'heart', npc: 'ada', amount: 2 }, { type: 'bond.condition', npc: 'ada', word: 'smitten' }];
        const give = typed => {
            const play = holdingLog(effects);
            const before = play.state.kamige.bonds.ada?.values?.heart ?? 0;
            const { events } = typed
                ? tm.choose(play.state, play.game, { seq: play.state.seq, freeAction: 'I give her the tide log' })
                : actOnItem(play.state, play.game, { requestId: 'gift-1', verb: 'give', itemKey: 'pz-1-k1', npc: 'ada' });
            const state = play.step(play.state, events);
            assert.ok(state.adventure.puzzles['pz-1'].steps.s2, 'the gift answers the lead');
            return { moved: (state.kamige.bonds.ada?.values?.heart ?? 0) - before, condition: state.kamige.bonds.ada?.condition ?? null };
        };
        assert.deepEqual(give(false), { moved: 2, condition: 'smitten' });
        assert.deepEqual(give(true), { moved: 0, condition: null });
    });
});

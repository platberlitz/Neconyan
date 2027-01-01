import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { talkCards } from '../src/boxes-and-kitties/rules/dialogue.js';
import * as tm from '../src/boxes-and-kitties/rules/turn-machine.js';
import { resolveEffects } from '../src/boxes-and-kitties/rules/effects.js';
import { actOnItem } from '../src/boxes-and-kitties/rules/items.js';
import { signatureFor } from '../src/boxes-and-kitties/rules/signature.js';
import { advanceOffers, finaleDue } from '../src/boxes-and-kitties/rules/arc.js';
import { softScenePatch, validateSoftDiff } from '../src/boxes-and-kitties/soft-state.js';
import { narrateJobEvents } from '../src/boxes-and-kitties/turn-job.js';
import { commit } from './boxes-and-kitties-play-harness.js';
import { cardsOf, kamigeWorld, newKamige, nextChapter, playKamige, press, SCENES_PER_CHAPTER } from './boxes-and-kitties-kamige-fixture.js';
import { liveChoiceText } from './boxes-and-kitties-live-choices-mock.js';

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

function atChapterBreak() {
    const play = newKamige();
    const straightOn = straight('warm');
    for (let presses = 0; play.state.phase !== 'awaiting-advance'; presses++) {
        assert.ok(presses < 200 && play.state.status === 'active', 'chapter one ends');
        press(play, straightOn(cardsOf(play.state), play.state));
    }
    return play;
}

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
        assert.equal(go.text, 'Move on without them');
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
            if (play.state.phase === 'awaiting-advance') nextChapter(play);
            else press(play, straightOn(cardsOf(play.state), play.state));
        }
        assert.equal(play.state.choices.finale, true);
        assert.ok(play.state.choices.offered.length >= 2);
    });

    it('writes live scene cards online while keeping scene offers deterministic offline', async () => {
        const play = newKamige();
        const { game } = play;
        const locked = play.step(play.state, tm.choose(play.state, game, { seq: play.state.seq, choiceId: play.state.choices.offered[0].id }).events);
        const events = tm.turnJob(locked, game).events;
        const offer = events.find(event => event.type === 'choices.offered');
        assert.equal(offer.data.source, 'scene');
        const loaded = { campaign: { id: game.campaignId, frozen: {} }, world: game.world, state: locked };

        // Offline: deterministic scene cards remain unchanged with zero model calls.
        const offline = await narrateJobEvents({ loaded, events, game, at: game.at });
        assert.deepEqual(offline.events.find(event => event.type === 'choices.offered').data, offer.data);

        // Online: scene choices are written live by the model while preserving scene rules.
        const asked = [];
        const generate = async request => {
            const ns = String(request.stepNamespace);
            asked.push(ns);
            const live = liveChoiceText(request);
            if (live !== null) return { text: live, model: 'mock' };
            return { text: 'The lamps burn low along the wet quay. Nobody speaks while the tide settles against the pilings.', model: 'mock' };
        };
        const online = await narrateJobEvents({ loaded, events, binding: { kind: 'profile', profileId: 'mock', fingerprint: 'f' }, generate, game, at: game.at });
        assert.ok(asked.some(ns => ns.endsWith(':narration')), 'the turn itself is still told by the model');
        assert.ok(asked.some(ns => ns.includes(':scene:') || ns.includes('bk-reword:')), 'scene offer uses live LLM choice generation');
        const offered = online.events.find(event => event.type === 'choices.offered').data;
        assert.equal(offered.live?.source, 'model');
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
                generate: async request => { const live = liveChoiceText(request); if (live !== null) return { text: live, model: 'mock' };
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
            assert.equal(told.choices.live?.source, 'model', `${orchestration}: live scene choices were written`);
            assert.ok(told.choices.offered.some(card => card.id === plain.choices.offered[0]?.id), `${orchestration}: the authored scene card stays on offer`);
            assert.ok(told.choices.talks.length, 'the person the scene needs can still be spoken to');
        }
        const raw = { sceneTitle: 'An Empty Quay', location: elsewhere, npcsPresent: [] };
        assert.deepEqual(Object.keys(read(raw, locked)).sort(), ['sceneTitle', 'schema']);
        assert.deepEqual(softScenePatch({ ...read(raw, locked), ...raw }, locked, game.world), { title: 'An Empty Quay' });
        const moved = softScenePatch(read(raw, campaign), campaign, game.world);
        assert.equal(moved.location, elsewhere);
        assert.deepEqual(moved.npcsPresent, []);
    });

    /** Opens the first talk, with one line of it changed. */
    function talking(change) {
        const play = newKamige({ world: worldWith('c1s1', (scene, sealed) => Object.assign(sealed.talks.c1s1.find(line => line.id === 'c1s1-may'), change)) });
        press(play, play.state.choices.talks[0]);
        return play;
    }

    const typed = (play, say, adjudication = null) => tm.choose(play.state, { ...play.game, freeActionAdjudication: adjudication }, { seq: play.state.seq, say });
    const ITS_WORDS = 'Tell them a small thing in c1s1';

    /** Typed words point at a card, change nothing, and that card still does its work. */
    function onlyPoints(play, result, where) {
        const { choiceId, text } = result.dialogue.pointed ?? {};
        assert.ok(choiceId, `${where}: a card is pointed to`);
        assert.match(text, /Press that line/, where);
        assert.deepEqual(result.events.filter(event => event.type !== 'choices.offered'), [], where);
        assert.equal(result.ruling, null, where);
        const before = play.state;
        const after = result.events.length ? play.step(before, result.events) : before;
        for (const key of ['kamige', 'npcs', 'flags', 'adventure', 'sheet', 'turn', 'phase']) assert.deepEqual(after[key], before[key], `${where}: ${key}`);
        play.state = after;
        const card = after.choices.offered.find(entry => entry.id === choiceId);
        assert.equal(card?.line.topic, result.dialogue.topic, `${where}: the card is on offer`);
        return card;
    }

    it('points a typed line at its card when it would move a meter, a bond or an attitude', () => {
        const changes = {
            meter: { type: 'meter.add', meter: 'heart', npc: 'ada', amount: 1 },
            'story meter': { type: 'meter.add', meter: 'rumour', amount: 1 },
            bond: { type: 'bond.condition', npc: 'ada', word: 'smitten' },
            attitude: { type: 'npc.disposition', npc: 'ada', value: 1 },
        };
        const read = state => JSON.stringify([state.kamige.bonds, state.kamige.story, state.npcs.ada.disposition]);
        for (const [name, effect] of Object.entries(changes)) {
            for (const [say, adjudication] of [[ITS_WORDS, null], ['I lean in and share something of my own', { topic: 'line-c1s1-may' }]]) {
                const play = talking({ effects: [effect, { type: 'flag.set', id: 'journal_read' }] });
                const start = read(play.state);
                const card = onlyPoints(play, typed(play, say, adjudication), `${name}, ${say}`);
                press(play, card);
                assert.notEqual(read(play.state), start, `${name}: pressing the card moves it`);
                assert.ok(play.state.adventure.topics.ada.spent.includes('line-c1s1-may'));
            }
        }
    });

    it('knows a line by its own words, even when the model matched them to nothing', () => {
        const play = talking({ effects: [{ type: 'meter.add', meter: 'heart', npc: 'ada', amount: 1 }] });
        onlyPoints(play, typed(play, ITS_WORDS, { topic: null }), 'its own words');
        const campaign = talking({});
        delete campaign.state.kamige;
        const label = campaign.state.choices.offered.find(card => card.line && card.kind !== 'leave' && !card.line.topic.startsWith('line-')).text;
        assert.equal(typed(campaign, label, { topic: null }).dialogue.kind, 'free', 'a campaign still takes the model at its word');
    });

    it('points a typed line that rolls at its card, without a roll', () => {
        const play = talking({ check: { skills: ['notice'], band: 'easy', risk: 'low' }, effects: [{ type: 'meter.add', meter: 'heart', npc: 'ada', amount: 1 }] });
        onlyPoints(play, typed(play, ITS_WORDS), 'a checked line');
    });

    it('puts a line on offer when it is pointed to but had no place', () => {
        const world = worldWith('c1s1', (scene, sealed) => {
            const [must, may] = sealed.talks.c1s1;
            sealed.talks.c1s1 = [must, ...['one', 'two', 'three', 'four'].map(id => ({ ...may, id: `c1s1-${id}`, label: `Mention the ${id} of it`, effects: [{ type: 'meter.add', meter: 'heart', npc: 'ada', amount: 1 }] }))];
        });
        const play = newKamige({ world });
        press(play, play.state.choices.talks[0]);
        assert.equal(lineCard(play.state, 'c1s1-four'), undefined, 'the last line has no place yet');
        const card = onlyPoints(play, typed(play, 'Mention the four of it', { topic: 'line-c1s1-four' }), 'a line without a place');
        assert.equal(topicCards(play.state).filter(entry => entry.kind !== 'leave').length, 4);
        press(play, card);
        assert.equal(play.state.kamige.bonds.ada.values.heart, 1);
    });

    it('still says a typed line that moves nobody', () => {
        const flag = { type: 'flag.set', id: 'journal_read' };
        const play = talking({ effects: [flag] });
        const said = typed(play, ITS_WORDS);
        assert.equal(said.dialogue.pointed, undefined);
        play.state = play.step(play.state, said.events);
        assert.ok(play.state.adventure.topics.ada.spent.includes('line-c1s1-may'));
        assert.ok(JSON.stringify(play.state.flags).includes('journal_read'));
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

    it('offers ordinary actions and recovery when a scene has no authored actions', () => {
        const world = worldWith('c1s1', scene => { scene.checked = []; });
        const play = newKamige({ world });
        const cards = () => play.state.choices.offered;
        assert.ok(cards().some(card => card.kind === 'act' && card.reward.includes('progress')), 'a playable way forward is offered');
        assert.ok(cardsOf(play.state).some(card => card.kind === 'talk'), 'the people are still there to talk to');
        play.state.sheet.health.now = 1;
        const hurt = commit(play.state, [tm.offerEvent(play.state, play.game, 0)], play.game);
        assert.ok(hurt.choices.offered.some(card => card.kind === 'act' && card.reward.includes('recover')), 'a hurt hero can recover');
        const acted = cards().find(card => card.kind === 'act');
        press(play, acted);
        assert.ok(!cards().some(card => card.text === acted.text), 'a generated action is offered once');
    });

    it('lets a successful typed action carry the scene forward without a written answer', () => {
        const play = newKamige();
        const game = { ...play.game, committedDraws: { [`${play.state.turn}:free-act`]: { roll: 1 } } };
        const result = tm.choose(play.state, game, { seq: play.state.seq, freeAction: 'I inspect the letter on the table closely' });
        assert.ok(result.events.some(event => event.type === 'decision.made' && event.data.option === 'freeform'));
        assert.ok(result.events.some(event => event.type === 'scene.closed'));
        const after = play.step(play.state, result.events);
        assert.equal(after.flags.journal_read, true, 'the cut needed line still gives its fact or flag');
        assert.equal(after.kamige.chose['c1s1-ask'], 'freeform');
        const told = play.step(after, tm.turnJob(after, game).events);
        assert.equal(told.kamige.scene.id, 'c1s2b', 'the story moves on to the next scene');
        assert.equal(told.kamige.bonds.ada?.values.heart ?? 0, 0, 'a typed action moves no bond');
    });

    it('keeps the scene open after a failed typed action', () => {
        const play = newKamige();
        const game = { ...play.game, committedDraws: { [`${play.state.turn}:free-act`]: { roll: 100 } } };
        const result = tm.choose(play.state, game, { seq: play.state.seq, freeAction: 'I inspect the letter on the table closely' });
        assert.ok(!result.events.some(event => event.type === 'scene.closed'));
        assert.ok(!result.events.some(event => event.type === 'decision.made'));
        const after = play.step(play.state, result.events);
        assert.equal(after.kamige.scene.id, 'c1s1');
    });

    it('keeps offering ordinary actions after the first decision and after the fallback pool runs out in a talk-only scene', () => {
        const played = newKamige({ world: worldWith('c1s1', scene => { scene.checked = []; }) });
        const decided = structuredClone(played.state);
        decided.kamige.chose['c1s1-ask'] = 'warm';
        const afterDecision = commit(decided, [tm.offerEvent(decided, played.game, 0)], played.game);
        assert.ok(afterDecision.choices.offered.some(card => card.kind === 'act' && card.reward.includes('progress')),
            'an ordinary action is still offered after the first decision while a needed line is unheard');
        assert.ok(afterDecision.choices.talks.length > 0, 'the needed line is still reachable');

        const talkOnly = newKamige({ world: worldWith('c1s1', scene => { scene.checked = []; }) });
        talkOnly.state = structuredClone(talkOnly.state);
        const skills = ['athletics', 'stealth', 'notice', 'persuade', 'deceive', 'intimidate', 'tinker', 'survival', 'defence', 'lore', 'melee', 'ranged'];
        talkOnly.state.kamige.scene.done = ['fallback-recover', 'fallback-look', ...skills.map(skill => `fallback-progress-${skill}`)];
        const offered = commit(talkOnly.state, [tm.offerEvent(talkOnly.state, talkOnly.game, 0)], talkOnly.game).choices.offered;
        assert.ok(offered.some(card => card.kind === 'act' && card.reward.includes('progress')), 'the exhausted talk-only pool still offers a progress action');
        assert.ok(offered.some(card => (card.sceneCard?.done || []).some(id => id.startsWith('fallback-again-'))), 'the last-resort action uses a fresh marker');
    });

    it('does not offer fallback actions when a scene already has a way forward or is protected', () => {
        const authored = newKamige();
        assert.ok(authored.state.choices.offered.some(card => card.kind === 'act' && card.sceneCard?.done?.[0]?.startsWith('check-')));
        assert.ok(!authored.state.choices.offered.some(card => card.sceneCard?.done?.some(id => String(id).startsWith('fallback-'))), 'authored checks keep their place');

        const silentWorld = worldWith('c1s1', scene => { scene.checked = []; });
        const silent = newKamige({ world: silentWorld });
        silent.state = structuredClone(silent.state);
        silent.state.scene.npcsPresent = [];
        const silentOffer = commit(silent.state, [tm.offerEvent(silent.state, silent.game, 1)], silent.game).choices.offered;
        assert.ok(silentOffer.some(card => card.kind === 'scene-on' && card.text === 'Move on without them'), 'Move on without them stays available');
        assert.ok(!silentOffer.some(card => card.kind === 'act' && card.reward.includes('progress')), 'no fallback action beside Move on without them');

        const moveOnWorld = worldWith('c1s1', scene => {
            scene.checked = [];
            scene.required = [];
            scene.decisions = [];
        });
        const moveOn = newKamige({ world: moveOnWorld });
        const moveOnOffer = commit(moveOn.state, [tm.offerEvent(moveOn.state, moveOn.game, 0)], moveOn.game).choices.offered;
        assert.ok(moveOnOffer.some(card => card.kind === 'scene-on' && card.text === 'Move on'), 'Move on stays available');
        assert.ok(!moveOnOffer.some(card => card.kind === 'act' && card.reward.includes('progress')), 'no fallback action beside Move on');

        const decisionWorld = worldWith('c1s1', scene => {
            scene.checked = [];
            scene.required = [];
        });
        const decision = newKamige({ world: decisionWorld });
        const decisionOffer = commit(decision.state, [tm.offerEvent(decision.state, decision.game, 0)], decision.game).choices.offered;
        assert.ok(decisionOffer.some(card => card.kind === 'decision'), 'pending decisions stay available');
        assert.ok(!decisionOffer.some(card => card.kind === 'act' && card.reward.includes('progress')), 'no fallback action beside a pending decision');

        const scriptedWorld = worldWith('c1s1', scene => { scene.checked = []; });
        scriptedWorld.sealed.kamige.scripts = { schema: 'bk.script/1', scenes: { c1s1: { lines: [] } } };
        const scripted = newKamige({ world: scriptedWorld });
        const scriptedOffer = commit(scripted.state, [tm.offerEvent(scripted.state, scripted.game, 0)], scripted.game).choices.offered;
        assert.ok(!scriptedOffer.some(card => card.kind === 'act'), 'scripted scenes stay script-only');

        const routeWorld = worldWith('c1s1', scene => { scene.checked = []; });
        routeWorld.sealed.kamige.routes = {
            lock: { scene: 'c1s1', mode: 'chosen', stage: 'close', ask: { prompt: 'Who do you follow?', options: [{ route: 'own-way', label: 'Walk alone' }] } },
            routes: [{ id: 'own-way', npc: 'solo' }],
        };
        const route = newKamige({ world: routeWorld });
        const routeOffer = commit(route.state, [tm.offerEvent(route.state, route.game, 0)], route.game).choices.offered;
        assert.ok(!routeOffer.some(card => card.kind === 'act' && card.reward.includes('progress')), 'route lock scenes get no fallback action');
    });

    it('a successful fallback action advances a talk-only live scene, while recovery alone does not', () => {
        const talkOnly = worldWith('c1s1', scene => { scene.checked = []; });
        let advanced = false;
        for (let n = 0; n < 40 && !advanced; n++) {
            const play = newKamige({ world: talkOnly, seedText: `fallback-advance-${n}` });
            const card = play.state.choices.offered.find(entry => entry.kind === 'act' && entry.reward.includes('progress'));
            assert.ok(card, 'the talk-only scene offers a fallback progress action');
            const result = tm.choose(play.state, play.game, { seq: play.state.seq, choiceId: card.id });
            advanced = result.events.some(event => event.type === 'scene.closed');
            if (!advanced) assert.ok(!result.events.some(event => event.type === 'decision.made'));
        }
        assert.ok(advanced, 'a successful fallback progress action moves the scene on');

        const play = newKamige();
        const game = { ...play.game, committedDraws: { [`${play.state.turn}:free-act`]: { roll: 1 } } };
        const recovery = tm.choose(play.state, game, { seq: play.state.seq, freeAction: 'I bandage my wounds and catch my breath' });
        assert.ok(!recovery.events.some(event => event.type === 'scene.closed'), 'recovery alone does not settle the scene');
        assert.ok(!recovery.events.some(event => event.type === 'decision.made'));
    });

    it('refuses freeform settlement for route-bearing or multiple decisions', () => {
        const routed = worldWith('c1s1', scene => { scene.decisions[0].options[0].route = { id: 'test' }; });
        const one = newKamige({ world: routed });
        const gameOne = { ...one.game, committedDraws: { [`${one.state.turn}:free-act`]: { roll: 1 } } };
        const routeResult = tm.choose(one.state, gameOne, { seq: one.state.seq, freeAction: 'I inspect the letter on the table closely' });
        assert.ok(!routeResult.events.some(event => event.type === 'scene.closed'), 'a route-bearing option is not bypassed');
        assert.ok(!routeResult.events.some(event => event.type === 'decision.made'));

        const doubled = worldWith('c1s1', scene => {
            scene.decisions.push({ ...structuredClone(scene.decisions[0]), id: 'c1s1-second', prompt: 'A second question?' });
        });
        const two = newKamige({ world: doubled });
        const gameTwo = { ...two.game, committedDraws: { [`${two.state.turn}:free-act`]: { roll: 1 } } };
        const multi = tm.choose(two.state, gameTwo, { seq: two.state.seq, freeAction: 'I inspect the letter on the table closely' });
        assert.ok(!multi.events.some(event => event.type === 'decision.made'), 'multiple questions are not skipped by one action');
        assert.ok(!multi.events.some(event => event.type === 'scene.closed'));
    });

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

    it('points a typed gift at Items when it would move a meter, a bond or an attitude', () => {
        const give = (effects, campaign = false) => {
            const play = holdingLog(effects);
            if (campaign) delete play.state.kamige;
            return { play, result: tm.choose(play.state, play.game, { seq: play.state.seq, freeAction: 'I give her the tide log' }) };
        };
        for (const effect of [{ type: 'meter.add', meter: 'heart', npc: 'ada', amount: 2 }, { type: 'bond.condition', npc: 'ada', word: 'smitten' }, { type: 'npc.disposition', npc: 'ada', value: 1 }]) {
            const { play, result } = give([effect]);
            assert.deepEqual(result.events, [], effect.type);
            assert.equal(result.dialogue.pointed.item, 'pz-1-k1');
            assert.equal(result.dialogue.pointed.verb, 'give');
            assert.match(result.dialogue.pointed.text, /use it from Items/);
            const pressed = actOnItem(play.state, play.game, { requestId: 'gift-1', verb: 'give', itemKey: 'pz-1-k1', npc: 'ada' });
            assert.ok(play.step(play.state, pressed.events).adventure.puzzles['pz-1'].steps.s2, 'giving it from Items works');
        }
        // In a campaign the typed gift is given, as it always was.
        const { result } = give([{ type: 'npc.disposition', npc: 'ada', value: 1 }], true);
        assert.equal(result.dialogue.pointed, undefined);
        assert.ok(result.events.length > 0);
    });

    it('marks who still has something to say in the scene', () => {
        const play = newKamige();
        const marked = () => play.state.choices.talks.find(card => card.talk.npc === 'ada').talk.new;
        assert.equal(marked(), true);
        press(play, play.state.choices.talks[0]);
        press(play, lineCard(play.state, 'c1s1-must'));
        press(play, lineCard(play.state, 'c1s1-may'));
        if (inTalk(play.state)) press(play, play.state.choices.offered.at(-1));
        assert.equal(play.state.kamige.scene.id, 'c1s1');
        assert.equal(marked(), false);
    });

    it('calls people by nickname, title and surname, or first name, in one rule', () => {
        const world = structuredClone(kamigeWorld());
        world.sealed.cast.find(person => person.id === 'ada').name = 'Adelaide \'Addie\' Marsh';
        const { state, game } = newKamige({ world });
        const card = state.choices.talks.find(entry => entry.talk.npc === 'ada');
        assert.equal(card.text, 'Talk to Addie');
        for (const [name, called] of [['Mrs Agnes Thistlewood', 'Mrs Thistlewood'], ['Dr Orrin Peake', 'Dr Peake'], ['Noor Castellan', 'Noor'], ['Kit', 'Kit'], ['The Keeper', 'The Keeper']]) {
            world.sealed.cast.find(person => person.id === 'ada').name = name;
            assert.equal(talkCards(state, game).find(entry => entry.talk.npc === 'ada').text, `Talk to ${called}`);
        }
        world.sealed.cast.find(person => person.id === 'ada').name = 'Adelaide \'Addie\' Marsh';
        // A campaign keeps its own short form.
        const { kamige, ...campaign } = state;
        assert.ok(kamige);
        assert.equal(talkCards(campaign, game).find(entry => entry.talk.npc === 'ada')?.text, 'Talk: Adelaide');
    });

    it('offers no fight skill at a chapter end while fights are off, and every offer opens the next chapter', () => {
        const trained = offers => offers.flatMap(offer => Object.keys(offer.training ?? {}));
        const fought = state => ({ ...state, clocks: { ...state.clocks, extra: { ...state.clocks.extra, skillsUsed: { melee: 9, ranged: 8, notice: 1 } } } });
        const { state } = atChapterBreak();
        for (const offers of [state.advance.offers, advanceOffers(fought(state))]) {
            assert.deepEqual(offers.map(offer => offer.id), ['train-most', 'train-two']);
            assert.ok(trained(offers).length > 0);
            assert.deepEqual(trained(offers).filter(skill => ['melee', 'ranged'].includes(skill)), []);
        }
        for (const { id } of state.advance.offers) {
            const play = atChapterBreak();
            play.state = play.step(play.state, tm.advance(play.state, play.game, { seq: play.state.seq, advanceId: id, rest: 0 }).events);
            assert.equal(play.state.act, 2, id);
            assert.equal(play.state.phase, 'awaiting-choice', id);
        }
        const { kamige, ...campaign } = fought(state);
        assert.equal(trained(advanceOffers(campaign))[0], 'melee', 'a campaign still trains what was used most');
        assert.ok(advanceOffers(campaign).some(offer => offer.id === 'hardy'), 'ordinary campaigns still offer Hardy');
        const fighting = { ...fought(state), kamige: { ...kamige, systems: { ...kamige.systems, fights: true } } };
        assert.equal(trained(advanceOffers(fighting))[0], 'melee', 'so does a kamige with fights');
        assert.ok(advanceOffers(fighting).some(offer => offer.id === 'hardy'), 'kamige with fights still offer Hardy');
    });

    it('restores up to eight Health once when leaving a chapter break without fights', () => {
        const { state, game, step } = atChapterBreak();
        const { max } = state.sheet.health;
        const hurt = (start, missing) => ({
            ...start,
            sheet: { ...start.sheet, health: { now: max - missing, max } },
        });
        const take = (start, advanceId) => tm.advance(start, game, { seq: start.seq, advanceId, rest: 0 });
        const recovery = result => result.events.flatMap(event => event.data.effects ?? []).filter(effect => effect.source === 'chapter');
        for (const [id, missing, expected] of [['train-most', 9, 8], ['train-two', 3, 3], ['train-most', 0, 0]]) {
            const start = hurt(state, missing);
            const result = take(start, id);
            assert.deepEqual(recovery(result), expected ? [{ type: 'health', value: expected, source: 'chapter' }] : []);
            assert.deepEqual(result.after.sheet.health, { now: max - missing + expected, max });
            assert.equal(result.after.sheet.supplies, start.sheet.supplies);
            assert.equal(result.after.phase, 'awaiting-choice');
            assert.throws(() => take(result.after, id), { code: 'wrong_phase' });
        }
        const fighting = hurt({ ...state, kamige: { ...state.kamige, systems: { ...state.kamige.systems, fights: true } } }, 9);
        fighting.advance = { ...state.advance, offers: advanceOffers(fighting) };
        const training = take(fighting, 'train-most');
        const hardy = take(fighting, 'hardy');
        assert.deepEqual(training.after.sheet.health, { now: max - 9, max });
        assert.deepEqual(hardy.after.sheet.health, { now: max - 1, max: max + 4 });
        assert.deepEqual(recovery(hardy), []);
        // A fight-free save that used Hardy under the old rules must retain exactly its recorded gain.
        const replayed = step(hurt(state, 9), hardy.events);
        assert.equal(replayed.lastAdvance.advanceId, 'hardy');
        assert.deepEqual(replayed.sheet.health, hardy.after.sheet.health);
    });
});

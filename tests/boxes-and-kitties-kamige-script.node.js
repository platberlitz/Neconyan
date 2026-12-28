import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { offerTopics } from '../src/boxes-and-kitties/rules/dialogue.js';
import * as tm from '../src/boxes-and-kitties/rules/turn-machine.js';
import { scriptedReply, scriptProblems } from '../src/boxes-and-kitties/rules/script.js';
import { bundledKamige } from '../src/boxes-and-kitties/scenarios.js';
import { publicCampaign } from '../src/boxes-and-kitties/store/public.js';
import { publicKamige } from '../src/boxes-and-kitties/store/public-kamige.js';
import { narrateJobEvents } from '../src/boxes-and-kitties/turn-job.js';
import { evidenceFor, held, named, newKamige, nextCard, nextChapter, playKamige, press } from './boxes-and-kitties-kamige-fixture.js';
import { player, start } from './boxes-and-kitties-kamige-reader.js';

const STORIES = Object.entries(bundledKamige().entries).map(([id, entry]) => ({ id, lengthId: entry.scenario.length, world: entry.world }));
const scriptOf = world => world.sealed.kamige.scripts.scenes;

/** Every line of a script that is always shown, with the scene it belongs to. */
const linesOf = world => Object.entries(scriptOf(world)).flatMap(([scene, script]) => [script.lines, script.closing ?? [], ...Object.values(script.after ?? {})].flat()
    .filter(line => !line.when).map(line => ({ scene, text: line.text })));

/** Runs a batch past a model that only notes it was asked. */
async function narrate(play, state, events) {
    const asked = [];
    const { events: out } = await narrateJobEvents({
        loaded: { campaign: { id: play.game.campaignId, frozen: {} }, world: play.game.world, state },
        events,
        binding: { kind: 'profile', profileId: 'mock', fingerprint: 'f' },
        generate: async request => {
            asked.push(String(request.stepNamespace).split(':').at(-1));
            return { text: 'The lamps burn low and nobody speaks for a while.', model: 'mock' };
        },
        game: play.game,
        at: play.game.at,
    });
    return { asked, events: out };
}

const sceneOf = (world, state) => world.sealed.kamige.chart.scenes.find(scene => scene.id === state.kamige.scene.id);

/** Whether the script goes on into this chapter. */
const isWritten = (world, act) => world.sealed.kamige.chart.scenes.some(scene => scene.act === act && scriptOf(world)[scene.id]);

/**
 * A reader who gives the nth answer, or the ones named in a list and else the
 * last. One who follows somebody picks that person until the last chapter, and
 * the nth answer in it.
 */
const reader = how => (cards, state) => {
    if (Array.isArray(how)) return named(cards, how) ?? cards.at(-1);
    if (how.follows !== undefined && state.act < 3) return cards.find(card => card.decision.option === how.follows) ?? cards.at(-1);
    return cards[Math.min(how.nth ?? how, cards.length - 1)];
};

/** Reads every chapter that is written, to its end. Returns what was shown and what a model was asked. */
async function readChapters({ lengthId, world }, nth) {
    const play = newKamige({ lengthId, world });
    if (nth.carried) play.state.kamige.carried = nth.carried;
    const shown = [play.state.opening.text];
    const asked = [];
    for (let presses = 0; ; presses++) {
        assert.ok(presses < 160, `stuck in ${play.state.kamige.scene.id}`);
        if (sceneOf(world, play.state).kind === 'finale') break;
        if (play.state.phase === 'awaiting-advance') {
            if (!isWritten(world, play.state.act + 1)) break;
            const { events } = tm.advance(play.state, play.game, { seq: play.state.seq, advanceId: play.state.advance.offers[0].id });
            const opened = events.find(event => event.type === 'turn.narrated').data;
            assert.equal(opened.source, 'script');
            shown.push(opened.narration);
            play.state = play.step(play.state, events);
            continue;
        }
        const needed = evidenceFor(play.state, world);
        if (needed) {
            play.state = play.step(play.state, tm.present(play.state, play.game, { requestId: `show-${presses}`, ...needed }).events);
            continue;
        }
        const card = nextCard(play.state, world, reader(nth));
        const result = tm.choose(play.state, play.game, { seq: play.state.seq, choiceId: card.id });
        play.state = play.step(play.state, result.events);
        if (result.dialogue?.reply) {
            assert.equal(result.dialogue.reply.source, 'script');
            shown.push(result.dialogue.reply.text);
        }
        if (play.state.phase !== 'narrating') continue;
        const told = await narrate(play, play.state, tm.turnJob(play.state, play.game).events);
        asked.push(...told.asked);
        const narration = told.events.find(event => event.type === 'turn.narrated').data;
        assert.equal(narration.source, 'script');
        shown.push(narration.narration);
        play.state = play.step(play.state, told.events);
    }
    return { play, shown, asked };
}

/** Plays a bundled story until one of its hearings has been opened. */
function atHearing({ lengthId, world }, id, seedText, read = reader(0)) {
    const play = newKamige({ lengthId, world, seedText });
    for (let presses = 0; play.state.kamige.testimony?.id !== id; presses++) {
        assert.ok(presses < 160, `stuck in ${play.state.kamige.scene.id}`);
        const needed = evidenceFor(play.state, world);
        if (play.state.phase === 'awaiting-advance') nextChapter(play);
        else if (needed) play.state = play.step(play.state, tm.present(play.state, play.game, { requestId: `show-${presses}`, ...needed }).events);
        else press(play, nextCard(play.state, world, read));
    }
    return play;
}

// These hearings continue the scene and reward the reader with a fact.
// Noon's decisive hearings are exercised on all four routes in its own suite.
const HEARINGS = STORIES.flatMap(story => (story.world.sealed.kamige.testimonies ?? [])
    .filter(hearing => !hearing.decisive).map(hearing => ({ story, hearing })));
const byRoute = (play, route) => play.state.choices.offered.find(card => card.hearing?.route === route);

describe('Bundled hearings', () => {
    it('has a hearing to solve', () => assert.ok(HEARINGS.length > 0));

    for (const { story, hearing } of HEARINGS) {
        /** However it is won, the hearing is over, its last facts are known and the scene goes on. */
        const over = (play, how) => {
            assert.equal(play.state.kamige.testimony, null);
            assert.equal(play.state.kamige.solved[hearing.id], how);
            const facts = hearing.rewards.filter(effect => effect.type === 'fact.reveal');
            assert.ok(facts.length > 0);
            for (const { id } of facts) assert.ok(play.state.revealedFacts.includes(id), id);
            assert.equal(play.state.status, 'active');
        };

        /** Shows the right evidence without spending patience or a turn. */
        const prove = (play, entry, index) => {
            const { patience } = play.state.kamige.testimony;
            const { turn } = play.state;
            play.state = play.step(play.state, tm.present(play.state, play.game, {
                requestId: `right-${index}`, statement: entry.statement, evidence: held(play.state, entry.evidence),
            }).events);
            assert.equal(play.state.turn, turn);
            if (play.state.kamige.testimony) assert.equal(play.state.kamige.testimony.patience, patience);
        };
        const proved = play => {
            over(play, 'solved');
            assert.equal(publicKamige(play.state, story.world).verdict.text, hearing.contradictions.at(-1).reveal, 'the last piece of evidence gets its own reply');
        };

        it(`solves '${hearing.title}' with the right evidence`, () => {
            const play = atHearing(story, hearing.id, 'evidence');
            const nori = hearing.id === 'noris-account' ? play.state.kamige.bonds.nori.values : null;
            for (const [index, entry] of hearing.contradictions.entries()) prove(play, entry, index);
            proved(play);
            if (nori) {
                const values = play.state.kamige.bonds.nori.values;
                assert.equal(values.heart, (nori.heart ?? 0) + 1);
                assert.equal(values.trust, (nori.trust ?? 0) + 1);
            }
        });

        it(`shows every weak statement of '${hearing.title}' by skill, for the evidence to break`, () => {
            const later = hearing.statements.filter(entry => entry.later).map(entry => entry.id);
            for (let n = 0; n < 12; n++) {
                const play = atHearing(story, hearing.id, `skill-${n}`);
                assert.ok(later.every(id => !play.state.kamige.testimony.shown.includes(id)));
                const marked = [];
                const broken = [];
                let tries = 0;
                for (const [index, entry] of hearing.contradictions.entries()) {
                    assert.ok(play.state.kamige.testimony.shown.includes(entry.statement), 'the last proof made this statement available');
                    while (tries < 8 && !play.state.kamige.testimony?.marked.includes(entry.statement) && byRoute(play, 'skill') && play.state.status === 'active') {
                        press(play, byRoute(play, 'skill'));
                        tries++;
                    }
                    if (!play.state.kamige.testimony?.marked.includes(entry.statement)) break;
                    marked.push(entry.statement);
                    assert.deepEqual(play.state.kamige.testimony.marked, marked);
                    assert.deepEqual(play.state.kamige.testimony.broken, broken);
                    assert.equal(play.state.kamige.solved[hearing.id], undefined);
                    prove(play, entry, index);
                    broken.push(index);
                }
                if (broken.length === hearing.contradictions.length) {
                    proved(play);
                    return;
                }
            }
            assert.fail('no game showed every weak statement');
        });

        it(`gets through '${hearing.title}' by the costly way, with no roll and its written reply`, async () => {
            const isNori = hearing.id === 'noris-account';
            const read = cards => (isNori ? named(cards, ['kettle-hour:with-nori']) : null) ?? cards[0];
            const play = atHearing(story, hearing.id, 'costly', read);
            const from = play.log.length;
            const cost = hearing.routes.costly.effects.find(effect => effect.type === 'meter.add');
            const balance = ({ kamige }) => (cost.npc ? kamige.bonds[cost.npc].values : kamige.story)[cost.meter] ?? 0;
            const before = balance(play.state);
            const trust = isNori ? play.state.kamige.bonds.nori.values.trust : null;
            if (isNori) {
                assert.ok(before >= 1, 'the reader has a Heart point to lose');
                assert.deepEqual(cost, { type: 'meter.add', meter: 'heart', npc: 'nori', amount: -1 });
            }
            const { says } = hearing.routes.costly;
            assert.ok(says);
            const pressed = play.step(play.state, tm.choose(play.state, play.game, { seq: play.state.seq, choiceId: byRoute(play, 'costly').id }).events);
            const told = await narrate(play, pressed, tm.turnJob(pressed, play.game).events);
            assert.deepEqual(told.asked, []);
            const words = told.events.find(event => event.type === 'turn.narrated').data;
            assert.equal(words.source, 'script');
            assert.deepEqual(words.lines.filter(line => line.text === says).map(line => [line.tag, line.speaker]), [['say', hearing.npc]]);
            play.state = play.step(pressed, told.events);
            assert.ok(!play.log.slice(from).some(event => event.type === 'roll.resolved'));
            assert.equal(balance(play.state), before + cost.amount);
            over(play, 'forced');
            if (isNori) {
                assert.equal(play.state.kamige.bonds.nori.values.trust, trust, 'the shortcut earns no Trust for proof');
                assert.ok(play.state.revealedFacts.includes('tucked-in'));
            }
        });
    }
});

/** Answers that earn a route, for the lines only its reader sees. */
const LATER_TELLING = { telling: 2, routes: ['toby'], endings: [], scenes: [], facts: [] };
/** A reader who has finished every story of this kamige but, at most, one, and learned all of it. */
const everything = (routes, facts) => [null, ...routes].map(unread => ({ telling: 5, routes: routes.filter(route => route !== unread), endings: [], scenes: [], facts }));
const BAKERY = everything(['toby', 'billie', 'noor', 'own'], ['line-may-be-cut', 'the-loaf-was-his-mothers', 'noor-works-for-the-landlord']);
const VILLAGE = everything(['bryony', 'kit', 'own'], ['bryony-has-scratches', 'bryony-held-rumia-down', 'kit-knew-the-surname', 'rumia-tested-the-well',
    'rumia-was-buried-alive', 'the-van-slip', 'twelfth-place-left-handed']);
const ROUTE_READERS = {
    'kneading-you': [0, 1, 2].flatMap(nth => [
        { follows: 'toby', nth },
        { follows: 'billie', nth },
        { follows: 'noor', nth, carried: LATER_TELLING },
        { follows: 'nobody in particular', nth },
        { follows: 'nobody in particular', nth: 3 },
        ...BAKERY.flatMap(carried => ['toby', 'billie', 'noor', 'nobody in particular'].map(follows => ({ follows, nth, carried }))),
    ]),
    'twelve-for-supper': [
        ['bryony-lamp:tell', 'hour-before-dark:bryony', 'bryony-believes:together', 'petals:bryony', 'route:bryony'],
        ['kit-bag:thank', 'hour-before-dark:kit', 'at-the-table:kit', 'petals:kit', 'route:kit'],
        ['route:own'],
    ].flatMap(names => [
        names,
        [...names, 'back-step:dark', 'minding:bobbin', 'at-the-back-door:breathe', 'new-graves:dark', 'boots:bobbin', 'by-the-spade:breathe',
            'the-van:dark', 'saucer:bobbin', 'on-the-lane:breathe'],
        ...VILLAGE.map(carried => Object.assign([...names], { carried })),
    ]),
};

describe('Written-ahead kamige', () => {
    for (const story of STORIES) {
        // This reader stops before a finale. Noon's own suite reads its fully scripted finales too.
        if (Object.hasOwn(ROUTE_READERS, story.id)) it(`reads the written chapters of ${story.id} as written, with no model call`, async () => {
            const all = [];
            for (const nth of [0, 1, 2, 3, ...ROUTE_READERS[story.id] ?? []]) {
                const { shown, asked } = await readChapters(story, nth);
                assert.deepEqual(asked, []);
                all.push(...shown);
            }
            const lines = linesOf(story.world);
            assert.ok(lines.length > 50);
            for (const { scene, text } of lines) assert.ok(all.some(words => words.includes(text)), `${scene}: ${text}`);
        });

        it(`keeps the reply that ends a talk in ${story.id} on the page that follows`, () => {
            const play = newKamige(story);
            let kept = 0;
            for (let presses = 0; presses < 20 && !kept; presses++) {
                const scene = play.state.kamige.scene.id;
                const result = tm.choose(play.state, play.game, { seq: play.state.seq, choiceId: nextCard(play.state, story.world, reader(0)).id });
                play.state = play.step(play.state, result.events);
                if (play.state.phase !== 'narrating') continue;
                const { events } = tm.turnJob(play.state, play.game);
                const { source, narration, lines } = events.find(event => event.type === 'turn.narrated').data;
                play.state = play.step(play.state, events);
                if (!result.dialogue?.topic.startsWith('line-')) continue;
                assert.ok(scriptOf(story.world)[scene].after[`line:${result.dialogue.topic.slice(5)}`]);
                assert.equal(source, 'script');
                assert.ok(result.dialogue.reply.text.includes(lines[0].text), 'the page opens with what they said');
                assert.match(narration, /You leave it there with .+ for now\./);
                kept++;
            }
            assert.equal(kept, 1, 'a talk ended by its last reply');
        });

        it(`sends no line of ${story.id} before it is reached`, () => {
            const play = newKamige(story);
            const { scene } = play.state.kamige;
            const campaign = { id: play.game.campaignId, title: story.id, tierId: play.game.tierId, lengthId: story.lengthId, frozen: {} };
            const sent = JSON.stringify(publicCampaign(campaign, story.world, play.state));
            const opening = scriptOf(story.world)[scene.id].lines.filter(line => !line.when).map(line => line.text);
            const has = text => sent.includes(JSON.stringify(text).slice(1, -1));
            assert.ok(opening.every(has));
            for (const { text } of linesOf(story.world)) if (!opening.includes(text)) assert.ok(!has(text), text);
        });
    }

    it('keeps the opening as written, and asks a model only when there is no script', async () => {
        const [story] = STORIES;
        const play = newKamige(story);
        const opening = play.log.filter(event => event.type === 'opening.narrated');
        assert.equal(opening[0].data.source, 'script');
        const kept = await narrate(play, play.state, opening);
        assert.deepEqual([kept.asked, kept.events], [[], opening]);

        const world = structuredClone(story.world);
        delete world.sealed.kamige.scripts;
        const plain = newKamige({ ...story, world });
        const asks = await narrate(plain, plain.state, plain.log.filter(event => event.type === 'opening.narrated'));
        assert.ok(asks.asked.length > 0);
        plain.state = plain.step(plain.state, tm.choose(plain.state, plain.game, { seq: plain.state.seq, choiceId: plain.state.choices.talks[0].id }).events);
        plain.state = plain.step(plain.state, tm.choose(plain.state, plain.game, { seq: plain.state.seq, choiceId: plain.state.choices.offered.at(-1).id }).events);
        assert.ok((await narrate(plain, plain.state, tm.turnJob(plain.state, plain.game).events)).asked.includes('narration'));
    });

    it('repeats nothing when the player leaves a talk that could go on', () => {
        const story = STORIES.find(({ id }) => id === 'the-parcel-for-nobody');
        const play = newKamige(story);
        const choose = card => {
            const result = tm.choose(play.state, play.game, { seq: play.state.seq, choiceId: card.id });
            play.state = play.step(play.state, result.events);
            return result;
        };
        choose(play.state.choices.talks.find(card => card.npc === 'miso'));
        const { reply } = choose(play.state.choices.offered.find(card => card.line?.topic === 'line-s1-label')).dialogue;
        assert.equal(play.state.mode, 'dialogue');
        choose(play.state.choices.offered.find(card => card.kind === 'leave'));
        const { narration } = tm.turnJob(play.state, play.game).events.find(event => event.type === 'turn.narrated').data;
        assert.match(narration, /^You leave it there with Miso for now\./);
        assert.ok(!narration.includes(reply.text));
    });

    it('quotes speech only where narration stands beside it', () => {
        const reply = (sceneId, topic) => scriptedReply({ kamige: { scene: { id: sceneId } } }, bundledKamige().entries['kneading-you'].world, topic);
        assert.match(reply('before-the-bread', 'line-noor-roll').text, /^'.+'\n\nShe writes something/);
        assert.doesNotMatch(reply('before-the-bread', 'line-toby-letter').text, /^'/);
        assert.equal(reply('before-the-bread', 'ask-here'), null);
    });

    it('offers only the lines written for the scene', () => {
        const entry = bundledKamige().entries['kneading-you'];
        const topics = world => {
            const play = newKamige({ lengthId: entry.scenario.length, world });
            const toby = play.state.choices.talks.find(card => card.npc === 'tobias-toby-penhallow');
            play.state = play.step(play.state, tm.choose(play.state, play.game, { seq: play.state.seq, choiceId: toby.id }).events);
            return play.state.choices.offered.map(card => card.line.topic);
        };
        assert.deepEqual(topics(entry.world), ['line-toby-letter', 'leave']);
        const unwritten = structuredClone(entry.world);
        delete unwritten.sealed.kamige.scripts.scenes['before-the-bread'];
        assert.ok(topics(unwritten).includes('ask-here'), 'a scene with no script keeps the usual small talk');
    });

    it('never shows how a character was invited as their part in the story', () => {
        const world = structuredClone(bundledKamige().entries['kneading-you'].world);
        delete world.sealed.kamige.scripts;
        const toby = world.sealed.cast.find(member => member.id === 'tobias-toby-penhallow');
        const said = role => {
            toby.role = role;
            return offerTopics(newKamige({ lengthId: 'short', world }).state, world, toby.id).find(topic => topic.id === 'ask-here').gist;
        };
        assert.match(said('baker'), /what any baker round here could/);
        for (const role of ['starter', 'guest']) assert.match(said(role), /what any local round here could/, role);
    });

    it('ends the supper table on the choice to come, by every way out of the hearing', () => {
        const world = bundledKamige().entries['twelve-for-supper'].world;
        const WARNING = 'Tonight you will choose where to sleep, and that decides whose story you follow.';
        const SCENE = 'the-woman-who-lays-the-table';
        const reader = player(world);
        const at = () => playKamige(start('twelve-for-supper'), reader, { solve: true, until: state => state.kamige.scene.id === SCENE });
        const solve = route => (cards, state) => cards.find(card => card.hearing?.route === route) ?? reader(cards, state);
        const lost = play => { play.state.npcs['mrs-agnes-thistlewood'].alive = false; play.state = play.step(play.state, [tm.offerEvent(play.state, play.game, 0)]); };
        const ways = {
            solved: [at(), reader, { solve: true }],
            forced: [at(), solve('costly'), {}],
            'without her': [at(), reader, {}, lost],
        };
        for (const [way, [play, pick, options, before]] of Object.entries(ways)) {
            const from = play.log.length;
            before?.(play);
            playKamige(play, pick, { ...options, until: state => state.kamige.scene.id !== SCENE });
            const log = play.log.slice(from);
            const how = log.find(entry => entry.type === 'testimony.ended')?.data.reason;
            assert.equal(how, { solved: 'solved', forced: 'forced' }[way], way);
            const told = log.filter(entry => entry.type === 'turn.narrated').at(-1).data;
            assert.equal(told.source, 'script');
            const texts = told.lines.map(line => line.text);
            const said = texts.indexOf(WARNING);
            assert.ok(said > 0, `${way}: after what happened`);
            const next = world.sealed.kamige.scripts.scenes['where-do-you-sleep-tonight'].lines[0].text;
            assert.equal(texts[said + 1], next, `${way}: before the next scene opens`);
            assert.equal(log.flatMap(entry => entry.data?.lines ?? []).filter(line => line.text === WARNING).length, 1, `${way}: said once`);
        }
    });

    it('refuses to remind the player of a line they may never have heard', () => {
        const base = bundledKamige().entries['twelve-for-supper'].world.sealed;
        const recalled = Object.values(base.kamige.scripts.scenes).flatMap(script => [script.lines, ...Object.values(script.after ?? {})].flat()).filter(line => line.recalls);
        assert.deepEqual(recalled.map(line => line.recalls), ['kit-no-miss-rudd', 'kit-warning']);
        const problems = edit => {
            const sealed = structuredClone(base);
            const { chart, talks, scripts } = sealed.kamige;
            edit({ scene: id => chart.scenes.find(scene => scene.id === id), warning: talks['clean-boots'][0], line: scripts.scenes['an-honest-spade'].after['line:kit-opens-the-grave'].at(-1) });
            return scriptProblems(sealed, () => []);
        };
        assert.deepEqual(problems(() => {}), []);
        const refused = ['script.an-honest-spade.recalls:kit-warning:may-be-unheard'];
        assert.deepEqual(problems(({ warning }) => { warning.when = { meter: 'trust', npc: 'kit-arkwright', op: '>=', value: 5 }; }), refused);
        assert.deepEqual(problems(({ scene }) => { scene('clean-boots').required = []; }), refused);
        assert.deepEqual(problems(({ scene }) => { scene('clean-boots').when = { flag: 'x' }; }), refused);
        assert.deepEqual(problems(({ scene }) => { scene('clean-boots').route = 'bryony'; }), refused);
        assert.deepEqual(problems(({ line }) => { line.recalls = 'nobody-said-this'; }), ['script.an-honest-spade.recalls:nobody-said-this:may-be-unheard']);
    });

    it('refuses a script that is not complete, naming the scene and the line', () => {
        const base = bundledKamige().entries['kneading-you'].world.sealed;
        const scene = 'before-the-bread';
        const broken = edit => {
            const sealed = structuredClone(base);
            edit(sealed.kamige.scripts.scenes[scene], sealed.kamige.scripts);
            return scriptProblems(sealed, () => []);
        };
        assert.deepEqual(broken(() => {}), []);
        const cases = [
            [script => { script.lines = []; }, 'opening:missing'],
            [script => { script.lines = Array(41).fill(script.lines[0]); }, 'opening:too-many-lines'],
            [script => { for (const line of script.lines) line.when = { flag: 'x' }; }, 'opening:may-be-empty'],
            [script => { delete script.after['apron:honest']; }, 'apron:honest:missing'],
            [script => { delete script.after['line:toby-letter']; }, 'line:toby-letter:missing'],
            [script => { script.after['apron:nobody'] = script.lines; }, 'apron:nobody:unknown'],
            [script => { script.lines[0] = { tag: 'say', speaker: 'billie-oduya', text: 'Hello.' }; }, 'opening.1:not-present'],
            [script => { script.lines[0] = { tag: 'say', text: 'Hello.' }; }, 'opening.1:not-present'],
            [script => { script.lines[0] = { tag: 'shout', text: 'Hello.' }; }, 'opening.1:tag'],
            [script => { script.lines[0].text = 'a'.repeat(601); }, 'opening.1:text'],
            [script => { script.lines[0].expression = 'happy'; }, 'opening.1:expression'],
        ];
        for (const [edit, problem] of cases) assert.deepEqual(broken(edit), [`script.${scene}.${problem}`]);
        assert.deepEqual(broken((script, scripts) => { scripts.scenes.nowhere = script; }), ['script.nowhere:scene-unknown']);
        assert.deepEqual(broken((script, scripts) => { scripts.schema = 'bk.script/9'; }), ['script:schema']);
    });
});

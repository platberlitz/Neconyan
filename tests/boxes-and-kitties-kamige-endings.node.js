// What a written-ahead kamige says when it ends: its own approved words, whole,
// and never a model's or the house template's.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { evaluateEnding } from '../src/boxes-and-kitties/rules/endings.js';
import { kamigeBeginEvents } from '../src/boxes-and-kitties/rules/kamige.js';
import { outcomeKey, OUTCOMES } from '../src/boxes-and-kitties/rules/outcome.js';
import { applyPreview } from '../src/boxes-and-kitties/rules/preview.js';
import * as tm from '../src/boxes-and-kitties/rules/turn-machine.js';
import { adventureTerms } from '../src/boxes-and-kitties/rules/version.js';
import { templateNotice } from '../src/boxes-and-kitties/service.js';
import { commitEvents } from '../src/boxes-and-kitties/store/campaign-store.js';
import { publicCampaign } from '../src/boxes-and-kitties/store/public.js';
import { recoverAccount } from '../src/boxes-and-kitties/store/recover.js';
import { defaultEpilogue, readArchive } from '../src/boxes-and-kitties/store/seal.js';
import { narrateJobEvents } from '../src/boxes-and-kitties/turn-job.js';
import { checkKamige } from '../src/boxes-and-kitties/worldgen/kamige.js';
import { chapterOfferId, newKamige, playKamige, press } from './boxes-and-kitties-kamige-fixture.js';
import { ENDINGS, othersThan, player, start, worldOf } from './boxes-and-kitties-kamige-reader.js';
import { AT, makeAccount, newCampaign } from './boxes-and-kitties-store-fixture.js';

const KAMIGE_DIR = new URL('../default/content/boxes-and-kitties/kamige/', import.meta.url);
const fileOf = id => JSON.parse(fs.readFileSync(new URL(`${id}.json`, KAMIGE_DIR), 'utf8'));

/** The last job of a finished game, with a model that must not be asked, or with none. */
async function lastWords(play, connected) {
    const events = await narrated(play, tm.epilogueJob(play.state, play.game).events, connected);
    const of = type => events.find(entry => entry.type === type)?.data;
    return { events, turn: of('turn.narrated'), epilogue: of('epilogue.narrated') };
}

async function narrated(play, job, connected) {
    const { events } = await narrateJobEvents({
        loaded: { campaign: { id: play.game.campaignId, frozen: {} }, world: play.game.world, state: play.state },
        events: job,
        ...(connected ? {
            binding: { kind: 'profile', profileId: 'mock', fingerprint: 'f' },
            generate: async request => { throw new Error(`a model was asked for ${request.stepNamespace}`); },
        } : {}),
        game: play.game,
        at: AT,
    });
    return events;
}

describe('The endings of a written kamige', () => {
    for (const [id, endings] of Object.entries(ENDINGS)) {
        it(`has a reader for every ending of ${id}`, () => {
            assert.deepEqual(Object.keys(endings).sort(), fileOf(id).kamige.endings.map(ending => ending.id).sort());
        });

        for (const [ending, { npc, prefer = [], avoid, carried }] of Object.entries(endings)) {
            it(`ends '${ending}' in its approved words, with or without a model`, async () => {
                const world = worldOf(id);
                const approved = fileOf(id).kamige.endings.find(entry => entry.id === ending).epilogueFacts;
                const play = playKamige(start(id, { carried }), player(world, { npc, prefer: avoid ? othersThan(world, avoid) : prefer }), { solve: true, tell: false });
                assert.equal(play.state.ending.id, ending);
                for (const connected of [true, false]) {
                    const { events, turn, epilogue } = await lastWords(play, connected);
                    assert.deepEqual(epilogue.text.split('\n\n'), approved);
                    assert.deepEqual([epilogue.source, turn.source], ['script', 'script']);
                    assert.equal(templateNotice(events), null, 'nothing is said about a connection');
                }
            });
        }
    }

    for (const id of Object.keys(ENDINGS)) {
        const { sealed } = worldOf(id);
        const titles = sealed.endings.map(ending => ending.title);
        for (const route of [null, ...sealed.kamige.routes.routes.map(entry => entry.id)]) {
            it(`stops ${id} early without a route's ending (${route ?? 'before any route'})`, () => {
                const { state } = start(id);
                // Everything a route's ending could ask for besides its route.
                Object.assign(state.kamige, { route, story: { dread: 9 } });
                const stops = {
                    health: [at => { at.sheet.health.now = 0; }],
                    resolve: [at => { at.sheet.resolve.now = 0; }],
                    doom: [at => { at.clocks.doom.now = at.clocks.doom.max; }],
                    forfeit: [() => {}, { forfeit: true }],
                };
                for (const [how, [empty, extra = {}]] of Object.entries(stops)) {
                    // The last roll can empty a meter too: that is still an early stop.
                    for (const finale of [null, { outcome: OUTCOMES.SUCCESS }]) {
                        if (how === 'forfeit' && finale) continue;
                        const at = structuredClone(state);
                        empty(at);
                        const ending = evaluateEnding(at, worldOf(id), { signatureId: id === 'kneading-you' ? 'gentle-stakes' : 'none', finale, ...extra });
                        assert.ok(!titles.includes(ending.title), `${how}: ${ending.title}`);
                        assert.ok(ending.cause, `${how} keeps its cause`);
                        const own = fileOf(id).kamige.earlyEndings[how];
                        assert.equal(ending.title, own.title);
                        if (own.cause) assert.equal(ending.cause, own.cause);
                        const told = tm.templateEpilogue({ ...at, ending }, worldOf(id), 'romance');
                        assert.deepEqual([told.text.split('\n\n'), told.source], [own.lines, 'script']);
                    }
                }
            });
        }
    }

    it('stops at the end of a chapter without a route\'s ending', () => {
        const world = worldOf('kneading-you');
        const play = playKamige(start('kneading-you'), player(world), { until: state => state.phase === 'awaiting-advance' });
        play.state.kamige.route = 'own';
        play.state.clocks.doom.now = play.state.clocks.doom.max;
        const { events } = tm.advance(play.state, play.game, { seq: play.state.seq, advanceId: chapterOfferId(play.state), rest: 2 });
        const ending = events.find(entry => entry.type === 'ending.triggered').data;
        assert.ok(!world.sealed.endings.some(entry => entry.title === ending.title), ending.title);
    });

    it('gives every early stop of The Parcel for Nobody its own gentle line, on the page and in the Chronicle', t => {
        const id = 'the-parcel-for-nobody';
        const world = worldOf(id);
        const { state } = start(id);
        const own = fileOf(id).kamige.earlyEndings;
        const harsh = /Broken by|Killed by|doom clock/i;
        const stops = {
            health: at => { at.sheet.health.now = 0; },
            resolve: at => { at.sheet.resolve.now = 0; },
            doom: at => { at.clocks.doom.now = at.clocks.doom.max; },
        };
        const causes = Object.entries(stops).map(([how, empty]) => {
            const at = structuredClone(state);
            empty(at);
            const ending = evaluateEnding(at, world);
            assert.equal(ending.title, own[how].title);
            assert.ok(own[how].cause, `${how} has a line of its own`);
            assert.equal(ending.cause, own[how].cause);
            assert.doesNotMatch(ending.cause, harsh);

            const account = makeAccount(t);
            const created = newCampaign(account.root, { world, lengthId: 'standard', shadowDir: account.shadowDir });
            const enabled = [{ type: 'adventure.enabled', turn: 0, data: { ...adventureTerms(), source: 'begin' } }];
            enabled.push(...kamigeBeginEvents(applyPreview(created.state, enabled, AT), { world, lengthId: 'standard', at: AT }));
            const ended = { type: 'ending.triggered', turn: 0, data: { ...ending, turn: 0, at: AT } };
            const shown = publicCampaign({ id: created.id, frozen: {} }, world, applyPreview(created.state, [...enabled, ended], AT));
            assert.equal(shown.state.ending.cause, own[how].cause, 'the ending page');
            commitEvents(account.root, created.id, created.state, [...enabled, ended], { at: AT, shadowDir: account.shadowDir });
            recoverAccount(account.root, { at: AT, shadowDir: account.shadowDir });
            assert.equal(readArchive(account.root, created.id).chronicle.ending.cause, own[how].cause, 'the Chronicle');
            return ending.cause;
        });
        assert.equal(new Set(causes).size, 3);
        assert.match(evaluateEnding(state, world, { forfeit: true }).cause, /^Walked away on turn \d+$/);

        const play = playKamige(start(id), player(world), { solve: true, until: at => at.phase === 'awaiting-advance' });
        play.state.clocks.doom.now = play.state.clocks.doom.max;
        const { events } = tm.advance(play.state, play.game, { seq: play.state.seq, advanceId: chapterOfferId(play.state), rest: 0 });
        assert.equal(events.find(entry => entry.type === 'ending.triggered').data.cause, own.doom.cause, 'at the end of a chapter');
    });

    it('leaves the causes of the other stories as they were', () => {
        for (const id of Object.keys(ENDINGS)) {
            const { state } = start(id);
            state.sheet.resolve.now = 0;
            assert.match(evaluateEnding(state, worldOf(id)).cause, /^Broken by /);
        }
    });

    it('keeps the words after an answer that ends the story', async () => {
        const world = structuredClone(worldOf('kneading-you'));
        const scene = world.sealed.kamige.chart.scenes[0];
        const [decision] = scene.decisions;
        decision.options[0].effects = [{ type: 'doom', value: 99 }];
        const play = newKamige({ world, lengthId: 'standard', tierId: 'housecat' });
        const reader = player(world, { prefer: [`${decision.id}:${decision.options[0].id}`] });
        while (play.state.status === 'active') press(play, reader([], play.state));
        const { turn, epilogue, events } = await lastWords(play, true);
        assert.deepEqual(epilogue.text.split('\n\n'), fileOf('kneading-you').kamige.earlyEndings.doom.lines);
        assert.equal(templateNotice(events), null);
        assert.deepEqual(turn.lines.map(line => line.text), world.sealed.kamige.scripts.scenes[scene.id].after[`${decision.id}:${decision.options[0].id}`].map(line => line.text));
    });

    it('ends a story written as you play in its author\'s words when no model writes them', async () => {
        const world = structuredClone(worldOf('kneading-you'));
        world.sealed.kamige.script = 'live';
        const [ending] = world.sealed.endings;
        const { state, game } = start('kneading-you');
        const ended = { ...state, status: 'ending', current: null, kamige: { ...state.kamige, script: 'live' }, ending: { class: ending.class, id: ending.id, title: ending.title, cause: 'Ended the story', turn: state.turn } };
        const own = tm.templateEpilogue(ended, world, 'romance');
        assert.deepEqual(own.text.split('\n\n'), ending.epilogueFacts);
        assert.equal(own.source, 'template', 'a connected model may still write it');
        assert.equal(defaultEpilogue(ended, world).text, own.text, 'the same after a restart');
        const asked = await narrated({ state: ended, game: { ...game, world } }, tm.epilogueJob(ended, { ...game, world }).events, true);
        assert.match(JSON.stringify(asked), /a model was asked for/);
        const early = { ...ended, ending: { ...ended.ending, id: 'early-doom', class: 'defeat', title: 'Closing Time' } };
        assert.ok(!ending.epilogueFacts.some(line => tm.templateEpilogue(early, world, 'romance').text.includes(line)), 'an early stop borrows no ending');
    });

    it('says the same after a restart that comes before the last words', t => {
        const account = makeAccount(t);
        const world = worldOf('kneading-you');
        const created = newCampaign(account.root, { world, lengthId: 'standard', shadowDir: account.shadowDir });
        const enabled = [{ type: 'adventure.enabled', turn: 0, data: { ...adventureTerms(), source: 'begin' } }];
        enabled.push(...kamigeBeginEvents(applyPreview(created.state, enabled, AT), { world, lengthId: 'standard', at: AT }));
        const ended = { type: 'ending.triggered', turn: 0, data: { class: 'triumph', id: 'both-names-on-the-door', title: 'Both Names on the Door', cause: 'Ended the story', turn: 0, at: AT } };
        commitEvents(account.root, created.id, created.state, [...enabled, ended], { at: AT, shadowDir: account.shadowDir });
        recoverAccount(account.root, { at: AT, shadowDir: account.shadowDir });
        const { epilogue } = readArchive(account.root, created.id).chronicle;
        assert.deepEqual(epilogue.text.split('\n\n'), fileOf('kneading-you').kamige.endings[0].epilogueFacts);
        assert.equal(epilogue.source, 'script');
    });
});

/** Every rolled action of a story, with the game standing where it is offered. */
function rolledCards(id) {
    const { words, kamige } = fileOf(id);
    const world = worldOf(id);
    const stand = (scene, prefer, wanted) => {
        const play = playKamige(start(id), player(world, { prefer }), {
            solve: true, until: state => state.kamige.scene?.id === scene && state.choices?.offered?.some(wanted),
        });
        return card => ({ play, card: { ...play.state.choices.offered.find(wanted), ...card } });
    };
    const finale = kamige.chart.scenes.find(scene => scene.kind === 'finale' && scene.route === 'own').id;
    const atFinale = stand(finale, ['route:own', 'cordial:refuse'], card => card.kind === 'finale');
    const out = words.finale.actions.map((action, index) => [action, () => atFinale({ text: action.text, affordance: world.sealed.finale[index].id })]);
    const oven = kamige.chart.scenes.find(scene => scene.checked.length);
    for (const checked of oven?.checked ?? []) {
        const { text } = world.sealed.locations.flatMap(place => place.affordances).find(action => action.id === checked);
        const action = words.places.places.flatMap(place => place.actions).find(entry => entry.text === text);
        out.push([action, () => stand(oven.id, [], card => card.affordance === checked)({})]);
    }
    for (const hearing of kamige.testimonies ?? []) out.push([hearing.routes.skill, () => stand(hearing.scene, [], card => card.hearing?.route === 'skill')({})]);
    return out;
}

describe('What is rolled in a written kamige', () => {
    for (const id of Object.keys(ENDINGS)) {
        for (const [action, stand] of rolledCards(id)) {
            it(`tells '${action.text}' in its approved words, whatever the roll`, async () => {
                const { play, card } = stand();
                const { turn } = play.state;
                const locked = structuredClone(play.state);
                Object.assign(locked, { phase: 'narrating' });
                locked.choices.offered = [card];
                assert.equal(Object.keys(action.results).length, 5);
                for (const outcome of Object.values(OUTCOMES)) {
                    const key = outcomeKey(outcome);
                    locked.current = { turn, choiceId: card.id, outcome, roll: 50, target: 50, effects: [] };
                    const now = { game: play.game, state: locked };
                    const { events } = card.kind === 'finale'
                        ? tm.epilogueJob({ ...locked, status: 'ending', ending: { id: 'x' }, epilogue: { text: 'x' } }, play.game)
                        : tm.turnJob(locked, play.game);
                    const [told] = await narrated(now, events.slice(0, 1), true);
                    assert.equal(told.data.source, 'script', key);
                    assert.ok(told.data.narration.startsWith(`${card.text}. ${action.results[key]}`), told.data.narration);
                }
            });
        }

        it(`keeps the results and early endings of ${id} on the server until they happen`, () => {
            const { game, state } = start(id);
            const campaign = { id: game.campaignId, tierId: game.tierId, lengthId: game.lengthId, frozen: {} };
            const sent = JSON.stringify(publicCampaign(campaign, game.world, state));
            const secret = [...rolledCards(id).flatMap(([action]) => Object.values(action.results)), ...Object.values(fileOf(id).kamige.earlyEndings).flatMap(early => early.lines)];
            for (const text of secret) assert.ok(!sent.includes(JSON.stringify(text).slice(1, -1)), text);
        });
    }

    it('takes the oven cards away once the first question is answered', () => {
        const world = worldOf('kneading-you');
        const oven = world.sealed.kamige.chart.scenes.find(scene => scene.checked.length);
        const [first] = oven.decisions;
        const rolled = state => state.choices.offered.filter(card => oven.checked.includes(card.affordance)).length;
        const play = playKamige(start('kneading-you'), player(world), { until: state => state.kamige.scene.id === oven.id && state.choices?.decision?.id === first.id });
        assert.equal(rolled(play.state), 2);
        press(play, play.state.choices.offered.find(card => card.decision));
        assert.equal(play.state.choices.decision.id, oven.decisions[1].id);
        assert.equal(rolled(play.state), 0);
    });

    it('still leaves the player\'s own action to a model, or to the stock sentence', async () => {
        const play = start('kneading-you');
        play.state = play.step(play.state, tm.choose(play.state, play.game, { seq: play.state.seq, freeAction: 'I sweep the flour off the front step before anyone slips' }).events);
        assert.equal(play.state.phase, 'narrating');
        const job = tm.turnJob(play.state, play.game).events;
        assert.equal(job[0].data.source, 'template');
        assert.equal((await narrated(play, job, false))[0].data.narration, job[0].data.narration);
        const asked = await narrated(play, job, true);
        assert.equal(asked[0].data.verify.detail.includes('a model was asked'), true);
    });

    it('refuses an ending of a story that is named like an early stop', () => {
        const world = structuredClone(worldOf('twelve-for-supper'));
        world.sealed.endings[0].id = 'early-frost';
        assert.deepEqual(checkKamige(world, { lengthId: 'short' }).errors, ['ending.early-frost:reserved-id']);
    });

    it('refuses an ending that teaches a fact the story does not have', () => {
        const world = structuredClone(worldOf('kneading-you'));
        assert.deepEqual(checkKamige(world, { lengthId: 'standard' }).errors, []);
        world.sealed.endings[0].learned = ['nobody-wrote-this'];
        assert.ok(checkKamige(world, { lengthId: 'standard' }).errors.includes(`ending.${world.sealed.endings[0].id}:unknown-fact`));
    });

    it('refuses a story written ahead that leaves a roll or an early stop without words', () => {
        const problems = edit => {
            const world = structuredClone(worldOf('twelve-for-supper'));
            edit(world.sealed);
            return checkKamige(world, { lengthId: 'short' }).errors;
        };
        assert.deepEqual(problems(() => {}), []);
        assert.deepEqual(problems(sealed => { delete sealed.kamige.testimonies[0].routes.skill.results; }), ['testimony.the-woman-who-lays-the-table:results']);
        assert.deepEqual(problems(sealed => { delete sealed.finale[0].results.partial; }), [`finale.${worldOf('twelve-for-supper').sealed.finale[0].id}:results`]);
        assert.deepEqual(problems(sealed => { delete sealed.kamige.earlyEndings; }), ['early-endings:missing']);
        assert.deepEqual(problems(sealed => { sealed.kamige.earlyEndings.doom.lines = ['x'.repeat(201)]; }), ['early-endings.doom:words']);
        assert.deepEqual(problems(sealed => { sealed.kamige.earlyEndings.doom.cause = 'x'.repeat(201); }), ['early-endings.doom:words']);
        assert.deepEqual(problems(sealed => { sealed.kamige.script = 'live'; delete sealed.kamige.earlyEndings; }), []);
    });
});

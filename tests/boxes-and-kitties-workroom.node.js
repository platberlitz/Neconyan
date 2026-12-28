import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { isWorkroomPerson, workroomFace } from '../src/boxes-and-kitties/art/workroom-cast.js';
import { proofSeen } from '../src/boxes-and-kitties/art/story-art.js';
import { planPlayPuzzle } from '../src/boxes-and-kitties/modules/puzzle-draft.js';
import { epilogueContext } from '../src/boxes-and-kitties/prompts/context.js';
import { bundledKamige, bundledScenarios } from '../src/boxes-and-kitties/scenarios.js';
import { evaluateCondition, evaluateEnding } from '../src/boxes-and-kitties/rules/endings.js';
import { startTalk } from '../src/boxes-and-kitties/rules/dialogue.js';
import { actOnItem, settleEvents } from '../src/boxes-and-kitties/rules/items.js';
import { OUTCOMES } from '../src/boxes-and-kitties/rules/outcome.js';
import { puzzleAuthorEvents, progressEvents } from '../src/boxes-and-kitties/rules/puzzles.js';
import { routeOpen } from '../src/boxes-and-kitties/rules/routes.js';
import { answerLines, openingLines } from '../src/boxes-and-kitties/rules/script.js';
import { storyWords, STORY_GENDERS } from '../src/boxes-and-kitties/rules/story-gender.js';
import { present } from '../src/boxes-and-kitties/rules/turn-machine.js';
import { adventureTerms } from '../src/boxes-and-kitties/rules/version.js';
import { startServer } from './boxes-and-kitties-build-run-fixture.js';
import { evidenceFor, playKamige } from './boxes-and-kitties-kamige-fixture.js';
import { player, start } from './boxes-and-kitties-kamige-reader.js';
import { begin, ok } from './boxes-and-kitties-kamige-server.js';
import { openRun } from './boxes-and-kitties-kamige-stored.js';
import { stop } from './boxes-and-kitties-kamige-tellings.js';
import { commit, newGame } from './boxes-and-kitties-play-harness.js';

const writtenLines = ({ scenes, hearts }) => [
    ...Object.values(scenes).flatMap(({ lines, after, closing = [] }) => [...lines, ...Object.values(after).flat(), ...closing]),
    ...Object.values(hearts).flat(),
];

test('all 27 Workroom combinations can begin and lay out the story without changing Home', async t => {
    const server = await startServer(t);
    const settingsFile = path.join(server.accountRoot, 'settings.json');
    const settings = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
    settings.accountStorage = {
        'neconyanAssistantGender:miso': 'neutral',
        'neconyanAssistantGender:taro': 'male',
        'neconyanAssistantGender:nori': 'female',
    };
    fs.writeFileSync(settingsFile, JSON.stringify(settings));
    const original = bundledKamige().entries['the-parcel-for-nobody'];
    const { chart, routes } = original.world.sealed.kamige;
    const subjects = { male: 'He is', female: 'She is', neutral: 'They are' };
    const first = chart.scenes[0].id;
    for (const miso of STORY_GENDERS) {
        for (const taro of STORY_GENDERS) {
            for (const nori of STORY_GENDERS) {
                const genders = { miso, taro, nori };
                const id = await begin(server, original, { storyGenders: genders });
                const { campaign, state, world } = openRun(server, id);
                const { kamige } = world.sealed;
                assert.deepEqual(campaign.frozen.storyGenders, genders);
                assert.deepEqual(world.sealed.storyGenders, genders);
                assert.equal(state.kamige.scene.id, first);
                assert.deepEqual(kamige.chart.scenes.map(scene => scene.id), chart.scenes.map(scene => scene.id));
                assert.deepEqual(kamige.routes.routes.map(route => route.id), routes.routes.map(route => route.id));
                assert.equal(storyWords('{Miso.They} {miso.is}; {taro.They} {taro.is}; {nori.They} {nori.is}', genders),
                    [miso, taro, nori].map(gender => subjects[gender]).join('; '));
                assert.doesNotMatch(JSON.stringify(kamige.talks), /\{(?:miso|taro|nori)\./);
                for (const { text } of writtenLines(kamige.scripts)) assert.doesNotMatch(storyWords(text, genders), /[{}]| {2}|\bthey is\b/i);

                kamige.scripts.scenes[first].lines.push(...STORY_GENDERS.map(value => ({
                    tag: 'narrate', text: `{nori.They} {nori.has} the ${value} copy.`,
                    when: { gender: { npc: 'nori', value } },
                })));
                const open = openingLines(state, world);
                const subject = subjects[nori].split(' ')[0];
                assert.deepEqual(open.slice(-1), [{ tag: 'narrate', text: `${subject} ${nori === 'neutral' ? 'have' : 'has'} the ${nori} copy.` }]);
                assert.equal(open.filter(({ text }) => / the (male|female|neutral) copy\.$/.test(text)).length, 1);
                stop(server.root, id, 'resolve');
            }
        }
    }
    assert.deepEqual(JSON.parse(fs.readFileSync(settingsFile, 'utf8')).accountStorage, settings.accountStorage);
});

test('Parcel always writes pronouns for named Workroom leads with tokens', () => {
    const { kamige } = bundledKamige().entries['the-parcel-for-nobody'].world.sealed;
    const prose = [
        ...writtenLines(kamige.scripts).map(line => line.text),
        ...Object.values(kamige.talks).flat().map(line => line.gist),
    ];
    for (const text of prose.filter(line => /\b(miso|taro|nori)\b/i.test(line))) {
        assert.doesNotMatch(text, /\b(he|she|his|her|him|hers|himself|herself)\b/i);
    }
});

test('Build out retains the Workroom choices and resolves written lines in the copy', async t => {
    const server = await startServer(t);
    const home = { miso: 'female', taro: 'male', nori: 'neutral' };
    const settingsFile = path.join(server.accountRoot, 'settings.json');
    const settings = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
    settings.accountStorage = Object.fromEntries(Object.entries(home).map(([person, gender]) => [`neconyanAssistantGender:${person}`, gender]));
    fs.writeFileSync(settingsFile, JSON.stringify(settings));
    const genders = { miso: 'male', taro: 'neutral', nori: 'female' };
    for (const [story, kind] of [['doors-at-six', 'campaign'], ['the-parcel-for-nobody', 'kamige']]) {
        const scenarioId = kind === 'campaign'
            ? (await ok(server, 'POST', `/scenarios/${story}/copy`)).scenario.id
            : story;
        const { build } = await ok(server, 'POST', '/builds', { kind, scenarioId, sealed: false });
        const { draft } = await ok(server, 'POST', '/drafts', { buildId: build.id });
        assert.equal(draft.worldReady, true);
        assert.deepEqual(draft.storyGenders, home);
        assert.equal(draft.workroomVoices, undefined);
        const { campaignId } = await ok(server, 'POST', `/drafts/${draft.id}/begin`, {
            revision: draft.revision, character: { name: 'Pip', archetype: 'scout' }, accept: true, storyGenders: genders,
        });
        const { campaign, world, state } = openRun(server, campaignId);
        assert.equal(campaign.frozen.scenario.source, 'build');
        assert.deepEqual(campaign.frozen.storyGenders, genders);
        assert.deepEqual(world.sealed.storyGenders, genders);
        assert.match(world.sealed.cast.find(person => person.id === 'taro').storyVoice, /\bthey\b/i);
        if (kind === 'kamige') {
            const lines = answerLines(state, world, { scene: 'last-light', decision: 'last-light-hour', option: 'with-taro' });
            assert.match(lines.map(line => line.text).join(' '), /they smile at the pipe/);
        } else {
            assert.equal(world.sealed.noFights, true);
        }
    }
});

test('showing Osgood’s card to Miso reveals the invitation count when it completes Act 1', () => {
    const { world, scenario } = bundledScenarios().entries['doors-at-six'];
    const made = newGame({ world, tierId: 'housecat', signatureId: 'none', genreId: scenario.genre });
    const { game } = made;
    let state = made.state;
    if (!state.adventure) {
        state = commit(state, [{ type: 'adventure.enabled', turn: state.turn, data: adventureTerms() }], game);
    }
    state = commit(state, puzzleAuthorEvents(state, game), game);
    const lead = world.sealed.puzzles.find(puzzle => puzzle.act === 1);
    const rewarded = progressEvents(state, game, { id: lead.id, step: lead.steps[0], index: 0 }, 'arrive');
    const prepared = rewarded.after;
    prepared.scene.location = world.sealed.cast.find(person => person.id === 'miso').location;
    prepared.scene.npcsPresent = ['miso'];
    prepared.clocks.objective.now = prepared.clocks.objective.max - 1;
    assert.ok(!prepared.revealedFacts.includes('f5'));

    for (const duringTalk of [false, true]) {
        const ready = duringTalk
            ? startTalk(prepared, game, { id: 'talk-miso', npc: 'miso' }, { spoken: null, speechGuard: null }).after
            : prepared;
        const shown = actOnItem(ready, game, { verb: 'show', npc: 'miso', itemKey: lead.items[0].key, requestId: 'show-card' });
        const after = commit(ready, shown.events, game);
        const settled = settleEvents(after, game);
        const finished = settled.length ? commit(after, settled, game) : after;
        const events = [...shown.events, ...settled];
        assert.ok((duringTalk ? shown.events : settled).some(event => event.type === 'act.completed'));
        assert.equal(events.filter(event => event.data.effects?.some(effect => effect.type === 'fact.reveal' && effect.id === 'f5')).length, 1);
        assert.ok(finished.revealedFacts.includes('f5'));
        assert.equal(finished.advance.act, 1);
    }
});

test('Doors has no fights and selects its four gentle endings from play', () => {
    const { entries } = bundledScenarios();
    const { world } = entries['doors-at-six'];
    const { sealed } = world;
    assert.deepEqual(sealed.encounters, []);
    assert.equal(sealed.kamige, undefined);
    assert.equal(sealed.puzzles.length, 3);
    for (const act of [1, 2, 3]) {
        assert.equal(planPlayPuzzle({ status: 'active', adventure: { puzzles: {} }, act }, { world }), null);
    }
    for (const npc of ['miso', 'taro', 'nori']) {
        assert.equal(sealed.cast.filter(person => person.id === npc).length, 1);
    }
    for (const action of sealed.locations.flatMap(place => place.affordances).concat(sealed.finale)) {
        assert.ok(!['melee', 'ranged'].some(skill => action.skill === skill || action.skills?.includes(skill)), action.id);
    }
    const flags = { goal_won: true, miso_first_line: true, taro_page_two: true, nori_surprise_ready: true };
    const ending = (outcome, change = {}) => evaluateEnding({ turn: 25, flags, ...change }, world, { finale: { outcome } });
    assert.equal(ending(OUTCOMES.SUCCESS).title, 'Standing Room');
    assert.equal(ending(OUTCOMES.CRITICAL_SUCCESS, { flags: { ...flags, miso_first_line: false } }).title, 'Small but Warm');
    assert.equal(ending(OUTCOMES.PARTIAL_SUCCESS).title, 'On the Stairs');
    assert.equal(ending(OUTCOMES.FAILURE).title, 'Tea for Four');
    const tea = sealed.endings.find(entry => entry.id === 'end-defeat');
    const narration = epilogueContext({ world, state: { ending: ending(OUTCOMES.FAILURE) } });
    assert.ok(narration.ruling.mustShow.includes(tea.epilogueFacts.join('\n\n')));
    assert.equal(narration.bad, false);
    assert.doesNotMatch(narration.ruling.mustShow.join(' '), /hatbox|Meowlcome/);
    const fullRoom = epilogueContext({ world, state: {
        ending: ending(OUTCOMES.SUCCESS), flags,
        adventure: { pockets: [{ name: 'Osgood\'s First-day Card' }] },
    } }).ruling.mustShow.join(' ');
    assert.match(fullRoom, /Good evening, all/);
    assert.match(fullRoom, /takes out the tram bell/);
    const smallFlags = { goal_won: true };
    const smallEnding = ending(OUTCOMES.SUCCESS, { flags: smallFlags });
    assert.equal(smallEnding.title, 'Small but Warm');
    const smallRoom = epilogueContext({ world, state: { ending: smallEnding, flags: smallFlags } }).ruling.mustShow.join(' ');
    assert.match(smallRoom, /Meowlcome/);
    assert.match(smallRoom, /one window of the paper street stays dark/);
    assert.match(smallRoom, /unopened hatbox/);
    for (const change of [{ sheet: { health: { now: 0 } } }, { sheet: { resolve: { now: 0 } } }, { clocks: { doom: { now: 4, max: 4 } } }]) {
        const result = ending(null, change);
        assert.equal(result.title, 'Tea for Four');
        assert.equal(result.class, 'defeat');
        assert.doesNotMatch(result.cause, /kill|wound|death/);
        assert.equal(proofSeen({ ...change, noFights: true, ending: result }, 'ending:end-defeat'), true);
    }
});

test('all eight Parcel endings follow fifteen scenes and their answers survive a lost final hearing', () => {
    const routes = {
        miso: ['misos-question', { yes: 'lamp-in-the-window', 'not-like-that': 'opened-early' }],
        taro: ['taros-question', { yes: 'item-twelve', 'not-like-that': 'unresolved-with-tea' }],
        nori: ['noris-question', { yes: 'i-told-you-so', 'not-like-that': 'nobody-believes-nori' }],
        'four-mugs': ['the-fifth-mug', { 'keep-it': 'desk-five', 'send-it-back': 'return-to-sender' }],
    };
    for (const [route, [question, answers]] of Object.entries(routes)) {
        for (const [answer, ending] of Object.entries(answers)) {
            const read = start('the-parcel-for-nobody');
            const { world } = read.game;
            const choose = player(world, { npc: route === 'four-mugs' ? null : route, prefer: [`route:${route}`, `${question}:${answer}`] });
            playKamige(read, choose, { solve: true });
            assert.equal(read.state.kamige.chose[question], answer);
            assert.equal(read.state.ending.id, ending);
            assert.equal(read.log.filter(event => event.type === 'scene.opened').length, 15);
            assert.equal(read.state.kamige.solved['noris-account'], 'solved');
            const hearing = `ottolines-account-${route}`;
            assert.equal(read.state.kamige.solved[hearing], 'solved');

            const lost = start('the-parcel-for-nobody');
            playKamige(lost, choose, {
                solve: true,
                until: state => state.kamige.testimony?.id === hearing && Boolean(evidenceFor(state, world)),
            });
            assert.equal(lost.state.status, 'active');
            const before = lost.log.length;
            const patience = lost.state.kamige.testimony.patience;
            assert.ok(Number.isInteger(patience) && patience > 0);
            for (let attempt = 0; attempt < patience && lost.state.status === 'active'; attempt++) {
                lost.state = lost.step(lost.state, present(lost.state, lost.game, {
                    requestId: `wrong-${attempt}`, statement: 'knees', evidence: { fact: 'label-desk-five' },
                }).events);
            }
            assert.equal(lost.state.kamige.solved[hearing], 'failed');
            assert.equal(lost.state.ending.id, ending);
            assert.ok(!lost.log.slice(before).some(event => event.type === 'roll.resolved'));
        }
    }
});

test('Parcel offers Four Mugs at low bonds and separates Yes and Slowly without meter changes', () => {
    const { game, state } = start('the-parcel-for-nobody');
    const { bonded, people, routes, chart } = game.world.sealed.kamige;
    assert.deepEqual([...bonded].sort(), ['miso', 'nori', 'taro']);
    assert.ok(bonded.every(npc => people[npc].age === 'adult'));
    assert.equal(routeOpen(routes.routes.find(route => route.id === 'four-mugs'), state), true);
    for (const npc of ['miso', 'taro', 'nori']) {
        const ask = chart.scenes.flatMap(scene => scene.decisions).find(question => question.id === `${npc}s-question`);
        const close = { ...state, kamige: { ...state.kamige, bonds: { [npc]: { stage: 'close' } } } };
        for (const option of ask.options) assert.equal([...(option.effects ?? []), ...(option.tags ?? [])].length, 0);
        assert.deepEqual(ask.options.filter(option => !option.when || evaluateCondition(option.when, state)).map(option => option.id), ['yes-slowly', 'not-like-that']);
        assert.deepEqual(ask.options.filter(option => !option.when || evaluateCondition(option.when, close)).map(option => option.id), ['yes', 'not-like-that']);
    }
});

test('every Workroom face uses the chosen bundled assistant when art packs are off', () => {
    for (const person of ['miso', 'taro', 'nori']) {
        for (const gender of STORY_GENDERS) {
            const face = workroomFace({ npcId: person }, { [person]: gender }, new Set());
            const prefix = `api/characters/assistants/${person}-${gender}/expressions/`;
            assert.equal(face.url, `${prefix}neutral`);
            assert.equal(face.expressions.flustered, `${prefix}embarrassment`);
            assert.equal(face.expressions.worried, `${prefix}nervousness`);
            assert.equal(Object.keys(face.expressions).length, 12);
        }
    }
    assert.equal(isWorkroomPerson({ npcId: 'ottoline-brannigan' }, {}), true);
    assert.equal(workroomFace({ npcId: 'ottoline-brannigan' }, {}, new Set()), null);
    assert.equal(workroomFace({ npcId: 'miso' }, undefined, new Set()), null);
});

test('the people pack has all twelve expressions for each chosen Workroom face', () => {
    for (const person of ['miso', 'taro', 'nori']) {
        for (const gender of STORY_GENDERS) {
            const face = workroomFace({ npcId: person }, { [person]: gender }, new Set(['people-workroom']));
            const prefix = `api/boxes-and-kitties/art/asset/sc-workroom-${person}-${gender === 'neutral' ? 'neutral-gender' : gender}-`;
            assert.equal(face.url, `${prefix}neutral`);
            assert.equal(Object.keys(face.expressions).length, 12);
            for (const [expression, url] of Object.entries(face.expressions)) assert.equal(url, `${prefix}${expression}`);
        }
    }
});

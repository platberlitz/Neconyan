import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { kamigeBeginEvents, publicKamigeEffects } from '../src/boxes-and-kitties/rules/kamige.js';
import { applyPreview } from '../src/boxes-and-kitties/rules/preview.js';
import { puzzleAuthorEvents } from '../src/boxes-and-kitties/rules/puzzles.js';
import * as tm from '../src/boxes-and-kitties/rules/turn-machine.js';
import { adventureTerms } from '../src/boxes-and-kitties/rules/version.js';
import { publicOutcome, publicRuling } from '../src/boxes-and-kitties/service.js';
import { commitEvents, loadCampaign } from '../src/boxes-and-kitties/store/campaign-store.js';
import { loadFromOneTimeSave } from '../src/boxes-and-kitties/store/continuations.js';
import { appendBatch, buildBatch, genesisHash, readLog } from '../src/boxes-and-kitties/store/events.js';
import { campaignDir, familySlotDir } from '../src/boxes-and-kitties/store/paths.js';
import { createOneTimeSave } from '../src/boxes-and-kitties/store/saves.js';
import { buildChronicle, readArchive, sealCampaign } from '../src/boxes-and-kitties/store/seal.js';
import { campaignSeed } from '../src/boxes-and-kitties/store/secret.js';
import { eventsPath } from '../src/boxes-and-kitties/store/state.js';
import { publicCampaign } from '../src/boxes-and-kitties/store/public.js';
import { publicKamige } from '../src/boxes-and-kitties/store/public-kamige.js';
import { call, startServer } from './boxes-and-kitties-build-run-fixture.js';
import { cardsOf, kamigeWorld, newKamige, playKamige, press, toNextScene } from './boxes-and-kitties-kamige-fixture.js';
import { hearingGame } from './boxes-and-kitties-kamige-hearing-fixture.js';
import { AT, newCampaign } from './boxes-and-kitties-store-fixture.js';

const METER = { id: 1, name: 1, icon: 1, fifths: 1, level: 1 };
const STAGE = { id: 1, label: 1 };
const HINTS = { id: 1, texts: 1, next: { level: 1, costs: [{ type: 1, value: 1 }] } };
const ALLOWED = {
    focus: 1,
    script: 1,
    fights: 1,
    trading: 1,
    chapterOpening: 1,
    myParty: {
        visit: 1,
        roster: [{ id: 1, member: 1, name: 1, reserve: 1, position: 1, patience: { now: 1, max: 1 } }],
        log: [{ visit: 1, person: 1, name: 1, number: 1, player: 1, spoken: 1, prompt: 1, reply: 1, reason: 1, expression: 1, status: 1 }],
    },
    scene: { title: 1, kind: 1, place: 1, present: 1 },
    decision: { prompt: 1 },
    testimony: {
        title: 1, npc: 1, warning: 1, open: 1, patience: { now: 1, max: 1 }, said: { statement: 1, how: 1, text: 1, expression: 1 }, hints: HINTS,
        statements: [{ id: 1, number: 1, text: 1, pressed: 1, broken: 1, marked: 1 }],
    },
    deduction: { question: 1, left: 1, max: 1, people: [{ id: 1, name: 1 }], hints: HINTS },
    verdict: { kind: 1, title: 1, npc: 1, reason: 1, text: 1, expression: 1 },
    meters: [METER],
    bonds: [{
        npc: 1, stage: STAGE, routeType: 1, drift: 1, complicated: 1, condition: 1, closed: 1, last: { title: 1, answer: 1, heart: 1, from: STAGE, to: STAGE }, clue: 1,
        meters: [METER], likes: 1, dislikes: 1,
    }],
    changes: { turn: 1, list: [{ npc: 1, meter: 1, amount: 1, like: 1, dislike: 1, from: STAGE, to: STAGE, scene: 1 }] },
    route: { npc: 1, title: 1 },
};

/** Fails on any key the list above does not name. */
function allow(value, shape, at = 'kamige') {
    if (value === null || shape === 1) return;
    if (Array.isArray(shape)) {
        assert.ok(Array.isArray(value), at);
        value.forEach((entry, index) => allow(entry, shape[0], `${at}[${index}]`));
        return;
    }
    for (const [key, entry] of Object.entries(value)) {
        assert.ok(Object.hasOwn(shape, key), `${at}.${key} is not on the list`);
        allow(entry, shape[key], `${at}.${key}`);
    }
}

const viewOf = ({ game, state }) => publicCampaign({ id: game.campaignId, frozen: {} }, game.world, state);

/** A figure may be told in one place only: the list of what has just happened. The rest of the state must hold none. */
const apartFromChanges = state => JSON.stringify({ ...state, kamige: { ...state.kamige, changes: null } });

/** What only the server may know while `state` is open: every other scene, every goal, condition and answer id. */
function secrets(play) {
    const { chart, talks } = play.game.world.sealed.kamige;
    const { scene, past } = play.state.kamige;
    const ahead = chart.scenes.filter(entry => entry.id !== scene.id && !past.includes(entry.id));
    return [
        ...chart.scenes.map(entry => entry.goal),
        ...ahead.flatMap(entry => [
            entry.title,
            ...entry.decisions.flatMap(decision => [decision.prompt, ...decision.options.map(option => option.label)]),
            ...(talks[entry.id] ?? []).flatMap(line => [line.label, line.gist]),
        ]),
        '"when"', '"chose"', '"decisions"', '"required"', '"sceneCard"', '"next"', 'bk.scenes/1', 'meter.add","meter":"heart","npc":"ada","amount"', '"amount"', 'journal_read',
    ];
}

/** A kamige kept in a real account folder, so its record can be read back the ways the app reads it. */
function storedKamige(root, shadowDir, world = kamigeWorld('short')) {
    const created = newCampaign(root, { world, lengthId: 'short', shadowDir });
    const game = { campaignId: created.id, seed: campaignSeed(campaignDir(root, created.id)), tierId: 'alley-cat', lengthId: 'short', signatureId: 'none', genreId: 'cosmic-horror', world, at: AT };
    const play = { id: created.id, game, step: (state, events) => commitEvents(root, created.id, state, events, { at: AT, shadowDir }) };
    const enabled = [{ type: 'adventure.enabled', turn: 0, data: { ...adventureTerms(), source: 'begin' } }];
    enabled.push(...kamigeBeginEvents(applyPreview(created.state, enabled, AT), game));
    enabled.push(...puzzleAuthorEvents(applyPreview(created.state, enabled, AT), game));
    play.state = play.step(created.state, enabled);
    play.state = play.step(play.state, tm.openingEvents(play.state, game));
    return play;
}

/** Hears the needed line, then stays beside them, so flags and meters both move. */
const warmly = (cards, state) => cards.find(card => card.line?.topic === `line-${state.kamige.scene.id}-must`)
    ?? (state.adventure.talk ? cards.at(-1) : null)
    ?? cards.find(card => card.decision?.option === 'warm')
    ?? cards.find(card => card.kind === 'scene-on')
    ?? cards.find(card => card.kind === 'talk')
    ?? cards[0];

/** Turn history may say which way a meter went, and nothing else about it. */
function onlyDirections(turns, play, where) {
    const effects = turns.flatMap(turn => turn.effects ?? []);
    const meters = effects.filter(effect => effect.type === 'meter.add');
    assert.ok(meters.length, `${where}: a meter moved in these turns`);
    for (const effect of meters) assert.deepEqual(Object.keys(effect).sort(), ['meter', 'npc', 'type', 'up'], where);
    assert.equal(effects.some(effect => effect.type === 'flag.set'), false, where);
    const sent = JSON.stringify(turns);
    for (const secret of secrets(play)) assert.equal(sent.includes(secret), false, `${secret} left the server in ${where}`);
}

describe('The words of a hearing, through the server', () => {
    /** Opens the hearing and presses its second statement; answers with what the table then shows. */
    async function pressed(t, script) {
        const server = await startServer(t);
        server.model.answers.set(null, () => ({ text: 'She turns the lamp down. "I heard nothing, and I will say so again."', model: 'mock' }));
        const { game: { world } } = hearingGame({ edit: sealed => { sealed.kamige.script = script; } });
        const play = storedKamige(server.root, undefined, world);
        press(play, play.state.choices.talks[0]);
        press(play, play.state.choices.offered.find(card => card.line?.topic === 'line-c1s1-must'));
        while (play.state.mode === 'dialogue') press(play, play.state.choices.offered.at(-1));
        const read = async () => (await call(server, 'GET', `/campaigns/${play.id}`)).data.state;
        const choose = async find => {
            const state = await read();
            const answer = await call(server, 'POST', `/campaigns/${play.id}/choose`, { seq: state.seq, choiceId: state.choices.offered.find(find).id });
            assert.ok(answer.status < 300, JSON.stringify(answer.data).slice(0, 300));
        };
        await choose(card => card.kind === 'hearing');
        const asked = server.model.requests.length;
        const before = await read();
        await choose(card => card.press === 's2');
        let after = await read();
        for (let tries = 0; tries < 100 && script === 'live' && !after.kamige.testimony.said.text; tries += 1) {
            await new Promise(resolve => setTimeout(resolve, 20));
            after = await read();
        }
        return { before, after, requests: server.model.requests.slice(asked) };
    }

    it('asks a model once in a story told live, and keeps only its words', async t => {
        const { before, after, requests } = await pressed(t, 'live');
        assert.equal(requests.length, 1);
        assert.match(after.kamige.testimony.said.text, /I heard nothing/);
        assert.equal(after.turn, before.turn);
        assert.deepEqual(after.kamige.testimony.patience, before.kamige.testimony.patience);
        assert.deepEqual(after.kamige.meters, before.kamige.meters);
        assert.deepEqual(after.revealedFacts, before.revealedFacts);
    });

    it('asks no model in a story written ahead', async t => {
        const { after, requests } = await pressed(t, 'ahead');
        assert.equal(requests.length, 0);
        assert.equal(after.kamige.testimony.said.statement, 's2');
        assert.ok(!after.kamige.testimony.said.text);
    });
});

describe('Kamige turn history', () => {
    it('hides amounts, flags and scenes ahead in the turns route, saved copies, loaded runs and finished runs', async t => {
        const server = await startServer(t);
        const { root } = server;
        const play = storedKamige(root);
        while (play.state.kamige.past.length < 2) press(play, warmly(cardsOf(play.state), play.state));
        const raw = play.state.turns.flatMap(turn => turn.effects);
        assert.ok(raw.some(effect => effect.type === 'flag.set') && raw.some(effect => effect.amount), 'the record itself holds what must stay hidden');

        const live = await call(server, 'GET', `/campaigns/${play.id}/turns?limit=50`);
        assert.equal(live.status, 200);
        onlyDirections(live.data.turns, play, 'the turns route');

        const { campaign, world } = loadCampaign(root, play.id);
        await createOneTimeSave(root, { campaign, world, state: play.state, campaignDir: campaignDir(root, play.id), requestId: 'save-1', expectedSeq: play.state.seq, at: AT });
        const slot = JSON.parse(fs.readFileSync(path.join(familySlotDir(root, play.id), 'turns.json'), 'utf8'));
        onlyDirections((slot.data ?? slot).turns, play, 'the saved copy');

        const loaded = await loadFromOneTimeSave(root, { campaignId: play.id, requestId: 'load-1', at: AT });
        const next = { ...play, id: loaded.id, game: { ...play.game, campaignId: loaded.id, seed: campaignSeed(campaignDir(root, loaded.id)) }, state: loadCampaign(root, loaded.id).state };
        next.step = (state, events) => commitEvents(root, loaded.id, state, events, { at: AT });
        const carried = await call(server, 'GET', `/campaigns/${loaded.id}/turns?limit=50`);
        assert.equal(carried.data.turns.length, live.data.turns.length, 'the earlier turns came along');
        onlyDirections(carried.data.turns, next, 'the turns a loaded run carries');

        // A run saved before its history was cleaned still shows none of it.
        const { events } = readLog(eventsPath(campaignDir(root, loaded.id)), loaded.id);
        const begun = structuredClone(events);
        begun[0].data.prefixTurns = structuredClone(play.state.turns);
        const old = buildChronicle({ campaign, world, records: begun, seedReveal: null });
        onlyDirections(old.turns, next, 'a chronicle with raw earlier turns');
        const dated = newCampaign(root, { world, lengthId: 'short' });
        const datedLog = eventsPath(campaignDir(root, dated.id));
        const own = readLog(datedLog, dated.id).events[0].data;
        fs.rmSync(datedLog);
        appendBatch(datedLog, buildBatch({
            head: { seq: 0, hash: genesisHash(dated.id) },
            events: [{ type: 'campaign.begun', turn: 0, data: { ...own, state: begun[0].data.state, prefixTurns: begun[0].data.prefixTurns } }],
            at: AT,
        }));
        const kept = await call(server, 'GET', `/campaigns/${dated.id}/turns?limit=50`);
        assert.equal(kept.status, 200);
        assert.equal(kept.data.turns.length, play.state.turns.length);
        onlyDirections(kept.data.turns, next, 'the turns route with raw earlier turns');
        // The same run, saved in its turn: a save made after a load carries those earlier turns on.
        const again = loadCampaign(root, dated.id);
        await createOneTimeSave(root, { campaign: again.campaign, world, state: again.state, campaignDir: campaignDir(root, dated.id), requestId: 'save-2', expectedSeq: again.state.seq, at: AT });
        const second = JSON.parse(fs.readFileSync(path.join(familySlotDir(root, dated.id), 'turns.json'), 'utf8'));
        assert.equal((second.data ?? second).turns.length, play.state.turns.length);
        onlyDirections((second.data ?? second).turns, next, 'a save made after a load');

        next.state = playKamige(next, warmly).state;
        sealCampaign(root, loaded.id, { at: AT });
        onlyDirections(readArchive(root, loaded.id).chronicle.turns, next, 'the finished run');
    });

    it('never says that a kamige has run past a number of turns', () => {
        const { game, state } = newKamige();
        const campaign = { id: game.campaignId, tierId: game.tierId, lengthId: game.lengthId, frozen: { length: game.lengthId } };
        const long = { ...state, turn: 200 };
        assert.equal(publicCampaign(campaign, game.world, long).state.pastTurnCap, false);
        assert.equal(publicCampaign(campaign, game.world, { ...long, kamige: undefined }).state.pastTurnCap, true, 'a campaign still says so');
    });

    it('cleans the replies to a choice and to an item, in a kamige only', () => {
        const effects = [{ type: 'flag.set', id: 'journal_read' }, { type: 'meter.add', meter: 'heart', npc: 'ada', amount: 2 }];
        const shown = [{ type: 'meter.add', meter: 'heart', npc: 'ada', up: true }];
        for (const clean of [publicRuling, publicOutcome]) {
            assert.deepEqual(clean({ line: 'It is done.', effects }, { kamige: {} }), { line: 'It is done.', effects: shown });
            assert.deepEqual(clean({ line: 'It is done.', effects }, {}), { line: 'It is done.', effects });
            assert.equal(clean(null, { kamige: {} }), null);
        }
        assert.deepEqual(publicKamigeEffects(shown), shown, 'cleaning twice changes nothing');
    });

    it('answers a typed line that would move a meter with the card to press, and saves nothing', async t => {
        const server = await startServer(t);
        const play = storedKamige(server.root);
        press(play, play.state.choices.talks[0]);
        const card = play.state.choices.offered.find(entry => entry.line?.topic === 'line-c1s1-may');
        const reply = await call(server, 'POST', `/campaigns/${play.id}/choose`, { seq: play.state.seq, say: card.text });
        assert.equal(reply.status, 202, JSON.stringify(reply.data).slice(0, 300));
        assert.equal(reply.data.dialogue.pointed.choiceId, card.id);
        assert.match(reply.data.dialogue.pointed.text, /Press that line/);
        assert.equal(reply.data.jobId ?? null, null, 'no model is asked');
        assert.equal(reply.data.ruling, null);
        const { state, ...rest } = reply.data;
        for (const secret of ['"amount"', 'meter.add', 'heart']) assert.equal(JSON.stringify(rest).includes(secret), false, secret);
        assert.equal(loadCampaign(server.root, play.id).state.seq, play.state.seq, 'nothing was written');
        assert.ok(state.choices.offered.some(entry => entry.id === card.id), 'the card is still there to press');
    });

    it('cleans what the server answers to a spoken line, a decision and a gift', async t => {
        const server = await startServer(t);
        // The first scene on the quay, where the first lead hands over a log that Ada wants back.
        const world = structuredClone(kamigeWorld('short'));
        world.sealed.kamige.chart.scenes.find(scene => scene.id === 'c1s1').place = 'saltmere-quay';
        const lead = world.sealed.puzzles.find(puzzle => puzzle.id === 'pz-1');
        lead.steps[1] = { ...lead.steps[1], trigger: { ...lead.steps[1].trigger, type: 'give' }, effects: [{ type: 'flag.set', id: 'journal_read' }] };
        const hides = (reply, stored, where) => {
            // 202: the game has decided and the words are still being written.
            assert.ok([200, 202].includes(reply.status), `${where}: ${reply.status} ${JSON.stringify(reply.data).slice(0, 300)}`);
            assert.ok(stored.some(effect => effect.type === 'flag.set' || effect.amount), `${where}: the record holds something to hide`);
            const { state, ...rest } = reply.data;
            const sent = JSON.stringify(rest);
            for (const secret of ['"amount"', 'flag.set', 'journal_read']) assert.equal(sent.includes(secret), false, `${secret} left the server with ${where}`);
            assert.equal(apartFromChanges(state).includes('"amount"'), false, where);
            return rest;
        };
        const post = async (play, route, body) => {
            const before = play.state.seq;
            const reply = await call(server, 'POST', `/campaigns/${play.id}/${route}`, { seq: before, ...body });
            const effects = readLog(eventsPath(campaignDir(server.root, play.id)), play.id).events
                .filter(event => event.seq > before && event.type === 'effects.applied').flatMap(event => event.data.effects);
            return { reply, effects };
        };
        // A game of its own for each reply, so one still being written never holds up the next.
        const listening = (chart = world) => {
            const play = storedKamige(server.root, undefined, chart);
            press(play, play.state.choices.talks[0]);
            return play;
        };
        const heard = () => {
            const play = listening();
            press(play, play.state.choices.offered.find(card => card.line?.topic === 'line-c1s1-must'));
            if (play.state.adventure.talk) press(play, play.state.choices.offered.at(-1));
            return play;
        };

        const talking = listening();
        const said = await post(talking, 'choose', { choiceId: talking.state.choices.offered.find(card => card.line?.topic === 'line-c1s1-may').id });
        hides(said.reply, said.effects, 'a spoken line');

        // A line that rolls answers with a ruling. The dice differ from game to game, so ask until one goes well: a failure moves Trust.
        const checked = structuredClone(world);
        Object.assign(checked.sealed.kamige.talks.c1s1.find(line => line.id === 'c1s1-may'), {
            check: { skills: ['notice'], band: 'easy', risk: 'low' },
            effects: [{ type: 'meter.add', meter: 'heart', npc: 'ada', amount: 1 }, { type: 'flag.set', id: 'journal_read' }],
        });
        let rolled = null;
        for (let tries = 0; tries < 20 && !rolled?.effects.some(effect => effect.meter === 'heart'); tries++) {
            const asking = listening(checked);
            rolled = await post(asking, 'choose', { choiceId: asking.state.choices.offered.find(card => card.line?.topic === 'line-c1s1-may').id });
        }
        const answered = hides(rolled.reply, rolled.effects, 'a line that rolls');
        // A partial success may cost some trust as well: told as a direction too, never as a figure.
        const [warmer, ...costs] = answered.ruling.effects.filter(effect => effect.type === 'meter.add');
        assert.deepEqual(warmer, { type: 'meter.add', meter: 'heart', npc: 'ada', up: true });
        for (const cost of costs) assert.deepEqual(cost, { type: 'meter.add', meter: 'trust', npc: 'ada', up: false });

        const gift = await post(heard(), 'item', { requestId: 'gift-1', verb: 'give', itemKey: 'pz-1-k1', npc: 'ada' });
        assert.ok(hides(gift.reply, gift.effects, 'a gift').result, 'the reply says what the gift did');

        const deciding = heard();
        const warm = deciding.state.choices.offered.find(card => card.decision?.option === 'warm');
        const decided = await post(deciding, 'choose', { choiceId: warm.id });
        const { ruling } = hides(decided.reply, decided.effects, 'a decision');
        assert.deepEqual(ruling.effects.filter(effect => effect.type === 'meter.add'), [{ type: 'meter.add', meter: 'heart', npc: 'ada', up: true }]);
    });
});

describe('Kamige browser view', () => {
    it('sends only what is on the list, and nothing ahead of the open scene, through a whole game', () => {
        let looked = 0;
        const play = newKamige({ lengthId: 'standard' });
        const look = () => {
            const view = viewOf(play);
            allow(view.state.kamige, ALLOWED);
            assert.equal(typeof view.state.kamige.chapterOpening, 'boolean');
            const sent = JSON.stringify({ ...view, state: JSON.parse(apartFromChanges(view.state)) });
            const told = JSON.stringify(view.state.kamige.changes ?? {});
            for (const secret of secrets(play).filter(entry => !entry.includes('"amount"'))) assert.equal(told.includes(secret), false, `${secret} is told among the changes`);
            for (const secret of secrets(play)) assert.equal(sent.includes(secret), false, `${secret} left the server in ${play.state.kamige.scene.id}`);
            looked++;
        };
        look();
        playKamige(play, (cards, state, step) => {
            look();
            // Steps of seven alone could walk in and out of the same talk for ever.
            return cards[(step * 7 + Math.floor(step / 5)) % cards.length];
        });
        look();
        assert.ok(looked > 30);
    });

    it('shows the open question without its ids or worth', () => {
        const play = newKamige();
        while (!play.state.choices.decision) playOne(play);
        const view = viewOf(play).state;
        assert.deepEqual(view.kamige.decision, { prompt: 'What do you do about c1s1?' });
        const answer = view.choices.offered.find(card => card.kind === 'decision');
        assert.equal(answer.text, 'Stay beside them in c1s1');
        assert.equal(answer.decision, undefined);
        assert.equal(answer.effects, undefined);
    });

    it('tells what just moved, by how much and why, and nothing before it has', () => {
        const world = structuredClone(kamigeWorld('short'));
        const { kamige } = world.sealed;
        kamige.people = { ada: { likes: ['honest'], dislikes: ['formal'], routeType: 'Slow Burn', clues: { noticed: 'She keeps the lamp.' } } };
        kamige.chart.scenes[0].decisions[0].options.forEach(option => { option.effects = []; option.tags = ['honest']; });
        const play = newKamige({ world });
        const campaign = { id: play.game.campaignId, frozen: { tier: 'alley-cat' } };
        const seen = () => publicCampaign(campaign, world, play.state).state.kamige;
        assert.equal(seen().changes, null);
        assert.equal(JSON.stringify(seen()).includes('honest'), false, 'what she likes is a mystery until it shows');
        assert.deepEqual([seen().bonds[0].stage, seen().bonds[0].routeType, seen().bonds[0].clue], [{ id: 'stranger', label: 'Stranger' }, 'Slow Burn', 'She keeps the lamp.']);
        const title = seen().scene.title;
        toNextScene(play);
        const { changes, bonds: [ada] } = seen();
        assert.deepEqual(changes.list.map(({ npc, meter, amount, like, to, scene }) => [npc, meter, amount, like, to?.label ?? null, scene]), [
            ['ada', 'heart', 1, null, null, null], ['ada', null, null, 'honest', null, null], ['ada', null, null, null, 'Noticed', title],
        ]);
        assert.deepEqual([ada.likes, ada.dislikes, ada.last.title, ada.last.to.label, ada.drift], [['honest'], [], title, 'Noticed', 'warming']);
        campaign.frozen.tier = 'feral';
        assert.equal(seen().bonds[1].clue, null, 'the harder difficulties give no clue');
    });

    it('shows meters as fifths, and figures only when asked', () => {
        const play = newKamige();
        play.state.kamige.bonds.ada = { values: { heart: 5, trust: -2 }, condition: null, known: { likes: ['honest'], dislikes: [] } };
        play.state.kamige.story.rumour = 1;
        const plain = publicKamige(play.state, play.game.world);
        assert.deepEqual(plain.meters, [{ id: 'rumour', name: 'Rumour', icon: 'eye', fifths: 0.5, level: 'Low' }]);
        assert.deepEqual(plain.bonds[0].meters.map(meter => meter.fifths), [2.5, 0]);
        assert.deepEqual(plain.bonds[0].stage, { id: 'guarded', label: 'Guarded' });
        const exact = publicKamige(play.state, play.game.world, { exact: true });
        assert.deepEqual(exact.bonds[0].meters.map(meter => meter.value), [5, -2]);
    });

    it('tells a turn\'s meter changes by direction only and drops flags', () => {
        assert.deepEqual(publicKamigeEffects([
            { type: 'flag.set', id: 'journal_read' },
            { type: 'meter.add', meter: 'heart', npc: 'ada', amount: -2 },
            { type: 'resolve', value: -1 },
        ]), [{ type: 'meter.add', meter: 'heart', npc: 'ada', up: false }, { type: 'resolve', value: -1 }]);
    });
});

function playOne(play) {
    let pressed = false;
    try {
        playKamige(play, (cards, state) => {
            if (pressed) throw new Error('one press');
            pressed = true;
            const must = cards.find(card => card.line?.topic === `line-${state.kamige.scene.id}-must`);
            return must ?? (state.adventure.talk ? cards.at(-1) : cardsOf(state).find(card => card.kind === 'talk') ?? cards[0]);
        });
    } catch (error) {
        if (error.message !== 'one press') throw error;
    }
}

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
import { cardsOf, kamigeWorld, newKamige, playKamige, press } from './boxes-and-kitties-kamige-fixture.js';
import { AT, newCampaign } from './boxes-and-kitties-store-fixture.js';

const METER = { id: 1, name: 1, icon: 1, fifths: 1 };
const ALLOWED = {
    focus: 1,
    scene: { title: 1, kind: 1, place: 1, present: 1 },
    decision: { prompt: 1 },
    meters: [METER],
    bonds: [{ npc: 1, stage: 1, condition: 1, meters: [METER], likes: 1, dislikes: 1 }],
    route: 1,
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
function storedKamige(root, shadowDir) {
    const world = kamigeWorld('short');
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

        next.state = playKamige(next, warmly).state;
        sealCampaign(root, loaded.id, { at: AT });
        onlyDirections(readArchive(root, loaded.id).chronicle.turns, next, 'the finished run');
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
});

describe('Kamige browser view', () => {
    it('sends only what is on the list, and nothing ahead of the open scene, through a whole game', () => {
        let looked = 0;
        const play = newKamige({ lengthId: 'standard' });
        const look = () => {
            const view = viewOf(play);
            allow(view.state.kamige, ALLOWED);
            const sent = JSON.stringify(view);
            for (const secret of secrets(play)) assert.equal(sent.includes(secret), false, `${secret} left the server in ${play.state.kamige.scene.id}`);
            looked++;
        };
        look();
        playKamige(play, (cards, state, step) => {
            look();
            return cards[(step * 7) % cards.length];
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

    it('shows meters as fifths, and figures only when asked', () => {
        const play = newKamige();
        play.state.kamige.bonds.ada = { values: { heart: 5, trust: -2 }, condition: null, known: { likes: ['honest'], dislikes: [] } };
        play.state.kamige.story.rumour = 1;
        const plain = publicKamige(play.state, play.game.world);
        assert.deepEqual(plain.meters, [{ id: 'rumour', name: 'Rumour', icon: 'eye', fifths: 1 }]);
        assert.deepEqual(plain.bonds[0].meters.map(meter => meter.fifths), [3, 0]);
        assert.equal(plain.bonds[0].stage, 'guarded');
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

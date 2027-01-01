import test, { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';

import { router } from '../src/endpoints/boxes-and-kitties.js';
import { testing } from '../src/boxes-and-kitties/service.js';
import { LANTERN_BELOW_WORLD } from '../src/boxes-and-kitties/content/the-lantern-below.js';
import {
    parseDraftLines,
    planPlayPuzzle,
    playLeads,
    playPuzzleEvent,
    puzzleDraftModule,
    stockPlayPuzzle,
} from '../src/boxes-and-kitties/modules/puzzle-draft.js';
import { roleForModuleId } from '../src/boxes-and-kitties/model-routing.js';
import { BK_OUTPUT_FLOOR } from '../src/boxes-and-kitties/run-step.js';
import { rollFor } from '../src/boxes-and-kitties/rules/dice.js';
import { advanceOffers } from '../src/boxes-and-kitties/rules/arc.js';
import { answerText, checkPuzzle, hintTexts, puzzleAuthorEvents } from '../src/boxes-and-kitties/rules/puzzles.js';
import { PUZZLES_ADDED_PER_ACT } from '../src/boxes-and-kitties/rules/tables/adventure-v1.js';
import * as tm from '../src/boxes-and-kitties/rules/turn-machine.js';
import { NPC_PATTERNS, PUZZLE_TEXT } from '../src/boxes-and-kitties/worldgen/puzzles.js';
import { buildChronicle } from '../src/boxes-and-kitties/store/seal.js';
import { publicCampaign } from '../src/boxes-and-kitties/store/public.js';
import { buildBatch, genesisHash, STORY_SAFE_EVENT_TYPES } from '../src/boxes-and-kitties/store/events.js';
import { reduceAll } from '../src/boxes-and-kitties/store/reducer.js';
import { commitEvents, loadCampaign, writePersona } from '../src/boxes-and-kitties/store/campaign-store.js';
import { campaignDir, campaignFile, featureRoot } from '../src/boxes-and-kitties/store/paths.js';
import { reasonText } from '../public/scripts/boxes-and-kitties/components/storyteller.js';
import { commit } from './boxes-and-kitties-play-harness.js';
import { adventureGame } from './boxes-and-kitties-puzzle-helpers.js';
import { liveChoiceText } from './boxes-and-kitties-live-choices-mock.js';

const TITLE = 'The Drowned Logbook Page';
const GOAL = 'Someone tore a page from the harbour book. Find out who, and why it mattered.';

/** The Lantern Below with its leads authored, taken through the act break into act 2. */
function actTwo(options = {}) {
    const { game, state: start } = adventureGame(options);
    let state = commit(start, puzzleAuthorEvents(start, game), game);
    const objective = state.clocks.objective;
    state = commit(state, [{ type: 'effects.applied', turn: state.turn, data: { stage: 'outcome', effects: [{ type: 'objective', value: objective.max - objective.now }] } }], game);
    state = commit(state, [{ type: 'act.completed', turn: state.turn, data: { act: state.act, offers: advanceOffers(state), settled: true } }], game);
    state = commit(state, tm.advance(state, game, { seq: state.seq, advanceId: 'hardy' }).events, game);
    assert.equal(state.act, 2);
    return { game, state };
}

/** A whole draft in the module's line format, for the plan's own shape. */
function draftFor(plan, world) {
    const stock = stockPlayPuzzle(plan, world);
    return [
        `pattern: ${plan.pattern}`,
        plan.holder ? `holder: ${plan.holder}` : '',
        `title: ${TITLE}`,
        `goal: ${GOAL}`,
        ...stock.items.map((item, index) => `item${index + 1}: Salt-stiff page number ${index + 1}`),
        ...stock.objects.map((entry, index) => `object${index + 1}: Rusted strongbox`),
        ...stock.steps.map((step, index) => `reveal${index + 1}: Step ${index + 1} of the torn page is behind you now.`),
        ...stock.steps.map((step, index) => `hint${index + 1}: Look where the tide leaves things. | Something you carry belongs with step ${index + 1}.`),
        plan.holder ? 'ask: Ask what the torn page would cost you | They shrug and say the page is worth more than you think.' : '',
    ].filter(Boolean).join('\n');
}

const run = (text, ctx) => puzzleDraftModule.validate(puzzleDraftModule.parse(text, ctx), ctx);

describe('Boxes & Kitties leads authored in play', () => {
    it('plans one lead for a new act from a recorded draw, with ids it may only pick from', () => {
        const { game, state } = actTwo();
        const plan = planPlayPuzzle(state, game);
        assert.equal(plan.id, 'pa-2-1');
        assert.equal(plan.act, 2);
        assert.deepEqual(plan.draws, [{ slot: 'puzzle:2', roll: rollFor(game.seed, game.campaignId, state.turn, 'puzzle:2') }]);
        assert.ok(plan.patterns.includes(plan.pattern));
        const usedHere = Object.values(state.adventure.puzzles).filter(entry => entry.def.act === 2).map(entry => entry.def.pattern);
        for (const pattern of usedHere) assert.ok(!plan.patterns.includes(pattern), 'a shape this act already has is not offered again');
        if (NPC_PATTERNS.includes(plan.pattern)) assert.ok(plan.holders.some(entry => entry.id === plan.holder));
        const act2 = LANTERN_BELOW_WORLD.sealed.acts.find(entry => entry.n === 2).locations;
        for (const holder of plan.holders) assert.ok(act2.includes(LANTERN_BELOW_WORLD.sealed.cast.find(member => member.id === holder.id).location));
        assert.deepEqual(planPlayPuzzle(state, game), plan, 'the same draw every time');
        // None for a world the player wrote, or without the adventure rules.
        assert.equal(planPlayPuzzle(state, { ...game, genreId: 'open-table' }), null);
        assert.equal(planPlayPuzzle({ ...state, adventure: null }, game), null);
        assert.equal(planPlayPuzzle({ ...state, kamige: { script: 'ahead' } }, game), null, 'a kamige written ahead stays as written');
        assert.deepEqual(planPlayPuzzle({ ...state, kamige: { script: 'live' } }, game), plan);
    });

    it('is idempotent per act: once its lead is on the record the act plans no other', () => {
        const { game, state } = actTwo();
        const plan = planPlayPuzzle(state, game);
        const event = playPuzzleEvent(plan, stockPlayPuzzle(plan, game.world), 'stock');
        assert.deepEqual(event.data.draws, plan.draws);
        const planted = commit(state, [event], game);
        assert.equal(planted.adventure.puzzles[plan.id].status, 'hidden');
        assert.deepEqual(playLeads(planted, 2), [plan.id]);
        assert.equal(PUZZLES_ADDED_PER_ACT, 1);
        assert.equal(planPlayPuzzle(planted, game), null);
        assert.deepEqual(commit(planted, [event], game).adventure.puzzles, planted.adventure.puzzles, 'the same event again changes nothing');
        assert.deepEqual(playLeads(planted, 3), [], 'the next act has a budget of its own');
    });

    it('accepts a valid draft: the model words on the code structure, the Answer composed by code', () => {
        const { game, state } = actTwo();
        const plan = planPlayPuzzle(state, game);
        const ctx = { plan, world: game.world };
        const verdict = run(draftFor(plan, game.world), ctx);
        assert.equal(verdict.ok, true, JSON.stringify(verdict.errors));
        const { def, repaired } = verdict.value;
        assert.deepEqual(repaired, []);
        assert.equal(def.id, plan.id);
        assert.equal(def.origin, 'play');
        assert.equal(def.title, TITLE);
        assert.equal(def.goal, GOAL);
        assert.equal(def.pattern, plan.pattern);
        assert.ok(checkPuzzle(def, game.world).ok);
        assert.ok(def.items.every((item, index) => item.key === `${plan.id}-k${index + 1}` && item.name === `Salt-stiff page number ${index + 1}`));
        assert.equal(def.hints[0][0], 'Look where the tide leaves things.');
        const last = def.steps.length - 1;
        assert.equal(hintTexts(def, last, 2)[2], answerText(def, def.steps[last]), 'the third hint is code-made');
        if (plan.holder) assert.equal(def.talk.ask, 'Ask what the torn page would cost you');
        const facts = def.steps.flatMap(entry => entry.effects).filter(effect => effect.type === 'fact.reveal').map(effect => effect.id);
        for (const fact of facts) assert.ok(!plan.usedFacts.includes(fact), 'never a fact another lead already teaches');
    });

    it('repairs a bad draft field by field with stock words, and only ids on offer count', () => {
        const { game, state } = actTwo();
        const plan = planPlayPuzzle(state, game);
        const ctx = { plan, world: game.world };
        const stock = stockPlayPuzzle(plan, game.world);
        const text = draftFor(plan, game.world)
            .replace(/^title: .*$/m, `title: ${'Very long title '.repeat(8)}`)
            .replace(/^pattern: .*$/m, 'pattern: riddle-of-the-sphinx')
            .replace(/^hint1: .*$/m, `hint1: ${'x'.repeat(PUZZLE_TEXT.hint + 5)} | fine`)
            + (plan.holder ? '\nholder: somebody-else' : '');
        const verdict = run(text, ctx);
        assert.equal(verdict.ok, true, JSON.stringify(verdict.errors));
        const { def, repaired } = verdict.value;
        for (const field of ['title', 'pattern', 'hints', ...(plan.holder ? ['holder'] : [])]) assert.ok(repaired.includes(field), field);
        assert.equal(def.title, stock.title, 'the stock title stands in');
        assert.equal(def.pattern, plan.pattern, 'an unknown shape keeps the drawn one');
        assert.equal(def.goal, GOAL, 'a good goal is kept');
        const unhinted = run(draftFor(plan, game.world).replace(/^hint\d: .*\n?/gm, ''), ctx).value.def;
        assert.deepEqual(def.hints, unhinted.hints, 'the hint words fall back to stock as one field');
        assert.notEqual(def.hints[0][1], 'fine');
        assert.ok(checkPuzzle(def, game.world).ok);
        assert.ok(verdict.advisories.includes('repaired:title'));
        // Nothing in the format at all is a parse failure: the step falls back.
        assert.throws(() => puzzleDraftModule.parse('Once upon a time there was a puzzle.', ctx), error => error.errors?.includes('no-draft-keys'));
    });

    it('falls back to the stock lead, and keeps a reasoning-sized budget on the turn-checks role', () => {
        const { game, state } = actTwo();
        const plan = planPlayPuzzle(state, game);
        const fallback = puzzleDraftModule.fallback({ plan, world: game.world });
        assert.deepEqual(fallback.def, stockPlayPuzzle(plan, game.world));
        assert.deepEqual(fallback.repaired, ['stock']);
        assert.ok(checkPuzzle(fallback.def, game.world).ok);
        assert.equal(puzzleDraftModule.role, 'turnChecks');
        assert.equal(roleForModuleId('puzzle-draft'), 'turnChecks');
        assert.ok(puzzleDraftModule.maxTokens >= BK_OUTPUT_FLOOR);
        assert.ok(BK_OUTPUT_FLOOR >= 16384);
        const prompt = JSON.stringify(puzzleDraftModule.buildMessages({ plan, world: game.world, title: 'The Lantern Below' }));
        assert.match(prompt, /pattern: one shape id from the list/);
        for (const pattern of plan.patterns) assert.ok(prompt.includes(`- ${pattern}:`), pattern);
        assert.doesNotMatch(prompt, /\u2014/);
        assert.deepEqual(parseDraftLines('item2: B\nitem1: A\nhint1: n | p\nnope: x').words, { items: ['A', 'B'], hints: [['n', 'p']] });
        // A lead drafted while a story is told never supersedes it.
        assert.ok(STORY_SAFE_EVENT_TYPES.includes('puzzle.authored'));
    });

    it('keeps the solution of a drafted lead out of the browser projection and the Chronicle', () => {
        const { game, state } = actTwo();
        const plan = planPlayPuzzle(state, game);
        const def = run(draftFor(plan, game.world), { plan, world: game.world }).value.def;
        const records = [];
        const keep = (from, events) => {
            const batch = buildBatch({ head: { seq: from?.seq ?? 0, hash: from?.headHash ?? genesisHash(game.campaignId) }, events, at: game.at });
            records.push(...batch.records);
            return reduceAll(batch.records, from);
        };
        let replay = keep(null, [{ type: 'campaign.begun', turn: 0, data: { campaignId: game.campaignId, state: { ...state, turns: [], seq: 0 } } }]);
        replay = keep(replay, [playPuzzleEvent(plan, def, 'model'), { type: 'puzzle.found', turn: state.turn, data: { id: plan.id, turn: state.turn } }]);
        const campaign = { id: game.campaignId, title: 'Lantern', frozen: { tier: 'alley-cat', length: 'standard' } };
        const projected = JSON.stringify(publicCampaign(campaign, game.world, replay));
        assert.ok(projected.includes(TITLE), 'a found lead shows its title');
        const lock = def.steps.at(-1);
        const secrets = [answerText(def, lock), def.hints.at(-1)[1], lock.reveal, '"trigger"', '"routes"', '"draws"'];
        for (const secret of secrets) assert.ok(!projected.includes(secret), `projection leaks ${secret}`);
        const chronicle = JSON.stringify(buildChronicle({ campaign, world: game.world, records, seedReveal: null }));
        for (const secret of [...secrets, def.hints[0][0], TITLE]) assert.ok(!chronicle.includes(secret), `Chronicle leaks ${secret}`);
    });
});

async function startServer(t) {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'neconyan-bk-puzzle-draft-'));
    const accountRoot = path.join(base, 'default-user');
    fs.mkdirSync(accountRoot, { recursive: true });
    const app = express();
    app.use(express.json({ limit: '256kb' }));
    app.use((request, _response, next) => {
        request.user = { profile: { handle: 'default-user' }, directories: { root: accountRoot } };
        next();
    });
    app.use('/api/boxes-and-kitties', router);
    const server = await new Promise(resolve => {
        const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
    });
    const url = `http://127.0.0.1:${server.address().port}/api/boxes-and-kitties`;
    t.after(async () => {
        server.closeAllConnections?.();
        await new Promise(resolve => server.close(resolve));
        await testing.idle();
        testing.setNarrator(null);
        testing.restart();
        fs.rmSync(base, { recursive: true, force: true });
    });
    return { accountRoot, root: featureRoot(accountRoot), url };
}

async function call(url, method, pathname, body) {
    const response = await fetch(url + pathname, {
        method,
        headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
    });
    const type = response.headers.get('content-type') || '';
    return { status: response.status, data: type.includes('json') ? await response.json() : await response.text() };
}

const records = (root, id) => fs.readFileSync(campaignFile(campaignDir(root, id), 'events.jsonl'), 'utf8')
    .split('\n').filter(Boolean).map(line => JSON.parse(line));
const authoredInPlay = (root, id) => records(root, id).filter(record => record.type === 'puzzle.authored' && record.data.source === 'play');
const worldOf = (root, id) => JSON.parse(fs.readFileSync(campaignFile(campaignDir(root, id), 'world.json'), 'utf8'));

/** A Lantern Below campaign standing at the act 1 break. */
async function atActBreak(srv) {
    const begun = await call(srv.url, 'POST', '/begin', {
        scenarioId: 'the-lantern-below', tier: 'alley-cat', length: 'standard', character: { name: 'Pip', archetype: 'scout' }, accept: true,
    });
    assert.equal(begun.status, 201, JSON.stringify(begun.data));
    const id = begun.data.campaignId;
    await testing.idle();
    const loaded = loadCampaign(srv.root, id);
    const { state } = loaded;
    const objective = state.clocks.objective;
    const full = commitEvents(srv.root, id, state, [{ type: 'effects.applied', turn: state.turn, data: { stage: 'outcome', effects: [{ type: 'objective', value: objective.max - objective.now }] } }], { campaign: loaded.campaign });
    const broken = commitEvents(srv.root, id, full, [{ type: 'act.completed', turn: full.turn, data: { act: 1, offers: advanceOffers(full), settled: true } }], { campaign: loaded.campaign });
    assert.equal(broken.phase, 'awaiting-advance');
    return { id, seq: broken.seq };
}

// Three campaigns can be open at once: each one is closed when its check is done.
async function close(srv, id) {
    const view = await call(srv.url, 'GET', `/campaigns/${id}`);
    const out = await call(srv.url, 'POST', `/campaigns/${id}/forfeit`, { seq: view.data.state.seq, confirm: 'forfeit' });
    assert.equal(out.status, 202, JSON.stringify(out.data));
    await testing.idle();
}

test('a new act drafts its lead after the act break answers: model words, else stock, once per act, never in the view', async t => {
    const srv = await startServer(t);
    const asked = [];
    let reply = null;
    let held = null;
    testing.setNarrator({
        binding: { kind: 'profile', profileId: 'draft-mock', fingerprint: 'fp-draft' },
        orchestration: 'off',
        streamStory: false,
        storyCalls: 'single',
        generate: async request => {
            const live = liveChoiceText(request);
            if (live !== null) return { text: live, model: 'mock' };
            const namespace = String(request.stepNamespace || '');
            if (namespace.includes('bk-puzzle-draft')) {
                asked.push(namespace);
                await held?.promise;
                if (reply instanceof Error) throw reply;
                return { text: reply, model: 'mock' };
            }
            return { text: '@narrate: The tide turns under the lighthouse while the lamp burns on above the rocks.', model: 'mock' };
        },
    });

    // The model writes the words; the act break answers before the draft is done.
    const first = await atActBreak(srv);
    held = {};
    held.promise = new Promise(resolve => { held.open = resolve; });
    reply = [`title: ${TITLE}`, `goal: ${GOAL}`, 'hint1: Look where the tide leaves things. | Something washed up matters.'].join('\n');
    const advanced = await call(srv.url, 'POST', `/campaigns/${first.id}/advance`, { seq: first.seq, advanceId: 'hardy' });
    assert.equal(advanced.status, 200, JSON.stringify(advanced.data));
    assert.equal(advanced.data.state.act, 2);
    assert.equal(authoredInPlay(srv.root, first.id).length, 0, 'the act break does not wait for the draft');
    held.open();
    await testing.idle();
    assert.equal(asked.length, 1, 'one model call');
    let planted = authoredInPlay(srv.root, first.id);
    assert.equal(planted.length, 1);
    assert.equal(planted[0].data.words, 'model');
    assert.equal(planted[0].data.puzzle.id, 'pa-2-1');
    assert.equal(planted[0].data.puzzle.title, TITLE);
    assert.equal(planted[0].data.puzzle.hints[0][0], 'Look where the tide leaves things.');
    assert.deepEqual(planted[0].data.draws.map(draw => draw.slot), ['puzzle:2']);
    assert.ok(checkPuzzle(planted[0].data.puzzle, worldOf(srv.root, first.id)).ok);
    const view = JSON.stringify((await call(srv.url, 'GET', `/campaigns/${first.id}`)).data);
    assert.ok(!view.includes(TITLE), 'a hidden lead stays off the table');
    assert.ok(!view.includes('"trigger"'));

    // Idempotent: a repeated advance plants nothing more and asks no model.
    const again = await call(srv.url, 'POST', `/campaigns/${first.id}/advance`, { seq: first.seq, advanceId: 'hardy' });
    assert.equal(again.status, 409);
    await testing.idle();
    assert.equal(authoredInPlay(srv.root, first.id).length, 1);
    assert.equal(asked.length, 1);
    await close(srv, first.id);

    // A model that fails, or a draft that cannot be read, gives the same lead in stock words.
    for (const failing of [new Error('provider down'), 'Once upon a time there was a puzzle.']) {
        held = null;
        reply = failing;
        const camp = await atActBreak(srv);
        const out = await call(srv.url, 'POST', `/campaigns/${camp.id}/advance`, { seq: camp.seq, advanceId: 'hardy' });
        assert.equal(out.status, 200, JSON.stringify(out.data));
        await testing.idle();
        planted = authoredInPlay(srv.root, camp.id);
        assert.equal(planted.length, 1, String(failing));
        assert.equal(planted[0].data.words, 'stock');
        assert.ok(checkPuzzle(planted[0].data.puzzle, worldOf(srv.root, camp.id)).ok);
        await close(srv, camp.id);
    }

    // No model at all: stock words straight away, with no call.
    testing.setNarrator(null);
    const calls = asked.length;
    const offline = await atActBreak(srv);
    const out = await call(srv.url, 'POST', `/campaigns/${offline.id}/advance`, { seq: offline.seq, advanceId: 'hardy' });
    assert.equal(out.status, 200, JSON.stringify(out.data));
    await testing.idle();
    assert.equal(asked.length, calls);
    assert.equal(authoredInPlay(srv.root, offline.id)[0]?.data.words, 'stock');
});

test('when a play lead cannot fit the context window, the stock lead stays and the table surfaces a clear notice', async t => {
    const srv = await startServer(t);
    const leadRequests = [];
    const setMock = limits => testing.setNarrator({
        binding: { kind: 'profile', profileId: 'lead-ctx-mock', fingerprint: 'fp-lead-ctx' },
        orchestration: 'off',
        streamStory: false,
        storyCalls: 'single',
        limits,
        generate: async request => {
            const live = liveChoiceText(request);
            if (live !== null) return { text: live, model: 'mock' };
            if (String(request.stepNamespace || '').includes('bk-puzzle-draft')) {
                leadRequests.push(request);
                return {
                    text: [`title: ${TITLE}`, `goal: ${GOAL}`, 'hint1: Look where the tide leaves things. | Something washed up matters.'].join('\n'),
                    model: 'mock',
                };
            }
            return {
                text: '@narrate: The tide turns under the lighthouse while the brass lamp burns steady over the slick harbour stones and distant gulls.',
                model: 'mock',
            };
        },
    });
    setMock({ context: 32_768, configured: 4096 });

    const longPersona = {
        id: 'wren',
        name: 'Wren Hollow',
        pronouns: 'she/her',
        description: `${'Wren charts every fog bell along the breakwater. '.repeat(1400)}LEAD-PERSONA-TAIL`,
        campaignNotes: 'LEAD-CAMPAIGN-NOTES-TAIL',
        notes: [{ id: 'bells', name: 'Fog bells', description: `${'The southern bell tolls twice for smugglers. '.repeat(80)}LEAD-NOTE-TAIL` }],
    };

    // Tight 32k context cannot hold the whole Persona + 16,384 output floor: stock lead lands and a non-blocking notice explains why.
    const tight = await atActBreak(srv);
    writePersona(campaignDir(srv.root, tight.id), longPersona);
    const advTight = await call(srv.url, 'POST', `/campaigns/${tight.id}/advance`, { seq: tight.seq, advanceId: 'hardy' });
    assert.equal(advTight.status, 200, JSON.stringify(advTight.data));
    await testing.idle();

    assert.equal(leadRequests.length, 0, 'the persona is never silently truncated for a play lead');
    assert.equal(authoredInPlay(srv.root, tight.id)[0]?.data.words, 'stock', 'the stock lead still lands safely');
    const tightView = await call(srv.url, 'GET', `/campaigns/${tight.id}`);
    const notice = tightView.data.storyteller?.notice;
    assert.equal(notice?.step, 'lead');
    assert.equal(notice?.reason, 'context_too_small');
    assert.match(notice?.detail || '', /16384 kept for the reply.*context window is 32768; raise the context size or pick a larger model/);
    assert.match(reasonText(notice.reason, notice.detail, false, notice.step), /stock lead was used/);
    assert.equal(tightView.data.storyteller?.choicesRetry, true, 'players can still recover choices while keeping the lead notice');
    assert.equal(tightView.data.state.choices.offered.length, 0, 'stock choices are not silently substituted when choices fail');
    const rereadTight = await call(srv.url, 'GET', `/campaigns/${tight.id}`);
    assert.equal(rereadTight.data.storyteller?.notice?.step, 'lead');
    assert.equal(rereadTight.data.storyteller?.choicesRetry, true);
    setMock({ context: 1_000_000, configured: 24_576 });
    const recoveredTight = await call(srv.url, 'POST', `/campaigns/${tight.id}/retry-choices`, {});
    assert.equal(recoveredTight.status, 200, JSON.stringify(recoveredTight.data));
    assert.equal(recoveredTight.data.state.choices.live?.source, 'model');
    assert.equal(recoveredTight.data.state.choices.offered.length, 4);
    assert.equal(recoveredTight.data.storyteller?.choicesRetry, undefined);
    await close(srv, tight.id);

    // Wide context sends the full Persona + Scenario Notes and honours a profile output limit above the 16,384 floor.
    setMock({ context: 1_000_000, configured: 24_576 });
    const wide = await atActBreak(srv);
    writePersona(campaignDir(srv.root, wide.id), longPersona);
    const advWide = await call(srv.url, 'POST', `/campaigns/${wide.id}/advance`, { seq: wide.seq, advanceId: 'hardy' });
    assert.equal(advWide.status, 200, JSON.stringify(advWide.data));
    await testing.idle();

    assert.equal(leadRequests.length, 1);
    const promptText = leadRequests[0].messages.map(m => m.content).join('\n');
    assert.ok(promptText.includes('LEAD-PERSONA-TAIL'), 'full Persona description tail reaches the play lead call');
    assert.ok(promptText.includes('LEAD-CAMPAIGN-NOTES-TAIL'), 'campaign notes reach the play lead call');
    assert.ok(promptText.includes('LEAD-NOTE-TAIL'), 'full Scenario Note tail reaches the play lead call');
    assert.equal(leadRequests[0].maxTokens, 24_576, 'higher profile output limit above the 16,384 floor is honoured');
    assert.equal(authoredInPlay(srv.root, wide.id)[0]?.data.words, 'model');
    const wideView = await call(srv.url, 'GET', `/campaigns/${wide.id}`);
    assert.equal(wideView.data.storyteller?.notice ?? null, null, 'no fallback notice when the model drafts the lead');
    await close(srv, wide.id);
});

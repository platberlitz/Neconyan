import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
    advance,
    beginCampaign,
    choose,
    fittedNotice,
    forfeit,
    getArchive,
    getCampaign,
    getSettings,
    putSettings,
    rememberDirectories,
    resume,
    retryOpening,
    subscribe,
    templateNotice,
    testing,
} from '../src/boxes-and-kitties/service.js';
import { BK_OUTPUT_FLOOR, trimCounts } from '../src/boxes-and-kitties/run-step.js';
import { commitEvents, loadCampaign } from '../src/boxes-and-kitties/store/campaign-store.js';
import { campaignDir, featureRoot } from '../src/boxes-and-kitties/store/paths.js';
import { campaignSeed } from '../src/boxes-and-kitties/store/secret.js';
import { liveChoiceText } from './boxes-and-kitties-live-choices-mock.js';

const SECRET = 'sk-test-never-shown-0123456789';
const THINKING = 'First I will consider the act goal, then the beats. '.repeat(300);
const BATTLE_SEED = '52'.repeat(32);
const BATTLE_ENCOUNTER = 'quay-wreckers';

function stepOf(request) {
    return String(request.stepNamespace).replace(/:repair$/, '').split(':').at(-1);
}

// A reasoning model behind the account's current chat connection: long
// thinking first, then the visible reply.
function prose(request) {
    const step = stepOf(request);
    if (step === 'scene-plan') return '- The scene opens on the choice already made.\n- The consequence lands.\n- The room waits.';
    if (step === 'choices') return null;
    const body = ' Thistle crowns rattle along the hedge-wall as the court watches you. The steward lowers his lantern, the wind turns the banners, and every eye in the garden settles on what you do next.';
    return step === 'epilogue' ? `${body}\n@epitaph: Pip wore the thistles and kept the garden honest.` : body;
}

function activeConnection({ configured = 300, context = 200000, fail = false } = {}) {
    const calls = [];
    const runChatProfile = async request => {
        const live = liveChoiceText(request);
        if (live !== null) return { reply: live, text: live, model: 'mock' };
        calls.push(request);
        if (fail) throw new Error(`401 Unauthorized for key ${SECRET}`);
        const text = prose(request);
        if (text === null) return { outcome: 'error', text: '' };
        return { text: `<think>${THINKING}</think>${text}`, reasoning: THINKING, reasoning_content: THINKING, model: 'mock-reasoner' };
    };
    const modules = {
        profiles: {
            captureGenerationBinding(_directories, selection, acknowledgement) {
                assert.equal(selection.kind, 'active');
                assert.equal(acknowledgement.settingsRevision, 7);
                return { kind: 'active', backend: 'chat', fingerprint: 'fp' };
            },
            resolveGenerationProfile() {
                return { backend: 'chat', profile: { id: 'active', api: 'openai', model: 'mock-reasoner', 'secret-id': 'hidden' }, active: { openai_max_tokens: configured }, secretId: SECRET };
            },
            getChatProfileContextLimit: () => context,
        },
        service: { runChatProfile },
        version: { getSettingsRevision: () => 7 },
    };
    return { calls, modules };
}

function account(t, { connected = true } = {}) {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'neconyan-bk-storyteller-'));
    const accountRoot = path.join(base, 'default-user');
    fs.mkdirSync(accountRoot, { recursive: true });
    const settings = connected
        ? { main_api: 'openai', active_generation: { api: 'openai', source: 'openai', model: 'mock-reasoner' } }
        : { main_api: 'openai' };
    fs.writeFileSync(path.join(accountRoot, 'settings.json'), JSON.stringify(settings));
    rememberDirectories(accountRoot, { root: accountRoot });
    t.after(async () => {
        await testing.idle();
        testing.setGenerationModules(null);
        testing.setNarrator(null);
        testing.restart();
        fs.rmSync(base, { recursive: true, force: true });
    });
    return accountRoot;
}

async function begin(accountRoot, scenarioId = 'crown-of-thistles', length = 'short') {
    const result = await beginCampaign(accountRoot, {
        scenarioId,
        tier: 'alley-cat',
        length,
        character: { name: 'Pip', archetype: 'scout' },
        accept: true,
    });
    assert.equal(result.status, 201, JSON.stringify(result.body));
    return result.body.campaignId;
}

async function playToEnd(accountRoot, id) {
    const turns = new Map();
    let sealed = false;
    let epilogue = null;
    const stop = subscribe(accountRoot, id, event => {
        if (event.type === 'sealed') sealed = true;
        const state = event.view?.state;
        for (const turn of state?.turns ?? []) turns.set(turn.n, turn);
        if (state?.epilogue) epilogue = state.epilogue;
    });
    try {
        for (let step = 0; step < 400 && !sealed; step += 1) {
            await testing.idle();
            if (sealed) break;
            const { state } = await getCampaign(accountRoot, id);
            if (state.status !== 'active') continue;
            if (state.phase === 'awaiting-choice') {
                await choose(accountRoot, id, { seq: state.seq, choiceId: state.choices.offered[0].id });
            } else if (state.phase === 'awaiting-advance') {
                await advance(accountRoot, id, { seq: state.seq, advanceId: state.advance.offers[0].id, rest: 0 });
            } else if (state.phase === 'paused-error') {
                await resume(accountRoot, id, { seq: state.seq });
            }
        }
    } finally {
        stop();
    }
    return { turns: [...turns.values()].sort((a, b) => a.n - b.n), sealed, epilogue };
}

function lastBattleBlock(request) {
    const text = request.messages.map(message => String(message.content ?? '')).join('\n');
    const blocks = text.match(/<battle_round_outcome round=[\s\S]*?<\/battle_round_outcome>/g) ?? [];
    return blocks.at(-1) ?? '';
}

function battleStepOf(request) {
    // The writer's module ID comes after the round or closing step.
    return /^bk:[^:]+:battle-\d+-(r\d+|end):battle-(?:narration|impact|aftermath)(?::|$)/.exec(request.stepNamespace)?.[1];
}

function battleConnection() {
    const connection = activeConnection();
    const plain = connection.modules.service.runChatProfile;
    connection.modules.service.runChatProfile = async request => {
        const step = battleStepOf(request);
        if (!step) return plain(request);
        connection.calls.push(request);
        const block = lastBattleBlock(request);
        const mustShow = /^MUST SHOW: (.*)$/m.exec(block)?.[1] ?? '';
        const text = step === 'end' && /\bYield\b/.test(block)
            ? ` The wreckers close a ring around you. You lower your weapon and yield. ${mustShow} Salt water washes over the stones as they lead you from the quay.`
            : ` The hedge-maze shudders under every blow and lantern light jumps across the wet thorns. ${mustShow} Nobody on either side gives an inch.`;
        return { text: `<think>${THINKING}</think>${text}`, reasoning_content: THINKING, model: 'mock-reasoner' };
    };
    return connection;
}

async function beginBattleStory(t, accountRoot) {
    t.diagnostic(`Battle fixture seed: ${BATTLE_SEED}`);
    const randomBytes = crypto.randomBytes;
    let seedUsed = false;
    // The campaign ID and seed both affect the rolls. Leave the seal key random.
    const random = t.mock.method(crypto, 'randomBytes', (size, callback) => {
        if (callback) return randomBytes(size, callback);
        if (size === 13) return Buffer.alloc(size);
        if (size === 32 && !seedUsed) {
            seedUsed = true;
            return Buffer.from(BATTLE_SEED, 'hex');
        }
        return randomBytes(size);
    });
    let id;
    try {
        id = await begin(accountRoot, 'the-lantern-below', 'standard');
    } finally {
        random.mock.restore();
    }
    assert.equal(id, 'a'.repeat(20), `campaign ID for seed ${BATTLE_SEED}`);
    assert.equal(campaignSeed(campaignDir(featureRoot(accountRoot), id)), BATTLE_SEED);
    await testing.idle();
    return id;
}

async function fightOnTheQuay(accountRoot, id) {
    const { state } = await getCampaign(accountRoot, id);
    const encounter = state.choices.encounter;
    assert.equal(encounter?.encounterId, BATTLE_ENCOUNTER, `opening encounter for seed ${BATTLE_SEED}`);
    await choose(accountRoot, id, { seq: state.seq, choiceId: encounter.id });
}

async function playFirstBattle(accountRoot, id) {
    const rounds = [];
    let completed = null;
    let sealed = false;
    let lastView = null;
    const stop = subscribe(accountRoot, id, event => {
        if (event.type === 'sealed') sealed = true;
        if (event.view) lastView = event.view;
        const battle = event.view?.state?.battle;
        if (battle?.narration && !rounds.some(entry => entry.round === battle.round && entry.narration === battle.narration)) {
            rounds.push({ round: battle.round, narration: battle.narration, source: battle.narrationSource });
        }
        completed ??= event.view?.state?.battles?.[0];
    });
    try {
        await fightOnTheQuay(accountRoot, id);
        for (let step = 0; step < 200 && !sealed; step += 1) {
            await testing.idle();
            if (completed || sealed) break;
            let view;
            try {
                view = await getCampaign(accountRoot, id);
            } catch (error) {
                if (error?.code === 'campaign_sealed') {
                    sealed = true;
                    break;
                }
                throw error;
            }
            lastView = view;
            const { state } = view;
            if (state.status !== 'active' || state.battles.length) break;
            assert.equal(state.battle?.encounterId, BATTLE_ENCOUNTER, `active battle for seed ${BATTLE_SEED}`);
            assert.equal(state.phase, 'awaiting-choice', `battle phase for seed ${BATTLE_SEED}`);
            const pick = state.choices.offered[0];
            await choose(accountRoot, id, { seq: state.seq, choiceId: pick.id });
        }
        await testing.idle();
    } finally {
        stop();
    }
    let view = lastView;
    if (!sealed || !view) {
        try {
            view = await getCampaign(accountRoot, id);
        } catch (error) {
            if (error?.code !== 'campaign_sealed' || !lastView) throw error;
            view = lastView;
        }
    }
    completed ??= view?.state?.battles?.[0] ?? lastView?.state?.battles?.[0];
    return { rounds, completed, view };
}

function assertBattleCalls(calls) {
    const battleCalls = calls.filter(call => /:battle-\d+-/.test(call.stepNamespace));
    assert.ok(battleCalls.length >= 1, `battle model calls for seed ${BATTLE_SEED}`);
    for (const call of battleCalls) {
        assert.ok(call.maxTokens >= BK_OUTPUT_FLOOR, `${call.stepNamespace} asked for ${call.maxTokens}; seed ${BATTLE_SEED}`);
    }
}

function assertNoThinking(value) {
    const json = JSON.stringify(value);
    assert.doesNotMatch(json, /First I will consider/);
    assert.doesNotMatch(json, /<think>|<\/think>/);
}

test('settings default to the current Neconyan connection and never show its key', async t => {
    const accountRoot = account(t);
    testing.setGenerationModules(activeConnection().modules);
    const settings = await getSettings(accountRoot);
    assert.deepEqual(settings.values.narrator, { kind: 'active' });
    assert.equal(settings.storyteller.active.label, 'openai · mock-reasoner');
    assert.equal(settings.storyteller.hint, null);
    assert.doesNotMatch(JSON.stringify(settings), new RegExp(SECRET));
});

test('a legacy null narrator reads as the current connection, an explicit none stays offline', async t => {
    const accountRoot = account(t);
    testing.setGenerationModules(activeConnection().modules);
    const first = await getSettings(accountRoot);
    const cleared = await putSettings(accountRoot, { revision: first.revision, patch: { narrator: null } });
    assert.deepEqual(cleared.values.narrator, { kind: 'active' });
    const offline = await putSettings(accountRoot, { revision: cleared.revision, patch: { narrator: { kind: 'none' } } });
    assert.deepEqual(offline.values.narrator, { kind: 'none' });
});

test('Begin and Choose on Crown of Thistles narrate through the current connection with a 16k floor', async t => {
    const accountRoot = account(t);
    const { calls, modules } = activeConnection({ configured: 300 });
    testing.setGenerationModules(modules);
    const id = await begin(accountRoot);
    await testing.idle();
    const opened = await getCampaign(accountRoot, id);
    assert.equal(opened.state.opening.source, 'model');
    assert.equal(opened.storyteller.notice, null);
    assert.ok(calls.some(call => stepOf(call) === 'opening'), 'Begin asked the model for the opening');
    const openingPrompt = calls.find(call => stepOf(call) === 'opening').messages.map(message => String(message.content ?? '')).join('\n');
    assert.match(openingPrompt, /Thistle|thistle/);
    assert.match(openingPrompt, /Premise: \S/, 'the scenario premise reaches the opening');
    assert.match(openingPrompt, /# This act\nAct 1: .+\nGoal: \S/, 'the act goal reaches the opening');
    assert.match(openingPrompt, /Beats to move towards: \S/, 'the scene beats reach the opening');
    assert.match(openingPrompt, /Make it vivid and concrete/);
    await choose(accountRoot, id, { seq: opened.state.seq, choiceId: opened.state.choices.offered[0].id });
    await testing.idle();
    const turned = await getCampaign(accountRoot, id);
    assert.equal(turned.state.turns[0].narrationSource, 'model');
    assert.ok(calls.some(call => stepOf(call) === 'narration'), 'Choose asked the model for the turn');
    for (const call of calls) assert.ok(call.maxTokens >= BK_OUTPUT_FLOOR, `${call.stepNamespace} asked for ${call.maxTokens}`);
    assert.ok(calls.every(call => !('jobContext' in call)));
    assertNoThinking(turned);
    assert.equal(turned.storyteller.notice, null);
});

test('a higher configured output limit is kept, never clamped down', async t => {
    const accountRoot = account(t);
    const { calls, modules } = activeConnection({ configured: 40000 });
    testing.setGenerationModules(modules);
    await begin(accountRoot);
    await testing.idle();
    assert.ok(calls.length >= 1);
    for (const call of calls) assert.equal(call.maxTokens, 40000);
});

test('battle rounds narrate through the current connection', async t => {
    const accountRoot = account(t);
    const { calls, modules } = battleConnection();
    testing.setGenerationModules(modules);
    const id = await beginBattleStory(t, accountRoot);
    const { rounds, completed } = await playFirstBattle(accountRoot, id);
    assert.equal(completed?.encounterId, BATTLE_ENCOUNTER, `a fight was fought with seed ${BATTLE_SEED}`);
    assertBattleCalls(calls);
    assert.ok(rounds.some(entry => entry.source === 'model'), `round sources for seed ${BATTLE_SEED}: ${JSON.stringify(rounds.map(entry => entry.source))}`);
    assertNoThinking(rounds);
});

test('the Chronicle keeps the model narration when a battle ends the campaign', async t => {
    const accountRoot = account(t);
    const { calls, modules } = battleConnection();
    testing.setGenerationModules(modules);
    const id = await beginBattleStory(t, accountRoot);
    const root = featureRoot(accountRoot);
    const { state, campaign } = loadCampaign(root, id);
    const doom = state.clocks.doom;
    // One Health makes Yield available. Taking it fills the last Doom slot.
    commitEvents(root, id, state, [{
        type: 'effects.applied',
        turn: state.turn,
        data: {
            stage: 'outcome',
            effects: [
                { type: 'health', value: 1 - state.sheet.health.now },
                { type: 'doom', value: doom.max - doom.now - 1 },
            ],
        },
    }], { campaign });
    await fightOnTheQuay(accountRoot, id);
    await testing.idle();
    const live = (await getCampaign(accountRoot, id)).state;
    const yieldChoice = live.choices.offered.find(choice => choice.card?.type === 'yield');
    assert.ok(yieldChoice, `Yield was offered for seed ${BATTLE_SEED}`);
    await choose(accountRoot, id, { seq: live.seq, choiceId: yieldChoice.id });
    await testing.idle();

    // Live reads deliberately stop once the final turn has moved to the Chronicle.
    await assert.rejects(getCampaign(accountRoot, id), { code: 'campaign_sealed' });
    const { chronicle, problems, verified } = await getArchive(accountRoot, id);
    assert.equal(verified, true, `archive for seed ${BATTLE_SEED}: ${JSON.stringify(problems)}`);
    assert.equal(chronicle.ending.class, 'defeat');
    assert.deepEqual(chronicle.battles.map(({ encounterId, result, rounds }) => ({ encounterId, result, rounds })), [
        { encounterId: BATTLE_ENCOUNTER, result: 'captured', rounds: 1 },
    ]);
    assertBattleCalls(calls);
    assert.ok(calls.some(call => battleStepOf(call) === 'end'), `closing writer for seed ${BATTLE_SEED}: ${calls.map(call => call.stepNamespace).join(', ')}`);
    const finalTurn = chronicle.turns.at(-1);
    assert.equal(finalTurn.narrationSource, 'model');
    assert.match(finalTurn.narration, /Salt water washes over the stones/);
    assertNoThinking(chronicle);
});

test('the epilogue narrates through the current connection and no thinking leaks', async t => {
    const accountRoot = account(t);
    const { calls, modules } = activeConnection();
    testing.setGenerationModules(modules);
    const id = await begin(accountRoot);
    const run = await playToEnd(accountRoot, id);
    assert.ok(run.sealed);
    assert.ok(calls.some(call => stepOf(call) === 'epilogue'));
    assert.equal(run.epilogue.source, 'model');
    assert.ok(run.turns.every(turn => turn.narrationSource === 'model'), run.turns.map(turn => turn.narrationSource).join(' '));
    assertNoThinking(run);
});

test('no saved connection falls back with an honest no_connection notice', async t => {
    const accountRoot = account(t, { connected: false });
    const { calls, modules } = activeConnection();
    testing.setGenerationModules(modules);
    const settings = await getSettings(accountRoot);
    assert.equal(settings.storyteller.active, null);
    assert.equal(settings.storyteller.hint, 'no_connection');
    const id = await begin(accountRoot);
    await testing.idle();
    const opened = await getCampaign(accountRoot, id);
    assert.equal(opened.state.opening.source, 'template');
    assert.deepEqual(opened.storyteller.notice, { step: 'opening', reason: 'no_connection' });
    await choose(accountRoot, id, { seq: opened.state.seq, choiceId: opened.state.choices.offered[0].id });
    await testing.idle();
    const turned = await getCampaign(accountRoot, id);
    assert.deepEqual(turned.storyteller.notice, { step: 'turn', reason: 'no_connection' });
    assert.equal(calls.length, 0);
});

test('a provider error falls back with model_error and never shows the key', async t => {
    const accountRoot = account(t);
    const { calls, modules } = activeConnection({ fail: true });
    testing.setGenerationModules(modules);
    const id = await begin(accountRoot);
    await testing.idle();
    const opened = await getCampaign(accountRoot, id);
    assert.ok(calls.length >= 1);
    assert.equal(opened.state.opening.source, 'template');
    // The player sees the provider's own words, with the key redacted.
    assert.deepEqual(opened.storyteller.notice, { step: 'opening', reason: 'model_error', detail: '401 Unauthorized for key [redacted]' });
    assert.doesNotMatch(JSON.stringify(opened), new RegExp(SECRET));
});

test('offline preview never calls a model and says so', async t => {
    const accountRoot = account(t);
    const { calls, modules } = activeConnection();
    testing.setGenerationModules(modules);
    const settings = await getSettings(accountRoot);
    await putSettings(accountRoot, { revision: settings.revision, patch: { narrator: { kind: 'none' } } });
    const id = await begin(accountRoot);
    await testing.idle();
    const opened = await getCampaign(accountRoot, id);
    assert.equal(opened.state.opening.source, 'template');
    assert.equal(opened.storyteller.openingPending, false);
    assert.deepEqual(opened.storyteller.notice, { step: 'opening', reason: 'offline_mode' });
    assert.equal(calls.length, 0);
});

test('an uncaught opening job failure records a notice, redacts secrets and pushes an SSE update', async t => {
    const accountRoot = account(t);
    const { modules } = activeConnection();
    testing.setGenerationModules(modules);
    testing.failJobs('opening', 1, 'provider_error', `502 upstream failed for Bearer ${SECRET}`);

    const begun = await beginCampaign(accountRoot, {
        scenarioId: 'crown-of-thistles',
        tier: 'alley-cat',
        length: 'short',
        character: { name: 'Pip', archetype: 'scout' },
        accept: true,
    });
    assert.equal(begun.status, 201, JSON.stringify(begun.body));
    const id = begun.body.campaignId;
    const events = [];
    const unsubscribe = subscribe(accountRoot, id, event => events.push(event));
    t.after(unsubscribe);

    await testing.idle();
    const opened = await getCampaign(accountRoot, id);
    assert.equal(opened.state.opening.source, 'template');
    assert.equal(opened.storyteller.openingPending, false);
    assert.equal(opened.storyteller.notice?.step, 'opening');
    assert.equal(opened.storyteller.notice?.reason, 'provider_error');
    assert.match(opened.storyteller.notice?.detail ?? '', /Bearer \[redacted\]/);
    assert.doesNotMatch(JSON.stringify(opened), new RegExp(SECRET));

    const pushed = events.filter(event => event.type === 'state' && event.view?.storyteller?.notice?.step === 'opening');
    assert.ok(pushed.length >= 1, 'failure must emit an SSE state update carrying the fallback notice');
    assert.equal(pushed.at(-1).view.storyteller.openingPending, false);
});

test('after a server restart clears notices, a template opening still reports an honest fallback notice', async t => {
    const accountRoot = account(t);
    const { modules } = activeConnection({ fail: true });
    testing.setGenerationModules(modules);
    const id = await begin(accountRoot);
    await testing.idle();

    // Simulate a server restart clearing the in-memory notice map.
    testing.restart();
    const reopened = await getCampaign(accountRoot, id);
    assert.equal(reopened.state.opening.source, 'template');
    assert.equal(reopened.storyteller.openingPending, false);
    assert.deepEqual(reopened.storyteller.notice, { step: 'opening', reason: 'opening_fallback' });

    const settings = await getSettings(accountRoot);
    await putSettings(accountRoot, { revision: settings.revision, patch: { narrator: { kind: 'none' } } });
    const offlineView = await getCampaign(accountRoot, id);
    assert.deepEqual(offlineView.storyteller.notice, { step: 'opening', reason: 'offline_mode' });
});

test('openingPending is true while the opening model call runs and flips false once it settles', async t => {
    const accountRoot = account(t);
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    const base = activeConnection();
    const modules = {
        ...base.modules,
        service: {
            runChatProfile: async request => {
                if (stepOf(request) === 'opening') await gate;
                return base.modules.service.runChatProfile(request);
            },
        },
    };
    testing.setGenerationModules(modules);

    try {
        const begun = await beginCampaign(accountRoot, {
            scenarioId: 'crown-of-thistles',
            tier: 'alley-cat',
            length: 'short',
            character: { name: 'Pip', archetype: 'scout' },
            accept: true,
        });
        assert.equal(begun.status, 201, JSON.stringify(begun.body));
        const id = begun.body.campaignId;
        assert.equal(begun.body.state.opening.source, 'template');
        assert.equal(begun.body.campaign.storyteller.openingPending, true);
        assert.equal(begun.body.campaign.storyteller.notice, null);

        const during = await getCampaign(accountRoot, id);
        assert.equal(during.storyteller.openingPending, true);
        assert.equal(during.storyteller.notice, null);

        // Retrying while already running is rejected with 409.
        await assert.rejects(
            retryOpening(accountRoot, id),
            error => error.status === 409 && error.code === 'opening_pending',
        );

        const events = [];
        const unsubscribe = subscribe(accountRoot, id, event => events.push(event));
        t.after(unsubscribe);

        release();
        await testing.idle();

        const settled = await getCampaign(accountRoot, id);
        assert.equal(settled.state.opening.source, 'model');
        assert.equal(settled.storyteller.openingPending, false);
        assert.equal(settled.storyteller.notice, null);
        const livePush = events.find(event => event.type === 'state' && event.view?.state?.opening?.source === 'model');
        assert.ok(livePush, 'SSE pushed the live model opening');
        assert.equal(livePush.view.storyteller.openingPending, false);
    } finally {
        release();
    }
});

test('retryOpening retries a template opening and rejects narrated or archived campaigns', async t => {
    const accountRoot = account(t);
    let shouldFail = true;
    const base = activeConnection();
    const modules = {
        ...base.modules,
        service: {
            runChatProfile: async request => {
                if (shouldFail) throw new Error('503 temporary outage');
                return base.modules.service.runChatProfile(request);
            },
        },
    };
    testing.setGenerationModules(modules);

    const id = await begin(accountRoot);
    await testing.idle();
    const failed = await getCampaign(accountRoot, id);
    assert.equal(failed.state.opening.source, 'template');
    assert.equal(failed.storyteller.openingPending, false);
    assert.equal(failed.storyteller.notice?.step, 'opening');

    // Recover connection and retry opening.
    shouldFail = false;
    const retried = await retryOpening(accountRoot, id);
    assert.equal(retried.status, 202);
    assert.equal(retried.body.storyteller.openingPending, true);
    await testing.idle();

    const narrated = await getCampaign(accountRoot, id);
    assert.equal(narrated.state.opening.source, 'model');
    assert.equal(narrated.storyteller.openingPending, false);
    assert.equal(narrated.storyteller.notice, null);

    // Already narrated -> 409.
    await assert.rejects(
        retryOpening(accountRoot, id),
        error => error.status === 409 && error.code === 'opening_already_narrated',
    );

    // Archived (forfeited) template campaign -> 409.
    shouldFail = true;
    const id2 = await begin(accountRoot);
    await testing.idle();
    const failed2 = await getCampaign(accountRoot, id2);
    await forfeit(accountRoot, id2, { seq: failed2.state.seq, confirm: 'forfeit' });
    await testing.idle();
    await assert.rejects(
        retryOpening(accountRoot, id2),
        error => error.status === 409 && error.code === 'campaign_sealed',
    );
});

test('the notice scan skips good steps and finds a later template, in either order', () => {
    const good = (type, data = {}) => ({ type, data: { source: 'model', verify: { errors: [], advisories: [] }, ...data } });
    const stock = (type, detail = 'HTTP 503: Upstream overloaded') => ({ type, data: { source: 'template', verify: { errors: ['provider'], advisories: [], detail } } });
    assert.deepEqual(templateNotice([good('turn.narrated'), stock('epilogue.narrated')]), { step: 'ending', reason: 'model_error', detail: 'HTTP 503: Upstream overloaded' });
    assert.deepEqual(templateNotice([stock('turn.narrated'), good('epilogue.narrated')]), { step: 'turn', reason: 'model_error', detail: 'HTTP 503: Upstream overloaded' });
    assert.equal(templateNotice([good('turn.narrated'), good('epilogue.narrated')]), null);
    const partial = good('turn.narrated', { verify: { errors: ['provider'], advisories: [], partial: { stage: 'narration-continuation', errors: ['provider'], detail: 'HTTP 503: Upstream overloaded' } } });
    assert.deepEqual(templateNotice([partial, good('epilogue.narrated')]), { step: 'turn', reason: 'model_error', partial: 'narration-continuation', detail: 'HTTP 503: Upstream overloaded' });
    assert.equal(templateNotice([partial, stock('epilogue.narrated')]).step, 'ending', 'a wholly template step outranks a partial one');
});

test('what a prompt left out to fit the context window is told plainly and never holds the turn', async () => {
    const fitted = trimmed => ({ type: 'turn.narrated', data: { source: 'model', verify: { errors: [], advisories: [], trimmed } } });
    assert.deepEqual(trimCounts(['lore', 'lore', 'summary', 'prose-craft']), { lore: 2, summary: 1, 'prose-craft': 1 });
    assert.equal(trimCounts([]), null);
    const notice = fittedNotice([fitted({ summary: 3, lore: 2, 'recent-turn': 1, 'prose-craft': 1 })]);
    assert.deepEqual(notice, {
        step: 'turn',
        reason: 'context_trimmed',
        detail: 'the 3 oldest Story so far entries, the oldest recent turn, the 2 lowest-ranked lorebook entries',
    });
    assert.equal(fittedNotice([fitted({ 'prose-craft': 1, 'banned-names': 1 })]), null, 'style guidance alone is not story left out');
    assert.equal(templateNotice([fitted({ summary: 1 })]), null, 'a fitted reply is not a template fallback');
    const { reasonText } = await import('../public/scripts/boxes-and-kitties/components/storyteller.js');
    assert.equal(
        reasonText(notice.reason, notice.detail),
        'To fit the model context window, this part left out the 3 oldest Story so far entries, the oldest recent turn, the 2 lowest-ranked lorebook entries. Raise the context size or pick a larger model to send everything.',
    );
});

test('a good final turn followed by a failing epilogue is reported and kept in the Chronicle', async t => {
    const accountRoot = account(t);
    const { calls, modules } = activeConnection();
    const answer = modules.service.runChatProfile;
    modules.service.runChatProfile = async request => {
        if (stepOf(request) === 'epilogue') {
            calls.push(request);
            throw Object.assign(new Error(`Upstream overloaded for ${SECRET}`), { providerStatus: 503 });
        }
        return answer(request);
    };
    testing.setGenerationModules(modules);
    const id = await begin(accountRoot);
    const run = await playToEnd(accountRoot, id);
    assert.ok(run.sealed);
    assert.ok(calls.some(call => stepOf(call) === 'epilogue'), 'the ending was asked');
    assert.equal(run.epilogue.source, 'template');
    const { chronicle } = await getArchive(accountRoot, id);
    assert.deepEqual(chronicle.epilogue.notice, { step: 'ending', reason: 'model_error', detail: 'HTTP 503: Upstream overloaded for [redacted]' });
    assert.equal(run.turns.at(-1).narrationSource, 'model', 'the final turn itself stayed model-written');
    assert.doesNotMatch(JSON.stringify(chronicle), new RegExp(SECRET));
});

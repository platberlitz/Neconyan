import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
    beginCampaign,
    choose,
    getCampaign,
    rememberDirectories,
    skipNarration,
    subscribe,
    testing,
} from '../src/boxes-and-kitties/service.js';
import { DEFAULT_JOB_STALL_TIMEOUT_MS } from '../src/boxes-and-kitties/jobs.js';
import { liveChoiceText } from './boxes-and-kitties-live-choices-mock.js';

function account(t) {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'neconyan-bk-progress-'));
    const accountRoot = path.join(base, 'default-user');
    fs.mkdirSync(accountRoot, { recursive: true });
    fs.writeFileSync(path.join(accountRoot, 'settings.json'), JSON.stringify({
        main_api: 'openai',
        active_generation: { api: 'openai', source: 'openai', model: 'mock-slow' },
    }));
    rememberDirectories(accountRoot, { root: accountRoot });
    t.after(async () => {
        testing.setStallTimeoutMs(DEFAULT_JOB_STALL_TIMEOUT_MS);
        testing.restart();
        await testing.idle();
        testing.setGenerationModules(null);
        testing.setNarrator(null);
        fs.rmSync(base, { recursive: true, force: true });
    });
    return accountRoot;
}

function makeModules(runChatProfile) {
    return {
        profiles: {
            captureGenerationBinding() {
                return { kind: 'active', backend: 'chat', fingerprint: 'fp' };
            },
            resolveGenerationProfile() {
                return { backend: 'chat', profile: { id: 'active', api: 'openai', model: 'mock-slow' }, active: { openai_max_tokens: 400 }, secretId: '' };
            },
            getChatProfileContextLimit: () => 128000,
        },
        service: {
            runChatProfile: async request => {
                const live = liveChoiceText(request);
                if (live !== null) return { reply: live, text: live, model: 'mock' };
                return runChatProfile(request);
            },
        },
        version: { getSettingsRevision: () => 3 },
    };
}

function stepOf(request) {
    return String(request.stepNamespace || '').replace(/:repair$/, '').split(':').at(-1);
}

async function startCampaign(accountRoot) {
    const result = await beginCampaign(accountRoot, {
        scenarioId: 'crown-of-thistles',
        tier: 'alley-cat',
        length: 'short',
        character: { name: 'Pip', archetype: 'scout' },
        accept: true,
    });
    assert.equal(result.status, 201, JSON.stringify(result.body));
    return result.body.campaignId;
}

test('default job stall timeout is locked at 300 seconds (300_000 ms)', () => {
    assert.equal(DEFAULT_JOB_STALL_TIMEOUT_MS, 300_000);
    assert.equal(testing.getStallTimeoutMs(), 300_000);
});

test('emits live progress events during turn narration and clears progress when done', async t => {
    const accountRoot = account(t);
    let releaseTurn;
    const turnStarted = new Promise(resolve => { releaseTurn = resolve; });
    let holdTurn;
    const turnGate = new Promise(resolve => { holdTurn = resolve; });

    testing.setGenerationModules(makeModules(async request => {
        const step = stepOf(request);
        if (step === 'scene-plan') return { text: '- Scene lands cleanly.' };
        if (step === 'choices') return { outcome: 'error', text: '' };
        if (step === 'narration') {
            releaseTurn();
            await turnGate;
        }
        return { text: '@narrate: The lantern swings as Pip steps across the wet flagstones and listens to the courtyard murmur.' };
    }));

    const id = await startCampaign(accountRoot);
    await testing.idle();

    const progressEvents = [];
    const unsubscribe = subscribe(accountRoot, id, event => {
        if (event.type === 'progress') progressEvents.push(event.progress);
    });
    t.after(unsubscribe);

    const viewBefore = await getCampaign(accountRoot, id);
    const choiceId = viewBefore.state.choices.offered[0].id;
    const picked = await choose(accountRoot, id, { seq: viewBefore.state.seq, choiceId });
    assert.equal(picked.status, 202);

    await turnStarted;
    const liveView = await getCampaign(accountRoot, id);
    assert.ok(liveView.storyteller.progress, 'view exposes live storyteller.progress while working');
    assert.equal(typeof liveView.storyteller.progress.label, 'string');
    assert.ok(progressEvents.length >= 1, 'subscribe receives progress events');

    holdTurn();
    await testing.idle();

    const settled = await getCampaign(accountRoot, id);
    assert.equal(settled.state.pending, null);
    assert.equal(settled.storyteller.progress, null, 'progress clears once settled');
    assert.equal(settled.state.turns.at(-1).narrationSource, 'model');
});

test('skipNarration aborts hung narration, keeps the settled roll, and settles with house template', async t => {
    const accountRoot = account(t);
    let releaseTurn;
    const turnStarted = new Promise(resolve => { releaseTurn = resolve; });
    let aborted = false;

    testing.setGenerationModules(makeModules(async request => {
        const step = stepOf(request);
        if (step === 'opening') {
            return { text: '@narrate: Rain taps the bramble arch while the court waits for Pip.' };
        }
        if (step === 'scene-plan') return { text: '- Scene plan.' };
        if (step === 'choices') return { outcome: 'error', text: '' };
        if (step === 'narration') {
            releaseTurn();
            await new Promise((_resolve, reject) => {
                if (request.signal?.aborted) {
                    aborted = true;
                    reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
                    return;
                }
                request.signal?.addEventListener('abort', () => {
                    aborted = true;
                    reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
                }, { once: true });
            });
        }
        return { text: '@narrate: Fallback.' };
    }));

    const id = await startCampaign(accountRoot);
    await testing.idle();

    const before = await getCampaign(accountRoot, id);
    const choiceId = before.state.choices.offered[0].id;
    const picked = await choose(accountRoot, id, { seq: before.state.seq, choiceId });
    assert.equal(picked.status, 202);
    assert.equal(picked.body.state.pending?.kind, 'turn');
    const chosenTurn = picked.body.state.turn;

    await turnStarted;
    const skippedRes = await skipNarration(accountRoot, id);
    assert.equal(skippedRes.status, 200);
    const skippedView = skippedRes.body;
    await testing.idle();

    assert.equal(aborted, true, 'skipNarration aborts the in-flight model call');
    assert.equal(skippedView.state.pending, null);
    assert.equal(skippedView.storyteller.progress, null);
    assert.equal(skippedView.storyteller.notice?.reason, 'skipped');
    const afterTurn = skippedView.state.turns.at(-1);
    assert.ok(afterTurn, 'settled turn is committed after skip');
    assert.equal(afterTurn.n, chosenTurn);
    assert.ok(afterTurn.chosen, 'settled chosen action is preserved');
    assert.ok(afterTurn.outcome, 'settled roll outcome is preserved');
    assert.equal(afterTurn.narrationSource, 'template');
    assert.ok(afterTurn.narration.length > 0);
});

test('hung model call aborts at stall timeout and settles with timeout reason', async t => {
    const accountRoot = account(t);
    let aborted = false;

    testing.setGenerationModules(makeModules(async request => {
        const step = stepOf(request);
        if (step === 'opening') {
            return { text: '@narrate: The lantern burns steadily above the hedge.' };
        }
        if (step === 'choices') return { outcome: 'error', text: '' };
        await new Promise((_resolve, reject) => {
            request.signal?.addEventListener('abort', () => {
                aborted = true;
                reject(Object.assign(new Error('Timed out'), { name: 'AbortError' }));
            }, { once: true });
        });
        return { text: '' };
    }));

    const id = await startCampaign(accountRoot);
    await testing.idle();

    testing.setStallTimeoutMs(120);
    const before = await getCampaign(accountRoot, id);
    await choose(accountRoot, id, { seq: before.state.seq, choiceId: before.state.choices.offered[0].id });
    await testing.idle();

    const settled = await getCampaign(accountRoot, id);
    assert.equal(aborted, true, 'stall timer aborts hung job');
    assert.equal(settled.state.pending?.jobId ?? null, null, 'campaign is no longer stuck waiting on a job');
    assert.equal(settled.state.phase, 'paused-error', 'the turn waits for Retry instead of template prose');
    assert.equal(settled.storyteller.progress, null);
    assert.equal(settled.storyteller.notice?.reason, 'timeout');
    assert.equal(settled.storyteller.notice?.retry, true);
    assert.notEqual(settled.state.turns.at(-1)?.narrationSource, 'template');
});

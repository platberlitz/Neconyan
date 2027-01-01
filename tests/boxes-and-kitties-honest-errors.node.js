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
    resume,
    skipNarration,
    testing,
} from '../src/boxes-and-kitties/service.js';
import { fallbackReason } from '../src/boxes-and-kitties/run-step.js';

const SECRET = 'sk-test-never-shown-honest-0123456789';

function stepOf(request) {
    return String(request.stepNamespace).replace(/:repair$/, '').split(':').at(-1);
}

function reply(request) {
    const ns = String(request.stepNamespace ?? '');
    const step = stepOf(request);
    if (step === 'scene-plan') return '- The choice lands.\n- The room answers.';
    if (ns.includes('bk-reword:')) {
        const promptText = (request.messages ?? []).map(m => String(m.content ?? '')).join('\n');
        const count = (promptText.match(/^\d+\s+\|/gm) ?? []).length || 2;
        return Array.from({ length: count }, (_, i) => `${i + 1} | Try a freshly phrased tactic for card ${i + 1} right now`).join('\n');
    }
    if (step === 'choices' || ns.includes(':offer:') || ns.includes(':scene:')) {
        return '1 | stealth | difficult | high | harm, exposure | progress | Slip along the wet pilings beneath the harbour quay\n2 | notice | easy | low | time | info | Study the lantern reflections for signs of a lookout\n3 | lore | standard | medium | exposure | info | Match the stamped dock crates against the customs register\n4 | tinker | standard | medium | time | loot | Test the rusted iron latch beside the cellar stairs';
    }
    return ' Rain beads on the lantern glass while the archivist turns the register towards you, and the clock above the stacks ticks once, loud as a dropped coin.';
}

function connection() {
    const calls = [];
    const control = { failTurns: false };
    const runChatProfile = async request => {
        calls.push(request);
        if (control.failTurns && stepOf(request) !== 'scene-plan' && stepOf(request) !== 'choices') {
            throw Object.assign(new Error(`Upstream overloaded for ${SECRET}`), { providerStatus: 503 });
        }
        const text = reply(request);
        if (text === null) return { outcome: 'error', text: '' };
        return { text, model: 'mock-storyteller' };
    };
    const modules = {
        profiles: {
            captureGenerationBinding: () => ({ kind: 'active', backend: 'chat', fingerprint: 'fp' }),
            resolveGenerationProfile: () => ({ backend: 'chat', profile: { id: 'active', api: 'openai', model: 'mock-storyteller', 'secret-id': 'hidden' }, active: { openai_max_tokens: 300 }, secretId: SECRET }),
            getChatProfileContextLimit: () => 200000,
        },
        service: { runChatProfile },
        version: { getSettingsRevision: () => 7 },
    };
    return { calls, control, modules };
}

function account(t, { connected = true } = {}) {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'neconyan-bk-honest-'));
    const accountRoot = path.join(base, 'default-user');
    fs.mkdirSync(accountRoot, { recursive: true });
    const settings = connected
        ? { main_api: 'openai', active_generation: { api: 'openai', source: 'openai', model: 'mock-storyteller' } }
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

async function begin(accountRoot) {
    const result = await beginCampaign(accountRoot, {
        scenarioId: 'the-lantern-below',
        tier: 'alley-cat',
        length: 'short',
        character: { name: 'Pip', archetype: 'scout' },
        accept: true,
    });
    assert.equal(result.status, 201, JSON.stringify(result.body));
    return result.body.campaignId;
}

test('reasons separate broken table rules from a silent model', () => {
    assert.equal(fallbackReason(['no-model']), 'no_connection');
    assert.equal(fallbackReason(['timeout']), 'timeout');
    assert.equal(fallbackReason(['provider']), 'model_error');
    assert.equal(fallbackReason(['json-leak', 'j3:outcome_shown']), 'checks_failed');
    assert.equal(fallbackReason([]), 'model_error');
});

test('a failed turn pauses with an honest notice and Retry tells it with the same roll', async t => {
    const accountRoot = account(t);
    const { calls, control, modules } = connection();
    testing.setGenerationModules(modules);
    const id = await begin(accountRoot);
    await testing.idle();
    const opened = await getCampaign(accountRoot, id);
    assert.equal(opened.state.opening.source, 'model');

    control.failTurns = true;
    await choose(accountRoot, id, { seq: opened.state.seq, choiceId: opened.state.choices.offered[0].id });
    await testing.idle();
    const paused = await getCampaign(accountRoot, id);
    assert.equal(paused.state.phase, 'paused-error', 'the turn waits for Retry instead of template prose');
    assert.equal(paused.storyteller.notice.step, 'turn');
    assert.equal(paused.storyteller.notice.retry, true);
    assert.ok(['model_error', 'provider_error'].includes(paused.storyteller.notice.reason), paused.storyteller.notice.reason);
    assert.doesNotMatch(JSON.stringify(paused), new RegExp(SECRET));
    const toldBefore = (paused.state.turns ?? []).filter(turn => turn.narration);
    assert.equal(toldBefore.length, 0, 'no house-template narration is committed for the failed turn');
    const rollBefore = JSON.stringify(paused.state.pending ?? null);

    control.failTurns = false;
    const before = calls.length;
    await resume(accountRoot, id, { seq: paused.state.seq });
    await testing.idle();
    const told = await getCampaign(accountRoot, id);
    assert.ok(calls.length > before, 'Retry asked the model again');
    assert.notEqual(told.state.phase, 'paused-error');
    assert.equal(told.storyteller.notice, null, 'the honest error clears once the turn is told');
    const turn = told.state.turns.at(-1);
    assert.equal(turn.narrationSource, 'model');
    assert.ok(rollBefore.length > 0);
});

test('with no connection the sample table still tells the turn and says so', async t => {
    const accountRoot = account(t, { connected: false });
    const { calls, modules } = connection();
    testing.setGenerationModules(modules);
    const id = await begin(accountRoot);
    await testing.idle();
    const opened = await getCampaign(accountRoot, id);
    await choose(accountRoot, id, { seq: opened.state.seq, choiceId: opened.state.choices.offered[0].id });
    await testing.idle();
    const turned = await getCampaign(accountRoot, id);
    assert.notEqual(turned.state.phase, 'paused-error');
    assert.deepEqual(turned.storyteller.notice, { step: 'turn', reason: 'no_connection' });
    assert.equal(calls.length, 0);
});

test('a held turn can settle as the plain report of the same roll', async t => {
    const accountRoot = account(t);
    const { control, modules } = connection();
    testing.setGenerationModules(modules);
    const id = await begin(accountRoot);
    await testing.idle();
    const opened = await getCampaign(accountRoot, id);
    control.failTurns = true;
    await choose(accountRoot, id, { seq: opened.state.seq, choiceId: opened.state.choices.offered[0].id });
    await testing.idle();
    const paused = await getCampaign(accountRoot, id);
    assert.equal(paused.state.phase, 'paused-error');
    const settled = await skipNarration(accountRoot, id);
    assert.equal(settled.status, 200);
    await testing.idle();
    const after = await getCampaign(accountRoot, id);
    assert.equal(after.state.phase, 'awaiting-choice');
    assert.deepEqual(after.storyteller.notice, { step: 'turn', reason: 'skipped' });
    const turn = after.state.turns.at(-1);
    assert.equal(turn.narrationSource, 'template', 'the player chose the plain report, so it is labelled as such');
});

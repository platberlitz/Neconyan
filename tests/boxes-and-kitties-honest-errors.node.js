import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
    beginCampaign,
    choose,
    forfeit,
    getCampaign,
    rememberDirectories,
    reroll,
    resume,
    retryChoices,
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
        const promptText = (request.messages ?? []).map(m => String(m.content ?? '')).join('\n');
        if (/The player just rerolled past these options/i.test(promptText)) {
            return '1 | athletics | standard | medium | exposure | progress | Climb the wet iron gantry to survey the pier from above\n2 | persuade | easy | low | time | info | Question the night ferryman beside the shuttered ticket booth\n3 | deceive | hard | high | position | position | Bluff the harbour watch into checking the opposite warehouse\n4 | survival | standard | low | resource | loot | Search the coiled dock ropes for dropped brass tokens';
        }
        return '1 | stealth | difficult | high | harm, exposure | progress | Slip along the wet pilings beneath the harbour quay\n2 | notice | easy | low | time | info | Study the lantern reflections for signs of a lookout\n3 | lore | standard | medium | exposure | info | Match the stamped dock crates against the customs register\n4 | tinker | standard | medium | time | loot | Test the rusted iron latch beside the cellar stairs';
    }
    return ' Rain beads on the lantern glass while the archivist turns the register towards you, and the clock above the stacks ticks once, loud as a dropped coin.';
}

function connection() {
    const calls = [];
    const control = { failTurns: false, failChoices: false };
    const runChatProfile = async request => {
        calls.push(request);
        const step = stepOf(request);
        const ns = String(request.stepNamespace ?? '');
        const isChoices = step === 'choices' || ns.includes(':offer:') || ns.includes(':scene:');
        if (control.failChoices && isChoices) {
            throw Object.assign(new Error(`Choices overloaded for ${SECRET}`), { providerStatus: 503 });
        }
        if (control.failTurns && step !== 'scene-plan' && !isChoices) {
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

test('a failed choice reroll recovers via retryChoices without duplicate reroll spending, while preserving sealed and non-reroll rejections', async t => {
    const accountRoot = account(t);
    const { control, modules } = connection();
    testing.setGenerationModules(modules);
    const id = await begin(accountRoot);
    await testing.idle();
    const opened = await getCampaign(accountRoot, id);
    const turnBefore = opened.state.turn;
    const initialTexts = opened.state.choices.offered.map(choice => choice.text);

    control.failChoices = true;
    await reroll(accountRoot, id, { seq: opened.state.seq });
    await testing.idle();
    const paused = await getCampaign(accountRoot, id);
    assert.equal(paused.state.phase, 'paused-error');
    assert.equal(paused.state.pending?.kind, 'reroll');
    assert.equal(paused.storyteller.notice?.step, 'choices');
    assert.equal(paused.storyteller.notice?.retry, true);
    const rerollsAfterPause = paused.state.choices?.campaignRerollsUsed ?? 0;
    assert.equal(rerollsAfterPause, 1);

    control.failChoices = false;
    const retried = await retryChoices(accountRoot, id);
    assert.equal(retried.status, 202);
    await testing.idle();
    const recovered = await getCampaign(accountRoot, id);
    assert.equal(recovered.state.phase, 'awaiting-choice');
    assert.equal(recovered.state.turn, turnBefore);
    assert.equal(recovered.state.choices.set, 1);
    assert.equal(recovered.state.choices.source, 'model');
    assert.equal(recovered.state.choices.campaignRerollsUsed, rerollsAfterPause, 'retrying a failed reroll does not spend another reroll');
    assert.equal(recovered.storyteller.notice, null);
    assert.ok(recovered.state.choices.offered.length >= 4);
    for (const oldText of initialTexts) {
        assert.ok(!recovered.state.choices.offered.some(choice => choice.text === oldText));
    }

    // Non-reroll paused-error (failed turn narration) must still be rejected by retryChoices.
    control.failTurns = true;
    await choose(accountRoot, id, { seq: recovered.state.seq, choiceId: recovered.state.choices.offered[0].id });
    await testing.idle();
    const turnPaused = await getCampaign(accountRoot, id);
    assert.equal(turnPaused.state.phase, 'paused-error');
    assert.notEqual(turnPaused.state.pending?.kind, 'reroll');
    await assert.rejects(() => retryChoices(accountRoot, id), err => err.status === 409 && err.code === 'choices_not_waiting');

    // Sealed campaign must still be rejected by retryChoices.
    await forfeit(accountRoot, id, { seq: turnPaused.state.seq, confirm: 'forfeit' });
    await assert.rejects(() => retryChoices(accountRoot, id), err => err.status === 409 && err.code === 'campaign_sealed');
});

test('a failed choice reroll also recovers independently via resume without duplicate reroll spending', async t => {
    const accountRoot = account(t);
    const { control, modules } = connection();
    testing.setGenerationModules(modules);
    const id = await begin(accountRoot);
    await testing.idle();
    const opened = await getCampaign(accountRoot, id);
    const turnBefore = opened.state.turn;

    control.failChoices = true;
    await reroll(accountRoot, id, { seq: opened.state.seq });
    await testing.idle();
    const paused = await getCampaign(accountRoot, id);
    assert.equal(paused.state.phase, 'paused-error');
    const rerollsAfterPause = paused.state.choices?.campaignRerollsUsed ?? 0;

    control.failChoices = false;
    const resumed = await resume(accountRoot, id, { seq: paused.state.seq });
    assert.equal(resumed.status, 202);
    await testing.idle();
    const recovered = await getCampaign(accountRoot, id);
    assert.equal(recovered.state.phase, 'awaiting-choice');
    assert.equal(recovered.state.turn, turnBefore);
    assert.equal(recovered.state.choices.set, 1);
    assert.equal(recovered.state.choices.source, 'model');
    assert.equal(recovered.state.choices.campaignRerollsUsed, rerollsAfterPause);
    assert.equal(recovered.storyteller.notice, null);
});

test('ordinary awaiting-choice retryChoices still refreshes failed live choices', async t => {
    const accountRoot = account(t);
    const { control, modules } = connection();
    testing.setGenerationModules(modules);
    control.failChoices = true;
    const id = await begin(accountRoot);
    await testing.idle();
    const failedOpen = await getCampaign(accountRoot, id);
    assert.equal(failedOpen.state.phase, 'awaiting-choice');
    assert.equal(failedOpen.storyteller.choicesRetry, true);

    control.failChoices = false;
    const retried = await retryChoices(accountRoot, id);
    assert.equal(retried.status, 200);
    assert.equal(retried.body.state.phase, 'awaiting-choice');
    assert.equal(retried.body.state.choices.source, 'model');
    assert.ok(!retried.body.storyteller.choicesRetry);
});

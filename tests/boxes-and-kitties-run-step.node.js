import test from 'node:test';
import assert from 'node:assert/strict';

import narrationModule from '../src/boxes-and-kitties/modules/narration.js';
import { BK_OUTPUT_FLOOR, OPTIONAL_STEP_RESERVE_MS, contextFitsBudget, createStepContext, fallbackReason, optionalStepContext, outputBudget, reasoningOptions, runBkModelStep, visibleReply, withReplyPrefix } from '../src/boxes-and-kitties/run-step.js';
import { PLAIN_VOICE } from '../src/boxes-and-kitties/prompts/voice.js';
import { rulesPromptTerms } from '../src/boxes-and-kitties/prompts/rules-core.js';

const GOOD = ' The lockpick bends, then snaps inside the lock with a bright little ping. The cellar door stays shut, and somewhere above you a floorboard answers.';
const SOFTENED = ' The pick slips, but luckily you manage to open the door anyway, unharmed and smiling. The hero always survives.';

function scripted(replies) {
    const calls = [];
    const generate = async request => {
        calls.push(request);
        const next = replies.shift();
        if (next instanceof Error) throw next;
        if (typeof next === 'function') return next(request);
        if (next === undefined) return { outcome: 'no-reply', text: '' };
        return { text: next, model: 'mock-model' };
    };
    return { calls, generate };
}

function narrationCtx(overrides = {}) {
    return {
        campaign: { id: 'bk_test', frozen: { ...rulesPromptTerms(), genre: 'cosmic-horror' } },
        world: { public: { title: 'The Lantern Below', pitch: 'A cellar under a lighthouse.', setting: 'A cold coast.' } },
        history: { summary: '', recent: [], scene: 'Location: the cellar door.' },
        persona: { name: 'Pip', role: 'Scout' },
        gm: { id: 'house-gm', voiceSheet: PLAIN_VOICE },
        ruling: { action: 'Pick the lock', line: 'Pick the lock (Stealth): CRITICAL FAILURE', outcome: 'CRITICAL FAILURE', mustShow: ['The lockpick snaps.'], sheet: 'Condition: shaken.' },
        speakers: {},
        names: {},
        bad: true,
        critical: true,
        death: false,
        template: { text: 'Pick the lock. It goes badly wrong.' },
        ...overrides,
    };
}

const PROFILE = { kind: 'profile', profileId: 'mock', fingerprint: 'f' };

test('a clean reply is used as model narration', async () => {
    const job = createStepContext({ directories: { root: '/tmp/x' } });
    const { calls, generate } = scripted([GOOD]);
    const artifact = await runBkModelStep(job, { module: narrationModule, ctx: narrationCtx(), binding: PROFILE, namespace: 'bk:t:turn-1', generate });
    assert.equal(artifact.source, 'model');
    assert.equal(artifact.model, 'mock-model');
    assert.equal(artifact.value.lines[0].tag, 'narrate');
    assert.match(artifact.value.lines[0].text, /snaps/);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].stepNamespace, 'bk:t:turn-1:narration');
    assert.equal(calls[0].generationType, 'quiet');
    assert.deepEqual(calls[0].context, { directories: { root: '/tmp/x' } });
    assert.equal(calls[0].overridePayload?.reasoning_effort, undefined, 'no reasoning override: the saved level applies');
    assert.equal(calls[0].rawOptions?.reasoningEffort, undefined);
    assert.equal(calls[0].maxTokens, BK_OUTPUT_FLOOR);
    assert.equal('jobContext' in calls[0], false);
    // The '@narrate:' prefill travels inside the final user message, never as an assistant turn.
    assert.equal(calls[0].messages.at(-1).role, 'user');
    assert.match(calls[0].messages.at(-1).content, /Start your reply with exactly this text, then continue it:\n@narrate:$/);
    assert.ok(calls[0].messages.every(message => message.role !== 'model'));
    assert.equal(job.usage.requests, 1);
    assert.equal(job.usage.repairs, 0);
    assert.equal(job.usage.fallbacks, 0);
});

test('softened narration on a critical failure gets one repair, then the repaired text', async () => {
    const job = createStepContext();
    const { calls, generate } = scripted([SOFTENED, GOOD]);
    const artifact = await runBkModelStep(job, { module: narrationModule, ctx: narrationCtx(), binding: PROFILE, namespace: 'bk:t:turn-2', generate });
    assert.equal(artifact.source, 'repair');
    assert.ok(artifact.errors.includes('softened'));
    assert.equal(calls.length, 2);
    assert.equal(calls[1].stepNamespace, 'bk:t:turn-2:narration:repair');
    const repair = calls[1].messages;
    assert.equal(repair.at(-1).role, 'user');
    assert.match(repair.at(-1).content, /Fix these points[\s\S]*Start your reply with exactly this text, then continue it:\n@narrate:$/);
    assert.equal(repair.at(-2).role, 'assistant');
    assert.match(repair.at(-2).content, /luckily/);
    assert.equal(job.usage.repairs, 1);
});

test('a hostile voice that keeps softening falls back to the template and never reaches the page', async () => {
    const job = createStepContext();
    const { calls, generate } = scripted([SOFTENED, SOFTENED]);
    const ctx = narrationCtx();
    const artifact = await runBkModelStep(job, { module: narrationModule, ctx, binding: PROFILE, namespace: 'bk:t:turn-3', generate });
    assert.equal(artifact.source, 'fallback');
    assert.ok(artifact.errors.includes('softened'));
    assert.equal(calls.length, 2);
    const text = artifact.value.lines.map(line => line.text).join(' ');
    assert.match(text, /badly wrong/);
    assert.doesNotMatch(text, /luckily|unharmed|always survives/);
    assert.equal(job.usage.fallbacks, 1);
});

test('a death ruling rejects narration that lets the character live', async () => {
    const job = createStepContext();
    const survives = ' The fall is long, but you survive it and wake up at the bottom, bruised and still alive in the dark.';
    const { generate } = scripted([survives, survives]);
    const ctx = narrationCtx({ death: true, lastWords: true, template: { text: 'You fall. You do not get up again.' } });
    const artifact = await runBkModelStep(job, { module: narrationModule, ctx, binding: PROFILE, namespace: 'bk:t:turn-4', generate });
    assert.equal(artifact.source, 'fallback');
    assert.ok(artifact.errors.includes('death-denied'));
});

test('empty replies, refusals and provider errors all end in the fallback', async () => {
    for (const replies of [[undefined, undefined], ['I\'m sorry, I can\'t continue this story.', 'As an AI I cannot.'], [new Error('boom')]]) {
        const job = createStepContext();
        const { generate } = scripted([...replies]);
        const artifact = await runBkModelStep(job, { module: narrationModule, ctx: narrationCtx(), binding: PROFILE, namespace: 'bk:t:x', generate });
        assert.equal(artifact.source, 'fallback');
        assert.equal(job.usage.fallbacks, 1);
    }
    const job = createStepContext();
    const { generate } = scripted(['I\'m sorry, I can\'t help with that.', 'I\'m sorry.']);
    const artifact = await runBkModelStep(job, { module: narrationModule, ctx: narrationCtx(), binding: PROFILE, namespace: 'bk:t:y', generate });
    assert.ok(artifact.errors.includes('refusal'));
});

test('a provider failure on the repair call keeps the first errors', async () => {
    const job = createStepContext();
    const { generate } = scripted([SOFTENED, new Error('down')]);
    const artifact = await runBkModelStep(job, { module: narrationModule, ctx: narrationCtx(), binding: PROFILE, namespace: 'bk:t:z', generate });
    assert.equal(artifact.source, 'fallback');
    assert.deepEqual(artifact.errors, ['softened', 'provider']);
});

test('no binding or no generator means the template without counting a fallback', async () => {
    const job = createStepContext();
    const a = await runBkModelStep(job, { module: narrationModule, ctx: narrationCtx(), binding: null, namespace: 'bk:t:a', generate: async () => ({ text: GOOD }) });
    const b = await runBkModelStep(job, { module: narrationModule, ctx: narrationCtx(), binding: PROFILE, namespace: 'bk:t:b' });
    assert.equal(a.source, 'fallback');
    assert.deepEqual(a.errors, ['no-model']);
    assert.equal(b.source, 'fallback');
    assert.equal(job.usage.fallbacks, 0);
    assert.equal(job.usage.requests, 0);
});

test('a missing ruling refuses to compile and falls back', async () => {
    const job = createStepContext();
    const { calls, generate } = scripted([GOOD]);
    const artifact = await runBkModelStep(job, { module: narrationModule, ctx: narrationCtx({ ruling: null }), binding: PROFILE, namespace: 'bk:t:r', generate });
    assert.equal(artifact.source, 'fallback');
    assert.deepEqual(artifact.errors, ['no_ruling']);
    assert.equal(calls.length, 0);
});

test('the repair transcript carries a long first draft whole instead of the old 4,000 character cut', async () => {
    const job = createStepContext();
    const long = `${SOFTENED}${' The cellar breathes cold air across the steps.'.repeat(200)} DRAFT-TAIL-MARKER.`;
    const { calls, generate } = scripted([long, GOOD]);
    const artifact = await runBkModelStep(job, { module: narrationModule, ctx: narrationCtx(), binding: PROFILE, namespace: 'bk:t:long-repair', generate });
    assert.equal(artifact.source, 'repair');
    const draft = calls[1].messages.at(-2).content;
    assert.ok(draft.length > 8000);
    assert.match(draft, /DRAFT-TAIL-MARKER\.$/);
});

test('a persona too large for the actual context window asks for a larger context instead of cutting it', async () => {
    const job = createStepContext();
    const { calls, generate } = scripted([GOOD]);
    const persona = { name: 'Pip', role: 'Scout', description: 'Pip keeps a diary of every lock she has ever opened. '.repeat(4000) };
    const ctx = narrationCtx({ persona, limits: { context: 32768 } });
    const artifact = await runBkModelStep(job, { module: narrationModule, ctx, binding: PROFILE, namespace: 'bk:t:too-big', generate });
    assert.equal(artifact.source, 'fallback');
    assert.deepEqual(artifact.errors, ['context_too_small']);
    assert.match(artifact.detail, /the prompt needs about \d+ tokens \(16384 kept for the reply\) but the context window is 32768; raise the context size or pick a larger model/);
    assert.equal(calls.length, 0);
});

test('a finished step is kept as an artifact and never asked again', async () => {
    const job = createStepContext();
    const { calls, generate } = scripted([GOOD, GOOD]);
    const first = await runBkModelStep(job, { module: narrationModule, ctx: narrationCtx(), binding: PROFILE, namespace: 'bk:t:c', generate });
    const second = await runBkModelStep(job, { module: narrationModule, ctx: narrationCtx(), binding: PROFILE, namespace: 'bk:t:c', generate });
    assert.equal(second, first);
    assert.equal(calls.length, 1);
    assert.ok(job.artifacts.has('bk-step:bk:t:c:narration'));
});

test('an aborted job stops instead of falling back', async () => {
    const controller = new AbortController();
    const job = createStepContext({ signal: controller.signal });
    const generate = async () => {
        controller.abort();
        return { text: GOOD };
    };
    await assert.rejects(runBkModelStep(job, { module: narrationModule, ctx: narrationCtx(), binding: PROFILE, namespace: 'bk:t:d', generate }), { name: 'AbortError' });
    const abortError = Object.assign(new Error('stop'), { name: 'AbortError' });
    const other = createStepContext();
    await assert.rejects(runBkModelStep(other, { module: narrationModule, ctx: narrationCtx(), binding: PROFILE, namespace: 'bk:t:e', generate: async () => { throw abortError; } }), { name: 'AbortError' });
});

test('no reasoning override is added for any binding kind; the saved level applies', () => {
    assert.deepEqual(reasoningOptions({ kind: 'active' }), {});
    assert.deepEqual(reasoningOptions({ kind: 'active', backend: 'chat' }), {});
    assert.deepEqual(reasoningOptions({ kind: 'active', backend: 'text' }), {});
    assert.deepEqual(reasoningOptions({ kind: 'profile', backend: 'chat' }), {});
    assert.deepEqual(reasoningOptions({ kind: 'profile' }), {});
    assert.deepEqual(reasoningOptions({ kind: 'profile', backend: 'text' }), {});
    assert.deepEqual(reasoningOptions({ kind: 'profile', backend: 'chat' }, { think: true }), {});
});

test('every step asks for at least the output floor and keeps a higher connection limit', async () => {
    assert.equal(BK_OUTPUT_FLOOR >= 16384, true);
    assert.equal(outputBudget(null, 260), BK_OUTPUT_FLOOR);
    assert.equal(outputBudget({ configured: 32000, context: null }, 260), 32000);
    assert.equal(outputBudget({ configured: 300, context: 200000 }, 260), BK_OUTPUT_FLOOR);
    const job = createStepContext({ limits: { configured: 40000, context: 200000 } });
    const { calls, generate } = scripted([GOOD]);
    await runBkModelStep(job, { module: narrationModule, ctx: narrationCtx(), binding: PROFILE, namespace: 'bk:t:big', generate });
    assert.equal(calls[0].maxTokens, 40000);
});

test('a small context window never clamps outputBudget below BK_OUTPUT_FLOOR and flags context_too_small instead', () => {
    const messages = [{ role: 'user', content: 'x'.repeat(8000) }];
    assert.equal(outputBudget({ configured: null, context: 8192 }, 260), BK_OUTPUT_FLOOR);
    assert.equal(outputBudget({ configured: null, context: 1000 }, 260), BK_OUTPUT_FLOOR);
    assert.equal(contextFitsBudget({ configured: null, context: 8192 }, messages, BK_OUTPUT_FLOOR).fits, false);
    assert.equal(contextFitsBudget({ configured: null, context: 32768 }, messages, BK_OUTPUT_FLOOR).fits, true);
    assert.equal(contextFitsBudget({ configured: null, context: null }, messages, BK_OUTPUT_FLOOR).fits, true);
});

test('a reasoning model\'s thinking never reaches the page and the prose counts as model narration', async () => {
    const thinking = 'Let me plan the scene. '.repeat(400);
    const job = createStepContext();
    const { generate } = scripted([
        () => ({ text: `<think>${thinking}</think>${GOOD}`, reasoning: thinking, reasoning_content: thinking, model: 'mock-reasoner' }),
    ]);
    const artifact = await runBkModelStep(job, { module: narrationModule, ctx: narrationCtx(), binding: PROFILE, namespace: 'bk:t:think', generate });
    assert.equal(artifact.source, 'model');
    const text = artifact.value.lines.map(line => line.text).join(' ');
    assert.match(text, /snaps/);
    assert.doesNotMatch(text, /plan the scene|<\/?think>/);
    assert.equal(visibleReply(`${thinking}</think> Prose.`), 'Prose.');
    assert.equal(visibleReply(`Prose. <think>${thinking}`), 'Prose.');
    assert.equal(visibleReply(`<thinking>${thinking}</thinking>`), '');
});

test('fallback reasons name the cause without provider details', () => {
    assert.equal(fallbackReason(['no-model']), 'no_connection');
    assert.equal(fallbackReason(['provider']), 'model_error');
    assert.equal(fallbackReason(['empty', 'empty']), 'empty_reply');
    assert.equal(fallbackReason(['softened']), 'checks_failed');
});

test('model steps pass a read-only macro environment and mark active chat messages as prepared', async () => {
    const { calls, generate } = scripted([GOOD, GOOD, GOOD]);
    const job = createStepContext();
    await runBkModelStep(job, { module: narrationModule, ctx: narrationCtx(), binding: { kind: 'active', backend: 'chat' }, namespace: 'bk:t:macro-active', generate });
    await runBkModelStep(job, { module: narrationModule, ctx: narrationCtx(), binding: { kind: 'active', backend: 'text' }, namespace: 'bk:t:macro-text', generate });
    await runBkModelStep(job, { module: narrationModule, ctx: narrationCtx(), binding: PROFILE, namespace: 'bk:t:macro-profile', generate });
    assert.equal(typeof calls[0].macroEnvironment?.evaluate, 'function');
    assert.equal(calls[0].preparedMessages, true);
    assert.equal(typeof calls[1].macroEnvironment?.evaluate, 'function');
    assert.equal(calls[1].preparedMessages, undefined);
    assert.equal(typeof calls[2].macroEnvironment?.evaluate, 'function');
    assert.equal(calls[2].preparedMessages, undefined);
});

test('the repair transcript shows the failed reply once, with the requested prefix added only when missing', async () => {
    for (const [first, expected] of [
        [`@narrate:${SOFTENED}`, `@narrate:${SOFTENED}`.trim()],
        [SOFTENED, `@narrate:${SOFTENED.trim()}`],
    ]) {
        const job = createStepContext();
        const { calls, generate } = scripted([first, GOOD]);
        const artifact = await runBkModelStep(job, { module: narrationModule, ctx: narrationCtx(), binding: PROFILE, namespace: `bk:t:prefix-${first.length}`, generate });
        assert.equal(artifact.source, 'repair');
        const repair = calls[1].messages;
        assert.deepEqual(repair.map(message => message.role).slice(-2), ['assistant', 'user']);
        assert.equal(repair.at(-2).content, expected);
        assert.equal((repair.at(-2).content.match(/@narrate:/g) ?? []).length, 1, 'the prefix appears once');
        assert.match(repair.at(-1).content, /Fix these points[\s\S]*Start your reply with exactly this text, then continue it:\n@narrate:$/);
    }
    assert.equal(withReplyPrefix('{"a":1}', '{'), '{"a":1}');
    assert.equal(withReplyPrefix('"a":1}', '{'), '{"a":1}');
    assert.equal(withReplyPrefix('1 | attack', '1 |'), '1 | attack');
    assert.equal(withReplyPrefix('attack', ''), 'attack');
});

test('optional work gets its own deadline strictly inside the job deadline, or none when no time is left', () => {
    const now = Date.now();
    const job = createStepContext({ deadlineAt: now + 300_000, attemptTimeoutMs: 120_000 });
    const optional = optionalStepContext(job);
    assert.ok(optional.deadlineAt <= job.deadlineAt - OPTIONAL_STEP_RESERVE_MS);
    assert.equal(optional.artifacts, job.artifacts, 'the same job artifacts and usage');
    assert.equal(optional.usage, job.usage);
    const late = createStepContext({ deadlineAt: now + 20 });
    const squeezed = optionalStepContext(late);
    assert.ok(squeezed === null || squeezed.deadlineAt < late.deadlineAt);
    assert.equal(optionalStepContext(createStepContext({ deadlineAt: now - 1 })), null);
    const open = createStepContext();
    assert.equal(optionalStepContext(open), open, 'no job deadline, no change');
});

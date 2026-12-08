import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import { Readable } from 'node:stream';
import test from 'node:test';
import { fixture } from './roleplay-transactions-fixture.js';

const { writeSecret, SECRET_KEYS } = await import('../src/endpoints/secrets.js');
const { runTextGeneration } = await import('../src/generation/service.js');
const { createCapturingResponse, runBackendRequest } = await import('../src/endpoints/conversation-generation.js');
const { handleChatCompletionsGenerate } = await import('../src/endpoints/backends/chat-completions.js');
const { assembleGenerationStream } = await import('../src/generation/stream-result.js');
const {
    PREFILL_MESSAGE_FLAG, PREFILL_SKIPPED_FIELD, PREFILL_SKIPPED_EVENT, planAssistantPrefill, removeAssistantPrefill,
    markAssistantPrefill, isPrefillPrompt, isKnownNoPrefillModel, isAssistantPrefillRejection, assistantPrefillWasSkipped,
    withAssistantPrefillSkipped, assistantPrefillSkippedFrame, createAssistantPrefillProbe, inspectAssistantPrefillTransport,
    isAssistantPrefillProbe, withoutAssistantPrefillProbe,
} = await import('../public/scripts/assistant-prefill.js');

const HISTORY = [
    { role: 'system', content: 'Setting' },
    { role: 'user', content: 'Hello' },
    { role: 'assistant', content: 'Saved reply' },
    { role: 'user', content: 'Continue' },
];
const sse = frames => Readable.from([...frames.map(frame => `data: ${JSON.stringify(frame)}\n\n`), 'data: [DONE]\n\n']);
const replyFrames = () => [
    { choices: [{ index: 0, delta: { content: 'Fresh reply' } }] },
    { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
];
const rejection = message => ({ ok: false, status: 400, statusText: 'Bad Request', text: async () => JSON.stringify({ error: { message } }) });

/** A provider that rejects the first request that ends with an assistant prefill, then answers. */
function rejectingProvider({ reject = true, message = 'Assistant prefill is not supported with this model.', claude = false } = {}) {
    const calls = [];
    const fetch = async (url, config) => {
        const body = JSON.parse(config.body);
        calls.push(body);
        const endsWithPrefill = body.messages?.at(-1)?.role === 'assistant';
        if (reject && endsWithPrefill && calls.length === 1) return rejection(message);
        if (body.stream) {
            return { ok: true, status: 200, statusText: 'OK', headers: new Headers({ 'content-type': 'text/event-stream' }), body: sse(replyFrames()) };
        }
        // Claude answers in its own shape: content blocks and a stop reason.
        return { ok: true, status: 200, statusText: 'OK', json: async () => (claude
            ? { content: [{ type: 'text', text: 'Fresh reply' }], stop_reason: 'end_turn' }
            : { choices: [{ index: 0, message: { role: 'assistant', content: 'Fresh reply' }, finish_reason: 'stop' }] }) };
    };
    return { fetch, calls };
}

async function run(payload, fetch, { stream = false, directories, copy = true } = {}) {
    const capture = createCapturingResponse({ stream });
    const request = { body: copy ? structuredClone(payload) : payload, headers: {}, socket: new EventEmitter(), anonymousCustom: true, fetch, user: { directories } };
    const finished = new Promise(resolve => capture.once('finish', resolve));
    await handleChatCompletionsGenerate(request, capture);
    if (stream && !capture.writableEnded) await finished;
    return capture;
}

const custom = (messages, extra = {}) => ({ chat_completion_source: 'custom', custom_url: 'http://provider.invalid/v1', model: 'fixture-model', stream: false,
    messages: structuredClone(messages), max_tokens: 64, ...extra });

test('known no-prefill models are recognised with and without a vendor prefix', () => {
    for (const model of ['claude-opus-4-6', 'claude-opus-4.6', 'anthropic/claude-opus-4.6', 'claude-opus-4-7', 'claude-opus-4-8', 'claude-sonnet-4-6',
        'claude-fable-5', 'claude-sonnet-5', 'claude-opus-5', 'openrouter/anthropic/claude-opus-4.7', 'gemini-3.6-flash', 'gemini-3.7-flash',
        'google/gemini-3.5-flash-lite', 'gemini-3.6-flash-preview']) {
        assert.equal(isKnownNoPrefillModel(model), true, model);
    }
    for (const model of ['claude-opus-4-5', 'claude-sonnet-4-5', 'claude-3-5-sonnet', 'claude-haiku-4-5', 'gemini-3-flash', 'gemini-2.5-flash', 'gpt-5', 'kimi-k3', 'my-claude-opus-4-6-finetune']) {
        assert.equal(isKnownNoPrefillModel(model), false, model);
    }
});

test('only a provider rejection that names the prefill counts as a prefill rejection', () => {
    for (const [status, body] of [
        [400, { error: { message: 'Assistant prefill is not supported with this model.' } }],
        [400, { error: { message: 'messages: prefill is not allowed when thinking is enabled' } }],
        [422, { error: { message: 'Final assistant content must start with a thinking block' } }],
        [400, { error: { message: 'The last message must be a user message, got assistant' } }],
        [400, { error: { message: 'Conversation roles must alternate; the request must end with a user message' } }],
        [400, 'plain text: assistant prefill unsupported'],
        [400, { detail: { error: { message: 'prefill not allowed' } } }],
        // Anthropic's wording with thinking enabled, role and block types in backticks.
        [400, { type: 'error', error: { type: 'invalid_request_error', message: 'messages.3.content.0.type: Expected `thinking` or `redacted_thinking`, but found `text`. When `thinking` is enabled, a final `assistant` message must start with a thinking block.' } }],
        [400, { error: { message: 'messages.3.content.0.type: Expected `thinking` or `redacted_thinking`, but found `text`.' } }],
        [400, { error: { message: 'When thinking is enabled, a final `assistant` message must start with a thinking block.' } }],
    ]) assert.equal(isAssistantPrefillRejection(status, JSON.stringify(body)), true, JSON.stringify(body));
    for (const [status, body] of [
        [401, { error: { message: 'Invalid API key for the prefill model' } }],
        [403, { error: { message: 'prefill is forbidden for this key' } }],
        [429, { error: { message: 'Rate limit reached; prefill quota exceeded' } }],
        [400, { error: { message: 'Invalid API key' } }],
        [400, { error: { message: 'Your credit balance is too low' } }],
        [400, { error: { code: 'content_policy_violation', message: 'Request rejected by safety filter' } }],
        [400, { error: { code: 'context_length_exceeded', message: 'The request exceeds the context length' } }],
        [400, { error: { message: 'The selected reasoning effort exceeds this model\'s supported range.' } }],
        [500, { error: { message: 'prefill unsupported' } }],
        [200, { error: { message: 'prefill unsupported' } }],
        [400, {}],
        [400, { request: { body: { messages: [{ role: 'assistant', content: 'pre-fill the form' }] } } }],
        [400, { error: { message: 'messages.1.content.0.type: Expected `text` or `image`, but found `thinking`.' } }],
        [400, { error: { message: 'messages.0.content.0.type: Expected `tool_result`, but found `text`.' } }],
        [400, { error: { message: 'The `assistant` message content must not be empty.' } }],
        [400, { error: { message: 'thinking.budget_tokens: Input should be greater than or equal to 1024' } }],
    ]) assert.equal(isAssistantPrefillRejection(status, JSON.stringify(body)), false, JSON.stringify(body));
});

test('a prefill plan separates marked prefills and the Claude field from saved history', () => {
    const history = { role: 'assistant', content: 'Saved reply' };
    const prefill = markAssistantPrefill({ role: 'assistant', content: 'Start of reply' });
    const plan = planAssistantPrefill({ messages: [...HISTORY, prefill], assistant_prefill: 'Field' });
    assert.equal(plan.hasPrefill, true);
    assert.equal(plan.prefillMessages.length, 1);
    assert.equal(plan.fieldPrefill, 'Field');
    const historyOnly = planAssistantPrefill({ messages: [...HISTORY, history] });
    assert.equal(historyOnly.hasPrefill, false);
    assert.equal(historyOnly.prefillMessages.length, 0);
    const body = { messages: [...HISTORY, history, prefill], assistant_prefill: 'Field', structured_prefill: { enabled: true } };
    assert.equal(removeAssistantPrefill(body), 1);
    assert.deepEqual(body.messages, [...HISTORY, history]);
    assert.equal(body.assistant_prefill, undefined);
    // The model writes a structured prefill itself, so it stays.
    assert.deepEqual(body.structured_prefill, { enabled: true });
});

test('the client marks Start Reply With and trailing preset prompts as prefill, never saved history', () => {
    const bias = { role: 'assistant', content: 'Start of reply', identifier: 'bias' };
    assert.equal(isPrefillPrompt(bias, true, true), true);
    assert.equal(isPrefillPrompt(bias, false, true), false, 'Start Reply With moved before the chat history is context');
    assert.equal(isPrefillPrompt(bias, true, false), false, 'Start Reply With moved before a later user message is context');
    assert.equal(isPrefillPrompt(bias, false, false), false);
    assert.equal(isPrefillPrompt({ role: 'assistant', identifier: 'assistantPrefill' }, false, true), false, 'a named prefill before the history');
    assert.equal(isPrefillPrompt({ role: 'assistant', identifier: '4f1c-preset-entry' }, true, true), true, 'a preset prompt after history');
    assert.equal(isPrefillPrompt({ role: 'assistant', identifier: 'some_extension_injection' }, true, false), false, 'an assistant injection followed by other content is not a prefill');
    assert.equal(isPrefillPrompt({ role: 'assistant', identifier: 'chatHistory-3' }, true, true), false, 'a saved group reply');
    assert.equal(isPrefillPrompt({ role: 'assistant', identifier: 'continuePrefill' }, true, true), false, 'a continued reply');
    assert.equal(isPrefillPrompt({ role: 'assistant', identifier: 'dialogueExamples' }, true, true), false);
    assert.equal(isPrefillPrompt({ role: 'user', identifier: 'bias' }, true, true), false);
    assert.equal(isPrefillPrompt({ role: 'assistant', identifier: 'bias', tool_calls: [{}] }, true, true), false);
});

test('reply helpers carry the skip notice', () => {
    assert.equal(assistantPrefillWasSkipped({ assistant_prefill_skipped: true }), true);
    assert.equal(assistantPrefillWasSkipped({ choices: [{ assistant_prefill_skipped: true }] }), true);
    assert.equal(assistantPrefillWasSkipped({ choices: [{ message: { content: 'x' } }] }), false);
    assert.equal(assistantPrefillWasSkipped(undefined), false);
    assert.deepEqual(withAssistantPrefillSkipped({ choices: [] }), { choices: [], assistant_prefill_skipped: true });
    assert.deepEqual(withAssistantPrefillSkipped({ error: { message: 'x' } }), { error: { message: 'x' } });
    // Every non-streamed reply shape the chat completion handler sends carries the notice.
    for (const reply of [
        { choices: [{ message: { role: 'assistant', content: 'x' } }] },
        { choices: [], content: [{ type: 'text', text: 'x' }], usage: {} },
        { content: [{ type: 'text', text: 'x' }], stop_reason: 'end_turn' },
        { choices: [], responseContent: { parts: [{ text: 'x' }] } },
        { candidates: [{ content: { parts: [{ text: 'x' }] } }] },
        { output: [{ type: 'message', content: [{ type: 'output_text', text: 'x' }] }] },
        { output_text: 'x' },
        { message: { role: 'assistant', content: [{ type: 'text', text: 'x' }] }, finish_reason: 'COMPLETE' },
        { message: { role: 'assistant', tool_plan: 'x' } },
    ]) assert.equal(withAssistantPrefillSkipped(reply).assistant_prefill_skipped, true, JSON.stringify(reply));
    // Error bodies sent with status 200 never gain it, so no notice shows without a reply.
    for (const body of [
        { message: 'Model is overloaded' },
        { detail: 'Not found' },
        { status: 'error', msg: 'x' },
        { error: { message: 'x' }, choices: [] },
        { error: 'x', output: [] },
        {},
        [],
        'x',
        null,
    ]) assert.deepEqual(withAssistantPrefillSkipped(body), body, JSON.stringify(body));
    const frame = assistantPrefillSkippedFrame();
    assert.ok(frame.startsWith(`event: ${PREFILL_SKIPPED_EVENT}\ndata: `));
    const assembled = assembleGenerationStream(frame + `data: ${JSON.stringify(replyFrames()[0])}\n\ndata: [DONE]\n\n`);
    assert.equal(assembled.assistant_prefill_skipped, true);
    assert.equal(assembled.choices[0].assistant_prefill_skipped, true);
    assert.equal(assembled.choices[0].text, 'Fresh reply');
    // src/util.js cannot import from public/ (server start-up copies src/ alone), so it keeps its own copy of the frame.
    const utilSource = fs.readFileSync(new URL('../src/util.js', import.meta.url), 'utf8');
    const utilFrame = /const ASSISTANT_PREFILL_SKIPPED_FRAME = '([^']*)'/.exec(utilSource)?.[1];
    assert.ok(utilFrame, 'src/util.js keeps the frame literal');
    assert.equal(JSON.parse(`"${utilFrame.replaceAll('"', '\\"')}"`), frame);
});

test('the probe reads an upstream rejection before any byte reaches the response', async () => {
    const probe = createAssistantPrefillProbe(async () => rejection('prefill not allowed'));
    await assert.rejects(probe.fetch('http://provider.invalid', {}), error => error.code === 'ASSISTANT_PREFILL_REJECTED');
    assert.equal(probe.rejected(), true);
    const other = createAssistantPrefillProbe(async () => rejection('Invalid API key'));
    const response = await other.fetch('http://provider.invalid', {});
    assert.equal(other.rejected(), false);
    assert.equal(response.status, 400);
    assert.equal(await response.text(), JSON.stringify({ error: { message: 'Invalid API key' } }));
});

test('a known no-prefill model never receives the prefill, streamed and non-streamed', async () => {
    for (const [model, stream] of [['anthropic/claude-opus-4.6', false], ['gemini-3.6-flash', true]]) {
        const { fetch, calls } = rejectingProvider();
        const capture = await run(custom([...HISTORY, markAssistantPrefill({ role: 'assistant', content: 'Start of reply' })], { model, stream }), fetch, { stream });
        assert.equal(calls.length, 1, 'the prefill is left out on the first request');
        const sent = calls.at(-1);
        assert.equal(sent.messages.at(-1).role, 'user', 'saved history is untouched');
        assert.equal(sent.messages.some(message => message[PREFILL_MESSAGE_FLAG]), false, 'the marker never reaches the provider');
        assert.equal(sent.messages.at(-1).content, 'Continue');
        if (stream) {
            assert.ok(capture.body.startsWith(`event: ${PREFILL_SKIPPED_EVENT}\ndata: {"assistant_prefill_skipped":true}\n\n`));
            const assembled = assembleGenerationStream(capture.body);
            assert.equal(assembled.assistant_prefill_skipped, true);
            assert.equal(assembled.choices[0].text, 'Fresh reply');
        } else {
            assert.equal(capture.body[PREFILL_SKIPPED_FIELD], true);
            assert.equal(capture.body.choices[0].message.content, 'Fresh reply');
        }
    }
});

test('Claude with thinking enabled leaves out the prefill field and keeps the saved reply', async () => {
    const f = fixture({ after() {} });
    writeSecret(f.scope.directories, SECRET_KEYS.CLAUDE, 'sk-ant-fixture');
    const { fetch, calls } = rejectingProvider();
    const capture = await run({ chat_completion_source: 'claude', model: 'claude-opus-4-5', stream: false, max_tokens: 2048, reasoning_effort: 'medium',
        assistant_prefill: 'Start of reply', messages: structuredClone(HISTORY) }, fetch, { directories: f.scope.directories });
    assert.equal(calls.length, 1);
    const sent = calls[0];
    assert.equal(sent.assistant_prefill, undefined);
    assert.equal(sent.thinking.type, 'enabled');
    assert.deepEqual(sent.messages.at(-1), { role: 'user', content: [{ type: 'text', text: 'Continue' }] });
    assert.equal(JSON.stringify(sent).includes('Start of reply'), false);
    assert.equal(capture.body[PREFILL_SKIPPED_FIELD], true);
    assert.equal(capture.statusCode, 200);
});

test('a server job for a model that cannot continue a prefill is sent once and reports the skip', async () => {
    const f = fixture({ after() {} });
    writeSecret(f.scope.directories, SECRET_KEYS.CLAUDE, 'sk-ant-fixture');
    const { fetch, calls } = rejectingProvider({ claude: true });
    // No reasoning effort means Claude thinks by default, and a thinking Claude cannot continue a prefill.
    const result = await runTextGeneration({ context: f.scope, backend: 'chat', payload: {
        chat_completion_source: 'claude', reverse_proxy: 'http://provider.invalid/v1', proxy_password: 'sk-ant-fixture', model: 'claude-sonnet-4-5',
        stream: false, max_tokens: 1024, messages: [...structuredClone(HISTORY), markAssistantPrefill({ role: 'assistant', content: 'Start of reply' })],
    }, fetch });
    assert.equal(calls.length, 1, 'the request is sent once, without a prefill to reject');
    assert.equal(calls[0].messages.at(-1).role, 'user', 'the saved history before the prefill is kept');
    assert.equal(JSON.stringify(calls[0]).includes('Start of reply'), false);
    assert.equal(result.text, 'Fresh reply');
    assert.equal(assistantPrefillWasSkipped(result.response), true);
});

test('a provider that rejects the prefill gets one retry without it, non-streamed and streamed', async () => {
    for (const stream of [false, true]) {
        const { fetch, calls } = rejectingProvider();
        const capture = await run(custom([...HISTORY, markAssistantPrefill({ role: 'assistant', content: 'Start of reply' })], { stream }), fetch, { stream });
        assert.equal(calls.length, 2, 'one retry');
        assert.equal(calls[0].messages.at(-1).content, 'Start of reply');
        assert.equal(calls[0].messages.some(message => message[PREFILL_MESSAGE_FLAG]), false, 'the marker never reaches the provider');
        assert.deepEqual(calls[1].messages, HISTORY, 'the retry has the history and no prefill');
        assert.equal(capture.statusCode, 200);
        if (stream) {
            assert.ok(capture.body.startsWith(`event: ${PREFILL_SKIPPED_EVENT}\n`), 'the notice comes before the reply');
            assert.equal(assembleGenerationStream(capture.body).choices[0].text, 'Fresh reply');
        } else {
            assert.equal(capture.body[PREFILL_SKIPPED_FIELD], true);
            assert.equal(capture.body.choices[0].message.content, 'Fresh reply');
            assert.equal(capture.body.error, undefined, 'the failed attempt never answered');
        }
    }
});

test('errors that are not about the prefill are passed through without a retry', async () => {
    for (const message of ['Invalid API key', 'Your credit balance is too low', 'The request exceeds the context length', 'Request rejected by safety filter',
        'The selected reasoning effort exceeds this model\'s supported range.']) {
        const { fetch, calls } = rejectingProvider({ message });
        const capture = await run(custom([...HISTORY, markAssistantPrefill({ role: 'assistant', content: 'Start of reply' })]), fetch);
        assert.equal(calls.length, 1, message);
        assert.equal(capture.statusCode, 400);
        assert.equal(capture.body.error.message, message);
        assert.equal(capture.body[PREFILL_SKIPPED_FIELD], undefined, message);
    }
    for (const status of [401, 429, 500]) {
        const calls = [];
        const fetch = async () => { calls.push(1); return { ok: false, status, statusText: '', text: async () => JSON.stringify({ error: { message: 'prefill unsupported' } }) }; };
        const capture = await run(custom([...HISTORY, markAssistantPrefill({ role: 'assistant', content: 'Start of reply' })]), fetch);
        assert.equal(calls.length, 1, String(status));
        assert.equal(capture.body[PREFILL_SKIPPED_FIELD], undefined, String(status));
    }
});

test('a saved trailing reply is history: no retry and nothing removed', async () => {
    const { fetch, calls } = rejectingProvider();
    const capture = await run(custom([...HISTORY, { role: 'assistant', content: 'Saved reply' }]), fetch);
    assert.equal(calls.length, 1);
    assert.equal(capture.statusCode, 400);
    assert.equal(capture.body[PREFILL_SKIPPED_FIELD], undefined);
    assert.deepEqual(calls[0].messages.at(-1), { role: 'assistant', content: 'Saved reply' });
    const answered = rejectingProvider({ reject: false });
    const ok = await run(custom([...HISTORY, { role: 'assistant', content: 'Saved reply' }]), answered.fetch);
    assert.equal(ok.statusCode, 200);
    assert.equal(ok.body[PREFILL_SKIPPED_FIELD], undefined);
    assert.deepEqual(answered.calls[0].messages.at(-1), { role: 'assistant', content: 'Saved reply' });
});

test('a request body that cannot be copied is still sent once, as it came', async () => {
    const { fetch, calls } = rejectingProvider();
    const body = custom([...HISTORY, markAssistantPrefill({ role: 'assistant', content: 'Start of reply' })]);
    body.notCopyable = () => 'fixture';
    const capture = await run(body, fetch, { copy: false });
    // Without a copy to retry from, the request keeps its pre-existing behaviour: one attempt, the
    // provider's error shown, and no notice.
    assert.equal(calls.length, 1);
    assert.equal(capture.statusCode, 400);
    assert.equal(capture.body.error.message, 'Assistant prefill is not supported with this model.');
    assert.equal(capture.body[PREFILL_SKIPPED_FIELD], undefined);
    assert.deepEqual(calls[0].messages.at(-1), { role: 'assistant', content: 'Start of reply' });
    // A known no-prefill model still loses its prefill: that needs no copy.
    const known = custom([...HISTORY, markAssistantPrefill({ role: 'assistant', content: 'Start of reply' })], { model: 'claude-opus-4-6' });
    known.notCopyable = () => 'fixture';
    const answered = rejectingProvider({ reject: false });
    const ok = await run(known, answered.fetch, { copy: false });
    assert.equal(answered.calls.length, 1);
    assert.equal(answered.calls[0].messages.at(-1).role, 'user');
    assert.equal(ok.body[PREFILL_SKIPPED_FIELD], true);
});

test('a Claude prefill field is retried without the field, keeping the saved reply', async () => {
    const f = fixture({ after() {} });
    writeSecret(f.scope.directories, SECRET_KEYS.CLAUDE, 'sk-ant-fixture');
    const { fetch, calls } = rejectingProvider();
    const capture = await run({ chat_completion_source: 'claude', model: 'claude-sonnet-4-5', stream: false, max_tokens: 512, reasoning_effort: 'none',
        assistant_prefill: 'Start of reply', messages: structuredClone(HISTORY) }, fetch, { directories: f.scope.directories });
    assert.equal(calls.length, 2);
    assert.equal(JSON.stringify(calls[0].messages).includes('Start of reply'), true);
    assert.equal(JSON.stringify(calls[1]).includes('Start of reply'), false);
    assert.deepEqual(calls[1].messages.at(-1), { role: 'user', content: [{ type: 'text', text: 'Continue' }] });
    assert.equal(capture.body[PREFILL_SKIPPED_FIELD], true);
});

test('server jobs receive the notice and do not fail on the streamed notice', async () => {
    const f = fixture({ after() {} });
    for (const stream of [false, true]) {
        const { fetch, calls } = rejectingProvider();
        const payload = custom([...HISTORY, markAssistantPrefill({ role: 'assistant', content: 'Start of reply' })], { stream });
        const result = await runTextGeneration({ context: f.scope, backend: 'chat', anonymousCustom: true, payload, fetch });
        assert.equal(calls.length, 2);
        assert.equal(result.text, 'Fresh reply');
        assert.equal(result.response[PREFILL_SKIPPED_FIELD], true);
        assert.equal(assistantPrefillWasSkipped(result.response), true);
        const onStream = [];
        const job = await runBackendRequest({ user: { directories: f.scope.directories }, headers: {} }, handleChatCompletionsGenerate,
            custom([...HISTORY, markAssistantPrefill({ role: 'assistant', content: 'Start of reply' })], { stream }), { fetch: rejectingProvider().fetch, onStream: update => onStream.push(update) });
        assert.equal(assistantPrefillWasSkipped(job), true);
        if (stream) assert.equal(onStream.at(-1)[PREFILL_SKIPPED_FIELD], true, 'the preview carries the notice');
    }
});

test('provider wording about the last role is a prefill rejection, faults that only mention a prefill are not', () => {
    // Mistral and Google say the request ends with the wrong role without naming the feature.
    for (const [status, body] of [
        [400, { message: 'Expected last role User or Tool. Received role is Assistant' }],
        [400, { message: 'Assistant with prefix is not allowed for this model' }],
        [400, { error: { message: 'Please ensure that multiturn requests end with a user role' } }],
        [422, { error: { message: 'Conversation roles must alternate: the last message must be a user message' } }],
        [400, { error: { message: 'Assistant messages are not supported as the last message' } }],
        [400, { error: { message: 'The assistant prefill cannot be used while thinking is enabled' } }],
    ]) assert.equal(isAssistantPrefillRejection(status, JSON.stringify(body)), true, JSON.stringify(body));
    // A fault that happens to mention the prefill keeps its own error; the request is not sent again.
    for (const [status, body] of [
        [400, { error: { message: 'Invalid API key for the prefill model' } }],
        [400, { error: { message: 'context length exceeded during prefill stage' } }],
        [400, { error: { message: 'The assistant prefill model was not found' } }],
        [400, { error: { message: 'Tools are not supported for this assistant request' } }],
        [400, { error: { message: 'Rate limit reached while sending the assistant prefill' } }],
    ]) assert.equal(isAssistantPrefillRejection(status, JSON.stringify(body)), false, JSON.stringify(body));
});

test('a provider that keeps failing returns the second error without the notice', async () => {
    for (const stream of [false, true]) {
        const { calls } = rejectingProvider({ reject: false });
        const failing = async (url, config) => {
            const body = JSON.parse(config.body);
            calls.push(body);
            if (calls.length === 1) return rejection('Assistant prefill is not supported with this model.');
            return { ok: false, status: 400, statusText: 'Bad Request', text: async () => JSON.stringify({ error: { code: 'context_length_exceeded', message: 'The request exceeds the context length' } }) };
        };
        const capture = await run(custom([...HISTORY, markAssistantPrefill({ role: 'assistant', content: 'Start of reply' })], { stream }), failing);
        assert.equal(calls.length, 2, 'one retry, then the error is passed on');
        assert.equal(calls[1].messages.at(-1).role, 'user');
        assert.equal(capture.statusCode, 400);
        assert.equal(JSON.stringify(capture.body).includes('context length'), true, `stream ${stream}: ${capture.body}`);
        assert.equal(JSON.stringify(capture.body).includes(PREFILL_SKIPPED_FIELD), false);
        assert.equal(JSON.stringify(capture.body).includes(PREFILL_SKIPPED_EVENT), false);
    }
});

test('Responses API streams carry the notice when the prefill is left out', async () => {
    const calls = [];
    const events = [
        { type: 'response.output_text.delta', delta: 'Fresh reply' },
        { type: 'response.completed', response: { status: 'completed' } },
    ];
    const fetch = async (url, config) => {
        const body = JSON.parse(config.body);
        calls.push(body);
        if (body.input.at(-1).role === 'assistant') return rejection('Assistant prefill is not supported with this model.');
        return { ok: true, status: 200, statusText: 'OK', body: Readable.from(events.map(event => `data: ${JSON.stringify(event)}\n\n`)) };
    };
    const capture = await run(custom([...HISTORY, markAssistantPrefill({ role: 'assistant', content: 'Start of reply' })], {
        chat_completion_source: 'openai_responses', reverse_proxy: 'http://provider.invalid/v1', proxy_password: 'fixture-only', model: 'gpt-5', stream: true,
    }), fetch, { stream: true });
    assert.equal(calls.length, 2);
    assert.equal(calls[0].input.at(-1).role, 'assistant');
    assert.equal(calls[1].input.at(-1).role, 'user');
    assert.equal(capture.body.startsWith(assistantPrefillSkippedFrame()), true, capture.body.slice(0, 160));
    const rest = capture.body.slice(assistantPrefillSkippedFrame().length);
    assert.equal(rest.includes(PREFILL_SKIPPED_EVENT), false, 'the notice is sent once, before the reply');
    assert.equal(assembleGenerationStream(rest).choices[0].text, 'Fresh reply');
});

test('a structured prefill is kept for a model that cannot continue a prefill', async () => {
    const f = fixture({ after() {} });
    writeSecret(f.scope.directories, SECRET_KEYS.CLAUDE, 'sk-ant-fixture');
    const { fetch, calls } = rejectingProvider({ reject: false, claude: true });
    for (const output_method of ['instructions', 'schema']) {
        for (const form of ['field', 'message']) {
            calls.length = 0;
            const prefillMessage = markAssistantPrefill({ role: 'assistant', content: 'Start of reply' });
            const capture = await run({
                chat_completion_source: 'claude', reverse_proxy: 'http://provider.invalid/v1', proxy_password: 'sk-ant-fixture', model: 'claude-opus-4-6',
                stream: false, max_tokens: 1024, messages: form === 'message' ? [...structuredClone(HISTORY), prefillMessage] : structuredClone(HISTORY),
                ...(form === 'field' ? { assistant_prefill: 'Start of reply' } : {}),
                structured_prefill: { enabled: true, output_method, type: 'normal' },
            }, fetch, { directories: f.scope.directories });
            assert.equal(calls.length, 1, 'the request is sent once, as it came');
            assert.equal(calls[0].messages.at(-1).role, 'user', 'nothing is continued, so no prefill is sent');
            if (output_method === 'schema') assert.ok(JSON.stringify(calls[0]).includes('"response"'), 'the reply schema is still requested');
            else assert.equal(JSON.stringify(calls[0].messages).includes('Return only a JSON object with one string field named'), true, 'the instruction is still sent');
            assert.equal(JSON.stringify(calls[0]).includes('"prefill"'), false, 'the internal marker never reaches the provider');
            assert.equal(capture.statusCode, 200);
            assert.equal(assistantPrefillWasSkipped(capture.body), false, 'nothing was skipped, so no notice');
        }
    }
});

test('a handler with its own transport inspects its reply through the probe and reaches the fetch underneath', async () => {
    const upstream = async () => new Response('ok');
    const { fetch } = createAssistantPrefillProbe(upstream);
    assert.equal(isAssistantPrefillProbe(fetch), true);
    assert.equal(isAssistantPrefillProbe(upstream), false);
    assert.equal(withoutAssistantPrefillProbe(fetch), upstream);
    assert.equal(withoutAssistantPrefillProbe(upstream), upstream);
    // A transport reply carries no headers, unlike a fetch reply.
    const transportReply = text => ({ ok: false, status: 400, statusText: 'Bad Request', text: async () => text });
    await assert.rejects(inspectAssistantPrefillTransport(fetch, transportReply(JSON.stringify({ message: 'Expected last role User or Tool' }))),
        { code: 'ASSISTANT_PREFILL_REJECTED' });
    const { fetch: other } = createAssistantPrefillProbe(upstream);
    const rebuilt = await inspectAssistantPrefillTransport(other, transportReply('{"message":"Invalid API key"}'));
    assert.equal(rebuilt.status, 400);
    assert.equal(await rebuilt.text(), '{"message":"Invalid API key"}', 'the error body can still be read by the handler');
    const plain = transportReply('{}');
    assert.equal(await inspectAssistantPrefillTransport(upstream, plain), plain, 'a plain fetch leaves the reply untouched');
});

test('the Bun LinkAPI transport and the json reply also carry the skip', () => {
    const source = fs.readFileSync(new URL('../src/endpoints/backends/chat-completions.js', import.meta.url), 'utf8');
    const claude = source.slice(source.indexOf('async function sendClaudeRequest('), source.indexOf('\nasync function ', source.indexOf('async function sendClaudeRequest(') + 1));
    assert.match(claude, /isAssistantPrefillProbe\(request\.fetch\)/, 'the Bun stream transport is still chosen underneath the probe');
    assert.match(claude, /inspectAssistantPrefillTransport\(request\.fetch, await fetchBunLinkApiStream\(/);
    const responses = source.slice(source.indexOf('function forwardResponsesApiStream('), source.indexOf('function convertResponsesEventToChatDelta('));
    assert.match(responses, /expressResponse\.write\(assistantPrefillSkippedFrame\(\)\)/);
    const announceStart = source.indexOf('function announceAssistantPrefillSkip(');
    const announce = source.slice(announceStart, source.indexOf('\n}\n', announceStart));
    assert.match(announce, /response\.send = /);
    assert.match(announce, /response\.json = /);
    assert.equal(/assistantPrefillPlan/.test(source), false, 'no unused plan is stored on the request');
});

test('an assistant prompt after the chat history is a prefill only while nothing follows it', async () => {
    const { assembleRoleplayChatPrompt } = await import('../src/generation/roleplay-chat-prompt.js');
    const preset = trailing => ({
        prompts: [
            { identifier: 'main', name: 'Main', role: 'system', system_prompt: true, content: 'Story' },
            { identifier: 'chatHistory', marker: true, system_prompt: true },
            { identifier: 'lead', name: 'Lead', role: 'assistant', content: 'She lowers her voice:' },
            ...(trailing ? [] : [{ identifier: 'nudge', name: 'Nudge', role: 'user', content: 'Continue the scene.' }]),
        ],
        prompt_order: [{ character_id: 100001, order: [
            { identifier: 'main', enabled: true }, { identifier: 'chatHistory', enabled: true }, { identifier: 'lead', enabled: true },
            ...(trailing ? [] : [{ identifier: 'nudge', enabled: true }]),
        ] }],
    });
    const assemble = async trailing => {
        const { messages } = await assembleRoleplayChatPrompt([{ role: 'user', content: 'Hello' }], { global: {} }, { active: preset(trailing) },
            { worldInfoBefore: '', worldInfoAfter: '', EMEntries: [], ANBeforeEntries: [], ANAfterEntries: [], WIDepthEntries: [] },
            { userName: 'User', characterName: 'Nova', substitute: value => value, transformPrompt: (_id, content) => content });
        return messages.find(message => message.content === 'She lowers her voice:');
    };
    assert.equal((await assemble(true))?.[PREFILL_MESSAGE_FLAG], true, 'a trailing assistant prompt continues the reply');
    assert.equal((await assemble(false))?.[PREFILL_MESSAGE_FLAG], undefined, 'an assistant prompt followed by a user prompt is not a prefill');
});

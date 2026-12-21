import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';
import * as outcomes from '../public/scripts/generation-outcome.js';
import * as assistantPrefill from '../public/scripts/assistant-prefill.js';
const source = fs.readFileSync(new URL('../public/scripts/openai.js', import.meta.url), 'utf8');
const extract = name => source.slice(source.indexOf(`export function ${name}`), source.indexOf('\n/**', source.indexOf(`export function ${name}`))).replace('export function', 'function');
const eventSource = fs.readFileSync(new URL('../public/scripts/sse-stream.js', import.meta.url), 'utf8');
const EventSourceStream = vm.runInNewContext(eventSource.slice(eventSource.indexOf('class EventSourceStream'), eventSource.indexOf('/**\n * Gets a delay')) + '\nEventSourceStream;', { TextDecoderStream, TransformStream, MessageEvent });
const sandbox = { ...outcomes, PREFILL_SKIPPED_EVENT: assistantPrefill.PREFILL_SKIPPED_EVENT, PREFILL_SKIPPED_FIELD: assistantPrefill.PREFILL_SKIPPED_FIELD,
    showAssistantPrefillSkippedToast() {},
    getEventSourceStream: () => new EventSourceStream(),
    ToolManager: { parseToolCalls: (calls, parsed) => calls.push(...(parsed.choices?.[0]?.delta?.tool_calls ?? [])) },
    getStreamingReply: (parsed, state) => { state.reasoning += parsed.choices?.[0]?.delta?.reasoning ?? ''; return parsed.choices?.[0]?.delta?.content ?? parsed.delta?.text ?? ''; },
    isGenerationLengthFinish: data => data.choices?.[0]?.finish_reason === 'length', parseChatCompletionLogprobs: () => null,
    checkQuotaError: () => {}, checkModerationError: () => {}, providerFailureText: message => message, toastr: { error() {} },
    console: { warn: (...args) => sandbox.warnings.push(args) }, warnings: [],
};
vm.createContext(sandbox);
vm.runInContext(extract('tryParseStreamingError') + '\n' + extract('readChatCompletionStream'), sandbox);
const encode = frame => 'data: ' + JSON.stringify(frame) + '\n\n';
const outcomeUi = fs.readFileSync(new URL('../public/scripts/generation-outcome-ui.js', import.meta.url), 'utf8');
const notice = vm.runInNewContext(outcomeUi.replace(/^import .*;$/gm, '').replaceAll('export function', 'function') + '\ngenerationBlockedNotice;', {
    t: parts => parts.join(''),
});
test('saved thinking-only failures distinguish output limits from ordinary completion and provider errors', () => {
    const outcome = reason => ({ version: 1, status: 'error', reason });
    assert.equal(notice(false, outcome('reasoning_only_length')), 'The provider reached its output limit after returning thinking but no reply text. Automatic agents were not run.');
    assert.equal(notice(false, outcome('reasoning_only')), 'The provider returned thinking but no reply text. Automatic agents were not run.');
    assert.equal(notice(false, outcome('error')), 'The provider ended this reply with an error. Automatic agents were not run.');
});
async function read(raw, canMultiSwipe = true) {
    const bytes = new TextEncoder().encode(raw);
    const body = new ReadableStream({ start(controller) { for (let i = 0; i < bytes.length; i += 7) controller.enqueue(bytes.slice(i, i + 7)); controller.close(); } });
    let last;
    for await (const chunk of sandbox.readChatCompletionStream({ body, status: 200, statusText: 'OK' }, { canMultiSwipe })()) last = chunk;
    return last;
}
for (const together of [false, true]) test(`browser reader isolates primary from secondary reasoning/tools/filter (${together ? 'same frame' : 'separate frames'})`, async () => {
    const primary = { index: 0, delta: { content: 'Primary' }, finish_reason: 'stop' };
    const secondary = { index: 1, delta: { content: 'Secondary', reasoning: 'Secondary thought', tool_calls: [{ forbidden: true }] }, finish_reason: 'content_filter' };
    const result = await read((together ? encode({ choices: [secondary, primary] }) : encode({ choices: [secondary] }) + encode({ choices: [primary] })) + 'data: [DONE]\n\n');
    assert.equal(result.text, 'Primary');
    assert.equal(result.state.outcome, null);
    assert.equal(result.state.reasoning, '');
    assert.equal(result.toolCalls.length, 0);
    assert.equal(result.state.outcomes[1].status, 'blocked');
    assert.equal(result.swipes[0], 'Secondary');
});
test('browser reader retains primary block after usage and blocked errors, with split transport chunks', async () => {
    for (const final of [encode({ choices: [{ delta: {}, finish_reason: 'content_filter' }] }), 'event: error\n' + encode({ error: { code: 'content_policy_violation' } })]) {
        const result = await read(encode({ choices: [{ delta: { content: 'Unfinished' } }] }) + final + encode({ usage: { total_tokens: 3 } }));
        assert.equal(result.text, 'Unfinished');
        assert.equal(result.state.outcome.status, 'blocked');
    }
});
test('browser reader preserves ordinary Anthropic stream and propagates genuine errors', async () => {
    const result = await read(encode({ type: 'message_start', message: { content: [] } }) + encode({ delta: { text: 'Hello' } }) + encode({ type: 'message_stop' }));
    assert.equal(result.text, 'Hello');
    await assert.rejects(read('event: error\n' + encode({ detail: 'unknown' })), /rejected/);
    assert.throws(() => sandbox.tryParseStreamingError({}, JSON.stringify({ error: { message: 'Error' } })), /Error/);
    assert.doesNotThrow(() => sandbox.tryParseStreamingError({}, 'not JSON'));
});

test('Companion token limit retains the HTTP status on quiet errors with identical text', () => {
    const message = 'request exceeds the context window: prompt (2074 tokens) + max tokens (64000) exceeds the context (40000). Send a smaller max_tokens (at most 37918 here)';
    for (const status of [400, 429, 502]) {
        assert.throws(() => sandbox.tryParseStreamingError({ status }, JSON.stringify({ error: { message } }), { quiet: true }),
            { message, failureShown: false, httpStatus: status, providerStatus: status });
    }
});

test('explicit error events and ordinary error envelopes each show one notice', async () => {
    const notices = [];
    sandbox.toastr.error = (...args) => notices.push(args);
    for (const raw of ['event: error\n' + encode({ detail: 'unavailable' }), encode({ error: { message: 'Unavailable' } })]) {
        notices.length = 0;
        await assert.rejects(read(raw));
        assert.equal(notices.length, 1);
        assert.ok(notices[0][0]);
        assert.notEqual(notices[0][0], 'OK');
    }
});

test('browser reader classifies provider error endings and parses no tools after them', async () => {
    const partial = encode({ choices: [{ index: 0, delta: { content: 'Unfinished' } }] });
    const toolAfter = encode({ choices: [{ index: 0, delta: { tool_calls: [{ id: 'late-tool' }] } }] });
    const bare = { choices: [{ index: 0, delta: {}, finish_reason: 'error' }] };
    const usage = { choices: [{ index: 0, delta: {}, finish_reason: 'error' }], usage: { total_tokens: 9 } };
    const withEnvelope = { choices: [{ index: 0, delta: {}, finish_reason: 'error' }], error: { message: 'upstream failed' } };
    for (const [final, warnings] of [[encode(bare), 0], [encode(bare) + 'data: [DONE]\n\n', 0], [encode(usage), 0],
        [encode(withEnvelope), 1], [encode(withEnvelope) + 'data: [DONE]\n\n', 1]]) {
        sandbox.warnings.length = 0;
        const result = await read(partial + final + toolAfter);
        assert.equal(result.text, 'Unfinished');
        assert.deepEqual(result.state.outcome, { version: 1, status: 'error', reason: 'error' });
        assert.equal(result.toolCalls.length, 0);
        assert.equal(sandbox.warnings.length, warnings);
    }
});

test('browser reader marks a stream that ends without a finish signal as cut short, and only that stream', async () => {
    const partial = encode({ choices: [{ index: 0, delta: { content: 'The reply ends in the middle of' } }] });
    const cut = await read(partial);
    assert.equal(cut.text, 'The reply ends in the middle of');
    assert.deepEqual(cut.state.outcome, { version: 1, status: 'truncated', reason: 'incomplete_stream' });
    for (const ending of ['data: [DONE]\n\n', encode({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }),
        encode({ type: 'message_stop' }), encode({ type: 'message_delta', delta: { stop_reason: 'end_turn' } }),
        encode({ candidates: [{ finishReason: 'STOP' }] }), encode({ type: 'message-end', delta: { finish_reason: 'COMPLETE' } })]) {
        assert.equal((await read(partial + ending)).state.outcome ?? null, null, ending);
    }
});

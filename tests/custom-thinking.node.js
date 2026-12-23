import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { setConfigFilePath } from '../src/util.js';
import { ANSWER, createThinkingProvider, PLAN, TOOL_ANSWER } from './custom-thinking-provider.js';

setConfigFilePath(fileURLToPath(new URL('../default/config.yaml', import.meta.url)));
const { handleChatCompletionsGenerate, handleChatCompletionsStatus, REASONING_STEP_DOWN_HEADER } = await import('../src/endpoints/backends/chat-completions.js');
const { createCapturingResponse, runBackendRequest } = await import('../src/endpoints/conversation-generation.js');
const { clearProviderRejections, DROPPED_PARAMETERS_HEADER } = await import('../src/endpoints/backends/provider-rejections.js');
const { SecretManager, SECRET_KEYS } = await import('../src/endpoints/secrets.js');
const { toolCallMessage } = await import('../src/generation/tool-call-replay.js');

const SAVED_KEYS = { [SECRET_KEYS.CUSTOM]: 'custom-key', [SECRET_KEYS.OPENAI]: 'saved-openai-key', [SECRET_KEYS.CLAUDE]: 'saved-claude-key', [SECRET_KEYS.MAKERSUITE]: 'saved-google-key' };
const tools = [{ type: 'function', function: { name: 'look_up', description: 'Look something up', parameters: { type: 'object', properties: {} } } }];

/** Each way a Custom connection can return thoughts, with the model that needs it. */
const ROUTES = [
    { name: 'Gemini over Chat Completions', model: 'gemini-helium', format: 'chat' },
    { name: 'Gemini behind a prefixing proxy', model: 'proxy/gemini-helium', format: 'chat' },
    { name: 'Gemini with separate reasoning', model: 'gemini-helium-rc', format: 'chat' },
    { name: 'Claude over a LiteLLM-style proxy', model: 'claude-sonnet-5-6', format: 'chat' },
    { name: 'OpenRouter-style reasoning', model: 'openrouter-style', format: 'chat' },
    { name: 'GPT over OpenAI Responses', model: 'gpt-6.3-astra', format: 'responses' },
    { name: 'Claude over Claude Messages', model: 'claude-sonnet-5-6', format: 'claude' },
    { name: 'Gemini over Google Gemini', model: 'gemini-helium', format: 'gemini' },
];

let provider;
let root;
before(async () => {
    provider = await createThinkingProvider();
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'neconyan-custom-thinking-'));
    const manager = new SecretManager({ root });
    for (const [key, value] of Object.entries(SAVED_KEYS)) manager.writeSecret(key, value);
});
after(async () => {
    await provider.close();
    fs.rmSync(root, { recursive: true, force: true });
});
beforeEach(() => {
    clearProviderRejections();
    provider.reset();
});

function requestFor(body) {
    return { body, headers: {}, socket: new EventEmitter(), user: { profile: { handle: 'owner' }, directories: { root } } };
}

function payload(extra) {
    return { chat_completion_source: 'custom', custom_url: provider.url, stream: false, messages: [{ role: 'user', content: 'Which road?' }],
        max_tokens: 4096, temperature: 0.8, top_p: 0.9, include_reasoning: true, reasoning_effort: 'high',
        custom_reasoning_param_name: 'reasoning_effort', custom_reasoning_param_format: 'openai', ...extra };
}

const generate = extra => {
    const body = payload(extra);
    return runBackendRequest(requestFor(body), handleChatCompletionsGenerate, body, {});
};

function readReply(reply) {
    const message = reply.choices?.[0]?.message ?? {};
    const parts = reply.responseContent?.parts ?? [];
    const blocks = Array.isArray(reply.content) ? reply.content : [];
    return {
        text: typeof message.content === 'string' && message.content ? message.content : '',
        thoughts: message.reasoning_content || message.reasoning || blocks.map(block => block.thinking ?? '').join('') || parts.filter(part => part.thought).map(part => part.text).join(''),
    };
}

for (const stream of [false, true]) {
    for (const { name, model, format } of ROUTES) {
        test(`${name} shows its thoughts${stream ? ' while streaming' : ''}`, async () => {
            const reply = await generate({ model, custom_api_format: format, stream });
            assert.deepEqual(readReply(reply), { text: ANSWER, thoughts: PLAN });
            assert.equal(provider.generations.length, 1);
        });

        test(`${name} gets its signature back after a tool call${stream ? ' while streaming' : ''}`, async () => {
            const connection = { model, custom_api_format: format, stream, tools, tool_choice: 'auto' };
            const { normaliseRoleplayToolCalls } = await import('../src/generation/roleplay-tool-calls.js');
            const first = await generate(connection);
            const calls = normaliseRoleplayToolCalls({ response: first }, ['look_up']);
            assert.equal(calls.length, 1, JSON.stringify(first));
            const messages = [{ role: 'user', content: 'Which road?' }, toolCallMessage(first, calls, ''), { role: 'tool', tool_call_id: calls[0].id, content: 'north' }];
            const second = await generate({ ...connection, messages });
            assert.equal(readReply(second).text, TOOL_ANSWER);
            assert.equal(provider.generations.length, 2, 'nothing had to be sent again');
        });
    }
}

for (const { name, model, format } of ROUTES) {
    test(`${name} is reached with the Custom key only`, async () => {
        await generate({ model, custom_api_format: format });
        assert.deepEqual(provider.generations.map(call => call.key), ['custom-key']);
        assert.ok(!/saved-(?:openai|claude|google)-key/.test(JSON.stringify(provider.calls)));
    });
}

test('without a Custom key the native formats send no saved key either', async () => {
    for (const { model, format } of ROUTES.filter(route => route.format !== 'chat')) {
        const body = payload({ model, custom_api_format: format });
        const request = { ...requestFor(body), anonymousCustom: true };
        await handleChatCompletionsGenerate(request, createCapturingResponse({ stream: false }));
    }
    assert.equal(provider.generations.length, 3);
    assert.ok(!/custom-key|saved-/.test(JSON.stringify(provider.calls)));
});

test('a Custom format without an address never falls back to the maker\'s own address', async () => {
    for (const format of ['responses', 'claude', 'gemini']) {
        const body = payload({ model: 'gpt-6.3-astra', custom_api_format: format, custom_url: '' });
        const capture = createCapturingResponse({ stream: false });
        let asked = false;
        await handleChatCompletionsGenerate({ ...requestFor(body), fetch: async () => { asked = true; throw new Error('unexpected request'); } }, capture);
        assert.equal(asked, false);
        assert.ok(capture.statusCode >= 400 || capture.body?.error);
    }
});

test('Custom headers and body additions and exclusions apply to every format', async () => {
    for (const { model, format } of ROUTES) {
        await generate({ model, custom_api_format: format, custom_include_headers: 'X-Room: blue', custom_include_body: 'metadata_note: kept', custom_exclude_body: '- max_tokens\n- max_output_tokens' });
        const call = provider.generations.at(-1);
        assert.equal(call.headers['x-room'], 'blue');
        assert.equal(call.body.metadata_note, 'kept');
        assert.ok(!('max_tokens' in call.body) && !('max_output_tokens' in call.body));
    }
});

test('no thoughts are asked for when the user turned them off', async () => {
    await generate({ model: 'gemini-helium', include_reasoning: false });
    await generate({ model: 'gemini-helium', custom_thought_request: 'off' });
    for (const call of provider.generations) assert.ok(!('extra_body' in call.body));
    await generate({ model: 'gpt-6.3-astra', custom_api_format: 'responses', include_reasoning: false });
    assert.equal(provider.generations.at(-1).body.reasoning.summary, undefined);
});

test('a plain Custom request keeps the fields it had', async () => {
    await generate({ model: 'plain-model' });
    // cache_prompt is what a local address already received.
    const sent = { ...provider.generations[0].body };
    delete sent.cache_prompt;
    assert.deepEqual(sent, { model: 'plain-model', messages: [{ role: 'user', content: 'Which road?' }], stream: false,
        max_tokens: 4096, temperature: 0.8, top_p: 0.9, reasoning_effort: 'high' });
});

const EXTRAS = { logit_bias: { 101: 3 }, stop: ['User:'], logprobs: 5 };

test('GPT 6.3 Astra on Custom Chat Completions gets no word bias, stop strings or token probabilities', async () => {
    for (const model of ['gpt-6.3-astra', 'openai/gpt-6.3-astra']) {
        await generate({ ...EXTRAS, model });
        const { body } = provider.generations.at(-1);
        for (const key of ['logit_bias', 'stop', 'logprobs', 'top_logprobs']) assert.ok(!(key in body), `${key} was sent for ${model}`);
        assert.equal(body.max_tokens, 4096, 'the token limit keeps the name some proxies need');
    }
});

test('an ordinary Custom model still gets word bias, stop strings and token probabilities', async () => {
    await generate({ ...EXTRAS, model: 'plain-model' });
    const sent = { ...provider.generations[0].body };
    delete sent.cache_prompt;
    assert.deepEqual(sent, { model: 'plain-model', messages: [{ role: 'user', content: 'Which road?' }], stream: false,
        max_tokens: 4096, temperature: 0.8, top_p: 0.9, reasoning_effort: 'high',
        logit_bias: { 101: 3 }, stop: ['User:'], logprobs: true, top_logprobs: 5 });
});

test('a chat asking Gemini 3 or later for None is refused before anything is sent', async () => {
    for (const [model, levels] of [['gemini-helium', ['min', 'low', 'medium', 'high', 'xhigh']], ['proxy/gemini-helium', ['min', 'low', 'medium', 'high', 'xhigh']], ['gemini-3-something-new', null]]) {
        const body = payload({ model, reasoning_effort: 'none' });
        const capture = createCapturingResponse({ stream: false });
        await handleChatCompletionsGenerate(requestFor(body), capture);
        assert.equal(capture.statusCode, 400, model);
        if (levels) assert.deepEqual(capture.body.error.supported_reasoning_efforts, levels);
        else assert.match(capture.body.error.message, /Reasoning cannot be turned off for this Gemini model/);
    }
    assert.equal(provider.generations.length, 0);
});

test('background work steps None down on Gemini 3 and later', async () => {
    for (const [model, sent] of [['gemini-helium', 'minimal'], ['gemini-3-something-new', 'low']]) {
        const body = payload({ model, reasoning_effort: 'none', reasoning_effort_step_down: true });
        await handleChatCompletionsGenerate(requestFor(body), createCapturingResponse({ stream: false }));
        assert.equal(provider.generations.at(-1).body.reasoning_effort, sent);
    }
});

test('None still reaches Gemini 2.5, and any Gemini when every level is offered', async () => {
    await generate({ model: 'gemini-2.5-flash', reasoning_effort: 'none' });
    await generate({ model: 'gemini-helium', reasoning_effort: 'none', custom_reasoning_offer_all_levels: true });
    assert.deepEqual(provider.generations.map(call => call.body.reasoning_effort), ['none', 'none']);
});

test('GPT 6.3 Astra never receives top P or the other samplers', async () => {
    const samplers = { temperature: 0.8, top_p: 0.9, frequency_penalty: 0.2, presence_penalty: 0.2 };
    for (const stream of [false, true]) {
        for (const effort of ['low', 'high', undefined]) {
            await generate({ ...samplers, model: 'gpt-6.3-astra', stream, reasoning_effort: effort });
            await generate({ ...samplers, model: 'gpt-6.3-astra', stream, reasoning_effort: effort, custom_api_format: 'responses' });
            for (const source of ['openai', 'openai_responses']) {
                await generate({ ...samplers, model: 'gpt-6.3-astra', stream, reasoning_effort: effort, chat_completion_source: source, reverse_proxy: provider.url, proxy_password: 'proxy-key' });
            }
        }
    }
    assert.equal(provider.generations.length, 24, 'the provider never refused, so nothing was sent twice');
    for (const { body } of provider.generations) {
        for (const key of Object.keys(samplers)) assert.ok(!(key in body), `${key} was sent`);
    }
});

test('a chat asking Gemini Helium for Maximum is refused before anything is sent', async () => {
    for (const model of ['gemini-helium', 'proxy/gemini-helium', '[x]gemini-4-helium']) {
        const body = payload({ model, reasoning_effort: 'max' });
        const capture = createCapturingResponse({ stream: false });
        await handleChatCompletionsGenerate(requestFor(body), capture);
        assert.equal(capture.statusCode, 400);
        assert.deepEqual(capture.body.error.supported_reasoning_efforts, ['min', 'low', 'medium', 'high', 'xhigh']);
    }
    assert.equal(provider.generations.length, 0);
});

test('background work asks Gemini Helium for Extra High instead of Maximum', async () => {
    const body = payload({ model: 'gemini-helium', reasoning_effort: 'max', reasoning_effort_step_down: true });
    const capture = createCapturingResponse({ stream: false });
    await handleChatCompletionsGenerate(requestFor(body), capture);
    assert.equal(provider.generations[0].body.reasoning_effort, 'xhigh');
    assert.deepEqual(JSON.parse(decodeURIComponent(capture.getHeader(REASONING_STEP_DOWN_HEADER))), { model: 'gemini-helium', requested: 'max', sent: 'xhigh' });
});

test('an endpoint that refuses the thought request still answers, and is not asked that way again', async () => {
    const body = payload({ model: 'strict-gemini-helium' });
    const capture = createCapturingResponse({ stream: false });
    await handleChatCompletionsGenerate(requestFor(body), capture);
    assert.equal(capture.body.choices[0].message.content, ANSWER);
    assert.equal(capture.getHeader(DROPPED_PARAMETERS_HEADER), 'extra_body');
    assert.deepEqual(provider.generations.map(call => 'extra_body' in call.body), [true, false]);
    await generate({ model: 'strict-gemini-helium' });
    assert.equal(provider.generations.length, 3);
    assert.ok(!('extra_body' in provider.generations[2].body));
});

test('a way of asking the user chose is never taken out for them', async () => {
    await assert.rejects(generate({ model: 'strict-gemini-helium', custom_thought_request: 'google' }));
    assert.equal(provider.generations.length, 1);
});

test('the model list follows the format and uses the Custom key only', async () => {
    for (const format of ['chat', 'responses', 'claude', 'gemini']) {
        provider.reset();
        const body = { chat_completion_source: 'custom', custom_url: provider.url, custom_api_format: format };
        const capture = createCapturingResponse({ stream: false });
        await handleChatCompletionsStatus(requestFor(body), capture);
        assert.ok(capture.body.data.some(model => model.id === 'gemini-helium'), `${format}: ${JSON.stringify(capture.body)}`);
        const request = provider.calls.find(call => call.method === 'GET');
        assert.equal(request.key, 'custom-key');
        assert.ok(!/saved-/.test(JSON.stringify(provider.calls)));
    }
});

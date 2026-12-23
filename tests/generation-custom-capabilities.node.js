import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { setConfigFilePath } from '../src/util.js';
import { buildChatCompletionSamplerMetadata } from '../public/scripts/openai-model-capabilities.js';
import { CAPABILITY_RECORD_KEY } from '../public/scripts/model-capability-discovery.js';
import { createCustomCapabilityProvider } from './custom-capability-provider.js';

setConfigFilePath(fileURLToPath(new URL('../default/config.yaml', import.meta.url)));
const { handleChatCompletionsGenerate, handleChatCompletionsStatus, REASONING_STEP_DOWN_HEADER } = await import('../src/endpoints/backends/chat-completions.js');
const { createCapturingResponse, runBackendRequest } = await import('../src/endpoints/conversation-generation.js');
const { attachCustomCapabilities, clearCustomCapabilityCache } = await import('../src/endpoints/backends/custom-capability-discovery.js');
const { captureChatProfile, captureGenerationBinding } = await import('../src/generation/profiles.js');
const { runChatProfile } = await import('../src/generation/service.js');
const { acceptChildJobs, acceptJob, getJob } = await import('../src/jobs/store.js');

const MODEL = 'acme/reasoner-large';
const reported = {
    version: 1,
    id: MODEL,
    reasoning: { efforts: ['low', 'medium', 'high'], mandatory: false, defaultEffort: 'medium', unrecognised: [], source: 'models-list' },
    samplers: { parameters: ['max_tokens', 'temperature', 'top_p', 'min_p', 'seed', 'reasoning'], source: 'models-list' },
    fetchedAt: 1,
};
const metadata = buildChatCompletionSamplerMetadata('custom', MODEL, { id: MODEL, [CAPABILITY_RECORD_KEY]: reported });

let provider;
before(async () => { provider = await createCustomCapabilityProvider(); });
after(async () => { await provider.close(); });
beforeEach(() => {
    clearCustomCapabilityCache();
    provider.reset();
});

function tempRoot(t) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neconyan-custom-capabilities-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    return root;
}

function providerWire() {
    const bodies = [];
    return { bodies, fetch: async (_url, config) => {
        bodies.push(JSON.parse(config.body));
        return { ok: true, status: 200, statusText: 'OK', headers: new Headers(),
            json: async () => ({ choices: [{ index: 0, message: { role: 'assistant', content: 'Fresh reply' }, finish_reason: 'stop' }] }) };
    } };
}

async function generate(t, extra, { wire = providerWire(), handle = 'owner' } = {}) {
    const body = { chat_completion_source: 'custom', custom_url: 'http://provider.invalid/v1', model: MODEL, stream: false,
        messages: [{ role: 'user', content: 'Hello' }], max_tokens: 64, custom_reasoning_param_name: 'reasoning_effort',
        custom_reasoning_param_format: 'openai', ...extra };
    const capture = createCapturingResponse({ stream: false });
    const request = { body, headers: {}, socket: new EventEmitter(), anonymousCustom: true, fetch: wire.fetch,
        user: { profile: { handle }, directories: { root: tempRoot(t) } } };
    await handleChatCompletionsGenerate(request, capture);
    const header = capture.getHeader(REASONING_STEP_DOWN_HEADER);
    return { capture, wire, stepDown: header ? JSON.parse(decodeURIComponent(header)) : null };
}

test('chat keeps refusing a reasoning level the endpoint does not report', async t => {
    const { capture, wire, stepDown } = await generate(t, { reasoning_effort: 'xhigh', model_sampler_metadata: metadata });
    assert.equal(capture.statusCode, 400);
    assert.equal(capture.body.error.code, 'UNSUPPORTED_REASONING_EFFORT');
    assert.deepEqual(capture.body.error.supported_reasoning_efforts, ['low', 'medium', 'high']);
    assert.equal(wire.bodies.length, 0, 'the provider is never asked');
    assert.equal(stepDown, null);
});

test('background work steps an unreported level down and says so in a response header', async t => {
    const { capture, wire, stepDown } = await generate(t, { reasoning_effort: 'xhigh', frequency_penalty: 0.4,
        model_sampler_metadata: metadata, reasoning_effort_step_down: true });
    assert.equal(capture.statusCode, 200);
    assert.equal(wire.bodies.length, 1);
    const [sent] = wire.bodies;
    assert.equal(sent.reasoning_effort, 'high');
    assert.ok(!Object.hasOwn(sent, 'frequency_penalty'), 'an unreported sampler is dropped');
    assert.ok(!Object.hasOwn(sent, 'reasoning_effort_step_down'));
    assert.ok(!Object.hasOwn(sent, 'model_sampler_metadata'));
    assert.deepEqual(stepDown, { model: MODEL, requested: 'xhigh', sent: 'high' });
});

test('a reported level is sent unchanged without a step-down header', async t => {
    const { wire, stepDown } = await generate(t, { reasoning_effort: 'medium', model_sampler_metadata: metadata, reasoning_effort_step_down: true });
    assert.equal(wire.bodies[0].reasoning_effort, 'medium');
    assert.equal(stepDown, null);
});

test('a request without metadata borrows what the endpoint reported earlier', async t => {
    await attachCustomCapabilities({ models: [{ id: MODEL, supported_parameters: reported.samplers.parameters,
        reasoning: { supported_efforts: ['low', 'medium', 'high'], mandatory: false } }],
    baseUrl: 'http://provider.invalid/v1', handle: 'owner', apiKey: '', headers: {} });
    const { wire, stepDown } = await generate(t, { reasoning_effort: 'max', frequency_penalty: 0.4 });
    assert.equal(wire.bodies[0].reasoning_effort, 'high');
    assert.ok(!Object.hasOwn(wire.bodies[0], 'frequency_penalty'));
    assert.deepEqual(stepDown, { model: MODEL, requested: 'max', sent: 'high' });

    const other = await generate(t, { reasoning_effort: 'max', frequency_penalty: 0.4 }, { handle: 'someone-else' });
    assert.equal(other.wire.bodies[0].reasoning_effort, 'max', 'another account never sees this cache');
    assert.equal(other.wire.bodies[0].frequency_penalty, 0.4);
});

test('an endpoint that reported nothing keeps today\'s request', async t => {
    const { wire, stepDown } = await generate(t, { reasoning_effort: 'xhigh', frequency_penalty: 0.4 });
    assert.equal(wire.bodies[0].reasoning_effort, 'xhigh');
    assert.equal(wire.bodies[0].frequency_penalty, 0.4);
    assert.equal(stepDown, null);
});

function customProfileFixture(t, { effort = 'xhigh', model = MODEL, family = 'openrouter', oai = {} } = {}) {
    const root = tempRoot(t);
    const url = provider.url(family);
    const profile = { id: 'custom-agent', mode: 'cc', api: 'custom', model, 'api-url': url };
    const settings = { _settingsRevision: 2, main_api: 'openai', max_context: 8192,
        power_user: { custom_stopping_strings: '[]' },
        active_generation: { api: 'openai', source: 'custom', model },
        oai_settings: { chat_completion_source: 'custom', custom_url: url, custom_model: model,
            reasoning_effort: effort, custom_reasoning_param_name: 'reasoning_effort', custom_reasoning_param_format: 'openai',
            temp_openai: 1, freq_pen_openai: 0.4, top_p_openai: 1, n: 1, ...oai },
        extension_settings: { connectionManager: { profiles: [profile] } } };
    const directories = { root };
    fs.writeFileSync(path.join(root, 'settings.json'), JSON.stringify(settings));
    const binding = captureChatProfile(directories, profile.id);
    return { directories, binding,
        options: { context: { owner: 'tester', directories }, binding, generationType: 'normal',
            messages: [{ role: 'user', content: 'Agent step.' }], maxTokens: 64 } };
}

const chatBodies = () => provider.requests.filter(entry => entry.method === 'POST' && entry.path.endsWith('/chat/completions')).map(entry => entry.body);

test('a background job through a Custom profile steps down and records it on the job and its parent', async t => {
    const fixture = customProfileFixture(t);
    const parent = acceptJob(fixture.directories, { owner: 'tester', type: 'conversation.turn', submissionKey: 'parent', intent: {} }).job;
    const [child] = acceptChildJobs(fixture.directories, parent.id, [{ participantKey: 'agent', intent: {} }]);
    const jobContext = { job: child, directories: fixture.directories, signal: new AbortController().signal };
    const result = await runChatProfile({ ...fixture.options, jobContext });
    assert.equal(result.text, 'Mock reply.');
    const [sent] = chatBodies();
    assert.equal(sent.model, MODEL);
    assert.equal(sent.reasoning_effort, 'high');
    assert.ok(!Object.hasOwn(sent, 'frequency_penalty'));
    assert.ok(!Object.hasOwn(sent, 'neconyan_reasoning_step_down'));
    const fact = { model: MODEL, requested: 'xhigh', sent: 'high' };
    assert.deepEqual(getJob(fixture.directories, child.id).reasoningStepDowns, [fact]);
    assert.deepEqual(getJob(fixture.directories, parent.id).reasoningStepDowns, [fact]);

    const [again] = acceptChildJobs(fixture.directories, parent.id, [{ participantKey: 'agent-2', intent: {} }]);
    await runChatProfile({ ...fixture.options, jobContext: { ...jobContext, job: again } });
    assert.deepEqual(getJob(fixture.directories, parent.id).reasoningStepDowns, [fact], 'the same step-down is noted once');
    assert.equal(provider.requests.filter(entry => entry.path === '/openrouter/v1/models').length, 1, 'the catalogue is read once');
});

test('a Custom profile without a job steps down and only logs it', async t => {
    const fixture = customProfileFixture(t, { effort: 'max' });
    await runChatProfile(fixture.options);
    assert.equal(chatBodies()[0].reasoning_effort, 'high');
});

test('a Custom profile on an endpoint that reports nothing sends the saved level', async t => {
    const fixture = customProfileFixture(t, { model: 'plain-model', family: 'plain' });
    await runChatProfile(fixture.options);
    const [sent] = chatBodies();
    assert.equal(sent.reasoning_effort, 'xhigh');
    assert.equal(sent.frequency_penalty, 0.4);
});

test('a chat that says it is not background work is refused even when the server fills in what the endpoint reported', async t => {
    await attachCustomCapabilities({ models: [{ id: MODEL, supported_parameters: reported.samplers.parameters,
        reasoning: { supported_efforts: ['low', 'medium', 'high'], mandatory: false } }],
    baseUrl: 'http://provider.invalid/v1', handle: 'owner', apiKey: '', headers: {} });
    const { capture, wire, stepDown } = await generate(t, { reasoning_effort: 'max', reasoning_effort_step_down: false });
    assert.equal(capture.statusCode, 400);
    assert.equal(capture.body.error.code, 'UNSUPPORTED_REASONING_EFFORT');
    assert.equal(wire.bodies.length, 0);
    assert.equal(stepDown, null);
});

test('a chat reply written by a server job refuses an unreported level with the browser\'s own message', async t => {
    const refusedInBrowser = (await generate(t, { reasoning_effort: 'xhigh', model_sampler_metadata: metadata })).capture.body.error;
    for (const kind of ['profile', 'active']) {
        clearCustomCapabilityCache();
        provider.reset();
        const fixture = customProfileFixture(t);
        const binding = kind === 'active' ? captureGenerationBinding(fixture.directories, { kind: 'active' }, { settingsRevision: 2 }) : fixture.binding;
        const job = acceptJob(fixture.directories, { owner: 'tester', type: 'roleplay.reply', submissionKey: kind, intent: {} }).job;
        await assert.rejects(runChatProfile({ ...fixture.options, binding, refuseUnsupportedReasoning: true,
            jobContext: { job, directories: fixture.directories, signal: new AbortController().signal } }), error => {
            assert.equal(error.status, 400);
            assert.equal(error.code, 'UNSUPPORTED_REASONING_EFFORT');
            assert.equal(error.message, refusedInBrowser.message);
            return true;
        }, kind);
        assert.equal(chatBodies().length, 0, 'the provider is never asked');
        assert.equal(getJob(fixture.directories, job.id).reasoningStepDowns, undefined);
    }
});

test('a chat reply written by a server job sends a reported level, and any level when nothing is reported', async t => {
    await runChatProfile({ ...customProfileFixture(t, { effort: 'medium' }).options, refuseUnsupportedReasoning: true });
    await runChatProfile({ ...customProfileFixture(t, { model: 'plain-model', family: 'plain' }).options, refuseUnsupportedReasoning: true });
    assert.deepEqual(chatBodies().map(body => body.reasoning_effort), ['medium', 'xhigh']);
    for (const body of chatBodies()) assert.ok(!Object.hasOwn(body, 'reasoning_effort_step_down'));
});

test('prefixed models that share a name each keep their own levels, samplers and literal ID', async t => {
    const oai = { top_k_openai: 40, min_p_openai: 0.1, repetition_penalty_openai: 1.2, seed: 7 };
    const samplers = body => Object.fromEntries(['temperature', 'top_p', 'frequency_penalty', 'top_k', 'min_p', 'repetition_penalty', 'seed']
        .filter(key => Object.hasOwn(body, key)).map(key => [key, body[key]]));
    const expected = {
        'kimi/kimi-k3': ['high', { top_k: 40, seed: 7 }],
        '[kimi]kimi-k3': ['medium', { min_p: 0.1 }],
        '[kimi] kimi-k3': ['low', { repetition_penalty: 1.2 }],
    };
    for (const [model, [effort, sent]] of Object.entries(expected)) {
        provider.reset();
        const fixture = customProfileFixture(t, { model, family: 'kimi', oai });
        const job = acceptJob(fixture.directories, { owner: 'tester', type: 'roleplay.agent', submissionKey: model, intent: {} }).job;
        await runChatProfile({ ...fixture.options, jobContext: { job, directories: fixture.directories, signal: new AbortController().signal } });
        const [body] = chatBodies();
        assert.equal(body.model, model, 'the literal ID is sent');
        assert.equal(body.reasoning_effort, effort, model);
        assert.deepEqual(samplers(body), sent, model);
        assert.deepEqual(getJob(fixture.directories, job.id).reasoningStepDowns, [{ model, requested: 'xhigh', sent: effort }]);
    }
    provider.reset();
    await runChatProfile(customProfileFixture(t, { model: 'kimi-k3', family: 'kimi', oai }).options);
    assert.equal(chatBodies()[0].model, 'kimi-k3');
    assert.equal(chatBodies()[0].reasoning_effort, 'high', 'the bare name borrows nothing reported and uses its documented levels');
});

test('a model list asked for without credentials sends no key, whatever the page included', async t => {
    const directories = { root: tempRoot(t) };
    fs.writeFileSync(path.join(directories.root, 'secrets.json'), JSON.stringify({ api_key_custom: [{ id: 'one', value: 'sk-saved', active: true }] }));
    const status = extra => runBackendRequest({ user: { profile: { handle: 'owner' }, directories }, headers: {} }, handleChatCompletionsStatus,
        { chat_completion_source: 'custom', custom_url: provider.url('plain'), custom_include_headers: 'X-Team: "blue"', ...extra });
    await status({ custom_anonymous: true, secret_id: 'one' });
    assert.ok(provider.requests.length > 1);
    for (const request of provider.requests) {
        assert.equal(request.authorization?.replace(/^Bearer\s*/, '') || null, null, request.path);
        assert.equal(request.headers['x-team'], undefined, request.path);
    }
    provider.reset();
    await status({});
    assert.equal(provider.requests[0].authorization, 'Bearer sk-saved');
    assert.equal(provider.requests[0].headers['x-team'], 'blue');
});

test('the server\'s own model-list read withholds a key that was never paired with the address', async t => {
    for (const [marker, authorization, team] of [['https://old.example', '', undefined], ['', 'Bearer sk-saved', 'blue']]) {
        clearCustomCapabilityCache();
        provider.reset();
        const fixture = customProfileFixture(t, { effort: 'medium', oai: { custom_credentials_origin: marker, custom_include_headers: 'X-Team: "blue"' } });
        fs.writeFileSync(path.join(fixture.directories.root, 'secrets.json'), JSON.stringify({ api_key_custom: [{ id: 'one', value: 'sk-saved', active: true }] }));
        await runChatProfile({ ...fixture.options, binding: captureGenerationBinding(fixture.directories, { kind: 'active' }, { settingsRevision: 2 }) });
        const reads = provider.requests.filter(request => request.method === 'GET');
        assert.ok(reads.length >= 1);
        for (const request of reads) {
            assert.equal(request.authorization?.replace(/^Bearer\s*$/, '') ?? '', authorization);
            assert.equal(request.headers['x-team'], team);
        }
    }
});

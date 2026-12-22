/* eslint playwright/expect-expect: off -- These checks use node:assert, not Playwright assertions. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { setConfigFilePath } from '../src/util.js';
import { CUSTOM_CAPABILITY_FIXTURES, createCustomCapabilityProvider } from './custom-capability-provider.js';

setConfigFilePath(fileURLToPath(new URL('../default/config.yaml', import.meta.url)));
const discovery = await import('../src/endpoints/backends/custom-capability-discovery.js');
const { CAPABILITY_RECORD_KEY } = await import('../public/scripts/model-capability-discovery.js');
const { handleChatCompletionsStatus } = await import('../src/endpoints/backends/chat-completions.js');
const { runBackendRequest } = await import('../src/endpoints/conversation-generation.js');
const { SECRET_KEYS } = await import('../src/endpoints/secrets.js');

let provider;

before(async () => {
    provider = await createCustomCapabilityProvider();
});

after(async () => {
    await provider.close();
});

beforeEach(() => {
    discovery.clearCustomCapabilityCache();
    provider.reset();
});

const models = family => structuredClone(CUSTOM_CAPABILITY_FIXTURES[family].models);
const byId = list => Object.fromEntries(list.map(entry => [entry.id, entry[CAPABILITY_RECORD_KEY] ?? null]));
const reportsNothing = record => record === undefined || record === null
    || (record.reasoning.efforts === null && record.reasoning.mandatory === null && record.samplers.parameters === null);
const extraPaths = () => provider.requests.map(request => `${request.method} ${request.path}`);

async function attach(family, extra = {}) {
    const list = models(family);
    await discovery.attachCustomCapabilities({ models: list, baseUrl: provider.url(family), handle: 'owner', secretId: 'key-1', apiKey: 'sk-fixture', ...extra });
    return byId(list);
}

test('a model list that reports capabilities needs no extra calls', async () => {
    const records = await attach('openrouter');
    assert.deepEqual(extraPaths(), []);
    assert.deepEqual(records['acme/reasoner-large'].reasoning.efforts, ['low', 'medium', 'high']);
    assert.equal(records['acme/reasoner-large'].reasoning.defaultEffort, 'medium');
    assert.deepEqual(records['acme/reasoner-large'].samplers.parameters, ['max_tokens', 'temperature', 'top_p', 'min_p', 'seed', 'reasoning']);
    assert.deepEqual(records['acme/always-thinks'].reasoning.efforts, ['high', 'max']);
    assert.equal(records['acme/always-thinks'].reasoning.mandatory, true);
    assert.deepEqual(records['acme/minimal-none'].reasoning.efforts, ['none', 'min', 'high']);
    assert.deepEqual(records['acme/no-reasoning'].reasoning.efforts, []);
    assert.equal(records['acme/no-reasoning'].reasoning.source, 'models-list');
});

test('NanoGPT-style detailed lists are read when the plain list says nothing', async () => {
    const records = await attach('nanogpt');
    assert.ok(extraPaths().includes('GET /nanogpt/v1/models?detailed=true'));
    assert.deepEqual(records['n/one'].reasoning.efforts, ['low', 'high']);
    assert.deepEqual(records['n/one'].samplers.parameters, ['temperature', 'min_p', 'reasoning_effort']);
    assert.equal(records['n/one'].reasoning.source, 'models-list-detailed');
    assert.deepEqual(records['n/empty'].reasoning.efforts, []);
    assert.equal(records['n/empty'].samplers.parameters, null);
});

test('LiteLLM model info and model groups fill in samplers and levels', async () => {
    const records = await attach('litellm');
    assert.ok(extraPaths().includes('GET /litellm/v1/model/info'));
    assert.ok(extraPaths().includes('GET /litellm/model_group/info'));
    assert.deepEqual(records['lite-think'].samplers.parameters, ['temperature', 'top_p', 'seed', 'reasoning_effort']);
    assert.deepEqual(records['lite-think'].reasoning.efforts, ['low', 'medium', 'high']);
    assert.equal(records['lite-think'].reasoning.source, 'litellm-model-group-info');
    assert.deepEqual(records['lite-plain'].samplers.parameters, ['temperature', 'seed']);
    assert.deepEqual(records['lite-plain'].reasoning.efforts, []);
});

test('llama.cpp props describe the one loaded model', async () => {
    const records = await attach('llamacpp');
    assert.ok(extraPaths().includes('GET /llamacpp/props'));
    assert.deepEqual(records['local-gguf'].reasoning.efforts, ['low', 'medium', 'high']);
    assert.equal(records['local-gguf'].reasoning.source, 'llamacpp-props');
    assert.equal(records['local-gguf'].samplers.parameters, null);
});

test('Ollama thinking levels come from api/show for each listed model', async () => {
    const records = await attach('ollama');
    const shows = provider.requests.filter(request => request.path === '/ollama/api/show');
    assert.deepEqual(shows.map(request => request.body.model).sort(), ['gpt-oss:20b', 'llama3:8b']);
    assert.ok(shows.every(request => request.method === 'POST'));
    assert.deepEqual(records['gpt-oss:20b'].reasoning.efforts, ['low', 'medium', 'high']);
    assert.deepEqual(records['llama3:8b'].reasoning.efforts, []);
});

test('an endpoint that reports nothing costs one round of read-only calls, then none until the cache expires', async () => {
    const first = await attach('plain');
    assert.deepEqual(Object.keys(first), ['plain-model', 'plain-other']);
    assert.ok(Object.values(first).every(reportsNothing));
    const calls = provider.requests.slice();
    assert.ok(calls.length > 0 && calls.length <= 6, `unexpected lookups: ${extraPaths().join(', ')}`);
    for (const call of calls) {
        assert.ok(call.path.startsWith('/plain/') || call.path.startsWith('/api/') || call.path === '/props' || call.path.startsWith('/model_group'), call.path);
        assert.ok(['GET', 'POST'].includes(call.method));
        assert.equal(call.authorization, 'Bearer sk-fixture');
        assert.ok(!call.path.includes('chat/completions'));
    }
    assert.ok(calls.filter(call => call.method === 'POST').every(call => call.path.endsWith('/api/show')));

    provider.reset();
    await attach('plain');
    assert.deepEqual(extraPaths(), [], 'the negative cache stops repeat lookups');

    await attach('plain', { apiKey: 'sk-other' });
    assert.ok(provider.requests.length > 0, 'a different key is a different endpoint');

    provider.reset();
    await attach('plain', { force: true });
    assert.ok(provider.requests.length > 0, 'Connect re-reads');
});

test('lookups never follow a redirect', async () => {
    const records = await attach('redirect');
    assert.ok(extraPaths().includes('GET /redirect/v1/model/info'));
    assert.ok(!extraPaths().includes('GET /litellm/v1/model/info'));
    assert.ok(reportsNothing(records['redirected-model']));
});

test('lookups stay on the origin of the endpoint', async () => {
    const seen = [];
    const fetch = async (url) => {
        seen.push(String(url));
        return { ok: false, status: 404, headers: new Map(), body: { destroy() {} }, text: async () => '' };
    };
    const list = [{ id: 'm' }];
    await discovery.attachCustomCapabilities({ models: list, baseUrl: 'https://api.example.test/v1', handle: 'owner', apiKey: 'k', fetch });
    assert.ok(seen.length > 0);
    assert.ok(seen.every(url => new URL(url).origin === 'https://api.example.test'), seen.join(', '));
});

test('a failing or hanging endpoint never fails the model list', async () => {
    const list = [{ id: 'm' }];
    const fetch = () => new Promise(() => {});
    const started = Date.now();
    await discovery.attachCustomCapabilities({ models: list, baseUrl: 'https://api.example.test/v1', handle: 'owner', apiKey: 'k', fetch });
    assert.ok(Date.now() - started < discovery.CAPABILITY_LOOKUP_BUDGET_MS + 1000);
    assert.ok(reportsNothing(list[0][CAPABILITY_RECORD_KEY]));

    const throwing = [{ id: 'm' }];
    await discovery.attachCustomCapabilities({ models: throwing, baseUrl: 'https://other.example.test/v1', handle: 'owner', apiKey: 'k', fetch: async () => { throw new Error('boom'); } });
    assert.ok(reportsNothing(throwing[0][CAPABILITY_RECORD_KEY]));
});

test('peek reads only the cache', async () => {
    const endpoint = { baseUrl: provider.url('litellm'), handle: 'owner', secretId: 'key-1', apiKey: 'sk-fixture', headers: {} };
    assert.equal(discovery.peekCustomCapabilityRecord(endpoint, 'lite-think'), undefined);
    await attach('litellm');
    provider.reset();
    assert.deepEqual(discovery.peekCustomCapabilityRecord(endpoint, 'lite-think').reasoning.efforts, ['low', 'medium', 'high']);
    assert.equal(discovery.peekCustomCapabilityRecord({ ...endpoint, baseUrl: `${provider.url('litellm')}/` }, 'lite-think').id, 'lite-think');
    assert.equal(discovery.peekCustomCapabilityRecord(endpoint, 'unknown-model'), null);
    assert.equal(discovery.peekCustomCapabilityRecord({ ...endpoint, handle: 'someone-else' }, 'lite-think'), undefined);
    assert.deepEqual(extraPaths(), []);
});

function makeDirectories() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'custom-capability-discovery-'));
    fs.writeFileSync(path.join(root, 'secrets.json'), JSON.stringify({
        [SECRET_KEYS.CUSTOM]: [{ id: 'key-1', value: 'sk-fixture', label: 'Fixture', active: true }],
    }));
    return { root };
}

test('the Custom status check returns capability records with the model list', async () => {
    const request = { user: { profile: { handle: 'owner' }, directories: makeDirectories() }, headers: {} };
    const status = await runBackendRequest(request, handleChatCompletionsStatus,
        { chat_completion_source: 'custom', custom_url: provider.url('litellm'), secret_id: 'key-1' });
    const records = byId(status.data);
    assert.deepEqual(records['lite-think'].reasoning.efforts, ['low', 'medium', 'high']);
    assert.ok(provider.requests.every(call => call.authorization === 'Bearer sk-fixture'));

    provider.reset();
    await runBackendRequest(request, handleChatCompletionsStatus,
        { chat_completion_source: 'custom', custom_url: provider.url('plain'), secret_id: 'key-1' });
    const plainCalls = provider.requests.length;
    provider.reset();
    await runBackendRequest(request, handleChatCompletionsStatus,
        { chat_completion_source: 'custom', custom_url: provider.url('plain'), secret_id: 'key-1' });
    assert.deepEqual(extraPaths(), ['GET /plain/v1/models'], 'a second status check reuses what was learnt');
    provider.reset();
    await runBackendRequest(request, handleChatCompletionsStatus,
        { chat_completion_source: 'custom', custom_url: provider.url('plain'), secret_id: 'key-1', refresh_capabilities: true });
    assert.equal(provider.requests.length, plainCalls, 'Connect asks again');
});

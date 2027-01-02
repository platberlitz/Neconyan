import { afterAll, beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import express from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import { EventEmitter } from 'node:events';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';

import { CHAT_COMPLETION_SOURCES } from '../src/constants.js';
import { setConfigFilePath } from '../src/util.js';
import { createChatGenerationParameters } from '../public/scripts/chat-provider-parameters.js';
import { resolveChatReasoningEffort } from '../public/scripts/chat-request-controls.js';
import { getNativeReasoningRoute } from '../public/scripts/chat-reasoning-capabilities.js';
import { buildChatPresetPayload } from '../public/scripts/chat-preset-request.js';
import { extractMessageFromData, extractProviderReasoning } from '../public/scripts/generation-format.js';

const nodeFetchMock = jest.fn(() => { throw new Error('Unexpected unmocked provider request'); });
await jest.unstable_mockModule('node-fetch', () => ({ default: nodeFetchMock }));

describe('Chat Completion sampler wire filtering', () => {
    let server;
    let baseUrl;
    let capturedBody;
    let userRoot;
    let handleChatCompletionsGenerate;
    const tempDirs = [];

    beforeAll(async () => {
        const configRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'neconyan-sampler-config-'));
        const configPath = path.join(configRoot, 'config.yaml');
        const defaultConfig = fs.readFileSync(fileURLToPath(new URL('../default/config.yaml', import.meta.url)), 'utf8');
        fs.writeFileSync(configPath, defaultConfig);
        tempDirs.push(configRoot);
        setConfigFilePath(configPath);

        const backend = await import('../src/endpoints/backends/chat-completions.js');
        const { router } = backend;
        handleChatCompletionsGenerate = backend.handleChatCompletionsGenerate;
        const { SecretManager, SECRET_KEYS } = await import('../src/endpoints/secrets.js');
        userRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'neconyan-sampler-user-'));
        tempDirs.push(userRoot);
        const secrets = new SecretManager({ root: userRoot, backups: userRoot });
        for (const key of [SECRET_KEYS.OPENAI, SECRET_KEYS.OPENROUTER, SECRET_KEYS.NANOGPT, SECRET_KEYS.COHERE, SECRET_KEYS.WORKERS_AI, SECRET_KEYS.LINKAPI,
            SECRET_KEYS.MAKERSUITE, SECRET_KEYS.VERTEXAI, SECRET_KEYS.DEEPSEEK, SECRET_KEYS.MOONSHOT, SECRET_KEYS.ZAI,
            SECRET_KEYS.MINIMAX, SECRET_KEYS.MISTRALAI, SECRET_KEYS.GROQ, SECRET_KEYS.AIMLAPI, SECRET_KEYS.FIREWORKS, SECRET_KEYS.XAI]) {
            secrets.writeSecret(key, `${key}-test-key`);
        }

        secrets.writeSecret(SECRET_KEYS.VERTEXAI_SERVICE_ACCOUNT, JSON.stringify({ project_id: 'fixture-project', client_email: 'fixture@example.invalid', private_key: 'fixture-not-a-key' }));

        const app = express();
        app.use(express.json());
        app.use((req, _res, next) => {
            req.user = { directories: { root: userRoot, backups: userRoot } };
            next();
        });
        app.use('/api/backends/chat-completions', router);
        await new Promise(resolve => { server = app.listen(0, '127.0.0.1', resolve); });
        baseUrl = `http://127.0.0.1:${server.address().port}`;
    });

    beforeEach(() => {
        capturedBody = undefined;
        nodeFetchMock.mockClear();
        nodeFetchMock.mockImplementation(async (url, options) => {
            capturedBody = JSON.parse(options?.body ?? '{}');
            const result = String(url).includes(':generateContent')
                ? { candidates: [{ content: { parts: [{ text: 'ok' }] }, finishReason: 'STOP' }] }
                : String(url).endsWith('/responses')
                    ? { output: [{ type: 'message', content: [{ type: 'output_text', text: 'ok' }] }] }
                    : { choices: [{ message: { content: 'ok' } }] };
            return new Response(JSON.stringify(result), {
                status: 200,
                headers: { 'Content-Type': 'application/json' },
            });
        });
    });

    afterAll(async () => {
        await new Promise((resolve, reject) => server?.close(error => error ? reject(error) : resolve()));
        for (const directory of tempDirs.splice(0)) fs.rmSync(directory, { recursive: true, force: true });
    });

    function request(source, overrides = {}) {
        return fetch(`${baseUrl}/api/backends/chat-completions/generate`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                chat_completion_source: source,
                model: 'test-model',
                messages: [{ role: 'user', content: 'Hello' }],
                stream: false,
                max_tokens: 32,
                temperature: 1.4,
                top_p: 0.8,
                frequency_penalty: 0.4,
                presence_penalty: 0.3,
                top_k: 40,
                min_p: 0.2,
                top_a: 0.1,
                typical_p: 0.6,
                repetition_penalty: 1.4,
                seed: 9,
                ...overrides,
            }),
        });
    }

    test('only OpenAI itself is asked for token counts, and only with a streamed reply', async () => {
        const answer = nodeFetchMock.getMockImplementation();
        nodeFetchMock.mockImplementation(async (url, options) => {
            const response = await answer(url, options);
            if (!capturedBody.stream) return response;
            return {
                ok: true, status: 200, statusText: 'OK', headers: new Headers({ 'Content-Type': 'text/event-stream' }),
                body: Readable.from(['data: {"choices":[{"delta":{"content":"ok"}}]}\n\n', 'data: [DONE]\n\n']),
            };
        });
        await (await request(CHAT_COMPLETION_SOURCES.OPENAI, { stream: true })).text();
        expect(capturedBody.stream_options).toEqual({ include_usage: true });
        await request(CHAT_COMPLETION_SOURCES.OPENAI);
        expect(capturedBody).not.toHaveProperty('stream_options');
        await (await request(CHAT_COMPLETION_SOURCES.OPENAI, { stream: true, reverse_proxy: 'http://127.0.0.1:9/v1' })).text();
        expect(capturedBody).not.toHaveProperty('stream_options');
        await (await request(CHAT_COMPLETION_SOURCES.CUSTOM, { stream: true, custom_url: 'http://127.0.0.1:9/v1' })).text();
        expect(capturedBody).not.toHaveProperty('stream_options');
    });

    test('OpenRouter keeps only its conservative fields without exact model metadata', async () => {
        expect((await request(CHAT_COMPLETION_SOURCES.OPENROUTER)).status).toBe(200);
        expect(capturedBody).toEqual(expect.objectContaining({ temperature: 1.4, top_p: 0.8, frequency_penalty: 0.4, presence_penalty: 0.3, seed: 9 }));
        for (const key of ['top_k', 'min_p', 'top_a', 'typical_p', 'repetition_penalty', 'model_sampler_metadata']) {
            expect(capturedBody).not.toHaveProperty(key);
        }
    });

    test('OpenRouter rejects an unsupported saved effort without dispatch, then sends the deliberate supported value', async () => {
        const model_sampler_metadata = { source: 'openrouter', model: 'test-model', reasoning: { supported_efforts: ['high', 'max'] } };
        const invalid = await request('openrouter', { reasoning_effort: 'low', model_sampler_metadata });
        expect(invalid.status).toBe(400);
        expect((await invalid.json()).error).toMatchObject({ code: 'UNSUPPORTED_REASONING_EFFORT', supported_reasoning_efforts: ['high', 'max'] });
        expect(nodeFetchMock).not.toHaveBeenCalled();
        const valid = await request('openrouter', { reasoning_effort: 'high', model_sampler_metadata,
            provider: ['chosen-provider'], allow_fallbacks: false, include_reasoning: false });
        expect(valid.status).toBe(200);
        expect(nodeFetchMock).toHaveBeenCalledTimes(1);
        expect(String(nodeFetchMock.mock.calls[0][0])).toBe('https://openrouter.ai/api/v1/chat/completions');
        expect(capturedBody.reasoning).toEqual(expect.objectContaining({ effort: 'high', exclude: true }));
        expect(capturedBody.provider).toEqual(expect.objectContaining({ order: ['chosen-provider'], allow_fallbacks: false }));
        expect(capturedBody).not.toHaveProperty('model_sampler_metadata');
    });

    test('OpenRouter Claude-family requests retain the chosen effort from the shared builder through the imported handler', async () => {
        const model = 'anthropic/claude-sonnet-5';
        const build = async (effort, reasoning) => {
            const metadata = { source: 'openrouter', model, reasoning };
            const settings = { chat_completion_source: 'openrouter', reasoning_effort: effort, temp_openai: 1,
                top_p_openai: 1, freq_pen_openai: 0, pres_pen_openai: 0, typical_p_openai: 1, n: 1, openai_max_tokens: 32 };
            const { generate_data: data } = await createChatGenerationParameters(settings, model, 'normal', [{ role: 'user', content: 'Hello' }], {
                appendReasoning: messages => messages, userName: 'User', characterName: 'Character', getGroupNames: () => [],
                getLogitBias: async () => ({}), getStoppingStrings: () => [], getIncludeReasoning: () => false,
                getReasoningEffort: snapshot => resolveChatReasoningEffort(settings, model, undefined, snapshot),
                getVerbosity: () => undefined, canPerformToolCalls: () => false, registerTools: async () => {},
                reverseProxySources: [], validateReverseProxy: () => {}, getAssistantPrefill: () => '',
                getServiceTier: async () => undefined, getSamplerMetadata: () => metadata,
            });
            return data;
        };
        const supported = await request('openrouter', await build('high', { supported_efforts: ['high', 'max'], mandatory: true }));
        expect(supported.status).toBe(200);
        expect(capturedBody.reasoning).toEqual(expect.objectContaining({ effort: 'high', exclude: true }));
        expect(capturedBody).not.toHaveProperty('temperature');
        expect(nodeFetchMock).toHaveBeenCalledTimes(1);
        nodeFetchMock.mockClear();
        const rejected = await request('openrouter', await build('low', { supported_efforts: ['high', 'max'] }));
        expect(rejected.status).toBe(400);
        expect((await rejected.json()).error.code).toBe('UNSUPPORTED_REASONING_EFFORT');
        expect(nodeFetchMock).not.toHaveBeenCalled();
        const reasoning = { supported_efforts: ['future'], mandatory: true };
        const omitted = await build('none', reasoning);
        expect(omitted.reasoning_effort).toBeUndefined();
        expect((await request('openrouter', omitted)).status).toBe(200);
        expect(capturedBody.reasoning).toEqual({ exclude: true });
        const absentBody = structuredClone(capturedBody);
        expect(nodeFetchMock).toHaveBeenCalledTimes(1);
        nodeFetchMock.mockClear();
        expect((await request('openrouter', { ...omitted, reasoning_effort: 'none' })).status).toBe(200);
        expect(capturedBody).toEqual(absentBody);
        expect(nodeFetchMock).toHaveBeenCalledTimes(1);
    });

    async function buildNanoGptClaude(effort) {
        const model = 'anthropic/claude-sonnet-5';
        const metadata = { source: 'nanogpt', model, reasoning_efforts: ['high', 'max'] };
        const settings = { chat_completion_source: 'nanogpt', reasoning_effort: effort, temp_openai: 1,
            top_p_openai: 1, freq_pen_openai: 0, pres_pen_openai: 0, typical_p_openai: 1, n: 1, openai_max_tokens: 32 };
        const { generate_data: data } = await createChatGenerationParameters(settings, model, 'normal', [{ role: 'user', content: 'Hello' }], {
            appendReasoning: messages => messages, userName: 'User', characterName: 'Character', getGroupNames: () => [],
            getLogitBias: async () => ({}), getStoppingStrings: () => [], getIncludeReasoning: () => false,
            getReasoningEffort: snapshot => resolveChatReasoningEffort(settings, model, undefined, snapshot),
            getVerbosity: () => undefined, canPerformToolCalls: () => false, registerTools: async () => {},
            reverseProxySources: [], validateReverseProxy: () => {}, getAssistantPrefill: () => '',
            getServiceTier: async () => undefined, getSamplerMetadata: () => metadata,
        });
        return data;
    }

    test('NanoGPT Claude-family requests retain a declared effort through the imported handler', async () => {
        const response = await request('nanogpt', await buildNanoGptClaude('high'));
        expect(response.status).toBe(200);
        expect(nodeFetchMock).toHaveBeenCalledTimes(1);
        expect(capturedBody.reasoning).toEqual({ effort: 'high' });
        expect(capturedBody).not.toHaveProperty('model_sampler_metadata');
    });

    test('NanoGPT Claude-family requests reject an undeclared effort before dispatch', async () => {
        const response = await request('nanogpt', await buildNanoGptClaude('low'));
        expect(response.status).toBe(400);
        expect((await response.json()).error.code).toBe('UNSUPPORTED_REASONING_EFFORT');
        expect(nodeFetchMock).not.toHaveBeenCalled();
    });

    test('NanoGPT Claude-family requests omit the default None when the declared list lacks it', async () => {
        const data = await buildNanoGptClaude('none');
        expect(data.reasoning_effort).toBeUndefined();
        expect((await request('nanogpt', data)).status).toBe(200);
        expect(capturedBody).not.toHaveProperty('reasoning');
        const absentBody = structuredClone(capturedBody);
        expect(nodeFetchMock).toHaveBeenCalledTimes(1);
        nodeFetchMock.mockClear();
        expect((await request('nanogpt', { ...data, reasoning_effort: 'none' })).status).toBe(200);
        expect(capturedBody).toEqual(absentBody);
        expect(nodeFetchMock).toHaveBeenCalledTimes(1);
    });

    test.each([['min', 'minimal'], ['MINIMAL', 'minimal'], ['none', 'none'], ['auto', undefined], ['AUTO', undefined]])(
        'OpenRouter covered raw effort %s reaches the wire as %s', async (effort, wire) => {
            const model_sampler_metadata = { source: 'openrouter', model: 'test-model', reasoning: { supported_efforts: ['minimal', 'high', 'none'] } };
            const response = await request('openrouter', { reasoning_effort: effort, model_sampler_metadata });
            expect(response.status).toBe(200);
            expect(capturedBody.reasoning.effort).toBe(wire);
            expect(capturedBody).not.toHaveProperty('model_sampler_metadata');
        },
    );

    test('OpenRouter rejects raw Minimum when not declared and omits None for mandatory reasoning with unknown efforts', async () => {
        const response = await request('openrouter', { reasoning_effort: 'min',
            model_sampler_metadata: { source: 'openrouter', model: 'test-model', reasoning: { supported_efforts: ['high'] } } });
        expect(response.status).toBe(400);
        expect((await response.json()).error.code).toBe('UNSUPPORTED_REASONING_EFFORT');
        expect(nodeFetchMock).not.toHaveBeenCalled();
        const data = { include_reasoning: false, model_sampler_metadata: { source: 'openrouter', model: 'test-model',
            reasoning: { supported_efforts: ['future'], mandatory: true } } };
        expect((await request('openrouter', { ...data, reasoning_effort: 'none' })).status).toBe(200);
        expect(capturedBody.reasoning).toEqual({ exclude: true });
        const omittedBody = structuredClone(capturedBody);
        expect(nodeFetchMock).toHaveBeenCalledTimes(1);
        nodeFetchMock.mockClear();
        expect((await request('openrouter', data)).status).toBe(200);
        expect(capturedBody).toEqual(omittedBody);
        expect(nodeFetchMock).toHaveBeenCalledTimes(1);
    });

    test('OpenRouter rejects explicit no-selector overrides but dispatches omission', async () => {
        const model_sampler_metadata = { source: 'openrouter', model: 'test-model', reasoning: { mandatory: true } };
        const rejected = await request('openrouter', { reasoning_effort: 'high', model_sampler_metadata });
        expect(rejected.status).toBe(400);
        expect((await rejected.json()).error.message).toMatch(/Remove the effort override or choose another model/);
        expect(nodeFetchMock).not.toHaveBeenCalled();
        const accepted = await request('openrouter', { model_sampler_metadata, include_reasoning: false });
        expect(accepted.status).toBe(200);
        expect(capturedBody.reasoning).toEqual({ exclude: true });
    });

    test('OpenRouter stale and absent metadata retain legacy raw request compatibility', async () => {
        for (const model_sampler_metadata of [undefined, { source: 'openrouter', model: 'test-model:free', reasoning: { supported_efforts: ['high'] } }]) {
            const response = await request('openrouter', { reasoning_effort: 'low', model_sampler_metadata });
            expect(response.status).toBe(200);
            expect(capturedBody.reasoning.effort).toBe('low');
            expect(capturedBody).not.toHaveProperty('model_sampler_metadata');
        }
    });

    async function buildNative(source, model, effort, routeOverrides = {}, googleApiVersion = 'v1beta') {
        const settings = { chat_completion_source: source, reasoning_effort: effort, temp_openai: 1, top_p_openai: 1,
            freq_pen_openai: 0, pres_pen_openai: 0, typical_p_openai: 1, n: 1, openai_max_tokens: 32,
            vertexai_auth_mode: 'express', zai_endpoint: 'common', minimax_endpoint: 'global', ...routeOverrides };
        const route = getNativeReasoningRoute(settings, { googleApiVersion });
        const { generate_data } = await createChatGenerationParameters(settings, model, 'normal', [{ role: 'user', content: 'Hello' }], {
            appendReasoning: messages => messages, userName: 'User', characterName: 'Character', getGroupNames: () => [],
            getLogitBias: async () => ({}), getStoppingStrings: () => [], getIncludeReasoning: () => false,
            getReasoningRoute: () => route,
            getReasoningEffort: metadata => resolveChatReasoningEffort(settings, model, undefined, metadata, route),
            getVerbosity: () => undefined, canPerformToolCalls: () => false, registerTools: async () => {},
            reverseProxySources: ['openai', 'openai_responses', 'makersuite', 'vertexai', 'deepseek', 'moonshot', 'zai', 'mistralai'],
            validateReverseProxy: () => {}, getAssistantPrefill: () => '', getServiceTier: async () => undefined, getSamplerMetadata: () => undefined,
        });
        return generate_data;
    }

    test.each([
        ['openai', 'gpt-5.1', 'none', 'reasoning_effort', 'none'],
        ['openai_responses', 'gpt-5.1', 'none', 'reasoning.effort', 'none'],
        ['makersuite', 'gemini-3.8-flash', 'low', 'generationConfig.thinkingConfig.thinkingLevel', 'low'],
        ['vertexai', 'gemini-3-flash-preview', 'min', 'generationConfig.thinkingConfig.thinkingLevel', 'minimal'],
        ['deepseek', 'deepseek-v4-pro', 'none', 'reasoning_effort', 'none'],
        ['deepseek', 'deepseek-v4-flash', 'none', 'reasoning_effort', 'none'],
        ['deepseek', 'deepseek-flash', 'max', 'reasoning_effort', 'max'],
        ['moonshot', 'kimi-k3', 'low', 'reasoning_effort', 'low'],
        ['zai', 'glm-5.3', 'high', 'reasoning_effort', 'high'],
        ['minimax', 'MiniMax-M3.1-Flash', 'high', 'reasoning_effort', 'high'],
        ['mistralai', 'mistral-small-2603', 'none', 'reasoning_effort', 'none'],
        ['groq', 'openai/gpt-oss-20b', 'medium', 'reasoning_effort', 'medium'],
        ['aimlapi', 'openai/gpt-oss-20b', 'low', 'reasoning_effort', 'low'],
        ['fireworks', 'accounts/fireworks/models/gpt-oss-20b', 'high', 'reasoning_effort', 'high'],
    ])('%s %s carries deliberate %s through the real builder and handler', async (source, model, effort, field, expected) => {
        const response = await request(source, await buildNative(source, model, effort));
        expect(response.status).toBe(200);
        expect(capturedBody).toHaveProperty(field, expected);
        expect(capturedBody).not.toHaveProperty('model_sampler_metadata');
        const thinkingTypes = { zai: 'enabled' };
        expect(capturedBody.thinking?.type).toBe(thinkingTypes[source]);
        expect(nodeFetchMock).toHaveBeenCalledTimes(1);
        const hosts = { openai: 'api.openai.com', openai_responses: 'api.openai.com', makersuite: 'generativelanguage.googleapis.com',
            vertexai: 'us-central1-aiplatform.googleapis.com', deepseek: 'api.deepseek.com', moonshot: 'api.moonshot.ai',
            zai: 'api.z.ai', minimax: 'api.minimax.io', mistralai: 'api.mistral.ai', groq: 'api.groq.com',
            aimlapi: 'api.aimlapi.com', fireworks: 'api.fireworks.ai' };
        const url = new URL(String(nodeFetchMock.mock.calls[0][0]));
        expect(url.hostname).toBe(hosts[source]);
        const paths = { openai: '/v1/chat/completions', openai_responses: '/v1/responses',
            makersuite: '/v1beta/models/gemini-3.8-flash:generateContent',
            vertexai: '/v1/publishers/google/models/gemini-3-flash-preview:generateContent',
            deepseek: '/beta/chat/completions', moonshot: '/v1/chat/completions', zai: '/api/paas/v4/chat/completions',
            minimax: '/v1/chat/completions', mistralai: '/v1/chat/completions', groq: '/openai/v1/chat/completions',
            aimlapi: '/v1/chat/completions', fireworks: '/inference/v1/chat/completions' };
        expect(url.pathname).toBe(paths[source]);
    });

    test.each([
        ['vertexai', 'gemini-3-flash-preview', 'max'],
        ['deepseek', 'deepseek-v4-pro', 'medium'],
        ['deepseek', 'deepseek-v4-flash', 'medium'], ['deepseek', 'deepseek-flash', 'min'], ['zai', 'glm-5.3', 'medium'],
        ['mistralai', 'mistral-small-2603', 'low'],
        ['groq', 'openai/gpt-oss-20b', 'max'],
        ['fireworks', 'accounts/fireworks/models/gpt-oss-20b', 'max'],
    ])('%s %s rejects final unsupported %s before inference', async (source, model, effort) => {
        const response = await request(source, await buildNative(source, model, effort));
        expect(response.status).toBe(400);
        expect((await response.json()).error.code).toBe('UNSUPPORTED_REASONING_EFFORT');
        expect(nodeFetchMock).not.toHaveBeenCalled();
    });

    test.each([
        ['openai', 'gpt-5', 'reasoning_effort'], ['openai_responses', 'gpt-6-astra', 'reasoning.effort'],
        ['makersuite', 'gemini-3.8-flash', 'generationConfig.thinkingConfig.thinkingLevel'],
        ['moonshot', 'kimi-k3', 'reasoning_effort'], ['minimax', 'MiniMax-M3.1-Flash', 'reasoning_effort'],
        ['aimlapi', 'openai/gpt-oss-20b', 'reasoning_effort'],
    ])('%s %s omits known-invalid None in the builder and final handler exactly like an absent effort', async (source, model, field) => {
        const data = await buildNative(source, model, 'none');
        expect(data.reasoning_effort).toBeUndefined();
        expect((await request(source, data)).status).toBe(200);
        expect(capturedBody).not.toHaveProperty(field);
        const absentBody = structuredClone(capturedBody);
        expect(nodeFetchMock).toHaveBeenCalledTimes(1);
        nodeFetchMock.mockClear();
        expect((await request(source, { ...data, reasoning_effort: 'none' })).status).toBe(200);
        expect(capturedBody).toEqual(absentBody);
        expect(nodeFetchMock).toHaveBeenCalledTimes(1);
    });

    const futureSources = ['openai', 'openai_responses', 'makersuite', 'vertexai', 'deepseek', 'moonshot', 'zai',
        'minimax', 'mistralai', 'groq', 'aimlapi', 'fireworks'];
    test.each(futureSources.flatMap(source => ['none', 'min', 'low', 'medium', 'high', 'xhigh', 'max'].map(effort => [source, effort])))(
        '%s unknown native model forwards %s through the real builder and backend', async (source, effort) => {
            const model = 'future-neutral-model';
            const response = await request(source, await buildNative(source, model, effort));
            expect(response.status).toBe(200);
            expect(nodeFetchMock).toHaveBeenCalledTimes(1);
            // Z.AI and Moonshot document 'minimal' as their own spelling, so unlisted models there keep it.
            const value = effort === 'min' ? (['moonshot', 'zai'].includes(source) ? 'minimal' : 'low') : effort;
            const field = ['makersuite', 'vertexai'].includes(source) ? 'generationConfig.thinkingConfig.thinkingLevel'
                : source === 'openai_responses' ? 'reasoning.effort' : 'reasoning_effort';
            expect(capturedBody).toHaveProperty(field, value);
            const urls = { openai: ['api.openai.com', '/v1/chat/completions'], openai_responses: ['api.openai.com', '/v1/responses'],
                makersuite: ['generativelanguage.googleapis.com', `/v1beta/models/${model}:generateContent`],
                vertexai: ['us-central1-aiplatform.googleapis.com', `/v1/publishers/google/models/${model}:generateContent`],
                deepseek: ['api.deepseek.com', '/beta/chat/completions'], moonshot: ['api.moonshot.ai', '/v1/chat/completions'],
                zai: ['api.z.ai', '/api/paas/v4/chat/completions'], minimax: ['api.minimax.io', '/v1/chat/completions'],
                mistralai: ['api.mistral.ai', '/v1/chat/completions'], groq: ['api.groq.com', '/openai/v1/chat/completions'],
                aimlapi: ['api.aimlapi.com', '/v1/chat/completions'], fireworks: ['api.fireworks.ai', '/inference/v1/chat/completions'] };
            const actualUrl = new URL(String(nodeFetchMock.mock.calls[0][0]));
            expect([actualUrl.hostname, actualUrl.pathname]).toEqual(urls[source]);
            const actualModel = ['makersuite', 'vertexai'].includes(source) ? model : capturedBody.model;
            expect(actualModel).toBe(model);
            expect(capturedBody).not.toHaveProperty('model_sampler_metadata');
            expect(capturedBody).not.toHaveProperty('reasoningCapabilities');
            expect(capturedBody.thinking).toBeUndefined();
        },
    );

    test.each([false, true, 'false', '', undefined])('Google future text retains Minimum with request_images %p', async requestImages => {
        const data = await buildNative('makersuite', 'gemini-4-flash', 'min');
        const response = await request('makersuite', { ...data, request_images: requestImages, include_reasoning: true });
        expect(response.status).toBe(200);
        expect(capturedBody.generationConfig.thinkingConfig).toEqual({ thinkingLevel: 'low', includeThoughts: true });
        expect(capturedBody.generationConfig.responseModalities).toBeUndefined();
        expect(capturedBody.generationConfig.imageConfig).toBeUndefined();
        expect(nodeFetchMock).toHaveBeenCalledTimes(1);
    });

    test.each([['false', false], ['true', true]])('Google preset coercion %s reaches the existing text protocol', async (input, expected) => {
        const active = { chat_completion_source: 'makersuite', google_model: 'gemini-4-flash', reasoning_effort: 'min' };
        const payload = await buildChatPresetPayload(active, {}, {}, { model: 'gemini-4-flash', request_images: input, reasoning_effort: 'min' },
            async settings => ({ generate_data: await buildNative('makersuite', 'gemini-4-flash', settings.reasoning_effort, { request_images: settings.request_images }) }));
        expect(payload.request_images).toBe(expected);
        expect((await request('makersuite', payload)).status).toBe(200);
        expect(capturedBody.generationConfig.thinkingConfig.thinkingLevel).toBe('low');
        expect(capturedBody.generationConfig.responseModalities).toBeUndefined();
        expect(capturedBody.generationConfig.imageConfig).toBeUndefined();
        expect(nodeFetchMock).toHaveBeenCalledTimes(1);
    });

    test('Google late image flag stays text, while late exact image model retains its existing protocol', async () => {
        const data = await buildNative('makersuite', 'gemini-4-flash', 'high');
        expect((await request('makersuite', { ...data, request_images: true, include_reasoning: false })).status).toBe(200);
        expect(capturedBody.generationConfig.thinkingConfig).toEqual({ thinkingLevel: 'high' });
        expect(capturedBody.generationConfig.responseModalities).toBeUndefined();
        nodeFetchMock.mockClear();
        expect((await request('makersuite', { ...data, model: 'gemini-3-pro-image-preview', reasoning_effort: 'none', request_images: true })).status).toBe(200);
        expect(capturedBody.generationConfig.responseModalities).toEqual(['text', 'image']);
        expect(capturedBody.generationConfig.thinkingConfig?.thinkingLevel).toBeUndefined();
        expect(nodeFetchMock).toHaveBeenCalledTimes(1);
    });

    test.each(['gemini-3.7-flash', 'future-neutral-model'])('Google unlisted %s sends literal None and Low for Minimum', async model => {
        for (const [effort, expected] of [['none', 'none'], ['min', 'low']]) {
            expect((await request('makersuite', await buildNative('makersuite', model, effort))).status).toBe(200);
            expect(capturedBody.generationConfig.thinkingConfig.thinkingLevel).toBe(expected);
        }
        expect(nodeFetchMock).toHaveBeenCalledTimes(2);
    });

    test.each(['auto', 'AUTO', '', null, undefined])('unknown native omitted effort %p does not create a Moonshot or ZAI switch', async effort => {
        for (const source of ['moonshot', 'zai']) {
            const response = await request(source, { model: 'future-neutral-model', reasoning_effort: effort, include_reasoning: false });
            expect(response.status).toBe(200);
            expect(capturedBody.reasoning_effort).toBeUndefined();
            expect(capturedBody.thinking).toEqual({ type: 'disabled' });
        }
        expect(nodeFetchMock).toHaveBeenCalledTimes(2);
    });

    test.each([['none', 'none'], ['min', 'low']])('missing MakerSuite marker retains Claude-shaped %s for server validation', async (effort, wire) => {
        const model = 'anthropic/claude-sonnet-5-future';
        const data = await buildNative('makersuite', model, effort, {}, null);
        expect(data.reasoning_effort).toBe(effort);
        const response = await request('makersuite', data);
        expect(response.status).toBe(200);
        expect(capturedBody.generationConfig.thinkingConfig.thinkingLevel).toBe(wire);
        expect(nodeFetchMock).toHaveBeenCalledTimes(1);
    });

    test('explicit MakerSuite wrong version and proxy do not inherit the pending-version preservation', async () => {
        const model = 'anthropic/claude-sonnet-5-future';
        const wrongVersion = await buildNative('makersuite', model, 'none', {}, 'v1');
        expect(wrongVersion.reasoning_effort).toBeUndefined();
        const proxied = await buildNative('makersuite', model, 'none', { reverse_proxy: 'https://fixture.invalid', proxy_password: 'fixture' }, null);
        expect(proxied.reasoning_effort).toBeUndefined();
        const previous = process.env.SILLYTAVERN_GEMINI_APIVERSION;
        try {
            process.env.SILLYTAVERN_GEMINI_APIVERSION = 'v1';
            const noMarker = await buildNative('makersuite', model, 'none', {}, null);
            expect(noMarker.reasoning_effort).toBe('none');
            expect((await request('makersuite', noMarker)).status).toBe(200);
            expect(capturedBody.generationConfig?.thinkingConfig?.thinkingLevel).toBeUndefined();
            expect(nodeFetchMock).toHaveBeenCalledTimes(1);
        } finally {
            if (previous === undefined) delete process.env.SILLYTAVERN_GEMINI_APIVERSION;
            else process.env.SILLYTAVERN_GEMINI_APIVERSION = previous;
        }
    });

    test('unknown native explicit opaque value and Claude-shaped model reach Groq unchanged', async () => {
        const model = 'anthropic/claude-sonnet-5-future';
        const response = await request('groq', await buildNative('groq', model, 'FutureCase'));
        expect(response.status).toBe(200);
        expect(capturedBody.model).toBe(model);
        expect(capturedBody.reasoning_effort).toBe('FutureCase');
        expect(nodeFetchMock).toHaveBeenCalledTimes(1);
    });

    test('DeepSeek None strips outgoing reasoning from a clone and enables non-thinking log probabilities', async () => {
        const messages = [{ role: 'user', content: 'Hello' }, { role: 'assistant', content: '', reasoning_content: 'Private thought',
            tool_calls: [{ id: 'call-fixture', type: 'function', function: { name: 'probe', arguments: '{}' } }] },
        { role: 'tool', tool_call_id: 'call-fixture', content: 'Tool result' }];
        const tools = [{ type: 'function', function: { name: 'probe', parameters: { type: 'object', properties: {} } } }];
        const original = structuredClone(messages);
        const req = Object.assign(new EventEmitter(), { user: { directories: { root: userRoot, backups: userRoot } },
            body: { chat_completion_source: 'deepseek', model: 'deepseek-v4-pro', messages, tools, stream: false,
                max_tokens: 32, reasoning_effort: 'none', logprobs: 3 } });
        const res = Object.assign(new EventEmitter(), { status() { return this; }, send: jest.fn(), json: jest.fn() });
        await handleChatCompletionsGenerate(req, res);
        expect(nodeFetchMock).toHaveBeenCalledTimes(1);
        expect(capturedBody.reasoning_effort).toBe('none');
        expect(capturedBody.logprobs).toBe(true);
        expect(capturedBody.top_logprobs).toBe(3);
        expect(capturedBody.messages.every(message => !Object.hasOwn(message, 'reasoning_content'))).toBe(true);
        expect(capturedBody.messages.find(message => message.tool_calls)?.tool_calls[0].id).toBe('call-fixture');
        expect(capturedBody.messages.find(message => message.role === 'tool')).toMatchObject({ tool_call_id: 'call-fixture', content: 'Tool result' });
        expect(messages).toEqual(original);
    });

    test('DeepSeek native exact guard and legacy proxy and unlisted models keep their own effort behaviour', async () => {
        const invalid = await request('deepseek', { model: 'deepseek-v4-pro', reasoning_effort: 'min' });
        expect(invalid.status).toBe(400);
        expect((await invalid.json()).error.code).toBe('UNSUPPORTED_REASONING_EFFORT');
        expect(nodeFetchMock).not.toHaveBeenCalled();
        for (const [fields, noneValue] of [[{ model: 'deepseek-v4-future' }, 'none'],
            [{ model: 'deepseek-v4-pro', reverse_proxy: 'https://fixture.invalid/v1', proxy_password: 'fixture' }, undefined]]) {
            expect((await request('deepseek', { ...fields, reasoning_effort: 'min' })).status).toBe(200);
            expect(capturedBody.reasoning_effort).toBe('low');
            expect((await request('deepseek', { ...fields, reasoning_effort: 'none' })).status).toBe(200);
            expect(capturedBody.reasoning_effort).toBe(noneValue);
        }
        expect((await request('deepseek', { model: 'deepseek-chat', reasoning_effort: 'high' })).status).toBe(200);
        expect(capturedBody.reasoning_effort).toBe('high');
    });

    test('unlisted DeepSeek v4 None keeps the established thinking history policy', async () => {
        const messages = [{ role: 'user', content: 'Hello' }, { role: 'assistant', content: '',
            tool_calls: [{ id: 'call-fixture', type: 'function', function: { name: 'probe', arguments: '{}' } }] },
        { role: 'tool', tool_call_id: 'call-fixture', content: 'done' }];
        const tools = [{ type: 'function', function: { name: 'probe', parameters: { type: 'object', properties: {} } } }];
        const response = await request('deepseek', { model: 'deepseek-v4-future', reasoning_effort: 'none', messages, tools, logprobs: 3 });
        expect(response.status).toBe(200);
        expect(capturedBody.reasoning_effort).toBe('none');
        expect(capturedBody.logprobs).toBeUndefined();
        expect(capturedBody.messages.find(message => message.tool_calls)?.reasoning_content).toBe('');
        expect(nodeFetchMock).toHaveBeenCalledTimes(1);
    });

    test.each(['deepseek-v4-flash', 'deepseek-flash'])('native %s None turns thinking off like v4-pro', async model => {
        const messages = [{ role: 'user', content: 'Hello' }, { role: 'assistant', content: '', reasoning_content: 'Private thought',
            tool_calls: [{ id: 'call-fixture', type: 'function', function: { name: 'probe', arguments: '{}' } }] },
        { role: 'tool', tool_call_id: 'call-fixture', content: 'Tool result' }];
        const tools = [{ type: 'function', function: { name: 'probe', parameters: { type: 'object', properties: {} } } }];
        const original = structuredClone(messages);
        expect((await request('deepseek', { model, reasoning_effort: 'none', messages, tools, logprobs: 3 })).status).toBe(200);
        expect(capturedBody.reasoning_effort).toBe('none');
        expect(capturedBody).not.toHaveProperty('thinking');
        expect(capturedBody.messages.every(message => !Object.hasOwn(message, 'reasoning_content'))).toBe(true);
        expect(capturedBody.logprobs).toBe(true);
        expect(capturedBody.top_logprobs).toBe(3);
        expect(messages).toEqual(original);
        expect(nodeFetchMock).toHaveBeenCalledTimes(1);
    });

    test.each(['deepseek-v4-flash', 'deepseek-flash'])('native %s High keeps the thinking-mode history and log probability policy', async model => {
        const messages = [{ role: 'user', content: 'Hello' }, { role: 'assistant', content: '',
            tool_calls: [{ id: 'call-fixture', type: 'function', function: { name: 'probe', arguments: '{}' } }] },
        { role: 'tool', tool_call_id: 'call-fixture', content: 'done' }];
        const tools = [{ type: 'function', function: { name: 'probe', parameters: { type: 'object', properties: {} } } }];
        expect((await request('deepseek', { model, reasoning_effort: 'high', messages, tools, logprobs: 3 })).status).toBe(200);
        expect(capturedBody.reasoning_effort).toBe('high');
        expect(capturedBody.logprobs).toBeUndefined();
        expect(capturedBody.messages.find(message => message.tool_calls)?.reasoning_content).toBe('');
        expect(nodeFetchMock).toHaveBeenCalledTimes(1);
    });

    test('DeepSeek enabled and proxied None preserve their existing thinking behaviour', async () => {
        const messages = [{ role: 'user', content: 'Hello' }, { role: 'assistant', content: '',
            tool_calls: [{ id: 'call-fixture', type: 'function', function: { name: 'probe', arguments: '{}' } }] },
        { role: 'tool', tool_call_id: 'call-fixture', content: 'done' }];
        const tools = [{ type: 'function', function: { name: 'probe', parameters: { type: 'object', properties: {} } } }];
        expect((await request('deepseek', { model: 'deepseek-v4-pro', reasoning_effort: 'high', messages, tools, logprobs: 3 })).status).toBe(200);
        expect(capturedBody.reasoning_effort).toBe('high');
        expect(capturedBody.logprobs).toBeUndefined();
        expect(capturedBody.messages.find(message => message.tool_calls)?.reasoning_content).toBe('');
        nodeFetchMock.mockClear();
        expect((await request('deepseek', { model: 'deepseek-v4-pro', messages, tools, logprobs: 3 })).status).toBe(200);
        expect(capturedBody.reasoning_effort).toBeUndefined();
        expect(capturedBody.logprobs).toBeUndefined();
        expect(capturedBody.messages.find(message => message.tool_calls)?.reasoning_content).toBe('');
        nodeFetchMock.mockClear();
        expect((await request('deepseek', { model: 'deepseek-v4-pro', reasoning_effort: 'none', messages, tools, logprobs: 3,
            reverse_proxy: 'https://fixture.invalid/v1', proxy_password: 'fixture' })).status).toBe(200);
        expect(new URL(String(nodeFetchMock.mock.calls[0][0])).hostname).toBe('fixture.invalid');
        expect(capturedBody.reasoning_effort).toBeUndefined();
        expect(capturedBody.logprobs).toBeUndefined();
        expect(capturedBody.messages.find(message => message.tool_calls)?.reasoning_content).toBe('');
    });

    test.each([['min', 'minimal'], ['MINIMAL', 'minimal'], ['auto', undefined], ['AUTO', undefined]])(
        'native OpenAI raw %s is forwarded as %s after validation', async (effort, expected) => {
            expect((await request('openai', { model: 'gpt-5', reasoning_effort: effort })).status).toBe(200);
            expect(capturedBody.reasoning_effort).toBe(expected);
            expect(nodeFetchMock).toHaveBeenCalledTimes(1);
        },
    );

    test('Groq accepts its documented opaque default only with exact spelling', async () => {
        expect((await request('groq', { model: 'qwen/qwen3.8-27b', reasoning_effort: 'default' })).status).toBe(200);
        expect(capturedBody.reasoning_effort).toBe('default');
        nodeFetchMock.mockClear();
        expect((await request('groq', { model: 'qwen/qwen3.8-27b', reasoning_effort: 'Default' })).status).toBe(400);
        expect(nodeFetchMock).not.toHaveBeenCalled();
    });

    test('a missing browser Google marker preserves None until the authoritative server omits it', async () => {
        const settings = { chat_completion_source: 'makersuite', reasoning_effort: 'none' };
        const route = getNativeReasoningRoute(settings);
        expect(resolveChatReasoningEffort(settings, 'gemini-3.8-flash', undefined, undefined, route)).toBe('none');
        expect((await request('makersuite', { model: 'gemini-3.8-flash', reasoning_effort: 'none' })).status).toBe(200);
        expect(capturedBody.generationConfig?.thinkingConfig?.thinkingLevel).toBeUndefined();
        const omittedBody = structuredClone(capturedBody);
        expect(nodeFetchMock).toHaveBeenCalledTimes(1);
        nodeFetchMock.mockClear();
        expect((await request('makersuite', { model: 'gemini-3.8-flash' })).status).toBe(200);
        expect(capturedBody).toEqual(omittedBody);
        expect(nodeFetchMock).toHaveBeenCalledTimes(1);
    });

    test.each([
        ['minimax', 'MiniMax-M3.1-Flash', { minimax_endpoint: 'cn' }, 'api.minimaxi.com', '/v1/chat/completions', undefined],
        ['zai', 'glm-5.3', { zai_endpoint: 'coding' }, 'api.z.ai', '/api/coding/paas/v4/chat/completions', 'low'],
        ['mistralai', 'mistral-small-2603', { reverse_proxy: 'https://fixture.invalid/v1', proxy_password: 'fixture' }, 'fixture.invalid', '/v1/chat/completions', undefined],
    ])('%s endpoint or proxy keeps legacy behaviour outside the native contract', async (source, model, fields, host, expectedPath, expectedEffort) => {
        const response = await request(source, { model, reasoning_effort: 'low', ...fields });
        expect(response.status).toBe(200);
        expect(nodeFetchMock).toHaveBeenCalledTimes(1);
        const url = new URL(String(nodeFetchMock.mock.calls[0][0]));
        expect(url.hostname).toBe(host);
        expect(capturedBody.reasoning_effort).toBe(expectedEffort);
        expect(url.pathname).toBe(expectedPath);
    });

    test('Mistral non-stream responses keep thinking separate from the visible answer', async () => {
        for (const [effort, content, expectedReasoning] of [
            ['high', [{ type: 'thinking', thinking: [{ type: 'text', text: 'Fixture thought' }] }, { type: 'text', text: 'Fixture answer' }], 'Fixture thought'],
            ['none', 'Fixture answer', ''],
        ]) {
            nodeFetchMock.mockImplementation(async (_url, options) => {
                capturedBody = JSON.parse(options.body);
                return new Response(JSON.stringify({ choices: [{ message: { content } }] }));
            });
            const response = await request('mistralai', await buildNative('mistralai', 'mistral-small-2603', effort));
            expect(response.status).toBe(200);
            const data = await response.json();
            expect(capturedBody.reasoning_effort).toBe(effort);
            expect(extractMessageFromData(data, 'openai', { excludeReasoning: true })).toBe('Fixture answer');
            expect(extractProviderReasoning(data, { mainApi: 'openai', chatCompletionSource: 'mistralai' })).toBe(expectedReasoning);
        }
        expect(nodeFetchMock).toHaveBeenCalledTimes(2);
    });

    test('unrelated saved proxy values do not alter the native Groq route', async () => {
        const data = await buildNative('groq', 'openai/gpt-oss-20b', 'high', {
            reverse_proxy: 'https://fixture.invalid/v1', custom_url: 'https://fixture.invalid/custom',
        });
        const response = await request('groq', data);
        expect(response.status).toBe(200);
        expect(nodeFetchMock).toHaveBeenCalledTimes(1);
        expect(String(nodeFetchMock.mock.calls[0][0])).toBe('https://api.groq.com/openai/v1/chat/completions');
        expect(capturedBody.reasoning_effort).toBe('high');
    });

    test('Vertex full auth uses its native v1 route and validates before authentication', async () => {
        const sign = jest.spyOn(crypto, 'createSign').mockReturnValue({ update() {}, sign: () => 'fixture-signature' });
        try {
            nodeFetchMock.mockImplementation(async (url, options) => {
                if (String(url) === 'https://oauth2.googleapis.com/token') return new Response(JSON.stringify({ access_token: 'fixture-token' }));
                capturedBody = JSON.parse(options.body);
                return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: 'ok' }] }, finishReason: 'STOP' }] }));
            });
            const data = { ...await buildNative('vertexai', 'gemini-3-flash-preview', 'high'), vertexai_auth_mode: 'full' };
            expect((await request('vertexai', data)).status).toBe(200);
            expect(nodeFetchMock).toHaveBeenCalledTimes(2);
            expect(String(nodeFetchMock.mock.calls[0][0])).toBe('https://oauth2.googleapis.com/token');
            expect(String(nodeFetchMock.mock.calls[1][0])).toBe('https://us-central1-aiplatform.googleapis.com/v1/projects/fixture-project/locations/us-central1/publishers/google/models/gemini-3-flash-preview:generateContent');
            expect(capturedBody.generationConfig.thinkingConfig.thinkingLevel).toBe('high');
            nodeFetchMock.mockClear();
            expect((await request('vertexai', { ...data, reasoning_effort: 'max' })).status).toBe(400);
            expect(nodeFetchMock).not.toHaveBeenCalled();
        } finally {
            sign.mockRestore();
        }
    });

    test('Google status reports the server version only for the direct route', async () => {
        nodeFetchMock.mockImplementation(async () => new Response(JSON.stringify({ models: [
            { name: 'models/gemini-3.8-flash', supportedGenerationMethods: ['generateContent'] },
        ] })));
        const status = fields => fetch(`${baseUrl}/api/backends/chat-completions/status`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ chat_completion_source: 'makersuite', ...fields }),
        });
        const direct = await (await status({})).json();
        expect(direct.reasoning_context).toEqual({ source: 'makersuite', apiVersion: 'v1beta' });
        expect(String(nodeFetchMock.mock.calls[0][0])).toContain('generativelanguage.googleapis.com/v1beta/models');
        const proxy = await (await status({ reverse_proxy: 'https://fixture.invalid', proxy_password: 'fixture' })).json();
        expect(proxy.reasoning_context).toBeUndefined();
        expect(String(nodeFetchMock.mock.calls[1][0])).toContain('fixture.invalid/v1beta/models');
        expect(nodeFetchMock).toHaveBeenCalledTimes(2);
    });

    test('Google uses authoritative server version for final validation, not a client marker', async () => {
        const oldVersion = process.env.SILLYTAVERN_GEMINI_APIVERSION;
        try {
            process.env.SILLYTAVERN_GEMINI_APIVERSION = 'v1';
            const data = await buildNative('makersuite', 'gemini-3.8-flash', 'none');
            expect((await request('makersuite', data)).status).toBe(200);
            expect(capturedBody.generationConfig?.thinkingConfig?.thinkingLevel).toBeUndefined();
            nodeFetchMock.mockClear();
            process.env.SILLYTAVERN_GEMINI_APIVERSION = 'v1beta';
            expect((await request('makersuite', data)).status).toBe(200);
            expect(capturedBody.generationConfig?.thinkingConfig?.thinkingLevel).toBeUndefined();
            expect(nodeFetchMock).toHaveBeenCalledTimes(1);
            nodeFetchMock.mockClear();
            const unsupported = { ...data, reasoning_effort: 'max' };
            expect((await request('makersuite', unsupported)).status).toBe(400);
            expect(nodeFetchMock).not.toHaveBeenCalled();
            process.env.SILLYTAVERN_GEMINI_APIVERSION = 'v1';
            expect((await request('makersuite', unsupported)).status).toBe(200);
            expect(nodeFetchMock).toHaveBeenCalledTimes(1);
        } finally {
            if (oldVersion === undefined) delete process.env.SILLYTAVERN_GEMINI_APIVERSION;
            else process.env.SILLYTAVERN_GEMINI_APIVERSION = oldVersion;
        }
    });

    describe('NanoGPT sampling on the final request', () => {
        const model = 'deepseek/deepseek-v4-flash';
        const all = { temperature: 1.4, top_p: 0.8, frequency_penalty: 0.4, presence_penalty: 0.3, top_k: 40,
            min_p: 0.2, top_a: 0.1, typical_p: 0.6, repetition_penalty: 1.4, seed: 9 };
        const partial = { scope: 'automatic_routes', status: 'partial', supported_parameters: [] };
        const row = { provider: 'pin', status: 'declared', supported_parameters: Object.keys(all) };
        const complete = { ...partial, status: 'declared', providers: [row] };

        async function send(sampling_parameters, fields, expected) {
            const metadata = { source: 'nanogpt', model, supported_parameters: ['stop'], sampling_parameters, reasoning_efforts: ['high'] };
            expect((await request('nanogpt', { model, model_sampler_metadata: metadata, ...fields })).status).toBe(200);
            expect(nodeFetchMock).toHaveBeenCalledTimes(1);
            expect(Object.fromEntries(Object.entries(capturedBody).filter(([key]) => Object.hasOwn(all, key)))).toEqual(expected);
            for (const key of ['model_sampler_metadata', 'sampling_parameters', 'nanogpt_provider', 'nanogpt_allowed_providers']) {
                expect(capturedBody).not.toHaveProperty(key);
            }
            return new Headers(nodeFetchMock.mock.calls[0][1].headers);
        }

        test('keeps partial Flash basics through the mocked upstream request', async () => {
            const headers = await send(partial, {}, { temperature: 1.4, top_p: 0.8 });
            expect(headers.has('X-Provider')).toBe(false);
            expect(capturedBody).not.toHaveProperty('provider');
        });

        test('accepts all ten on a legacy pin before adding the web-search suffix', async () => {
            const headers = await send(complete, { nanogpt_provider: 'pin', enable_web_search: true, nanogpt_payg_override: true,
                reasoning_effort: 'high', service_tier: 'priority' }, all);
            expect(headers.get('X-Provider')).toBe('pin');
            expect(headers.get('X-Billing-Mode')).toBe('paygo');
            expect(capturedBody).toMatchObject({ model: model + ':online', billing_mode: 'paygo', reasoning: { effort: 'high' }, service_tier: 'priority' });
            expect(capturedBody).not.toHaveProperty('provider');
        });

        test.each([
            [{ nanogpt_allowed_providers: [] }, undefined, {}],
            [{ nanogpt_ignored_providers: ['other'] }, { ignore: ['other'] }, {}],
            [{ nanogpt_allowed_providers: ['missing'] }, { only: ['missing'] }, {}],
            [{ nanogpt_allowed_providers: ['pin', 'other'], nanogpt_ignored_providers: ['other'] }, { only: ['pin', 'other'], ignore: ['other'] }, all],
            [{ nanogpt_allowed_providers: ['pin'], nanogpt_ignored_providers: ['pin'] }, { only: ['pin'], ignore: ['pin'] }, {}],
        ])('applies the final explicit restrictions %j without rewriting them', async (route, provider, expected) => {
            const headers = await send(complete, { nanogpt_provider: 'pin', ...route }, expected);
            expect(headers.has('X-Provider')).toBe(false);
            expect(capturedBody.provider).toEqual(provider);
        });

        test.each([
            [{ temperature: 0, top_k: 0, seed: -1 }, { temperature: 0 }],
            [{ temperature: 1.9, top_k: 1, seed: 0 }, { temperature: 0.73, top_k: 12, seed: 0 }],
            [{ temperature: [], top_k: ' ', seed: false }, {}],
        ])('preserves off and zero values and clamps late overrides %j', async (fields, expected) => {
            await send({ ...complete, supported_parameters: ['temperature', 'top_k', 'seed'],
                constraints: { temperature: { maximum: 0.736 }, top_k: { minimum: 12 } } }, fields, expected);
            expect(capturedBody.model).toBe(model);
        });

        test.each(['pin', undefined])('treats undefined list fields like JSON in direct calls with legacy %p', async legacy => {
            const req = Object.assign(new EventEmitter(), { user: { directories: { root: userRoot, backups: userRoot } },
                body: { chat_completion_source: 'nanogpt', model, messages: [{ role: 'user', content: 'Hello' }], stream: false,
                    max_tokens: 32, temperature: 0.7, nanogpt_provider: legacy, nanogpt_allowed_providers: undefined, nanogpt_ignored_providers: undefined,
                    model_sampler_metadata: { source: 'nanogpt', model, sampling_parameters: complete } } });
            const res = Object.assign(new EventEmitter(), { status() { return this; }, send: jest.fn(), json: jest.fn() });
            await handleChatCompletionsGenerate(req, res);
            expect(nodeFetchMock).toHaveBeenCalledTimes(1);
            expect(new Headers(nodeFetchMock.mock.calls[0][1].headers).get('X-Provider')).toBe(legacy ?? null);
            expect(capturedBody.temperature).toBe(legacy ? 0.7 : undefined);
            expect(capturedBody).not.toHaveProperty('top_k');
        });

        test('retains the server refusal for malformed provider lists', async () => {
            expect((await request('nanogpt', { nanogpt_allowed_providers: [''], nanogpt_provider: 'pin' })).status).toBe(400);
            expect(nodeFetchMock).not.toHaveBeenCalled();
        });
    });

    test('NanoGPT honors a matching GPT OSS fingerprint while keeping seed explicit', async () => {
        expect((await request(CHAT_COMPLETION_SOURCES.NANOGPT, {
            model: 'openai/gpt-oss-20b',
            model_sampler_metadata: {
                source: 'nanogpt',
                model: 'openai/gpt-oss-20b',
                supported_parameters: ['temperature', 'top_p', 'frequency_penalty', 'presence_penalty', 'top_k', 'min_p', 'top_a', 'typical_p', 'repetition_penalty'],
            },
        })).status).toBe(200);
        expect(capturedBody.typical_p).toBe(0.6);
        expect(capturedBody.top_k).toBe(40);
        expect(capturedBody.seed).toBeUndefined();
        expect(capturedBody.model_sampler_metadata).toBeUndefined();
    });

    test('NanoGPT proprietary models do not inherit open-weight extras', async () => {
        expect((await request(CHAT_COMPLETION_SOURCES.NANOGPT, {
            model: 'openai/gpt-4.1',
            model_sampler_metadata: {
                source: 'nanogpt',
                model: 'openai/gpt-4.1',
                open_weights: true,
                supported_parameters: ['temperature', 'top_p', 'top_k', 'typical_p', 'seed'],
            },
        })).status).toBe(200);
        expect(capturedBody).toEqual(expect.objectContaining({ temperature: 1.4, top_p: 0.8 }));
        expect(capturedBody.seed).toBe(9);
        for (const key of ['top_k', 'typical_p']) expect(capturedBody).not.toHaveProperty(key);
    });

    test.each(['custom', 'openrouter', 'nanogpt', 'linkapi'])('%s consumes exact metadata before stripping it from the upstream body', async source => {
        expect((await request(source, {
            custom_url: 'http://127.0.0.1:9/v1',
            model_sampler_metadata: { source, model: 'test-model', supported_parameters: ['top_k'] },
        })).status).toBe(200);
        expect(capturedBody.top_k).toBe(40);
        for (const key of ['temperature', 'top_p', 'frequency_penalty', 'presence_penalty', 'min_p', 'typical_p', 'seed', 'model_sampler_metadata']) {
            expect(capturedBody).not.toHaveProperty(key);
        }
    });

    test('matching Custom Typical P and explicit NanoGPT seed reach the wire', async () => {
        expect((await request('custom', {
            custom_url: 'http://127.0.0.1:9/v1',
            model_sampler_metadata: { source: 'custom', model: 'test-model', supported_parameters: ['typical_p'] },
        })).status).toBe(200);
        expect(capturedBody.typical_p).toBe(0.6);
        expect((await request('nanogpt', {
            model_sampler_metadata: { source: 'nanogpt', model: 'test-model', supported_parameters: ['seed'] },
        })).status).toBe(200);
        expect(capturedBody.seed).toBe(9);
    });

    test('Custom YAML remains an explicit advanced escape hatch after UI-owned filtering', async () => {
        expect((await request(CHAT_COMPLETION_SOURCES.CUSTOM, {
            custom_url: 'http://127.0.0.1:9/v1',
            custom_include_body: 'typical_p: 0.35\nmin_p: 0.25',
        })).status).toBe(200);
        expect(capturedBody.typical_p).toBe(0.35);
        expect(capturedBody.min_p).toBe(0.25);
    });

    test('Responses removes Chat Completions-only penalties, seed, and extended samplers', async () => {
        expect((await request(CHAT_COMPLETION_SOURCES.OPENAI_RESPONSES, { model: 'gpt-4o' })).status).toBe(200);
        expect(capturedBody).toEqual(expect.objectContaining({ temperature: 1.4, top_p: 0.8 }));
        for (const key of ['frequency_penalty', 'presence_penalty', 'top_k', 'min_p', 'top_a', 'typical_p', 'repetition_penalty', 'seed']) {
            expect(capturedBody).not.toHaveProperty(key);
        }
    });

    test('Cohere clamps its outbound ranges without changing the request contract', async () => {
        expect((await request(CHAT_COMPLETION_SOURCES.COHERE, {
            top_p: 0,
            frequency_penalty: 4,
            presence_penalty: -2,
        })).status).toBe(200);
        expect(capturedBody.p).toBe(0.01);
        expect(capturedBody.frequency_penalty).toBe(1);
        expect(capturedBody.presence_penalty).toBe(0);
    });

    // M90: native rows added for new models. Each send is paired with a refusal for the same model, so the send counts only when the row is active.
    test.each([
        ['openai', 'gpt-6-sol', 'none', 'min', 'reasoning_effort', 'none'],
        ['openai', 'gpt-6.1-sol', 'max', 'min', 'reasoning_effort', 'max'],
        ['makersuite', 'gemini-4-neon', 'xhigh', 'min', 'generationConfig.thinkingConfig.thinkingLevel', 'xhigh'],
        ['vertexai', 'gemini-4-hydrogen', 'high', 'min', 'generationConfig.thinkingConfig.thinkingLevel', 'high'],
        ['moonshot', 'kimi-k3.1-pro', 'low', 'medium', 'reasoning_effort', 'low'],
        ['zai', 'glm-5.3-flashx', 'max', 'medium', 'reasoning_effort', 'max'],
        ['mistralai', 'zai-glm-5-3-flash', 'max', 'medium', 'reasoning_effort', 'max'],
    ])('new native row %s %s sends %s and refuses %s', async (source, model, effort, refused, field, expected) => {
        const sent = await request(source, await buildNative(source, model, effort));
        expect(sent.status).toBe(200);
        expect(capturedBody).toHaveProperty(field, expected);
        nodeFetchMock.mockClear();
        const response = await request(source, await buildNative(source, model, refused));
        expect(response.status).toBe(400);
        expect((await response.json()).error.code).toBe('UNSUPPORTED_REASONING_EFFORT');
        expect(nodeFetchMock).not.toHaveBeenCalled();
    });

    test('native gpt-6.2-astra sends high and, with its None refused by the row, sends no effort', async () => {
        expect((await request('openai', await buildNative('openai', 'gpt-6.2-astra', 'high'))).status).toBe(200);
        expect(capturedBody.reasoning_effort).toBe('high');
        expect((await request('openai', await buildNative('openai', 'gpt-6.2-astra', 'none'))).status).toBe(200);
        expect(capturedBody).not.toHaveProperty('reasoning_effort');
    });

    test('native makersuite gemini-4-carbon refuses Extra High without dispatch', async () => {
        const response = await request('makersuite', await buildNative('makersuite', 'gemini-4-carbon', 'xhigh'));
        expect(response.status).toBe(400);
        expect((await response.json()).error.code).toBe('UNSUPPORTED_REASONING_EFFORT');
        expect(nodeFetchMock).not.toHaveBeenCalled();
    });

    describe('Custom documented reasoning levels', () => {
        const customRequest = (model, effort, overrides = {}) => request('custom', {
            custom_url: 'http://127.0.0.1:9/v1',
            custom_reasoning_param_name: 'reasoning_effort',
            custom_reasoning_param_format: 'openai',
            custom_reasoning_offer_all_levels: false,
            model,
            reasoning_effort: effort,
            ...overrides,
        });
        const expectRefused = async (response, messageStart) => {
            expect(response.status).toBe(400);
            const { error } = await response.json();
            expect(error.code).toBe('UNSUPPORTED_REASONING_EFFORT');
            if (messageStart) expect(error.message.startsWith(messageStart)).toBe(true);
            expect(nodeFetchMock).not.toHaveBeenCalled();
        };

        test('unlisted levels are refused for the model and its re-hosts', async () => {
            expect.hasAssertions();
            await expectRefused(await customRequest('smol-kimi/kimi-k3', 'medium'));
            await expectRefused(await customRequest('smol-alibaba/kimi-k3', 'medium'));
        });

        test.each([
            ['anthropic/claude-opus-5-5', 'min'], ['[anthropic]claude-opus-5-5', 'min'], ['anthropic/claude-opus-5.5', 'min'],
            ['anthropic:claude-opus-5-5', 'min'], ['vertex/claude-opus-5-5@20260601', 'min'], ['[kimi]/kimi-k3', 'medium'],
            ['models:[kimi]kimi-k3', 'medium'], ['[kimi] / kimi-k3', 'medium'],
        ])('validates %s before dispatch and keeps the wire model ID', async (model, invalidEffort) => {
            await expectRefused(await customRequest(model, invalidEffort, { custom_reasoning_offer_all_levels: 'false' }));
            expect((await customRequest(model, 'high')).status).toBe(200);
            expect(capturedBody).toMatchObject({ model, reasoning_effort: 'high' });
            for (const key of ['temperature', 'top_p', 'frequency_penalty', 'presence_penalty']) expect(capturedBody).not.toHaveProperty(key);
        });

        test.each(['kimi-k3:thinking', 'gpt-6-sol:online', '[kimi-k3]other-model', '[route/kimi-k3:fast]other-model', '[kimi-k3]'])('leaves undocumented levels available for %s', async model => {
            expect((await customRequest(model, 'medium')).status).toBe(200);
            expect(capturedBody).toMatchObject({ model, reasoning_effort: 'medium' });
        });

        test.each([[true, 'on'], [false, 'false']])('passes the coerced Custom toggle %j to preset and wire controls', async (expected, input) => {
            const active = { chat_completion_source: 'custom', custom_url: 'http://127.0.0.1:9/v1',
                custom_reasoning_param_format: 'openai', custom_reasoning_param_name: 'reasoning_effort' };
            const model = '[kimi]/kimi-k3';
            for (const fromActiveSettings of [true, false]) {
                const toggle = { custom_reasoning_offer_all_levels: input };
                const payload = await buildChatPresetPayload(fromActiveSettings ? { ...active, ...toggle } : active, {}, {},
                    { model, reasoning_effort: 'medium', ...(fromActiveSettings ? {} : toggle) },
                    async settings => {
                        expect(getNativeReasoningRoute(settings).customReasoningLevels).toBe(!expected);
                        return { generate_data: { ...settings, model } };
                    });
                expect(payload.custom_reasoning_offer_all_levels).toBe(expected);
                const response = await request('custom', payload);
                expect(response.status).toBe(expected ? 200 : 400);
            }
        });

        test.each([
            ['models:【anthropic】-claude-fable-5.1@20260601', 'adaptive'],
            ['[route/claude-fable-5-1:fast]other-model', 'enabled'],
        ])('derives the Custom thinking type for %s from the model, not its tags', async (model, type) => {
            expect((await customRequest(model, 'high', { custom_include_body: 'thinking:\n  type: enabled' })).status).toBe(200);
            expect(capturedBody.thinking).toEqual({ type });
        });

        test('listed levels are sent under the configured name, and an unlisted None sends nothing', async () => {
            expect((await customRequest('smol-kimi/kimi-k3', 'low')).status).toBe(200);
            expect(capturedBody.reasoning_effort).toBe('low');
            expect((await customRequest('smol-kimi/kimi-k3', 'none')).status).toBe(200);
            expect(capturedBody).not.toHaveProperty('reasoning_effort');
            expect((await customRequest('deepseek-v4-pro-0813', 'none')).status).toBe(200);
            expect(capturedBody.reasoning_effort).toBe('none');
        });

        test('a saved alias is refused with the acts-as message, never sent as another level', async () => {
            expect.hasAssertions();
            await expectRefused(await customRequest('deepseek-v4-pro-0813', 'medium'), 'Medium acts as High on this model.');
            await expectRefused(await customRequest('grok-4.5', 'xhigh'), 'Extra High acts as High');
            await expectRefused(await customRequest('deepseek-v4-pro-0813', 'minimal'), 'Minimum acts as Low on this model.');
        });

        test('GLM-5.2 sends none and high, and refuses the aliases', async () => {
            expect((await customRequest('smol-glm/glm-5.2', 'none')).status).toBe(200);
            expect(capturedBody.reasoning_effort).toBe('none');
            expect((await customRequest('smol-glm/glm-5.2', 'high')).status).toBe(200);
            expect(capturedBody.reasoning_effort).toBe('high');
            nodeFetchMock.mockClear();
            await expectRefused(await customRequest('smol-glm/glm-5.2', 'low'), 'Low acts as High on this model.');
        });

        test('Minimum is sent as minimal and Auto sends nothing', async () => {
            expect((await customRequest('[free]gpt-5', 'min')).status).toBe(200);
            expect(capturedBody.reasoning_effort).toBe('minimal');
            expect((await customRequest('[free]gpt-5', 'auto')).status).toBe(200);
            expect(capturedBody).not.toHaveProperty('reasoning_effort');
        });

        test('with every level offered, nothing is hidden', async () => {
            expect((await customRequest('smol-kimi/kimi-k3', 'medium', { custom_reasoning_offer_all_levels: true })).status).toBe(200);
            expect(capturedBody.reasoning_effort).toBe('medium');
        });

        test('with the boolean format, the effort string is not filtered', async () => {
            expect((await customRequest('smol-kimi/kimi-k3', 'medium', { custom_reasoning_param_format: 'boolean' })).status).toBe(200);
        });
    });

    describe('Custom Auto sends nothing on unmatched models', () => {
        test('a named parameter with the switch off', async () => {
            const body = { custom_url: 'http://127.0.0.1:9/v1', custom_reasoning_param_name: 'reasoning_effort', custom_reasoning_param_format: 'openai',
                custom_reasoning_offer_all_levels: true, model: 'kilo/particle-ai/particle-1:free' };
            expect((await request('custom', { ...body, reasoning_effort: 'auto' })).status).toBe(200);
            expect(capturedBody).not.toHaveProperty('reasoning_effort');
            expect((await request('custom', { ...body, reasoning_effort: 'high' })).status).toBe(200);
            expect(capturedBody.reasoning_effort).toBe('high');
        });

        test('Minimum on an undocumented model sends Low, never minimal', async () => {
            const body = { custom_url: 'http://127.0.0.1:9/v1', custom_reasoning_param_name: 'reasoning_effort', custom_reasoning_param_format: 'openai',
                custom_reasoning_offer_all_levels: true, model: 'kilo/particle-ai/particle-1:free' };
            for (const effort of ['min', 'minimal']) {
                expect((await request('custom', { ...body, reasoning_effort: effort })).status).toBe(200);
                expect(capturedBody.reasoning_effort).toBe('low');
            }
        });

        test('a blank parameter name on a model that takes the default path', async () => {
            const body = { custom_url: 'http://127.0.0.1:9/v1', model: 'gpt-5.4' };
            expect((await request('custom', { ...body, reasoning_effort: 'auto' })).status).toBe(200);
            expect(capturedBody).not.toHaveProperty('reasoning_effort');
            expect((await request('custom', { ...body, reasoning_effort: 'high' })).status).toBe(200);
            expect(capturedBody.reasoning_effort).toBe('high');
        });
    });

    describe('Claude on Custom keeps its reasoning fields', () => {
        async function buildCustomClaude(model, settingsOverrides, effort = 'high') {
            const settings = { chat_completion_source: 'custom', reasoning_effort: effort, temp_openai: 1, top_p_openai: 1,
                freq_pen_openai: 0, pres_pen_openai: 0, typical_p_openai: 1, n: 1, openai_max_tokens: 32,
                custom_url: 'http://127.0.0.1:9/v1', custom_reasoning_offer_all_levels: true, ...settingsOverrides };
            const { generate_data } = await createChatGenerationParameters(settings, model, 'normal', [{ role: 'user', content: 'Hello' }], {
                appendReasoning: messages => messages, userName: 'User', characterName: 'Character', getGroupNames: () => [],
                getLogitBias: async () => ({}), getStoppingStrings: () => [], getIncludeReasoning: () => settings.include_reasoning === true,
                getReasoningEffort: snapshot => resolveChatReasoningEffort(settings, model, undefined, snapshot),
                getVerbosity: () => undefined, canPerformToolCalls: () => false, registerTools: async () => {},
                reverseProxySources: [], validateReverseProxy: () => {}, getAssistantPrefill: () => '',
                getServiceTier: async () => undefined, getSamplerMetadata: () => undefined,
            });
            return generate_data;
        }

        test('the OpenAI effort string reaches claude-code/claude-opus-5-5 with the switch off, and samplers are removed', async () => {
            const data = await buildCustomClaude('claude-code/claude-opus-5-5', { custom_reasoning_param_format: 'openai', custom_reasoning_param_name: 'reasoning_effort' });
            expect((await request('custom', data)).status).toBe(200);
            expect(capturedBody.reasoning_effort).toBe('high');
            expect(capturedBody).not.toHaveProperty('temperature');
        });

        test('a thinking object with reasoning not requested sends type disabled (known consequence)', async () => {
            const data = await buildCustomClaude('claude-sonnet-5-5', { custom_reasoning_param_format: 'thinking_object', custom_reasoning_param_name: 'thinking',
                include_reasoning: false }, 'auto');
            expect((await request('custom', data)).status).toBe(200);
            expect(capturedBody.thinking).toEqual({ type: 'disabled' });
        });
    });

    describe('native xAI reasoning effort forwarding', () => {
        test.each([
            ['grok-4.3', 'low', 'low'],
            ['grok-4.3-latest', 'high', 'high'],
            ['grok-4.5', 'medium', 'medium'],
            ['grok-4.6', 'xhigh', 'xhigh'],
            ['grok-4.7', 'high', 'high'],
            ['grok-build-0.1', 'xhigh', 'xhigh'],
            ['grok-build-latest', 'high', 'high'],
            ['grok-3-mini', 'high', 'high'],
            ['grok-4.20-multi-agent-0309', 'high', 'high'],
        ])('forwards %s reasoning_effort %s on native xAI', async (model, effort, expected) => {
            const response = await request('xai', await buildNative('xai', model, effort));
            expect(response.status).toBe(200);
            expect(nodeFetchMock).toHaveBeenCalledTimes(1);
            expect(String(nodeFetchMock.mock.calls[0][0])).toBe('https://api.x.ai/v1/chat/completions');
            expect(capturedBody.reasoning_effort).toBe(expected);
        });

        test.each([
            ['grok-4-0709', 'high'],
            ['grok-4-fast-reasoning', 'high'],
            ['grok-4.1', 'high'],
            ['grok-4.20-0309-reasoning', 'high'],
            ['grok-4.20-0309-non-reasoning', 'high'],
            ['grok-3', 'high'],
            ['grok-4.6', 'auto'],
            ['grok-4.3', 'none'],
        ])('omits reasoning_effort on the wire for native xAI %s with %s', async (model, effort) => {
            const response = await request('xai', await buildNative('xai', model, effort));
            expect(response.status).toBe(200);
            expect(nodeFetchMock).toHaveBeenCalledTimes(1);
            expect(String(nodeFetchMock.mock.calls[0][0])).toBe('https://api.x.ai/v1/chat/completions');
            expect(capturedBody).not.toHaveProperty('reasoning_effort');
        });
    });
});

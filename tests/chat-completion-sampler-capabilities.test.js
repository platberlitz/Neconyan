import { describe, expect, test } from '@jest/globals';
import { checkNanoGptReasoningEffort, getNanoGptReasoningCapabilities, resolveChatReasoningEffort } from '../public/scripts/chat-request-controls.js';

import {
    buildChatCompletionSamplerMetadata,
    filterChatCompletionSamplingParameters,
    getChatCompletionSamplerCapabilities,
} from '../public/scripts/openai-model-capabilities.js';

const allSamplers = {
    temperature: 1.4,
    top_p: 0.8,
    frequency_penalty: 0.2,
    presence_penalty: 0.3,
    top_k: 40,
    min_p: 0.2,
    top_a: 0.1,
    typical_p: 0.6,
    repetition_penalty: 1.2,
    seed: 7,
};

function supported(source, model, metadata) {
    return getChatCompletionSamplerCapabilities({ source, model, metadata }).supported;
}

describe('NanoGPT declared reasoning capabilities', () => {
    const model = 'z-ai/glm-5.2:thinking';
    const metadata = { source: 'nanogpt', model, reasoning_efforts: ['high', 'max'] };
    const check = (effort, declaration = metadata, identity = {}) => checkNanoGptReasoningEffort({ source: 'nanogpt', model, metadata: declaration, effort, ...identity });

    test('retains the bound raw declaration without changing sampler metadata policy', () => {
        const record = { reasoning_efforts: ['High', 'max'], supported_parameters: ['temperature'] };
        const built = buildChatCompletionSamplerMetadata('nanogpt', model, record);
        expect(built.reasoning_efforts).toEqual(['High', 'max']);
        expect(built.reasoning_efforts).not.toBe(record.reasoning_efforts);
        expect(supported('nanogpt', model, built)).toEqual(['temperature']);
        expect(buildChatCompletionSamplerMetadata('nanogpt', model, { reasoning_efforts: 'high' }).reasoning_efforts).toBe('high');
        expect(buildChatCompletionSamplerMetadata('openrouter', model, record)).not.toHaveProperty('reasoning_efforts');
    });

    test('marks known unsupported choices without changing the saved input or display resolver', () => {
        const settings = { chat_completion_source: 'nanogpt', reasoning_effort: 'low' };
        expect(check('low')).toMatchObject({ known: true, supported: false, supportedEfforts: ['high', 'max'] });
        expect(resolveChatReasoningEffort(settings, model, [{ id: model, reasoning_efforts: ['high', 'max'] }])).toBe('low');
        expect(settings.reasoning_effort).toBe('low');
        expect(check(' HIGH ').supported).toBe(true);
        expect(check('max').supported).toBe(true);
        expect(check('none').supported).toBe(false);
    });

    test.each([
        ['absent', undefined], ['null', null], ['array metadata', []],
        ['missing declaration', { source: 'nanogpt', model }],
        ['wrong source', { ...metadata, source: 'openrouter' }],
        ['base variant', { ...metadata, model: 'z-ai/glm-5.2' }],
        ['online variant', { ...metadata, model: `${model}:online` }],
        ['string declaration', { ...metadata, reasoning_efforts: 'high,max' }],
        ['mixed malformed array', { ...metadata, reasoning_efforts: ['high', null] }],
        ['empty declaration', { ...metadata, reasoning_efforts: [] }],
        ['blanks', { ...metadata, reasoning_efforts: [' ', ''] }],
        ['Auto only', { ...metadata, reasoning_efforts: ['auto'] }],
        ['future only', { ...metadata, reasoning_efforts: ['FutureRung', 'auto'] }],
    ])('keeps compatibility for %s', (_name, declaration) => {
        expect(checkNanoGptReasoningEffort({ source: 'nanogpt', model, metadata: declaration, effort: 'low' })).toMatchObject({ known: false, supported: true });
    });

    test('does not borrow a native declaration for another source or incomplete model identity', () => {
        expect(check('low', metadata, { source: 'custom' })).toMatchObject({ known: false, supported: true });
        expect(check('low', { source: 'nanogpt', reasoning_efforts: ['high'] }, { model: undefined }).known).toBe(false);
    });

    test.each([undefined, null, '', ' ', 'auto', ' AUTO '])('preserves legacy omission %p', effort => {
        expect(check(effort).supported).toBe(true);
    });

    test('recognises Minimum aliases and opaque values while forbidding None on the exact thinking variant', () => {
        const declaration = Object.freeze({ source: 'nanogpt', model,
            reasoning_efforts: Object.freeze(['minimal', ' None ', 'HIGH', 'FutureRung', 'high']) });
        expect(getNanoGptReasoningCapabilities({ source: 'nanogpt', model, metadata: declaration })).toEqual({
            known: true, declaredEfforts: ['min', 'none', 'high', 'FutureRung'], supportedEfforts: ['min', 'high'],
        });
        for (const effort of ['min', 'MINIMAL', 'FutureRung']) expect(check(effort, declaration).supported).toBe(true);
        expect(check('none', declaration).supported).toBe(false);
        const ordinaryModel = 'z-ai/glm-5.2';
        const ordinary = { source: 'nanogpt', model: ordinaryModel, metadata: { ...declaration, model: ordinaryModel } };
        expect(getNanoGptReasoningCapabilities(ordinary)).toEqual({
            known: true, declaredEfforts: ['min', 'none', 'high', 'FutureRung'], supportedEfforts: ['none', 'min', 'high'],
        });
        expect(checkNanoGptReasoningEffort({ ...ordinary, effort: 'none' }).supported).toBe(true);
        expect(check('futurerung', declaration).supported).toBe(false);
        expect(declaration.reasoning_efforts).toEqual(['minimal', ' None ', 'HIGH', 'FutureRung', 'high']);
    });

    test('preserves ElectronHub omission semantics independently of NanoGPT enforcement', () => {
        const settings = { chat_completion_source: 'electronhub', reasoning_effort: 'low' };
        expect(resolveChatReasoningEffort(settings, model, [{ id: model, metadata: { supported_reasoning_efforts: ['low'] } }])).toBe('low');
        expect(resolveChatReasoningEffort(settings, model, [{ id: model, metadata: { supported_reasoning_efforts: ['high'] } }])).toBeUndefined();
        expect(resolveChatReasoningEffort(settings, model, [{ id: model }])).toBeUndefined();
    });
});

describe('Chat Completion sampler capabilities', () => {
    test('uses conservative source defaults and independent Typical P support', () => {
        expect(supported('openai', 'gpt-4o')).toEqual(['temperature', 'top_p', 'frequency_penalty', 'presence_penalty', 'seed']);
        expect(supported('openrouter', 'qwen/qwen3')).not.toContain('typical_p');
        expect(supported('nanogpt', 'unknown-model')).toEqual(['temperature', 'top_p']);
        expect(supported('cometapi', 'anything')).toEqual([]);
    });

    test('requires an exact metadata fingerprint and fails closed when the match is malformed', () => {
        const metadata = buildChatCompletionSamplerMetadata('custom', 'local-model', {
            supported_parameters: ['temperature', 'top_k', 'typical_p'],
        });
        expect(supported('custom', 'local-model', metadata)).toEqual(['temperature', 'top_k', 'typical_p']);
        expect(supported('custom', 'other-model', metadata)).toEqual(['temperature', 'top_p', 'frequency_penalty', 'presence_penalty', 'seed']);
        expect(supported('custom', 'local-model', { source: 'custom', model: 'local-model', supported_parameters: 'top_k' })).toEqual([]);
        expect(supported('custom', 'local-model', { source: 'custom', model: 'local-model', supported_parameters: [] })).toEqual([]);
    });

    test('a Custom model list with an empty sampler list keeps the standard samplers', () => {
        const metadata = buildChatCompletionSamplerMetadata('custom', 'local-model', { id: 'local-model', supported_parameters: [] });
        expect(metadata).toEqual({ source: 'custom', model: 'local-model' });
        expect(supported('custom', 'local-model', metadata)).toEqual(['temperature', 'top_p', 'frequency_penalty', 'presence_penalty', 'seed']);
    });

    test('a Custom capability record supplies samplers and reported reasoning levels', () => {
        const metadata = buildChatCompletionSamplerMetadata('custom', 'served-model', {
            id: 'served-model',
            neconyan_capabilities: {
                version: 1,
                id: 'served-model',
                reasoning: { efforts: ['low', 'high'], mandatory: false, defaultEffort: null, unrecognised: [], source: 'litellm-model-info' },
                samplers: { parameters: ['temperature', 'min_p', 'seed'], source: 'litellm-model-info' },
                fetchedAt: 1,
            },
        });
        expect(metadata.supported_parameters).toEqual(['temperature', 'min_p', 'seed']);
        expect(metadata.reported_reasoning).toEqual({ efforts: ['low', 'high'], mandatory: false, source: 'litellm-model-info' });
        expect(metadata.capability_sources).toEqual({ reasoning: 'reported', samplers: 'reported' });
        expect(supported('custom', 'served-model', metadata)).toEqual(['temperature', 'seed', 'min_p']);
    });

    test('never enables OpenRouter Typical P through model metadata', () => {
        const metadata = { source: 'openrouter', model: 'vendor/model', supported_parameters: ['temperature', 'top_p', 'typical_p', 'top_k'] };
        expect(supported('openrouter', 'vendor/model', metadata)).toEqual(['temperature', 'top_p', 'top_k']);
    });

    test('applies NanoGPT model identity and explicit metadata conservatively', () => {
        expect(supported('nanogpt', 'openai/gpt-oss-20b')).toContain('typical_p');
        expect(supported('nanogpt', 'openai/gpt-oss-20b:tee')).toContain('top_a');
        expect(supported('nanogpt', 'openai/gpt-oss-20b')).not.toContain('seed');
        expect(supported('nanogpt', 'gpt-4.1')).toEqual(['temperature', 'top_p', 'frequency_penalty', 'presence_penalty']);
        expect(supported('nanogpt', 'claude-sonnet-5', {
            source: 'nanogpt',
            model: 'claude-sonnet-5',
            open_weights: true,
        })).toEqual([]);
        expect(supported('nanogpt', 'custom-open-model', {
            source: 'nanogpt',
            model: 'custom-open-model',
            open_weights: true,
            supported_parameters: ['temperature', 'top_p', 'seed'],
        })).toEqual(['temperature', 'top_p', 'seed']);
    });

    test('NanoGPT metadata narrows family limits and malformed records fail closed', () => {
        for (const [model, allowed] of [
            ['openai/gpt-4o', ['temperature', 'top_p', 'frequency_penalty', 'presence_penalty', 'seed']],
            ['anthropic/claude-sonnet-4', ['temperature', 'top_p', 'top_k', 'seed']],
            ['google/gemini-2.5-flash', ['temperature', 'top_p', 'top_k', 'seed']],
            ['moonshot/kimi-k3', ['seed']],
        ]) {
            expect([...supported('nanogpt', model, { source: 'nanogpt', model, open_weights: true, supported_parameters: Object.keys(allSamplers) })].sort()).toEqual(allowed.sort());
        }
        const model = 'openai/gpt-oss-20b';
        expect(supported('nanogpt', model, buildChatCompletionSamplerMetadata('nanogpt', model, { supported_parameters: 'invalid' }))).toEqual([]);
        expect(supported('nanogpt', model, { source: 'nanogpt', model, supported_parameters: [] })).toEqual([]);
        expect(supported('nanogpt', 'unknown', { source: 'nanogpt', model: 'unknown', supported_parameters: ['frequency_penalty', 'presence_penalty'] })).toEqual(['frequency_penalty', 'presence_penalty']);
    });

    test('applies model restrictions and provider ranges without changing saved settings', () => {
        expect(supported('openai', 'o4-mini')).toEqual(['seed']);
        expect(supported('moonshot', 'kimi-k2.5')).toEqual([]);
        expect(supported('custom', 'kimi-k2.5')).toContain('temperature');
        expect(supported('openai', 'gpt-5.1')).toEqual(['temperature', 'top_p', 'seed']);
        expect(supported('openai', 'gpt-5-chat-latest')).toContain('frequency_penalty');
        expect(supported('xai', 'grok-4')).not.toEqual(expect.arrayContaining(['frequency_penalty', 'presence_penalty']));

        const cohere = getChatCompletionSamplerCapabilities({ source: 'cohere', model: 'command-r' });
        expect(cohere.ranges.top_p).toEqual({ min: 0.01, max: 0.99, step: 0.01 });
        expect(cohere.ranges.frequency_penalty).toEqual({ min: 0, max: 1, step: 0.01 });
        expect(getChatCompletionSamplerCapabilities({ source: 'workers_ai', model: 'llama' }).ranges.top_k.max).toBe(50);
        const workersRequest = { chat_completion_source: 'workers_ai', model: 'llama', top_p: 0 };
        filterChatCompletionSamplingParameters(workersRequest);
        expect(workersRequest.top_p).toBe(0.001);

        const request = { chat_completion_source: 'cohere', model: 'command-r', ...allSamplers };
        filterChatCompletionSamplingParameters(request);
        expect(request.top_p).toBe(0.8);
        expect(request.frequency_penalty).toBe(0.2);
        expect(request.model_sampler_metadata).toBeUndefined();
    });

    test('uses LinkAPI wire format and keeps internal metadata off the wire', () => {
        expect(supported('linkapi', 'claude-sonnet-4')).toEqual(['temperature', 'top_p', 'top_k']);
        expect(supported('linkapi', 'gemini-2.5-flash')).toEqual(['temperature', 'top_p', 'top_k', 'seed']);
        expect(supported('linkapi', 'gemini-3.7-flash')).toEqual(['seed']);
        const request = {
            chat_completion_source: 'linkapi',
            model: 'claude-sonnet-4',
            ...allSamplers,
            model_sampler_metadata: { source: 'linkapi', model: 'claude-sonnet-4', supported_parameters: ['top_a'] },
        };
        filterChatCompletionSamplingParameters(request);
        expect(request).toEqual({ chat_completion_source: 'linkapi', model: 'claude-sonnet-4' });
        expect(request).not.toHaveProperty('top_a');
        expect(request).not.toHaveProperty('model_sampler_metadata');
    });
});

describe('NanoGPT detailed sampling declarations', () => {
    const source = 'nanogpt';
    const model = 'deepseek/deepseek-v4-flash';
    const basics = ['temperature', 'top_p'];
    const auto = { scope: 'automatic_routes', status: 'declared', supported_parameters: ['temperature'] };
    const declared = (provider, keys, constraints) => ({ provider, status: 'declared', supported_parameters: keys, constraints });
    const providers = [
        declared('a', ['top_k', 'temperature', 'top_a']),
        declared('b', ['top_k', 'top_p']),
        declared('empty', []),
        { provider: 'partial', status: 'partial', supported_parameters: ['top_p', 'top_k'] },
        { provider: 'unknown', status: 'unknown' },
    ];
    const pin = (...allowed) => ({ nanogpt_allowed_providers: allowed });
    function resolve(sampling, route = {}, extra = {}, id = model) {
        const record = { open_weights: true, supported_parameters: ['stop'], ...extra, sampling_parameters: sampling };
        const metadata = JSON.parse(JSON.stringify(buildChatCompletionSamplerMetadata(source, id, record)));
        return getChatCompletionSamplerCapabilities({ source, model: id, metadata, route });
    }

    test.each([
        ['partial', [], ['stop'], basics],
        ['unknown', undefined, [], basics],
        ['partial', ['top_a', 'max_tokens'], ['seed'], [...basics, 'top_a', 'seed']],
        ['unknown', ['top_k'], [null, 'top_a'], [...basics, 'top_k']],
    ])('%s Auto uses only model positives and basics (%j)', (status, keys, flat, expected) => {
        for (const rows of [undefined, providers]) {
            const result = resolve({ ...auto, status, supported_parameters: keys, providers: rows }, {}, { supported_parameters: flat });
            expect(result.supported).toEqual(expected);
            expect(result.uncertain).toBe(true);
        }
    });

    test.each([
        [{}, ['temperature'], false],
        [{ nanogpt_provider: 'a' }, ['temperature', 'top_k', 'top_a'], false],
        [{ nanogpt_provider: 'a', nanogpt_allowed_providers: undefined }, ['temperature', 'top_k', 'top_a'], false],
        [{ nanogpt_provider: 'a', nanogpt_ignored_providers: [] }, ['temperature'], false],
        [{ nanogpt_provider: 'a', ...pin() }, ['temperature'], false],
        [{ nanogpt_provider: 'a', ...pin('b') }, ['top_p', 'top_k'], false],
        [pin('a', 'b', 'a'), ['top_k'], false],
        [{ ...pin('a', 'b'), nanogpt_ignored_providers: ['b'] }, ['temperature', 'top_k', 'top_a'], false],
        [{ ...pin('a'), nanogpt_ignored_providers: ['a'] }, [], false],
        [pin('empty'), [], false],
        [pin('a', 'empty'), [], false],
        [pin('unknown'), ['temperature'], true],
        [pin('partial'), [...basics, 'top_k'], true],
        [pin('partial', 'a'), ['temperature', 'top_k'], true],
        [pin('a', 'missing'), ['temperature'], true],
        [pin('A'), ['temperature'], true],
        [{ nanogpt_ignored_providers: ['a', 'empty'] }, ['temperature'], true],
        [{ nanogpt_payg_override: true, service_tier: 'priority', provider: { order: ['a'] } }, ['temperature'], false],
    ])('matches exact restrictions %j', (route, expected, uncertain) => {
        const before = structuredClone(route);
        const result = resolve({ ...auto, providers }, route, { supported_parameters: ['top_k'] });
        expect(result.supported).toEqual(expected);
        expect(result.uncertain).toBe(uncertain);
        expect(route).toEqual(before);
    });

    test('complete exclusions, invalid scopes and ambiguous pins survive JSON transport', () => {
        for (const sampling of [null, {}, { ...auto, scope: 'wrong' }, { ...auto, status: 'bad' },
            ...[undefined, null, [null], 'temperature', [], ['stop']].map(supported_parameters => ({ ...auto, supported_parameters }))]) {
            expect(resolve(sampling, {}, { supported_parameters: ['top_k'] }).supported).toEqual([]);
        }
        const sampling = { ...auto, providers: [...providers, providers[0], declared('broken', [1])] };
        expect(resolve(sampling).supported).toEqual(['temperature']);
        for (const id of ['a', 'broken']) expect(resolve(sampling, pin(id)).supported).toEqual([]);
        expect(resolve({ ...sampling, scope: 'wrong' }, pin('b')).supported).toEqual(['top_p', 'top_k']);
        expect(resolve({ ...auto, status: 'partial' }, pin('missing')).supported).toEqual(basics);
        for (const key of ['source', 'model']) {
            const metadata = { source, model, sampling_parameters: sampling, [key]: 'stale' };
            expect(getChatCompletionSamplerCapabilities({ source, model, metadata, route: pin('b') }).supported).toEqual(basics);
        }
    });

    test.each([
        ['openai/gpt-oss-120b', basics], ['other/vendor', basics], ['openai/gpt-4.1', basics],
    ])('incomplete %s cannot inherit open-weight or family extras', id => {
        expect(resolve({ scope: auto.scope, status: 'unknown' }, {}, {}, id).supported).toEqual(basics);
    });

    test.each([
        ['z-ai/glm-5.3', [...basics, 'seed']], ['moonshot/kimi-k3', ['seed']], ['anthropic/claude-opus-5', []],
        ['x-ai/grok-4', [...basics, 'seed']], ['openai/gpt-5', ['seed']],
    ])('applies %s restrictions after provider selection', (id, expected) => {
        const sampling = { ...auto, supported_parameters: ['stop', 'max_tokens', 'seed'], providers: [declared('all', Object.keys(allSamplers))] };
        expect(resolve(sampling, pin('all'), {}, id).supported).toEqual(expected);
    });

    test('keeps only Seed on Kimi K3 Auto even when a provider offers all samplers', () => {
        const sampling = { ...auto, supported_parameters: ['stop', 'max_tokens', 'seed'], providers: [declared('all', Object.keys(allSamplers))] };
        expect(resolve(sampling, {}, {}, 'moonshot/kimi-k3').supported).toEqual(['seed']);
    });

    test('intersects bounds, rounds inward and marks only eligible conditional controls', () => {
        const keys = Object.keys(allSamplers);
        const a = declared('a', keys, {
            temperature: { minimum: 0.211, maximum: 1.99 }, top_p: { minimum: 0.9 }, top_k: { minimum: 9.2 },
            min_p: { maximum: 0.0009 }, seed: { minimum: 5 }, top_a: { minimum: 0.8, maximum: 0.4 },
            presence_penalty: { maximum: '1' }, typical_p: { minimum: Infinity }, repetition_penalty: { max_items: 2 },
        });
        const b = declared('b', keys, { temperature: { maximum: 1.157 }, top_p: { maximum: 0.8 }, top_k: { maximum: 31.9 } });
        const result = resolve({ ...auto, providers: [{ ...a, conditional_parameters: ['top_k', 'top_p', 'stop'] }, b] }, pin('a', 'b'));
        expect(result.supported).toEqual(['temperature', 'frequency_penalty', 'top_k', 'min_p', 'repetition_penalty', 'seed']);
        expect(result.conditional).toEqual(['top_k']);
        expect(result.ranges.temperature).toEqual({ min: 0.22, max: 1.15, step: 0.01 });
        expect(result.ranges.top_k).toEqual({ min: 0, activeMin: 10, max: 31, step: 1 });
        expect(result.ranges.seed).toMatchObject({ min: -1, activeMin: 5 });
        expect(result.ranges.min_p.max).toBe(0);
        expect(resolve({ ...auto, conditional_parameters: ['top_k'] }).supported).toEqual(['temperature']);
    });

    test('only unconfirmed provider keys inherit complete Auto bounds', () => {
        const sampling = { ...auto, supported_parameters: basics, constraints: { temperature: { maximum: 0.29 }, top_p: { minimum: 0.9 } }, providers };
        expect(resolve(sampling, pin('missing')).ranges.temperature.max).toBe(0.29);
        expect(resolve(sampling, pin('a')).ranges.temperature.max).toBe(2);
        expect(resolve(sampling, pin('partial')).ranges.top_p.min).toBe(0);
        expect(resolve(sampling, pin('partial')).ranges.temperature.max).toBe(0.29);
    });
});

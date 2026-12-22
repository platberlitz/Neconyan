/* eslint-disable playwright/no-standalone-expect */
import { describe, expect, jest, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';
import { createChatGenerationParameters } from '../public/scripts/chat-provider-parameters.js';
import { buildChatCompletionSamplerMetadata } from '../public/scripts/openai-model-capabilities.js';
import { buildChatPresetPayload } from '../public/scripts/chat-preset-request.js';
import { resolveChatReasoningEffort } from '../public/scripts/chat-request-controls.js';
import { getNanoGptServiceTiers, isNanoGptPayg } from '../public/scripts/service-tiers.js';

const openAiSource = readFileSync(new URL('../public/scripts/openai.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');

// Run the real declarations from openai.js, like the other host-wiring tests.
function declaration(name) {
    const match = openAiSource.match(new RegExp(`^(?:export )?((?:async )?function ${name}\\([^]*?^})`, 'm'));
    if (!match) throw new Error(`Missing function in openai.js: ${name}`);
    return match[1];
}

function deferred() {
    let resolve;
    const promise = new Promise(resolvePromise => { resolve = resolvePromise; });
    return { promise, resolve };
}

function makeRuntime(settings, lookup) {
    const stub = () => undefined;
    const context = createContext({
        oai_settings: settings, nanoGptModelList: [], nanoGptTierGeneration: null, chat_completion_sources: { NANOGPT: 'nanogpt' },
        fetch: lookup, getRequestHeaders: () => ({}), AbortSignal,
        isNanoGptPayg, getNanoGptServiceTiers, createChatGenerationParameters,
        getChatReasoningRoute: stub, appendAutoAppendReasoningInstruction: messages => messages, power_user: {},
        name1: 'User', name2: 'Character', getGroupNames: () => [], shouldRequestReasoning: stub,
        resolveChatReasoningEffort, model_list: [], getVerbosity: stub, ToolManager: { canPerformToolCalls: () => false },
        REVERSE_PROXY_SUPPORTED_SOURCES: [], getGroupSpeakerStopStrings: stops => stops,
        getCustomStoppingStrings: () => [], substituteParams: value => value,
        secret_state: { nano: keys('A') }, SECRET_KEYS: { NANOGPT: 'nano' },
        nanoGptSamplerOwner: { id: null, generation: 0 }, modelSamplerMetadataBySource: new Map(),
        buildChatCompletionSamplerMetadata, queueMicrotask, updateChatCompletionSamplerControlVisibility: stub,
        main_api: 'openai', makerReasoningRouteEpoch: 0, getChatCompletionModel: () => model.id,
        cancelStatusCheck: stub, abortCustomCatalogueRefresh: stub, startStatusLoading: stub, abortStatusCheck: new AbortController(),
        setOnlineStatus: stub, updateFeatureSupportFlags: stub, resultCheckStatus: stub, t: strings => strings[0],
        saveModelList(records, source, owner) {
            context.saveSamplerRecords(records, source, owner);
            context.nanoGptModelList = records;
            context.nanoGptTierGeneration = null;
        },
    });
    for (const name of ['syncNanoGptSamplerOwner', 'saveSamplerRecords', 'getStatusOpen', 'getChatCompletionSamplerMetadata',
        'getNanoGptServiceTier', 'getReasoningEffort', 'createGenerationParameters']) runInContext(declaration(name), context);
    return context;
}

const model = { id: 'fixture', subscription: { included: true }, supported_service_tiers: ['priority'] };

describe('NanoGPT service tier during a cold model lookup', () => {
    test.each([
        ['nothing changes', { nanogpt_payg_override: true }, () => {}, true, 'priority'],
        ['the pay-as-you-go override is switched off', { nanogpt_payg_override: true }, live => { live.nanogpt_payg_override = false; }, true, 'priority'],
        ['the pay-as-you-go override is switched on', { nanogpt_payg_override: false }, live => { live.nanogpt_payg_override = true; }, false, undefined],
        ['a provider is allowed', { nanogpt_payg_override: false, nanogpt_allowed_providers: [] }, live => { live.nanogpt_allowed_providers.push('A'); }, false, undefined],
        ['the tier is cleared', { nanogpt_payg_override: true }, live => { live.nanogpt_service_tier = ''; }, true, 'priority'],
    ])('sends the billing choice and tier from when the request started when %s', async (_label, start, change, payg, tier) => {
        const settings = { chat_completion_source: 'nanogpt', nanogpt_service_tier: 'priority', ...start };
        const entered = deferred();
        const gate = deferred();
        const lookup = jest.fn(async () => {
            entered.resolve();
            await gate.promise;
            return { ok: true, json: async () => ({ data: [model] }) };
        });
        const context = makeRuntime(settings, lookup);
        const pending = context.createGenerationParameters(settings, 'fixture', 'normal', [{ role: 'user', content: 'Hello' }]);
        await entered.promise;
        change(settings);
        gate.resolve();
        const { generate_data: data } = await pending;
        expect(lookup).toHaveBeenCalledTimes(1);
        expect(data.nanogpt_payg_override).toBe(payg);
        expect(data.service_tier).toBe(tier);
    });
});

function keys(active) {
    return ['A', 'B'].map(id => ({ id, active: id === active }));
}

function status(...supported_parameters) {
    return { ok: true, json: async () => ({ data: [{ ...model,
        sampling_parameters: { scope: 'automatic_routes', status: 'declared', supported_parameters },
    }] }) };
}

const sampling = { chat_completion_source: 'nanogpt', nanogpt_service_tier: 'priority', nanogpt_payg_override: true,
    temp_openai: 0.7, top_p_openai: 0.9, top_k_openai: 35 };

test('a cold tier lookup keeps its starting controls and cannot replace a later accepted key’s sampler catalogue', async () => {
    const gate = deferred();
    const lookup = jest.fn().mockReturnValueOnce(gate.promise).mockResolvedValueOnce(status('top_k'));
    const context = makeRuntime({ ...sampling }, lookup);
    const request = () => context.createGenerationParameters(context.oai_settings, model.id, 'normal', []);
    const pending = request();
    expect(lookup).toHaveBeenCalledTimes(1);
    context.secret_state.nano = keys('B');
    await context.getStatusOpen();
    gate.resolve(status('temperature'));
    const { generate_data: first } = await pending;
    expect(first).toMatchObject({ temperature: 0.7, top_p: 0.9, nanogpt_payg_override: true, service_tier: 'priority' });
    expect(first).not.toHaveProperty('top_k');
    expect(first).not.toHaveProperty('model_sampler_metadata');
    const { generate_data: next } = await request();
    expect(next).toMatchObject({ top_k: 35, nanogpt_payg_override: true, service_tier: 'priority' });
    expect(next).not.toHaveProperty('temperature');
    expect(next).not.toHaveProperty('top_p');
    expect(lookup).toHaveBeenCalledTimes(2);
});

test('late status cannot replace the current sampler record, even after rotating back to the original key', async () => {
    const gate = deferred();
    const lookup = jest.fn().mockReturnValueOnce(gate.promise).mockResolvedValueOnce(status('top_k'));
    const context = makeRuntime({ ...sampling }, lookup);
    // Leave both abort signals live to test account ownership independently of cancellation.
    const late = context.getStatusOpen();
    context.secret_state.nano = keys('B');
    await context.getStatusOpen();
    context.secret_state.nano = keys('A');
    expect(context.getChatCompletionSamplerMetadata(sampling, model.id)).toBeNull();
    gate.resolve(status('temperature'));
    await late;
    expect(context.getChatCompletionSamplerMetadata(sampling, model.id)).toBeNull();
    expect(lookup).toHaveBeenCalledTimes(2);
});

test('a profile only uses accepted NanoGPT sampler settings for the same key', async () => {
    const lookup = jest.fn().mockResolvedValueOnce(status('top_k'));
    const context = makeRuntime({ ...sampling }, lookup);
    await context.getStatusOpen();
    const profile = secret_id => buildChatPresetPayload(context.oai_settings, { nanogpt_service_tier: 'priority' }, {},
        { secret_id, messages: [], model: model.id }, context.createGenerationParameters);
    const alternate = await profile('B');
    expect(alternate).toMatchObject({ secret_id: 'B', temperature: 0.7, top_p: 0.9, service_tier: 'priority' });
    expect(alternate).not.toHaveProperty('top_k');
    expect(alternate).not.toHaveProperty('model_sampler_metadata');
    const same = await profile('A');
    expect(same).toMatchObject({ secret_id: 'A', top_k: 35, service_tier: 'priority' });
    expect(same).not.toHaveProperty('temperature');
    expect(same).not.toHaveProperty('top_p');
    context.secret_state.nano = [];
    expect(context.getChatCompletionSamplerMetadata(sampling, model.id)).toBeNull();
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(context.oai_settings).toEqual(sampling);
});

test('a cold tier catalogue supplies only reasoning efforts to the next same-key request', async () => {
    const record = { ...model, reasoning_efforts: ['high'], open_weights: true, supported_parameters: ['top_k'],
        sampling_parameters: { scope: 'automatic_routes', status: 'declared', supported_parameters: ['top_k'] } };
    const lookup = jest.fn().mockResolvedValue({ ok: true, json: async () => ({ data: [record] }) });
    const context = makeRuntime({ ...sampling, reasoning_effort: 'none' }, lookup);
    const request = settings => context.createGenerationParameters(settings, model.id, 'normal', []);
    const { generate_data: first } = await request(context.oai_settings);
    expect(first).toMatchObject({ reasoning_effort: 'none', temperature: 0.7, top_p: 0.9, service_tier: 'priority' });
    expect(first).not.toHaveProperty('model_sampler_metadata');
    const { generate_data: next } = await request(context.oai_settings);
    expect(next.reasoning_effort).toBeUndefined();
    expect(next).toMatchObject({ temperature: 0.7, top_p: 0.9, service_tier: 'priority' });
    expect(next).not.toHaveProperty('top_k');
    expect(next.model_sampler_metadata).toEqual({ source: 'nanogpt', model: model.id, reasoning_efforts: ['high'] });
    expect(context.getChatCompletionSamplerMetadata(context.oai_settings, 'different')).toBeNull();
    const { generate_data: other } = await request({ ...context.oai_settings, secret_id: 'B' });
    expect(other.reasoning_effort).toBe('none');
    expect(other).not.toHaveProperty('model_sampler_metadata');
    context.secret_state.nano = keys('B');
    const { generate_data: rotated } = await request(context.oai_settings);
    expect(rotated.reasoning_effort).toBe('none');
    expect(rotated).not.toHaveProperty('model_sampler_metadata');
    expect(lookup).toHaveBeenCalledTimes(1);
});

test('a late tier response cannot supply reasoning after a key change or a rotation back', async () => {
    const gate = deferred();
    const lookup = jest.fn().mockReturnValueOnce(gate.promise)
        .mockResolvedValueOnce({ ok: true, json: async () => ({ data: [{ id: 'other' }] }) });
    const context = makeRuntime({ ...sampling, reasoning_effort: 'none' }, lookup);
    const request = () => context.createGenerationParameters(context.oai_settings, model.id, 'normal', []);
    const pending = request();
    context.secret_state.nano = keys('B');
    await context.getStatusOpen();
    gate.resolve({ ok: true, json: async () => ({ data: [{ ...model, reasoning_efforts: ['high'] }] }) });
    await pending;
    const { generate_data: other } = await request();
    expect(other.reasoning_effort).toBe('none');
    expect(other).not.toHaveProperty('model_sampler_metadata');
    context.secret_state.nano = keys('A');
    const { generate_data: rotated } = await request();
    expect(rotated.reasoning_effort).toBe('none');
    expect(rotated).not.toHaveProperty('model_sampler_metadata');
    expect(lookup).toHaveBeenCalledTimes(2);
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { buildChatPresetPayload } from '../public/scripts/chat-preset-request.js';
import { createChatGenerationParameters } from '../public/scripts/chat-provider-parameters.js';

test('profile preset requests preserve resolved controls and isolate active settings', async () => {
    const active = { chat_completion_source: 'openai', temp_openai: 1, openai_max_tokens: 8000,
        show_thoughts: true, auto_append_reasoning_tags: true, nanogpt_service_tier: 'priority', custom_url: 'https://saved.invalid' };
    const before = structuredClone(active);
    const preset = { temperature: 0.8, openai_max_tokens: 4000, nanogpt_allowed_providers: ['one'], nanogpt_ignored_providers: ['two'] };
    const overrides = { model: 'gpt-5.4', chat_completion_source: 'custom', max_tokens: 120, temperature: 0,
        include_reasoning: 'false', enable_web_search: 'off', request_images: '1', reasoning_effort: 'none',
        __connectionProfileRequestFields: ['include_reasoning', 'reasoning_effort'], modelOverride: 'hidden' };
    let captured;
    const result = await buildChatPresetPayload(active, preset, {}, overrides, async (settings, model, type) => {
        captured = settings;
        assert.equal(model, 'gpt-5.4');
        assert.equal(type, 'quiet');
        return { generate_data: { max_completion_tokens: settings.openai_max_tokens, temperature: settings.temp_openai,
            include_reasoning: false, reasoning_effort: undefined } };
    });
    assert.equal(captured.custom_url, active.custom_url);
    assert.equal(captured.auto_append_reasoning_tags, false);
    assert.equal(captured.nanogpt_service_tier, '');
    assert.deepEqual(captured.nanogpt_allowed_providers, ['one']);
    assert.deepEqual(captured.nanogpt_ignored_providers, ['two']);
    assert.equal(result.max_completion_tokens, 120);
    assert.equal(result.max_tokens, undefined);
    assert.equal(result.temperature, 0);
    assert.equal(result.include_reasoning, false);
    assert.equal(result.enable_web_search, false);
    assert.equal(result.request_images, true);
    assert.equal(result.reasoning_effort, undefined);
    assert.equal(result.__connectionProfileRequestFields, undefined);
    assert.equal(result.modelOverride, undefined);
    assert.deepEqual(active, before);
    assert.equal(overrides.include_reasoning, 'false');
    assert.equal(preset.temperature, 0.8);
});

test('future Google preset preserves the existing image flag coercion and deliberate effort', async () => {
    const active = { chat_completion_source: 'makersuite', google_model: 'gemini-4-flash', reasoning_effort: 'none', request_images: false };
    const original = structuredClone(active);
    for (const [input, expected] of [['false', false], ['true', true], ['', false]]) {
        let captured;
        const result = await buildChatPresetPayload(active, {}, {}, { request_images: input, reasoning_effort: 'min' }, async settings => {
            captured = structuredClone(settings);
            return { generate_data: { model: 'gemini-4-flash', request_images: settings.request_images, reasoning_effort: settings.reasoning_effort } };
        });
        assert.equal(result.request_images, expected);
        assert.equal(result.reasoning_effort, 'min');
        assert.equal(captured.google_model, 'gemini-4-flash');
    }
    assert.deepEqual(active, original);
});

test('NanoGPT profile resolves key, route and metadata before filtering and checks late overrides again', async () => {
    const model = 'vendor/test';
    const active = {
        chat_completion_source: 'nanogpt', secret_id: 'A', temp_openai: 1.2, top_k_openai: 24, top_p_openai: 0.6,
        nanogpt_allowed_providers: ['other'], model_sampler_metadata: { source: 'nanogpt', model, supported_parameters: [] },
    };
    const preset = { nanogpt_allowed_providers: ['old'], nanogpt_ignored_providers: ['ignored'], temperature: 1.6, top_k: 25 };
    const metadata = { source: 'nanogpt', model, sampling_parameters: {
        scope: 'automatic_routes', status: 'declared', supported_parameters: [],
        providers: [
            { provider: 'pin', status: 'declared', supported_parameters: ['temperature', 'top_k'],
                constraints: { temperature: { maximum: 0.8 }, top_k: { maximum: 20 } } },
            { provider: 'other', status: 'declared', supported_parameters: ['top_p'] },
        ],
    } };
    const override = { model, messages: [], secret_id: 'B', model_sampler_metadata: metadata,
        nanogpt_allowed_providers: ['pin'], temperature: 1.5, top_p: 0.8, top_k: 99 };
    const before = structuredClone({ active, preset, override });
    const generate = async (settings, model, type, messages) => {
        assert.equal(settings.secret_id, 'B');
        assert.deepEqual(settings.nanogpt_allowed_providers, ['pin']);
        assert.deepEqual(settings.nanogpt_ignored_providers, ['ignored']);
        assert.deepEqual(settings.model_sampler_metadata, metadata);
        assert.equal(settings.temp_openai, 1.5);
        return createChatGenerationParameters(settings, model, type, messages, {
            appendReasoning: messages => messages, getSamplerMetadata: () => settings.model_sampler_metadata,
            getReasoningEffort: () => undefined, getIncludeReasoning: () => false, getVerbosity: () => undefined,
            canPerformToolCalls: () => false, getStoppingStrings: () => [], getGroupNames: () => [], getServiceTier: () => undefined,
        });
    };
    const result = await buildChatPresetPayload(active, preset, {}, override, generate);
    assert.equal(result.secret_id, 'B');
    assert.equal(result.temperature, 0.8);
    assert.equal(result.top_k, 20);
    assert.equal(Object.hasOwn(result, 'top_p'), false);
    assert.deepEqual(result.nanogpt_allowed_providers, ['pin']);
    assert.deepEqual(result.nanogpt_ignored_providers, ['ignored']);
    assert.deepEqual(result.model_sampler_metadata.sampling_parameters.providers, [metadata.sampling_parameters.providers[0]]);
    assert.deepEqual({ active, preset, override }, before);
});

test('alternate-key profile without metadata does not inherit the active key’s declaration', async () => {
    const active = { chat_completion_source: 'nanogpt', secret_id: 'A',
        model_sampler_metadata: { source: 'nanogpt', model: 'vendor/test', supported_parameters: ['top_k'] } };
    const result = await buildChatPresetPayload(active, {}, {}, {
        secret_id: 'B', model: 'vendor/test', top_p: 0, top_k: 30,
    }, async settings => {
        assert.equal(settings.secret_id, 'B');
        assert.equal(settings.model_sampler_metadata, undefined);
        return { generate_data: { temperature: 0.7 } };
    });
    assert.equal(result.top_p, 0);
    assert.equal(result.temperature, 0.7);
    assert.equal(Object.hasOwn(result, 'top_k'), false);
});

test('undefined provider list overrides neither erase a legacy pin nor clear saved restrictions', async () => {
    const active = { chat_completion_source: 'nanogpt' };
    const preset = { nanogpt_allowed_providers: ['saved'], nanogpt_ignored_providers: ['skip'] };
    const generate = async settings => ({ generate_data: { ...settings } });
    const absent = { nanogpt_allowed_providers: undefined, nanogpt_ignored_providers: undefined };
    const inherited = await buildChatPresetPayload(active, preset, absent, absent, generate);
    assert.deepEqual(inherited.nanogpt_allowed_providers, ['saved']);
    assert.deepEqual(inherited.nanogpt_ignored_providers, ['skip']);
    const legacy = await buildChatPresetPayload(active, preset, {}, { ...absent, nanogpt_provider: 'legacy' }, generate);
    assert.deepEqual(legacy.nanogpt_allowed_providers, ['legacy']);
    assert.deepEqual(legacy.nanogpt_ignored_providers, []);
    const auto = await buildChatPresetPayload(active, {}, {}, { nanogpt_allowed_providers: [], nanogpt_provider: 'legacy' }, generate);
    assert.deepEqual(auto.nanogpt_allowed_providers, []);
    assert.equal(auto.nanogpt_provider, '');
});

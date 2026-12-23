import { describe, expect, test } from '@jest/globals';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

import { createChatGenerationParameters } from '../public/scripts/chat-provider-parameters.js';
import { getNativeReasoningRoute } from '../public/scripts/chat-reasoning-capabilities.js';
import { REVERSE_PROXY_SUPPORTED_SOURCES, resolveChatReasoningEffort } from '../public/scripts/chat-request-controls.js';
import {
    applyClaudeModelParameterConstraints,
    applyGrokModelParameterConstraints,
    applyKimiK3ModelParameterConstraints,
    getChatCompletionSamplerCapabilities,
    isKimiK3Model,
    zaiSupportsReasoningEffort,
} from '../public/scripts/openai-model-capabilities.js';

const openAiSource = fs.readFileSync(fileURLToPath(new URL('../public/scripts/openai.js', import.meta.url)), 'utf8');
const providerSource = fs.readFileSync(fileURLToPath(new URL('../public/scripts/chat-provider-parameters.js', import.meta.url)), 'utf8');
const chatCompletionsSource = fs.readFileSync(fileURLToPath(new URL('../src/endpoints/backends/chat-completions.js', import.meta.url)), 'utf8');
const indexSource = fs.readFileSync(fileURLToPath(new URL('../public/index.html', import.meta.url)), 'utf8');
const powerUserSource = fs.readFileSync(fileURLToPath(new URL('../public/scripts/power-user.js', import.meta.url)), 'utf8');
const presetManagerSource = fs.readFileSync(fileURLToPath(new URL('../public/scripts/preset-manager.js', import.meta.url)), 'utf8');

describe('OpenAI-compatible Claude model capabilities', () => {
    test('removes unsupported parameters from provider-prefixed Claude 5 requests', () => {
        for (const model of ['anthropic/claude-sonnet-5', 'anthropic/claude-opus-5', 'anthropic/claude-opus-5.5', '[anthropic]claude-opus-5-5', 'vertex/claude-opus-5-5@20260601']) {
            const payload = {
                model,
                temperature: 0.8,
                top_p: 0.9,
                top_k: 40,
                frequency_penalty: 0.2,
                presence_penalty: 0.3,
                reasoning_effort: 'high',
                custom_reasoning_param_name: 'reasoning_effort',
            };

            applyClaudeModelParameterConstraints(payload);

            expect(payload).toEqual({ model });
        }
    });

    test('preserves native Claude 5 reasoning controls while removing sampling parameters', () => {
        for (const model of ['claude-sonnet-5', 'claude-opus-5']) {
            const payload = {
                model,
                temperature: 0.8,
                top_p: 0.9,
                top_k: 40,
                reasoning_effort: 'high',
                custom_reasoning_param_name: 'reasoning_effort',
            };

            applyClaudeModelParameterConstraints(payload, { preserveReasoning: true });

            expect(payload).toEqual({
                model,
                reasoning_effort: 'high',
                custom_reasoning_param_name: 'reasoning_effort',
            });
        }
    });

    test('the browser delegates to the shared generation parameter builder', () => {
        expect(openAiSource).toContain('return createChatGenerationParameters(');
    });

    test.each([
        { name: 'OpenRouter declared High', source: 'openrouter', reasoning: { supported_efforts: ['high'] }, preserves: true },
        { name: 'OpenRouter mandatory reasoning', source: 'openrouter', reasoning: { mandatory: true, supported_efforts: [] }, preserves: true },
        { name: 'undeclared OpenRouter model', source: 'openrouter', preserves: false },
        { name: 'direct OpenAI', source: 'openai', preserves: true },
        { name: 'proxied OpenAI', source: 'openai', proxy: 'https://proxy.example', preserves: false },
        { name: 'MakerSuite pending version', source: 'makersuite', preserves: true },
        { name: 'MakerSuite v1', source: 'makersuite', googleApiVersion: 'v1', preserves: false },
    ])('builds restricted Claude generation parameters for $name', async ({ source, reasoning, proxy, googleApiVersion, preserves }) => {
        const model = 'anthropic/claude-opus-5';
        const settings = { chat_completion_source: source, reasoning_effort: 'high', temp_openai: 0.8, reverse_proxy: proxy };
        const metadata = reasoning && { source, model, reasoning };
        const route = getNativeReasoningRoute(settings, { googleApiVersion });
        const { generate_data: payload } = await createChatGenerationParameters(settings, model, 'normal', [{ role: 'user', content: 'Hello' }], {
            appendReasoning: messages => messages, getGroupNames: () => [], getStoppingStrings: () => [],
            getIncludeReasoning: () => true, getVerbosity: () => undefined, canPerformToolCalls: () => false,
            getSamplerMetadata: () => metadata, getReasoningRoute: () => route,
            getReasoningEffort: supplied => resolveChatReasoningEffort(settings, model, undefined, supplied, route),
            reverseProxySources: REVERSE_PROXY_SUPPORTED_SOURCES, validateReverseProxy: () => {},
        });
        expect(payload.model).toBe(model);
        expect(payload).not.toHaveProperty('temperature');
        expect(Object.hasOwn(payload, 'reasoning_effort')).toBe(preserves);
        expect(payload.reasoning_effort).toBe(preserves ? 'high' : undefined);
    });
});

describe('Grok model capabilities', () => {
    test('removes penalty samplers from Grok reasoning model requests', () => {
        for (const model of ['grok-4.6', 'grok-4.5', 'grok-4-0709', 'grok-code-fast-1', 'grok-3-mini', 'x-ai/Grok-4.6', '[SP]grok-4.6', 'models: 【xai】 - grok-4.5']) {
            const payload = {
                model,
                temperature: 0.8,
                top_p: 0.9,
                frequency_penalty: 0.2,
                presence_penalty: 0.3,
                reasoning_effort: 'high',
            };

            applyGrokModelParameterConstraints(payload);

            expect(payload).toEqual({
                model,
                temperature: 0.8,
                top_p: 0.9,
                reasoning_effort: 'high',
            });
        }
    });

    test('leaves payloads for other models unchanged', () => {
        for (const model of ['grok-3', 'grok-2-vision', 'gpt-5.1', 'claude-sonnet-5', '[path/grok-4:fast]other-model', '', undefined]) {
            const payload = {
                model,
                frequency_penalty: 0.2,
                presence_penalty: 0.3,
            };

            applyGrokModelParameterConstraints(payload);

            expect(payload).toEqual({
                model,
                frequency_penalty: 0.2,
                presence_penalty: 0.3,
            });
        }
    });

    test('applies Grok constraints to LinkAPI requests only', () => {
        expect(chatCompletionsSource).toContain('applyGrokModelParameterConstraints, applyKimiK3ModelParameterConstraints, isKimiK3Model');
        expect(chatCompletionsSource).toContain('if (request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.LINKAPI) {\n            applyGrokModelParameterConstraints(requestBody);');
    });
});

describe('Kimi K3 model capabilities', () => {
    test('recognizes native and provider-prefixed K3 and K3.1 Pro model IDs', () => {
        for (const model of [
            'kimi-k3', 'KIMI-K3', 'moonshotai/kimi-k3', 'models:moonshotai/kimi-k3',
            'kimi-k3.1', 'moonshotai/kimi-k3.1', 'kimi-k3.1-pro', 'KIMI-K3.1-PRO', 'moonshotai/kimi-k3.1-pro', 'models:moonshotai/kimi-k3.1-pro-highspeed',
        ]) {
            expect(isKimiK3Model(model)).toBe(true);
        }
    });

    test('rejects unrelated model IDs', () => {
        for (const model of ['kimi-k2.5', 'moonshotai/kimi-k2', 'not-kimi-k3', 'kimi-k3.2-pro', 'not-kimi-k3.1-pro', '', undefined]) {
            expect(isKimiK3Model(model)).toBe(false);
        }
    });

    test.each([
        '[kimi]kimi-k3', '[kimi] kimi-k3', ' [KIMI]KIMI-K3 ',
        '[free][kimi]kimi-k3.1-pro', '[free] moonshotai/kimi-k3.1-pro-highspeed',
        'provider/[kimi]kimi-k3', 'models:[kimi]kimi-k3.1',
        '[kimi]/kimi-k3', '[kimi] / kimi-k3', '[kimi]-kimi-k3', '【kimi】kimi-k3', 'models:[kimi]kimi-k3',
    ])('recognizes bracket-labelled K3 model %s', model => {
        expect(isKimiK3Model(model)).toBe(true);
    });

    test.each([
        '[kimi]kimi-k2.5', '[kimi]not-kimi-k3', '[kimi]kimi-k30', '[kimi]kimi-k3.2-pro',
        '[kimi-k3]other-model', '[route/kimi-k3:fast]other-model', '[kimi-k3]',
    ])('does not mistake a label or unrelated model for K3: %s', model => {
        expect(isKimiK3Model(model)).toBe(false);
    });

    test('removes parameters fixed by the Kimi K3 and K3.1 Pro APIs', () => {
        for (const model of ['moonshotai/Kimi-K3', 'moonshotai/kimi-k3.1-pro']) {
            const payload = {
                model,
                temperature: 1,
                top_p: 0.95,
                frequency_penalty: 0,
                presence_penalty: 0,
                n: 3,
                max_tokens: 4096,
                reasoning_effort: 'max',
                thinking: { type: 'enabled' },
            };

            applyKimiK3ModelParameterConstraints(payload);

            expect(payload).toEqual({
                model,
                max_tokens: 4096,
                reasoning_effort: 'max',
            });
        }
    });

    test('leaves non-K3 payloads unchanged', () => {
        const payload = {
            model: 'kimi-k2.5',
            temperature: 0.7,
            n: 2,
        };

        applyKimiK3ModelParameterConstraints(payload);

        expect(payload).toEqual({
            model: 'kimi-k2.5',
            temperature: 0.7,
            n: 2,
        });
    });

    test('applies K3 constraints while building Custom, Moonshot, NanoGPT and OpenRouter generation parameters', () => {
        expect(providerSource).toContain('[\'custom\', \'moonshot\', \'nanogpt\', \'openrouter\'].includes(protocol) && isKimiK3Model(model)');
        expect(providerSource).toContain('applyKimiK3ModelParameterConstraints(data);');
        expect(providerSource).toContain('!kimi');
    });

    test('exposes a dedicated Partial Prefill control only for K3 models', () => {
        expect(indexSource).toMatch(/<div class="range-block" data-source="custom,moonshot,nanogpt,openrouter">[\s\S]*?id="openai_kimi_partial_prefill"/);
        expect(indexSource).toContain('for="openai_kimi_partial_prefill" class="range-block-title justifyLeft"');
        expect(openAiSource).toContain('.range-block:has(#openai_kimi_partial_prefill)');
        expect(openAiSource).toContain('const supportedSources = [chat_completion_sources.CUSTOM, chat_completion_sources.MOONSHOT, chat_completion_sources.NANOGPT, chat_completion_sources.OPENROUTER];');
        expect(openAiSource).toContain('return isSupportedSource && isKimiK3Model(getChatCompletionModel());');
        expect(openAiSource).toContain('.toggle(isKimiK3PartialPrefillActive())');
        expect(openAiSource.match(/updateKimiK3PrefillVisibility\(\);/g)).toHaveLength(3);

        // The K3 field replaced the chat completion mirror of Start Reply With, so only the
        // Advanced Formatting input carries the class that keeps the global value in sync.
        expect(indexSource.match(/class="start-reply-with-input [^"]*"/g)).toHaveLength(1);
        expect(indexSource).toContain('id="start_reply_with"');
        expect(powerUserSource).toMatch(/\$\('\.start-reply-with-input'\)\.on\('input', function \(\) \{/);
        expect(presetManagerSource).toMatch(/\$\('\.start-reply-with-input'\)\.val\(power_user\.user_prompt_bias\);/);
    });
});

test.each([
    ['[anthropic]claude-opus-5-5', 'claude-opus-5-5'], ['anthropic:claude-opus-5-5', 'claude-opus-5-5'],
    ['[kimi]kimi-k3', 'kimi-k3'], ['[kimi] / kimi-k3', 'kimi-k3'], ['models:[kimi]kimi-k3', 'kimi-k3'],
    ['smol-openai/gpt-5.4', 'gpt-5.4'], ['[openai]/gpt-5.4', 'gpt-5.4'], ['openai:gpt-5.4', 'gpt-5.4'],
    ['[openai]/gpt-6-astra', 'gpt-6-astra'], ['smol-openai/gpt-6-astra', 'gpt-6-astra'], ['[openai]o3', 'o3'],
    ['[free]gpt-6.1-sol', 'gpt-6.1-sol'], ['[route/kimi-k3:fast]other-model', 'other-model'],
    ['[route/claude-opus-5-5:fast]other-model', 'other-model'], ['[o3]gpt-4o', 'gpt-4o'],
])('gives Custom model %s the sampler controls of %s', (model, unwrapped) => {
    const capabilities = id => getChatCompletionSamplerCapabilities({ source: 'custom', model: id });
    expect(capabilities(model).supported).toEqual(capabilities(unwrapped).supported);
});

test.each(['[zai]glm-5.2', 'models:【zai】-glm-5.3', '[zai] / glm-5.2'])('matches Z.AI reasoning for %s', model => {
    expect(zaiSupportsReasoningEffort(model)).toBe(true);
    expect(zaiSupportsReasoningEffort('[route/glm-5.2:fast]glm-5.1')).toBe(false);
});

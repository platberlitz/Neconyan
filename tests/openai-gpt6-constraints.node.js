import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { CHAT_COMPLETION_SOURCES } from '../src/constants.js';
import {
    applyOpenAiGpt6RequestConstraints,
    getOpenAiGpt6ConstraintPlan,
} from '../src/endpoints/backends/openai-gpt6-constraints.js';

const SAMPLER_KEYS = [
    'temperature',
    'top_p',
    'frequency_penalty',
    'presence_penalty',
    'logit_bias',
    'stop',
    'logprobs',
    'top_logprobs',
];

function createNoisyPayload(overrides = {}) {
    return {
        chat_completion_source: CHAT_COMPLETION_SOURCES.OPENAI,
        model: 'gpt-6-astra',
        max_tokens: 32,
        max_completion_tokens: 64,
        temperature: 0.7,
        top_p: 0.9,
        frequency_penalty: 0.2,
        presence_penalty: 0.3,
        logit_bias: { 42: 1 },
        stop: ['STOP'],
        logprobs: 5,
        top_logprobs: 5,
        seed: 7,
        tools: [{ type: 'function', function: { name: 'test', parameters: { type: 'object', properties: {} } } }],
        tool_choice: 'auto',
        ...overrides,
    };
}

describe('openai-gpt6-constraints', () => {
    it('classifies and strips always-reasoning GPT-6 models unconditionally', () => {
        const models = [
            'gpt-6-astra',
            'gpt-6-astra-2026-09-03',
            'GPT-6-Astra',
            ' gpt-6-astra ',
            'gpt-6.1-sol',
            'gpt-6.1-sol-2026-10-15',
            'gpt-6.2-astra',
            'gpt-6.2-astra-2026-11-23',
            'openai/gpt-6.2-astra',
            'gpt-6.2-sol',
            'gpt-6.2-sol-20261123',
        ];

        for (const model of models) {
            for (const effort of [undefined, 'none', 'medium', 'high']) {
                assert.deepEqual(
                    getOpenAiGpt6ConstraintPlan(model, effort),
                    { convertMaxTokens: true, stripSamplers: true, stripChatTools: true },
                    `${model} (${String(effort)}) plan`,
                );

                const chatPayload = createNoisyPayload({
                    chat_completion_source: CHAT_COMPLETION_SOURCES.OPENAI,
                    model,
                    ...(effort !== undefined ? { reasoning_effort: effort } : {}),
                });
                applyOpenAiGpt6RequestConstraints(chatPayload);

                assert.equal(chatPayload.max_completion_tokens, 32);
                assert.equal('max_tokens' in chatPayload, false);
                assert.equal(chatPayload.seed, 7);
                for (const key of SAMPLER_KEYS) {
                    assert.equal(key in chatPayload, false, `${model} OPENAI should delete ${key}`);
                }
                assert.equal('tools' in chatPayload, false);
                assert.equal('tool_choice' in chatPayload, false);

                const responsesPayload = createNoisyPayload({
                    chat_completion_source: CHAT_COMPLETION_SOURCES.OPENAI_RESPONSES,
                    model,
                    ...(effort !== undefined ? { reasoning_effort: effort } : {}),
                });
                applyOpenAiGpt6RequestConstraints(responsesPayload);

                assert.equal(responsesPayload.max_completion_tokens, 32);
                assert.equal('max_tokens' in responsesPayload, false);
                assert.equal(responsesPayload.seed, 7);
                for (const key of SAMPLER_KEYS) {
                    assert.equal(key in responsesPayload, false, `${model} OPENAI_RESPONSES should delete ${key}`);
                }
                assert.ok(Array.isArray(responsesPayload.tools));
                assert.equal(responsesPayload.tool_choice, 'auto');
            }
        }
    });

    it('preserves max_completion_tokens precedence and omits absent token limits', () => {
        const onlyCompletion = applyOpenAiGpt6RequestConstraints({
            chat_completion_source: CHAT_COMPLETION_SOURCES.OPENAI,
            model: 'gpt-6.2-astra',
            max_completion_tokens: 128,
        });
        assert.equal(onlyCompletion.max_completion_tokens, 128);
        assert.equal('max_tokens' in onlyCompletion, false);

        const neitherLimit = applyOpenAiGpt6RequestConstraints({
            chat_completion_source: CHAT_COMPLETION_SOURCES.OPENAI,
            model: 'gpt-6.1-sol',
        });
        assert.equal('max_tokens' in neitherLimit, false);
        assert.equal('max_completion_tokens' in neitherLimit, false);
    });

    it('gates samplers and CC tools by reasoning_effort on future gpt-6.2-* variants', () => {
        const models = [
            'gpt-6.2-luna',
            'gpt-6.2-terra',
            'gpt-6.2',
            'gpt-6.2-luna-2026-12-01',
        ];

        for (const model of models) {
            for (const effort of [undefined, 'minimal', 'medium', 'high']) {
                assert.deepEqual(
                    getOpenAiGpt6ConstraintPlan(model, effort),
                    { convertMaxTokens: true, stripSamplers: true, stripChatTools: true },
                    `${model} (${String(effort)})`,
                );

                const payload = createNoisyPayload({
                    chat_completion_source: CHAT_COMPLETION_SOURCES.OPENAI,
                    model,
                    ...(effort !== undefined ? { reasoning_effort: effort } : {}),
                });
                applyOpenAiGpt6RequestConstraints(payload);

                assert.equal(payload.max_completion_tokens, 32);
                assert.equal('max_tokens' in payload, false);
                for (const key of SAMPLER_KEYS) {
                    assert.equal(key in payload, false);
                }
                assert.equal('tools' in payload, false);
                assert.equal('tool_choice' in payload, false);
            }

            assert.deepEqual(
                getOpenAiGpt6ConstraintPlan(model, 'none'),
                { convertMaxTokens: true, stripSamplers: false, stripChatTools: false },
                `${model} (none)`,
            );

            const nonePayload = createNoisyPayload({
                chat_completion_source: CHAT_COMPLETION_SOURCES.OPENAI,
                model,
                reasoning_effort: 'none',
            });
            applyOpenAiGpt6RequestConstraints(nonePayload);

            assert.equal(nonePayload.max_completion_tokens, 32);
            assert.equal('max_tokens' in nonePayload, false);
            assert.equal(nonePayload.temperature, 0.7);
            assert.equal(nonePayload.top_p, 0.9);
            assert.equal(nonePayload.seed, 7);
            assert.ok(Array.isArray(nonePayload.tools));
            assert.equal(nonePayload.tool_choice, 'auto');
        }
    });

    it('handles hybrid GPT-6 models and Terra CC tool restrictions', () => {
        const hybrids = [
            { model: 'gpt-6-sol', stripToolsAtNone: false },
            { model: 'gpt-6-sol-2026-09-03', stripToolsAtNone: false },
            { model: 'gpt-6-luna', stripToolsAtNone: false },
            { model: 'gpt-6-luna-20260903', stripToolsAtNone: false },
            { model: 'gpt-6.1-terra', stripToolsAtNone: true },
            { model: 'gpt-6.1-terra-2026-10-15', stripToolsAtNone: true },
        ];

        for (const { model, stripToolsAtNone } of hybrids) {
            for (const activeEffort of [undefined, 'medium', 'high']) {
                assert.deepEqual(
                    getOpenAiGpt6ConstraintPlan(model, activeEffort),
                    { convertMaxTokens: true, stripSamplers: true, stripChatTools: true },
                );

                const activePayload = createNoisyPayload({
                    chat_completion_source: CHAT_COMPLETION_SOURCES.OPENAI,
                    model,
                    ...(activeEffort !== undefined ? { reasoning_effort: activeEffort } : {}),
                });
                applyOpenAiGpt6RequestConstraints(activePayload);

                assert.equal(activePayload.max_completion_tokens, 32);
                assert.equal('max_tokens' in activePayload, false);
                for (const key of SAMPLER_KEYS) {
                    assert.equal(key in activePayload, false);
                }
                assert.equal('tools' in activePayload, false);
                assert.equal('tool_choice' in activePayload, false);
            }

            for (const noneEffort of ['none', ' NONE ']) {
                assert.deepEqual(
                    getOpenAiGpt6ConstraintPlan(model, noneEffort),
                    { convertMaxTokens: true, stripSamplers: false, stripChatTools: stripToolsAtNone },
                );

                const chatNonePayload = createNoisyPayload({
                    chat_completion_source: CHAT_COMPLETION_SOURCES.OPENAI,
                    model,
                    reasoning_effort: noneEffort,
                });
                applyOpenAiGpt6RequestConstraints(chatNonePayload);

                assert.equal(chatNonePayload.max_completion_tokens, 32);
                assert.equal('max_tokens' in chatNonePayload, false);
                for (const key of SAMPLER_KEYS) {
                    assert.equal(key in chatNonePayload, true, `${model} should keep ${key} at none`);
                }
                assert.equal('tools' in chatNonePayload, !stripToolsAtNone);
                assert.equal('tool_choice' in chatNonePayload, !stripToolsAtNone);

                const responsesNonePayload = createNoisyPayload({
                    chat_completion_source: CHAT_COMPLETION_SOURCES.OPENAI_RESPONSES,
                    model,
                    reasoning_effort: noneEffort,
                });
                applyOpenAiGpt6RequestConstraints(responsesNonePayload);
                assert.ok(Array.isArray(responsesNonePayload.tools));
                assert.equal(responsesNonePayload.tool_choice, 'auto');
            }
        }
    });

    it('leaves non-matching models and non-OpenAI sources untouched', () => {
        const nonMatchingModels = [
            'gpt-5.4',
            'gpt-5.6-sol',
            'gpt-4o',
            'gpt-6.20',
            'gpt-60-astra',
            'not-gpt-6-astra',
            'gpt-6-luna-decisions',
            '[gpt-6-astra]gpt-4o',
            '[gpt-6.2-sol]gpt-4o',
            'gpt-6-sol:online',
            'gpt-6.2-astra:free',
            '',
            undefined,
        ];

        for (const model of nonMatchingModels) {
            assert.deepEqual(
                getOpenAiGpt6ConstraintPlan(model, 'high'),
                { convertMaxTokens: false, stripSamplers: false, stripChatTools: false },
                `expected no plan for ${String(model)}`,
            );

            const payload = createNoisyPayload({ model });
            const snapshot = structuredClone(payload);
            applyOpenAiGpt6RequestConstraints(payload);
            assert.deepEqual(payload, snapshot);
        }

        const nonOpenAiSources = [
            CHAT_COMPLETION_SOURCES.OPENROUTER,
            CHAT_COMPLETION_SOURCES.NANOGPT,
            CHAT_COMPLETION_SOURCES.AZURE_OPENAI,
            CHAT_COMPLETION_SOURCES.LINKAPI,
        ];

        for (const source of nonOpenAiSources) {
            const payload = createNoisyPayload({
                chat_completion_source: source,
                model: 'gpt-6.2-astra',
            });
            const snapshot = structuredClone(payload);
            applyOpenAiGpt6RequestConstraints(payload);
            assert.deepEqual(payload, snapshot);
        }

        assert.equal(applyOpenAiGpt6RequestConstraints(null), null);
        assert.equal(applyOpenAiGpt6RequestConstraints(undefined), undefined);
    });

    it('removes only word bias, stop strings and token probabilities on Custom', () => {
        const payload = createNoisyPayload({ chat_completion_source: CHAT_COMPLETION_SOURCES.CUSTOM, model: 'gpt-6.2-astra' });
        const expected = structuredClone(payload);
        for (const key of ['logit_bias', 'stop', 'logprobs', 'top_logprobs']) delete expected[key];
        assert.notDeepEqual(payload, expected);
        applyOpenAiGpt6RequestConstraints(payload);
        assert.deepEqual(payload, expected);
    });
});

import { describe, expect, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import {
    BACKGROUND_REASONING_EFFORT_POLICY,
    CAPABILITY_EFFORT_ORDER,
    CAPABILITY_RECORD_KEY,
    capabilityRecordFromEntry,
    describeCapabilitySource,
    listReportsCapabilities,
    mergeCapabilityRecords,
    nearestSupportedEffort,
    normaliseReportedEfforts,
    normaliseReportedParameters,
    readLiteLlmModelGroupInfo,
    readLiteLlmModelInfo,
    readLlamaCppProps,
    readModelListEntry,
    readOllamaShow,
    resolveBackgroundReasoningEffort,
} from '../public/scripts/model-capability-discovery.js';
import { REASONING_CONTROL_VALUES } from '../public/scripts/chat-reasoning-capabilities.js';

const opus = {
    id: 'anthropic/claude-opus-5.6',
    supported_parameters: ['max_tokens', 'reasoning', 'reasoning_effort', 'temperature', 'top_p', 'top_k', 'stop'],
    reasoning: { mandatory: true, supported_efforts: ['max', 'xhigh', 'high', 'medium', 'low'], default_effort: 'medium' },
};
const minimalNone = { id: 'a/minimal-none', supported_parameters: ['reasoning', 'reasoning_effort', 'temperature'], reasoning: { mandatory: false, supported_efforts: ['high', 'medium', 'low', 'minimal', 'none'] } };
const noList = { id: 'a/no-list', supported_parameters: ['reasoning', 'temperature'], reasoning: { mandatory: false } };
const noReasoning = { id: 'a/no-reasoning', supported_parameters: ['temperature', 'top_p'] };
const nanoOne = { id: 'n/one', supported_parameters: ['temperature', 'top_p', 'top_k', 'min_p', 'reasoning_effort'], reasoning_efforts: ['low', 'medium', 'high', 'xhigh', 'max'], capabilities: { reasoning: true } };
const nanoEmpty = { id: 'n/empty', supported_parameters: [], reasoning_efforts: null, capabilities: { reasoning: false } };
const plain = { id: 'some-model', object: 'model', created: 0, owned_by: 'x' };

describe('model capability discovery module', () => {
    test('has no imports, so the browser, server and extensions can all load it', () => {
        const source = readFileSync(new URL('../public/scripts/model-capability-discovery.js', import.meta.url), 'utf8');
        expect(source).not.toMatch(/^\s*import\s/m);
        expect(source).not.toMatch(/\bimport\(/);
    });

    test('uses the same effort vocabulary as the Reasoning Effort menu', () => {
        expect([...CAPABILITY_EFFORT_ORDER]).toEqual([...REASONING_CONTROL_VALUES]);
    });
});

describe('normaliseReportedEfforts', () => {
    test('lower-cases, maps minimal to min, removes duplicates and sorts', () => {
        expect(normaliseReportedEfforts(['HIGH', 'minimal', 'low', 'high', 'none'])).toEqual({ efforts: ['none', 'min', 'low', 'high'], unrecognised: [], mandatory: null });
    });

    test('keeps unknown names apart', () => {
        expect(normaliseReportedEfforts(['low', 'turbo'])).toEqual({ efforts: ['low'], unrecognised: ['turbo'], mandatory: null });
        expect(normaliseReportedEfforts(['turbo']).efforts).toBeNull();
    });

    test('reads Ollama booleans', () => {
        expect(normaliseReportedEfforts([false])).toEqual({ efforts: [], unrecognised: [], mandatory: null });
        expect(normaliseReportedEfforts([true])).toEqual({ efforts: null, unrecognised: [], mandatory: true });
        expect(normaliseReportedEfforts([true, false])).toEqual({ efforts: null, unrecognised: [], mandatory: null });
    });

    test('treats anything that is not a list as not reported', () => {
        for (const value of [null, undefined, 'low', {}, []]) expect(normaliseReportedEfforts(value).efforts).toBeNull();
    });
});

describe('normaliseReportedParameters', () => {
    test('never returns an empty list', () => {
        expect(normaliseReportedParameters([])).toBeNull();
        expect(normaliseReportedParameters(null)).toBeNull();
        expect(normaliseReportedParameters(['', 3])).toBeNull();
        expect(normaliseReportedParameters(['Top_K', 'top_k', ' temperature '])).toEqual(['top_k', 'temperature']);
    });
});

describe('model list readers', () => {
    test('reads the OpenRouter shape', () => {
        const partial = readModelListEntry(opus, { listReportsReasoning: true });
        expect(partial.reasoning).toEqual({ efforts: ['low', 'medium', 'high', 'xhigh', 'max'], mandatory: true, defaultEffort: 'medium', unrecognised: [] });
        expect(partial.samplers.parameters).toContain('top_k');
        expect(readModelListEntry(minimalNone, { listReportsReasoning: true }).reasoning.efforts).toEqual(['none', 'min', 'low', 'medium', 'high']);
    });

    test('reads a missing level list as not reported, never as none', () => {
        const partial = readModelListEntry(noList, { listReportsReasoning: true });
        expect(partial.reasoning.efforts).toBeNull();
        expect(partial.reasoning.mandatory).toBe(false);
    });

    test('says no effort setting only when the list as a whole reports reasoning', () => {
        expect(readModelListEntry(noReasoning, { listReportsReasoning: true }).reasoning.efforts).toEqual([]);
        expect(readModelListEntry(noReasoning, { listReportsReasoning: false }).reasoning.efforts).toBeNull();
    });

    test('reads the NanoGPT detailed shape', () => {
        const one = readModelListEntry(nanoOne);
        expect(one.reasoning.efforts).toEqual(['low', 'medium', 'high', 'xhigh', 'max']);
        expect(one.samplers.parameters).toEqual(['temperature', 'top_p', 'top_k', 'min_p', 'reasoning_effort']);
        const empty = readModelListEntry(nanoEmpty);
        expect(empty.samplers.parameters).toBeNull();
        expect(empty.reasoning.efforts).toEqual([]);
    });

    test('reads nothing from a plain OpenAI entry', () => {
        expect(listReportsCapabilities([plain])).toEqual({ samplers: false, reasoning: false });
        const record = mergeCapabilityRecords(plain.id, [readModelListEntry(plain)], 1);
        expect(record.reasoning).toEqual({ efforts: null, mandatory: null, defaultEffort: null, unrecognised: [], source: null });
        expect(record.samplers).toEqual({ parameters: null, source: null });
        expect(describeCapabilitySource(record)).toEqual({ reasoning: 'not-reported', samplers: 'not-reported' });
    });

    test('notices capability fields in a list', () => {
        expect(listReportsCapabilities([opus, noReasoning])).toEqual({ samplers: true, reasoning: true });
        expect(listReportsCapabilities([nanoEmpty])).toEqual({ samplers: false, reasoning: true });
    });
});

describe('extra endpoint readers', () => {
    test('LiteLLM model info', () => {
        const map = readLiteLlmModelInfo({ data: [
            { model_name: 'my-gpt', litellm_params: { model: 'openai/gpt-5.1' }, model_info: { supported_openai_params: ['temperature', 'max_tokens', 'top_p', 'frequency_penalty', 'presence_penalty'], supports_reasoning: true } },
            { model_name: 'my-plain', model_info: { supports_reasoning: false } },
        ] });
        expect(map.get('my-gpt').samplers.parameters).toEqual(['temperature', 'max_tokens', 'top_p', 'frequency_penalty', 'presence_penalty']);
        expect(map.get('my-gpt').reasoning.efforts).toBeNull();
        expect(map.get('my-plain').reasoning.efforts).toEqual([]);
    });

    test('LiteLLM group info never turns false into no levels', () => {
        const map = readLiteLlmModelGroupInfo({ data: [
            { model_group: 'my-gpt', supported_reasoning_efforts: ['low', 'medium', 'high'], supports_reasoning: true },
            { model_group: 'my-other', supported_reasoning_efforts: null, supports_reasoning: false },
            { model_name: 'by-name', supported_reasoning_efforts: ['high'] },
        ] });
        expect(map.get('my-gpt').reasoning.efforts).toEqual(['low', 'medium', 'high']);
        expect(map.get('my-other').reasoning.efforts).toBeNull();
        expect(map.get('by-name').reasoning.efforts).toEqual(['high']);
    });

    test('llama.cpp props report levels, not samplers', () => {
        const partial = readLlamaCppProps({ chat_template_caps: { reasoning_effort_levels: ['low', 'medium', 'high'], reasoning_effort_rejected: ['xhigh'] },
            default_generation_settings: { params: { samplers: ['dry', 'top_k', 'typ_p', 'top_p', 'min_p', 'xtc', 'temperature'] } } });
        expect(partial.reasoning.efforts).toEqual(['low', 'medium', 'high']);
        expect(partial.samplers.parameters).toBeNull();
    });

    test('Ollama show', () => {
        expect(readOllamaShow({ capabilities: ['completion', 'thinking'], thinking: { values: ['low', 'medium', 'high'], default: 'medium' } }).reasoning)
            .toEqual({ efforts: ['low', 'medium', 'high'], mandatory: null, defaultEffort: 'medium', unrecognised: [] });
        expect(readOllamaShow({ capabilities: ['completion'], thinking: { values: [false] } }).reasoning.efforts).toEqual([]);
        expect(readOllamaShow({ capabilities: ['completion', 'thinking'], thinking: { values: [true, false] } }).reasoning.efforts).toBeNull();
        expect(readOllamaShow({ capabilities: ['completion'] }).reasoning.efforts).toBeNull();
    });
});

describe('records', () => {
    test('merge keeps the first reported value of each fact, in trust order', () => {
        const fromList = readModelListEntry(plain);
        const fromInfo = readLiteLlmModelInfo({ data: [{ model_name: 'm', model_info: { supported_openai_params: ['temperature', 'top_k'] } }] }).get('m');
        const fromGroup = readLiteLlmModelGroupInfo({ data: [{ model_group: 'm', supported_reasoning_efforts: ['low', 'high'], supported_openai_params: ['temperature'] }] }).get('m');
        const record = mergeCapabilityRecords('m', [fromList, fromInfo, fromGroup], 42);
        expect(record).toEqual({
            version: 1, id: 'm', fetchedAt: 42,
            reasoning: { efforts: ['low', 'high'], mandatory: null, defaultEffort: null, unrecognised: [], source: 'litellm-model-group-info' },
            samplers: { parameters: ['temperature', 'top_k'], source: 'litellm-model-info' },
        });
        expect(describeCapabilitySource(record)).toEqual({ reasoning: 'reported', samplers: 'reported' });
    });

    test('reads back only well-formed records', () => {
        const record = mergeCapabilityRecords('x', [readModelListEntry(nanoOne)], 1);
        expect(capabilityRecordFromEntry({ id: 'x', [CAPABILITY_RECORD_KEY]: record })).toBe(record);
        expect(capabilityRecordFromEntry({ id: 'x' })).toBeNull();
        expect(capabilityRecordFromEntry({ [CAPABILITY_RECORD_KEY]: { ...record, version: 2 } })).toBeNull();
        expect(capabilityRecordFromEntry({ [CAPABILITY_RECORD_KEY]: { ...record, reasoning: { ...record.reasoning, efforts: ['turbo'] } } })).toBeNull();
        expect(capabilityRecordFromEntry({ [CAPABILITY_RECORD_KEY]: { ...record, samplers: { parameters: [], source: null } } })).toBeNull();
    });

    test('describes an endpoint that says the model has no effort setting', () => {
        const record = mergeCapabilityRecords('n/empty', [readModelListEntry(nanoEmpty)], 1);
        expect(describeCapabilitySource(record)).toEqual({ reasoning: 'reported-none', samplers: 'not-reported' });
    });
});

describe('stepping down a saved level', () => {
    test('picks the highest reported level not above the saved one', () => {
        expect(nearestSupportedEffort('xhigh', ['low', 'medium', 'high'])).toBe('high');
        expect(nearestSupportedEffort('max', ['low', 'high'])).toBe('high');
        expect(nearestSupportedEffort('medium', ['low', 'high'])).toBe('low');
        expect(nearestSupportedEffort('minimal', ['min', 'low'])).toBe('min');
    });

    test('goes up to the lowest level when nothing is lower, and never down to None', () => {
        expect(nearestSupportedEffort('min', ['medium', 'high'])).toBe('medium');
        expect(nearestSupportedEffort('low', ['none', 'high'])).toBe('high');
        expect(nearestSupportedEffort('none', ['low', 'medium'])).toBe('low');
        expect(nearestSupportedEffort('low', ['none'])).toBeNull();
        expect(nearestSupportedEffort('low', [])).toBeNull();
        expect(nearestSupportedEffort('auto', ['low'])).toBeNull();
    });

    test('background work steps down while the policy says so', () => {
        expect(BACKGROUND_REASONING_EFFORT_POLICY).toBe('step-down');
        expect(resolveBackgroundReasoningEffort('xhigh', ['low', 'medium', 'high'])).toBe('high');
    });
});

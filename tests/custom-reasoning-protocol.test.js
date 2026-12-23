import { beforeEach, describe, expect, jest, test } from '@jest/globals';
import {
    buildCustomThoughtRequestFields, createReasoningReplayRecord, CustomThoughtReader, readCustomThoughts,
    readReasoningReplayRecord, suggestCustomThoughtFormat, ThoughtTagSplitter,
} from '../public/scripts/custom-reasoning-protocol.js';
import { getChatProtocolSource, normalizeCustomApiFormat } from '../public/scripts/custom-api-format.js';
import { clearProviderRejections, removeRejectedParameter, withParameterResend } from '../src/endpoints/backends/provider-rejections.js';

const refusal = (message, param) => JSON.stringify({ error: { message, param } });

describe('Custom API format', () => {
    test('existing connections and unknown values stay on Chat Completions', () => {
        for (const value of [undefined, null, '', 'nonsense']) {
            expect(normalizeCustomApiFormat(value)).toBe('chat');
            expect(getChatProtocolSource({ chat_completion_source: 'custom', custom_api_format: value })).toBe('custom');
        }
    });

    test('the format matters on Custom only', () => {
        expect(getChatProtocolSource({ chat_completion_source: 'custom', custom_api_format: 'claude' })).toBe('claude');
        expect(getChatProtocolSource({ chat_completion_source: 'openai', custom_api_format: 'claude' })).toBe('openai');
    });
});

describe('asking for thoughts', () => {
    const thinkingConfig = { extra_body: { google: { thinking_config: { include_thoughts: true } } } };

    test.each(['gemini-helium', 'google/gemini-4-helium', '[proxy]gemini-3-pro'])('%s is asked automatically', model => {
        expect(buildCustomThoughtRequestFields({ model, includeReasoning: true }).fields).toEqual(thinkingConfig);
    });

    test.each([['gemini-helium', 'auto', false], ['gemini-helium', 'off', true], ['gpt-6.3-astra', 'auto', true],
        ['claude-sonnet-5-6', 'auto', true], ['llama-4', 'auto', true]])('%s with %s and thoughts %s adds nothing', (model, style, includeReasoning) => {
        expect(buildCustomThoughtRequestFields({ model, style, includeReasoning }).fields).toEqual({});
    });

    test('the hint names a format only where Chat Completions falls short', () => {
        const suggest = (model, format = 'chat', includeReasoning = true) => suggestCustomThoughtFormat({ model, format, includeReasoning });
        expect(suggest('gpt-6.3-astra')).toBe('responses');
        expect(suggest('claude-sonnet-5-6')).toBe('claude');
        expect(suggest('gemini-helium')).toBeNull();
        expect(suggest('gpt-6.3-astra', 'responses')).toBeNull();
        expect(suggest('gpt-6.3-astra', 'chat', false)).toBeNull();
    });
});

describe('reading thoughts', () => {
    test('a thought tag split at any point never reaches the visible text', () => {
        const reply = '<thought>Weigh it.</thought>Go north.';
        for (let cut = 0; cut <= reply.length; cut++) {
            const splitter = new ThoughtTagSplitter();
            const parts = [splitter.push(reply.slice(0, cut)), splitter.push(reply.slice(cut), true)];
            expect(parts.map(part => part.reasoning).join('')).toBe('Weigh it.');
            expect(parts.map(part => part.content).join('')).toBe('Go north.');
        }
    });

    test('other makers keep a literal thought tag in their text', () => {
        expect(readCustomThoughts({ content: '<thought>Hm.</thought>Hi' }, { model: 'llama-4' }).content).toBe('<thought>Hm.</thought>Hi');
    });

    test('thoughts repeated in several fields are read once', () => {
        const message = { content: 'Hi', reasoning_content: 'Plan', reasoning: 'Plan', thinking_blocks: [{ type: 'thinking', thinking: 'Plan', signature: 's1' }] };
        expect(readCustomThoughts(message, { model: 'claude-sonnet-5-6' })).toMatchObject({ content: 'Hi', reasoning: 'Plan', signature: 's1' });
    });

    test('streamed thinking blocks join into one signed block', () => {
        const reader = new CustomThoughtReader({ model: 'claude-sonnet-5-6' });
        reader.push({ thinking_blocks: [{ type: 'thinking', thinking: 'Pl' }] });
        reader.push({ thinking_blocks: [{ type: 'thinking', thinking: 'an' }] });
        reader.push({ thinking_blocks: [{ type: 'thinking', signature: 's1' }] });
        expect(reader.replay.thinking_blocks).toEqual([{ type: 'thinking', thinking: 'Plan', signature: 's1' }]);
    });
});

test('signatures go back only to the source, model and format that wrote them', () => {
    const origin = { source: 'custom', model: 'claude-sonnet-5-6', format: 'claude' };
    const fields = { thinking_blocks: [{ type: 'thinking', thinking: 'Plan', signature: 's1' }] };
    const record = JSON.parse(JSON.stringify(createReasoningReplayRecord(fields, origin)));
    expect(readReasoningReplayRecord(record, origin)).toEqual(fields);
    for (const change of [{ model: 'claude-opus-5-6' }, { format: 'chat' }, { source: 'claude' }, { model: '' }]) {
        expect(readReasoningReplayRecord(record, { ...origin, ...change })).toBeNull();
    }
});

describe('refused parameters', () => {
    beforeEach(clearProviderRejections);

    test.each([
        ['OpenAI', refusal('Unsupported parameter: \'top_p\' is not supported with this model.', 'top_p'), 'top_p'],
        ['Anthropic', refusal('`temperature` and `top_p` cannot both be specified for this model.'), 'top_p'],
        ['Anthropic', refusal('`temperature` is deprecated for this model.'), 'temperature'],
        ['Google', refusal('Invalid JSON payload received. Unknown name "seed": Cannot find field.'), 'seed'],
    ])('%s wording removes only the named parameter', (_, text, id) => {
        const body = { temperature: 1, top_p: 0.9, seed: 4 };
        expect(removeRejectedParameter(text, body)).toBe(id);
        const expected = { temperature: 1, top_p: 0.9, seed: 4 };
        delete expected[id];
        expect(body).toEqual(expected);
    });

    test.each([
        refusal('temperature must be less than or equal to 1.', 'temperature'),
        refusal('top_k is not supported with this model.', 'top_k'),
        refusal('The model does not exist.', 'model'),
    ])('leaves the request alone for %s', text => {
        const body = { model: 'm', temperature: 2, top_p: 0.9 };
        expect(removeRejectedParameter(text, body)).toBeNull();
        expect(body).toEqual({ model: 'm', temperature: 2, top_p: 0.9 });
    });

    test('never removes what the user wrote in the body settings', () => {
        const body = { top_p: 0.9 };
        expect(removeRejectedParameter(refusal('top_p is not supported', 'top_p'), body, { protectedKeys: new Set(['top_p']) })).toBeNull();
        expect(body).toEqual({ top_p: 0.9 });
    });

    const post = body => ({ method: 'POST', body: JSON.stringify(body) });
    const refuse = key => ({ ok: false, status: 400, headers: new Map(), text: async () => refusal(`Unsupported parameter: '${key}'`, key) });

    test('stops after three resends and returns the last refusal', async () => {
        const order = ['temperature', 'top_p', 'top_k', 'seed'];
        const provider = jest.fn(async () => refuse(order[provider.mock.calls.length - 1]));
        const response = await withParameterResend(provider, { scope: 'a' })('https://x.invalid', post({ temperature: 1, top_p: 1, top_k: 1, seed: 1 }));
        expect(provider).toHaveBeenCalledTimes(4);
        expect(response.status).toBe(400);
        expect(await response.text()).toContain('seed');
    });

    test.each([200, 401, 429, 500])('status %i is never resent', async status => {
        const provider = jest.fn(async () => ({ ...refuse('top_p'), ok: status === 200, status }));
        await withParameterResend(provider, { scope: 'a' })('https://x.invalid', post({ top_p: 1 }));
        expect(provider).toHaveBeenCalledTimes(1);
    });

    test('remembers a refusal for that account and model only', async () => {
        const provider = jest.fn(async (_, config) => 'top_p' in JSON.parse(config.body) ? refuse('top_p') : { ok: true, status: 200 });
        const send = scope => withParameterResend(provider, { scope })('https://x.invalid', post({ top_p: 1 }));
        await send('a');
        expect(provider).toHaveBeenCalledTimes(2);
        await send('a');
        expect(provider).toHaveBeenCalledTimes(3);
        await send('b');
        expect(provider).toHaveBeenCalledTimes(5);
    });
});

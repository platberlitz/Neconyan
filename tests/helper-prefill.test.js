import { describe, expect, test } from '@jest/globals';

import {
    appendHelperPrefillMessages,
    parseHelperPrefillMessages,
    serializeHelperPrefillForPrompt,
    prepareHelperPartialPrefill,
    joinHelperPartialPrefill,
    stripPrefilledReasoning,
} from '../public/scripts/extensions/helper-prefill.js';

describe('helper prefill role blocks', () => {
    test.each(['kimi-k3', 'moonshot/kimi-k3.1', 'kimi-k3.1-pro', '[kimi]kimi-k3', '[kimi] kimi-k3.1-pro'])('keeps the partial continuation last for %s', model => {
        const messages = [{ role: 'system', content: 'Rules' }, { role: 'user', content: 'Task' }];
        const result = prepareHelperPartialPrefill(messages, '<think>Check carefully.</think>Answer: ', model);
        // The partial continuation is a prefill, so it is marked for the server like every other one.
        expect(result.messages.at(-1)).toEqual({ role: 'assistant', content: '<think>Check carefully.</think>Answer: ', partial: true, prefill: true });
        expect(result.reply).toBe('Answer: ');
        expect(messages).toHaveLength(2);
        expect(joinHelperPartialPrefill('Yes', result.reply)).toBe('Answer: Yes');
        expect(joinHelperPartialPrefill('Answer: Yes', result.reply)).toBe('Answer: Yes');
    });

    test('does not seed another model or turn empty output into success', () => {
        const messages = [{ role: 'user', content: 'Task' }];
        expect(prepareHelperPartialPrefill(messages, 'Start', 'kimi-k2.5')).toEqual({ messages, reply: '', active: false });
        expect(prepareHelperPartialPrefill(messages, ' ', 'kimi-k3').active).toBe(false);
        expect(joinHelperPartialPrefill('  ', 'Start')).toBe('  ');
        expect(joinHelperPartialPrefill('', 'Start')).toBe('');
    });

    test('keeps unclosed seeded reasoning out of the visible response', () => {
        const result = prepareHelperPartialPrefill([], '<think>Work through the task', 'kimi-k3');
        expect(result.reply).toBe('');
        expect(joinHelperPartialPrefill('Visible answer', result.reply)).toBe('Visible answer');
    });

    test('drops reasoning a model continues from an open thinking prefill', () => {
        const messages = appendHelperPrefillMessages([{ role: 'user', content: 'Rewrite the reply.' }],
            '[assistant]\n<think>\nI am going to plan now');
        expect(stripPrefilledReasoning(' first, check the tone.\n</think>\n\nThe rewritten reply.', messages))
            .toBe('The rewritten reply.');
        expect(stripPrefilledReasoning('<think>\nI am going to plan now, then\n</think>\nThe rewritten reply.', messages))
            .toBe('The rewritten reply.');
        expect(stripPrefilledReasoning('Planning</THINKING> Reply', [{ role: 'assistant', content: [{ type: 'text', text: '<thinking>' }] }]))
            .toBe('Reply');
    });

    test('leaves replies alone unless the final assistant prefill leaves reasoning open', () => {
        const reply = 'Notes</think>\nReply';
        expect(stripPrefilledReasoning(reply, [{ role: 'assistant', content: '<think>Done.</think>Answer:' }])).toBe(reply);
        expect(stripPrefilledReasoning(reply, [{ role: 'assistant', content: '<think>' }, { role: 'user', content: 'Go' }])).toBe(reply);
        expect(stripPrefilledReasoning(reply, [{ role: 'assistant', content: 'Begin directly.' }])).toBe(reply);
        expect(stripPrefilledReasoning(reply, [])).toBe(reply);
        expect(stripPrefilledReasoning('Still thinking with no close', [{ role: 'assistant', content: '<think>' }]))
            .toBe('Still thinking with no close');
    });

    test('parses role blocks in order with multiline content', () => {
        const input = `[system]
Follow the helper rules.

[user]
Current scene:
Rain on glass.

[assistant]
Let me`;

        expect(parseHelperPrefillMessages(input)).toEqual([
            { role: 'system', content: 'Follow the helper rules.' },
            { role: 'user', content: 'Current scene:\nRain on glass.' },
            { role: 'assistant', content: 'Let me' },
        ]);
    });

    test('treats unheaded text as assistant prefill and drops empty blocks', () => {
        const input = `Begin directly here.

[system]

[USER]
Keep this context.

[assistant]
`;

        expect(parseHelperPrefillMessages(input)).toEqual([
            { role: 'assistant', content: 'Begin directly here.' },
            { role: 'user', content: 'Keep this context.' },
        ]);
    });

    test('appends parsed prefill messages without mutating the base messages', () => {
        const baseMessages = [{ role: 'system', content: 'Base prompt.' }];
        const result = appendHelperPrefillMessages(baseMessages, '[assistant]\nStart');

        // An assistant helper message is a prefill and carries the marker the server checks.
        expect(result).toEqual([
            { role: 'system', content: 'Base prompt.' },
            { role: 'assistant', content: 'Start', prefill: true },
        ]);
        expect(baseMessages).toEqual([{ role: 'system', content: 'Base prompt.' }]);
    });

    test('marks only the assistant blocks the model is asked to continue', () => {
        const result = appendHelperPrefillMessages([], '[assistant]\nAlice starts\n\n[user]\nBob answers\n\n[assistant]\nAlice continues\n\n[assistant]\nand so on');

        // An assistant block followed by another role is context, not a prefill.
        expect(result.map(message => message.prefill === true)).toEqual([false, false, true, true]);
        expect(appendHelperPrefillMessages([], '[assistant]\nStart\n\n[user]\nGo on').some(message => message.prefill)).toBe(false);
    });

    test('serializes role blocks for prompt-only helpers', () => {
        const messages = parseHelperPrefillMessages('[system]\nRules\n\n[user]\nContext\n\n[assistant]\nStart');

        expect(serializeHelperPrefillForPrompt(messages)).toBe(
            'SYSTEM:\nRules\n\nUSER:\nContext\n\nASSISTANT:\nStart',
        );
    });
});

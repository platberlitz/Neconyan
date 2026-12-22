import { describe, expect, test } from '@jest/globals';
import { outputTokenRetryLimit } from '../public/scripts/extensions/in-chat-agents/companion/companion-shared.js';

const issue = 'request exceeds the context window: prompt (2074 tokens) + max tokens (64000) exceeds the context (40000); requests are never truncated. Send a smaller max_tokens (at most 37918 here), or start the server with --fit-max-tokens to shrink it automatically';

describe('Agent output limit after a context window rejection', () => {
    test('uses the provider suggestion, or the chat reply length when that is lower', () => {
        expect(outputTokenRetryLimit(issue, 64000)).toBe(37918);
        expect(outputTokenRetryLimit(issue, 64000, 1024)).toBe(1024);
        expect(outputTokenRetryLimit(issue, 64000, '1024')).toBe(1024);
        expect(outputTokenRetryLimit(issue, 64000, 50000)).toBe(37918);
    });

    test.each([
        ['no suggestion', 'request exceeds the context window: prompt (2074 tokens) + max tokens (64000) exceeds the context (40000)'],
        ['vLLM', '\'max_tokens\' or \'max_completion_tokens\' is too large: 64000. This model\'s maximum context length is 40000 tokens and your request has 2074 input tokens (64000 > 40000 - 2074).'],
        ['OpenAI and older vLLM', 'This model\'s maximum context length is 40000 tokens. However, you requested 66074 tokens (2074 in the messages, 64000 in the completion). Please reduce the length of the messages or completion.'],
        ['OpenAI legacy completions', 'This model\'s maximum context length is 40000 tokens, however you requested 66074 tokens (2074 in your prompt; 64000 for the completion). Please reduce your prompt; or completion length.'],
        ['OpenRouter', 'This endpoint\'s maximum context length is 40000 tokens. However, you requested about 66074 tokens (2074 of text input, 64000 in the output). Please reduce the length of either one.'],
        ['Anthropic', 'input length and `max_tokens` exceed context limit: 2074 + 64000 > 40000, decrease input length or `max_tokens` and try again'],
        ['Anthropic without code marks', 'input length and max_tokens exceed context limit: 2074 + 64000 > 40000, decrease input length or max_tokens and try again'],
    ])('works the room out from the sizes: %s', (_name, message) => {
        expect(outputTokenRetryLimit(message, 64000)).toBe(37862);
        expect(outputTokenRetryLimit(message, 64000, 1024)).toBe(1024);
    });

    test.each([
        ['an unrelated error', 'Bad request'],
        ['a prompt that fills the context', issue.replace('2074', '39990').replace(/ Send a smaller.*/, '')],
        ['an unusable suggestion', issue.replace('37918', '0')],
        ['a suggestion that is not lower', issue.replace('37918', '64000')],
    ])('gives no retry for %s', (_name, message) => {
        expect(outputTokenRetryLimit(message, 64000)).toBeNull();
    });
});

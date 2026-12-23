/* eslint-disable playwright/no-standalone-expect -- These are Jest table-driven tests. */
import { getChatProtocolSource, normalizeCustomApiFormat, resolveChatProtocolSource } from '../public/scripts/custom-api-format.js';
import { describe, expect, jest, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import * as generationOutcome from '../public/scripts/generation-outcome.js';
import { recordRequestFailure, requestText, watchTextBackend } from '../public/scripts/text-backend-failures.js';
import { parse } from 'acorn';
import { isGenerationLengthFinish } from '../public/scripts/generation-request-controls.js';
import { buildChatPresetPayload, createChatRequestData } from '../public/scripts/chat-preset-request.js';
import { normalizeContentText as normalizeContentTextPure, extractMessageFromData as extractMessageFromDataPure, constructScopedTextPrompt, cleanScopedTextResponse } from '../public/scripts/generation-format.js';
import { instructSettings, promptMessages, expectedPrompts, providerDependencies } from './fixtures/text-generation-baseline.js';
import { createTextProviderParameters } from '../public/scripts/text-provider-parameters.js';
import { getLocalPromptCacheValue, isLikelyLocalServerUrl } from '../public/scripts/local-url-utils.js';
import { parseJsonResponse } from '../public/scripts/json-response.js';
import { assistantPrefillWasSkipped, PREFILL_SKIPPED_EVENT, PREFILL_SKIPPED_FIELD } from '../public/scripts/assistant-prefill.js';

function load(context, file, names) {
    const source = readFileSync(new URL(`../public/${file}`, import.meta.url), 'utf8');
    const ast = parse(source, { ecmaVersion: 'latest', sourceType: 'module' });
    for (const name of names) {
        const node = ast.body.map(item => item.declaration ?? item)
            .find(item => item.id?.name === name || item.declarations?.some(declaration => declaration.id.name === name));
        if (!node) throw new Error(`Missing declaration: ${name}`);
        vm.runInContext(`${source.slice(node.start, node.end)}\nglobalThis.${name} = ${name};`, context);
    }
}

function runtime() {
    const context = vm.createContext({
        getChatProtocolSource, normalizeCustomApiFormat, resolveChatProtocolSource, createReasoningReplayCollector: () => ({ push: () => null }),
        ...generationOutcome,
        console, structuredClone, AbortController, Error,
        isGenerationLengthFinish, normalizeContentTextPure, extractMessageFromDataPure, constructScopedTextPrompt, cleanScopedTextResponse,
        name1: 'Sam', name2: 'Ada', selected_group: null, substituteParams: providerDependencies.substitute,
        getPresetManager: () => ({ getCompletionPresetByName: () => undefined }),
        getTextGenServer: () => 'http://127.0.0.1:5000',
        buildChatPresetPayload, createChatRequestData,
        getGenerateUrl: () => '/generate', getRequestHeaders: () => ({}),
        getNanoGptServiceTier: async () => '',
        extractReasoningFromData: () => 'reasoning stays separate',
        getLocalPromptCacheValue, isLikelyLocalServerUrl, parseJsonResponse,
        assistantPrefillWasSkipped, PREFILL_SKIPPED_EVENT, PREFILL_SKIPPED_FIELD,
        REASONING_STEP_DOWN_REQUEST_FIELD: 'reasoning_effort_step_down', noticeReasoningStepDown: jest.fn(), readReasoningStepDownHeader: () => null,
        fetchResumable: jest.fn(), recordProviderFailure: jest.fn(), recordRequestFailure, requestText, watchTextBackend,
        chat_completion_sources: { OPENAI: 'openai', NANOGPT: 'nanogpt' },
        settingsToUpdate: { openai_max_tokens: [null, 'openai_max_tokens'] },
        oai_settings: { openai_max_tokens: 8192, auto_append_reasoning_tags: false },
        power_user: { instruct: instructSettings, reasoning: { auto_parse: false, prefix: '<think>', suffix: '</think>' } },
        migrateNanoGptProviderSettings: () => {},
    });
    load(context, 'script.js', ['stringifyUnknown', 'normalizeContentText', 'extractMessageFromData']);
    load(context, 'scripts/utils.js', ['escapeRegex']);
    load(context, 'scripts/reasoning.js', ['AUTO_APPEND_REASONING_TAGS', 'getAutoAppendReasoningTagOrder', 'getAutoAppendReasoningTemplates', 'getReasoningParseTemplates', 'isReasoningAutoParseEnabled', 'removeReasoningFromString']);
    load(context, 'scripts/custom-request.js', ['ChatCompletionService', 'TextCompletionService']);
    load(context, 'scripts/extensions/in-chat-agents/agent-runner.js', ['serializeChatContext', 'parseChatContext']);
    return context;
}

describe('real agent request boundaries', () => {
    function connectionRuntime(api) {
        const ctx = runtime();
        const host = { ChatCompletionService: ctx.ChatCompletionService,
            CONNECT_API_MAP: { [api]: { selected: 'openai', source: api } },
            extensionSettings: { disabledExtensions: [], connectionManager: { profiles: [{ id: 'saved', api, model: 'fixture' }] } } };
        Object.assign(ctx, {
            t: strings => strings.join(''),
            SillyTavern: { getContext: () => host },
            getChatCompletionProfileRequestOverrides: () => ({ overrides: {}, profileFieldNames: [] }),
            getChatCompletionProfileReverseProxy: () => ({}), getProfileServiceTier: () => '',
        });
        load(ctx, 'scripts/extensions/shared.js', ['ConnectionManagerRequestService']);
        return ctx;
    }

    test.each([[400, undefined], [200, undefined], [200, 400], [400, 429], [502, 400]])('Companion token limit retains the wrapped HTTP and provider statuses %#', async (status, upstream) => {
        const ctx = connectionRuntime('openrouter');
        const message = 'Provider refused the request';
        ctx.fetchResumable.mockResolvedValue({ ok: status === 200, status, json: async () => ({ error: { message }, provider_status: upstream }) });
        await expect(ctx.ConnectionManagerRequestService.sendRequest('saved', [], 64000, { stream: false, includePreset: false, includeInstruct: false }))
            .rejects.toMatchObject({ message: 'API request failed', cause: { status, providerStatus: upstream ?? status, message } });
        expect(ctx.fetchResumable).toHaveBeenCalledTimes(1);
    });

    test.each(['openrouter', 'nanogpt'])('%s blocked outcomes survive the real Connection Manager request wrapper', async api => {
        const ctx = connectionRuntime(api);
        ctx.fetchResumable.mockResolvedValue({ ok: true, json: async () => ({ choices: [{ finish_reason: 'content_filter', message: { content: 'Partial' } }] }) });
        const options = { stream: false, extractData: true, includePreset: false, includeInstruct: false };
        await expect(ctx.ConnectionManagerRequestService.sendRequest('saved', [{ role: 'user', content: 'Rewrite' }], 64, options))
            .rejects.toMatchObject({ code: 'GENERATION_BLOCKED', generationOutcome: { status: 'blocked', reason: 'content_filter' },
                cause: { code: 'GENERATION_BLOCKED' } });
        expect(ctx.fetchResumable).toHaveBeenCalledTimes(1);
        ctx.fetchResumable.mockResolvedValue({ ok: false, status: 429, json: async () => ({ error: { message: 'Quota exhausted' } }) });
        await expect(ctx.ConnectionManagerRequestService.sendRequest('saved', [], 64, options))
            .rejects.toMatchObject({ message: 'API request failed', cause: { status: 429, message: 'Quota exhausted' } });
    });

    test.each([undefined, 'missing', instructSettings])('direct text prompt preserves instruct fallback %#', preset => {
        const ctx = runtime();
        expect(ctx.TextCompletionService.constructPrompt(structuredClone(promptMessages), preset)).toBe(expectedPrompts.scoped);
        expect(ctx.TextCompletionService.constructPrompt([{ role: 'user', content: 'Hello' }], {})).toBe('Hello');
    });

    test.each([[null, 'Answer'], [['<stop>'], 'Answer<sto']])('text response cleanup accepts stop list %#', async (stopping_strings, content) => {
        const ctx = runtime();
        ctx.TextCompletionService.sendRequest = jest.fn(async () => ({ content }));
        await expect(ctx.TextCompletionService.processRequest({ prompt: 'Question', stopping_strings })).resolves.toEqual({ content: 'Answer' });
    });

    test.each([
        ['https://remote.example/v1', 'http://127.0.0.1:5000', true],
        ['http://127.0.0.1:5000', 'https://remote.example/v1', false],
        ['http://127.0.0.1:5000', undefined, true],
    ])('cache policy follows the actual request address %#', (globalUrl, api_server, local) => {
        const ctx = runtime();
        Object.assign(ctx, {
            window: { location: { href: 'http://localhost:8000' } },
            getTextGenServer: () => globalUrl,
            createTextProviderParameters, getLocalPromptCacheValue, isLikelyLocalServerUrl,
            getCustomTokenBans: () => ({ banned_tokens: '', banned_strings: [] }),
            calculateLogitBias: () => ({}), getStoppingStrings: () => [], max_context: 8192,
        });
        load(ctx, 'scripts/textgen-settings.js', ['shouldUseLocalPromptCache', 'createTextGenGenerationData']);
        const make = scope => ctx.createTextGenGenerationData({ type: 'llamacpp', api_server }, 'model', 'Prompt', 50, false, false, null, 'quiet', { cacheScope: scope });
        expect(make('main').cache_prompt).toBe(local ? true : undefined);
        expect(make('auxiliary').cache_prompt).toBe(local ? false : undefined);
        expect(make('main').api_server).toBe(api_server ?? globalUrl);
    });

    test.each(['ChatCompletionService', 'TextCompletionService'])('%s retains HTTP status and provider diagnostics', async service => {
        const ctx = runtime();
        ctx.fetchResumable.mockResolvedValue({ ok: false, status: 429, json: async () => ({ error: { message: 'Quota exhausted' } }) });
        await expect(ctx[service].sendRequest({ stream: false })).rejects.toMatchObject({ status: 429, message: 'Quota exhausted' });
    });

    test.each(['ChatCompletionService', 'TextCompletionService'])('%s excludes typed thinking before converting to text', async service => {
        const ctx = runtime();
        ctx.fetchResumable.mockResolvedValue({ ok: true, json: async () => ({ choices: [{ message: { content: [
            { type: 'thinking', text: 'secret draft' },
            { type: 'text', text: 'Visible reply' },
        ] }, finish_reason: 'length' }] }) });
        await expect(ctx[service].sendRequest({ stream: false })).resolves.toMatchObject({ content: 'Visible reply', lengthLimited: true });
    });

    test('helper reasoning removal is independent of the main chat display preference', () => {
        const ctx = runtime();
        const text = '<think>private</think>Visible<thought>also private</thought>';
        expect(ctx.removeReasoningFromString(text)).toBe(text);
        expect(ctx.removeReasoningFromString(text, { force: true })).toBe('Visible');
        expect(ctx.removeReasoningFromString('<think>unfinished', { force: true })).toBe('');
    });

    function profileRuntime(validate) {
        const ctx = runtime();
        const host = { ChatCompletionService: ctx.ChatCompletionService,
            CONNECT_API_MAP: { openai: { selected: 'openai', source: 'openai' } },
            extensionSettings: { disabledExtensions: [], connectionManager: { profiles: [{ id: 'saved', api: 'openai', model: 'fixture' }] } } };
        Object.assign(ctx, {
            t: strings => strings.join(''),
            SillyTavern: { getContext: () => host },
            getChatCompletionProfileRequestOverrides: () => ({ overrides: {}, profileFieldNames: [] }),
            getChatCompletionProfileReverseProxy: () => ({ reverse_proxy: 'https://profile.invalid', proxy_password: 'pw' }), getProfileServiceTier: () => '',
            REVERSE_PROXY_SUPPORTED_SOURCES: ['openai'], validateReverseProxy: validate,
        });
        load(ctx, 'scripts/extensions/shared.js', ['ConnectionManagerRequestService']);
        ctx.fetchResumable.mockResolvedValue({ ok: true, json: async () => ({ choices: [{ message: { content: 'Reply' } }] }) });
        return ctx;
    }
    const profileOptions = { stream: false, extractData: true, includePreset: false, includeInstruct: false };

    test('a profile request without a preset confirms the proxy it sends before dispatch', async () => {
        const validate = jest.fn(async () => {});
        const ctx = profileRuntime(validate);
        await ctx.ConnectionManagerRequestService.sendRequest('saved', 'Hello', 64, profileOptions);
        expect(validate).toHaveBeenCalledTimes(1);
        expect(validate.mock.calls[0][1]).toBe('https://profile.invalid');
        expect(validate.mock.calls[0][2]).toEqual({ markConnection: false });
        expect(ctx.fetchResumable).toHaveBeenCalledTimes(1);
    });

    test('a declined profile proxy stops the request before dispatch', async () => {
        const ctx = profileRuntime(jest.fn(async () => { throw new Error('Proxy connection denied.'); }));
        await expect(ctx.ConnectionManagerRequestService.sendRequest('saved', 'Hello', 64, profileOptions))
            .rejects.toMatchObject({ message: 'API request failed', cause: { message: 'Proxy connection denied.' } });
        expect(ctx.fetchResumable).not.toHaveBeenCalled();
    });

    test.each([
        ['no proxy', {}],
        ['a source that sends no proxy', { chat_completion_source: 'openrouter', reverse_proxy: 'https://profile.invalid' }],
    ])('a direct request with %s asks nothing', async (_label, fields) => {
        const ctx = runtime();
        const validate = jest.fn(async () => {});
        Object.assign(ctx, { REVERSE_PROXY_SUPPORTED_SOURCES: ['openai'], validateReverseProxy: validate });
        ctx.fetchResumable.mockResolvedValue({ ok: true, json: async () => ({ choices: [{ message: { content: 'Reply' } }] }) });
        await ctx.ChatCompletionService.sendRequest({ stream: false, chat_completion_source: 'openai', ...fields });
        expect(validate).not.toHaveBeenCalled();
        expect(ctx.fetchResumable).toHaveBeenCalledTimes(1);
    });


    test.each(['gpt-4', 'gpt-5', 'o3'])('preset merging keeps the converted output limit for %s', async model => {
        const ctx = runtime();
        ctx.createGenerationParameters = async settings => ({ generate_data: model === 'gpt-4'
            ? { max_tokens: settings.openai_max_tokens } : { max_completion_tokens: settings.openai_max_tokens } });
        const result = await ctx.ChatCompletionService.presetToGeneratePayload({ openai_max_tokens: 8192 }, {}, { model, max_tokens: 128 });
        expect(result).toMatchObject(model === 'gpt-4' ? { max_tokens: 128 } : { max_completion_tokens: 128 });
        expect(result[model === 'gpt-4' ? 'max_completion_tokens' : 'max_tokens']).toBeUndefined();
        expect(ctx.oai_settings.openai_max_tokens).toBe(8192);
    });

    test('chat replacement preserves image parts and null tool-call content', () => {
        const ctx = runtime();
        const messages = [
            { role: 'user', content: [{ type: 'text', text: 'Look' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,test' } }] },
            { role: 'assistant', content: null, tool_calls: [{ id: 'call-1', type: 'function', function: { name: 'lookup', arguments: '{}' } }] },
            { role: 'tool', tool_call_id: 'call-1', content: 'Found' },
        ];
        expect(ctx.parseChatContext(ctx.serializeChatContext(messages))).toEqual(messages);
    });

    test.each([
        [], [{ role: 'user', content: '' }], [{ role: 'tool', tool_call_id: 'missing', content: 'Found' }],
        [{ role: 'system', tool_calls: [] }], [{ role: 'user', content: [null] }], [{ role: 'user', content: [2] }],
        [{ role: 'user', content: [{ type: 'image_url', image_url: {} }] }],
    ].map(messages => [messages]))('rejects unusable replacement context %#', messages => {
        const ctx = runtime();
        expect(() => ctx.parseChatContext(JSON.stringify(messages))).toThrow();
    });
});

describe('message visibility save ownership', () => {
    function visibilityRuntime(overrides = {}) {
        const ctx = vm.createContext({
            console,
            chat: [{ mes: 'Original story', is_system: false }], chat_metadata: {}, chatId: 'original',
            getCurrentChatId: () => ctx.chatId,
            $: () => ({ length: 1, attr: jest.fn() }),
            refreshSwipeButtons: jest.fn(), changeMessageVisibilityForReader: (messageIds, mutate) => mutate(), runWhenScrollSettles: fn => fn(), saveChatConditional: jest.fn(async () => true),
            event_types: { MESSAGE_UPDATED: 'updated' }, eventSource: { emit: jest.fn() },
            toastr: { error: jest.fn() }, t: strings => strings.join(''),
            ...overrides,
        });
        load(ctx, 'scripts/chats.js', ['messageVisibilityOperations', 'hideChatMessageRanges', 'hideChatMessageRange']);
        return ctx;
    }

    test.each(['declined', 'thrown'])('a %s save restores visibility and reports failure', async failure => {
        const ctx = visibilityRuntime();
        ctx.saveChatConditional.mockImplementationOnce(async () => {
            if (failure === 'thrown') throw new Error('Save unavailable');
            return false;
        });
        await expect(ctx.hideChatMessageRange(0, 0, false)).resolves.toBe(false);
        expect(ctx.chat[0].is_system).toBe(false);
        expect(ctx.eventSource.emit).not.toHaveBeenCalled();
        expect(ctx.toastr.error).toHaveBeenCalledTimes(1);
    });

    test('a completed save does not refresh a different chat', async () => {
        const ctx = visibilityRuntime();
        ctx.saveChatConditional.mockImplementationOnce(async () => {
            ctx.chatId = 'next';
            ctx.chat = [{ mes: 'Other story', is_system: false }];
            ctx.chat_metadata = {};
            return true;
        });
        await expect(ctx.hideChatMessageRange(0, 0, false)).resolves.toBe(false);
        expect(ctx.chat[0].is_system).toBe(false);
        expect(ctx.eventSource.emit).not.toHaveBeenCalled();
    });

    test('a failed older operation cannot undo a newer successful visibility change', async () => {
        const ctx = visibilityRuntime();
        let release;
        ctx.saveChatConditional.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
        const first = ctx.hideChatMessageRange(0, 0, false);
        await expect(ctx.hideChatMessageRange(0, 0, false)).resolves.toBe(true);
        release(false);
        await expect(first).resolves.toBe(false);
        expect(ctx.chat[0].is_system).toBe(true);
    });

    test('several hide ranges save once, keep Mewmory markers and refresh listeners once', async () => {
        const ctx = visibilityRuntime();
        ctx.chat.splice(0, ctx.chat.length, { mes: 'one' }, { mes: 'two' }, { mes: 'three' }, { mes: 'four' });
        await expect(ctx.hideChatMessageRanges([[0, 1], [3, 3]], { keepInMewmory: true })).resolves.toBe(true);
        expect(ctx.saveChatConditional).toHaveBeenCalledTimes(1);
        expect(ctx.chat.map(message => message.is_system)).toEqual([true, true, undefined, true]);
        expect(ctx.chat.map(message => message.extra?.mewmoryKeepHidden)).toEqual([true, true, undefined, true]);
        expect(ctx.eventSource.emit).toHaveBeenCalledTimes(1);
        expect(ctx.eventSource.emit).toHaveBeenCalledWith('updated', 0);
    });

    test('a refused bulk save restores every row and every previous Mewmory marker', async () => {
        const ctx = visibilityRuntime();
        ctx.chat.splice(0, ctx.chat.length, { mes: 'one', is_system: false },
            { mes: 'two', is_system: true, extra: { mewmoryKeepHidden: true } }, { mes: 'three' }, { mes: 'four' });
        ctx.saveChatConditional.mockImplementationOnce(async () => false);
        await expect(ctx.hideChatMessageRanges([[0, 3]])).resolves.toBe(false);
        expect(ctx.chat.map(message => Boolean(message.is_system))).toEqual([false, true, false, false]);
        expect(ctx.chat[1].extra.mewmoryKeepHidden).toBe(true);
        expect(ctx.chat[0].extra).toBeUndefined();
        expect(ctx.eventSource.emit).not.toHaveBeenCalled();
    });

    test('overlapping bulk ranges apply each row once and still roll back cleanly', async () => {
        const ctx = visibilityRuntime();
        ctx.chat.splice(0, ctx.chat.length, { mes: 'one' }, { mes: 'two' }, { mes: 'three' });
        ctx.saveChatConditional.mockImplementationOnce(async () => {
            throw new Error('Save unavailable');
        });
        await expect(ctx.hideChatMessageRanges([[0, 1], [1, 2]], { keepInMewmory: true })).resolves.toBe(false);
        expect(ctx.chat.map(message => Boolean(message.is_system))).toEqual([false, false, false]);
        expect(ctx.chat.every(message => !message.extra)).toBe(true);
        expect(ctx.toastr.error).toHaveBeenCalledTimes(1);
    });

    test('runs immediately by default and only waits for scroll settle when deferUntilScrollSettles is true', async () => {
        const waiters = [];
        const ctx = visibilityRuntime({
            runWhenScrollSettles: fn => waiters.push(fn),
        });
        ctx.chat.splice(0, ctx.chat.length, { mes: 'one' }, { mes: 'two' }, { mes: 'three' });

        await expect(ctx.hideChatMessageRanges([[0, 0]])).resolves.toBe(true);
        expect(waiters).toHaveLength(0);
        expect(ctx.chat[0].is_system).toBe(true);

        const deferred = ctx.hideChatMessageRanges([[1, 1]], { deferUntilScrollSettles: true });
        expect(waiters).toHaveLength(1);
        expect(ctx.chat[1].is_system).toBeUndefined();

        waiters.shift()();
        await expect(deferred).resolves.toBe(true);
        expect(ctx.chat[1].is_system).toBe(true);
    });
});

import { describe, expect, test } from '@jest/globals';
import {
    activeChatRequestConnectionPayload,
    buildChatRequestConnection,
    buildTextRequestConnection,
    chatCompletionModelKey,
    chatSettingsForSave,
    describeMemberConnection,
    resolveMemberConnectionProfile,
    runWithChatRequestConnection,
    textCompletionModelKey,
} from '../public/scripts/chat-request-connection.js';

const apiMap = {
    openrouter: { selected: 'openai', source: 'openrouter' },
    custom: { selected: 'openai', source: 'custom' },
    koboldcpp: { selected: 'textgenerationwebui', type: 'koboldcpp' },
    featherless: { selected: 'textgenerationwebui', type: 'featherless' },
    kobold: { selected: 'kobold' },
};

const chatProfile = { id: 'cc', mode: 'cc', api: 'openrouter', model: 'member/model', 'secret-id': 'member-key' };
const textProfile = { id: 'tc', mode: 'tc', api: 'koboldcpp', 'api-url': 'http://127.0.0.1:5001', 'secret-id': 'kobold-key' };

function resolve(profileId, overrides = {}) {
    return resolveMemberConnectionProfile({
        name: 'Nova', profileId, profiles: [chatProfile, textProfile], disabled: false, mainApi: 'openai', apiMap, ...overrides,
    });
}

describe('a group member\'s saved connection profile', () => {
    test('model keys follow the chat and text APIs', () => {
        expect(chatCompletionModelKey('makersuite')).toBe('google_model');
        expect(chatCompletionModelKey('openai_responses')).toBe('openai_model');
        expect(chatCompletionModelKey('nowhere')).toBe('');
        expect(textCompletionModelKey('ooba')).toBe('custom_model');
        expect(textCompletionModelKey('koboldcpp')).toBe('');
    });

    test('a profile of the chat\'s own kind resolves to its API', () => {
        expect(resolve('cc')).toEqual({ profile: chatProfile, backend: 'chat', source: 'openrouter' });
        expect(resolve('tc', { mainApi: 'textgenerationwebui' })).toEqual({ profile: textProfile, backend: 'text', source: 'koboldcpp' });
        const hosted = { id: 'hosted', mode: 'tc', api: 'featherless', model: 'm' };
        expect(resolve('hosted', { mainApi: 'textgenerationwebui', profiles: [hosted] }).source).toBe('featherless');
    });

    test.each([
        ['the chat is on another API', 'cc', { mainApi: 'kobold' }, 'Nova has their own connection profile, which needs the chat on Chat Completion or Text Completion. Switch the chat\'s API or pick the chat\'s connection for this member.'],
        ['Connection Manager is off', 'cc', { disabled: true }, 'Nova\'s connection profile is unavailable: Connection Manager is disabled. Pick another profile or the chat\'s connection.'],
        ['the profile was deleted', 'gone', {}, 'Nova\'s connection profile is unavailable: The saved connection profile no longer exists. Pick another profile or the chat\'s connection.'],
        ['a Text Completion profile meets a Chat Completion chat', 'tc', {}, 'Nova\'s connection profile uses Text Completion, but the chat uses Chat Completion. Pick a Chat Completion profile for this member or switch the chat\'s API.'],
        ['a Chat Completion profile meets a Text Completion chat', 'cc', { mainApi: 'textgenerationwebui' }, 'Nova\'s connection profile uses Chat Completion, but the chat uses Text Completion. Pick a Text Completion profile for this member or switch the chat\'s API.'],
        ['the profile has no model', 'bare', { profiles: [{ id: 'bare', mode: 'cc', api: 'custom', model: ' ' }] }, 'Nova\'s connection profile is unavailable: Save a model in this connection profile. Pick another profile or the chat\'s connection.'],
        ['a local text server has no address', 'local', { mainApi: 'textgenerationwebui', profiles: [{ id: 'local', mode: 'tc', api: 'koboldcpp' }] }, 'Nova\'s connection profile is unavailable: Save a server address in this connection profile. Pick another profile or the chat\'s connection.'],
        ['the profile\'s API cannot send', 'old', { profiles: [{ id: 'old', mode: 'cc', api: 'kobold' }] }, 'Nova\'s connection profile is unavailable: Its API (kobold) cannot send group replies. Pick another profile or the chat\'s connection.'],
    ])('stops with a clear reason when %s', (_, profileId, overrides, message) => {
        expect(() => resolve(profileId, overrides)).toThrow(message);
    });

    test('a Chat Completion profile sends to its own API, model, address and key', () => {
        const connection = buildChatRequestConnection({
            profile: { ...chatProfile, api: 'custom', 'api-url': 'http://127.0.0.1:19000/v1', 'prompt-post-processing': 'merge' },
            source: 'custom', proxy: { reverse_proxy: 'http://proxy', proxy_password: 'pw' }, serviceTier: 'flex', overrides: { include_reasoning: true },
        });
        expect(connection).toEqual({
            backend: 'chat', profileId: 'cc', source: 'custom', model: 'member/model',
            settings: {
                chat_completion_source: 'custom', custom_model: 'member/model', reverse_proxy: 'http://proxy', proxy_password: 'pw',
                custom_url: 'http://127.0.0.1:19000/v1', custom_include_headers: '', custom_include_body: '', custom_exclude_body: '',
                custom_prompt_post_processing: 'merge',  custom_api_format: 'chat', custom_thought_request: 'auto',
            },
            payload: { secret_id: 'member-key', service_tier: 'flex', include_reasoning: true },
        });
        expect(() => buildChatRequestConnection({ profile: chatProfile, source: 'nowhere' })).toThrow('Unknown Chat Completion source nowhere');
    });

    test('a Text Completion profile sends to its own server and key', () => {
        expect(buildTextRequestConnection({ profile: textProfile, type: 'koboldcpp', serverUrls: { llamacpp: 'http://127.0.0.1:8080' } })).toEqual({
            backend: 'text', profileId: 'tc', source: 'koboldcpp', model: '',
            settings: { type: 'koboldcpp', api_server: 'http://127.0.0.1:5001', server_urls: { llamacpp: 'http://127.0.0.1:8080', koboldcpp: 'http://127.0.0.1:5001' } },
            payload: { secret_id: 'kobold-key' },
        });
        const hosted = buildTextRequestConnection({ profile: { id: 'v', model: 'qwen' }, type: 'vllm' }).settings;
        expect(hosted).toEqual({ type: 'vllm', vllm_model: 'qwen' });
        // A server saved with the chat's settings is cleared, so a hosted member is not sent there.
        expect(Object.hasOwn(hosted, 'api_server')).toBe(true);
    });

    test('a chat\'s saved api_server is replaced by the member\'s address and comes back afterwards', async () => {
        const textgen = { type: 'llamacpp', api_server: 'http://127.0.0.1:8080', server_urls: { llamacpp: 'http://127.0.0.1:8080' } };
        const connection = buildTextRequestConnection({ profile: textProfile, type: 'koboldcpp', serverUrls: textgen.server_urls });
        const during = await runWithChatRequestConnection(textgen, connection, () => ({ ...textgen, saved: chatSettingsForSave(textgen).api_server }));
        expect([during.api_server, during.server_urls.koboldcpp, during.saved]).toEqual(['http://127.0.0.1:5001', 'http://127.0.0.1:5001', 'http://127.0.0.1:8080']);
        expect(textgen).toEqual({ type: 'llamacpp', api_server: 'http://127.0.0.1:8080', server_urls: { llamacpp: 'http://127.0.0.1:8080' } });
    });

    test('the member\'s connection is in use only during their reply, and saves keep the chat\'s', async () => {
        const chat = { chat_completion_source: 'openai', openai_model: 'chat-model', custom_model: '', custom_include_headers: 'X-Chat: 1', temp_openai: 0.7 };
        const oai = { ...chat };
        const connection = buildChatRequestConnection({ profile: { ...chatProfile, api: 'custom' }, source: 'custom' });
        let during;
        const result = await runWithChatRequestConnection(oai, connection, async () => {
            during = {
                source: oai.chat_completion_source, model: oai.custom_model, headers: oai.custom_include_headers,
                chat: activeChatRequestConnectionPayload(), text: activeChatRequestConnectionPayload('text'),
                saved: chatSettingsForSave(oai),
            };
            return 'reply';
        });
        expect(result).toBe('reply');
        expect(during).toEqual({ source: 'custom', model: 'member/model', headers: '', chat: { secret_id: 'member-key' }, text: null, saved: chat });
        expect(Object.keys(during.saved)).toEqual(Object.keys(chat));
        expect(oai).toStrictEqual(chat);
        expect(activeChatRequestConnectionPayload()).toBeNull();
        expect(chatSettingsForSave(oai)).toBe(oai);
    });

    test('the chat\'s settings come back after a failed reply, and a change made meanwhile stays', async () => {
        const oai = { chat_completion_source: 'openai', openai_model: 'chat-model', custom_model: 'chat-custom' };
        const typed = { settings: { chat_completion_source: 'custom', custom_model: 'typed-model' }, payload: null };
        await expect(runWithChatRequestConnection(oai, typed, () => {
            expect(activeChatRequestConnectionPayload()).toBeNull();
            oai.chat_completion_source = 'claude';
            throw new Error('provider down');
        })).rejects.toThrow('provider down');
        expect(oai).toStrictEqual({ chat_completion_source: 'claude', openai_model: 'chat-model', custom_model: 'chat-custom' });
    });

    test('nested connections restore in order and saves see the chat\'s values', async () => {
        const chat = { type: 'llamacpp', server_urls: { llamacpp: 'http://chat' }, llamacpp_model: 'chat-model' };
        const textgen = { ...chat, server_urls: { ...chat.server_urls } };
        const outer = buildTextRequestConnection({ profile: textProfile, type: 'koboldcpp', serverUrls: textgen.server_urls });
        const inner = { backend: 'text', settings: { type: 'llamacpp' }, payload: { secret_id: 'inner' } };
        await runWithChatRequestConnection(textgen, outer, () => runWithChatRequestConnection(textgen, inner, () => {
            expect(textgen.type).toBe('llamacpp');
            expect(textgen.server_urls.koboldcpp).toBe('http://127.0.0.1:5001');
            expect(activeChatRequestConnectionPayload('text')).toEqual({ secret_id: 'inner' });
            expect(activeChatRequestConnectionPayload()).toBeNull();
            expect(chatSettingsForSave(textgen)).toStrictEqual(chat);
        }));
        expect(textgen).toStrictEqual(chat);
    });
});

describe('the cast row Connection picker', () => {
    const describeFor = (overrides = {}) => describeMemberConnection({
        profileId: '', model: '', profiles: [chatProfile, textProfile, { id: 'old', mode: 'cc', api: 'kobold' }], disabled: false, mainApi: 'openai', apiMap, ...overrides,
    });

    test('profiles are listed by kind and a member starts on the chat\'s connection', () => {
        expect(describeFor()).toEqual({ chat: [{ id: 'cc', name: 'cc' }], text: [{ id: 'tc', name: 'tc' }], value: '', state: 'chat', label: '' });
        expect(describeFor({ profiles: [] })).toMatchObject({ chat: [], text: [], state: 'empty' });
    });

    test('a typed model stays as-is until a saved profile replaces it', () => {
        expect(describeFor({ model: 'typed-model' })).toMatchObject({ value: 'model', state: 'typed', label: 'typed-model' });
        expect(describeFor({ model: 'typed-model', profileId: 'cc' })).toMatchObject({ value: 'profile:cc', state: 'profile', label: 'cc' });
    });

    test.each([
        ['a deleted profile', { profileId: 'gone' }, 'missing'],
        ['Connection Manager turned off', { profileId: 'cc', disabled: true }, 'disabled'],
        ['a chat on another API', { profileId: 'cc', mainApi: 'kobold' }, 'chat-api'],
        ['a Text Completion profile on a Chat Completion chat', { profileId: 'tc' }, 'text-on-chat'],
        ['a Chat Completion profile on a Text Completion chat', { profileId: 'cc', mainApi: 'textgenerationwebui' }, 'chat-on-text'],
        ['a profile without a model', { profileId: 'cc', profiles: [{ ...chatProfile, model: '' }] }, 'incomplete'],
    ])('%s is a state that stops the member\'s turn', (_name, overrides, state) => {
        expect(describeFor(overrides)).toMatchObject({ value: `profile:${overrides.profileId}`, state });
    });
});

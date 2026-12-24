import assert from 'node:assert/strict';
import { afterEach, beforeEach, expect, jest, test } from '@jest/globals';

let chatId = 'first';
let generation = 1;
let chatEnabled = false;
const listeners = new Map();
const conversationState = { conversationWorkspaceOpen: false };
const chat = [];
const chatMetadata = {};
const saveMetadata = jest.fn(async () => true);
let contextSize = 30;
let popupAnswer = 1;
let tokenizerHint = { tokenizerKey: 'openai' };
let serverChat = [];
// How many leading overflow messages the server has finished reading and may hide.
let serverReadLimit = Infinity;
const savedHiddenRanges = jest.fn();
const accountStamp = {};
const { messageHistoryPlan } = await import('../public/scripts/mewmory/history-policy.js');
const saveChatConditional = jest.fn(async options => {
    assert.match(options?.mewmoryHidePolicy?.type ?? '', /^(manual|automatic)$/);
    assert.equal(typeof options.mewmoryHidePolicy.lastDisableId, 'string');
    assert.equal(options.skipUnchanged, false);
    assert.equal(options.throwOnError, true);
    const before = structuredClone(serverChat);
    serverChat = structuredClone(chat);
    const visible = serverChat.flatMap((message, index) => message.is_system ? [] : [index]);
    let indices;
    if (mewmory.config?.historyMode === 'messages') {
        const ordinary = visible.filter(index => !serverChat[index]?.extra?.nn_generation_failed);
        const plan = messageHistoryPlan(ordinary, mewmory.config.recentMessages ?? 10,
            mewmory.config.historyBatchMessages ?? 5, () => true);
        indices = plan.excluded.slice(0, serverReadLimit);
    } else {
        const latest = serverChat.findLastIndex(message => !message.is_user && !message.is_system);
        const total = visible.reduce((sum, index) => sum + String(serverChat[index].mes ?? '').length, 0);
        indices = (total >= mewmory.config.autoHideTokens ? visible.filter(index => index < latest) : []).slice(0, serverReadLimit);
    }
    const ranges = [];
    for (const index of indices) {
        const last = ranges.at(-1);
        if (last && last[1] === index - 1) last[1] = index;
        else ranges.push([index, index]);
        serverChat[index].is_system = true;
        serverChat[index].extra = { ...serverChat[index].extra, mewmoryKeepHidden: true };
    }
    savedHiddenRanges(ranges, { keepInMewmory: true });
    options.onMewmoryHideSaved?.({ roleplay: { changed: JSON.stringify(serverChat) !== JSON.stringify(before) } });
    return true;
});
const getChat = jest.fn(async ({ navigationGuard }) => {
    generation++;
    if (!navigationGuard()) return false;
    chat.splice(0, chat.length, ...structuredClone(serverChat));
    return true;
});
global.toastr = { info: jest.fn(), success: jest.fn(), warning: jest.fn(), error: jest.fn() };
jest.unstable_mockModule('../public/scripts/user.js', () => ({ getCurrentUserHandle: () => 'default-user' }));
jest.unstable_mockModule('../public/script.js', () => ({
    characters: [{ avatar: 'Mara.png' }], this_chid: 0, chat_metadata: chatMetadata, is_send_press: false,
    getCurrentChatId: () => chatId, getChatGeneration: () => generation, chat, getMaxContextTokens: () => contextSize,
    flushPendingChatSaves: async () => true, getRequestHeaders: () => ({}), saveMetadata, saveChatConditional, getChat,
}));
jest.unstable_mockModule('../public/scripts/group-chats.js', () => ({ is_group_generating: false, selected_group: null, getGroupChat: jest.fn() }));
jest.unstable_mockModule('../public/scripts/roleplay-save-chain.js', () => ({ getRoleplaySourceId: () => '', roleplayAccountStamp: () => accountStamp }));
jest.unstable_mockModule('../public/scripts/jobs.js', () => ({ cancelJob: jest.fn() }));
jest.unstable_mockModule('../public/scripts/tokenizers.js', () => ({
    getFriendlyTokenizerName: () => tokenizerHint,
}));
const popupShow = jest.fn(() => popupAnswer);
jest.unstable_mockModule('../public/scripts/popup.js', () => ({
    POPUP_TYPE: { CONFIRM: 'confirm' }, POPUP_RESULT: { AFFIRMATIVE: 1 }, Popup: class { show() { return popupShow(); } },
}));
jest.unstable_mockModule('../public/scripts/utils.js', () => ({ escapeHtml: text => text, uuidv4: () => 'memory-test-submission' }));
jest.unstable_mockModule('../public/scripts/i18n.js', () => ({
    t: (strings, ...values) => strings.reduce((text, part, index) => text + part + (values[index] ?? ''), ''),
    translate: text => text === 'Needs attention' ? 'Bitte überprüfen' : text,
    localizeMessage: text => String(text ?? ''),
    getCurrentLocale: () => 'en',
}));
jest.unstable_mockModule('../public/scripts/neconyan-conversation/state.js', () => ({ conversationState }));
jest.unstable_mockModule('../public/scripts/events.js', () => ({
    event_types: new Proxy({}, { get: (_, name) => name }), eventSource: { on: (name, handler) => {
        const handlers = [...listeners.get(name)?.handlers || [], handler];
        listeners.set(name, Object.assign((...args) => handlers.map(item => item(...args)), { handlers }));
    } },
}));
const { changeMewmory, enableMewmoryForNewChat, getMewmoryLocator, getMewmoryScope, getOverflowMessages, hideOverflowAutomatically, hideOverflowMessages, initMewmory, mewmory, notifyMewmory, prepareMewmoryGeneration, processMewmory, refreshMewmory, requestMewmory, stopMewmoryBackfill, validateMewmoryGeneration } = await import('../public/scripts/mewmory/index.js');
const { mewmoryConfigAutosave } = await import('../public/scripts/mewmory/config-autosave.js');
const { setAgentWorkProbe } = await import('../public/scripts/extensions/in-chat-agents/agent-work-state.js');
const { beginGroupPromptScope } = await import('../public/scripts/group-chat-visibility.js');
const config = { revision: 1, roles: {}, autoHideTokens: 30 };
const response = data => ({ ok: true, json: async () => data });
const enabledChatView = () => {
    chatEnabled = true;
    return { enabled: true, revision: 1, locator: getMewmoryLocator() };
};

beforeEach(() => {
    generation++;
    chatId = 'first';
    chatEnabled = false;
    conversationState.conversationWorkspaceOpen = false;
    for (const key of Object.keys(chatMetadata)) delete chatMetadata[key];
    saveMetadata.mockClear();
    savedHiddenRanges.mockClear();
    saveChatConditional.mockClear();
    getChat.mockClear();
    serverChat = [];
    serverReadLimit = Infinity;
    popupAnswer = 1;
    popupShow.mockClear();
    tokenizerHint = { tokenizerKey: 'openai' };
    for (const method of Object.values(global.toastr)) method.mockClear();
    config.autoHideTokens = 30;
    delete config.autoHide;
    global.window = Object.assign(new EventTarget(), { clearTimeout: jest.fn(), setTimeout: jest.fn() });
    global.document = { querySelectorAll: () => [] };
    global.fetch = jest.fn(async (url, { body }) => {
        const parsed = JSON.parse(body);
        if (url.endsWith('config/get')) return response({ config, stories: [] });
        if (url.endsWith('/tokens')) return response({ counts: parsed.texts.map(text => String(text).length) });
        return response({ locator: parsed.locator, enabled: chatEnabled || Boolean(mewmory.view?.enabled), revision: mewmory.view?.revision ?? 1 });
    });
    Object.assign(mewmory, { view: null, config: null, stories: [], error: '', loading: false, busy: false, backfilling: false });
});
afterEach(() => {
    setAgentWorkProbe(null);
    jest.useRealTimers();
    jest.restoreAllMocks();
});

test('status labels are translated without changing the state used by the interface', () => {
    const button = { dataset: {}, setAttribute: jest.fn(), querySelector: () => null };
    global.document.querySelectorAll = () => [button];
    mewmory.error = 'A failed request';
    notifyMewmory();
    expect(button.dataset.mewmoryStatus).toBe('Needs attention');
    expect(button.title).toBe('Mewmory: Bitte überprüfen');
    expect(button.setAttribute).toHaveBeenCalledWith('aria-label', button.title);
});

test('new chats and branches load even without a listed archive or a mounted panel', async () => {
    for (const name of ['new-chat', 'branch']) {
        chatId = name;
        const view = await refreshMewmory();
        expect(view.locator.chat).toBe(name);
        expect(mewmory.loading).toBe(false);
    }
    expect(fetch.mock.calls.filter(([url]) => url.endsWith('inspect'))).toHaveLength(2);
});

test('a late configuration reply cannot clear a newer chat or its error state', async () => {
    const delayed = Promise.withResolvers();
    fetch.mockImplementationOnce(() => delayed.promise);
    const first = refreshMewmory();
    chatId = 'second';
    generation++;
    await refreshMewmory();
    delayed.resolve(response({ config, stories: [] }));
    await first;
    expect(mewmory.view.locator.chat).toBe('second');
    expect(mewmory.error).toBe('');
});

test('newer refreshes win within the same chat, and successful loading clears an old error', async () => {
    const delayed = Promise.withResolvers();
    fetch.mockImplementationOnce(() => delayed.promise);
    const first = refreshMewmory({ query: 'old' });
    await refreshMewmory({ query: 'new' });
    delayed.resolve(response({ config, stories: [] }));
    await first;
    expect(mewmory.filters.query).toBe('new');
    mewmory.error = 'Earlier failure';
    await refreshMewmory();
    expect(mewmory.error).toBe('');
});

test('concurrent refreshes for the same chat and filters share one inspection', async () => {
    const first = refreshMewmory({ query: 'same' });
    const second = refreshMewmory({ query: 'same' });
    expect(second).toBe(first);
    await Promise.all([first, second]);
    expect(fetch.mock.calls.filter(([url]) => url.endsWith('config/get'))).toHaveLength(1);
    expect(fetch.mock.calls.filter(([url]) => url.endsWith('inspect'))).toHaveLength(1);
});

test('a shared refresh failure is reported once and the next refresh tries again', async () => {
    fetch.mockRejectedValueOnce(new Error('Mewmory is offline'));
    const first = refreshMewmory();
    const second = refreshMewmory();
    expect(second).toBe(first);
    await Promise.all([first, second]);
    expect(mewmory.error).toBe('Mewmory is offline');
    expect(fetch.mock.calls.filter(([url]) => url.endsWith('config/get'))).toHaveLength(1);

    await refreshMewmory();
    expect(mewmory.error).toBe('');
    expect(fetch.mock.calls.filter(([url]) => url.endsWith('config/get'))).toHaveLength(2);
});

test('a signal-bearing refresh is never joined by a plain refresh', async () => {
    const gate = Promise.withResolvers();
    let inspects = 0;
    fetch.mockImplementation(async (url, { body }) => {
        const parsed = JSON.parse(body);
        if (url.endsWith('config/get')) return response({ config, stories: [] });
        if (url.endsWith('inspect')) {
            inspects++;
            await gate.promise;
            return response({ locator: parsed.locator, enabled: true, revision: inspects });
        }
        return response({});
    });
    const controller = new AbortController();
    const prepared = refreshMewmory(undefined, { signal: controller.signal });
    await settle();
    const plain = refreshMewmory();
    expect(plain).not.toBe(prepared);
    await settle();
    expect(inspects).toBe(2);
    gate.resolve();
    await Promise.all([prepared, plain]);
});

test('different filters and a forced refresh each inspect again', async () => {
    const gate = Promise.withResolvers();
    fetch.mockImplementation(async (url, { body }) => {
        const parsed = JSON.parse(body);
        if (url.endsWith('config/get')) return response({ config, stories: [] });
        if (url.endsWith('inspect')) {
            await gate.promise;
            return response({ locator: parsed.locator, enabled: true, revision: 2 });
        }
        return response({});
    });
    const first = refreshMewmory({ query: 'old' });
    await settle();
    const second = refreshMewmory({ query: 'new' });
    await settle();
    const forced = refreshMewmory({ query: 'new' }, { force: true });
    await settle();
    expect(second).not.toBe(first);
    expect(forced).not.toBe(second);
    gate.resolve();
    await Promise.all([first, second, forced]);
    expect(fetch.mock.calls.filter(([url]) => url.endsWith('inspect'))
        .map(([, options]) => JSON.parse(options.body).query)).toEqual(['old', 'new', 'new']);
});

test('a server mutation cannot be hidden by an older in-flight inspection', async () => {
    const gate = Promise.withResolvers();
    let inspects = 0;
    fetch.mockImplementation(async (url, { body }) => {
        const parsed = JSON.parse(body);
        if (url.endsWith('config/get')) return response({ config, stories: [] });
        if (url.endsWith('inspect')) {
            inspects++;
            if (inspects === 1) await gate.promise;
            return response({ locator: parsed.locator, enabled: true, revision: inspects });
        }
        return response({ locator: parsed.locator, enabled: true, revision: 2 });
    });
    const first = refreshMewmory();
    await settle();
    await requestMewmory('process', { all: true });
    const second = refreshMewmory();
    await settle();
    expect(second).not.toBe(first);
    expect(inspects).toBe(2);
    gate.resolve();
    await Promise.all([first, second]);
    expect(mewmory.view.revision).toBe(2);
});

test('a configuration change starts a fresh inspection instead of reusing an older one', async () => {
    initMewmory();
    const gate = Promise.withResolvers();
    let inspects = 0;
    fetch.mockImplementation(async (url, { body }) => {
        const parsed = JSON.parse(body);
        if (url.endsWith('config/get')) return response({ config, stories: [] });
        if (url.endsWith('inspect')) {
            inspects++;
            const revision = inspects;
            if (inspects === 1) await gate.promise;
            return response({ locator: parsed.locator, enabled: true, revision });
        }
        return response({});
    });
    const first = refreshMewmory();
    await settle();
    global.window.dispatchEvent(new Event('mewmory:configured'));
    await settle();
    expect(inspects).toBe(2);
    gate.resolve();
    await first;
    await settle();
    expect(mewmory.view.revision).toBe(2);
});

test('an account change is not served by an older inspection', async () => {
    const gate = Promise.withResolvers();
    let inspects = 0;
    accountStamp.account = { accountId: 'first', dataEpoch: 1 };
    try {
        fetch.mockImplementation(async (url, { body }) => {
            const parsed = JSON.parse(body);
            if (url.endsWith('config/get')) return response({ config, stories: [] });
            if (url.endsWith('inspect')) {
                inspects++;
                const revision = inspects;
                if (inspects === 1) await gate.promise;
                return response({ locator: parsed.locator, enabled: true, revision });
            }
            return response({});
        });
        const first = refreshMewmory();
        await settle();
        accountStamp.account = { accountId: 'second', dataEpoch: 1 };
        const second = refreshMewmory();
        await settle();
        expect(second).not.toBe(first);
        expect(inspects).toBe(2);
        gate.resolve();
        await Promise.all([first, second]);
    } finally {
        delete accountStamp.account;
    }
});

test('a multi-step action cannot send its next request to another chat', async () => {
    const scope = getMewmoryScope();
    chatId = 'second';
    await expect(requestMewmory('index', {}, { scope })).rejects.toThrow('active chat changed');
    expect(fetch).not.toHaveBeenCalled();
});

test('native chat changes and returning from Conversation load immediately', async () => {
    initMewmory();
    listeners.get('CHAT_CHANGED')();
    expect(fetch).toHaveBeenCalled();
    await refreshMewmory();
    conversationState.conversationWorkspaceOpen = true;
    global.window.dispatchEvent(new Event('sb:conversation-workspace-state-changed'));
    expect(getMewmoryLocator()).toBeNull();
    conversationState.conversationWorkspaceOpen = false;
    global.window.dispatchEvent(new Event('sb:conversation-workspace-state-changed'));
    await refreshMewmory();
    expect(mewmory.view.locator.chat).toBe('first');
});

test('a chat that only caught up with its saved copy reads its memories again without cancelling work', async () => {
    initMewmory();
    await refreshMewmory();
    const scope = getMewmoryScope();
    const view = mewmory.view;
    fetch.mockClear();
    listeners.get('CHAT_CHANGED')('first', { sameChat: true });
    expect(fetch).toHaveBeenCalled();
    expect(getMewmoryScope()).toBe(scope);
    expect(mewmory.view).toBe(view);
    await refreshMewmory();
    listeners.get('CHAT_CHANGED')('first');
    expect(getMewmoryScope()).not.toBe(scope);
    await expect(requestMewmory('index', {}, { scope })).rejects.toThrow('active chat changed');
});

test('first generation checks its saved chat without loading the closed memory panel', async () => {
    fetch.mockResolvedValueOnce(response({ enabled: false, excludedIndices: [], npcText: '', memoryText: '' }));
    const messages = [{ mes: 'Hello', mewmorySourceIndex: 0 }];
    expect(await prepareMewmoryGeneration(messages)).toEqual({ enabled: false, chat: messages });
    expect(fetch.mock.calls.map(([url]) => url)).toEqual(['/api/mewmory/prepare']);
    expect(JSON.parse(fetch.mock.calls[0][1].body).locator.chat).toBe('first');
});

test('a group speaker who missed a line asks for memories as that speaker', async () => {
    const heard = { mes: 'Hello', mewmorySourceIndex: 0, extra: { group_scene: { present: ['kit.png', 'mira.png'], whisper_to: [] } } };
    const missed = { mes: 'Secret', mewmorySourceIndex: 1, extra: { group_scene: { present: ['kit.png'], whisper_to: [] } } };
    const restore = beginGroupPromptScope(['mira.png'], [heard, missed]);
    try {
        fetch.mockResolvedValueOnce(response({ enabled: true, excludedIndices: [], npcText: '', memoryText: 'Mira heard this.' }));
        expect((await prepareMewmoryGeneration([heard])).viewers).toEqual(['mira.png']);
        expect(fetch.mock.calls.map(([url]) => url)).toEqual(['/api/mewmory/prepare']);
        expect(JSON.parse(fetch.mock.calls[0][1].body).viewers).toEqual(['mira.png']);
    } finally {
        restore();
    }
    fetch.mockClear();
    fetch.mockResolvedValueOnce(response({ enabled: true, excludedIndices: [], npcText: '', memoryText: 'Everyone heard this.' }));
    expect((await prepareMewmoryGeneration([heard])).viewers).toBeUndefined();
    expect(JSON.parse(fetch.mock.calls[0][1].body).viewers).toBeUndefined();
});

test('a chat already known to be off asks for a reply without its history', async () => {
    initMewmory();
    mewmory.view = { enabled: false, revision: 1, locator: getMewmoryLocator() };
    fetch.mockResolvedValueOnce(response({ enabled: false, excludedIndices: [], npcText: '', memoryText: '' }));
    await prepareMewmoryGeneration([{ mes: 'Hello', mewmorySourceIndex: 0 }]);
    const body = JSON.parse(fetch.mock.calls[0][1].body);
    expect(body.historyOmitted).toBe(true);
    expect(body.history).toBeUndefined();
});

test('a stale off view sends the history again after the server asks for it', async () => {
    initMewmory();
    mewmory.view = { enabled: false, revision: 1, locator: getMewmoryLocator() };
    fetch.mockResolvedValueOnce(response({ enabled: true, needsHistory: true }))
        .mockResolvedValueOnce(response({ enabled: false, excludedIndices: [], npcText: '', memoryText: '' }));
    const messages = [{ mes: 'Hello', mewmorySourceIndex: 0 }];
    expect(await prepareMewmoryGeneration(messages)).toEqual({ enabled: false, chat: messages });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(JSON.parse(fetch.mock.calls[0][1].body).historyOmitted).toBe(true);
    const resent = JSON.parse(fetch.mock.calls[1][1].body);
    expect(resent.historyOmitted).toBeUndefined();
    expect(resent.history).toEqual([{ index: 0, text: ': Hello' }]);
});

test('backfill starts one server job, restores its status and cancels only on an explicit stop', async () => {
    initMewmory();
    let status = 'running';
    fetch.mockImplementation(async (url, { body }) => {
        if (url.endsWith('config/get')) return response({ config, stories: [] });
        if (url.endsWith('process/cancel')) status = 'cancelled';
        return response({ locator: JSON.parse(body).locator, enabled: true, revision: 2,
            health: { pending: 100, processing: { status, all: true } } });
    });
    mewmory.view = { enabled: true, revision: 1 };
    await processMewmory({ all: true, checkpoint: true });
    const starts = fetch.mock.calls.filter(([url]) => url.endsWith('/process'));
    expect(starts).toHaveLength(1);
    expect(JSON.parse(starts[0][1].body)).toMatchObject({ all: true, checkpoint: true, background: true });
    expect(mewmory.backfilling).toBe(true);
    chatId = 'second';
    generation++;
    listeners.get('CHAT_CHANGED')();
    await refreshMewmory();
    expect(fetch.mock.calls.some(([url]) => url.endsWith('process/cancel'))).toBe(false);
    expect(mewmory.busy).toBe(true);
    await stopMewmoryBackfill();
    expect(fetch.mock.calls.filter(([url]) => url.endsWith('process/cancel'))).toHaveLength(1);
    expect(mewmory.busy).toBe(false);
});

const refused = (status, error) => ({ ok: false, status, json: async () => ({ error }) });

test('a refused update keeps its message through later reads, until a press works', async () => {
    let answer = () => refused(429, 'Mewmory is busy updating other chats. Try again in a moment.');
    fetch.mockImplementation(async (url, { body }) => {
        if (url.endsWith('config/get')) return response({ config, stories: [] });
        if (url.endsWith('/process')) return answer();
        return response({ locator: JSON.parse(body).locator, enabled: true, revision: 2, health: { pending: 1, processing: null } });
    });
    mewmory.view = { enabled: true, revision: 1 };
    await processMewmory({ all: true });
    expect(mewmory.error).toContain('busy updating other chats');
    await refreshMewmory();
    expect(mewmory.error).toContain('busy updating other chats');
    answer = () => response({ enabled: true, revision: 3, health: { processing: { id: 'run', status: 'complete' } } });
    await processMewmory({ all: true });
    expect(mewmory.error).toBe('');
    await refreshMewmory();
    expect(mewmory.error).toBe('');
});

test('a refused update stays silent once another chat is open or a newer update ran', async () => {
    let processing = null;
    fetch.mockImplementation(async (url, { body }) => {
        if (url.endsWith('config/get')) return response({ config, stories: [] });
        if (url.endsWith('/process')) return refused(429, 'Busy');
        return response({ locator: JSON.parse(body).locator, enabled: true, revision: 2, health: { pending: 1, processing } });
    });
    mewmory.view = { enabled: true, revision: 1 };
    await processMewmory({ all: true });
    processing = { id: 'automatic', status: 'complete' };
    await refreshMewmory();
    expect(mewmory.error).toBe('');
    processing = null;
    mewmory.view = { enabled: true, revision: 1 };
    await processMewmory({ all: true });
    expect(mewmory.error).toBe('Busy');
    chatId = 'second';
    generation++;
    await refreshMewmory();
    expect(mewmory.error).toBe('');
});

test('a read that ends while an update is being sent does not make the press look lost', async () => {
    const sent = Promise.withResolvers();
    fetch.mockImplementation(async (url, { body }) => {
        if (url.endsWith('config/get')) return response({ config, stories: [] });
        if (url.endsWith('/process')) return sent.promise;
        return response({ locator: JSON.parse(body).locator, enabled: true, revision: 2, health: { pending: 1, processing: null } });
    });
    mewmory.view = { enabled: true, revision: 1 };
    const press = processMewmory({ all: true });
    await refreshMewmory();
    expect(mewmory.busy).toBe(true);
    sent.resolve(response({ enabled: true, revision: 3, health: { processing: { id: 'run', status: 'complete' } } }));
    await press;
    expect(mewmory.busy).toBe(false);
});

test('switching Mewmory on from a page one step behind the server takes one press', async () => {
    const asked = [];
    fetch.mockImplementation(async (url, { body }) => {
        const input = JSON.parse(body);
        if (url.endsWith('config/get')) return response({ config, stories: [] });
        if (url.endsWith('/enabled')) {
            asked.push(input.revision);
            return input.revision === 5 ? response({ locator: input.locator, enabled: true, revision: 6 }) : refused(409, 'Mewmory changed somewhere else');
        }
        return response({ locator: input.locator, enabled: false, revision: 5, health: {} });
    });
    mewmory.view = { enabled: false, revision: 4 };
    await changeMewmory('enabled', { enabled: true });
    expect(asked).toEqual([4, 5]);
    expect(mewmory.view.enabled).toBe(true);
});

test('pending automatic work keeps status observation alive until the server starts or fails it', async () => {
    initMewmory();
    global.window.setTimeout.mockClear();
    let status = 'complete';
    fetch.mockImplementation(async (url, { body }) => response(url.endsWith('config/get')
        ? { config: { ...config, autoUpdate: true, roles: { extractor: { enabled: true } } }, stories: [] }
        : { locator: JSON.parse(body).locator, enabled: true, revision: 2, health: { pending: 1, processing: { status } } }));
    listeners.get('MESSAGE_SENT')();
    await global.window.setTimeout.mock.lastCall[0]();
    expect(global.window.setTimeout).toHaveBeenCalledTimes(2);
    expect(global.window.setTimeout.mock.lastCall[1]).toBe(15000);
    status = 'failed';
    await global.window.setTimeout.mock.lastCall[0]();
    expect(global.window.setTimeout).toHaveBeenCalledTimes(2);
    expect(fetch.mock.calls.some(([url]) => url.endsWith('/process'))).toBe(false);
});

test('generation waits for the newest overlapping refresh instead of treating a selected chat as unavailable', async () => {
    const firstConfig = Promise.withResolvers();
    const secondConfig = Promise.withResolvers();
    const started = Promise.withResolvers();
    fetch.mockImplementationOnce(() => { started.resolve(); return firstConfig.promise; });
    const messages = [{ mes: 'Hello', mewmorySourceIndex: 0 }];
    const generation = prepareMewmoryGeneration(messages);
    await started.promise;
    fetch.mockImplementationOnce(() => secondConfig.promise);
    const newer = refreshMewmory();
    firstConfig.resolve(response({ config, stories: [] }));
    secondConfig.resolve(response({ config, stories: [] }));
    await expect(generation).resolves.toEqual({ enabled: false, chat: messages });
    await newer;
    expect(mewmory.error).toBe('');
});

test('message-count automatic hiding checks the recent window before a protected save', async () => {
    const line = (is_user, mes) => ({ is_user, mes });
    chat.splice(0, chat.length, ...Array.from({ length: 12 }, (_, index) => line(index % 2 === 0, 'x'.repeat(10))));
    mewmory.config = { ...config, autoHide: true, historyMode: 'messages', excludeHistory: true,
        recentMessages: 10, historyBatchMessages: 5 };
    mewmory.view = enabledChatView();
    expect(await hideOverflowAutomatically()).toBe(0);
    expect(saveChatConditional).not.toHaveBeenCalled();
    expect(getChat).not.toHaveBeenCalled();

    chat.push(line(true, 'y'.repeat(10)), line(false, 'z'.repeat(10)), line(true, 'y'.repeat(10)));
    expect(await hideOverflowAutomatically()).toBe(5);
    expect(saveChatConditional).toHaveBeenCalledTimes(1);
    expect(getChat).toHaveBeenCalledTimes(1);
    expect(chat.slice(0, 5).every(message => message.is_system)).toBe(true);
});

test('a hide the server leaves unchanged does not reload the chat', async () => {
    chat.splice(0, chat.length, ...Array.from({ length: 4 }, (_, index) => ({ is_user: index % 2 === 0, mes: 'x'.repeat(10) })));
    serverChat = structuredClone(chat);
    mewmory.config = { ...config, autoHideTokens: 30 };
    mewmory.view = enabledChatView();
    serverReadLimit = 0;
    expect(await hideOverflowMessages()).toBe(0);
    expect(saveChatConditional).toHaveBeenCalledTimes(1);
    expect(getChat).not.toHaveBeenCalled();
    expect(global.toastr.info).toHaveBeenCalledWith(expect.stringContaining('Mewmory has not finished reading the older messages'));
});

test('manual hiding refuses a chat where Mewmory is off before asking or saving', async () => {
    chat.splice(0, chat.length, ...Array.from({ length: 4 }, (_, index) => ({ is_user: index % 2 === 0, mes: 'x'.repeat(10) })));
    mewmory.config = { ...config, autoHideTokens: 30 };
    mewmory.view = { enabled: false, revision: 1, locator: getMewmoryLocator() };
    expect(await hideOverflowMessages()).toBe(0);
    expect(popupShow).not.toHaveBeenCalled();
    expect(saveChatConditional).not.toHaveBeenCalled();
    expect(getChat).not.toHaveBeenCalled();
    expect(global.toastr.info).toHaveBeenCalledWith(expect.stringContaining('Use Mewmory in this chat'));
});

test('manual message-count hiding explains a window with nothing to hide and reports what it hid', async () => {
    const line = (is_user, mes) => ({ is_user, mes });
    chat.splice(0, chat.length, ...Array.from({ length: 12 }, (_, index) => line(index % 2 === 0, 'x'.repeat(10))));
    mewmory.config = { ...config, historyMode: 'messages', excludeHistory: true, recentMessages: 10, historyBatchMessages: 5 };
    mewmory.view = enabledChatView();
    expect(await hideOverflowMessages()).toBe(0);
    expect(saveChatConditional).not.toHaveBeenCalled();
    expect(global.toastr.info).toHaveBeenCalledWith(expect.stringContaining('recent-message window'));

    chat.push(line(true, 'y'.repeat(10)), line(false, 'z'.repeat(10)), line(true, 'y'.repeat(10)));
    expect(await hideOverflowMessages()).toBe(5);
    expect(saveChatConditional).toHaveBeenCalledTimes(1);
    expect(global.toastr.success).toHaveBeenCalledWith(expect.stringContaining('Hid 5 older messages from the prompt'));
});

test('hiding messages names the settings as they appear in the panel', async () => {
    chat.splice(0, chat.length, ...Array.from({ length: 4 }, (_, index) => ({ is_user: index % 2 === 0, mes: 'x'.repeat(10) })));
    mewmory.config = { ...config, autoHideTokens: 0 };
    mewmory.view = enabledChatView();
    expect(await hideOverflowMessages()).toBe(0);
    expect(global.toastr.error).toHaveBeenCalledWith(expect.stringContaining('Hide older messages at this chat size, tokens'));

    mewmory.config = { ...config, historyMode: 'messages', excludeHistory: false };
    expect(await hideOverflowMessages()).toBe(0);
    expect(global.toastr.info).toHaveBeenCalledWith(expect.stringContaining('Replace older chat with Mewmory context'));

    fetch.mockResolvedValue(response({ counts: [] }));
    await expect(getOverflowMessages()).rejects.toThrow(/Token counter for replies/);
});

test('a saved automatic-hiding setting that is off needs no reply-time refresh', async () => {
    initMewmory();
    mewmory.config = { ...config, autoHide: false };
    mewmory.view = enabledChatView();
    fetch.mockClear();
    listeners.get('GENERATION_ENDED')();
    await settle();
    expect(fetch).not.toHaveBeenCalled();
    expect(savedHiddenRanges).not.toHaveBeenCalled();
});

test('a pending settings save that switches automatic hiding on is honoured before the reply-time decision', async () => {
    mewmoryConfigAutosave.abandonAccount();
    let draft = { ...config, autoHide: true, autoHideTokens: 30, revision: 1 };
    let saved;
    mewmoryConfigAutosave.configure({
        readDraft: () => draft,
        writeDraft: value => { draft = value; },
        validate: () => '',
        save: async value => { saved = { ...value, revision: 2 }; mewmory.config = saved; return saved; },
        load: async () => saved,
    });
    try {
        mewmory.config = { ...config, autoHide: false, autoHideTokens: 30 };
        mewmory.view = enabledChatView();
        chat.splice(0, chat.length, ...Array.from({ length: 4 }, (_, index) => ({ is_user: index % 2 === 0, mes: 'x'.repeat(10) })));
        expect(await hideOverflowAutomatically()).toBe(3);
        expect(saved.autoHide).toBe(true);
        expect(savedHiddenRanges).toHaveBeenCalledTimes(1);
    } finally {
        mewmoryConfigAutosave.configure({ readDraft: undefined, writeDraft: undefined, validate: undefined,
            save: undefined, load: undefined });
    }
});

test('reaching the saved Mewmory trigger clears the older visible history and keeps the latest reply', async () => {
    const line = (is_user, mes, extra = {}) => ({ is_user, mes, ...extra });
    chat.splice(0, chat.length, line(true, 'aaaaaaaaaa'), line(false, 'bbbbbbbbbb'), line(true, 'cccccccccc', { is_system: true }),
        line(false, 'dddddddddd'), line(true, 'eeeeeeeeee'), line(false, 'ffffffffff'), line(true, 'gggggggggg'));
    contextSize = 100000;
    mewmory.config = { ...config, autoHide: false, autoHideTokens: 30 };
    mewmory.view = enabledChatView();
    expect((await getOverflowMessages()).indices).toEqual([0, 1, 3, 4]);

    mewmory.config.autoHideTokens = 1;
    expect((await getOverflowMessages()).indices).toEqual([0, 1, 3, 4]);
    mewmory.config.autoHideTokens = 1000;
    expect((await getOverflowMessages()).indices).toEqual([]);

    mewmory.config.autoHideTokens = 30;
    popupAnswer = 0;
    expect(await hideOverflowMessages()).toBe(0);
    expect(savedHiddenRanges).not.toHaveBeenCalled();
    expect(saveChatConditional).not.toHaveBeenCalled();
    popupAnswer = 1;
    expect(await hideOverflowMessages()).toBe(4);
    expect(saveChatConditional).toHaveBeenCalledWith(expect.objectContaining({ mewmoryHidePolicy: { type: 'manual', lastDisableId: '' },
        skipUnchanged: false, throwOnError: true, onMewmoryHideSaved: expect.any(Function) }));
    expect(getChat).toHaveBeenCalledWith(expect.objectContaining({ exactChat: 'first' }));
    expect(savedHiddenRanges.mock.calls.map(call => call[0])).toEqual([[[0, 1], [3, 4]]]);
    expect(savedHiddenRanges.mock.calls.every(call => call[1]?.keepInMewmory === true)).toBe(true);
    expect(chat.map(message => Boolean(message.is_system))).toEqual([true, true, true, true, true, false, false]);
    // The preserved latest reply and the trailing user message remain below the trigger.
    expect(await hideOverflowMessages()).toBe(0);
});

test('manual hiding says which older messages stay visible until Mewmory has read them', async () => {
    const line = (is_user, mes) => ({ is_user, mes });
    chat.splice(0, chat.length, ...Array.from({ length: 6 }, (_, index) => line(index % 2 === 0, 'x'.repeat(10))));
    mewmory.config = { ...config, autoHide: false, autoHideTokens: 30 };
    mewmory.view = enabledChatView();
    serverReadLimit = 0;
    expect(await hideOverflowMessages()).toBe(0);
    expect(global.toastr.info).toHaveBeenCalledWith(expect.stringContaining('Mewmory has not finished reading the older messages'));
    expect(global.toastr.warning).not.toHaveBeenCalled();

    serverReadLimit = 2;
    expect(await hideOverflowMessages()).toBe(2);
    expect(global.toastr.success).toHaveBeenCalledWith('Hid 2 older messages from the prompt. 3 more stay visible until Mewmory has read them.');
    expect(chat.map(message => Boolean(message.is_system))).toEqual([true, true, false, false, false, false]);
});

test('manual hiding works with automatic hiding switched off and ignores the writing preset context size', async () => {
    const line = (is_user, mes) => ({ is_user, mes });
    chat.splice(0, chat.length, ...Array.from({ length: 10 }, (_, index) => line(index % 2 === 0, 'x'.repeat(10))));
    contextSize = 1;
    mewmory.config = { ...config, autoHide: false, autoHideTokens: 30 };
    mewmory.view = enabledChatView();
    expect(await hideOverflowMessages()).toBe(9);
    expect(savedHiddenRanges.mock.calls[0][0]).toEqual([[0, 8]]);
});

test('manual hiding flushes a pending autosaved threshold before counting', async () => {
    const line = (is_user, mes) => ({ is_user, mes });
    chat.splice(0, chat.length, line(true, 'a'.repeat(20)), line(false, 'b'.repeat(20)),
        line(true, 'c'.repeat(20)), line(false, 'd'.repeat(20)));
    let draft = { ...config, autoHide: false, autoHideTokens: 45, revision: 1 };
    let saved;
    mewmoryConfigAutosave.configure({
        readDraft: () => draft,
        writeDraft: value => { draft = value; },
        validate: () => '',
        save: async value => { saved = { ...value, revision: 2 }; mewmory.config = saved; return saved; },
        load: async () => saved,
    });
    try {
        mewmory.config = { ...config, autoHide: false, autoHideTokens: 1000 };
        mewmory.view = enabledChatView();
        expect(await hideOverflowMessages()).toBe(3);
        expect(saved.autoHideTokens).toBe(45);
        expect(savedHiddenRanges.mock.calls.at(-1)[0]).toEqual([[0, 2]]);
    } finally {
        mewmoryConfigAutosave.configure({ readDraft: undefined, writeDraft: undefined, validate: undefined,
            save: undefined, load: undefined });
    }
});

test('manual and automatic hiding use the same saved trigger for a small or huge writing preset', async () => {
    const line = (is_user, mes) => ({ is_user, mes });
    const reset = () => chat.splice(0, chat.length, line(true, 'a'.repeat(20)), line(false, 'b'.repeat(20)),
        line(true, 'c'.repeat(20)), line(false, 'd'.repeat(20)));
    const ranges = [];
    for (const size of [1, 100000]) {
        contextSize = size;
        reset();
        mewmory.config = { ...config, autoHide: false, autoHideTokens: 30 };
        mewmory.view = enabledChatView();
        await hideOverflowMessages();
        ranges.push(savedHiddenRanges.mock.calls.at(-1)[0]);

        reset();
        config.autoHide = true;
        mewmory.config = { ...config, autoHide: true, autoHideTokens: 30 };
        mewmory.view = { enabled: true, revision: 1, locator: getMewmoryLocator() };
        await hideOverflowAutomatically();
        ranges.push(savedHiddenRanges.mock.calls.at(-1)[0]);
        delete config.autoHide;
    }
    expect(ranges).toEqual([[[0, 2]], [[0, 2]], [[0, 2]], [[0, 2]]]);
});

test('manual hiding waits for the visible history to reach the trigger again and then clears the next batch', async () => {
    const line = (is_user, mes) => ({ is_user, mes });
    chat.splice(0, chat.length, line(true, 'a'.repeat(20)), line(false, 'b'.repeat(20)),
        line(true, 'c'.repeat(20)), line(false, 'd'.repeat(20)));
    mewmory.config = { ...config, autoHide: false, autoHideTokens: 30 };
    mewmory.view = enabledChatView();
    expect(await hideOverflowMessages()).toBe(3);
    expect(savedHiddenRanges.mock.calls.at(-1)[0]).toEqual([[0, 2]]);
    expect(await hideOverflowMessages()).toBe(0);
    chat.push(line(true, 'e'.repeat(10)), line(false, 'f'.repeat(10)));
    expect(await hideOverflowMessages()).toBe(2);
    expect(savedHiddenRanges.mock.calls.at(-1)[0]).toEqual([[3, 4]]);
    expect(chat.map(message => Boolean(message.is_system))).toEqual([true, true, true, true, true, false]);
});

test('automatic hiding refreshes the view and only runs where Mewmory is on and the setting asks for it', async () => {
    initMewmory();
    const line = (is_user, mes, extra = {}) => ({ is_user, mes, ...extra });
    const reset = () => chat.splice(0, chat.length, line(true, 'aaaaaaaaaa'), line(false, 'bbbbbbbbbb'), line(true, 'cccccccccc', { is_system: true }),
        line(false, 'dddddddddd'), line(true, 'eeeeeeeeee'), line(false, 'ffffffffff'), line(true, 'gggggggggg'));
    reset();
    savedHiddenRanges.mockClear();
    contextSize = 1;
    const locator = getMewmoryLocator();
    mewmory.config = { ...config, autoHide: false, autoHideTokens: 30 };
    mewmory.view = { enabled: true, revision: 1, locator };
    expect(await hideOverflowAutomatically()).toBe(0);
    config.autoHide = true;
    mewmory.config.autoHide = true;
    mewmory.view.enabled = false;
    expect(await hideOverflowAutomatically()).toBe(0);
    expect(savedHiddenRanges).not.toHaveBeenCalled();

    mewmory.view = { enabled: true, revision: 2, locator };
    reset();
    fetch.mockImplementation(async (url, { body }) => {
        const parsed = JSON.parse(body);
        if (url.endsWith('config/get')) return response({ config, stories: [] });
        if (url.endsWith('/tokens')) return response({ counts: parsed.texts.map(text => String(text).length) });
        return response({ locator: parsed.locator, enabled: true, revision: 2 });
    });
    listeners.get('GENERATION_ENDED')();
    await settle();
    expect(savedHiddenRanges.mock.calls.map(call => call[0])).toEqual([[[0, 1], [3, 4]]]);
    expect(savedHiddenRanges.mock.calls.every(call => call[1]?.keepInMewmory === true)).toBe(true);
    expect(global.toastr.info).toHaveBeenLastCalledWith('Hid 4 older messages after reaching 30 tokens. Mewmory still remembers them.');
    expect(await hideOverflowAutomatically()).toBe(0);
});

test('automatic hiding shows a lasting failure once, logs the repeats and looks again before reporting a stale error', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    chat.splice(0, chat.length, { is_user: true, mes: 'a'.repeat(20) }, { is_user: false, mes: 'b'.repeat(20) });
    mewmory.config = { ...config, autoHide: true, autoHideTokens: 30 };
    let failure = 'Upstream down';
    fetch.mockImplementation(async (url, { body }) => {
        if (url.endsWith('config/get')) return response({ config: mewmory.config, stories: [] });
        if (url.endsWith('/inspect') && failure) return { ok: false, status: 502, json: async () => ({ error: failure }) };
        return response({ locator: JSON.parse(body).locator, enabled: false, revision: 1 });
    });
    // A failure left by an earlier reply.
    mewmory.error = 'Old failure';
    for (let reply = 0; reply < 3; reply++) expect(await hideOverflowAutomatically()).toBe(0);
    expect(fetch.mock.calls.filter(([url]) => url.endsWith('/inspect'))).toHaveLength(3);
    expect(global.toastr.error).toHaveBeenCalledTimes(1);
    expect(global.toastr.error).toHaveBeenCalledWith('Could not hide older messages automatically: Upstream down');
    expect(warn).toHaveBeenCalledTimes(3);

    failure = 'Another failure';
    expect(await hideOverflowAutomatically()).toBe(0);
    expect(global.toastr.error).toHaveBeenCalledTimes(2);
    expect(global.toastr.error).toHaveBeenLastCalledWith('Could not hide older messages automatically: Another failure');

    // Once a reply gets through, the same failure is news again.
    failure = '';
    expect(await hideOverflowAutomatically()).toBe(0);
    expect(mewmory.error).toBe('');
    mewmory.view = null;
    failure = 'Another failure';
    await refreshMewmory();
    expect(await hideOverflowAutomatically()).toBe(0);
    expect(global.toastr.error).toHaveBeenCalledTimes(3);
});

test('a stale error is not reported when reading the chat again succeeds', async () => {
    chat.splice(0, chat.length, { is_user: true, mes: 'a' }, { is_user: false, mes: 'b' });
    mewmory.config = { ...config, autoHide: true, autoHideTokens: 30 };
    mewmory.error = 'Mewmory could not reach the server. Check your connection and try again.';
    chatEnabled = true;
    expect(await hideOverflowAutomatically()).toBe(0);
    expect(mewmory.view?.enabled).toBe(true);
    expect(mewmory.error).toBe('');
    expect(global.toastr.error).not.toHaveBeenCalled();
});

test('automatic hiding waits for running agents before it saves and reloads the chat', async () => {
    const line = (is_user, mes) => ({ is_user, mes });
    const reset = () => chat.splice(0, chat.length, line(true, 'a'.repeat(20)), line(false, 'b'.repeat(20)),
        line(true, 'c'.repeat(20)), line(false, 'd'.repeat(20)));
    fetch.mockImplementation(async (url, { body }) => {
        const parsed = JSON.parse(body);
        if (url.endsWith('config/get')) return response({ config, stories: [] });
        if (url.endsWith('/tokens')) return response({ counts: parsed.texts.map(text => String(text).length) });
        return response({ locator: parsed.locator, enabled: true, revision: 2 });
    });
    const pause = () => new Promise(resolve => setTimeout(resolve, 600));
    let agentsWorking = true;
    setAgentWorkProbe(() => agentsWorking);
    config.autoHide = true;
    reset();
    mewmory.config = { ...config, autoHide: true, autoHideTokens: 30 };
    mewmory.view = { enabled: true, revision: 1, locator: getMewmoryLocator() };

    const hiding = hideOverflowAutomatically();
    await pause();
    expect(saveChatConditional).not.toHaveBeenCalled();
    expect(getChat).not.toHaveBeenCalled();
    agentsWorking = false;
    expect(await hiding).toBe(3);
    expect(saveChatConditional).toHaveBeenCalledTimes(1);
    expect(savedHiddenRanges.mock.calls.at(-1)[0]).toEqual([[0, 2]]);

    saveChatConditional.mockClear();
    getChat.mockClear();
    agentsWorking = true;
    reset();
    mewmory.view = { enabled: true, revision: 2, locator: getMewmoryLocator() };
    const switched = hideOverflowAutomatically();
    await pause();
    chatId = 'second';
    expect(await switched).toBe(0);
    expect(saveChatConditional).not.toHaveBeenCalled();
    expect(getChat).not.toHaveBeenCalled();
});

test('automatic hiding off does not flush incomplete settings or report a hiding error', async () => {
    mewmory.config = { ...config, autoHide: false };
    const flush = jest.spyOn(mewmoryConfigAutosave, 'flush').mockResolvedValue({ ok: false, invalid: 'Finish the number field.' });
    expect(await hideOverflowAutomatically()).toBe(0);
    expect(flush).not.toHaveBeenCalled();
    expect(global.toastr.error).not.toHaveBeenCalled();
    expect(savedHiddenRanges).not.toHaveBeenCalled();
});

test('an automatic hide waits for the refreshed view instead of treating the cleared view as switched off', async () => {
    const delayed = Promise.withResolvers();
    let settings = { ...config, autoHide: true, autoHideTokens: 30 };
    fetch.mockImplementation(async (url, { body }) => {
        const parsed = JSON.parse(body);
        if (url.endsWith('config/get')) return response({ config: settings, stories: [] });
        if (url.endsWith('inspect')) {
            await delayed.promise;
            return response({ locator: parsed.locator, enabled: true, revision: 2 });
        }
        if (url.endsWith('/tokens')) return response({ counts: parsed.texts.map(text => String(text).length) });
        return response({});
    });
    chat.splice(0, chat.length, { is_user: true, mes: 'a'.repeat(10) }, { is_user: false, mes: 'b'.repeat(10) },
        { is_user: true, mes: 'c'.repeat(10) }, { is_user: false, mes: 'd'.repeat(10) });
    initMewmory();
    listeners.get('GENERATION_ENDED')();
    await settle();
    expect(savedHiddenRanges).not.toHaveBeenCalled();
    delayed.resolve();
    await settle();
    expect(savedHiddenRanges).toHaveBeenCalledTimes(1);
});

test('a delayed token count never hides messages after the same chat name switches character', async () => {
    const counts = Promise.withResolvers();
    fetch.mockImplementation(async (url, { body }) => {
        const parsed = JSON.parse(body);
        if (url.endsWith('config/get')) return response({ config: { ...config, autoHide: true }, stories: [] });
        if (url.endsWith('/tokens')) return counts.promise;
        return response({ locator: parsed.locator, enabled: true, revision: 1 });
    });
    const line = (is_user, mes) => ({ is_user, mes });
    chat.splice(0, chat.length, line(true, 'a'.repeat(20)), line(false, 'b'.repeat(20)), line(true, 'c'.repeat(20)));
    const locator = getMewmoryLocator();
    mewmory.config = { ...config, autoHide: true, autoHideTokens: 30 };
    mewmory.view = { enabled: true, revision: 1, locator };
    const hiding = hideOverflowAutomatically();
    await settle();
    expect(fetch.mock.calls.some(([url]) => url.endsWith('/tokens'))).toBe(true);
    const other = { ...locator, avatar: 'Other.png' };
    mewmory.view = { enabled: true, revision: 2, locator: other };
    const character = (await import('../public/script.js')).characters[0];
    character.avatar = 'Other.png';
    counts.resolve(response({ counts: [20, 20, 20] }));
    expect(await hiding).toBe(0);
    expect(savedHiddenRanges).not.toHaveBeenCalled();
    character.avatar = 'Mara.png';
});

test('an edit during counting recounts the current chat instead of using the stale snapshot', async () => {
    const first = Promise.withResolvers();
    const counted = [];
    fetch.mockImplementation(async (url, { body }) => {
        const parsed = JSON.parse(body);
        if (url.endsWith('config/get')) return response({ config: { ...config, autoHide: true }, stories: [] });
        if (url.endsWith('/tokens')) {
            counted.push(parsed.texts);
            if (counted.length === 1) return first.promise;
            return response({ counts: parsed.texts.map(text => String(text).length) });
        }
        return response({ locator: parsed.locator, enabled: true, revision: 1 });
    });
    const line = (is_user, mes) => ({ is_user, mes });
    chat.splice(0, chat.length, line(true, 'a'.repeat(20)), line(false, 'b'.repeat(20)), line(true, 'c'.repeat(20)));
    mewmory.config = { ...config, autoHide: true, autoHideTokens: 30 };
    mewmory.view = { enabled: true, revision: 1, locator: getMewmoryLocator() };
    const hiding = hideOverflowAutomatically();
    await settle();
    chat[0].mes = 'edited after counting started';
    first.resolve(response({ counts: [20, 20, 20] }));
    await hiding;
    expect(counted).toHaveLength(2);
    expect(counted[1][0]).toBe('edited after counting started');
    expect(savedHiddenRanges).toHaveBeenCalledTimes(1);
    expect(global.toastr.warning).not.toHaveBeenCalled();
});

test('a chat that keeps changing while it is counted is left alone without a warning', async () => {
    let calls = 0;
    fetch.mockImplementation(async (url, { body }) => {
        const parsed = JSON.parse(body);
        if (url.endsWith('config/get')) return response({ config: { ...config, autoHide: true }, stories: [] });
        if (url.endsWith('/tokens')) {
            chat[1].mes += ' (tracker update ' + ++calls + ')';
            return response({ counts: parsed.texts.map(text => String(text).length) });
        }
        return response({ locator: parsed.locator, enabled: true, revision: 1 });
    });
    const line = (is_user, mes) => ({ is_user, mes });
    chat.splice(0, chat.length, line(true, 'a'.repeat(20)), line(false, 'b'.repeat(20)), line(true, 'c'.repeat(20)));
    mewmory.config = { ...config, autoHide: true, autoHideTokens: 30 };
    mewmory.view = { enabled: true, revision: 1, locator: getMewmoryLocator() };
    expect(await hideOverflowAutomatically()).toBe(0);
    expect(calls).toBe(3);
    expect(savedHiddenRanges).not.toHaveBeenCalled();
    expect(global.toastr.warning).not.toHaveBeenCalled();
    expect(global.toastr.error).not.toHaveBeenCalled();
});

test.each([
    ['automatic hiding is switched off', () => { mewmory.config.autoHide = false; }],
    ['the trigger is raised', () => { mewmory.config.autoHideTokens = 1000; }],
    ['the configured tokenizer changes', () => { mewmory.config.writerTokenizer = 'cl100k_base'; }],
    ['the writer tokenizer changes', () => { tokenizerHint = { tokenizerKey: 'llama3' }; }],
    ['Mewmory is switched off for the chat', () => { mewmory.view.enabled = false; }],
])('a delayed automatic count is cancelled when %s', async (_, change) => {
    const counts = Promise.withResolvers();
    chat.splice(0, chat.length, ...Array.from({ length: 4 }, (_, index) => ({ is_user: index % 2 === 0, mes: 'x'.repeat(10) })));
    mewmory.config = { ...config, autoHide: true, autoHideTokens: 30 };
    mewmory.view = { enabled: true, revision: 1, locator: getMewmoryLocator() };
    fetch.mockImplementationOnce(() => counts.promise);
    const hiding = hideOverflowAutomatically();
    await settle();
    expect(fetch).toHaveBeenCalledWith('/api/mewmory/tokens', expect.any(Object));
    change();
    counts.resolve(response({ counts: [10, 10, 10, 10] }));
    expect(await hiding).toBe(0);
    expect(savedHiddenRanges).not.toHaveBeenCalled();
    expect(chat.every(message => !message.is_system)).toBe(true);
});

test('manual confirmation cannot apply a plan after the hiding threshold changes', async () => {
    chat.splice(0, chat.length, ...Array.from({ length: 4 }, (_, index) => ({ is_user: index % 2 === 0, mes: 'x'.repeat(10) })));
    mewmory.config = { ...config, autoHideTokens: 30 };
    mewmory.view = enabledChatView();
    const answer = Promise.withResolvers();
    popupAnswer = answer.promise;
    const hiding = hideOverflowMessages();
    await settle();
    mewmory.config.autoHideTokens = 1000;
    answer.resolve(1);
    expect(await hiding).toBe(0);
    expect(savedHiddenRanges).not.toHaveBeenCalled();
    expect(global.toastr.warning).toHaveBeenCalledWith('The chat or hiding settings changed while the question was open, so nothing was hidden.');
});

test('manual hiding explains when the latest protected reply alone reaches the trigger', async () => {
    chat.splice(0, chat.length, { is_user: false, mes: 'x'.repeat(40) }, { is_user: true, mes: 'Afterwards' });
    mewmory.config = { ...config, autoHideTokens: 30 };
    mewmory.view = enabledChatView();
    expect(await hideOverflowMessages()).toBe(0);
    expect(savedHiddenRanges).not.toHaveBeenCalled();
    expect(global.toastr.info).toHaveBeenCalledWith('This chat reached the hiding trigger, but no older messages can be hidden safely. The latest reply and messages after it stay visible.');
});

test('automatic hiding uses the refreshed setting when the current chat view was not loaded', async () => {
    chat.splice(0, chat.length, ...Array.from({ length: 4 }, (_, index) => ({ is_user: index % 2 === 0, mes: 'x'.repeat(10) })));
    mewmory.config = { ...config, autoHide: true, autoHideTokens: 30 };
    fetch.mockImplementation(async (url, { body }) => {
        const parsed = JSON.parse(body);
        if (url.endsWith('config/get')) return response({ config: { ...config, revision: 2, autoHide: true, autoHideTokens: 1000 }, stories: [] });
        if (url.endsWith('/tokens')) return response({ counts: parsed.texts.map(text => text.length) });
        return response({ locator: parsed.locator, enabled: true, revision: 1 });
    });
    expect(await hideOverflowAutomatically()).toBe(0);
    expect(savedHiddenRanges).not.toHaveBeenCalled();
    expect(mewmory.config.autoHideTokens).toBe(1000);
});

const settle = async () => {
    for (let step = 0; step < 10; step++) await new Promise(resolve => setTimeout(resolve, 0));
};
const enabledCalls = () => fetch.mock.calls.filter(([url]) => url.endsWith('/enabled'));

test('a new message during counting is counted again instead of hiding a stale boundary', async () => {
    const first = Promise.withResolvers();
    const counted = [];
    fetch.mockImplementation(async (url, { body }) => {
        const parsed = JSON.parse(body);
        if (url.endsWith('config/get')) return response({ config: { ...config, autoHide: true }, stories: [] });
        if (url.endsWith('/tokens')) {
            counted.push(parsed.texts);
            if (counted.length === 1) return first.promise;
            return response({ counts: parsed.texts.map(text => String(text).length) });
        }
        return response({ locator: parsed.locator, enabled: true, revision: 1 });
    });
    const line = (is_user, mes) => ({ is_user, mes });
    chat.splice(0, chat.length, line(true, 'a'.repeat(20)), line(false, 'b'.repeat(20)), line(true, 'c'.repeat(20)));
    mewmory.config = { ...config, autoHide: true, autoHideTokens: 30 };
    mewmory.view = { enabled: true, revision: 1, locator: getMewmoryLocator() };
    const hiding = hideOverflowAutomatically();
    await settle();
    chat.push(line(false, 'late reply'));
    first.resolve(response({ counts: [20, 20, 20] }));
    await hiding;
    expect(counted.map(texts => texts.length)).toEqual([3, 4]);
    expect(savedHiddenRanges).toHaveBeenCalledTimes(1);
    expect(global.toastr.warning).not.toHaveBeenCalled();
});

test('every new chat turns Mewmory on once, and switching it off afterwards sticks', async () => {
    initMewmory();
    // Opening a chat already saves Mewmory's record once, so a brand-new chat is not at revision 0.
    let state = { enabled: false, revision: 1 };
    let settings = { ...config, enableNewChats: true };
    fetch.mockImplementation(async (url, { body }) => {
        if (url.endsWith('config/get')) return response({ config: settings, stories: [] });
        if (url.endsWith('/enabled')) state = { enabled: JSON.parse(body).enabled, revision: state.revision + 1 };
        return response({ locator: JSON.parse(body).locator, ...state });
    });
    chat.splice(0, chat.length, { is_user: false, mes: 'Hello there' });
    const configured = jest.fn();
    global.window.addEventListener('mewmory:configured', configured);
    listeners.get('CHAT_CREATED')();
    await settle();
    expect(enabledCalls()).toHaveLength(1);
    expect(JSON.parse(enabledCalls()[0][1].body)).toMatchObject({ enabled: true, revision: 1, locator: { chat: 'first' } });
    expect(mewmory.view.enabled).toBe(true);
    expect(chatMetadata.mewmory_new_chat).toBe(true);
    expect(saveMetadata).toHaveBeenCalledTimes(1);
    expect(configured).toHaveBeenCalledTimes(1);

    state = { enabled: false, revision: 4 };
    await refreshMewmory();
    chat.push({ is_user: true, mes: 'One' });
    listeners.get('MESSAGE_SENT')();
    listeners.get('CHAT_CREATED')();
    await settle();
    expect(enabledCalls()).toHaveLength(1);

    delete chatMetadata.mewmory_new_chat;
    listeners.get('CHAT_CHANGED')();
    await settle();
    expect(enabledCalls()).toHaveLength(1);
    chat.push({ is_user: false, mes: 'Two' }, { is_user: true, mes: 'Three' });
    expect(await enableMewmoryForNewChat(await refreshMewmory())).toBe(false);
    chat.splice(1);
    settings = { ...config, enableNewChats: false };
    listeners.get('GROUP_CHAT_CREATED')();
    await settle();
    expect(enabledCalls()).toHaveLength(1);
    expect(chatMetadata.mewmory_new_chat).toBeUndefined();
});

test('a new chat without a greeting turns Mewmory on with the first message', async () => {
    initMewmory();
    let state = { enabled: false, revision: 2 };
    fetch.mockImplementation(async (url, { body }) => {
        if (url.endsWith('config/get')) return response({ config: { ...config, enableNewChats: true }, stories: [] });
        if (url.endsWith('/enabled')) state = { enabled: true, revision: 3 };
        return response({ locator: JSON.parse(body).locator, ...state });
    });
    chat.splice(0, chat.length, { is_user: true, mes: 'Hi' });
    await Promise.all(listeners.get('MESSAGE_SENT')());
    expect(enabledCalls()).toHaveLength(1);
    expect(mewmory.view.enabled).toBe(true);
    expect(chatMetadata.mewmory_new_chat).toBe(true);
});

test('generation, first-message and prompt preparation wait for a delayed new-chat enable while chat-created events do not block', async () => {
    initMewmory();
    const delayedEnable = Promise.withResolvers();
    const delayedSave = Promise.withResolvers();
    let state = { enabled: false, revision: 1 };
    saveMetadata.mockImplementationOnce(() => delayedSave.promise);
    fetch.mockImplementation(async (url, { body }) => {
        if (url.endsWith('config/get')) return response({ config: { ...config, enableNewChats: true }, stories: [] });
        if (url.endsWith('/enabled')) {
            await delayedEnable.promise;
            state = { enabled: true, revision: 2 };
        }
        if (url.endsWith('/prepare')) return response({ enabled: state.enabled, excludedIndices: [], npcText: '', memoryText: 'Remembered', inspection: {} });
        return response({ locator: JSON.parse(body).locator, ...state });
    });
    chat.splice(0, chat.length, { is_user: false, mes: 'Hello there' });
    expect(listeners.get('CHAT_CREATED')()).toEqual([undefined]);
    expect(listeners.get('GENERATION_STARTED')('normal', {}, true)).toEqual([undefined]);
    await settle();
    expect(enabledCalls()).toHaveLength(1);
    expect(chatMetadata.mewmory_new_chat).toBeUndefined();

    chat.push({ is_user: true, mes: 'First turn' });
    let generationResolved = false;
    let messageResolved = false;
    let preparedResolved = false;
    const started = Promise.all(listeners.get('GENERATION_STARTED')()).then(() => { generationResolved = true; });
    const sent = Promise.all(listeners.get('MESSAGE_SENT')()).then(() => { messageResolved = true; });
    const prepared = prepareMewmoryGeneration([{ mes: 'First turn', mewmorySourceIndex: 0 }]).then(result => {
        preparedResolved = true;
        return result;
    });
    await settle();
    expect(generationResolved).toBe(false);
    expect(messageResolved).toBe(false);
    expect(preparedResolved).toBe(false);
    expect(enabledCalls()).toHaveLength(1);

    delayedEnable.resolve();
    await settle();
    expect(chatMetadata.mewmory_new_chat).toBe(true);
    expect(saveMetadata).toHaveBeenCalledTimes(1);
    expect(generationResolved).toBe(false);
    expect(messageResolved).toBe(false);
    expect(preparedResolved).toBe(false);

    delayedSave.resolve(true);
    const [, , preparedResult] = await Promise.all([started, sent, prepared]);
    expect(generationResolved).toBe(true);
    expect(messageResolved).toBe(true);
    expect(preparedResolved).toBe(true);
    expect(preparedResult.memoryText).toBe('Remembered');
    expect(mewmory.view.enabled).toBe(true);
    expect(enabledCalls()).toHaveLength(1);

    chatId = 'group-first';
    generation++;
    delete chatMetadata.mewmory_new_chat;
    state = { enabled: false, revision: 1 };
    const delayedGroupEnable = Promise.withResolvers();
    fetch.mockImplementation(async (url, { body }) => {
        if (url.endsWith('config/get')) return response({ config: { ...config, enableNewChats: true }, stories: [] });
        if (url.endsWith('/enabled')) {
            await delayedGroupEnable.promise;
            state = { enabled: true, revision: 2 };
        }
        return response({ locator: JSON.parse(body).locator, ...state });
    });
    chat.splice(0, chat.length, { is_user: false, mes: 'Group greeting' });
    expect(listeners.get('GROUP_CHAT_CREATED')()).toEqual([undefined]);
    let groupGenerationResolved = false;
    const groupStarted = Promise.all(listeners.get('GENERATION_STARTED')()).then(() => { groupGenerationResolved = true; });
    await settle();
    expect(groupGenerationResolved).toBe(false);
    delayedGroupEnable.resolve();
    await groupStarted;
    expect(mewmory.view.enabled).toBe(true);
    expect(chatMetadata.mewmory_new_chat).toBe(true);
});

test('a failed new-chat enable leaves no marker and retries on a later event, including after a 409 conflict', async () => {
    initMewmory();
    let attempts = 0;
    let state = { enabled: false, revision: 1 };
    fetch.mockImplementation(async (url, { body }) => {
        if (url.endsWith('config/get')) return response({ config: { ...config, enableNewChats: true }, stories: [] });
        if (url.endsWith('/enabled')) {
            attempts++;
            if (attempts === 1) return { ok: false, status: 500, json: async () => ({ error: 'Temporary failure' }) };
            if (attempts === 2) {
                state = { enabled: false, revision: 3 };
                return { ok: false, status: 409, json: async () => ({ error: 'Mewmory changed somewhere else.' }) };
            }
            state = { enabled: true, revision: state.revision + 1 };
        }
        return response({ locator: JSON.parse(body).locator, ...state });
    });
    chat.splice(0, chat.length, { is_user: false, mes: 'Greeting' });
    expect(listeners.get('CHAT_CREATED')()).toEqual([undefined]);
    await settle();
    expect(enabledCalls()).toHaveLength(1);
    expect(mewmory.view.enabled).toBe(false);
    expect(mewmory.error).toBe('Temporary failure');
    expect(chatMetadata.mewmory_new_chat).toBeUndefined();
    expect(saveMetadata).not.toHaveBeenCalled();

    chat.push({ is_user: true, mes: 'Try again' });
    await Promise.all(listeners.get('MESSAGE_SENT')());
    expect(enabledCalls()).toHaveLength(3);
    expect(JSON.parse(enabledCalls()[1][1].body).revision).toBe(1);
    expect(JSON.parse(enabledCalls()[2][1].body).revision).toBe(3);
    expect(mewmory.view.enabled).toBe(true);
    expect(mewmory.error).toBe('');
    expect(chatMetadata.mewmory_new_chat).toBe(true);
    expect(saveMetadata).toHaveBeenCalledTimes(1);
});

test('stopping generation, aborting a request signal, or timing out ends the wait without cancelling the enable', async () => {
    initMewmory();
    let delayedEnable = Promise.withResolvers();
    let state = { enabled: false, revision: 1 };
    fetch.mockImplementation(async (url, { body }) => {
        if (url.endsWith('config/get')) return response({ config: { ...config, enableNewChats: true }, stories: [] });
        if (url.endsWith('/enabled')) {
            const outcome = await delayedEnable.promise;
            if (outcome?.error) return { ok: false, status: 500, json: async () => ({ error: outcome.error }) };
            state = { enabled: true, revision: 2 };
        }
        return response({ locator: JSON.parse(body).locator, ...state });
    });

    chat.splice(0, chat.length, { is_user: false, mes: 'Greeting' });
    expect(listeners.get('CHAT_CREATED')()).toEqual([undefined]);
    const abortController = new AbortController();
    const signalWait = Promise.all(listeners.get('GENERATION_STARTED')('normal', { signal: abortController.signal }));
    abortController.abort();
    await signalWait;
    expect(chatMetadata.mewmory_new_chat).toBeUndefined();

    const stopWait = Promise.all(listeners.get('GENERATION_STARTED')());
    listeners.get('GENERATION_STOPPED')();
    await stopWait;
    expect(chatMetadata.mewmory_new_chat).toBeUndefined();

    delayedEnable.resolve();
    await settle();
    expect(mewmory.view.enabled).toBe(true);
    expect(chatMetadata.mewmory_new_chat).toBe(true);

    chatId = 'timeout-chat';
    generation++;
    delete chatMetadata.mewmory_new_chat;
    state = { enabled: false, revision: 1 };
    delayedEnable = Promise.withResolvers();
    jest.useFakeTimers();
    expect(listeners.get('CHAT_CREATED')()).toEqual([undefined]);
    let timedOutResolved = false;
    const timedOutWait = Promise.all(listeners.get('GENERATION_STARTED')()).then(() => { timedOutResolved = true; });
    await jest.advanceTimersByTimeAsync(15000);
    await timedOutWait;
    expect(timedOutResolved).toBe(true);
    expect(chatMetadata.mewmory_new_chat).toBeUndefined();
    expect(listeners.get('GENERATION_STARTED')()).toEqual([undefined]);
    jest.useRealTimers();

    delayedEnable.resolve();
    await settle();
    expect(mewmory.view.enabled).toBe(true);
    expect(chatMetadata.mewmory_new_chat).toBe(true);

    chatId = 'timeout-error-chat';
    generation++;
    delete chatMetadata.mewmory_new_chat;
    state = { enabled: false, revision: 1 };
    delayedEnable = Promise.withResolvers();
    jest.useFakeTimers();
    expect(listeners.get('CHAT_CREATED')()).toEqual([undefined]);
    const failingTimeoutWait = Promise.all(listeners.get('GENERATION_STARTED')());
    await jest.advanceTimersByTimeAsync(15000);
    await failingTimeoutWait;
    jest.useRealTimers();

    delayedEnable.resolve({ error: 'Late failure after timeout' });
    await settle();
    expect(mewmory.error).toBe('Late failure after timeout');
    expect(chatMetadata.mewmory_new_chat).toBeUndefined();
});

test('switching chats while new-chat enable is pending leaves the new chat and its metadata untouched', async () => {
    initMewmory();
    const delayedEnable = Promise.withResolvers();
    fetch.mockImplementation(async (url, { body }) => {
        const locator = JSON.parse(body || '{}').locator;
        if (url.endsWith('config/get')) return response({ config: { ...config, enableNewChats: true }, stories: [] });
        if (url.endsWith('/enabled')) {
            await delayedEnable.promise;
            return response({ locator, enabled: true, revision: 2 });
        }
        return response({ locator, enabled: false, revision: 1 });
    });
    chat.splice(0, chat.length, { is_user: false, mes: 'Greeting' });
    expect(listeners.get('CHAT_CREATED')()).toEqual([undefined]);
    await settle();
    expect(enabledCalls()).toHaveLength(1);

    const started = Promise.all(listeners.get('GENERATION_STARTED')());
    chatId = 'second';
    generation++;
    listeners.get('CHAT_CHANGED')();
    await started;
    await refreshMewmory();

    delayedEnable.resolve();
    await settle();
    expect(mewmory.view.locator.chat).toBe('second');
    expect(mewmory.view.enabled).toBe(false);
    expect(chatMetadata.mewmory_new_chat).toBeUndefined();
    expect(saveMetadata).not.toHaveBeenCalled();
    expect(mewmory.error).toBe('');
});

test('explicitly disabled chats, disabled auto-enable and normal sends add no requests or waiting', async () => {
    initMewmory();
    chat.splice(0, chat.length, { is_user: true, mes: 'Hi' });
    mewmory.config = { ...config, enableNewChats: false };
    mewmory.view = { locator: { chat: 'first' }, enabled: false, revision: 1 };
    fetch.mockClear();
    expect(listeners.get('GENERATION_STARTED')()).toEqual([undefined]);
    await Promise.all(listeners.get('MESSAGE_SENT')());
    expect(fetch).not.toHaveBeenCalled();
    expect(chatMetadata.mewmory_new_chat).toBeUndefined();

    mewmory.config = { ...config, enableNewChats: true };
    chatMetadata.mewmory_new_chat = true;
    expect(listeners.get('GENERATION_STARTED')()).toEqual([undefined]);
    await Promise.all(listeners.get('MESSAGE_SENT')());
    expect(fetch).not.toHaveBeenCalled();
    expect(mewmory.view.enabled).toBe(false);

    mewmory.view = { locator: { chat: 'first' }, enabled: true, revision: 2 };
    expect(listeners.get('GENERATION_STARTED')()).toEqual([undefined]);
    await Promise.all(listeners.get('MESSAGE_SENT')());
    expect(fetch).not.toHaveBeenCalled();
});

const memoryBlock = 'Saved context';
const longReply = 'An invented passage about the harbour lamps. '.repeat(4000);
const promptShapes = {
    'a string prompt': () => `Current chat\n${memoryBlock}\n${longReply}`,
    'a message array with string content': () => [{ role: 'system', content: memoryBlock }, { role: 'user', content: 'Current chat' },
        { role: 'assistant', content: longReply, signature: 'S'.repeat(5000) }],
    'a message array with array parts': () => [{ role: 'system', content: [{ type: 'text', text: memoryBlock }] },
        { role: 'user', content: [{ type: 'text', text: 'Current chat' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,' + 'A'.repeat(5000) } }] },
        { role: 'assistant', content: [{ type: 'text', text: longReply }] }],
};
const validationContext = () => ({ enabled: true, locator: getMewmoryLocator(), scope: getMewmoryScope(), npcText: '', memoryText: memoryBlock,
    history: { waitingForPreservation: true }, tokenizer: {}, validationFingerprint: 'snapshot', inspection: { retrieval: { selected: ['state:entry'] } } });
/** Fires the host's reply event for a new assistant message and returns that message. */
const receiveReply = () => {
    const reply = { mes: 'New reply' };
    const before = chat.splice(0, chat.length, reply);
    listeners.get('MESSAGE_RECEIVED')(0);
    chat.splice(0, chat.length, ...before);
    return reply;
};
const requested = suffix => fetch.mock.calls.filter(([url]) => url.endsWith(suffix));

for (const [shape, makePrompt] of Object.entries(promptShapes)) {
    for (const [stub, answer] of [['a count request that must not happen', null], ['a count that would come back malformed', { counts: [] }]]) {
        test(`${shape} that used to be over budget is validated without a recount (${stub})`, async () => {
            initMewmory();
            fetch.mockImplementation(async url => {
                if (url.endsWith('/tokens')) {
                    if (!answer) throw new Error('Mewmory must not count the prepared prompt.');
                    return response(answer);
                }
                if (url.endsWith('/validate')) return response({});
                throw new Error('Unexpected request: ' + url);
            });
            await validateMewmoryGeneration(validationContext(), makePrompt());
            expect(requested('/tokens')).toHaveLength(0);
            expect(requested('/validate')).toHaveLength(1);
            expect(global.toastr.error).not.toHaveBeenCalled();
            expect(receiveReply().extra?.mewmoryRecall?.records).toEqual(['state:entry']);
        });
    }
}

test('a prompt that lost the memory block is refused before anything is requested', async () => {
    initMewmory();
    fetch.mockImplementation(async url => { throw new Error('Unexpected request: ' + url); });
    await expect(validateMewmoryGeneration(validationContext(), 'Current chat without the saved block')).rejects.toThrow(/removed the memories/);
    expect(global.toastr.error).toHaveBeenCalledWith(expect.stringMatching(/removed the memories/), 'Mewmory');
    expect(requested('/validate')).toHaveLength(0);
    expect(receiveReply().extra?.mewmoryRecall).toBeUndefined();
});

test('a validation the server refuses stops the reply and leaves nothing stamped on the next one', async () => {
    initMewmory();
    let accepted = true;
    fetch.mockImplementation(async url => {
        // The old recount would ask for this; the new code never does.
        if (url.endsWith('/tokens')) return response({ counts: [1] });
        if (!url.endsWith('/validate')) throw new Error('Unexpected request: ' + url);
        return accepted ? response({}) : { ok: false, status: 409, json: async () => ({ error: 'The archive changed.' }) };
    });
    await validateMewmoryGeneration(validationContext(), `Current chat\n${memoryBlock}`);
    expect(receiveReply().extra?.mewmoryRecall?.records).toEqual(['state:entry']);
    accepted = false;
    await expect(validateMewmoryGeneration(validationContext(), `Current chat\n${memoryBlock}`)).rejects.toThrow('The archive changed.');
    expect(global.toastr.error).toHaveBeenCalledWith('The archive changed.', 'Mewmory');
    expect(requested('/validate')).toHaveLength(2);
    expect(receiveReply().extra?.mewmoryRecall).toBeUndefined();
});

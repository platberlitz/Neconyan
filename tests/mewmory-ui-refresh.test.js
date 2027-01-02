/* global document */
import { readFile } from 'node:fs/promises';
import { beforeEach, expect, jest, test } from '@jest/globals';

const chat = [];
const chatMetadata = {};
const saveMetadata = jest.fn(async () => true);
let chatId = 'first';
let generation = 1;

global.toastr = { info: jest.fn(), success: jest.fn(), warning: jest.fn(), error: jest.fn() };
global.window = Object.assign(new EventTarget(), { clearTimeout: jest.fn(), setTimeout: jest.fn() });
global.document = { querySelectorAll: () => [] };

jest.unstable_mockModule('../public/scripts/user.js', () => ({
    getCurrentUserHandle: () => 'default-user', currentUser: { handle: 'default-user' },
}));
const carryServerWrites = jest.fn(() => true);
const refreshCurrentChatFromSaved = jest.fn(async () => {});
const holds = { held: false };
const watchServerWriteHolds = jest.fn(() => holds.held ? null : { signal: new AbortController().signal, done: () => {} });
jest.unstable_mockModule('../public/script.js', () => ({
    characters: [{ avatar: 'Mara.png' }], this_chid: 0, chat_metadata: chatMetadata, is_send_press: false, chat,
    getCurrentChatId: () => chatId, getChatGeneration: () => generation, getMaxContextTokens: () => 100000,
    flushPendingChatSaves: async () => true, getRequestHeaders: () => ({}), saveMetadata,
    saveChatConditional: jest.fn(async () => true), getChat: jest.fn(async () => true),
    carryServerWrites, refreshCurrentChatFromSaved, watchServerWriteHolds,
}));
jest.unstable_mockModule('../public/scripts/group-chats.js', () => ({
    is_group_generating: false, selected_group: null, getGroupChat: jest.fn(),
}));
jest.unstable_mockModule('../public/scripts/roleplay-save-chain.js', () => ({
    getRoleplaySourceId: () => '', roleplayAccountStamp: () => ({}),
}));
const retryJob = jest.fn(async id => (await fetch(`/api/jobs/${id}/retry`, { method: 'POST' })).json());
const dismissJob = jest.fn(async id => (await fetch(`/api/jobs/${id}/dismiss`, { method: 'POST' })).json());
jest.unstable_mockModule('../public/scripts/jobs.js', () => ({
    cancelJob: jest.fn(), retryJob, dismissJob,
}));
jest.unstable_mockModule('../public/scripts/tokenizers.js', () => ({
    getFriendlyTokenizerName: () => ({ tokenizerKey: 'openai' }),
}));
jest.unstable_mockModule('../public/scripts/popup.js', () => ({
    POPUP_TYPE: { CONFIRM: 'confirm' }, POPUP_RESULT: { AFFIRMATIVE: 1 }, Popup: class { show() { return 1; } },
}));
jest.unstable_mockModule('../public/scripts/utils.js', () => ({ escapeHtml: text => text, uuidv4: () => 'test-uuid' }));
jest.unstable_mockModule('../public/scripts/i18n.js', () => ({
    t: (strings, ...values) => strings.reduce((text, part, index) => text + part + (values[index] ?? ''), ''),
    translate: text => text,
    localizeMessage: text => text,
    getCurrentLocale: () => 'en',
}));
jest.unstable_mockModule('../public/scripts/neconyan-conversation/state.js', () => ({
    conversationState: { conversationWorkspaceOpen: false },
}));
jest.unstable_mockModule('../public/scripts/mewmory/rag-settings.js', () => ({
    PREFIX_PRESETS: {}, RAG_DEFAULTS: {},
}));
const on = jest.fn();
jest.unstable_mockModule('../public/scripts/events.js', () => ({
    event_types: new Proxy({}, { get: (_, name) => name }),
    eventSource: { on },
}));

const { act, manualHideDisabled, panelStatus, switchTab } = await import('../public/scripts/mewmory/ui.js');
const { getMewmoryScope, initMewmory, MEWMORY_CONFIG_CHANGED_KEY, mewmory, prepareMewmoryGeneration,
    refreshMewmory, validateMewmoryGeneration } = await import('../public/scripts/mewmory/index.js');
const { mewmoryConfigAutosave } = await import('../public/scripts/mewmory/config-autosave.js');

const config = { revision: 1, roles: {}, autoHideTokens: 30 };
const response = data => ({ ok: true, json: async () => data });
const settle = async () => {
    for (let step = 0; step < 10; step++) await new Promise(resolve => setTimeout(resolve, 0));
};

let gate;
let inspects;
beforeEach(() => {
    chatId = 'first';
    generation++;
    global.window.setTimeout.mockReset();
    global.window.clearTimeout.mockReset();
    document.visibilityState = 'visible';
    Object.keys(chatMetadata).forEach(key => delete chatMetadata[key]);
    chat.splice(0);
    retryJob.mockClear();
    dismissJob.mockClear();
    for (const method of Object.values(global.toastr)) method.mockClear();
    gate = Promise.withResolvers();
    inspects = 0;
    global.fetch = jest.fn(async (url, { body } = {}) => {
        const parsed = body ? JSON.parse(body) : {};
        if (url.endsWith('config/get')) return response({ config, stories: [] });
        if (url.endsWith('inspect')) {
            const revision = ++inspects;
            if (revision === 1) await gate.promise;
            return response({
                locator: parsed.locator, enabled: true, revision, health: { pending: 0 },
                operations: revision === 1
                    ? [{ id: 'job-old', state: 'failed', label: 'Memory update', error: { message: 'Old failure' } }]
                    : [{ id: 'job-new', state: 'queued', label: 'Memory update' }],
            });
        }
        if (url.includes('/api/jobs/')) return response({ job: { id: 'job-new', state: 'queued' } });
        return response({});
    });
    Object.assign(mewmory, { view: null, config: null, filters: {}, error: '', loading: false, busy: false, preparing: false });
});

test('a settings save notifies other tabs and refreshes their cached config', async () => {
    initMewmory();
    const setItem = jest.fn();
    global.window.localStorage = { setItem };
    const onSaved = mewmoryConfigAutosave.options.onSaved;
    expect(onSaved).toEqual(expect.any(Function));

    onSaved({ revision: 7, roles: {} });
    expect(setItem).toHaveBeenCalledWith(MEWMORY_CONFIG_CHANGED_KEY, '7');
    await settle();

    fetch.mockClear();
    const event = new Event('storage');
    Object.defineProperty(event, 'key', { value: MEWMORY_CONFIG_CHANGED_KEY });
    Object.defineProperty(event, 'newValue', { value: '8' });
    global.window.dispatchEvent(event);
    await settle();
    expect(fetch.mock.calls.filter(([url]) => url.endsWith('config/get'))).toHaveLength(1);
    expect(fetch.mock.calls.filter(([url]) => url.endsWith('inspect'))).toHaveLength(1);
    delete global.window.localStorage;
});

test('an older server error is shown with the current field label', async () => {
    global.fetch = jest.fn(async () => ({
        ok: false,
        status: 400,
        json: async () => ({ error: 'Hide messages beyond, tokens must be between 1024 and 2000000.' }),
    }));
    await expect(mewmoryConfigAutosave.options.save({}, { account: null }))
        .rejects.toThrow('Hide older messages at this chat size, tokens must be between 1024 and 2000000.');
});

test('a failed preparation cannot stamp a new reply with the previous recall', async () => {
    initMewmory();
    global.fetch = jest.fn(async url => {
        if (url.endsWith('/tokens')) return response({ counts: [1] });
        if (url.endsWith('/prepare')) return { ok: false, status: 409, json: async () => ({ error: 'The archive changed.' }) };
        return response({});
    });
    const record = { id: 'entry', recordId: 'entry', kind: 'event', text: 'Saved event' };
    await validateMewmoryGeneration({ enabled: true, scope: getMewmoryScope(), inspection: {
        selections: [{ recordId: 'entry' }], candidates: [record], retrieval: { selected: [record] },
    } }, '');
    await expect(prepareMewmoryGeneration([])).rejects.toThrow('The archive changed.');
    const reply = { mes: 'New reply' };
    chat.push(reply);
    on.mock.calls.find(([event]) => event === 'MESSAGE_RECEIVED')[1](0);
    expect(reply.extra?.mewmoryRecall).toBeUndefined();
});

test('waiting polls back off, restart on activity and stop following a replaced chat', async () => {
    initMewmory();
    const tick = () => global.window.setTimeout.mock.lastCall[0]();
    const delay = () => global.window.setTimeout.mock.lastCall[1];
    const schedule = on.mock.calls.filter(([event]) => event === 'MESSAGE_EDITED').at(-1)[1];
    const activeConfig = { ...config, autoUpdate: true, roles: { extractor: { enabled: true } } };
    global.fetch = jest.fn(async (url, { body } = {}) => url.endsWith('config/get')
        ? response({ config: activeConfig, stories: [] })
        : response({ locator: JSON.parse(body).locator, enabled: true, health: { pending: 1 }, operations: [] }));
    schedule();
    expect(delay()).toBe(1500);
    for (const seconds of [15, 30, 60, 120, 120]) {
        await tick();
        expect(delay()).toBe(seconds * 1000);
    }
    schedule();
    expect(delay()).toBe(1500);
    const inspectCount = fetch.mock.calls.length;
    generation++;
    await tick();
    expect(fetch.mock.calls).toHaveLength(inspectCount);
});

test('manual hiding stays available during a memory update and off remains disabled', async () => {
    mewmory.busy = true;
    expect(manualHideDisabled({ enabled: true })).toBe(false);
    expect(manualHideDisabled({ enabled: false })).toBe(true);
    const source = await readFile(new URL('../public/scripts/mewmory/ui.js', import.meta.url), 'utf8');
    expect(source).toContain('{ disabled: manualHideDisabled(view) }');
});

async function holdInspectionThenAct(action) {
    const stale = refreshMewmory();
    await settle();
    expect(inspects).toBe(1);

    const acting = act(() => action('job-old'));
    await settle();
    const heldInspects = inspects;

    gate.resolve();
    await Promise.all([acting, stale]);
    return { heldInspects };
}

test('a held inspection cannot answer the panel refresh after a job retry', async () => {
    const { heldInspects } = await holdInspectionThenAct(retryJob);
    expect(retryJob).toHaveBeenCalledWith('job-old');
    expect(heldInspects).toBe(2);
    expect(mewmory.view.operations[0].state).toBe('queued');
    expect(mewmory.busy).toBe(true);
    expect(mewmory.error).toBe('');
});

test('a held inspection cannot answer the panel refresh after a job dismiss', async () => {
    const { heldInspects } = await holdInspectionThenAct(dismissJob);
    expect(dismissJob).toHaveBeenCalledWith('job-old');
    expect(heldInspects).toBe(2);
    expect(mewmory.view.operations[0].state).toBe('queued');
    expect(mewmory.busy).toBe(true);
    expect(mewmory.error).toBe('');
});

test('earlier versions mark the words that were added and removed', async () => {
    const { wordChanges } = await import('../public/scripts/mewmory/ui.js');
    expect(wordChanges('Mara accepted the gift.', 'Mara accepted the gift.')).toEqual([['same', 'Mara accepted the gift.']]);
    const parts = wordChanges('Mara accepted the gift.', 'Mara quietly accepted the parcel.');
    expect(parts.filter(([type]) => type !== 'removed').map(([, text]) => text).join('')).toBe('Mara quietly accepted the parcel.');
    expect(parts.filter(([type]) => type !== 'added').map(([, text]) => text).join('')).toBe('Mara accepted the gift.');
    expect(parts.filter(([type]) => type === 'added').map(([, text]) => text.trim())).toEqual(['quietly', 'parcel.']);
    expect(parts.filter(([type]) => type === 'removed').map(([, text]) => text.trim())).toEqual(['gift.']);
    expect(wordChanges('', 'New text')).toEqual([['added', 'New text']]);
    const long = Array.from({ length: 700 }, (_, index) => 'word' + index).join(' ');
    expect(wordChanges(long, long + ' more')).toEqual([['removed', long], ['added', long + ' more']]);
});

test('the update estimate says what will be read and warns about the daily limit', async () => {
    const { estimateText } = await import('../public/scripts/mewmory/ui.js');
    expect(estimateText({ messages: 0 })).toEqual(['Nothing is waiting. Every message in this chat already has its memories.']);
    const first = estimateText({ messages: 1, batches: 1, messageTokens: 900, tokens: null, enabled: true, overLimit: false });
    expect(first[0]).toBe('1 message to read in about 1 model request.');
    expect(first[1]).toMatch(/^The messages add up to about .*real figure is higher\.$/);
    const later = estimateText({ messages: 24, batches: 2, messageTokens: 5000, tokens: 2200, enabled: false, overLimit: true });
    expect(later[0]).toBe('24 messages to read in about 2 model requests.');
    expect(later[1]).toMatch(/^Expected use: about .*earlier updates in this chat\.$/);
    expect(later).toContain('This would go past your daily token limit. Updates you start yourself still run.');
    expect(later.some(line => line.startsWith('Facts and events is switched off'))).toBe(true);
});

test('a refresh of the chat already on screen does not flash the loading state', async () => {
    initMewmory();
    gate.resolve();
    await refreshMewmory();
    expect(mewmory.view.revision).toBe(1);

    const loadingStates = [];
    const record = () => loadingStates.push(mewmory.loading);
    global.window.addEventListener('mewmory:updated', record);
    try {
        await refreshMewmory();
    } finally {
        global.window.removeEventListener('mewmory:updated', record);
    }
    expect(loadingStates).not.toContain(true);
    expect(mewmory.loading).toBe(false);
    expect(mewmory.view.revision).toBe(2);
});

test('the config and the chat inspection are requested together', async () => {
    initMewmory();
    const configGate = Promise.withResolvers();
    const requested = [];
    global.fetch = jest.fn(async (url, { body } = {}) => {
        const route = url.endsWith('config/get') ? 'config/get' : url.split('/').at(-1);
        requested.push(route);
        if (route === 'config/get') {
            await configGate.promise;
            return response({ config, stories: [] });
        }
        return response({ locator: JSON.parse(body).locator, enabled: true, revision: 5, health: { pending: 0 }, operations: [] });
    });
    const refresh = refreshMewmory();
    await settle();
    expect(requested).toEqual(['config/get', 'inspect']);
    configGate.resolve();
    await refresh;
});

test('a waiting poll stops while the page is hidden and resumes when shown', async () => {
    initMewmory();
    const schedule = on.mock.calls.filter(([event]) => event === 'MESSAGE_EDITED').at(-1)[1];
    schedule();
    document.visibilityState = 'hidden';
    const callsBefore = fetch.mock.calls.length;
    await global.window.setTimeout.mock.lastCall[0]();
    expect(fetch.mock.calls).toHaveLength(callsBefore);
    document.visibilityState = 'visible';
    global.window.dispatchEvent(new Event('visibilitychange'));
    expect(global.window.setTimeout).toHaveBeenCalled();
});

test('a file with every chat restores only the memories that belong to this chat', async () => {
    const { pickRestoreBackup } = await import('../public/scripts/mewmory/ui.js');
    const single = { format: 'mewmory-export-1', state: { storyId: 's1' } };
    expect(pickRestoreBackup(single, { storyId: 'other' })).toBe(single);
    const all = { format: 'mewmory-export-all-1', exportedAt: 9, chats: [
        { locator: { chat: 'A' }, exportedAt: 5, state: { storyId: 's1', branchId: 'b1' } },
        { locator: { chat: 'B' }, state: { storyId: 's2', branchId: 'b2' } },
    ] };
    expect(pickRestoreBackup(all, { storyId: 's1', branchId: 'b1' })).toEqual({ format: 'mewmory-export-1', exportedAt: 5, state: all.chats[0].state });
    expect(pickRestoreBackup(all, { storyId: 'x', branchId: 'y', locator: { chat: 'B' } })).toEqual({ format: 'mewmory-export-1', exportedAt: 9, state: all.chats[1].state });
    expect(() => pickRestoreBackup(all, { storyId: 'x', branchId: 'y', locator: { chat: 'C' } })).toThrow('This file has no memories for this chat.');
});

const heldChat = () => chat.push({ name: 'Mara', is_user: false, is_system: false, mes: 'a', mewmory_id: 'm0', extra: {} },
    { name: 'Mara', is_user: false, is_system: true, mes: 'b', mewmory_id: 'm1', extra: { mewmoryKeepHidden: true } },
    { name: 'Mara', is_user: false, is_system: false, mes: 'c', mewmory_id: 'm2', extra: {} });
const showRow = (index, id) => ({ index, key: { id }, from: [true, true], to: [false, false] });
// Every held message the file shows, as the route answers: the visible ones and the last one too.
const heldWrite = { count: 3, settings: [], rows: [showRow(0, 'm0'), showRow(1, 'm1'), showRow(2, 'm2')], tail: { id: 'm2' }, append: [] };
const carriedWrite = { ...heldWrite, rows: [showRow(1, 'm1')] };
const heldServer = review => jest.fn(async (url, { body } = {}) => {
    if (url.endsWith('config/get')) return response({ config, stories: [] });
    if (url.endsWith('inspect')) return response({ locator: JSON.parse(body).locator, enabled: true, revision: 5, operations: [],
        health: { pending: 0, pendingReview: review.count, pendingReviews: review.count ? [{ id: review.id, status: 'pending' }] : [] } });
    if (url.endsWith('review/show')) return response(review.answer ?? { write: heldWrite, shown: 3, hidden: 0 });
    return response({});
});
const asked = () => fetch.mock.calls.filter(([url]) => url.endsWith('review/show')).length;

test('a held review is shown through the server once, never during a reply or while a copy of the chat is held', async () => {
    initMewmory();
    heldChat();
    global.fetch = heldServer({ count: 1, id: 'r1' });
    carryServerWrites.mockClear();
    refreshCurrentChatFromSaved.mockClear();
    global.document.body = { dataset: { generating: 'true' } };
    await refreshMewmory(undefined, { force: true });
    await settle();
    expect(asked()).toBe(0);
    delete global.document.body.dataset.generating;
    holds.held = true;
    await refreshMewmory(undefined, { force: true });
    await settle();
    expect(asked()).toBe(0);
    holds.held = false;
    await refreshMewmory(undefined, { force: true });
    await settle();
    expect(asked()).toBe(1);
    expect(carryServerWrites).toHaveBeenCalledWith([carriedWrite]);
    expect(refreshCurrentChatFromSaved).toHaveBeenCalledTimes(1);
    await refreshMewmory(undefined, { force: true });
    await settle();
    expect(asked()).toBe(1);
    delete global.document.body;
});

test('a reply that starts first takes held messages into the chat in place and reads the chat only after it', async () => {
    initMewmory();
    heldChat();
    const review = { count: 0, id: 'r2' };
    global.fetch = heldServer(review);
    carryServerWrites.mockClear();
    refreshCurrentChatFromSaved.mockClear();
    await refreshMewmory(undefined, { force: true });
    await settle();
    expect(asked()).toBe(0);
    const started = on.mock.calls.filter(([event]) => event === 'GENERATION_STARTED').map(([, listener]) => listener);
    expect(started.map(listener => listener('normal', {}, true))).toEqual([undefined]);
    expect(started.map(listener => listener('impersonate', {}, false))).toEqual([undefined]);
    await Promise.all(started.map(listener => listener('normal', {}, false)));
    expect(asked()).toBe(1);
    expect(carryServerWrites).toHaveBeenCalledWith([carriedWrite]);
    expect(refreshCurrentChatFromSaved).not.toHaveBeenCalled();
    review.count = 1;
    await refreshMewmory(undefined, { force: true });
    await settle();
    expect(refreshCurrentChatFromSaved).toHaveBeenCalledTimes(1);
});

test('a read that fails after the carry is tried again, though nothing is hidden on the page any more', async () => {
    initMewmory();
    heldChat();
    global.fetch = heldServer({ count: 1, id: 'r3' });
    carryServerWrites.mockClear();
    refreshCurrentChatFromSaved.mockClear();
    carryServerWrites.mockImplementationOnce(() => {
        Object.assign(chat[1], { is_system: false, extra: {} });
        return true;
    });
    refreshCurrentChatFromSaved.mockImplementationOnce(async () => { throw new Error('The saved chat is not ready to display.'); });
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    global.window.setTimeout.mockClear();
    await refreshMewmory(undefined, { force: true });
    await settle();
    expect(asked()).toBe(1);
    expect(refreshCurrentChatFromSaved).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledTimes(1);
    const retry = global.window.setTimeout.mock.calls.find(([, wait]) => wait === 15000);
    expect(retry).toBeDefined();
    retry[0]();
    await settle();
    expect(asked()).toBe(2);
    expect(refreshCurrentChatFromSaved).toHaveBeenCalledTimes(2);
    expect(carryServerWrites).toHaveBeenCalledTimes(1);
    warn.mockRestore();
});

test('while held messages may need showing, a due update is checked every 1.5 s until seen, then every 5 s for 2 minutes, a busy failure only slowly', async () => {
    initMewmory();
    heldChat();
    let now = 1000000;
    const clock = jest.spyOn(Date, 'now').mockImplementation(() => now);
    const tick = () => global.window.setTimeout.mock.lastCall[0]();
    const delay = () => global.window.setTimeout.mock.lastCall[1];
    const schedule = on.mock.calls.filter(([event]) => event === 'MESSAGE_EDITED').at(-1)[1];
    const activeConfig = { ...config, autoUpdate: true, roles: { extractor: { enabled: true } } };
    const health = { pending: 1, processing: null };
    global.fetch = jest.fn(async (url, { body } = {}) => url.endsWith('config/get')
        ? response({ config: activeConfig, stories: [] })
        : response({ locator: JSON.parse(body).locator, enabled: true, health, operations: [] }));
    schedule();
    expect(delay()).toBe(1500);
    await tick();
    expect(delay()).toBe(1500);
    // Up to 35 s after the news the quick checks go on; then an update that starts late is looked for every 5 s,
    // until 2 min 35 s after the news; then only the slow checks.
    now += 34000;
    await tick();
    expect(delay()).toBe(1500);
    now += 2000;
    await tick();
    expect(delay()).toBe(5000);
    now += 118000;
    await tick();
    expect(delay()).toBe(5000);
    now += 2000;
    await tick();
    expect(delay()).toBe(15000);
    // A tab that comes back reads at once.
    global.window.dispatchEvent(new Event('visibilitychange'));
    expect(delay()).toBe(0);
    // News of the chat starts the quick checks again; once an update has been seen they stop.
    schedule();
    await tick();
    expect(delay()).toBe(1500);
    health.processing = { id: 'p0', status: 'complete', finishedAt: now };
    await tick();
    expect(delay()).toBe(5000);
    // A busy service failed it. The server retries only after about ten minutes, so only the slow checks go on.
    health.processing = { id: 'p1', status: 'failed', busy: true, retryAt: now + 60000, finishedAt: now };
    await tick();
    expect(delay()).toBe(15000);
    await tick();
    expect(delay()).toBe(30000);
    now += 600000;
    health.processing = { id: 'p2', status: 'complete', finishedAt: now };
    await tick();
    expect(delay()).toBe(60000);
    clock.mockRestore();
});

test('an answer the page cannot carry makes it read the saved chat instead', async () => {
    initMewmory();
    heldChat();
    global.fetch = heldServer({ count: 1, id: 'r5', answer: { write: null, shown: 1, hidden: 0 } });
    carryServerWrites.mockClear();
    refreshCurrentChatFromSaved.mockClear();
    await refreshMewmory(undefined, { force: true });
    await settle();
    expect(asked()).toBe(1);
    expect(carryServerWrites).not.toHaveBeenCalled();
    expect(refreshCurrentChatFromSaved).toHaveBeenCalledTimes(1);
});

test('an answer that keeps reporting hidden messages is asked about again ever more slowly, up to every 15 s', async () => {
    initMewmory();
    heldChat();
    global.fetch = heldServer({ count: 1, id: 'r6', answer: { write: null, shown: 0, hidden: 1 } });
    global.window.setTimeout.mockClear();
    await refreshMewmory(undefined, { force: true });
    await settle();
    const waits = [];
    for (let attempt = 0; attempt < 5; attempt++) {
        const [retry, wait] = global.window.setTimeout.mock.lastCall;
        waits.push(wait);
        retry();
        await settle();
    }
    expect(asked()).toBe(6);
    expect(waits).toEqual([1500, 3000, 6000, 12000, 15000]);
});

test('panelStatus shows busy Working... while an action runs even when Mewmory is off or up to date', () => {
    expect(panelStatus({ enabled: false, running: true })).toEqual({ text: 'Working...', state: 'busy' });
    expect(panelStatus({ enabled: true, extractorOn: true, readyStatus: 'Up to date', running: true }))
        .toEqual({ text: 'Working...', state: 'busy' });
    expect(panelStatus({ enabled: false, running: false })).toEqual({ text: 'Off', state: 'off' });
    expect(panelStatus({ error: 'Sync failed.', running: true })).toEqual({ text: 'Sync failed.', state: 'error' });
    expect(panelStatus({ loading: true, running: true })).toEqual({ text: 'Loading this chat’s memory…', state: 'busy' });
    expect(panelStatus({ busy: true, running: true })).toEqual({ text: 'Updating memories…', state: 'busy' });
    expect(panelStatus({ preparing: true, running: true })).toEqual({ text: 'Updating memories…', state: 'busy' });
});

test('unclear details keep the ready dot, while a waiting message or a real failure keeps its warning', () => {
    const calm = { enabled: true, extractorOn: true, readyStatus: 'Messages read. 2 unclear details set aside.' };
    expect(panelStatus(calm)).toEqual({ text: 'Messages read. 2 unclear details set aside.', state: 'ready' });
    expect(panelStatus({ ...calm, waiting: true }).state).toBe('warning');
    expect(panelStatus({ ...calm, extractorOn: false }).state).toBe('warning');
    expect(panelStatus({ ...calm, error: 'The model service could not be reached.' }))
        .toEqual({ text: 'The model service could not be reached.', state: 'error' });
});

test('switching tabs while an earlier tab refresh is in flight does not block the later tab', async () => {
    initMewmory();
    const first = switchTab('archive');
    await settle();
    expect(inspects).toBe(1);
    expect(mewmory.filters.kind).toBe('objective');

    const second = switchTab('pawspective');
    await settle();
    expect(inspects).toBe(2);
    expect(mewmory.filters.kind).toBe('interview');

    gate.resolve();
    await Promise.all([first, second]);
    expect(mewmory.view.revision).toBe(2);
    expect(mewmory.filters.kind).toBe('interview');
});

const eventListener = name => on.mock.calls.filter(([event]) => event === name).at(-1)[1];

async function withReviewTimers(run) {
    let nextTimerId = 1;
    global.window.setTimeout.mockImplementation(() => nextTimerId++);
    try {
        return await run();
    } finally {
        chat.splice(0);
        chatId = 'first';
        global.fetch = jest.fn(async () => response({}));
        global.window.setTimeout.mockReset();
        global.window.clearTimeout.mockReset();
        eventListener('CHAT_CHANGED')?.('first');
        await settle();
    }
}

async function reachReviewBackoff(review, attempts = 5) {
    generation++;
    chat.splice(0);
    heldChat();
    global.fetch = heldServer(review);
    global.window.setTimeout.mockClear();
    await refreshMewmory(undefined, { force: true });
    await settle();
    const waits = [];
    for (let attempt = 0; attempt < attempts; attempt++) {
        const [retry, wait] = global.window.setTimeout.mock.lastCall;
        waits.push(wait);
        retry();
        await settle();
    }
    const [retryFn, retryWait] = global.window.setTimeout.mock.lastCall;
    const pendingRetryId = global.window.setTimeout.mock.results.at(-1).value;
    return { waits, retryFn, retryWait, pendingRetryId };
}

test('switching chats resets review-hold backoff and cancels any pending retry timer', async () => {
    initMewmory();
    await withReviewTimers(async () => {
        const { waits, pendingRetryId } = await reachReviewBackoff({ count: 1, id: 'r6', answer: { write: null, shown: 0, hidden: 1 } });
        expect(waits).toEqual([1500, 3000, 6000, 12000, 15000]);
        expect(global.window.setTimeout.mock.lastCall[1]).toBe(15000);

        chatId = 'second';
        global.window.clearTimeout.mockClear();
        global.window.setTimeout.mockClear();
        eventListener('CHAT_CHANGED')('second');
        await settle();

        expect(global.window.clearTimeout).toHaveBeenCalledWith(pendingRetryId);
        expect(global.window.setTimeout.mock.lastCall[1]).toBe(1500);

        global.window.setTimeout.mock.lastCall[0]();
        await settle();
        expect(global.window.setTimeout.mock.lastCall[1]).toBe(3000);
    });
});

test('same-chat saved-tail reloads preserve review-hold backoff and pending retry timer', async () => {
    initMewmory();
    await withReviewTimers(async () => {
        const { retryFn, retryWait, pendingRetryId } = await reachReviewBackoff({ count: 1, id: 'r6', answer: { write: null, shown: 0, hidden: 1 } });
        expect(retryWait).toBe(15000);

        global.window.clearTimeout.mockClear();
        global.window.setTimeout.mockClear();
        eventListener('CHAT_CHANGED')('first', { sameChat: true });
        await settle();
        expect(global.window.clearTimeout).not.toHaveBeenCalledWith(pendingRetryId);

        retryFn();
        await settle();
        expect(global.window.setTimeout.mock.lastCall[1]).toBe(15000);

        const [nextRetryFn] = global.window.setTimeout.mock.lastCall;
        global.fetch = heldServer({ count: 1, id: 'r6', answer: { write: null, shown: 1, hidden: 1 } });
        refreshCurrentChatFromSaved.mockImplementationOnce(async () => {
            eventListener('CHAT_CHANGED')('first', { sameChat: true });
        });
        global.window.setTimeout.mockClear();
        nextRetryFn();
        await settle();
        expect(global.window.setTimeout.mock.lastCall[1]).toBe(15000);
    });
});

test('chat rename, workspace toggle, review-set change, unannounced generation bump, and hidden: 0 completion reset backoff and cancel pending retry', async () => {
    initMewmory();
    await withReviewTimers(async () => {
        const hiddenAnswer = { write: null, shown: 0, hidden: 1 };

        // CHAT_RENAMED
        {
            const { pendingRetryId } = await reachReviewBackoff({ count: 1, id: 'r6', answer: hiddenAnswer });
            global.window.clearTimeout.mockClear();
            global.window.setTimeout.mockClear();
            eventListener('CHAT_RENAMED')();
            await settle();
            expect(global.window.clearTimeout).toHaveBeenCalledWith(pendingRetryId);
            expect(global.window.setTimeout.mock.lastCall[1]).toBe(1500);
        }

        // Workspace state toggle
        {
            const { pendingRetryId } = await reachReviewBackoff({ count: 1, id: 'r6', answer: hiddenAnswer });
            global.window.clearTimeout.mockClear();
            global.window.setTimeout.mockClear();
            global.window.dispatchEvent(new Event('sb:conversation-workspace-state-changed'));
            await settle();
            expect(global.window.clearTimeout).toHaveBeenCalledWith(pendingRetryId);
            expect(global.window.setTimeout.mock.lastCall[1]).toBe(1500);
        }

        // Pending review set change in same chat and same generation
        {
            const { pendingRetryId } = await reachReviewBackoff({ count: 1, id: 'r6', answer: hiddenAnswer });
            global.fetch = heldServer({ count: 1, id: 'r7', answer: hiddenAnswer });
            global.window.clearTimeout.mockClear();
            global.window.setTimeout.mockClear();
            await refreshMewmory(undefined, { force: true });
            await settle();
            expect(global.window.clearTimeout).toHaveBeenCalledWith(pendingRetryId);
            expect(global.window.setTimeout.mock.lastCall[1]).toBe(1500);
        }

        // Unannounced generation++ without CHAT_CHANGED
        {
            const { pendingRetryId } = await reachReviewBackoff({ count: 1, id: 'r6', answer: hiddenAnswer });
            generation++;
            global.window.clearTimeout.mockClear();
            global.window.setTimeout.mockClear();
            await refreshMewmory(undefined, { force: true });
            await settle();
            expect(global.window.clearTimeout).toHaveBeenCalledWith(pendingRetryId);
            expect(global.window.setTimeout.mock.lastCall[1]).toBe(1500);

            global.window.setTimeout.mock.lastCall[0]();
            await settle();
            expect(global.window.setTimeout.mock.lastCall[1]).toBe(3000);
        }

        // hidden <= 0 completion while reviewStillHiddenKey matches and a 3000 ms timer is pending
        {
            const { retryWait, pendingRetryId } = await reachReviewBackoff({ count: 1, id: 'r6', answer: hiddenAnswer }, 1);
            expect(retryWait).toBe(3000);
            global.fetch = heldServer({ count: 1, id: 'r6', answer: { write: null, shown: 0, hidden: 0 } });
            global.window.clearTimeout.mockClear();
            await refreshMewmory(undefined, { force: true });
            await settle();
            expect(global.window.clearTimeout).toHaveBeenCalledWith(pendingRetryId);
        }
    });
});

test('mid-read chat switch does not clobber backoff or re-arm a stale timer', async () => {
    initMewmory();
    await withReviewTimers(async () => {
        heldChat();
        const review = { count: 1, id: 'r6', answer: { write: null, shown: 1, hidden: 1 } };
        global.fetch = heldServer(review);
        const readGate = Promise.withResolvers();
        refreshCurrentChatFromSaved.mockImplementationOnce(() => readGate.promise);

        await refreshMewmory(undefined, { force: true });
        await settle();

        chatId = 'second';
        eventListener('CHAT_CHANGED')('second');
        await settle();

        global.window.setTimeout.mockClear();
        readGate.resolve();
        await settle();
        expect(global.window.setTimeout).not.toHaveBeenCalled();

        review.answer = { write: null, shown: 0, hidden: 1 };
        await refreshMewmory(undefined, { force: true });
        await settle();
        expect(global.window.setTimeout.mock.lastCall[1]).toBe(1500);
    });
});

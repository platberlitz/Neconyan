/* eslint-disable playwright/no-standalone-expect -- Jest test.each tables are not Playwright tests. */
import { describe, expect, jest, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { parse } from 'acorn';
import { createHash, randomUUID } from 'node:crypto';
import { getChatBackupSaveOptions } from '../public/scripts/chat-backup-sequence.js';
import { beginChatNameCommit, getPendingChatNameCommit } from '../public/scripts/chat-label.js';
import { getDebouncedChatSaveAbortReason, getQueuedChatSaveAbortReason } from '../public/scripts/chat-save-guard.js';
import { beginRoleplaySave, bindRoleplayAccount, confirmRoleplayOverwrite, finishRoleplaySave, parseRoleplayRead, rememberRoleplayRead, roleplayAccountStamp, sendRoleplaySave } from '../public/scripts/roleplay-save-chain.js';
import { digestMessageFingerprints, fingerprintMessages } from '../public/scripts/chat-patch-save.js';
import { chatSaveNoticeKey, groupChatSaveNoticeKey } from '../public/scripts/save-failure-notices.js';
import { formatLocaleSlots } from '../public/scripts/localization-format.js';
import { uiText } from '../public/scripts/ui-text.js';
import { loadSaveFailureWording } from './save-failure-wording-vm.js';

const sources = Object.fromEntries(['script.js', 'scripts/extensions.js', 'scripts/group-chats.js', 'scripts/utils.js'].map(file => {
    const source = readFileSync(new URL(`../public/${file}`, import.meta.url), 'utf8');
    return [file, { source, ast: parse(source, { ecmaVersion: 'latest', sourceType: 'module' }) }];
}));

// The host's lifecycle tests also execute extracted declarations to avoid booting the browser bundle.
function load(context, file, names) {
    const { source, ast } = sources[file];
    for (const name of names) {
        const node = ast.body.map(node => node.declaration ?? node).find(node => node.id?.name === name);
        if (!node) throw new Error(`Missing declaration: ${name}`);
        vm.runInContext(source.slice(node.start, node.end), context);
    }
}

function saveContext(group = false) {
    const context = vm.createContext({
        console: { error: jest.fn(), warn: jest.fn() },
        selected_group: group ? 'group' : null,
        saveChat: jest.fn(async () => true),
        saveGroupChat: jest.fn(async () => true),
        cancelDebouncedChatSave: jest.fn(),
        cancelDebouncedMetadataSave: jest.fn(),
        setChatSaveActive: jest.fn(),
        saveTokenCache: jest.fn(async () => {}),
        saveItemizedPrompts: jest.fn(async () => {}),
        getCurrentChatId: () => 'story',
        chatGeneration: 1, getChatGeneration: () => 1,
        getChatBackupSaveOptions, getQueuedChatSaveAbortReason, uuidv4: randomUUID,
        getPendingChatNameCommit, fingerprintMessages, digestMessageFingerprints,
        latestChatSave: null,
    });
    load(context, 'script.js', ['chatSaveFingerprint', 'saveChatConditional', 'saveMetadata']);
    return context;
}

function loadQueuedSaveRuntime(context, group = false) {
    const account = { accountId: randomUUID(), dataEpoch: 1 };
    const source = { instanceId: randomUUID(), revision: 1, rawHash: 'a'.repeat(64) };
    bindRoleplayAccount(randomUUID(), account);
    bindRoleplayAccount('story-test', account);
    rememberRoleplayRead(group ? { group: true, chat: 'story' } : { group: false, avatar: 'story.png', chat: 'story' }, { account, source });
    Object.assign(context, {
        activeGenerationRun: null,
        beginRoleplaySave, confirmRoleplayOverwrite, finishRoleplaySave, parseRoleplayRead, roleplayAccountStamp, sendRoleplaySave,
        getCurrentUserHandle: () => 'story-test', refreshCsrfToken: jest.fn(),
        getRequestHeaders: () => ({}), compressRequest: async request => request,
        fetchWithCsrfRetry: async (url, build) => context.fetch(url, await build()),
        chatSaveNoticeKey, groupChatSaveNoticeKey, clearSaveFailureNotice: jest.fn(),
        showSaveFailureNotice: (_key, message, title) => context.toastr.error(message, title),
    });
    loadSaveFailureWording(context);
    load(context, 'script.js', ['roleplayRequestHeaders', 'requestRoleplayChat', 'saveRoleplayChatRequest']);
    load(context, group ? 'scripts/group-chats.js' : 'script.js', group ? ['saveGroupChat', 'saveGroupChatImmediately'] : ['saveChat', 'saveChatImmediately']);
    return { account, source, acknowledge(init) {
        const request = JSON.parse(init.body);
        return { ok: true, status: 200, json: async () => ({ ok: true, integrity: 'saved', roleplay: {
            account, operationKey: request.roleplay.operationKey, changed: true,
            source: { ...request.roleplay.source, revision: request.roleplay.source.revision + 1,
                rawHash: createHash('sha256').update(init.body).digest('hex') },
        } }) };
    } };
}

function navigationContext(context = saveContext()) {
    const timers = new Set();
    context.console.debug = jest.fn();
    Object.assign(context, {
        timers, setTimeout: callback => { timers.add(callback); return callback; }, clearTimeout: callback => timers.delete(callback),
        DEFAULT_SAVE_EDIT_TIMEOUT: 1, debounce_timeout: { relaxed: 1 },
        chatSaveTimeout: null, pendingChatSave: null, debouncedChatSave: null,
        saveMetadataTimeout: null, pendingMetadataSave: null,
        this_chid: context.selected_group ? undefined : 0, getCurrentUserHandle: () => 'story-test',
        getContext: () => ({
            groupId: context.selected_group, characterId: context.this_chid, chatId: context.getCurrentChatId(),
            getCurrentUserHandle: context.getCurrentUserHandle, saveMetadata: context.saveMetadata,
        }),
        getDebouncedChatSaveAbortReason, waitForQueuedChatSaves: jest.fn(), waitForQueuedGroupChatSaves: jest.fn(),
        flushCharacterSaveDebounced: jest.fn(async () => true),
        toastr: { error: jest.fn() }, t: strings => strings.join(''),
    });
    load(context, 'script.js', ['getChatGeneration', 'captureChatRenderValidity', 'saveChatDebounced', 'cancelDebouncedChatSave',
        'hasPendingChatSave', 'runDebouncedChatSave', 'drainDebouncedChatSave', 'flushPendingChatSavesForNavigation']);
    load(context, 'scripts/extensions.js', ['saveMetadataDebounced', 'cancelDebouncedMetadataSave', 'hasPendingMetadataSave', 'flushDebouncedMetadataSave']);
    return context;
}

describe('saving debounced edits before switching chats', () => {
    test.each([false, true])('waits for automatic naming and accepts only a filename change (character changed: %s)', async changed => {
        const context = navigationContext();
        const naming = Promise.withResolvers();
        context.getPendingChatNameCommit = () => naming.promise;
        const navigation = context.flushPendingChatSavesForNavigation();
        await new Promise(resolve => setImmediate(resolve));
        expect(context.waitForQueuedChatSaves).not.toHaveBeenCalled();
        context.getCurrentChatId = () => 'renamed';
        if (changed) context.this_chid++;
        naming.resolve({ from: 'story', to: 'renamed' });
        await expect(navigation).resolves.toBe(!changed);
        expect(context.saveChat).not.toHaveBeenCalled();
    });

    test.each(['saveChatDebounced', 'saveMetadataDebounced'])('saves %s edits made during automatic naming under the new filename', async schedule => {
        const context = navigationContext();
        const naming = Promise.withResolvers();
        context.getPendingChatNameCommit = () => naming.promise;
        const files = [];
        context.saveChat.mockImplementation(async () => {
            files.push(context.getCurrentChatId());
            return true;
        });
        const navigation = context.flushPendingChatSavesForNavigation();
        context[schedule]();
        context.getCurrentChatId = () => 'renamed';
        naming.resolve({ from: 'story', to: 'renamed' });
        await expect(navigation).resolves.toBe(true);
        expect(files).toEqual(['renamed']);
        expect(context.saveChat).toHaveBeenCalledWith({ throwOnError: true });
        expect(context.timers.size).toBe(0);
    });

    test.each(['before release', 'after release'])('a switch %s follows the confirmed rename even when the pointer already moved', async timing => {
        const context = navigationContext();
        const release = beginChatNameCommit();
        context.saveMetadataDebounced();
        context.getCurrentChatId = () => 'renamed';
        const waiting = timing === 'before release' && context.flushPendingChatSavesForNavigation();
        release({ from: 'story', to: 'renamed' });
        await expect(waiting || context.flushPendingChatSavesForNavigation()).resolves.toBe(true);
        expect(context.saveChat).toHaveBeenCalledTimes(1);
        expect(context.saveChat).toHaveBeenCalledWith({ throwOnError: true });
        expect(context.timers.size).toBe(0);
    });

    for (const schedule of ['saveChatDebounced', 'saveMetadataDebounced']) {
        test.each(['before', 'after'])('a %s-pointer timer for ' + schedule + ' shares a refused save and retries under the new name', async timing => {
            const context = navigationContext();
            const release = beginChatNameCommit();
            context.saveChat.mockResolvedValueOnce(false);
            context[schedule]();
            const [fire] = context.timers;
            if (timing === 'after') context.getCurrentChatId = () => 'renamed';
            const timer = fire();
            context.getCurrentChatId = () => 'renamed';
            const navigation = context.flushPendingChatSavesForNavigation();
            const earlyWrites = context.saveChat.mock.calls.length;
            release({ from: 'story', to: 'renamed' });
            expect(earlyWrites).toBe(0);
            await expect(Promise.all([timer, navigation])).resolves.toEqual([false, false]);
            expect(context.saveChat).toHaveBeenCalledTimes(1);
            await expect(context.flushPendingChatSavesForNavigation()).resolves.toBe(true);
            expect(context.saveChat).toHaveBeenCalledTimes(2);
            expect(context.saveChat).toHaveBeenLastCalledWith({ throwOnError: true });
        });
    }

    test('a cancelled timer waiting on naming cannot take the place of the new edit', async () => {
        const context = navigationContext();
        const release = beginChatNameCommit();
        context.saveMetadataDebounced();
        const [fire] = context.timers;
        const timer = fire();
        context.saveMetadataDebounced();
        context.saveChatDebounced({ deferBackup: true });
        context.getCurrentChatId = () => 'renamed';
        const navigation = context.flushPendingChatSavesForNavigation();
        release({ from: 'story', to: 'renamed' });
        await timer;
        await expect(navigation).resolves.toBe(true);
        expect(context.saveChat).toHaveBeenCalledTimes(1);
        expect(context.saveChat).toHaveBeenCalledWith({ throwOnError: true, deferBackup: true });
        expect(context.timers.size).toBe(0);
    });

    test('drains the queues without writing a clean chat and coalesces both timers into one strict save', async () => {
        const context = navigationContext();
        await expect(context.flushPendingChatSavesForNavigation()).resolves.toBe(true);
        expect(context.saveChat).not.toHaveBeenCalled();
        expect(context.waitForQueuedChatSaves).toHaveBeenCalledTimes(1);
        expect(context.waitForQueuedGroupChatSaves).toHaveBeenCalledTimes(1);
        context.saveChatDebounced({ throwOnError: false, deferBackup: true });
        context.saveMetadataDebounced();
        await expect(context.flushPendingChatSavesForNavigation()).resolves.toBe(true);
        expect(context.timers.size).toBe(0);
        expect(context.saveChat).toHaveBeenCalledWith({ throwOnError: true, deferBackup: true });
        await expect(context.flushPendingChatSavesForNavigation()).resolves.toBe(true);
        expect(context.saveChat).toHaveBeenCalledTimes(1);
    });

    test.each([true, false])('shares a fired metadata timer across both switches (saved: %s)', async saved => {
        const context = navigationContext();
        const write = Promise.withResolvers();
        context.saveChat.mockReturnValueOnce(write.promise);
        context.saveMetadataDebounced();
        const [fire] = context.timers;
        const saving = fire();
        const first = context.flushPendingChatSavesForNavigation();
        const second = context.flushPendingChatSavesForNavigation();
        await new Promise(resolve => setImmediate(resolve));
        expect(context.flushCharacterSaveDebounced).not.toHaveBeenCalled();
        write.resolve(saved);
        await expect(Promise.all([saving, first, second])).resolves.toEqual([saved, saved, saved]);
        expect(context.saveChat).toHaveBeenCalledTimes(1);
        await expect(context.flushPendingChatSavesForNavigation()).resolves.toBe(true);
        expect(context.saveChat).toHaveBeenCalledTimes(saved ? 1 : 2);
    });

    test('a rejected message save stops all waiting switches and the next attempt retries once', async () => {
        const context = navigationContext();
        context.saveChat.mockRejectedValueOnce(new Error('refused'));
        context.saveChatDebounced({ allowShrink: true });
        const first = context.flushPendingChatSavesForNavigation();
        const second = context.flushPendingChatSavesForNavigation();
        await expect(Promise.all([first, second])).resolves.toEqual([false, false]);
        expect(context.saveChat).toHaveBeenCalledTimes(1);
        await expect(context.flushPendingChatSavesForNavigation()).resolves.toBe(true);
        expect(context.saveChat).toHaveBeenCalledTimes(2);
        expect(context.saveChat).toHaveBeenLastCalledWith({ allowShrink: true, throwOnError: true });
    });

    test.each(['saveChat', 'flushCharacterSaveDebounced'])('saves edits made during %s before leaving', async held => {
        const context = navigationContext();
        const write = Promise.withResolvers();
        context[held].mockReturnValueOnce(write.promise);
        context.saveChatDebounced();
        const navigation = context.flushPendingChatSavesForNavigation();
        await new Promise(resolve => setImmediate(resolve));
        expect(context[held]).toHaveBeenCalledTimes(1);
        context.saveMetadataDebounced();
        write.resolve(true);
        await expect(navigation).resolves.toBe(true);
        expect(context.saveChat).toHaveBeenCalledTimes(2);
        expect(context.saveChat).toHaveBeenLastCalledWith({ throwOnError: true });
        expect(context.timers.size).toBe(0);
    });

    test('a generation change invalidates a waiting switch, a failed save and a later timer', async () => {
        const context = navigationContext();
        const write = Promise.withResolvers();
        context.saveChat.mockReturnValueOnce(write.promise);
        context.saveMetadataDebounced();
        const navigation = context.flushPendingChatSavesForNavigation();
        await new Promise(resolve => setImmediate(resolve));
        context.saveChatDebounced();
        context.chatGeneration++;
        write.resolve(false);
        await expect(navigation).resolves.toBe(false);
        for (const fire of context.timers) await fire();
        await expect(context.flushPendingChatSavesForNavigation()).resolves.toBe(true);
        expect(context.saveChat).toHaveBeenCalledTimes(1);
    });

    test('a temporary chat without a file neither blocks the first character nor saves into it', async () => {
        const context = navigationContext();
        context.getCurrentChatId = () => undefined;
        context.saveChatDebounced();
        context.saveMetadataDebounced();
        await expect(context.flushPendingChatSavesForNavigation()).resolves.toBe(true);
        expect(context.flushCharacterSaveDebounced).toHaveBeenCalledTimes(1);
        expect(context.waitForQueuedChatSaves).toHaveBeenCalledTimes(1);
        expect(context.waitForQueuedGroupChatSaves).toHaveBeenCalledTimes(1);
        expect(context.timers.size).toBe(0);
        context.getCurrentChatId = () => 'first';
        await expect(context.flushPendingChatSavesForNavigation()).resolves.toBe(true);
        expect(context.saveChat).not.toHaveBeenCalled();
    });
});

describe('strict host chat saves', () => {
    test.each([false, true])('returns success and forwards strict options (group: %s)', async group => {
        const context = saveContext(group);
        const options = { throwOnError: true, deferBackup: true, allowShrink: true };
        await expect(context.saveMetadata(options)).resolves.toBe(true);
        const helper = group ? context.saveGroupChat : context.saveChat;
        expect(helper).toHaveBeenCalledWith(...(group ? ['group', true, false, true, options] : [options]));
        expect(context.saveItemizedPrompts).toHaveBeenCalledWith('story', { throwOnError: false });
        expect(context.setChatSaveActive).toHaveBeenLastCalledWith(false);
    });

    test('strict prompt persistence reports failure while existing saves retain their default', async () => {
        const context = saveContext();
        const error = new Error('prompt storage unavailable');
        context.saveItemizedPrompts.mockImplementation(async (_id, { throwOnError }) => {
            if (throwOnError) throw error;
        });
        await expect(context.saveChatConditional({ throwOnError: true, throwOnPromptError: true })).rejects.toBe(error);
        await expect(context.saveMetadata({ throwOnError: true })).resolves.toBe(true);
        expect(context.setChatSaveActive).toHaveBeenLastCalledWith(false);
    });

    test.each([false, undefined])('rejects a lower helper refusal (%s), while default callers receive false', async result => {
        for (const group of [false, true]) {
            const context = saveContext(group);
            const helper = group ? context.saveGroupChat : context.saveChat;
            helper.mockResolvedValue(result);
            await expect(context.saveChatConditional({ throwOnError: true })).rejects.toThrow('Chat was not saved');
            await expect(context.saveChatConditional()).resolves.toBe(false);
            expect(context.saveTokenCache).not.toHaveBeenCalled();
            expect(context.setChatSaveActive).toHaveBeenLastCalledWith(false);
        }
    });

    test('preserves the original rejection and the default swallow behaviour', async () => {
        const context = saveContext();
        const error = new Error('network failure');
        context.saveChat.mockRejectedValue(error);
        await expect(context.saveMetadata({ throwOnError: true })).rejects.toBe(error);
        await expect(context.saveMetadata()).resolves.toBe(false);
        expect(context.setChatSaveActive).toHaveBeenLastCalledWith(false);
    });

    test.each(['http', 'integrity', 'missing'])('executes the queued character save through a real %s refusal', async failure => {
        const context = saveContext();
        Object.assign(context, {
            structuredClone, getStandaloneChat: () => null,
            normalizeCharacterChatName: value => String(value ?? '').trim().replace(/\.jsonl$/i, ''),
            chatSaveQueue: Promise.resolve(),
            chat: [{ mes: 'original', extra: {} }],
            chat_metadata: {},
            this_chid: 0,
            characters: [{ name: 'Story', avatar: 'story.png', chat: failure === 'missing' ? '' : 'story' }],
            name2: 'Story',
            neutralCharacterName: 'Assistant',
            cloneChatSavePayload: structuredClone,
            getQueuedChatIntegrityKey: () => 'key',
            applyQueuedChatIntegrity: jest.fn(),
            rememberQueuedChatIntegrity: jest.fn(),
            compressRequest: async value => value,
            getRequestHeaders: () => ({}),
            fetch: jest.fn(),
            Popup: { show: { input: async () => '' } },
            window: { location: { reload: jest.fn() } },
            toastr: { error: jest.fn() },
            t: strings => strings.join(''),
        });
        const { account, source } = loadQueuedSaveRuntime(context);
        context.fetch.mockResolvedValue({ ok: false, status: 400, statusText: 'failure', json: async () => ({ error: failure,
            roleplay: { account, source: { ...source, revision: 2, rawHash: 'b'.repeat(64) } } }) });
        await expect(context.saveMetadata({ throwOnError: true })).rejects.toThrow();
        await expect(context.saveMetadata()).resolves.toBe(false);
        expect(context.saveTokenCache).not.toHaveBeenCalled();
        expect(context.fetch).toHaveBeenCalledTimes(failure === 'missing' ? 0 : 2);
    });

    test.each(['group', 123])('waits for group metadata and rejects its HTTP failure instead of scheduling success: %s', async id => {
        const context = navigationContext(saveContext(true));
        Object.assign(context, {
            structuredClone,
            groupChatSaveQueue: Promise.resolve(),
            formatLocaleSlots, uiText,
            groupMetadataSaveQueue: Promise.resolve(),
            pendingGroupMetadataSaves: new Map(),
            groupSaveStates: new Map(),
            groupBackgroundState: new WeakMap(), queuedGroupMetadataById: new Map(),
            selected_group: String(id),
            groups: [{ id, chat_id: 'story', chats: ['story'] }],
            chat: [{ mes: 'original', extra: {} }],
            chat_metadata: {},
            cloneGroupChatSavePayload: structuredClone,
            applyQueuedGroupChatIntegrity: jest.fn(),
            rememberQueuedGroupChatIntegrity: jest.fn(),
            compressRequest: async value => value,
            getRequestHeaders: () => ({}),
            fetch: jest.fn(),
            saveGroupDebounced: jest.fn(),
        });
        const { acknowledge } = loadQueuedSaveRuntime(context, true);
        const beginChatSave = context.beginRoleplaySave;
        const sendChatSave = context.sendRoleplaySave;
        const finishChatSave = context.finishRoleplaySave;
        Object.assign(context, {
            markGroupSaveDirty: () => 1, groupReadEvidence: new WeakMap(), openingGroupChats: new Map(),
            beginRoleplaySave: (locator, options) => locator.kind === 'group' ? { locator } : beginChatSave(locator, options),
            sendRoleplaySave: async (token, payload, send, vacancy) => {
                if (token.locator.kind !== 'group') return sendChatSave(token, payload, send, vacancy);
                const response = await send(JSON.stringify(payload), { owner: 'story-test' });
                return { ok: response.ok, data: { roleplay: { source: {} } } };
            },
            finishRoleplaySave: token => token?.locator.kind === 'group' ? Promise.resolve() : finishChatSave(token),
        });
        context.fetch.mockImplementation(async (url, init) => url === '/api/groups/edit' ? { ok: false } : acknowledge(init));
        load(context, 'scripts/group-chats.js', ['snapshotGroupMetadata', 'editGroup', '_save']);
        await expect(context.saveMetadata({ throwOnError: true })).rejects.toThrow('Could not save group');
        expect(context.fetch).toHaveBeenCalledWith('/api/chats/group/save', expect.any(Object));
        expect(context.fetch).toHaveBeenCalledWith('/api/groups/edit', expect.any(Object));
        expect(context.saveGroupDebounced).not.toHaveBeenCalled();
        context.fetch.mockClear();
        context.saveMetadataDebounced();
        await expect(context.flushPendingChatSavesForNavigation()).resolves.toBe(false);
        expect(context.fetch.mock.calls.map(([url]) => url)).toEqual(['/api/chats/group/save', '/api/groups/edit']);
        context.fetch.mockClear().mockImplementation(async (url, init) => url === '/api/groups/edit' ? { ok: true } : acknowledge(init));
        await expect(context.flushPendingChatSavesForNavigation()).resolves.toBe(true);
        expect(context.fetch.mock.calls.map(([url]) => url)).toEqual(['/api/chats/group/save', '/api/groups/edit']);
        expect(context.saveGroupDebounced).not.toHaveBeenCalled();
        await expect(context.saveMetadata()).resolves.toBe(true);
        expect(context.saveGroupDebounced).toHaveBeenCalledTimes(typeof id === 'string' ? 1 : 0);
    });

    test('propagates an actual group integrity decline without saving metadata or caches', async () => {
        const context = saveContext(true);
        Object.assign(context, {
            structuredClone, groupChatSaveQueue: Promise.resolve(),
            groups: [{ id: 'group', chat_id: 'story', chats: ['story'] }],
            chat: [{ mes: 'original', extra: {} }], chat_metadata: {},
            cloneGroupChatSavePayload: structuredClone,
            applyQueuedGroupChatIntegrity: jest.fn(),
            fetch: jest.fn(),
            Popup: { show: { input: async () => '' } },
            window: { location: { reload: jest.fn() } },
            t: strings => strings.join(''), editGroup: jest.fn(),
        });
        const { account, source } = loadQueuedSaveRuntime(context, true);
        context.fetch.mockResolvedValue({ ok: false, status: 400, json: async () => ({ error: 'integrity',
            roleplay: { account, source: { ...source, revision: 2, rawHash: 'b'.repeat(64) } } }) });
        await expect(context.saveMetadata({ throwOnError: true })).rejects.toThrow('Chat was not saved');
        await expect(context.saveMetadata()).resolves.toBe(false);
        expect(context.fetch).toHaveBeenCalledTimes(2);
        expect(context.editGroup).not.toHaveBeenCalled();
        expect(context.saveTokenCache).not.toHaveBeenCalled();
        expect(context.saveItemizedPrompts).not.toHaveBeenCalled();
    });
});

function fieldContext() {
    const character = { avatar: 'story.png', data: { extensions: { story: { enabled: false }, other: 1 } } };
    character.json_data = JSON.stringify({ data: structuredClone(character.data) });
    const state = { characters: [character], characterId: 0 };
    const form = { val: jest.fn() };
    const context = vm.createContext({
        console: { error: jest.fn(), warn: jest.fn() },
        getContext: () => state,
        getRequestHeaders: () => ({}),
        UNSET_VALUE: '__@@UNSET@@__',
        $: () => form,
        fetch: jest.fn(async () => ({ ok: true })),
    });
    load(context, 'scripts/utils.js', ['setValueByPath', 'deleteValueByPath']);
    load(context, 'scripts/extensions.js', ['writeExtensionField']);
    return { context, state, character, form };
}

describe('strict host extension field writes', () => {
    test.each(['http', 'network'])('does not mutate the card, JSON or form on %s failure', async failure => {
        const { context, character, form } = fieldContext();
        const original = structuredClone(character);
        context.fetch.mockImplementation(async () => {
            character.data.extensions.other = 2;
            if (failure === 'network') throw new Error('network failure');
            return { ok: false, statusText: 'failure' };
        });
        await expect(context.writeExtensionField(0, 'story', { enabled: true }, { throwOnError: true })).rejects.toThrow();
        expect(character.data.extensions).toEqual({ story: { enabled: false }, other: 2 });
        expect(character.json_data).toBe(original.json_data);
        expect(form.val).not.toHaveBeenCalled();
    });

    test('commits the sent value only after success and keeps unrelated concurrent changes', async () => {
        const { context, state, character, form } = fieldContext();
        let respond;
        context.fetch.mockReturnValue(new Promise(resolve => { respond = resolve; }));
        const value = { enabled: true };
        const pending = context.writeExtensionField(0, 'story', value, { throwOnError: true });
        expect(character.data.extensions.story.enabled).toBe(false);
        expect(form.val).not.toHaveBeenCalled();

        value.enabled = false;
        character.data.extensions.other = 2;
        character.json_data = JSON.stringify({ data: { extensions: { ...character.data.extensions, newer: 3 } } });
        state.characters.unshift({ avatar: 'other.png' });
        state.characterId = 0;
        respond({ ok: true });
        await expect(pending).resolves.toBe(true);
        expect(character.data.extensions).toEqual({ story: { enabled: true }, other: 2 });
        expect(JSON.parse(character.json_data).data.extensions).toEqual({ story: { enabled: true }, other: 2, newer: 3 });
        expect(form.val).not.toHaveBeenCalled();
        expect(JSON.parse(context.fetch.mock.calls[0][1].body)).toEqual({ avatar: 'story.png', data: { extensions: { story: { enabled: true } } } });
    });

    test('updates the active form after strict success and keeps the UNSET request shape', async () => {
        const { context, character, form } = fieldContext();
        await expect(context.writeExtensionField('0', 'story', context.UNSET_VALUE, { throwOnError: true })).resolves.toBe(true);
        expect(character.data.extensions).toEqual({ other: 1 });
        expect(JSON.parse(character.json_data).data.extensions).toEqual({ other: 1 });
        expect(form.val).toHaveBeenCalledWith(character.json_data);
        expect(JSON.parse(context.fetch.mock.calls[0][1].body).data.extensions.story).toBe(context.UNSET_VALUE);
    });

    test('retains optimistic mutation and undefined return for default HTTP failures', async () => {
        const { context, character, form } = fieldContext();
        context.fetch.mockResolvedValue({ ok: false, statusText: 'failure' });
        await expect(context.writeExtensionField(0, 'story', true)).resolves.toBeUndefined();
        expect(character.data.extensions.story).toBe(true);
        expect(form.val).toHaveBeenCalledWith(character.json_data);
    });

    test('rejects a missing card or identity before sending a strict request', async () => {
        const { context, character } = fieldContext();
        await expect(context.writeExtensionField(5, 'story', true, { throwOnError: true })).rejects.toThrow('Character not found');
        delete character.avatar;
        await expect(context.writeExtensionField(0, 'story', true, { throwOnError: true })).rejects.toThrow('identity');
        expect(context.fetch).not.toHaveBeenCalled();
        await expect(context.writeExtensionField(5, 'story', true)).resolves.toBeUndefined();
    });

    test('does not commit to a different card if the target disappears during the request', async () => {
        const { context, state, character, form } = fieldContext();
        context.fetch.mockImplementation(async () => {
            state.characters = [{ avatar: 'replacement.png', data: { extensions: {} } }];
            return { ok: true };
        });
        await expect(context.writeExtensionField(0, 'story', true, { throwOnError: true })).rejects.toThrow('no longer available');
        expect(character.data.extensions.story.enabled).toBe(false);
        expect(state.characters[0].data.extensions).toEqual({});
        expect(form.val).not.toHaveBeenCalled();
    });
});

describe('repeated chat saves', () => {
    function reuseContext(group = false) {
        const context = saveContext(group);
        Object.assign(context, {
            chat: [{ mes: 'Hello' }], chat_metadata: { integrity: 'one' }, this_chid: group ? undefined : 0,
            groups: [{ id: 'group', members: [], date_last_chat: 1 }], getCurrentUserHandle: () => 'story-test',
        });
        return context;
    }
    const helperOf = (context, group) => group ? context.saveGroupChat : context.saveChat;

    test.each([false, true])('reuses the previous compared save when nothing changed (group: %s)', async group => {
        const context = reuseContext(group);
        await expect(context.saveChatConditional({ throwOnError: true, skipUnchanged: true })).resolves.toBe(true);
        // A new integrity token alone is the server's receipt, not a change to write.
        context.chat_metadata.integrity = 'two';
        await expect(context.saveChatConditional({ throwOnError: true, skipUnchanged: true })).resolves.toBe(true);
        expect(helperOf(context, group)).toHaveBeenCalledTimes(1);
        expect(context.saveTokenCache).toHaveBeenCalledTimes(1);
    });

    test('waits for a save still in progress and reuses it', async () => {
        const context = reuseContext();
        let finish;
        context.saveChat.mockImplementationOnce(() => new Promise(resolve => finish = resolve));
        const first = context.saveChatConditional({ skipUnchanged: true });
        const second = context.saveChatConditional({ skipUnchanged: true });
        await Promise.resolve();
        finish(true);
        await expect(Promise.all([first, second])).resolves.toEqual([true, true]);
        expect(context.saveChat).toHaveBeenCalledTimes(1);
    });

    test('writes again after a change, a plain save or a failed save', async () => {
        const context = reuseContext();
        await context.saveChatConditional({ skipUnchanged: true });
        context.chat.push({ mes: 'Changed' });
        await context.saveChatConditional({ skipUnchanged: true });
        expect(context.saveChat).toHaveBeenCalledTimes(2);

        await context.saveChatConditional();
        await context.saveChatConditional({ skipUnchanged: true });
        expect(context.saveChat).toHaveBeenCalledTimes(4);

        context.saveChat.mockResolvedValueOnce(false);
        context.chat.push({ mes: 'Refused' });
        await expect(context.saveChatConditional({ skipUnchanged: true })).resolves.toBe(false);
        await expect(context.saveChatConditional({ skipUnchanged: true })).resolves.toBe(true);
        expect(context.saveChat).toHaveBeenCalledTimes(6);
    });

    test('never reuses a save for another chat or a save of explicit data', async () => {
        const context = reuseContext();
        await context.saveChatConditional({ skipUnchanged: true });
        context.getCurrentChatId = () => 'other';
        await context.saveChatConditional({ skipUnchanged: true });
        await context.saveChatConditional({ skipUnchanged: true, chatName: 'other', chatData: [] });
        await context.saveChatConditional({ skipUnchanged: true, chatName: 'other', chatData: [] });
        expect(context.saveChat).toHaveBeenCalledTimes(4);
    });
});

describe('Story Mode continuation undo records', () => {
    const storyApi = readFileSync(new URL('../public/scripts/extensions/third-party/Neconyan-Story-Mode/src/api.js', import.meta.url), 'utf8');
    const storyAst = parse(storyApi, { ecmaVersion: 'latest', sourceType: 'module' });

    async function undoContext() {
        const { EXTRA_KEY, textRevision } = await import('../public/scripts/extensions/third-party/Neconyan-Story-Mode/src/core.js');
        const context = vm.createContext({ EXTRA_KEY, textRevision, structuredClone });
        for (const name of ['sameMessage', 'storyExtra', 'metadataUndo', 'restoreMetadata']) {
            const node = storyAst.body.map(node => node.declaration ?? node).find(node => node.id?.name === name);
            if (!node) throw new Error(`Missing declaration: ${name}`);
            vm.runInContext(storyApi.slice(node.start, node.end), context);
        }
        return { context, textRevision };
    }

    // Mirrors finalize(): the passage grows, a cut and a reasoning are recorded and an undo record is appended.
    function continueOnce(context, textRevision, message, step) {
        const before = structuredClone(message);
        const prose = ` Chapter ${step} prose ${'lantern '.repeat(60 + step * 20)}`;
        message.mes += prose;
        message.extra.reasoning += ` thought ${step}`;
        const story = message.extra.story_mode;
        story.cuts = [...story.cuts, before.mes.length];
        story.reasonings = [...story.reasonings, { cut: before.mes.length, duration: step }];
        const record = { cut: before.mes.length, revision: textRevision(before.mes), message: context.metadataUndo(before, message) };
        story.continuations = [...(before.extra.story_mode.continuations ?? []), record];
        return { before, record, prose };
    }

    test('keep each record small and free of prose however long the passage grows', async () => {
        const { context, textRevision } = await undoContext();
        const message = { mes: 'The lantern swung.', extra: { reasoning: 'Begin.', story_mode: { cuts: [], reasonings: [], continuations: [] } } };
        const sizes = [];
        const proses = [];
        for (let step = 1; step <= 24; step++) {
            const { record, prose } = continueOnce(context, textRevision, message, step);
            sizes.push(JSON.stringify(record).length);
            proses.push(prose.trim());
        }
        expect(message.mes.length).toBeGreaterThan(40_000);
        // One record never carries the passage or the reasoning text, only lengths and revisions.
        expect(Math.max(...sizes)).toBeLessThan(400);
        expect(sizes.at(-1) - sizes[0]).toBeLessThan(40);
        const stored = JSON.stringify(message.extra.story_mode);
        for (const prose of proses) expect(stored).not.toContain(prose.slice(0, 80));
        expect(stored).not.toContain('Begin. thought');
        // The whole history grows linearly with the number of continuations, not with their square.
        expect(JSON.stringify(message.extra.story_mode.continuations).length).toBeLessThan(24 * 400);
    });

    test('undo repeated continuations back to the exact earlier message without storing copies', async () => {
        const { context, textRevision } = await undoContext();
        const message = { mes: 'The lantern swung.', extra: { reasoning: 'Begin.', story_mode: { cuts: [], reasonings: [], continuations: [] } } };
        const history = [];
        for (let step = 1; step <= 6; step++) history.push(continueOnce(context, textRevision, message, step));
        for (const { before, record } of history.reverse()) {
            message.mes = message.mes.slice(0, record.cut);
            context.restoreMetadata(message, record.message);
            expect(JSON.stringify(message)).toBe(JSON.stringify(before));
        }
        expect(message.extra.story_mode.continuations).toHaveLength(0);
        expect(message.extra.reasoning).toBe('Begin.');
    });

    test('refuse a record whose reasoning prefix no longer matches', async () => {
        const { context, textRevision } = await undoContext();
        const message = { mes: 'The lantern swung.', extra: { reasoning: 'Begin.', story_mode: { cuts: [], reasonings: [], continuations: [] } } };
        const { record } = continueOnce(context, textRevision, message, 1);
        message.extra.reasoning = 'Rewritten by hand.';
        expect(() => context.restoreMetadata(message, record.message)).toThrow('no longer match');
    });
});

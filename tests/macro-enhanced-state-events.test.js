/* global globalThis */
import { beforeEach, describe, expect, jest, test } from '@jest/globals';

const BASE = '../public/scripts/extensions/third-party/MacroEnhanced/src/';

function installContext({ withState = false, chat = [] } = {}) {
    const context = {
        userAvatar: 'me.png',
        extensionSettings: {
            MacroEnhanced: {
                settingsVersion: 5,
                customMacros: [],
                auditor: { manualCachingAtDepth: null },
                compatExpressions: false,
                fixImportedSyntax: false,
                pronouns: { personas: {} },
            },
        },
        chatId: 'chat-1',
        chat,
        chatMetadata: withState ? { MacroEnhanced: { version: 3, frozen: {}, sticky: {}, daily: {}, rolls: {}, chatVars: {}, counters: {}, customMacros: [], pronouns: { user: '', char: '' } } } : {},
        characters: [{ name: 'Ren', data: { extensions: { MacroEnhanced: { customMacros: [] } } } }],
        characterId: 0,
        saveSettingsDebounced: jest.fn(),
        saveMetadataDebounced: jest.fn(),
        writeExtensionField: jest.fn(async () => {}),
    };
    globalThis.SillyTavern = { getContext: () => context };
    return context;
}

describe('Macro Enhanced reads and the change bus', () => {
    let context;
    let chatState;
    let dataEvents;

    beforeEach(async () => {
        jest.resetModules();
        context = installContext();
        chatState = await import(`${BASE}chat-state.js`);
        dataEvents = await import(`${BASE}data-events.js`);
    });

    test('peekChatState does not create the metadata block', () => {
        expect(chatState.peekChatState()).toBeNull();
        expect(context.chatMetadata).toEqual({});

        const created = chatState.getChatState();
        expect(created).not.toBeNull();
        expect(context.chatMetadata.MacroEnhanced).toBeDefined();
        expect(chatState.peekChatState()).toBe(created);
    });

    test('opening a Playground sandbox creates neither chat nor global variables', async () => {
        const { createSandbox } = await import(`${BASE}workbench/sandbox.js`);
        const sandbox = createSandbox({
            getLocalStore: () => context.chatMetadata?.variables ?? {},
            getGlobalStore: () => context.extensionSettings?.variables?.global ?? {},
            getChatState: () => chatState.peekChatState(),
        });

        expect(sandbox.run(() => 'preview', 'anything')).toBe('preview');
        expect(context.chatMetadata.variables).toBeUndefined();
        expect(context.chatMetadata.MacroEnhanced).toBeUndefined();
        expect(context.extensionSettings.variables).toBeUndefined();
    });

    test('custom macro readers do not create chat state', async () => {
        const store = await import(`${BASE}custom/store.js`);
        expect(store.getChatDefs()).toEqual([]);
        expect(store.getEffectiveDefs()).toEqual([]);
        expect(context.chatMetadata).toEqual({});
    });

    test('touchChatState saves and announces a value change', () => {
        const heard = [];
        dataEvents.onMacroDataChanged(kind => heard.push(kind));

        chatState.getChatState();
        chatState.touchChatState('values');

        expect(context.saveMetadataDebounced).toHaveBeenCalledTimes(1);
        expect(heard).toEqual(['values']);
    });

    test('every custom macro writer announces the macros change', async () => {
        const store = await import(`${BASE}custom/store.js`);
        const heard = [];
        dataEvents.onMacroDataChanged(kind => heard.push(kind));

        store.saveGlobalDefs([]);
        expect(store.getGlobalDefs()).toEqual([]);

        store.saveChatDefs([]);
        expect(chatState.peekChatState()?.customMacros).toEqual([]);

        await store.saveCharacterDefs([]);
        expect(context.writeExtensionField).toHaveBeenCalledWith(0, 'MacroEnhanced', { customMacros: [] });

        expect(heard).toEqual(['macros', 'macros', 'macros']);
        expect(context.saveSettingsDebounced).toHaveBeenCalledTimes(1);
        expect(context.saveMetadataDebounced).toHaveBeenCalledTimes(1);
    });

    test('reopening a one-message chat never counts the greeting or dirties metadata', () => {
        context.chat.push({ name: 'Ren', is_user: false, send_date: '2026-12-15T00:00:00.000Z', mes: 'Hello there.' });

        expect(chatState.recordCharMessage({ messageId: 0, type: 'first_message', context: { freshChat: false } })).toBe(false);
        expect(context.chatMetadata.MacroEnhanced).toBeUndefined();
        expect(context.saveMetadataDebounced).not.toHaveBeenCalled();

        // Even if the chat already had saved MacroEnhanced state, reopening still skips counting.
        const state = chatState.getChatState();
        state.counters.charMessages = 1;
        expect(chatState.recordCharMessage({ messageId: 0, type: 'first_message', context: { freshChat: false } })).toBe(false);
        expect(state.counters.charMessages).toBe(1);
        expect(context.saveMetadataDebounced).not.toHaveBeenCalled();
    });

    test('each greeting, character reply, swipe/continue, and user message is counted at most once', () => {
        context.chat.push({ name: 'Ren', is_user: false, send_date: '2026-12-15T00:00:00.000Z', mes: 'First greeting.' });

        // Fresh one-message chat counts once.
        expect(chatState.recordCharMessage({ messageId: 0, type: 'first_message', context: { freshChat: true } })).toBe(true);
        expect(chatState.peekChatState().counters.charMessages).toBe(1);
        expect(context.saveMetadataDebounced).toHaveBeenCalledTimes(1);

        // Re-emitting the same greeting without freshChat context or with freshChat:false is a no-op.
        expect(chatState.recordCharMessage({ messageId: 0, type: 'first_message' })).toBe(false);
        expect(chatState.recordCharMessage({ messageId: 0, type: 'first_message', context: { freshChat: false } })).toBe(false);
        expect(chatState.peekChatState().counters.charMessages).toBe(1);
        expect(context.saveMetadataDebounced).toHaveBeenCalledTimes(1);

        // Regenerating the greeting in-place (character edit) replaces chat[0] and counts once.
        context.chat[0] = { name: 'Ren', is_user: false, send_date: '2026-12-15T00:01:00.000Z', mes: 'Updated greeting.' };
        expect(chatState.recordCharMessage({ messageId: 0, type: 'first_message' })).toBe(true);
        expect(chatState.recordCharMessage({ messageId: 0, type: 'first_message' })).toBe(false);
        expect(chatState.peekChatState().counters.charMessages).toBe(2);
        expect(context.saveMetadataDebounced).toHaveBeenCalledTimes(2);

        // Genuine user message and character reply each count once; duplicate events do not.
        context.chat.push({ name: 'Me', is_user: true, send_date: '2026-12-15T00:02:00.000Z', mes: 'Hi!' });
        expect(chatState.recordUserMessage({ messageId: 1 })).toBe(true);
        expect(chatState.recordUserMessage({ messageId: 1 })).toBe(false);
        expect(chatState.peekChatState().counters.userMessages).toBe(1);
        expect(context.saveMetadataDebounced).toHaveBeenCalledTimes(3);

        context.chat.push({ name: 'Ren', is_user: false, send_date: '2026-12-15T00:03:00.000Z', swipe_id: 0, mes: 'Reply one.' });
        expect(chatState.recordCharMessage({ messageId: 2, type: 'normal' })).toBe(true);
        expect(chatState.recordCharMessage({ messageId: 2, type: 'normal' })).toBe(false);
        expect(chatState.peekChatState().counters.charMessages).toBe(3);

        // Generated swipe or continue mutates the message and counts as a new reply.
        context.chat[2] = { name: 'Ren', is_user: false, send_date: '2026-12-15T00:04:00.000Z', swipe_id: 1, mes: 'Reply two.' };
        expect(chatState.recordCharMessage({ messageId: 2, type: 'swipe' })).toBe(true);
        expect(chatState.recordCharMessage({ messageId: 2, type: 'swipe' })).toBe(false);
        expect(chatState.peekChatState().counters.charMessages).toBe(4);
    });

    test('deleting messages clears remembered signatures from the deleted slot onward', () => {
        const msg = { name: 'Me', is_user: true, send_date: '2026-12-15T00:02:00.000Z', mes: 'Ping' };
        context.chat.push({ name: 'Ren', is_user: false, send_date: '2026-12-15T00:00:00.000Z', mes: 'Hi' }, msg);

        expect(chatState.recordUserMessage({ messageId: 1 })).toBe(true);
        expect(chatState.recordUserMessage({ messageId: 1 })).toBe(false);

        context.chat.splice(1, 1);
        chatState.pruneCountedMessagesFrom(1);

        context.chat.push({ ...msg });
        expect(chatState.recordUserMessage({ messageId: 1 })).toBe(true);
        expect(chatState.peekChatState().counters.userMessages).toBe(2);
    });
});

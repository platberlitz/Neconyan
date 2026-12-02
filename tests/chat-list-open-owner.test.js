import fs from 'node:fs';
import vm from 'node:vm';
import { parse } from 'acorn';
import { describe, expect, jest, test } from '@jest/globals';

const read = file => fs.readFileSync(new URL(file, import.meta.url), 'utf8');
const extract = (source, names) => parse(source, { ecmaVersion: 'latest', sourceType: 'module' }).body
    .map(row => row.declaration ?? row).filter(row => names.includes(row.id?.name))
    .map(row => source.slice(row.start, row.end)).join('\n');
const bookmarkClicks = extract(read('../public/scripts/bookmarks.js'), ['openListedChat', 'initBookmarks']);
const chatbarOpens = extract(read('../public/scripts/neconyan-tabs.js'), ['normalizeChatFileName', 'getChatListOwner',
    'readChatListOwner', 'openChatById', 'populateChatSelector']);

// A chat list stays on screen while another open runs, so a tap in it can come after that open cleared the
// selection or picked something else. The list knows whose chats it shows; the tap opens the chat for them.
const characterList = JSON.stringify(['character', 'cat.png']);
const groupList = JSON.stringify(['group', 'A']);

function pastChatsPopup({ selectedGroup = null } = {}) {
    const document = {};
    const handlers = new Map();
    const runtime = vm.createContext({
        document, Number, JSON, Array, String,
        selected_group: selectedGroup,
        openGroupChat: jest.fn(async () => {}),
        openCharacterChat: jest.fn(async () => {}),
        createNewBookmark: jest.fn(async () => {}),
        saveBookmarkMenu() {}, backToMainChat() {}, convertSoloToGroupChat() {}, branchChat() {},
        registerBookmarksSlashCommands() {},
        loader: { show: () => ({ hide: async () => {} }), ToastMode: { STATIC: 'static' } },
        t: strings => strings.join(''),
        $: target => {
            if (target === document) {
                return { on: (_event, selector, handler) => handlers.set(selector, handler) };
            }
            if (typeof target === 'string') {
                return { on() {}, css() {} };
            }
            return {
                hasClass: name => target.classes.includes(name),
                attr: name => target.attrs[name],
                closest: selector => {
                    const parent = target.parents[selector];
                    return parent ? { length: 1, attr: name => parent[name] } : { length: 0, attr: () => undefined };
                },
            };
        },
    });
    vm.runInContext(bookmarkClicks, runtime);
    runtime.initBookmarks();
    const click = handlers.get('.select_chat_block, .mes_bookmark');
    const tapRow = (fileName, owner) => click.call({
        classes: ['select_chat_block'],
        attrs: { file_name: fileName },
        parents: { '.select_chat_block_wrapper': { 'data-neconyan-chat-owner': owner } },
    }, { shiftKey: false });
    const tapBookmark = fileName => click.call({
        classes: ['mes_bookmark'],
        attrs: {},
        parents: { '.mes': { bookmark_link: fileName } },
    }, { shiftKey: false });
    return { runtime, tapRow, tapBookmark };
}

describe('Past chats rows', () => {
    test('a character\'s chat tapped while another open has cleared the selection opens for that character', async () => {
        const { runtime, tapRow } = pastChatsPopup();
        await tapRow('cat-3', characterList);
        expect(runtime.openCharacterChat).toHaveBeenCalledWith('cat-3', { avatar: 'cat.png' });
        expect(runtime.openGroupChat).not.toHaveBeenCalled();
    });

    test('a character\'s chat tapped after an older open picked a group opens for that character', async () => {
        const { runtime, tapRow } = pastChatsPopup({ selectedGroup: 'B' });
        await tapRow('cat-3', characterList);
        expect(runtime.openCharacterChat).toHaveBeenCalledWith('cat-3', { avatar: 'cat.png' });
        expect(runtime.openGroupChat).not.toHaveBeenCalled();
    });

    test('a group\'s chat tapped after an older open left no group selected opens in that group', async () => {
        const { runtime, tapRow } = pastChatsPopup();
        await tapRow('A2', groupList);
        expect(runtime.openGroupChat).toHaveBeenCalledWith('A', 'A2');
        expect(runtime.openCharacterChat).not.toHaveBeenCalled();
    });

    test('a bookmark link in a message still opens in the chat on screen', async () => {
        const solo = pastChatsPopup();
        await solo.tapBookmark('cat-2');
        expect(solo.runtime.openCharacterChat).toHaveBeenCalledWith('cat-2');
        const group = pastChatsPopup({ selectedGroup: 'A' });
        await group.tapBookmark('A2');
        expect(group.runtime.openGroupChat).toHaveBeenCalledWith('A', 'A2');
    });
});

function chatBar({ group = null, character = null, chatId = '' } = {}) {
    const context = {
        openGroupChat: jest.fn(async () => {}),
        openCharacterChat: jest.fn(async () => {}),
    };
    const state = { group, character, chatId };
    class HTMLSelectElement {
        constructor() {
            this.dataset = {};
            this.options = [];
        }
        replaceChildren() { this.options = []; }
        appendChild(option) { this.options.push(option); }
    }
    const runtime = vm.createContext({
        JSON, Array, String, Number, Map,
        HTMLSelectElement,
        createElement: (_tag, { text = '' } = {}) => ({ text, value: '', selected: false, setAttribute() {} }),
        formatChatSelectorLabel: name => name,
        getChatUiContext: () => ({ context, ...state }),
        closeMobileChatTools: jest.fn(),
        scheduleChatbarRefresh: jest.fn(),
    });
    vm.runInContext(chatbarOpens, runtime);
    return { runtime, context, state, HTMLSelectElement };
}

describe('chat bar lists', () => {
    const cat = { avatar: 'cat.png' };
    const dog = { avatar: 'dog.png' };
    const listOf = (groupId, avatar) => JSON.stringify([groupId, avatar]);

    test('a character\'s chat tapped while another open has cleared the selection opens for that character', async () => {
        const { runtime, context } = chatBar();
        await runtime.openChatById('cat-3', { owner: listOf(null, 'cat.png') });
        expect(context.openCharacterChat).toHaveBeenCalledWith('cat-3', { avatar: 'cat.png' });
        expect(context.openGroupChat).not.toHaveBeenCalled();
    });

    test('a character\'s chat tapped after an older open picked a group opens for that character', async () => {
        const { runtime, context } = chatBar({ group: { id: 'B' }, chatId: 'B1' });
        await runtime.openChatById('cat-3', { owner: listOf(null, 'cat.png') });
        expect(context.openCharacterChat).toHaveBeenCalledWith('cat-3', { avatar: 'cat.png' });
        expect(context.openGroupChat).not.toHaveBeenCalled();
    });

    test('a group\'s chat tapped after an older open picked a character opens in that group', async () => {
        const { runtime, context } = chatBar({ character: dog, chatId: 'dog-1' });
        await runtime.openChatById('A2', { owner: listOf('A', null) });
        expect(context.openGroupChat).toHaveBeenCalledWith('A', 'A2');
        expect(context.openCharacterChat).not.toHaveBeenCalled();
    });

    test('the open chat tapped again in its own list does nothing, and a list without an owner follows the selection', async () => {
        const { runtime, context, state } = chatBar({ character: cat, chatId: 'cat-1' });
        await runtime.openChatById('cat-1', { owner: listOf(null, 'cat.png'), closeMobileTools: true });
        expect(context.openCharacterChat).not.toHaveBeenCalled();
        expect(runtime.closeMobileChatTools).toHaveBeenCalledTimes(1);
        await runtime.openChatById('cat-2');
        expect(context.openCharacterChat.mock.calls.map(([chatId]) => chatId)).toEqual(['cat-2']);
        Object.assign(state, { character: null, group: { id: 'A' }, chatId: 'A1' });
        await runtime.openChatById('A2');
        expect(context.openGroupChat).toHaveBeenCalledWith('A', 'A2');
    });

    test('a chat selector remembers whose chats it lists, also when the listed chats look the same', () => {
        const { runtime, HTMLSelectElement } = chatBar();
        const select = new HTMLSelectElement();
        const chats = [{ fileName: 'chat-1' }];
        runtime.populateChatSelector(select, chats, { character: cat, chatId: 'chat-1' }, 'No chats');
        expect(select.dataset.nnChatOwner).toBe(listOf(null, 'cat.png'));
        runtime.populateChatSelector(select, chats, { character: dog, chatId: 'chat-1' }, 'No chats');
        expect(select.dataset.nnChatOwner).toBe(listOf(null, 'dog.png'));
    });
});

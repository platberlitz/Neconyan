import fs from 'node:fs';
import vm from 'node:vm';
import { parse } from 'acorn';
import { describe, expect, jest, test } from '@jest/globals';
import { availableCharacterChatName, normalizeCharacterChatName, resolveCharacterChatNameForLoad } from '../public/scripts/character-chat-resolver.js';

const source = fs.readFileSync(new URL('../public/script.js', import.meta.url), 'utf8');
const opens = parse(source, { ecmaVersion: 'latest', sourceType: 'module' }).body
    .map(row => row.declaration ?? row)
    .filter(row => ['openCharacterChat', 'getChat', 'unshallowCharacter', 'getOneCharacter', 'resolveCharacterChatForLoad',
        'updateRemoteChatName', 'recordOpenedChat'].includes(row.id?.name))
    .map(row => source.slice(row.start, row.end)).join('\n');

// The character list holds summaries; opening a chat fetches the full card, which names the chat opened last.
function setup({ shallow = true, files = ['newest', 'older'] } = {}) {
    const loaded = [];
    const recorded = [];
    const remembered = [];
    let generation = 0;
    const runtime = vm.createContext({
        console: { log() {}, debug() {} },
        characters: [{ avatar: 'dog.png', name: 'Dog', chat: 'dog-1' }, { avatar: 'cat.png', name: 'Cat', chat: 'newest', shallow }],
        this_chid: undefined, selected_group: null, chat: [], chat_metadata: {}, power_user: { auto_focus_chat_input: false },
        normalizeCharacterChatName, resolveCharacterChatNameForLoad,
        newCharacterChatName: (name, existing) => availableCharacterChatName(`${name} new`, existing),
        getExistingCharacterChats: async () => files.map(name => ({ file_name: `${name}.jsonl` })),
        getCurrentUserHandle: () => 'me', incrementChatGeneration: () => { generation++; },
        followRenamedCharacter: avatar => avatar, claimChatOpenRequest: () => ({ isLatest: () => true }),
        flushPendingChatSavesForNavigation: async () => true,
        clearChat: async () => { generation++; runtime.chat.length = 0; },
        resetSelectedGroup() {}, syncCharacterMenuActiveEntity() {}, setCharacterName() {},
        setCharacterId: id => { runtime.this_chid = id; },
        getCharacterChatName: character => character.name, readCharacterName: character => character.name,
        getRequestHeaders: () => ({}),
        fetch: async (url, { body }) => {
            const request = JSON.parse(body);
            if (url === '/api/characters/last-chat') {
                recorded.push(request.chat);
                return { ok: true };
            }
            return { ok: true, json: async () => ({ avatar: request.avatar_url, name: 'Cat', chat: 'newest' }) };
        },
        loadRoleplayChat: async locator => {
            loaded.push(locator.chat);
            return { records: [{ chat_metadata: {} }, { mes: `Hello from ${locator.chat}` }], evidence: { source: { instanceId: locator.chat } } };
        },
        prepareSavedRoleplayRegexDisplay: () => null,
        rememberRoleplayRead: locator => { remembered.push(locator.chat); return true; },
        clearSaveFailureNotice() {}, chatSaveNoticeKey: () => '', rememberChatPatchBase() {}, fingerprintMessages: () => [],
        ensureMessageMediaIsArray() {}, getChatResult: async () => {}, stampChatOpenFocus: () => 0,
        eventSource: { emit() {} }, event_types: {}, uiText: text => text, roleplayLoadErrorMessage: String,
        roleplayFocusFromLocator() {}, offerRoleplayRecovery: () => false,
        toastr: { error: jest.fn() }, t: strings => strings.join(''), $: () => ({ val() {} }),
    });
    Object.defineProperty(runtime, 'chatGeneration', { get: () => generation });
    vm.runInContext(opens, runtime);
    return {
        runtime, loaded, recorded, remembered,
        state: () => ({ name: runtime.characters[runtime.this_chid]?.chat, messages: runtime.chat.map(row => row.mes) }),
    };
}

describe('opening a chat from a character\'s list', () => {
    test.each([['a summary-only character', true], ['a fully loaded character', false]])('shows the tapped chat for %s', async (_label, shallow) => {
        const app = setup({ shallow });
        await app.runtime.openCharacterChat('older', { avatar: 'cat.png' });
        expect(app.state()).toEqual({ name: 'older', messages: ['Hello from older'] });
        expect(app.loaded).toEqual(['older']);
        // The version a save is checked against must belong to the chat on screen.
        expect(app.remembered).toEqual(['older']);
        expect(app.recorded).toEqual(['older']);
    });

    test('a second card load that answers late leaves the open chat its name', async () => {
        const app = setup();
        await app.runtime.openCharacterChat('older', { avatar: 'cat.png' });
        await app.runtime.getOneCharacter('cat.png');
        expect(app.state()).toEqual({ name: 'older', messages: ['Hello from older'] });
    });

    test('a listed chat that is gone opens the latest one under its own name', async () => {
        const app = setup({ files: ['newest'] });
        await app.runtime.openCharacterChat('older', { avatar: 'cat.png' });
        expect(app.state()).toEqual({ name: 'newest', messages: ['Hello from newest'] });
        expect(app.recorded).not.toContain('older');
    });

    test('reopening the chat that is already recorded writes nothing', async () => {
        const app = setup();
        await app.runtime.openCharacterChat('newest', { avatar: 'cat.png' });
        expect(app.state()).toEqual({ name: 'newest', messages: ['Hello from newest'] });
        expect(app.recorded).toEqual([]);
    });
});

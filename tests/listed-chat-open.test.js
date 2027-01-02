import fs from 'node:fs';
import vm from 'node:vm';
import { parse } from 'acorn';
import { describe, expect, jest, test } from '@jest/globals';
import { availableCharacterChatName, normalizeCharacterChatName, resolveCharacterChatNameForLoad } from '../public/scripts/character-chat-resolver.js';
import * as thumbnailVersions from '../public/scripts/thumbnail-versions.js';

const source = fs.readFileSync(new URL('../public/script.js', import.meta.url), 'utf8');
const opens = parse(source, { ecmaVersion: 'latest', sourceType: 'module' }).body
    .map(row => row.declaration ?? row)
    .filter(row => ['openCharacterChat', 'getChat', 'unshallowCharacter', 'getOneCharacter', 'resolveCharacterChatForLoad',
        'updateRemoteChatName', 'recordOpenedChat', 'getCharacters', 'doNewChat'].includes(row.id?.name))
    .map(row => source.slice(row.start, row.end)).join('\n');

// The character list holds summaries; opening a chat fetches the full card, which names the chat opened last.
function setup({ shallow = true, files = ['newest', 'older'] } = {}) {
    const loaded = [];
    const recorded = [];
    const remembered = [];
    let generation = 0;
    const runtime = vm.createContext({
        ...thumbnailVersions,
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
        startupCharacterListPromise: null, pendingCharacterSaveTimer: null, queuedCharacterSaveRevision: null,
        selectCharacterById: id => runtime.unshallowCharacter(id), getGroups() {}, printCharacters() {},
        menu_type: '', name2: 'Cat', chat_file_for_del: '', captureChatRenderValidity: () => () => true, getCurrentChatDetails: () => null,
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

    // A name that no longer matches the messages sends the next save into another chat's file.
    const deferred = () => {
        let release;
        const promise = new Promise(resolve => { release = resolve; });
        return { promise, release };
    };
    const settle = () => new Promise(resolve => setImmediate(resolve));

    test('a chat tapped while the previous one is being recorded keeps its name', async () => {
        const app = setup({ files: ['newest', 'older', 'oldest'] });
        const recording = deferred();
        const answer = app.runtime.fetch;
        app.runtime.fetch = async (url, options) => {
            if (url === '/api/characters/last-chat' && JSON.parse(options.body).chat === 'older') await recording.promise;
            return answer(url, options);
        };
        const first = app.runtime.openCharacterChat('older', { avatar: 'cat.png' });
        await settle();
        expect(app.state().messages).toEqual(['Hello from older']);
        await app.runtime.openCharacterChat('oldest', { avatar: 'cat.png' });
        recording.release();
        await first;
        expect(app.state()).toEqual({ name: 'oldest', messages: ['Hello from oldest'] });
    });

    test('a slow file lookup for the first chat leaves the second one its name', async () => {
        const app = setup({ files: ['newest', 'older', 'oldest'] });
        const lookup = deferred();
        const list = app.runtime.getExistingCharacterChats;
        let calls = 0;
        app.runtime.getExistingCharacterChats = async () => {
            if (++calls === 1) await lookup.promise;
            return list();
        };
        const first = app.runtime.openCharacterChat('older', { avatar: 'cat.png' });
        await settle();
        await app.runtime.openCharacterChat('oldest', { avatar: 'cat.png' });
        lookup.release();
        await first;
        expect(app.state()).toEqual({ name: 'oldest', messages: ['Hello from oldest'] });
    });

    test.each([['with', null], ['without', 1]])('a list refresh %s a card load leaves the open chat its name', async (_label, pendingCharacterSaveTimer) => {
        const app = setup();
        await app.runtime.openCharacterChat('older', { avatar: 'cat.png' });
        const answer = app.runtime.fetch;
        app.runtime.fetch = async (url, options) => url === '/api/characters/all'
            ? { ok: true, json: async () => [{ avatar: 'cat.png', name: 'Cat', chat: 'newest', shallow: true }, { avatar: 'dog.png', name: 'Dog', chat: 'dog-1' }] }
            : answer(url, options);
        app.runtime.pendingCharacterSaveTimer = pendingCharacterSaveTimer;
        await app.runtime.getCharacters();
        await app.runtime.unshallowCharacter(app.runtime.this_chid);
        expect(app.runtime.this_chid).toBe(0);
        expect(app.state()).toEqual({ name: 'older', messages: ['Hello from older'] });
    });

    test('a card load that fails while opening does not rename the chat on the next load', async () => {
        const app = setup();
        const answer = app.runtime.fetch;
        app.runtime.fetch = async (url, options) => url === '/api/characters/get' ? { ok: false } : answer(url, options);
        await app.runtime.openCharacterChat('older', { avatar: 'cat.png' });
        app.runtime.fetch = answer;
        await app.runtime.unshallowCharacter(app.runtime.this_chid);
        expect(app.state()).toEqual({ name: 'older', messages: ['Hello from older'] });
    });

    test('opening the character itself still takes the chat recorded on the server', async () => {
        const app = setup();
        app.runtime.characters[1].chat = 'older';
        app.runtime.this_chid = 1;
        await app.runtime.getChat({ openRecorded: true });
        expect(app.state()).toEqual({ name: 'newest', messages: ['Hello from newest'] });
    });

    test('a chat tapped while a new one is being created keeps its name', async () => {
        const app = setup();
        await app.runtime.openCharacterChat('newest', { avatar: 'cat.png' });
        const reading = deferred();
        const load = app.runtime.loadRoleplayChat;
        app.runtime.loadRoleplayChat = async locator => {
            if (locator.chat === 'Cat new') await reading.promise;
            return load(locator);
        };
        const creating = app.runtime.doNewChat();
        await settle();
        await app.runtime.openCharacterChat('older', { avatar: 'cat.png' });
        reading.release();
        await creating;
        expect(app.state()).toEqual({ name: 'older', messages: ['Hello from older'] });
        expect(app.recorded).toEqual(['older']);
    });

    test('a chat renamed while its card is fetched again gets the new name', async () => {
        const app = setup();
        await app.runtime.openCharacterChat('older', { avatar: 'cat.png' });
        const answer = app.runtime.fetch;
        app.runtime.fetch = async (url, options) => {
            if (url === '/api/characters/last-chat') await app.runtime.getOneCharacter('cat.png');
            return answer(url, options);
        };
        await app.runtime.updateRemoteChatName(1, 'renamed');
        expect(app.state().name).toBe('renamed');
    });
});

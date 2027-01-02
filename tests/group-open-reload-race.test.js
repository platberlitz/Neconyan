import fs from 'node:fs';
import vm from 'node:vm';
import { randomUUID } from 'node:crypto';
import { parse } from 'acorn';
import { expect, jest, test } from '@jest/globals';
import { bindRoleplayAccount, roleplayAccountStamp, rememberRoleplayRead } from '../public/scripts/roleplay-save-chain.js';
import { fingerprintMessages, rememberChatPatchBase } from '../public/scripts/chat-patch-save.js';
import { sendDelete } from '../public/scripts/litterbox-policy.js';
import * as chatOpenRequests from '../public/scripts/chat-open-requests.js';
import { normalizeCharacterChatName } from '../public/scripts/character-chat-resolver.js';
import { formatLocaleSlots } from '../public/scripts/localization-format.js';
import { uiText } from '../public/scripts/ui-text.js';
import * as thumbnailVersions from '../public/scripts/thumbnail-versions.js';

const groupSource = fs.readFileSync(new URL('../public/scripts/group-chats.js', import.meta.url), 'utf8');
const scriptSource = fs.readFileSync(new URL('../public/script.js', import.meta.url), 'utf8');
const extract = (source, names) => parse(source, { ecmaVersion: 'latest', sourceType: 'module' }).body
    .map(row => row.declaration ?? row).filter(row => names.includes(row.id?.name ?? row.declarations?.[0]?.id?.name))
    .map(row => source.slice(row.start, row.end)).join('\n');
const groupOpens = extract(groupSource, ['validateGroup', 'reportVanishedGroupOpen', 'getGroupChat',
    'captureGroupGreetingValidity', 'emitGroupGreetingMessageEvents', 'openGroupById', 'openGroupChat',
    'openSavedGroupChat', 'deleteGroup', 'openingGroupChats', 'beginGroupChatOpening', 'followGroupChatOpening', 'endGroupChatOpening',
    'recordOpenedGroupChat', 'snapshotGroupMetadata', 'deleteGroupChatByName']);
const characterOpens = extract(scriptSource, ['selectCharacterById', 'openCharacterChat', 'recordOpenedChat', 'openSavedCharacterChat',
    'closeCurrentChat', 'leaveCurrentChat', 'prepareOpenChatForDeletion', 'deleteCharacterChatByName', 'renameCharacter', 'getCharacters', 'deleteCharacter']);
const welcomeSource = fs.readFileSync(new URL('../public/scripts/welcome-screen.js', import.meta.url), 'utf8');
const recentOpens = extract(welcomeSource, ['openRecentCharacterChat', 'openRecentGroupChat', 'openPermanentAssistantChat']);
const powerUserSource = fs.readFileSync(new URL('../public/scripts/power-user.js', import.meta.url), 'utf8');
const slashSource = fs.readFileSync(new URL('../public/scripts/slash-commands.js', import.meta.url), 'utf8');
const commandOpens = `${extract(powerUserSource, ['doRandomChat'])}\n${extract(slashSource, ['goToCharacterCallback'])}`;
// The bulk editor deletes groups in a private class field; run it on its own with a stand-in for the editor.
const bulkSource = fs.readFileSync(new URL('../public/scripts/BulkEditOverlay.js', import.meta.url), 'utf8');
const bulkEditor = parse(bulkSource, { ecmaVersion: 'latest', sourceType: 'module' }).body
    .map(row => row.declaration ?? row).find(row => row.id?.name === 'BulkEditOverlay');
const bulkDeleteGroups = bulkEditor.body.body.find(member => member.key?.name === 'deleteGroups').value;
const bulkDeletes = `var bulkDeleteGroups = (function () { return ${
    bulkSource.slice(bulkDeleteGroups.start, bulkDeleteGroups.end)}; }).call({ browseState() {} });`;
// The chats archive jumps to a chat through the real host opens; its host modules come from the harness.
const archiveSource = fs.readFileSync(new URL('../public/scripts/extensions/neconyan-chats-archive/src/ui.js',
    import.meta.url), 'utf8');
const archiveJumps = `var popup = null; var hostNavigationPending = null; var NAVIGATION_TIMEOUT_MS = 15000;
${extract(archiveSource, ['tr', 'stopIfOvertaken', 'requireHostSelection', 'navigateAndConfirm',
        'currentCharacterAvatar', 'restorePreviousChat', 'jumpToChat'])
        .replace('import(\'../../../../script.js\')', 'archiveHost()')
        .replace('import(\'../../../group-chats.js\')', 'archiveGroupChats()')}`;

// A group list reload (getGroups) replaces every unchanged group with a fresh object holding the same data.
const freshGroups = () => [
    { id: 'A', name: 'Alpha', members: ['cat.png'], chat_id: 'A1', chats: ['A1', 'A2'] },
    { id: 'B', name: 'Beta', members: ['cat.png'], chat_id: 'B1', chats: ['B1'] },
];

function setup() {
    const owner = randomUUID();
    const account = { accountId: randomUUID(), dataEpoch: 1 };
    bindRoleplayAccount(owner, account);
    let generation = 0;
    const holds = new Map();
    const pause = async (stage, id) => {
        const hold = holds.get(`${stage}:${id}`);
        if (!hold) return;
        holds.delete(`${stage}:${id}`);
        hold.arrive();
        await hold.released;
    };
    const events = [];
    const loads = [];
    const loadedIds = new WeakMap();
    let visibleMessages = [];
    const runtime = vm.createContext({
        ...thumbnailVersions,
        console: { info() {}, log() {}, debug() {}, error: jest.fn(), warn: jest.fn() },
        groups: freshGroups(),
        characters: [{ avatar: 'cat.png', name: 'Cat', chat: 'cat-1' }, { avatar: 'dog.png', name: 'Dog', chat: 'dog-1' }],
        this_chid: undefined, selected_button: 'characters', this_edit_mes_id: undefined,
        selected_group: null, chat: [], chat_metadata: {}, groupChatQueueOrder: new Map(),
        is_send_press: false, is_group_generating: false, Date,
        formatLocaleSlots, uiText, normalizeCharacterChatName,
        roleplayAccountStamp, rememberRoleplayRead, rememberChatPatchBase, fingerprintMessages,
        clearSaveFailureNotice: () => {}, groupChatSaveNoticeKey: id => `group:${id}`,
        getCurrentUserHandle: () => owner,
        getChatGeneration: () => generation, incrementChatGeneration: () => { generation++; },
        onlyUnique: (value, index, array) => array.indexOf(value) === index,
        groupChatExists: async id => { await pause('info', id); return runtime.missingChats.has(id) ? 'missing' : 'present'; },
        missingChats: new Set(),
        editGroup: jest.fn(async id => { await pause('save', id); return true; }),
        unshallowGroupMembers: async () => {}, loadItemizedPrompts: async () => {},
        loadGroupChat: async id => {
            loads.push(id);
            await pause('get', id);
            const records = [{ chat_metadata: { tainted: true } }, { name: 'Cat', mes: `Hello from ${id}` }];
            loadedIds.set(records, id);
            return {
                records,
                evidence: { account, source: { instanceId: randomUUID(), revision: 1, rawHash: 'a'.repeat(64) } },
            };
        },
        prepareSavedRoleplayRegexDisplay: records => {
            const id = loadedIds.get(records);
            return holds.has(`proof:${id}`) ? pause('proof', id) : null;
        },
        roleplayLoadErrorMessage: error => String(error), offerRoleplayRecovery: () => false, humanizedDateTime: () => 'fresh-chat',
        chatElement: { find: () => ({ remove() { visibleMessages = []; } }) },
        ensureMessageMediaIsArray() {}, importPresenceRecords() {},
        printMessages: async () => { visibleMessages = messages(); },
        updateChatMetadata: metadata => { runtime.chat_metadata = metadata; },
        addFreshGroupGreeting: () => -1, saveGroupChat: async () => true,
        select_group_chats() {}, syncCharacterMenuActiveEntity() {}, scrollReopenedChatToBottom: async () => {},
        flushPendingChatSavesForNavigation: async () => { await pause('flush', 'all'); return true; },
        flushCharacterSaveDebounced: async () => true, unshallowCharacter: async () => {},
        getCharacterChatName: character => character?.name, select_selected_character() {},
        setCharacterId: id => { runtime.this_chid = id; },
        setCharacterName: name => { runtime.name2 = name; }, name2: '', setEditedMessageId() {}, cancelTtsPlay() {},
        resetSelectedGroup: () => { runtime.selected_group = null; },
        // Like the real clearChat, the chat generation moves only after the itemized prompts are saved.
        clearChat: async () => {
            runtime.chat.splice(0, runtime.chat.length);
            visibleMessages = [];
            await pause('clear', 'all');
            generation++;
        },
        // Character chats load like the real getChat: claim a generation, then give up if anything else moved.
        getChat: async ({ exactChat, listedChat } = {}) => {
            try {
                const opened = ++generation;
                const characterId = runtime.this_chid;
                const character = runtime.characters[characterId];
                if (listedChat) character.chat = listedChat;
                const chatName = exactChat || character.chat;
                loads.push(chatName);
                await pause('char', chatName);
                if (runtime.this_chid !== characterId || generation !== opened || runtime.selected_group) return false;
                if (exactChat) character.chat = exactChat;
                runtime.chat.splice(0, runtime.chat.length, { name: character.name, mes: `Hello from ${chatName}` });
                visibleMessages = messages();
                return true;
            } catch (error) {
                if (exactChat) throw error;
                runtime.toastr.error(String(error));
                return false;
            }
        },
        ...chatOpenRequests, window: { dispatchEvent() {} }, CustomEvent: class { constructor(type) { this.type = type; } },
        $: () => ({ val() {}, children: () => ({ text() {} }) }),
        updateRemoteChatName: jest.fn(async (id, name) => { runtime.characters[id].chat = name; }),
        setActiveCharacter: jest.fn(), setActiveGroup: jest.fn(), select_rm_characters() {},
        event_types: { CHAT_CHANGED: 'chat_changed', GROUP_CHAT_CREATED: 'group_chat_created',
            MESSAGE_RECEIVED: 'message_received', CHARACTER_MESSAGE_RENDERED: 'character_message_rendered',
            GROUP_CHAT_DELETED: 'group_chat_deleted', CHARACTER_RENAMED: 'character_renamed',
            CHAT_DELETED: 'chat_deleted', CHARACTER_DELETED: 'character_deleted' },
        eventSource: { emit: async (...args) => { events.push(args); } },
        getCurrentChatId: () => (runtime.selected_group
            ? runtime.groups.find(x => x.id === runtime.selected_group)?.chat_id
            : runtime.characters[runtime.this_chid]?.chat),
        saveSettingsDebounced() {}, hideWelcomeHome() {},
        toastr: { error: jest.fn(), warning: jest.fn(), info: jest.fn(), success: jest.fn() },
        t: (strings, ...values) => strings.reduce((text, part, i) => text + part + (i < values.length ? values[i] : ''), ''),
        // Deleting groups, renaming a character, /random, /go and the assistant's new chat.
        sendRoleplayLifecycle: async () => { await pause('delete', 'all'); return { ok: true }; },
        sendDelete,
        uuidv4: () => randomUUID(), getRequestHeaders: () => ({}),
        // The server's character list is `serverCharacters` when a test changes it, or else the list on screen.
        fetch: async url => {
            if (url === '/api/characters/all') {
                await pause('chars', 'all');
                return { ok: true, json: async () => structuredClone(runtime.serverCharacters ?? runtime.characters) };
            }
            if (url === '/api/characters/delete') {
                await pause('chardelete', 'all');
                return { ok: true };
            }
            if (url === '/api/characters/chats') {
                await pause('chats', 'all');
                return { ok: true, json: async () => runtime.savedChats.map(name => ({ file_name: `${name}.jsonl`, last_mes: '' })) };
            }
            await pause('rename', 'all');
            return { ok: true, json: async () => ({ avatar: 'kit.png' }) };
        },
        savedChats: ['cat-2'], sortMoments: () => 0, timestampToMoment: value => value, newCharacterChatName: name => `${name}-new`,
        saveFailureKind: () => '', deletionSaveFailureMessage: () => 'not deleted',
        serverCharacters: null, structuredClone, startupCharacterListPromise: null, pendingCharacterSaveTimer: null,
        queuedCharacterSaveRevision: null, readCharacterName: character => character.name, getGroups: async () => {},
        printCharacters: async () => {}, neutralCharacterName: 'Assistant', getPastCharacterChats: async () => [],
        accountStorage: { removeItem() {} },
        removeCharacterFromUI: async () => { runtime.this_chid = undefined; await runtime.getCharacters(); },
        tag_map: {}, select_rm_info() {}, findTagIdByName: name => (name === 'pets' ? 'pets' : undefined),
        findChar: ({ name }) => runtime.characters.find(character => character.name === name),
        getCharIndex: character => runtime.characters.indexOf(character),
        equalsIgnoreCaseAndAccents: (a, b) => a.toLowerCase() === b.toLowerCase(),
        isGenerating: () => runtime.is_send_press || runtime.is_group_generating,
        resetChatState: () => { runtime.this_chid = undefined; },
        callGenericPopup: async () => '', POPUP_TYPE: {}, Popup: { show: { text: jest.fn(async () => {}) } }, POPUP_RESULT: {},
        getCharaFilename: (_, { manualAvatarKey }) => manualAvatarKey, renameTagKey() {},
        world_info: {}, extension_settings: { note: {} }, active_character: 'cat.png',
        delay: async () => {}, getCharacterNickname: () => '', renameGroupMember: async () => {}, relinkCastMembers: async () => {},
        renamePastChats: async () => {}, location: { reload: jest.fn() },
        reloadCurrentChat: async () => {
            generation++;
            const character = runtime.characters[runtime.this_chid];
            runtime.chat.splice(0, runtime.chat.length, { name: character.name, mes: `Hello from ${character.chat}` });
            visibleMessages = messages();
        },
        getPermanentAssistantAvatar: () => 'cat.png', newAssistantChat: async () => {}, doNewChat: jest.fn(async () => {}),
    });
    Object.defineProperty(runtime, 'chatGeneration', { get: () => generation });
    vm.runInContext(`${groupOpens}\n${characterOpens}\n${recentOpens}\n${commandOpens}\n${bulkDeletes}`, runtime);
    const hold = (stage, id) => {
        let arrive;
        let release;
        let fail;
        const reached = new Promise(resolve => { arrive = resolve; });
        const released = new Promise((resolve, reject) => { release = resolve; fail = reject; });
        holds.set(`${stage}:${id}`, { arrive, released });
        return { reached, release, fail };
    };
    const messages = () => runtime.chat.map(message => message.mes);
    const visible = () => visibleMessages;
    const changed = () => events.filter(([event]) => event === 'chat_changed').map(([, id]) => id);
    return { runtime, hold, messages, visible, changed, loads };
}

const loadStages = [['its chat loads', 'get'], ['its Regex display proof is pending', 'proof']];

test.each([['its chats are checked', 'info'], ...loadStages])(
    'a group still opens when the group list reloads while %s', async (_moment, stage) => {
        const { runtime, hold, messages, visible, changed } = setup();
        const held = hold(stage, 'A1');
        const open = runtime.openGroupById('A');
        await held.reached;
        runtime.groups = freshGroups();
        held.release();

        await expect(open).resolves.toBe(true);
        expect(runtime.selected_group).toBe('A');
        expect(messages()).toEqual(['Hello from A1']);
        expect(visible()).toEqual(['Hello from A1']);
        expect(changed()).toEqual(['A1']);
        expect(runtime.toastr.error).not.toHaveBeenCalled();
    },
);

test('group repairs found while the chats are checked land on the reloaded group', async () => {
    const { runtime, hold, messages } = setup();
    const held = hold('info', 'A1');
    const open = runtime.openGroupById('A');
    await held.reached;
    runtime.groups = freshGroups();
    runtime.groups[0].members.push('ghost.png');
    held.release();

    await expect(open).resolves.toBe(true);
    expect(runtime.groups[0].members).toEqual(['cat.png']);
    expect(runtime.editGroup).toHaveBeenCalledWith('A', true, false);
    expect(runtime.toastr.warning).toHaveBeenCalledTimes(1);
    expect(messages()).toEqual(['Hello from A1']);
});

test.each(loadStages)('a chat picked before a group list reload stays the one that opens while %s', async (_moment, stage) => {
    const { runtime, hold, messages, visible } = setup();
    runtime.selected_group = 'A';
    runtime.groups[0].chat_id = 'A2';
    const held = hold(stage, 'A2');
    const open = runtime.getGroupChat('A', false, { readOnlyRoute: true });
    await held.reached;
    runtime.groups = freshGroups();
    held.release();

    await expect(open).resolves.toBe(true);
    expect(runtime.groups[0].chat_id).toBe('A2');
    expect(runtime.getCurrentChatId()).toBe('A2');
    expect(messages()).toEqual(['Hello from A2']);
    expect(visible()).toEqual(['Hello from A2']);
});

test.each(loadStages)('deleting a group while %s tells the user and closes the half-open group', async (_moment, stage) => {
    const { runtime, hold, messages, visible, changed } = setup();
    const held = hold(stage, 'A1');
    const open = runtime.openGroupById('A');
    await held.reached;
    runtime.groups = freshGroups().filter(group => group.id !== 'A');
    held.release();

    await expect(open).resolves.toBeNull();
    expect(runtime.toastr.error).toHaveBeenCalledTimes(1);
    expect(runtime.toastr.error).toHaveBeenCalledWith('The group \'Alpha\' no longer exists, so it could not open.');
    expect(runtime.console.warn).toHaveBeenCalledWith('Group A no longer exists, so it could not open.');
    expect(runtime.selected_group).toBeNull();
    expect(messages()).toEqual([]);
    expect(visible()).toEqual([]);
    expect(changed()).toEqual([undefined]);
});

test.each(loadStages)('removing a chat while %s tells the user which group it was in', async (_moment, stage) => {
    const { runtime, hold, messages, visible, changed } = setup();
    const held = hold(stage, 'A1');
    const open = runtime.openGroupById('A');
    await held.reached;
    runtime.groups = freshGroups();
    runtime.groups[0].chats = ['A2'];
    runtime.groups[0].chat_id = 'A2';
    held.release();

    await expect(open).resolves.toBeNull();
    expect(runtime.toastr.error).toHaveBeenCalledWith('That chat is no longer in the group \'Alpha\', so it could not open.');
    expect(runtime.console.warn).toHaveBeenCalledWith('Group A no longer lists chat A1, so it could not open.');
    expect(runtime.selected_group).toBeNull();
    expect(messages()).toEqual([]);
    expect(visible()).toEqual([]);
    expect(changed()).toEqual([undefined]);
});

for (const [vanished, updateGroups, warning] of [
    ['group', () => [], 'Group A no longer exists, so it could not open.'],
    ['chat', () => {
        const groups = freshGroups();
        groups[0].chats = ['A2'];
        groups[0].chat_id = 'A2';
        return groups;
    }, 'Group A no longer lists chat A1, so it could not open.'],
]) {
    test.each(loadStages)(`a read-only route returns false and only logs a vanished ${vanished} while %s`, async (_moment, stage) => {
        const { runtime, hold, messages, visible, changed } = setup();
        runtime.selected_group = 'A';
        const held = hold(stage, 'A1');
        const open = runtime.getGroupChat('A', true, { readOnlyRoute: true });
        await held.reached;
        runtime.groups = updateGroups();
        held.release();

        await expect(open).resolves.toBe(false);
        expect(runtime.console.warn).toHaveBeenCalledWith(warning);
        expect(runtime.toastr.error).not.toHaveBeenCalled();
        expect(runtime.selected_group).toBe('A');
        expect(messages()).toEqual([]);
        expect(visible()).toEqual([]);
        expect(changed()).toEqual([]);
    });
}

test.each(loadStages)('a newer open of another group still wins over the one a reload interrupted while %s', async (_moment, stage) => {
    const { runtime, hold, messages, visible, changed } = setup();
    const held = hold(stage, 'A1');
    const first = runtime.openGroupById('A');
    await held.reached;
    await expect(runtime.openGroupById('B')).resolves.toBe(true);
    runtime.groups = freshGroups();
    held.release();

    await expect(first).resolves.toBeNull();
    expect(runtime.selected_group).toBe('B');
    expect(messages()).toEqual(['Hello from B1']);
    expect(visible()).toEqual(['Hello from B1']);
    expect(changed()).toEqual(['B1']);
    expect(runtime.toastr.error).not.toHaveBeenCalled();
    expect(runtime.console.warn).not.toHaveBeenCalled();
});

test.each(loadStages)('a newer open also wins when the interrupted group is deleted while %s', async (_moment, stage) => {
    const { runtime, hold, messages, visible, changed } = setup();
    const held = hold(stage, 'A1');
    const first = runtime.openGroupById('A');
    await held.reached;
    await expect(runtime.openGroupById('B')).resolves.toBe(true);
    runtime.groups = freshGroups().filter(group => group.id !== 'A');
    held.release();

    await expect(first).resolves.toBeNull();
    expect(runtime.selected_group).toBe('B');
    expect(messages()).toEqual(['Hello from B1']);
    expect(visible()).toEqual(['Hello from B1']);
    expect(changed()).toEqual(['B1']);
    expect(runtime.toastr.error).not.toHaveBeenCalled();
    expect(runtime.console.warn).not.toHaveBeenCalled();
});

test('switching chats inside a group survives a reload while the old chat closes', async () => {
    const { runtime, hold, messages } = setup();
    await expect(runtime.openGroupById('A')).resolves.toBe(true);
    const held = hold('flush', 'all');
    const open = runtime.openGroupChat('A', 'A2');
    await held.reached;
    runtime.groups = freshGroups();
    held.release();
    await open;

    expect(runtime.groups[0].chat_id).toBe('A2');
    expect(runtime.editGroup).toHaveBeenCalledWith('A', true, false);
    expect(runtime.getCurrentChatId()).toBe('A2');
    expect(messages()).toEqual(['Hello from A2']);
});

test('switching chats inside a group does not reopen it over a newer group open', async () => {
    const { runtime, hold, messages } = setup();
    await expect(runtime.openGroupById('A')).resolves.toBe(true);
    const held = hold('flush', 'all');
    const open = runtime.openGroupChat('A', 'A2');
    await held.reached;
    const newer = runtime.openGroupById('B');
    held.release();
    await open;
    await expect(newer).resolves.toBe(true);

    expect(runtime.selected_group).toBe('B');
    expect(messages()).toEqual(['Hello from B1']);
    expect(runtime.groups[0].chat_id).toBe('A1');
});

test('failed group open rolls back selection so reopening the same group retries loading', async () => {
    const { runtime, messages } = setup();
    let allowRead = false;
    runtime.rememberRoleplayRead = () => allowRead;

    await expect(runtime.openGroupById('A')).resolves.toBeNull();
    expect(runtime.selected_group).toBeNull();
    expect(messages()).toEqual([]);

    allowRead = true;
    await expect(runtime.openGroupById('A')).resolves.toBe(true);
    expect(runtime.selected_group).toBe('A');
    expect(messages()).toEqual(['Hello from A1']);

    allowRead = false;
    await runtime.openGroupChat('A', 'A2');
    expect(runtime.groups[0].chat_id).toBe('A1');
    expect(runtime.selected_group).toBeNull();

    allowRead = true;
    await expect(runtime.openGroupById('A')).resolves.toBe(true);
    expect(runtime.selected_group).toBe('A');
    expect(messages()).toEqual(['Hello from A1']);

    allowRead = false;
    runtime.editGroup.mockClear();
    await runtime.openGroupChat('A', 'A2');
    expect(runtime.selected_group).toBeNull();
    expect(runtime.groups[0].chat_id).toBe('A1');
    expect(runtime.editGroup).not.toHaveBeenCalled();

    allowRead = true;
    await runtime.openGroupChat('A', 'A2');
    expect(runtime.editGroup).toHaveBeenCalledWith('A', true, false);
    expect(runtime.groups[0].chat_id).toBe('A2');
});

test.each([['another chat', 'A1'], ['the same chat again', 'A2']])(
    'an older group chat open that ends after %s opened leaves the newer one in place', async (_moment, newerChat) => {
        const { runtime, hold, messages } = setup();
        await expect(runtime.openGroupById('A')).resolves.toBe(true);
        const held = hold('get', 'A2');
        const older = runtime.openGroupChat('A', 'A2');
        await held.reached;
        await runtime.openGroupChat('A', newerChat);
        held.release();
        await older;

        expect(runtime.selected_group).toBe('A');
        expect(runtime.groups[0].chat_id).toBe(newerChat);
        expect(runtime.getCurrentChatId()).toBe(newerChat);
        expect(messages()).toEqual([`Hello from ${newerChat}`]);
    },
);

test('a group open replaced by a chat of the same group does not undo that chat', async () => {
    const { runtime, hold, messages } = setup();
    const held = hold('get', 'A1');
    const first = runtime.openGroupById('A');
    await held.reached;
    await runtime.openGroupChat('A', 'A2');
    held.release();

    await expect(first).resolves.toBeNull();
    expect(runtime.selected_group).toBe('A');
    expect(runtime.groups[0].chat_id).toBe('A2');
    expect(messages()).toEqual(['Hello from A2']);
});

test('a repeated openSavedGroupChat keeps the newer open when the older load ends', async () => {
    const { runtime, hold, messages } = setup();
    const held = hold('get', 'A2');
    const older = runtime.openSavedGroupChat('A', 'A2');
    await held.reached;
    await expect(runtime.openSavedGroupChat('A', 'A2')).resolves.toBe(true);
    held.release();

    await expect(older).resolves.toBe(false);
    expect(runtime.selected_group).toBe('A');
    expect(runtime.groups[0].chat_id).toBe('A2');
    expect(messages()).toEqual(['Hello from A2']);
});

test('a saved group chat that fails to load still rolls back its selection', async () => {
    const { runtime } = setup();
    runtime.rememberRoleplayRead = () => false;

    await expect(runtime.openSavedGroupChat('A', 'A2')).resolves.toBe(false);
    expect(runtime.selected_group).toBeNull();
    expect(runtime.groups[0].chat_id).toBe('A1');
});

const nothingOpenYet = async () => {};
const lastChatted = 1700000000000;
// openGroupChat stamps the chat it opens as last chatted, so its rollback has to put the old time back.
// openGroupById never stamps it, so there is nothing to check there.
const putsLastChattedBack = runtime => expect(runtime.groups[0].date_last_chat).toBe(lastChatted);

test.each([
    ['openGroupById', nothingOpenYet, runtime => runtime.openGroupById('A'), []],
    ['openGroupChat', nothingOpenYet, runtime => runtime.openGroupChat('A', 'A2'), [putsLastChattedBack]],
    ['openGroupChat on the group already open', runtime => runtime.openGroupById('A'),
        runtime => runtime.openGroupChat('A', 'A2'), [putsLastChattedBack]],
])('a group open that throws while checking the group (%s) rolls back so the next tap loads it', async (_name, before, open, rollbackChecks) => {
    const { runtime, messages } = setup();
    await before(runtime);
    runtime.groups[0].date_last_chat = lastChatted;
    // A member that no longer exists makes the check save the group, and that save fails.
    runtime.groups[0].members.push('gone.png');
    runtime.editGroup = jest.fn(async () => { throw new Error('group save failed'); });

    await expect(open(runtime)).rejects.toThrow('group save failed');
    expect(runtime.editGroup).toHaveBeenCalledWith('A', true, false);
    expect(runtime.selected_group).toBeNull();
    expect(runtime.groups[0].chat_id).toBe('A1');
    for (const check of rollbackChecks) check(runtime);

    runtime.editGroup = jest.fn(async () => true);
    await expect(runtime.openGroupById('A')).resolves.toBe(true);
    expect(runtime.selected_group).toBe('A');
    expect(messages()).toEqual(['Hello from A1']);
});

// The older open waits at the point where it throws; the newer open of the same group either finishes first
// or is still reading its chat when the older one fails.
const newerOpenStates = [
    ['has opened', async newer => {
        await newer();
        return async () => {};
    }],
    ['is still loading', async (newer, hold) => {
        const loading = hold('get', 'A2');
        const opening = newer();
        await loading.reached;
        return async () => {
            loading.release();
            await opening;
        };
    }],
];
// A member that no longer exists makes the group check save the group, and that save fails.
const memberGone = runtime => { runtime.groups[0].members.push('gone.png'); };
const groupSaveFails = ['save', 'A', 'group save failed'];
// The saved-chat route passes a failed chat read on to its caller instead of showing it.
const chatReadFails = ['get', 'A2', 'chat read failed'];

for (const [newerState, startNewer] of newerOpenStates) {
    test.each([
        ['openGroupById', memberGone, groupSaveFails, runtime => runtime.openGroupById('A'),
            runtime => runtime.openGroupChat('A', 'A2')],
        ['openGroupChat', memberGone, groupSaveFails, runtime => runtime.openGroupChat('A', 'A2'),
            runtime => runtime.openGroupChat('A', 'A2')],
        ['openSavedGroupChat', () => {}, chatReadFails, runtime => runtime.openSavedGroupChat('A', 'A2'),
            runtime => runtime.openSavedGroupChat('A', 'A2')],
    ])(`a group open that throws after a newer open of the same group ${newerState} leaves the newer open alone (%s)`,
        async (_name, prepare, [stage, id, reason], older, newer) => {
            const { runtime, hold, messages, visible } = setup();
            prepare(runtime);
            const failing = hold(stage, id);
            const olderOpen = older(runtime);
            await failing.reached;
            const finishNewer = await startNewer(() => newer(runtime), hold);

            failing.fail(new Error(reason));
            await expect(olderOpen).rejects.toThrow(reason);
            await finishNewer();

            expect({
                selected: runtime.selected_group,
                chatName: runtime.groups[0].chat_id,
                currentChat: runtime.getCurrentChatId(),
                messages: messages(),
                visible: visible(),
            }).toEqual({
                selected: 'A',
                chatName: 'A2',
                currentChat: 'A2',
                messages: ['Hello from A2'],
                visible: ['Hello from A2'],
            });
        },
    );
}


// The chat the user asked for last has to open. Each newer open below is still waiting for the previous chat to
// save or close (it has not touched the selection yet) when an older open gives up and puts things back.
const earlyWaits = [['saving the previous chat', 'flush'], ['closing the previous chat', 'clear']];
const openGroupA = async runtime => {
    await runtime.openGroupById('A');
    runtime.groups[0].chats.push('A3');
};
const failsWith = reason => [reason, opened => expect(opened).rejects.toThrow(reason)];
const showsReadError = (runtime, reason) => [reason, async opened => {
    await expect(opened).resolves.toBeFalsy();
    expect(runtime.toastr.error).toHaveBeenCalledWith(`Error: ${reason}`);
}];
const olderGroupOpens = [
    ['a group open that throws', memberGone, runtime => runtime.openGroupById('A'), ['save', 'A'],
        () => failsWith('group save failed')],
    ['a group open that cannot read its chat', () => {}, runtime => runtime.openGroupById('A'), ['get', 'A1'],
        runtime => showsReadError(runtime, 'chat read failed')],
    ['a chat switch that throws', async runtime => { await openGroupA(runtime); memberGone(runtime); },
        runtime => runtime.openGroupChat('A', 'A3'), ['save', 'A'], () => failsWith('group save failed')],
    ['a chat switch that cannot read its chat', openGroupA, runtime => runtime.openGroupChat('A', 'A3'),
        ['get', 'A3'], runtime => showsReadError(runtime, 'chat read failed')],
];
const olderCharacterOpens = [
    ['a character open that cannot read its chat', () => {}, runtime => runtime.selectCharacterById(0),
        ['char', 'cat-1'], runtime => showsReadError(runtime, 'chat read failed')],
    ['a chat switch that cannot read its chat', async runtime => { await runtime.selectCharacterById(0); },
        runtime => runtime.openCharacterChat('cat-2'), ['char', 'cat-2'],
        runtime => showsReadError(runtime, 'chat read failed')],
];

async function failOlderWhileNewerWaits({ runtime, hold }, [prepare, older, [stage, id], outcome], wait, newer) {
    await prepare(runtime);
    const failing = hold(stage, id);
    const olderOpen = older(runtime);
    await failing.reached;
    const waiting = hold(wait, 'all');
    const newerOpen = newer(runtime);
    await waiting.reached;

    const [reason, check] = outcome(runtime);
    failing.fail(new Error(reason));
    await check(olderOpen);
    waiting.release();
    await newerOpen;
}

for (const [waitName, wait] of earlyWaits) {
    test.each(olderGroupOpens)(
        `%s does not cancel a newer chat switch in the same group that is ${waitName}`,
        async (_name, ...older) => {
            const harness = setup();
            const { runtime, messages, visible } = harness;
            await failOlderWhileNewerWaits(harness, older, wait, runtime => runtime.openGroupChat('A', 'A2'));

            expect({
                selected: runtime.selected_group,
                chatName: runtime.groups[0].chat_id,
                currentChat: runtime.getCurrentChatId(),
                messages: messages(),
                visible: visible(),
            }).toEqual({
                selected: 'A',
                chatName: 'A2',
                currentChat: 'A2',
                messages: ['Hello from A2'],
                visible: ['Hello from A2'],
            });
        },
    );

    test.each(olderCharacterOpens)(
        `%s does not cancel a newer chat switch for the same character that is ${waitName}`,
        async (_name, ...older) => {
            const harness = setup();
            const { runtime, messages, visible } = harness;
            await failOlderWhileNewerWaits(harness, older, wait, runtime => runtime.openCharacterChat('cat-3'));

            expect({
                character: runtime.this_chid,
                selected: runtime.selected_group,
                chatName: runtime.characters[0].chat,
                messages: messages(),
                visible: visible(),
            }).toEqual({
                character: 0,
                selected: null,
                chatName: 'cat-3',
                messages: ['Hello from cat-3'],
                visible: ['Hello from cat-3'],
            });
        },
    );
}

// Two taps in a row while the previous chat is still saving: both opens wait for the same save and carry on in
// the order they were asked for. The one asked for last has to end up open, alone.
test.each([
    ['a character after a group', () => {}, runtime => runtime.openGroupById('A'),
        runtime => runtime.selectCharacterById(0), { group: null, character: 0, messages: ['Hello from cat-1'] }],
    ['a group after a character', () => {}, runtime => runtime.selectCharacterById(0),
        runtime => runtime.openGroupById('A'), { group: 'A', character: undefined, messages: ['Hello from A1'] }],
    ['a chat of the open character after a group', async runtime => { await runtime.selectCharacterById(0); },
        runtime => runtime.openGroupById('A'), runtime => runtime.openCharacterChat('cat-3'),
        { group: null, character: 0, messages: ['Hello from cat-3'] }],
    ['a chat of the open character after another character', async runtime => { await runtime.selectCharacterById(0); },
        runtime => runtime.selectCharacterById(1), runtime => runtime.openCharacterChat('cat-3'),
        { group: null, character: 0, messages: ['Hello from cat-3'] }],
    ['a chat of the open group after a character', async runtime => { await runtime.openGroupById('A'); },
        runtime => runtime.selectCharacterById(1), runtime => runtime.openGroupChat('A', 'A2'),
        { group: 'A', character: undefined, messages: ['Hello from A2'] }],
    ['a chat of the open group after another group', async runtime => { await runtime.openGroupById('A'); },
        runtime => runtime.openGroupById('B'), runtime => runtime.openGroupChat('A', 'A2'),
        { group: 'A', character: undefined, messages: ['Hello from A2'] }],
])('opening %s while the previous chat saves opens the one asked for last', async (_name, prepare, older, newer, expected) => {
    const { runtime, messages } = setup();
    await prepare(runtime);
    let finishSaving;
    const saved = new Promise(resolve => { finishSaving = resolve; });
    runtime.flushPendingChatSavesForNavigation = async () => { await saved; return true; };

    const olderOpen = older(runtime);
    const newerOpen = newer(runtime);
    finishSaving();
    await olderOpen;
    await newerOpen;

    expect({ group: runtime.selected_group, character: runtime.this_chid, messages: messages() }).toEqual(expected);
    expect(runtime.characters.map(character => character.chat)).toEqual(
        expected.messages[0] === 'Hello from cat-3' ? ['cat-3', 'dog-1'] : ['cat-1', 'dog-1']);
});

test('closing the chat while a chat switch waits for the previous chat to save keeps it closed', async () => {
    const { runtime, hold, messages } = setup();
    await runtime.openGroupById('A');
    const saving = hold('flush', 'all');
    const switching = runtime.openGroupChat('A', 'A2');
    await saving.reached;

    await expect(runtime.closeCurrentChat()).resolves.toBe(true);
    saving.release();
    await switching;

    expect({ selected: runtime.selected_group, chatName: runtime.groups[0].chat_id, messages: messages() })
        .toEqual({ selected: null, chatName: 'A1', messages: [] });
});

// A chat list keeps showing the chats of the character or group it was drawn for while another open runs, so a
// tap on one of them names its owner. The chat tapped last opens for that owner, whatever the other open had
// selected by then.
const listOwnerRows = [
    ['a character open that is closing the previous chat', ['clear', 'all'], runtime => runtime.selectCharacterById(1)],
    ['a character open that is loading its chat', ['char', 'dog-1'], runtime => runtime.selectCharacterById(1)],
    ['a group open that is closing the previous chat', ['clear', 'all'], runtime => runtime.openGroupById('A')],
    ['a group open that is loading its chat', ['get', 'A1'], runtime => runtime.openGroupById('A')],
];
test.each(listOwnerRows)('a chat of the previous character tapped in its list during %s opens for that character',
    async (_name, [stage, id], older) => {
        const { runtime, hold, messages, visible } = setup();
        await runtime.selectCharacterById(0);
        const waiting = hold(stage, id);
        const olderOpen = older(runtime);
        await waiting.reached;
        const newerOpen = runtime.openCharacterChat('cat-3', { avatar: 'cat.png' });
        waiting.release();
        await Promise.all([olderOpen, newerOpen]);
        expect({
            group: runtime.selected_group,
            character: runtime.this_chid,
            chatNames: runtime.characters.map(character => character.chat),
            groupChat: runtime.groups[0].chat_id,
            messages: messages(),
            visible: visible(),
        }).toEqual({
            group: null,
            character: 0,
            chatNames: ['cat-3', 'dog-1'],
            groupChat: 'A1',
            messages: ['Hello from cat-3'],
            visible: ['Hello from cat-3'],
        });
    });

test.each([
    ['a character open that is loading its chat', ['char', 'dog-1'], runtime => runtime.selectCharacterById(1)],
    ['a group open that is loading its chat', ['get', 'B1'], runtime => runtime.openGroupById('B')],
])('a chat of the previous group tapped in its list during %s opens for that group', async (_name, [stage, id], older) => {
    const { runtime, hold, messages, visible } = setup();
    await runtime.openGroupById('A');
    const waiting = hold(stage, id);
    const olderOpen = older(runtime);
    await waiting.reached;
    const newerOpen = runtime.openGroupChat('A', 'A2');
    waiting.release();
    await Promise.all([olderOpen, newerOpen]);
    expect({
        group: runtime.selected_group,
        character: runtime.this_chid,
        chatNames: runtime.characters.map(character => character.chat),
        groupChats: runtime.groups.map(group => group.chat_id),
        messages: messages(),
        visible: visible(),
    }).toEqual({
        group: 'A',
        character: undefined,
        chatNames: ['cat-1', 'dog-1'],
        groupChats: ['A2', 'B1'],
        messages: ['Hello from A2'],
        visible: ['Hello from A2'],
    });
});

// Home's recent chats warn only when the open failed, not when a newer tap took over.
test.each([
    ['saving the previous chat', ['flush', 'all']],
    ['closing the previous chat', ['clear', 'all']],
    ['loading its chat', ['char', 'cat-1']],
])('a recent chat replaced by a newer tap while %s does not warn', async (_name, [stage, id]) => {
    const { runtime, hold, messages } = setup();
    const waiting = hold(stage, id);
    const olderOpen = runtime.openRecentCharacterChat('cat.png', 'cat-1');
    await waiting.reached;
    await expect(runtime.selectCharacterById(1)).resolves.toBe(true);
    waiting.release();
    await expect(olderOpen).resolves.toBe(false);
    expect(runtime.toastr.warning).not.toHaveBeenCalled();
    expect(runtime.toastr.error).not.toHaveBeenCalled();
    expect({ character: runtime.this_chid, messages: messages() })
        .toEqual({ character: 1, messages: ['Hello from dog-1'] });
});

test('a recent chat that cannot be read still says so', async () => {
    const { runtime, hold, messages } = setup();
    const failing = hold('char', 'cat-1');
    const opening = runtime.openRecentCharacterChat('cat.png', 'cat-1');
    await failing.reached;
    failing.fail(new Error('chat read failed'));
    await expect(opening).resolves.toBe(false);
    expect(runtime.toastr.warning).toHaveBeenCalledWith('Could not open that recent chat. Try again.');
    expect({ character: runtime.this_chid, messages: messages() }).toEqual({ character: undefined, messages: [] });
});

// Deleting the open group is the latest thing asked for, so a chat switch in it that is still waiting gives up quietly.
const groupDeletes = [
    ['deleting it', runtime => runtime.deleteGroup('A')],
    ['deleting it in the bulk editor', runtime => runtime.bulkDeleteGroups(['A'])],
];
for (const [listing, removeFromList] of [['still listed', () => {}], ['gone', runtime => { runtime.groups.splice(0, 1); }]]) {
    test.each(groupDeletes)(`a chat switch waiting in the open group ends quietly after %s (group ${listing})`, async (_name, remove) => {
        const { runtime, hold, messages, visible } = setup();
        await runtime.openGroupById('A');
        runtime.editGroup.mockClear();
        const saving = hold('flush', 'all');
        const switching = runtime.openGroupChat('A', 'A2');
        await saving.reached;
        const reloading = hold('chars', 'all');
        const deleting = remove(runtime);
        await reloading.reached;
        removeFromList(runtime);
        reloading.release();
        await deleting;
        saving.release();
        await switching;

        expect({ selected: runtime.selected_group, messages: messages(), visible: visible() })
            .toEqual({ selected: null, messages: [], visible: [] });
        expect(runtime.editGroup).not.toHaveBeenCalled();
        expect(runtime.toastr.error).not.toHaveBeenCalled();
    });
}

// A group or chat that vanished is reported once, by the open that found it gone; a newer open of the same chat stops
// there, while a newer open of anything else still opens.
test.each([
    ['the group', runtime => { runtime.groups.splice(0, 1); }, 'A2'],
    // A group list reload brings a fresh copy of the group without the chat.
    ['the chat', runtime => { runtime.groups[0] = { ...runtime.groups[0], chats: ['A2'] }; }, 'A1'],
])('%s vanishing while two opens of it wait is reported once', async (_name, vanish, chatId) => {
    const { runtime, hold, messages } = setup();
    const loading = hold('get', 'A1');
    const olderOpen = runtime.openGroupById('A');
    await loading.reached;
    const saving = hold('flush', 'all');
    const newerOpen = runtime.openGroupChat('A', chatId);
    await saving.reached;
    vanish(runtime);
    loading.release();
    await expect(olderOpen).resolves.toBeNull();
    saving.release();
    await newerOpen;

    expect(runtime.toastr.error).toHaveBeenCalledTimes(1);
    expect({ selected: runtime.selected_group, messages: messages() }).toEqual({ selected: null, messages: [] });
});

test.each([
    ['the group', runtime => { runtime.groups.splice(0, 1); }, runtime => runtime.selectCharacterById(1),
        { selected: null, character: 1, messages: ['Hello from dog-1'] }],
    ['the chat', runtime => { runtime.groups[0] = { ...runtime.groups[0], chats: ['A2'] }; }, runtime => runtime.openGroupChat('A', 'A2'),
        { selected: 'A', character: undefined, messages: ['Hello from A2'] }],
])('%s vanishing does not stop a newer open of something else', async (_name, vanish, newer, expected) => {
    const { runtime, hold, messages } = setup();
    const loading = hold('get', 'A1');
    const olderOpen = runtime.openGroupById('A');
    await loading.reached;
    const saving = hold('flush', 'all');
    const newerOpen = newer(runtime);
    await saving.reached;
    vanish(runtime);
    loading.release();
    await expect(olderOpen).resolves.toBeNull();
    saving.release();
    await newerOpen;

    expect(runtime.toastr.error).toHaveBeenCalledTimes(1);
    expect({ selected: runtime.selected_group, character: runtime.this_chid, messages: messages() }).toEqual(expected);
});

test('renaming the open character ends a chat switch for it that is still waiting', async () => {
    const { runtime, hold, messages } = setup();
    await runtime.selectCharacterById(0);
    const saving = hold('flush', 'all');
    const switching = runtime.openCharacterChat('cat-3');
    await saving.reached;
    const reloading = hold('chars', 'all');
    const renaming = runtime.renameCharacter('Kit', { silent: true, renameChats: false });
    await reloading.reached;
    saving.release();
    await switching;
    renamedOnServer(runtime);
    reloading.release();
    await expect(renaming).resolves.toBe(true);

    expect({ character: runtime.this_chid, messages: messages() }).toEqual({ character: 0, messages: ['Hello from cat-1'] });
    expect(runtime.location.reload).not.toHaveBeenCalled();
});

// /random and /go open a chat like a tap; a /random that finds nobody changes nothing.
test('a /random that finds no character leaves a waiting open and the open group alone', async () => {
    const { runtime, hold, messages } = setup();
    await runtime.openGroupById('B');
    const saving = hold('flush', 'all');
    const opening = runtime.openGroupById('A');
    await saving.reached;
    await expect(runtime.doRandomChat(null, 'nobody')).resolves.toBeUndefined();
    expect(runtime.selected_group).toBe('B');
    saving.release();
    await expect(opening).resolves.toBe(true);

    expect(runtime.toastr.error).toHaveBeenCalledWith('No characters found');
    expect({ selected: runtime.selected_group, messages: messages() }).toEqual({ selected: 'A', messages: ['Hello from A1'] });
});

const characterCommands = [
    ['/random', runtime => { runtime.tag_map['dog.png'] = ['pets']; return runtime.doRandomChat(null, 'pets'); }, undefined],
    ['/go', runtime => runtime.goToCharacterCallback(null, 'Dog'), ''],
];

test.each(characterCommands)('%s replaces an open that is still waiting', async (_name, command) => {
    const { runtime, hold, messages, visible } = setup();
    const saving = hold('flush', 'all');
    const opening = runtime.openGroupById('A');
    await saving.reached;
    await expect(command(runtime)).resolves.toBe('Dog');
    saving.release();
    await expect(opening).resolves.toBeNull();

    expect({ selected: runtime.selected_group, character: Number(runtime.this_chid), messages: messages() })
        .toEqual({ selected: null, character: 1, messages: ['Hello from dog-1'] });
    expect(visible()).toEqual(['Hello from dog-1']);
    expect(runtime.setActiveCharacter.mock.calls).toEqual([['dog.png']]);
    expect(runtime.setActiveGroup.mock.calls).toEqual([[null]]);
});

const chatCommands = [...characterCommands, ['/go group', runtime => runtime.goToCharacterCallback(null, 'alpha'), '']];

test.each(chatCommands)('%s stays put when saving fails', async (_name, command, empty) => {
    const { runtime, visible } = setup();
    await runtime.selectCharacterById(0);
    runtime.flushPendingChatSavesForNavigation = async () => false;
    await expect(command(runtime)).resolves.toBe(empty);
    expect(visible()).toEqual(['Hello from cat-1']);
    expect(runtime.setActiveCharacter).not.toHaveBeenCalled();
    expect(runtime.setActiveGroup).not.toHaveBeenCalled();
});

test.each(chatCommands)('%s gives way to a newer selection during saving', async (_name, command, empty) => {
    const { runtime, hold, visible } = setup();
    const saving = hold('flush', 'all');
    const pending = command(runtime);
    await saving.reached;
    await expect(runtime.openGroupById('B')).resolves.toBe(true);
    saving.release();
    await expect(pending).resolves.toBe(empty);
    expect(visible()).toEqual(['Hello from B1']);
    expect(runtime.setActiveCharacter).not.toHaveBeenCalled();
    expect(runtime.setActiveGroup).not.toHaveBeenCalled();
});

test.each(characterCommands)('%s keeps live edits when choosing the current character', async (_name, command, empty) => {
    const { runtime, visible } = setup();
    await runtime.selectCharacterById(1);
    runtime.chat[0].mes = 'Edited';
    await runtime.printMessages();
    runtime.is_send_press = true;
    await expect(command(runtime)).resolves.toBe(empty);
    expect(runtime.setActiveCharacter).not.toHaveBeenCalled();
    expect(runtime.setActiveGroup).not.toHaveBeenCalled();
    runtime.is_send_press = false;
    await expect(command(runtime)).resolves.toBe('Dog');
    expect(visible()).toEqual(['Edited']);
    expect(runtime.setActiveCharacter.mock.calls).toEqual([['dog.png']]);
    expect(runtime.setActiveGroup.mock.calls).toEqual([[null]]);
});

test.each(chatCommands)('%s cannot claim success when another selection starts while scrolling', async (_name, command, empty) => {
    const { runtime, hold, visible } = setup();
    await command(runtime);
    runtime.setActiveCharacter.mockClear();
    runtime.setActiveGroup.mockClear();
    const scrolling = gateOnce(runtime, 'scrollReopenedChatToBottom');
    const pending = command(runtime);
    await scrolling.reached;
    const saving = hold('flush', 'all');
    const newer = runtime.selectCharacterById(0);
    await saving.reached;
    scrolling.answer();
    await expect(pending).resolves.toBe(empty);
    expect(runtime.setActiveCharacter).not.toHaveBeenCalled();
    expect(runtime.setActiveGroup).not.toHaveBeenCalled();
    saving.release();
    await expect(newer).resolves.toBe(true);
    expect(visible()).toEqual(['Hello from cat-1']);
});

test('/go opens a group and prefers a character with the same name', async () => {
    const { runtime, visible } = setup();
    await expect(runtime.goToCharacterCallback(null, 'alpha')).resolves.toBe('Alpha');
    expect(visible()).toEqual(['Hello from A1']);
    runtime.groups[1].name = 'Cat';
    await expect(runtime.goToCharacterCallback(null, 'Cat')).resolves.toBe('Cat');
    expect(visible()).toEqual(['Hello from cat-1']);
    expect(runtime.setActiveCharacter.mock.calls).toEqual([[null], ['cat.png']]);
    expect(runtime.setActiveGroup.mock.calls).toEqual([['A'], [null]]);
});

test('commands handle an empty roster and /random can select index zero', async () => {
    const { runtime, visible } = setup();
    const [cat] = runtime.characters.splice(0);
    await expect(runtime.goToCharacterCallback(null, 'Cat')).resolves.toBe('');
    await expect(runtime.doRandomChat()).resolves.toBeUndefined();
    expect(runtime.toastr.error).toHaveBeenCalledWith('No characters found');
    expect(runtime.setActiveCharacter).not.toHaveBeenCalled();
    expect(runtime.setActiveGroup).not.toHaveBeenCalled();
    runtime.characters.push(cat);
    await expect(runtime.doRandomChat()).resolves.toBe('Cat');
    expect(visible()).toEqual(['Hello from cat-1']);
    expect(runtime.setActiveCharacter.mock.calls).toEqual([['cat.png']]);
    expect(runtime.setActiveGroup.mock.calls).toEqual([[null]]);
});

// Each open checks after saving the previous chat and again after closing it that nothing newer was asked for.
const overtakenOpens = [
    ['openSavedCharacterChat', async () => {}, runtime => runtime.openSavedCharacterChat('cat.png', 'cat-2'),
        runtime => runtime.selectCharacterById(1),
        { group: null, character: 1, chats: ['cat-1', 'dog-1'], groupChats: ['A1', 'B1'], messages: ['Hello from dog-1'] }],
    ['openCharacterChat', runtime => runtime.selectCharacterById(0), runtime => runtime.openCharacterChat('cat-2'),
        runtime => runtime.openCharacterChat('cat-3'),
        { group: null, character: 0, chats: ['cat-3', 'dog-1'], groupChats: ['A1', 'B1'], messages: ['Hello from cat-3'] }],
    ['selectCharacterById', async () => {}, runtime => runtime.selectCharacterById(0), runtime => runtime.openGroupById('B'),
        { group: 'B', character: undefined, chats: ['cat-1', 'dog-1'], groupChats: ['A1', 'B1'], messages: ['Hello from B1'] }],
    ['openSavedGroupChat', async () => {}, runtime => runtime.openSavedGroupChat('A', 'A2'), runtime => runtime.openGroupById('B'),
        { group: 'B', character: undefined, chats: ['cat-1', 'dog-1'], groupChats: ['A1', 'B1'], messages: ['Hello from B1'] }],
    ['openGroupChat', openGroupA, runtime => runtime.openGroupChat('A', 'A2'), runtime => runtime.openGroupChat('A', 'A3'),
        { group: 'A', character: undefined, chats: ['cat-1', 'dog-1'], groupChats: ['A3', 'B1'], messages: ['Hello from A3'] }],
    ['openGroupById', async () => {}, runtime => runtime.openGroupById('A'), runtime => runtime.selectCharacterById(1),
        { group: null, character: 1, chats: ['cat-1', 'dog-1'], groupChats: ['A1', 'B1'], messages: ['Hello from dog-1'] }],
];
for (const [waitName, wait] of earlyWaits) {
    test.each(overtakenOpens)(`%s stops when a newer open finishes while it is ${waitName}`,
        async (_name, prepare, older, newer, expected) => {
            const { runtime, hold, messages, visible } = setup();
            await prepare(runtime);
            const waiting = hold(wait, 'all');
            const olderOpen = older(runtime);
            await waiting.reached;
            await newer(runtime);
            waiting.release();
            await olderOpen;

            expect({
                group: runtime.selected_group,
                character: runtime.this_chid,
                chats: runtime.characters.map(character => character.chat),
                groupChats: runtime.groups.map(group => group.chat_id),
                messages: messages(),
            }).toEqual(expected);
            expect(visible()).toEqual(expected.messages);
        });
}

test.each([
    ['a saved character chat', openGroupA, runtime => runtime.openGroupChat('A', 'A2'),
        runtime => runtime.openSavedCharacterChat('dog.png', 'dog-2'),
        { group: null, character: 1, chats: ['cat-1', 'dog-2'], groupChats: ['A1', 'B1'], messages: ['Hello from dog-2'] }],
    ['a saved group chat', runtime => runtime.selectCharacterById(0), runtime => runtime.openCharacterChat('cat-2'),
        runtime => runtime.openSavedGroupChat('B', 'B1'),
        { group: 'B', character: undefined, chats: ['cat-1', 'dog-1'], groupChats: ['A1', 'B1'], messages: ['Hello from B1'] }],
])('opening %s from a link replaces a chat switch that is still waiting', async (_name, prepare, older, newer, expected) => {
    const { runtime, hold, messages } = setup();
    await prepare(runtime);
    const saving = hold('flush', 'all');
    const olderOpen = older(runtime);
    await saving.reached;
    await newer(runtime);
    saving.release();
    await olderOpen;

    expect({
        group: runtime.selected_group,
        character: runtime.this_chid,
        chats: runtime.characters.map(character => character.chat),
        groupChats: runtime.groups.map(group => group.chat_id),
        messages: messages(),
    }).toEqual(expected);
});

// The assistant's new chat starts only once the assistant is the open character.
test('a new assistant chat is not started for a character tapped while the assistant was opening', async () => {
    const { runtime, hold, messages } = setup();
    const saving = hold('flush', 'all');
    const starting = runtime.openPermanentAssistantChat();
    await saving.reached;
    await expect(runtime.selectCharacterById(1)).resolves.toBe(true);
    saving.release();
    await starting;

    expect(runtime.doNewChat).not.toHaveBeenCalled();
    expect({ character: runtime.this_chid, messages: messages() }).toEqual({ character: 1, messages: ['Hello from dog-1'] });
});

test('a new assistant chat starts once the assistant is open', async () => {
    const { runtime } = setup();
    await runtime.openPermanentAssistantChat();

    expect(runtime.this_chid).toBe(0);
    expect(runtime.doNewChat).toHaveBeenCalledWith({ deleteCurrentChat: false });
});

test('a new assistant chat asked for while a reply is still coming says why it did not start', async () => {
    const { runtime } = setup();
    runtime.is_send_press = true;
    await runtime.openPermanentAssistantChat();

    expect(runtime.toastr.info).toHaveBeenCalledWith('Stop the current reply before starting a new chat.');
    expect(runtime.doNewChat).not.toHaveBeenCalled();
    expect(runtime.this_chid).toBeUndefined();
});

// A chat tapped while a delete or rename waits for the server is newer than it, so it opens; the delete or rename
// closes the chat only while what it changed is still on screen.
const renamedOnServer = runtime => {
    runtime.serverCharacters = [{ avatar: 'kit.png', name: 'Kit', chat: 'cat-1' }, { avatar: 'dog.png', name: 'Dog', chat: 'dog-1' }];
};
test.each([
    ['deleting the open group', runtime => runtime.openGroupById('A'), runtime => runtime.deleteGroup('A'), 'delete', () => {}],
    ['deleting the open group in the bulk editor', runtime => runtime.openGroupById('A'),
        runtime => runtime.bulkDeleteGroups(['A']), 'delete', () => {}],
    ['renaming the open character', runtime => runtime.selectCharacterById(0),
        runtime => runtime.renameCharacter('Kit', { silent: true, renameChats: false }), 'rename', renamedOnServer],
])('a chat tapped while %s waits for the server opens', async (_name, prepare, change, stage, onServer) => {
    const { runtime, hold, messages, visible } = setup();
    await prepare(runtime);
    const answering = hold(stage, 'all');
    const changing = change(runtime);
    await answering.reached;
    const saving = hold('flush', 'all');
    const tapped = runtime.selectCharacterById(1);
    await saving.reached;
    onServer(runtime);
    answering.release();
    await changing;
    saving.release();
    await expect(tapped).resolves.toBe(true);

    expect({ group: runtime.selected_group, character: runtime.this_chid, messages: messages(), visible: visible() })
        .toEqual({ group: null, character: 1, messages: ['Hello from dog-1'], visible: ['Hello from dog-1'] });
    expect(runtime.location.reload).not.toHaveBeenCalled();
});

test.each([
    ['deleting the open group', runtime => runtime.openGroupById('A'), runtime => runtime.deleteGroup('A'), 'delete', () => {}],
    ['renaming the open character', runtime => runtime.selectCharacterById(0),
        runtime => runtime.renameCharacter('Kit', { silent: true, renameChats: false }), 'rename', renamedOnServer],
])('a chat tapped while %s waits for the server, and opened before the answer, stays open', async (_name, prepare, change, stage, onServer) => {
    const { runtime, hold, messages } = setup();
    await prepare(runtime);
    const answering = hold(stage, 'all');
    const changing = change(runtime);
    await answering.reached;
    await expect(runtime.selectCharacterById(1)).resolves.toBe(true);
    onServer(runtime);
    answering.release();
    await changing;

    expect({ group: runtime.selected_group, character: runtime.this_chid, messages: messages() })
        .toEqual({ group: null, character: 1, messages: ['Hello from dog-1'] });
    expect(runtime.location.reload).not.toHaveBeenCalled();
});

// A chat list drawn for a character that has since been deleted or renamed opens nothing and says so, leaving the
// chat on screen as it was.
test('a chat tapped in the list of a character that no longer exists leaves the open chat alone', async () => {
    const { runtime, messages, visible } = setup();
    await runtime.selectCharacterById(0);
    await runtime.openCharacterChat('gone-2', { avatar: 'gone.png' });

    expect({ character: runtime.this_chid, messages: messages(), visible: visible() })
        .toEqual({ character: 0, messages: ['Hello from cat-1'], visible: ['Hello from cat-1'] });
    expect(runtime.toastr.error).toHaveBeenCalledWith('Character not found.');
});

test('a chat whose character is deleted while the previous chat saves says so and leaves nothing half open', async () => {
    const { runtime, hold, messages, visible } = setup();
    await runtime.selectCharacterById(0);
    const saving = hold('flush', 'all');
    const opening = runtime.openCharacterChat('dog-2', { avatar: 'dog.png' });
    await saving.reached;
    runtime.characters.splice(1, 1);
    saving.release();
    await opening;

    expect({ group: runtime.selected_group, character: runtime.this_chid, messages: messages(), visible: visible() })
        .toEqual({ group: null, character: undefined, messages: [], visible: [] });
    expect(runtime.toastr.error).toHaveBeenCalledWith('Character not found.');
});

// A chat of a group that went missing ends a plain open of that group too: the group still records that chat as its
// current one, so the plain open would only report the same missing chat again. No tap reaches this today, because a
// plain open of a group that is already on screen returns at once, so the module is checked directly.
test('a missing chat also ends a plain open of its group, but not an open of another chat or group', () => {
    const { claimChatOpenRequest, endChatOpensFor } = chatOpenRequests;
    const plain = claimChatOpenRequest({ group: 'A' });
    endChatOpensFor('A', 'A1');
    expect(plain.isLatest()).toBe(false);

    const otherChat = claimChatOpenRequest({ group: 'A', chat: 'A2' });
    endChatOpensFor('A', 'A1');
    expect(otherChat.isLatest()).toBe(true);

    const otherGroup = claimChatOpenRequest({ group: 'B' });
    endChatOpensFor('A', 'A1');
    expect(otherGroup.isLatest()).toBe(true);
});

// Ending an open is not a newer request, so whoever started it sees a failure rather than being overtaken.
test('an open ended because its group vanished counts as failed, a newer claim as overtaken', () => {
    const { claimChatOpenRequest, endChatOpensFor, markChatOpenRequests } = chatOpenRequests;
    claimChatOpenRequest({ group: 'A' });
    const ended = markChatOpenRequests();
    endChatOpensFor('A');
    expect(ended.claimedSince()).toBe(false);

    claimChatOpenRequest({ group: 'A' });
    const replaced = markChatOpenRequests();
    expect(replaced.claimedSince()).toBe(false);
    claimChatOpenRequest();
    expect(replaced.claimedSince()).toBe(true);
});

test('a renamed character is followed only while its old avatar is gone from the list', () => {
    const { noteRenamedCharacter, followRenamedCharacter } = chatOpenRequests;
    noteRenamedCharacter('fern.png', 'fern-2.png');
    noteRenamedCharacter('fern-2.png', 'fern-3.png');
    noteRenamedCharacter('loop-a.png', 'loop-b.png');
    noteRenamedCharacter('loop-b.png', 'loop-a.png');

    expect(followRenamedCharacter('fern.png', avatar => avatar === 'fern-3.png')).toBe('fern-3.png');
    // A new character took the old file name, so a list drawn for that name means the new one.
    expect(followRenamedCharacter('fern.png', avatar => ['fern.png', 'fern-3.png'].includes(avatar))).toBe('fern.png');
    expect(followRenamedCharacter('loop-a.png', () => false)).toBe('loop-a.png');
});

// The character open's own check after the previous chat closed, with a character as the newer open.
test('a character open stops when another character opens while it closes the previous chat', async () => {
    const { runtime, hold, messages } = setup();
    const closing = hold('clear', 'all');
    const olderOpen = runtime.selectCharacterById(0);
    await closing.reached;
    await expect(runtime.selectCharacterById(1)).resolves.toBe(true);
    closing.release();
    await expect(olderOpen).resolves.toBeNull();

    expect({ character: runtime.this_chid, chats: runtime.characters.map(c => c.chat), messages: messages() })
        .toEqual({ character: 1, chats: ['cat-1', 'dog-1'], messages: ['Hello from dog-1'] });
});

// The chats archive opens a chat's group or character first. The host answers null both when a newer open took
// over and when the open failed (its reason already shown), so the archive must tell the two apart.
function archiveJumper(runtime) {
    Object.assign(runtime, {
        AbortController, DOMException, setTimeout, clearTimeout,
        archiveHost: async () => ({
            get this_chid() { return runtime.this_chid; },
            setActiveGroup(id) { runtime.archiveActive = ['group', id]; },
            setActiveCharacter(avatar) { runtime.archiveActive = ['character', avatar]; },
        }),
        archiveGroupChats: async () => ({
            get selected_group() { return runtime.selected_group; },
            get groups() { return runtime.groups; },
            openGroupById: (id, options) => runtime.openGroupById(id, options),
        }),
    });
    vm.runInContext(archiveJumps, runtime);
    const ctx = {
        get characters() { return runtime.characters; },
        getCurrentChatId: () => runtime.getCurrentChatId(),
        selectCharacterById: (id, options) => runtime.selectCharacterById(id, options),
        openCharacterChat: fileName => runtime.openCharacterChat(fileName),
        openGroupChat: (groupId, chatId) => runtime.openGroupChat(groupId, chatId),
        closeCurrentChat: () => runtime.closeCurrentChat(),
        saveSettingsDebounced() {},
        eventSource: { on() {}, removeListener() {} },
        eventTypes: { CHAT_CHANGED: 'chat_changed' },
    };
    const control = { querySelector: () => ({ textContent: 'Open chat' }), setAttribute() {}, removeAttribute() {} };
    return row => runtime.jumpToChat(ctx, {}, row, control);
}

const archiveError = 'Could not open this chat. The archive is still available.';
const groupRow = { kind: 'group', groupId: 'A', file_id: 'A1' };

// A group that still exists but cannot open gets the archive's own message too; a deleted one has already said so.
test.each([
    ['cannot read its chat', hold => hold.fail(new Error('chat read failed')), () => {},
        ['Error: chat read failed', archiveError]],
    ['finds its group deleted', hold => hold.release(), runtime => { runtime.groups.splice(0, 1); },
        ['The group \'Alpha\' no longer exists, so it could not open.']],
])('a group the archive opens that %s puts the previous chat back and says so',
    async (_name, answer, meanwhile, toasts) => {
        const { runtime, hold, messages } = setup();
        await expect(runtime.selectCharacterById(0)).resolves.toBe(true);
        const jump = archiveJumper(runtime);
        const loading = hold('get', 'A1');
        const jumping = jump(groupRow);
        await loading.reached;
        meanwhile(runtime);
        answer(loading);
        await jumping;

        expect({ group: runtime.selected_group, character: runtime.this_chid, messages: messages() })
            .toEqual({ group: null, character: 0, messages: ['Hello from cat-1'] });
        expect(runtime.toastr.error.mock.calls.map(([text]) => text)).toEqual(toasts);
    });

test('a group the archive opens that a newer tap overtakes stops quietly and leaves the newer chat open', async () => {
    const { runtime, hold, messages } = setup();
    await expect(runtime.selectCharacterById(0)).resolves.toBe(true);
    const jump = archiveJumper(runtime);
    const loading = hold('get', 'A1');
    const jumping = jump(groupRow);
    await loading.reached;
    await expect(runtime.selectCharacterById(1)).resolves.toBe(true);
    loading.release();
    await jumping;

    expect({ group: runtime.selected_group, character: runtime.this_chid, messages: messages() })
        .toEqual({ group: null, character: 1, messages: ['Hello from dog-1'] });
    expect(runtime.toastr.error).not.toHaveBeenCalled();
});

// A group delete the server refuses or never answers changes nothing, so it must not cancel a chat asked for before
// or during it. The server's answer comes when the test says so.
function serverAnswers(runtime, answer) {
    let arrive;
    let reply;
    const reached = new Promise(resolve => { arrive = resolve; });
    const replied = new Promise(resolve => { reply = resolve; });
    runtime.sendRoleplayLifecycle = async () => {
        arrive();
        await replied;
        return answer();
    };
    return { reached, reply };
}
const failedDeletes = [
    ['refuses it', () => ({ ok: false }), {
        single: deleting => expect(deleting).resolves.toBeUndefined(),
        bulk: deleting => expect(deleting).rejects.toThrow('Could not delete group A'),
    }],
    ['cannot be reached', () => { throw new Error('Network down'); }, {
        single: deleting => expect(deleting).rejects.toThrow('Network down'),
        bulk: deleting => expect(deleting).rejects.toThrow('Network down'),
    }],
];
const groupDeleteKinds = [
    ['deleting the open group', 'single', runtime => runtime.deleteGroup('A')],
    ['deleting the open group in the bulk editor', 'bulk', runtime => runtime.bulkDeleteGroups(['A'])],
];
const waitingTaps = [['saving the previous chat', 'flush', 'all'], ['closing the previous chat', 'clear', 'all'],
    ['loading its chat', 'char', 'dog-1']];

test.each(failedDeletes.flatMap(([answerName, answer, outcomes]) => groupDeleteKinds.flatMap(([kind, shape, remove]) =>
    waitingTaps.map(([waitName, stage, id]) => [`${kind} (the server ${answerName})`, waitName, answer,
        outcomes[shape], remove, stage, id]))))(
    '%s leaves a chat that is %s alone',
    async (_name, _waitName, answer, outcome, remove, stage, id) => {
        const { runtime, hold, messages, visible } = setup();
        await expect(runtime.openGroupById('A')).resolves.toBe(true);
        const waiting = hold(stage, id);
        const tapped = runtime.selectCharacterById(1);
        await waiting.reached;
        const server = serverAnswers(runtime, answer);
        const deleting = remove(runtime);
        await server.reached;
        server.reply();
        await outcome(deleting);
        waiting.release();
        await expect(tapped).resolves.toBe(true);

        expect({ group: runtime.selected_group, character: runtime.this_chid, messages: messages(), visible: visible() })
            .toEqual({ group: null, character: 1, messages: ['Hello from dog-1'], visible: ['Hello from dog-1'] });
        expect(runtime.toastr.error).not.toHaveBeenCalled();
    });

test.each(failedDeletes.flatMap(([answerName, answer, outcomes]) => groupDeleteKinds.map(([kind, shape, remove]) =>
    [`${kind} (the server ${answerName})`, answer, outcomes[shape], remove])))(
    'a chat tapped while %s still opens',
    async (_name, answer, outcome, remove) => {
        const { runtime, hold, messages } = setup();
        await expect(runtime.openGroupById('A')).resolves.toBe(true);
        const server = serverAnswers(runtime, answer);
        const deleting = remove(runtime);
        await server.reached;
        const saving = hold('flush', 'all');
        const tapped = runtime.selectCharacterById(1);
        await saving.reached;
        server.reply();
        await outcome(deleting);
        saving.release();
        await expect(tapped).resolves.toBe(true);

        expect({ group: runtime.selected_group, character: runtime.this_chid, messages: messages() })
            .toEqual({ group: null, character: 1, messages: ['Hello from dog-1'] });
    });

test('a group opened while the bulk editor deletes it is left open when its delete fails', async () => {
    const { runtime, messages } = setup();
    await expect(runtime.openGroupById('A')).resolves.toBe(true);
    let arrive;
    let reply;
    const reached = new Promise(resolve => { arrive = resolve; });
    const replied = new Promise(resolve => { reply = resolve; });
    runtime.sendRoleplayLifecycle = async (_url, { id }) => {
        if (id === 'A') return { ok: true };
        arrive();
        await replied;
        throw new Error('Network down');
    };
    const deleting = runtime.bulkDeleteGroups(['A', 'B']);
    await reached;
    await expect(runtime.openGroupById('B')).resolves.toBe(true);
    reply();
    await expect(deleting).rejects.toThrow('Network down');

    expect({ group: runtime.selected_group, messages: messages() })
        .toEqual({ group: 'B', messages: ['Hello from B1'] });
});

// A rename only reselects the character when nothing newer was asked for while the server renamed it.
test('closing the chat while the open character is renamed keeps it closed', async () => {
    const { runtime, hold, messages } = setup();
    await expect(runtime.selectCharacterById(0)).resolves.toBe(true);
    const answering = hold('rename', 'all');
    const renaming = runtime.renameCharacter('Kit', { silent: true, renameChats: false });
    await answering.reached;
    const saving = hold('flush', 'all');
    const closing = runtime.closeCurrentChat();
    await saving.reached;
    const listing = hold('chars', 'all');
    renamedOnServer(runtime);
    answering.release();
    await listing.reached;
    saving.release();
    await expect(closing).resolves.toBe(true);
    listing.release();
    await expect(renaming).resolves.toBe(true);

    expect({ group: runtime.selected_group, character: runtime.this_chid, messages: messages() })
        .toEqual({ group: null, character: undefined, messages: [] });
    expect(runtime.location.reload).not.toHaveBeenCalled();
});

test('renaming past chats does not reload over a chat that started loading during the rename', async () => {
    const { runtime, hold, messages } = setup();
    await expect(runtime.selectCharacterById(0)).resolves.toBe(true);
    const reloading = jest.spyOn(runtime, 'reloadCurrentChat');
    const answering = hold('rename', 'all');
    const renaming = runtime.renameCharacter('Kit', { silent: true, renameChats: true });
    await answering.reached;
    const loading = hold('char', 'dog-1');
    const tapped = runtime.selectCharacterById(1);
    await loading.reached;
    renamedOnServer(runtime);
    answering.release();
    await expect(renaming).resolves.toBe(true);
    loading.release();
    await expect(tapped).resolves.toBe(true);

    expect({ group: runtime.selected_group, character: runtime.this_chid, messages: messages() })
        .toEqual({ group: null, character: 1, messages: ['Hello from dog-1'] });
    expect(reloading).not.toHaveBeenCalled();
});

test('a chat tapped while a rename updates past chats is not reloaded over', async () => {
    const { runtime, hold, messages } = setup();
    await expect(runtime.selectCharacterById(0)).resolves.toBe(true);
    const reloading = jest.spyOn(runtime, 'reloadCurrentChat');
    let enter;
    let finish;
    const entered = new Promise(resolve => { enter = resolve; });
    const finished = new Promise(resolve => { finish = resolve; });
    runtime.renamePastChats = async () => {
        enter();
        await finished;
    };
    const answering = hold('rename', 'all');
    const renaming = runtime.renameCharacter('Kit', { silent: true, renameChats: true });
    await answering.reached;
    renamedOnServer(runtime);
    answering.release();
    await entered;
    const loading = hold('char', 'dog-1');
    const tapped = runtime.selectCharacterById(1);
    await loading.reached;
    finish();
    await expect(renaming).resolves.toBe(true);
    loading.release();
    await expect(tapped).resolves.toBe(true);

    expect({ character: runtime.this_chid, messages: messages() })
        .toEqual({ character: 1, messages: ['Hello from dog-1'] });
    expect(reloading).not.toHaveBeenCalled();
});

test('a chat of the character tapped in its list while the character is renamed opens for the renamed character', async () => {
    const { runtime, hold, messages } = setup();
    await expect(runtime.selectCharacterById(0)).resolves.toBe(true);
    const answering = hold('rename', 'all');
    const renaming = runtime.renameCharacter('Kit', { silent: true, renameChats: false });
    await answering.reached;
    const saving = hold('flush', 'all');
    const tapped = runtime.openCharacterChat('cat-3', { avatar: 'cat.png' });
    await saving.reached;
    renamedOnServer(runtime);
    answering.release();
    await expect(renaming).resolves.toBe(true);
    saving.release();
    await tapped;

    expect({ character: runtime.this_chid, chats: runtime.characters.map(character => character.chat), messages: messages() })
        .toEqual({ character: 0, chats: ['cat-3', 'dog-1'], messages: ['Hello from cat-3'] });
    expect(runtime.toastr.error).not.toHaveBeenCalled();
});

test('a chat list drawn before a rename still opens the renamed character\'s chat', async () => {
    const { runtime, hold, messages } = setup();
    await expect(runtime.selectCharacterById(0)).resolves.toBe(true);
    const answering = hold('rename', 'all');
    const renaming = runtime.renameCharacter('Kit', { silent: true, renameChats: false });
    await answering.reached;
    renamedOnServer(runtime);
    answering.release();
    await expect(renaming).resolves.toBe(true);
    await runtime.openCharacterChat('cat-3', { avatar: 'cat.png' });

    expect({ character: runtime.this_chid, chats: runtime.characters.map(character => character.chat), messages: messages() })
        .toEqual({ character: 0, chats: ['cat-3', 'dog-1'], messages: ['Hello from cat-3'] });
    expect(runtime.toastr.error).not.toHaveBeenCalled();
});

// After the archive selects a chat's group or character it may still switch to the chat itself, and its own save
// can fail while a newer chat waits. Either way a chat asked for meanwhile stays, with no archive error.
test.each([
    ['group', ['get', 'A2'], { kind: 'group', groupId: 'A', file_id: 'A2' }],
    ['character', ['char', 'cat-2'], { kind: 'character', avatar: 'cat.png', file_id: 'cat-2' }],
])('an archive jump whose %s chat switch a newer tap overtakes leaves the newer chat open', async (_kind, [stage, id], row) => {
    const { runtime, hold, messages } = setup();
    await expect(runtime.selectCharacterById(0)).resolves.toBe(true);
    const jump = archiveJumper(runtime);
    const loading = hold(stage, id);
    const jumping = jump(row);
    await loading.reached;
    await expect(runtime.selectCharacterById(1)).resolves.toBe(true);
    loading.release();
    await jumping;

    expect({ group: runtime.selected_group, character: runtime.this_chid, messages: messages() })
        .toEqual({ group: null, character: 1, messages: ['Hello from dog-1'] });
    expect(runtime.toastr.error).not.toHaveBeenCalled();
});

test('an archive jump whose save fails after a newer tap leaves the newer chat open', async () => {
    const { runtime, messages } = setup();
    await expect(runtime.selectCharacterById(1)).resolves.toBe(true);
    let arrive;
    let answerSave;
    const reached = new Promise(resolve => { arrive = resolve; });
    const answered = new Promise(resolve => { answerSave = resolve; });
    let first = true;
    runtime.flushPendingChatSavesForNavigation = async () => {
        if (!first) return true;
        first = false;
        arrive();
        return answered;
    };
    const jump = archiveJumper(runtime);
    const jumping = jump({ kind: 'character', avatar: 'cat.png', file_id: 'cat-1' });
    await reached;
    await expect(runtime.openGroupById('A')).resolves.toBe(true);
    answerSave(false);
    await jumping;

    expect({ group: runtime.selected_group, character: runtime.this_chid, messages: messages() })
        .toEqual({ group: 'A', character: undefined, messages: ['Hello from A1'] });
    expect(runtime.toastr.error).not.toHaveBeenCalled();
});

test('an archive jump whose chat cannot be read puts the previous chat back and says so', async () => {
    const { runtime, hold, messages } = setup();
    await expect(runtime.selectCharacterById(0)).resolves.toBe(true);
    const jump = archiveJumper(runtime);
    const loading = hold('get', 'A2');
    const jumping = jump({ kind: 'group', groupId: 'A', file_id: 'A2' });
    await loading.reached;
    loading.fail(new Error('chat read failed'));
    await jumping;

    expect({ group: runtime.selected_group, character: runtime.this_chid, messages: messages() })
        .toEqual({ group: null, character: 0, messages: ['Hello from cat-1'] });
    expect(runtime.toastr.error.mock.calls.map(([text]) => text)).toEqual(['Error: chat read failed', archiveError]);
});

// The list reload after a rename sorts by file name, so the renamed character can move past the one tapped.
test('a character tapped while the open one is renamed opens even when the rename moves it in the list', async () => {
    const { runtime, hold, messages } = setup();
    await expect(runtime.selectCharacterById(0)).resolves.toBe(true);
    const answering = hold('rename', 'all');
    const renaming = runtime.renameCharacter('Kit', { silent: true, renameChats: false });
    await answering.reached;
    const saving = hold('flush', 'all');
    const tapped = runtime.selectCharacterById(1);
    await saving.reached;
    runtime.serverCharacters = [{ avatar: 'dog.png', name: 'Dog', chat: 'dog-1' }, { avatar: 'kit.png', name: 'Kit', chat: 'cat-1' }];
    answering.release();
    await expect(renaming).resolves.toBe(true);
    saving.release();
    await expect(tapped).resolves.toBe(true);

    expect({ character: runtime.this_chid, avatar: runtime.characters[runtime.this_chid]?.avatar, messages: messages() })
        .toEqual({ character: 0, avatar: 'dog.png', messages: ['Hello from dog-1'] });
    expect(runtime.location.reload).not.toHaveBeenCalled();
});

test('a character deleted while its open waits says so and leaves nothing half open', async () => {
    const { runtime, hold, messages } = setup();
    await expect(runtime.selectCharacterById(0)).resolves.toBe(true);
    runtime.chat_metadata = { note: 'about cat-1' };
    const saving = hold('flush', 'all');
    const tapped = runtime.selectCharacterById(1);
    await saving.reached;
    runtime.characters.splice(1, 1);
    saving.release();
    await expect(tapped).resolves.toBe(false);

    expect(runtime.toastr.error).toHaveBeenCalledWith('Character not found.');
    expect({ character: runtime.this_chid, group: runtime.selected_group, messages: messages(), metadata: runtime.chat_metadata })
        .toEqual({ character: undefined, group: null, messages: [], metadata: {} });
});

// A rename that finds a newer open waiting keeps the renamed character on screen until that open takes over.
// The list reload names it only when no character save is pending, so the rename does it if that open fails.
test('a renamed character keeps its new name when a chat tapped during the rename cannot open', async () => {
    const { runtime, hold, messages } = setup();
    await expect(runtime.selectCharacterById(0)).resolves.toBe(true);
    runtime.pendingCharacterSaveTimer = 1;
    const answering = hold('rename', 'all');
    const renaming = runtime.renameCharacter('Kit', { silent: true, renameChats: false });
    await answering.reached;
    let saveStarted;
    let answerSave;
    const started = new Promise(resolve => { saveStarted = resolve; });
    const saved = new Promise(resolve => { answerSave = resolve; });
    runtime.flushPendingChatSavesForNavigation = async () => { saveStarted(); return saved; };
    const tapped = runtime.selectCharacterById(1);
    await started;
    renamedOnServer(runtime);
    answering.release();
    await expect(renaming).resolves.toBe(true);
    answerSave(false);
    await expect(tapped).resolves.toBe(false);

    expect({ character: runtime.this_chid, avatar: runtime.characters[runtime.this_chid]?.avatar, name: runtime.name2, messages: messages() })
        .toEqual({ character: 0, avatar: 'kit.png', name: 'Kit', messages: ['Hello from cat-1'] });
    expect(runtime.location.reload).not.toHaveBeenCalled();
});

// A delete ends only opens of the group it deleted, and closes only that group's own chat.
for (const [waitName, wait] of earlyWaits) {
    test.each([
        ['deleting a group', runtime => runtime.deleteGroup('A')],
        ['deleting a group in the bulk editor', runtime => runtime.bulkDeleteGroups(['A'])],
    ])(`%s leaves a chat of something else that is ${waitName} alone`, async (_name, deleting) => {
        const { runtime, hold, messages } = setup();
        await expect(runtime.openGroupById('A')).resolves.toBe(true);
        const waiting = hold(wait, 'all');
        const tapped = runtime.selectCharacterById(1);
        await waiting.reached;
        await deleting(runtime);
        waiting.release();
        await expect(tapped).resolves.toBe(true);

        expect({ group: runtime.selected_group, character: runtime.this_chid, messages: messages() })
            .toEqual({ group: null, character: 1, messages: ['Hello from dog-1'] });
        expect(runtime.toastr.error).not.toHaveBeenCalled();
    });
}

test.each([
    ['deleting a group', runtime => runtime.deleteGroup('A')],
    ['deleting a group in the bulk editor', runtime => runtime.bulkDeleteGroups(['A'])],
])('%s that is not on screen leaves the open chat alone', async (_name, deleting) => {
    const { runtime, messages, visible } = setup();
    await expect(runtime.selectCharacterById(0)).resolves.toBe(true);
    await deleting(runtime);

    expect({ character: runtime.this_chid, group: runtime.selected_group, messages: messages(), visible: visible() })
        .toEqual({ character: 0, group: null, messages: ['Hello from cat-1'], visible: ['Hello from cat-1'] });
});

test('a chat list drawn before a rename does not reach a new character that took the renamed one\'s file name', async () => {
    const { runtime, messages } = setup();
    await expect(runtime.selectCharacterById(0)).resolves.toBe(true);
    renamedOnServer(runtime);
    await expect(runtime.renameCharacter('Kit', { silent: true, renameChats: false })).resolves.toBe(true);
    runtime.serverCharacters = [{ avatar: 'dog.png', name: 'Dog', chat: 'dog-1' }];
    await expect(runtime.deleteCharacter('kit.png')).resolves.toBe(true);
    runtime.serverCharacters = [{ avatar: 'kit.png', name: 'Other Kit', chat: 'other-1' }, { avatar: 'dog.png', name: 'Dog', chat: 'dog-1' }];
    await runtime.getCharacters();
    await runtime.openCharacterChat('cat-3', { avatar: 'cat.png' });

    expect(runtime.toastr.error).toHaveBeenCalledWith('Character not found.');
    expect({ character: runtime.this_chid, messages: messages(), chats: runtime.characters.map(character => character.chat) })
        .toEqual({ character: undefined, messages: [], chats: ['other-1', 'dog-1'] });
});

// When the archive's owner is already on screen its first step claims nothing, so a tap meanwhile still counts as newer.
function gateOnce(runtime, name, fallback) {
    let arrive;
    let answer;
    const reached = new Promise(resolve => { arrive = resolve; });
    const answered = new Promise(resolve => { answer = resolve; });
    let first = true;
    runtime[name] = async () => {
        if (!first) return fallback;
        first = false;
        arrive();
        return answered;
    };
    return { reached, answer };
}

test.each([
    ['finishes', true],
    ['fails to save', false],
])('an archive jump to the open character that %s after a newer tap leaves the newer chat open', async (_name, answer) => {
    const { runtime, messages } = setup();
    await expect(runtime.selectCharacterById(0)).resolves.toBe(true);
    const jump = archiveJumper(runtime);
    const saving = gateOnce(runtime, 'flushCharacterSaveDebounced', true);
    const jumping = jump({ kind: 'character', avatar: 'cat.png', file_id: 'cat-2' });
    await saving.reached;
    await expect(runtime.selectCharacterById(1)).resolves.toBe(true);
    saving.answer(answer);
    await jumping;

    expect({ group: runtime.selected_group, character: runtime.this_chid, messages: messages(), chats: runtime.characters.map(character => character.chat) })
        .toEqual({ group: null, character: 1, messages: ['Hello from dog-1'], chats: ['cat-1', 'dog-1'] });
    expect(runtime.toastr.error).not.toHaveBeenCalled();
});

test('an archive jump to the open group that finishes after a newer tap leaves the newer chat open', async () => {
    const { runtime, messages } = setup();
    await expect(runtime.openGroupById('A')).resolves.toBe(true);
    const jump = archiveJumper(runtime);
    const scrolling = gateOnce(runtime, 'scrollReopenedChatToBottom', undefined);
    const jumping = jump({ kind: 'group', groupId: 'A', file_id: 'A2' });
    await scrolling.reached;
    await expect(runtime.selectCharacterById(1)).resolves.toBe(true);
    scrolling.answer();
    await jumping;

    expect({ group: runtime.selected_group, character: runtime.this_chid, messages: messages(), groupChat: runtime.groups[0].chat_id })
        .toEqual({ group: null, character: 1, messages: ['Hello from dog-1'], groupChat: 'A1' });
    expect(runtime.toastr.error).not.toHaveBeenCalled();
});

// A jump that goes as planned opens the chat it was asked for and records it as the active chat, with no error.
test.each([
    ['another character', { kind: 'character', avatar: 'dog.png', file_id: 'dog-2' }, ['character', 'dog.png'],
        { group: null, character: 1, messages: ['Hello from dog-2'] }],
    ['another group', { kind: 'group', groupId: 'A', file_id: 'A2' }, ['group', 'A'],
        { group: 'A', character: undefined, messages: ['Hello from A2'] }],
])('an archive jump to a chat of %s opens it', async (_name, row, active, expected) => {
    const { runtime, messages, loads } = setup();
    await expect(runtime.selectCharacterById(0)).resolves.toBe(true);
    const jump = archiveJumper(runtime);
    loads.length = 0;
    await jump(row);

    expect(loads).toEqual([row.file_id]);

    expect({ group: runtime.selected_group, character: runtime.this_chid, messages: messages() }).toEqual(expected);
    expect(runtime.archiveActive).toEqual(active);
    expect(runtime.toastr.error).not.toHaveBeenCalled();
});

test('a recent chat whose character is deleted while it opens says so once', async () => {
    const { runtime, hold, messages } = setup();
    const saving = hold('flush', 'all');
    const opening = runtime.openRecentCharacterChat('dog.png', 'dog-1');
    await saving.reached;
    runtime.characters.splice(1, 1);
    saving.release();
    await expect(opening).resolves.toBe(false);

    expect(runtime.toastr.error.mock.calls).toEqual([['Character not found.']]);
    expect(runtime.toastr.warning).not.toHaveBeenCalled();
    expect({ character: runtime.this_chid, messages: messages() }).toEqual({ character: undefined, messages: [] });
});

// The archive's own log of why a jump failed, which stays even when the toast is left to the host.
const archiveLogs = runtime => runtime.console.error.mock.calls
    .filter(([text]) => text === '[Chat Archive] failed to open chat:')
    .map(([, error]) => error?.message);

// The archive remembers the chat it came from by character, not by place in the list: a character deleted while a
// jump runs moves every character after it, and the jump must still put back the one that was open.
test.each([
    ['the character that moved up', () => {}, 1, { character: 0, avatar: 'dog.png', messages: ['Hello from dog-1'] }],
    ['the character that was open, not the one now in its place',
        runtime => { runtime.characters.unshift({ avatar: 'ant.png', name: 'Ant', chat: 'ant-1' }); }, 1,
        { character: 0, avatar: 'cat.png', messages: ['Hello from cat-1'] }],
])('an archive jump whose character is deleted on the way puts back %s and says so once',
    async (_name, prepare, previous, expected) => {
        const { runtime, hold, messages } = setup();
        prepare(runtime);
        await expect(runtime.selectCharacterById(previous)).resolves.toBe(true);
        const jump = archiveJumper(runtime);
        const target = runtime.characters[0];
        const saving = hold('flush', 'all');
        const jumping = jump({ kind: 'character', avatar: target.avatar, file_id: `${target.chat}-2` });
        await saving.reached;
        runtime.characters.splice(0, 1);
        saving.release();
        await jumping;

        expect({ character: runtime.this_chid, avatar: runtime.characters[runtime.this_chid]?.avatar, messages: messages() })
            .toEqual(expected);
        expect(runtime.toastr.error.mock.calls.map(([text]) => text)).toEqual(['Character not found.']);
        expect(archiveLogs(runtime)).toEqual(['Failed to select character']);
    });

test('an archive jump to a character whose chat cannot be read puts the previous chat back and says so', async () => {
    const { runtime, hold, messages } = setup();
    await expect(runtime.selectCharacterById(1)).resolves.toBe(true);
    const jump = archiveJumper(runtime);
    const reading = hold('char', 'cat-1');
    const jumping = jump({ kind: 'character', avatar: 'cat.png', file_id: 'cat-1' });
    await reading.reached;
    reading.fail(new Error('chat read failed'));
    await jumping;

    expect({ character: runtime.this_chid, messages: messages() }).toEqual({ character: 1, messages: ['Hello from dog-1'] });
    expect(runtime.toastr.error.mock.calls.map(([text]) => text)).toEqual(['Error: chat read failed', archiveError]);
});

// A character renamed while a jump runs is still the same character: the host records the rename and reloads the
// list, as renameCharacter does, and the archive follows that rename for both the chat it opens and the one it left.
const renamedMidJump = runtime => {
    runtime.noteRenamedCharacter('cat.png', 'kit.png');
    runtime.characters[0] = { avatar: 'kit.png', name: 'Kit', chat: 'cat-1' };
};

test.each([
    ['a character renamed on the way still says so', 1, { kind: 'character', avatar: 'cat.png', file_id: 'cat-1' },
        ['char', 'cat-1'], { character: 1, avatar: 'dog.png', messages: ['Hello from dog-1'] }, ['character', 'dog.png']],
    ['the previous character renamed on the way puts that character back', 0,
        { kind: 'character', avatar: 'dog.png', file_id: 'dog-1' }, ['char', 'dog-1'],
        { character: 0, avatar: 'kit.png', messages: ['Hello from cat-1'] }, ['character', 'kit.png']],
])('an archive jump whose chat cannot be read and %s', async (_name, previous, row, [stage, id], expected, active) => {
    const { runtime, hold, messages } = setup();
    await expect(runtime.selectCharacterById(previous)).resolves.toBe(true);
    const jump = archiveJumper(runtime);
    const reading = hold(stage, id);
    const jumping = jump(row);
    await reading.reached;
    renamedMidJump(runtime);
    reading.fail(new Error('chat read failed'));
    await jumping;

    expect({ character: runtime.this_chid, avatar: runtime.characters[runtime.this_chid]?.avatar, messages: messages() })
        .toEqual(expected);
    expect(runtime.archiveActive).toEqual(active);
    expect(runtime.toastr.error.mock.calls.map(([text]) => text)).toEqual(['Error: chat read failed', archiveError]);
    expect(archiveLogs(runtime)).toEqual(['Failed to select character']);
});

// A recent chat of someone else used to load that owner's last chat first and then the tapped one.
const recentTaps = {
    'dog-2': runtime => runtime.openRecentCharacterChat('dog.png', 'dog-2'),
    A2: runtime => runtime.openRecentGroupChat('A', 'A2'),
};

test.each(Object.keys(recentTaps))('a recent chat of another owner loads once (%s)', async chatName => {
    const { runtime, messages, loads } = setup();
    runtime.updateRemoteChatName = jest.fn(async () => {});
    await expect(recentTaps[chatName](runtime)).resolves.toBe(true);

    expect(loads).toEqual([chatName]);
    expect(messages()).toEqual([`Hello from ${chatName}`]);
    expect(runtime.getCurrentChatId()).toBe(chatName);
    // The tapped chat is still remembered as the owner's last one.
    const saved = chatName === 'A2' ? runtime.editGroup.mock.calls : runtime.updateRemoteChatName.mock.calls;
    expect(saved).toEqual([chatName === 'A2' ? ['A', true, false] : [1, 'dog-2']]);
});

test.each([['dog-2', 'A2'], ['A2', 'dog-2']])('tapping %s and then %s while the first loads shows the second', async (first, second) => {
    const { runtime, hold, messages } = setup();
    runtime.updateRemoteChatName = jest.fn(async () => {});
    const reading = hold(first === 'A2' ? 'get' : 'char', first);
    const older = recentTaps[first](runtime);
    await reading.reached;
    await expect(recentTaps[second](runtime)).resolves.toBe(true);
    reading.release();
    await older;

    expect(messages()).toEqual([`Hello from ${second}`]);
    expect(runtime.getCurrentChatId()).toBe(second);
    expect(runtime.toastr.warning).not.toHaveBeenCalled();
});

test.each([['dog-2', 'char', runtime => runtime.characters[1].chat, 'dog-1'], ['A2', 'get', runtime => runtime.groups[0].chat_id, 'A1']])(
    'a recent chat that cannot be read leaves the owner its last chat (%s)', async (chatName, stage, remembered, previous) => {
        const { runtime, hold } = setup();
        const reading = hold(stage, chatName);
        const opening = recentTaps[chatName](runtime);
        await reading.reached;
        reading.fail(new Error('chat read failed'));
        await opening;

        expect(remembered(runtime)).toBe(previous);
        expect({ group: runtime.selected_group, character: runtime.this_chid }).toEqual({ group: null, character: undefined });
    });

test.each(Object.keys(recentTaps))('a recent chat is refused while a reply is being written (%s)', async chatName => {
    const { runtime, loads } = setup();
    runtime.is_send_press = true;
    await expect(recentTaps[chatName](runtime)).resolves.toBe(false);
    expect(loads).toEqual([]);
});

// The chat asked for is named on the group while it loads. Leaving before it opened must not keep, or save, that name.
const groupTaps = {
    'from another owner': [async runtime => { await runtime.selectCharacterById(0); }, runtime => runtime.openRecentGroupChat('A', 'A2')],
    'inside the open group': [async runtime => { await runtime.openGroupById('A'); }, runtime => runtime.openGroupChat('A', 'A2')],
};

test.each(Object.keys(groupTaps))('a group chat left while it loads is never the group\'s last chat (%s)', async name => {
    const [before, tap] = groupTaps[name];
    const { runtime, hold, messages } = setup();
    await before(runtime);
    runtime.groups[0].date_last_chat = lastChatted;
    const reading = hold('get', 'A2');
    const older = tap(runtime);
    await reading.reached;
    expect(runtime.snapshotGroupMetadata(runtime.groups[0]).chat_id).toBe('A1');

    await expect(runtime.selectCharacterById(1)).resolves.toBeTruthy();
    reading.release();
    await older;

    expect(runtime.groups[0]).toMatchObject({ chat_id: 'A1', date_last_chat: lastChatted });
    expect(messages()).toEqual(['Hello from dog-1']);
    expect(runtime.editGroup).not.toHaveBeenCalled();
});

test.each([[true, 'A3'], [false, 'A1']])('a second chat of the same group takes over from one still loading (opens: %s)', async (opens, last) => {
    const { runtime, hold } = setup();
    runtime.groups[0].chats.push('A3');
    const first = hold('get', 'A2');
    const older = runtime.openGroupById('A', { chatId: 'A2' });
    await first.reached;
    const second = hold('get', 'A3');
    const newer = runtime.openGroupChat('A', 'A3');
    await second.reached;
    first.release();
    await older;
    expect(runtime.groups[0].chat_id).toBe('A3');
    expect(runtime.snapshotGroupMetadata(runtime.groups[0]).chat_id).toBe('A1');
    if (opens) second.release();
    else second.fail(new Error('chat read failed'));
    await newer;

    expect(runtime.groups[0].chat_id).toBe(last);
    expect(runtime.snapshotGroupMetadata(runtime.groups[0]).chat_id).toBe(last);
});

test('opening the group itself after leaving a loading chat opens its real last chat', async () => {
    const { runtime, hold, messages } = setup();
    const reading = hold('get', 'A2');
    const older = runtime.openGroupById('A', { chatId: 'A2' });
    await reading.reached;
    await runtime.selectCharacterById(0);
    await expect(runtime.openGroupById('A')).resolves.toBe(true);
    reading.release();
    await older;
    expect(messages()).toEqual(['Hello from A1']);
    expect(runtime.groups[0].chat_id).toBe('A1');
});

test('a listed group chat that is gone leaves the last chat open under its own name', async () => {
    const { runtime, messages } = setup();
    await expect(runtime.openRecentGroupChat('A', 'gone')).resolves.toBe(false);
    expect(runtime.groups[0].chat_id).toBe('A1');
    expect(messages()).toEqual(['Hello from A1']);
    expect(runtime.editGroup).not.toHaveBeenCalled();
});

test.each(Object.keys(recentTaps))('a chat that opened stays open when it cannot be saved as the last one (%s)', async chatName => {
    const { runtime, messages } = setup();
    jest.spyOn(console, 'error').mockImplementation(() => {});
    runtime.toastr.warning = jest.fn();
    runtime.updateRemoteChatName = jest.fn(async () => { throw new Error('save failed'); });
    runtime.editGroup = jest.fn(async () => { throw new Error('save failed'); });
    await expect(recentTaps[chatName](runtime)).resolves.toBe(true);

    expect(messages()).toEqual([`Hello from ${chatName}`]);
    expect(runtime.getCurrentChatId()).toBe(chatName);
    expect(runtime.toastr.error).not.toHaveBeenCalled();
    expect(runtime.toastr.warning.mock.calls).toEqual([['This chat is open, but it could not be saved as the last one you opened here.']]);
});

const groupChatTaps = {
    openGroupById: runtime => runtime.openGroupById('A', { chatId: 'A2' }),
    openGroupChat: runtime => {
        runtime.selected_group = 'A';
        return runtime.openGroupChat('A', 'A2');
    },
};
const savedLastChat = (runtime) => {
    const saved = [];
    runtime.editGroup = jest.fn(async id => {
        saved.push(runtime.snapshotGroupMetadata(runtime.groups.find(group => group.id === id)).chat_id);
        return true;
    });
    return saved;
};

test.each(Object.keys(groupChatTaps).flatMap(route => ['info', 'get', 'opened'].map(moment => [route, moment])))(
    '%s records the chat it opened when the group list reloads (%s)', async (route, moment) => {
        const { runtime, hold, messages } = setup();
        const saved = savedLastChat(runtime);
        let open;
        if (moment === 'opened') {
            // The reload lands after the chat is on screen and before its name is saved.
            const load = runtime.getGroupChat;
            runtime.getGroupChat = async (...args) => {
                const opened = await load(...args);
                runtime.groups = freshGroups();
                return opened;
            };
            open = groupChatTaps[route](runtime);
        } else {
            const held = hold(moment, 'A2');
            open = groupChatTaps[route](runtime);
            await held.reached;
            runtime.groups = freshGroups();
            held.release();
        }
        await open;

        expect(messages()).toEqual(['Hello from A2']);
        expect(runtime.getCurrentChatId()).toBe('A2');
        expect(saved.at(-1)).toBe('A2');
    },
);

test.each(Object.keys(groupChatTaps))('%s records the chat that opened in place of one without a file', async route => {
    const { runtime, messages } = setup();
    const saved = savedLastChat(runtime);
    runtime.missingChats.add('A2');
    await groupChatTaps[route](runtime);

    expect(messages()).toEqual(['Hello from A1']);
    expect(runtime.getCurrentChatId()).toBe('A1');
    expect(saved.at(-1)).toBe('A1');
});

const openDeletes = {
    character: {
        open: runtime => runtime.selectCharacterById(0),
        remove: runtime => runtime.deleteCharacterChatByName(0, 'cat-1'),
        tap: runtime => runtime.openRecentCharacterChat('cat.png', 'cat-2'),
        last: runtime => { runtime.savedChats = []; },
        deleted: 'cat-1', survivor: 'cat-2', fresh: 'Cat-new', latest: runtime => runtime.characters[0].chat,
    },
    group: {
        open: runtime => runtime.openGroupById('A'),
        remove: runtime => runtime.deleteGroupChatByName('A', 'A1'),
        tap: runtime => runtime.openRecentGroupChat('A', 'A2'),
        last: runtime => { runtime.groups[0].chats = ['A1']; },
        deleted: 'A1', survivor: 'A2', fresh: 'fresh-chat', latest: runtime => runtime.groups[0].chat_id,
    },
};

describe.each(Object.keys(openDeletes))('deleting the open %s chat by its name', (kind) => {
    const owner = openDeletes[kind];

    test('closes it, and a tap on the chat that is left loads its own messages', async () => {
        const { runtime, messages, visible } = setup();
        await owner.open(runtime);
        expect(messages()).toEqual([`Hello from ${owner.deleted}`]);
        await expect(owner.remove(runtime)).resolves.toBe(true);

        expect(messages()).toEqual([]);
        expect(runtime.getCurrentChatId()).toBeUndefined();
        expect(owner.latest(runtime)).toBe(owner.survivor);

        await owner.tap(runtime);
        expect(runtime.getCurrentChatId()).toBe(owner.survivor);
        expect(messages()).toEqual([`Hello from ${owner.survivor}`]);
        expect(visible()).toEqual([`Hello from ${owner.survivor}`]);
    });

    test('leaves nothing loaded when it was the last one', async () => {
        const { runtime, messages } = setup();
        owner.last(runtime);
        await owner.open(runtime);
        await expect(owner.remove(runtime)).resolves.toBe(true);
        expect(messages()).toEqual([]);
        expect(runtime.getCurrentChatId()).toBeUndefined();
        expect(owner.latest(runtime)).toBe(owner.fresh);
    });

    test('saves waiting edits first, so the kept copy has them', async () => {
        const { runtime } = setup();
        await owner.open(runtime);
        const order = [];
        runtime.flushPendingChatSavesForNavigation = async () => { order.push(`save ${runtime.getCurrentChatId()}`); return true; };
        runtime.sendDelete = async () => { order.push('delete'); return { ok: true }; };
        await owner.remove(runtime);
        expect(order).toEqual([`save ${owner.deleted}`, 'delete']);
    });

    test('keeps it open when the server refuses', async () => {
        const { runtime, messages } = setup();
        await owner.open(runtime);
        runtime.sendDelete = async () => ({ ok: false, status: 500 });
        await expect(owner.remove(runtime)).resolves.toBe(false);
        expect(messages()).toEqual([`Hello from ${owner.deleted}`]);
        expect(runtime.getCurrentChatId()).toBe(owner.deleted);
    });

    test('is refused while a reply is being written', async () => {
        const { runtime, messages } = setup();
        await owner.open(runtime);
        runtime.is_send_press = true;
        runtime.sendDelete = jest.fn();
        await expect(owner.remove(runtime)).resolves.toBe(false);
        expect(runtime.sendDelete).not.toHaveBeenCalled();
        expect(messages()).toEqual([`Hello from ${owner.deleted}`]);
    });

    test('does not pull the reader out of a chat opened meanwhile', async () => {
        const { runtime, hold, messages } = setup();
        await owner.open(runtime);
        const held = hold('delete', 'all');
        const removing = owner.remove(runtime);
        await held.reached;
        await runtime.selectCharacterById(1);
        held.release();
        await expect(removing).resolves.toBe(true);
        expect(messages()).toEqual(['Hello from dog-1']);
        expect(runtime.getCurrentChatId()).toBe('dog-1');
        expect(owner.latest(runtime)).toBe(owner.survivor);
    });
});

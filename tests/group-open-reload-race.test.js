import fs from 'node:fs';
import vm from 'node:vm';
import { randomUUID } from 'node:crypto';
import { parse } from 'acorn';
import { expect, jest, test } from '@jest/globals';
import { bindRoleplayAccount, roleplayAccountStamp, rememberRoleplayRead } from '../public/scripts/roleplay-save-chain.js';
import { fingerprintMessages, rememberChatPatchBase } from '../public/scripts/chat-patch-save.js';

const groupSource = fs.readFileSync(new URL('../public/scripts/group-chats.js', import.meta.url), 'utf8');
const extract = (source, names) => parse(source, { ecmaVersion: 'latest', sourceType: 'module' }).body
    .map(row => row.declaration ?? row).filter(row => names.includes(row.id?.name))
    .map(row => source.slice(row.start, row.end)).join('\n');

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
    const runtime = vm.createContext({
        console: { info() {}, log() {}, error: jest.fn(), warn: jest.fn() },
        groups: freshGroups(), characters: [{ avatar: 'cat.png', name: 'Cat' }],
        selected_group: null, chat: [], chat_metadata: {}, groupChatQueueOrder: new Map(),
        is_send_press: false, is_group_generating: false, Date,
        roleplayAccountStamp, rememberRoleplayRead, rememberChatPatchBase, fingerprintMessages,
        getCurrentUserHandle: () => owner,
        getChatGeneration: () => generation, incrementChatGeneration: () => { generation++; },
        onlyUnique: (value, index, array) => array.indexOf(value) === index,
        groupChatExists: async id => { await pause('info', id); return 'present'; },
        editGroup: jest.fn(async () => true),
        unshallowGroupMembers: async () => {}, loadItemizedPrompts: async () => {},
        loadGroupChat: async id => {
            await pause('get', id);
            return {
                records: [{ chat_metadata: { tainted: true } }, { name: 'Cat', mes: `Hello from ${id}` }],
                evidence: { account, source: { instanceId: randomUUID(), revision: 1, rawHash: 'a'.repeat(64) } },
            };
        },
        roleplayLoadErrorMessage: error => String(error), humanizedDateTime: () => 'fresh-chat',
        chatElement: { find: () => ({ remove() {} }) },
        ensureMessageMediaIsArray() {}, importPresenceRecords() {}, printMessages: async () => {},
        updateChatMetadata: metadata => { runtime.chat_metadata = metadata; },
        addFreshGroupGreeting: () => -1, saveGroupChat: async () => true,
        select_group_chats() {}, syncCharacterMenuActiveEntity() {}, scrollReopenedChatToBottom: async () => {},
        flushPendingChatSavesForNavigation: async () => { await pause('flush', 'all'); return true; },
        setCharacterId() {}, setCharacterName() {}, setEditedMessageId() {}, cancelTtsPlay() {},
        resetSelectedGroup: () => { runtime.selected_group = null; },
        clearChat: async () => { runtime.chat.splice(0, runtime.chat.length); generation++; },
        event_types: { CHAT_CHANGED: 'chat_changed', GROUP_CHAT_CREATED: 'group_chat_created',
            MESSAGE_RECEIVED: 'message_received', CHARACTER_MESSAGE_RENDERED: 'character_message_rendered' },
        eventSource: { emit: async (...args) => { events.push(args); } },
        getCurrentChatId: () => runtime.groups.find(x => x.id === runtime.selected_group)?.chat_id,
        toastr: { error: jest.fn(), warning: jest.fn() },
        t: (strings, ...values) => strings.reduce((text, part, i) => text + part + (i < values.length ? values[i] : ''), ''),
    });
    vm.runInContext(extract(groupSource, ['validateGroup', 'reportVanishedGroupOpen', 'getGroupChat',
        'captureGroupGreetingValidity', 'emitGroupGreetingMessageEvents', 'openGroupById', 'openGroupChat']), runtime);
    const hold = (stage, id) => {
        let arrive;
        let release;
        const reached = new Promise(resolve => { arrive = resolve; });
        const released = new Promise(resolve => { release = resolve; });
        holds.set(`${stage}:${id}`, { arrive, released });
        return { reached, release };
    };
    const messages = () => runtime.chat.map(message => message.mes);
    const changed = () => events.filter(([event]) => event === 'chat_changed').map(([, id]) => id);
    return { runtime, hold, messages, changed };
}

for (const [stage, moment] of [['info', 'its chats are checked'], ['get', 'its chat loads']]) {
    test(`a group still opens when the group list reloads while ${moment}`, async () => {
        const { runtime, hold, messages, changed } = setup();
        const held = hold(stage, 'A1');
        const open = runtime.openGroupById('A');
        await held.reached;
        runtime.groups = freshGroups();
        held.release();

        await expect(open).resolves.toBe(true);
        expect(runtime.selected_group).toBe('A');
        expect(messages()).toEqual(['Hello from A1']);
        expect(changed()).toEqual(['A1']);
        expect(runtime.toastr.error).not.toHaveBeenCalled();
    });
}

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

test('a chat picked before the reload stays the one that opens', async () => {
    const { runtime, hold, messages } = setup();
    runtime.selected_group = 'A';
    runtime.groups[0].chat_id = 'A2';
    const held = hold('get', 'A2');
    const open = runtime.getGroupChat('A', false, { readOnlyRoute: true });
    await held.reached;
    runtime.groups = freshGroups();
    held.release();

    await expect(open).resolves.toBe(true);
    expect(runtime.groups[0].chat_id).toBe('A2');
    expect(runtime.getCurrentChatId()).toBe('A2');
    expect(messages()).toEqual(['Hello from A2']);
});

test('a group deleted while it opens tells the user and closes the half-open group', async () => {
    const { runtime, hold, messages, changed } = setup();
    const held = hold('get', 'A1');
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
    expect(changed()).toEqual([undefined]);
});

test('a chat removed from its group while it opens says which group it was', async () => {
    const { runtime, hold, messages } = setup();
    const held = hold('get', 'A1');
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
});

test('a read-only route only logs a vanished group, because its caller reports the failure', async () => {
    const { runtime, hold, changed } = setup();
    runtime.selected_group = 'A';
    const held = hold('get', 'A1');
    const open = runtime.getGroupChat('A', true, { readOnlyRoute: true });
    await held.reached;
    runtime.groups = [];
    held.release();

    await expect(open).resolves.toBe(false);
    expect(runtime.console.warn).toHaveBeenCalledWith('Group A no longer exists, so it could not open.');
    expect(runtime.toastr.error).not.toHaveBeenCalled();
    expect(changed()).toEqual([]);
});

test('a newer open of another group still wins over the one a reload interrupted', async () => {
    const { runtime, hold, messages } = setup();
    const held = hold('get', 'A1');
    const first = runtime.openGroupById('A');
    await held.reached;
    await expect(runtime.openGroupById('B')).resolves.toBe(true);
    runtime.groups = freshGroups();
    held.release();

    await expect(first).resolves.toBeNull();
    expect(runtime.selected_group).toBe('B');
    expect(messages()).toEqual(['Hello from B1']);
    expect(runtime.toastr.error).not.toHaveBeenCalled();
    expect(runtime.console.warn).not.toHaveBeenCalled();
});

test('a newer open also wins when the interrupted group was deleted meanwhile', async () => {
    const { runtime, hold, messages } = setup();
    const held = hold('get', 'A1');
    const first = runtime.openGroupById('A');
    await held.reached;
    await expect(runtime.openGroupById('B')).resolves.toBe(true);
    runtime.groups = freshGroups().filter(group => group.id !== 'A');
    held.release();

    await expect(first).resolves.toBeNull();
    expect(runtime.selected_group).toBe('B');
    expect(messages()).toEqual(['Hello from B1']);
    expect(runtime.toastr.error).not.toHaveBeenCalled();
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

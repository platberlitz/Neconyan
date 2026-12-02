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
    const loadedIds = new WeakMap();
    let visibleMessages = [];
    const runtime = vm.createContext({
        console: { info() {}, log() {}, error: jest.fn(), warn: jest.fn() },
        groups: freshGroups(), characters: [{ avatar: 'cat.png', name: 'Cat' }],
        selected_group: null, chat: [], chat_metadata: {}, groupChatQueueOrder: new Map(),
        is_send_press: false, is_group_generating: false, Date,
        roleplayAccountStamp, rememberRoleplayRead, rememberChatPatchBase, fingerprintMessages,
        clearSaveFailureNotice: () => {}, groupChatSaveNoticeKey: id => `group:${id}`,
        getCurrentUserHandle: () => owner,
        getChatGeneration: () => generation, incrementChatGeneration: () => { generation++; },
        onlyUnique: (value, index, array) => array.indexOf(value) === index,
        groupChatExists: async id => { await pause('info', id); return 'present'; },
        editGroup: jest.fn(async id => { await pause('save', id); return true; }),
        unshallowGroupMembers: async () => {}, loadItemizedPrompts: async () => {},
        loadGroupChat: async id => {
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
        roleplayLoadErrorMessage: error => String(error), humanizedDateTime: () => 'fresh-chat',
        chatElement: { find: () => ({ remove() { visibleMessages = []; } }) },
        ensureMessageMediaIsArray() {}, importPresenceRecords() {},
        printMessages: async () => { visibleMessages = messages(); },
        updateChatMetadata: metadata => { runtime.chat_metadata = metadata; },
        addFreshGroupGreeting: () => -1, saveGroupChat: async () => true,
        select_group_chats() {}, syncCharacterMenuActiveEntity() {}, scrollReopenedChatToBottom: async () => {},
        flushPendingChatSavesForNavigation: async () => { await pause('flush', 'all'); return true; },
        setCharacterId() {}, setCharacterName() {}, setEditedMessageId() {}, cancelTtsPlay() {},
        resetSelectedGroup: () => { runtime.selected_group = null; },
        clearChat: async () => { runtime.chat.splice(0, runtime.chat.length); visibleMessages = []; generation++; },
        event_types: { CHAT_CHANGED: 'chat_changed', GROUP_CHAT_CREATED: 'group_chat_created',
            MESSAGE_RECEIVED: 'message_received', CHARACTER_MESSAGE_RENDERED: 'character_message_rendered' },
        eventSource: { emit: async (...args) => { events.push(args); } },
        getCurrentChatId: () => runtime.groups.find(x => x.id === runtime.selected_group)?.chat_id,
        toastr: { error: jest.fn(), warning: jest.fn() },
        t: (strings, ...values) => strings.reduce((text, part, i) => text + part + (i < values.length ? values[i] : ''), ''),
    });
    vm.runInContext(extract(groupSource, ['validateGroup', 'reportVanishedGroupOpen', 'getGroupChat',
        'captureGroupGreetingValidity', 'emitGroupGreetingMessageEvents', 'openGroupById', 'openGroupChat',
        'openSavedGroupChat']), runtime);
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
    return { runtime, hold, messages, visible, changed };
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

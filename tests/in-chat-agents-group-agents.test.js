/* global globalThis */
import { describe, test, expect, jest, beforeEach } from '@jest/globals';
import {
    agentPromptMacroNames,
    buildAgentContextMacros,
    buildGroupCardsText,
    buildGroupTurnMacros,
    captureGroupCards,
    GROUP_TURN_MACROS,
} from '../public/scripts/extensions/in-chat-agents/agent-context-macros.js';
import {
    describeCompanionGroupHearing,
    describeGroupCardMembers,
    effectiveCompanionGroupCadence,
    groupMembersAllow,
    normalizeGroupCadence,
    normalizeGroupMembersCondition,
    savedGroupCadenceSettings,
} from '../public/scripts/extensions/in-chat-agents/group-agent-policy.js';
import {
    COMPANION_RESULTS_EXTRA_KEY,
    companionNoteReaches,
    selectCompanionChatHistory,
} from '../public/scripts/extensions/in-chat-agents/companion/companion-shared.js';
import {
    beginGroupTalkBurst,
    beginGroupTurn,
    endGroupTalkBurst,
    finishGroupTurn,
    getGroupTurn,
    groupTurnForMessage,
    isGroupTalkBurstActive,
    isGroupTurnOpen,
    markGroupTurnSpeaker,
    onGroupTalkBurstEnded,
    resetGroupTurnState,
} from '../public/scripts/group-chat-turn-state.js';

const card = name => ({ name, avatar: `${name.toLowerCase()}.png`, data: { description: `${name} is here.`, extensions: {} } });

describe('group turn macros', () => {
    test('name the turn, the next speaker and whether this is the last reply', () => {
        expect(buildGroupTurnMacros({ speakers: ['Miso', 'Juniper', 'Bram'], index: 1, whisperTargets: [], directorReason: 'Bram knows the way' })).toEqual({
            speakers: 'Miso, Juniper, Bram',
            nextSpeaker: 'Bram',
            isLastSpeaker: 'false',
            whisperTargets: '',
            directorReason: 'Bram knows the way',
        });
        expect(buildGroupTurnMacros({ speakers: ['Miso', 'Juniper', 'Bram'], index: 2, whisperTargets: ['Juniper'] })).toEqual({
            speakers: 'Miso, Juniper, Bram',
            nextSpeaker: '',
            isLastSpeaker: 'true',
            whisperTargets: 'Juniper',
            directorReason: '',
        });
    });

    test('are empty outside a group chat', () => {
        const empty = { speakers: '', nextSpeaker: '', isLastSpeaker: '', whisperTargets: '', directorReason: '' };
        expect(buildGroupTurnMacros(null)).toEqual(empty);
        expect(buildGroupTurnMacros({ speakers: [], index: 0, whisperTargets: ['Juniper'], directorReason: 'x' })).toEqual(empty);
        const macros = buildAgentContextMacros({});
        for (const name of GROUP_TURN_MACROS) expect(macros[name]).toBe('');
    });

    test('are listed with the other Agent macros', () => {
        expect(agentPromptMacroNames()).toEqual(expect.arrayContaining([...GROUP_TURN_MACROS]));
        expect(buildAgentContextMacros({ groupTurn: { speakers: ['Miso', 'Bram'], index: 0 } })).toMatchObject({
            speakers: 'Miso, Bram', nextSpeaker: 'Bram', isLastSpeaker: 'false',
        });
    });
});

describe('{{group-cards}} cast details', () => {
    test('marks away members, the Narrator and unusual chattiness', () => {
        const group = {
            members: ['juniper.png', 'odette.png', 'bram.png'],
            disabled_members: ['bram.png'],
            member_roles: { 'odette.png': 'narrator' },
            member_talkativeness: { 'juniper.png': 0.7 },
        };
        const cards = { 'juniper.png': card('Juniper'), 'odette.png': card('Odette'), 'bram.png': card('Bram') };
        const metadata = { group_scene: { away: ['odette.png'] } };
        const text = buildGroupCardsText(captureGroupCards(describeGroupCardMembers(group, avatar => cards[avatar], metadata)), 'Mae');
        expect(text).toContain('<character name="Juniper" talkativeness="0.7">');
        expect(text).toContain('<character name="Bram" muted="true">');
        expect(text).toContain('<character name="Odette" role="narrator" away="true">');
    });

    test('leaves ordinary members exactly as before', () => {
        const text = buildGroupCardsText(captureGroupCards([{ card: card('Juniper'), muted: false, talkativeness: 0.5 }]), 'Mae');
        expect(text).toBe('<character name="Juniper">\nDescription:\nJuniper is here.\n</character>');
    });
});

describe('group Agent policy', () => {
    test('cadence values', () => {
        expect(normalizeGroupCadence('turn')).toBe('turn');
        expect(normalizeGroupCadence('reply')).toBe('reply');
        expect(normalizeGroupCadence('sometimes')).toBe('turn');
        expect(normalizeGroupCadence(undefined, 'reply')).toBe('reply');
    });

    test('a Companion may follow the group setting or override it', () => {
        expect(effectiveCompanionGroupCadence({ companion: {} }, 'turn')).toBe('turn');
        expect(effectiveCompanionGroupCadence({ companion: { groupCadence: 'reply' } }, 'turn')).toBe('reply');
        expect(effectiveCompanionGroupCadence({ companion: { groupCadence: 'turn' } }, 'reply')).toBe('turn');
        expect(effectiveCompanionGroupCadence({}, undefined)).toBe('reply');
    });

    test('saved settings from before the choice keep every reply', () => {
        expect(savedGroupCadenceSettings({ enabled: true })).toEqual({ settings: { enabled: true, companionGroupCadence: 'reply' }, changed: true });
        const saved = { enabled: true, companionGroupCadence: 'turn' };
        expect(savedGroupCadenceSettings(saved)).toEqual({ settings: saved, changed: false });
    });

    test('\'Run for\' keeps only real choices', () => {
        expect(normalizeGroupMembersCondition(undefined)).toBeNull();
        expect(normalizeGroupMembersCondition({ mode: 'all' })).toBeNull();
        expect(normalizeGroupMembersCondition({ mode: 'only', avatars: [] })).toBeNull();
        expect(normalizeGroupMembersCondition({ mode: 'only', avatars: [' bram.png', 'bram.png', 3] })).toEqual({ mode: 'only', avatars: ['bram.png'], skipNarrator: false });
        expect(normalizeGroupMembersCondition({ mode: 'all', avatars: ['bram.png'], skipNarrator: true })).toEqual({ mode: 'all', avatars: [], skipNarrator: true });
    });

    test('\'Run for\' picks members and can skip the Narrator', () => {
        const only = { mode: 'only', avatars: ['bram.png'] };
        expect(groupMembersAllow(only, { avatar: 'bram.png' })).toBe(true);
        expect(groupMembersAllow(only, { avatar: 'juniper.png' })).toBe(false);
        expect(groupMembersAllow({ mode: 'except', avatars: ['bram.png'] }, { avatar: 'bram.png' })).toBe(false);
        expect(groupMembersAllow({ mode: 'except', avatars: ['bram.png'] }, { avatar: 'juniper.png' })).toBe(true);
        expect(groupMembersAllow({ mode: 'all', skipNarrator: true }, { avatar: 'odette.png', narrator: true })).toBe(false);
        expect(groupMembersAllow({ mode: 'all', skipNarrator: true }, { avatar: 'bram.png', narrator: false })).toBe(true);
        expect(groupMembersAllow(only, null)).toBe(true);
        expect(groupMembersAllow(null, { avatar: 'juniper.png' })).toBe(true);
    });
});

describe('group turn state', () => {
    beforeEach(() => resetGroupTurnState());

    test('records who speaks and in what order', () => {
        beginGroupTurn({
            groupId: 'g', chatId: 'chat', startIndex: 4,
            speakers: [{ avatar: 'miso.png', name: 'Miso' }, { avatar: 'bram.png', name: 'Bram' }],
            whisperTargets: ['Bram'], directorReason: 'Bram knows',
        });
        expect(isGroupTurnOpen()).toBe(true);
        markGroupTurnSpeaker('bram.png');
        expect(getGroupTurn().index).toBe(1);
        expect(groupTurnForMessage({ chatId: 'chat', messageIndex: 5, avatar: 'bram.png' })).toEqual({
            speakers: ['Miso', 'Bram'], index: 1, whisperTargets: ['Bram'], directorReason: 'Bram knows',
        });
        expect(groupTurnForMessage({ chatId: 'other', messageIndex: 5, avatar: 'bram.png' })).toBeNull();
        expect(groupTurnForMessage({ chatId: 'chat', messageIndex: 3, avatar: 'bram.png' })).toBeNull();
        expect(groupTurnForMessage({ chatId: 'chat', messageIndex: 5, avatar: 'odette.png' })).toBeNull();
        finishGroupTurn();
        expect(isGroupTurnOpen()).toBe(false);
        expect(groupTurnForMessage({ chatId: 'chat', messageIndex: 4, avatar: 'miso.png' })?.index).toBe(0);
    });

    test('tells listeners once when the last Let them talk run ends', async () => {
        const ended = jest.fn();
        const stop = onGroupTalkBurstEnded(ended);
        beginGroupTalkBurst();
        beginGroupTalkBurst();
        expect(isGroupTalkBurstActive()).toBe(true);
        await endGroupTalkBurst({ chatId: 'chat' });
        expect(ended).not.toHaveBeenCalled();
        await endGroupTalkBurst({ chatId: 'chat' });
        expect(isGroupTalkBurstActive()).toBe(false);
        expect(ended).toHaveBeenCalledWith({ chatId: 'chat' });
        stop();
        beginGroupTalkBurst();
        await endGroupTalkBurst();
        expect(ended).toHaveBeenCalledTimes(1);
    });
});

describe('Companion notes in group chats', () => {
    const members = ['juniper.png', 'bram.png', 'odette.png'];
    const scene = (present, whisperTo = []) => ({ present, ...(whisperTo.length ? { whisper_to: whisperTo } : {}) });
    const line = (mes, audience, extra = {}) => ({ name: 'Mae', is_user: true, mes, extra: { group_scene: audience }, ...extra });

    test('record who heard the reply, who was away and whether it was a whisper', () => {
        const source = line('Hi all', scene(['juniper.png', 'bram.png']), { is_user: false, original_avatar: 'juniper.png' });
        expect(describeCompanionGroupHearing({ members, source })).toEqual({ by: ['juniper.png', 'bram.png'], away: ['odette.png'] });
        const whisper = line('Only you', scene(['juniper.png', 'bram.png'], ['juniper.png']), { is_user: false, original_avatar: 'juniper.png' });
        expect(describeCompanionGroupHearing({ members, source: whisper })).toEqual({ by: ['juniper.png'], away: ['odette.png'], private: true });
    });

    test('a note on a public reply that read a whisper stays with those who heard the whisper', () => {
        const whisper = line('The key is under the mat', scene(members, ['juniper.png']));
        const source = line('Let us go in', scene(members), { is_user: false, original_avatar: 'juniper.png' });
        const heard = describeCompanionGroupHearing({ members, source, read: [whisper] });
        expect(heard.by).toEqual(['juniper.png']);
        expect(heard.private).toBeUndefined();
        expect(describeCompanionGroupHearing({ members, source, notes: [{ groupHeard: heard }] }).by).toEqual(['juniper.png']);
    });

    test('whispered notes never reach members who did not hear them', () => {
        const whisperNote = { status: 'done', agentName: 'Scene', content: 'The key is under the mat', includeInChatHistory: true, groupHeard: { by: ['juniper.png'], away: [], private: true } };
        const publicNote = { status: 'done', agentName: 'Mood', content: 'Everyone relaxes', includeInChatHistory: true, groupHeard: { by: members, away: [] } };
        const message = {
            is_user: false, mes: 'reply', original_avatar: 'juniper.png',
            extra: { [COMPANION_RESULTS_EXTRA_KEY]: { secret: whisperNote, mood: publicNote } },
        };
        const notesFor = viewers => [...(selectCompanionChatHistory([message], { viewers }).get(message) ?? [])].sort();
        expect(notesFor(['bram.png'])).toEqual(['mood']);
        expect(notesFor(['odette.png'])).toEqual(['mood']);
        expect(notesFor(['juniper.png'])).toEqual(['mood', 'secret']);
        expect(notesFor(['juniper.png', 'bram.png'])).toEqual(['mood']);
        expect(notesFor(null)).toEqual(['mood', 'secret']);
        expect(companionNoteReaches(whisperNote, ['bram.png'])).toBe(false);
        expect(companionNoteReaches(whisperNote, ['juniper.png'])).toBe(true);
        expect(companionNoteReaches({ status: 'done' }, ['bram.png'])).toBe(true);
    });
});

describe('Agent settings for group chats', () => {
    async function importStore() {
        jest.resetModules();
        await jest.unstable_mockModule('../public/script.js', () => ({
            getRequestHeaders: jest.fn(() => ({})),
            saveSettingsDebounced: jest.fn(),
            saveSettings: jest.fn(async () => true),
        }));
        await jest.unstable_mockModule('../public/scripts/extensions.js', () => ({
            extension_settings: {},
            getContext: jest.fn(() => ({ groupId: null })),
        }));
        await jest.unstable_mockModule('../public/scripts/utils.js', () => ({
            regexFromString: jest.fn(value => new RegExp(String(value ?? ''))),
            uuidv4: jest.fn(() => 'test-uuid'),
        }));
        return await import('../public/scripts/extensions/in-chat-agents/agent-store.js');
    }

    beforeEach(() => {
        globalThis.toastr = { warning: jest.fn(), error: jest.fn(), info: jest.fn(), success: jest.fn() };
    });

    test('fresh settings run group Companions once per turn and keep only known choices', async () => {
        const store = await importStore();
        expect(store.getGlobalSettings().companionGroupCadence).toBe('turn');
        store.setGlobalSettings({ companionGroupCadence: 'reply' });
        expect(store.getGlobalSettings().companionGroupCadence).toBe('reply');
        store.setGlobalSettings({ companionGroupCadence: 'often' });
        expect(store.getGlobalSettings().companionGroupCadence).toBe('turn');
    });

    test('\'Run for\' and the Companion override survive saving, and empty choices are dropped', async () => {
        const store = await importStore();
        const agent = store.normalizeAgent({
            ...store.createDefaultAgent(),
            conditions: { groupMembers: { mode: 'only', avatars: ['bram.png'], skipNarrator: true } },
            companion: { groupCadence: 'reply' },
        });
        expect(agent.conditions.groupMembers).toEqual({ mode: 'only', avatars: ['bram.png'], skipNarrator: true });
        expect(store.getCompanionConfig(agent).groupCadence).toBe('reply');
        const plain = store.normalizeAgent({ ...store.createDefaultAgent(), conditions: { groupMembers: { mode: 'all' } }, companion: { groupCadence: 'x' } });
        expect(plain.conditions).not.toHaveProperty('groupMembers');
        expect(store.getCompanionConfig(plain)).not.toHaveProperty('groupCadence');
        expect(store.createDefaultAgent().conditions).not.toHaveProperty('groupMembers');
    });
});

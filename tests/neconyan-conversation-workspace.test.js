import { describe, expect, jest, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import {
    isConversationGroupMemberActive,
    resolveConversationGroupOpenTarget,
} from '../public/scripts/neconyan-conversation/group-member-edits.js';

const source = readFileSync(new URL('../public/scripts/neconyan-conversation/interface.js', import.meta.url), 'utf8');
const chromeSource = readFileSync(new URL('../public/scripts/neconyan-conversation/chrome.js', import.meta.url), 'utf8');
function functionSource(name) {
    return source.match(new RegExp(`^function ${name}\\([\\s\\S]*?^}`, 'm'))[0];
}

describe('Conversation connection notice', () => {
    test('keeps valid scoped profiles independent from the global connection', () => {
        class HTMLElement {
            hidden = true;
            dataset = {};
        }
        const notice = new HTMLElement();
        const context = vm.createContext({
            HTMLElement, document: { querySelector: () => notice },
            CHROME_IDS: { header: 'header' }, online_status: 'no_connection',
            getConnectionProfiles: () => [{ id: 'private-profile', name: 'My model' }],
            SillyTavern: { getContext: () => ({ ConnectionManagerRequestService: { sendRequest() {} } }) },
        });
        vm.runInContext(functionSource('hasValidConversationConnectionProfile') + '\n' + functionSource('updateConversationConnectionNotice'), context);
        context.updateConversationConnectionNotice({}, 'cat.png');
        expect(notice.hidden).toBe(false);
        context.updateConversationConnectionNotice({ connection_profile: 'My model' }, 'cat.png');
        expect(notice.hidden).toBe(true);
        context.updateConversationConnectionNotice({ connection_profile: 'Removed profile' }, 'cat.png');
        expect(notice.hidden).toBe(false);
        context.online_status = 'Connected model';
        context.updateConversationConnectionNotice({}, 'cat.png');
        expect(notice.hidden).toBe(true);
        context.online_status = 'no_connection';
        context.updateConversationConnectionNotice({}, null);
        expect(notice.hidden).toBe(true);
    });
});

function createWorkspaceContext(characters = [], {
    groups = null,
    anchors = null,
    branchesByKey = null,
    initialPersonaId = 'default-persona.png',
    settingsByKey = null,
} = {}) {
    let currentPersonaId = initialPersonaId;
    const threadKeyFor = (avatar, groupId, personaId = currentPersonaId) => (
        groupId ? `${personaId}:group:${groupId}:${avatar}` : `${personaId}:${avatar}`
    );
    const getBranchesList = (avatar, groupId, personaId = currentPersonaId) => {
        if (!branchesByKey) return [];
        const key = threadKeyFor(avatar, groupId, personaId);
        return branchesByKey[key] || [];
    };
    const getConversationGroupById = jest.fn((groupId, { personaId = currentPersonaId } = {}) => {
        if (!groupId) return null;
        if (!groups) {
            return { id: String(groupId), members: characters.map(character => character.avatar), disabled_members: [] };
        }
        return groups[`${personaId}:${groupId}`] ?? groups[String(groupId)] ?? null;
    });
    const getConversationGroupThreadAnchor = jest.fn((group, { personaId = currentPersonaId } = {}) => {
        if (!group?.id) return null;
        if (anchors) {
            return anchors[`${personaId}:${group.id}`] ?? anchors[group.id] ?? null;
        }
        const firstAvatar = (group.members || []).find(avatar => !group.disabled_members?.includes(avatar) && characters.some(character => character.avatar === avatar));
        if (!firstAvatar) return null;
        return {
            avatar: firstAvatar,
            character: characters.find(character => character.avatar === firstAvatar) || null,
        };
    });
    const switchConversationPersona = jest.fn(async (personaId) => {
        currentPersonaId = personaId;
        return true;
    });

    const context = vm.createContext({
        characters,
        conversationState: { conversationWorkspaceOpen: false, conversationSelectedAvatar: null, conversationSelectedGroupId: null },
        getCharacterForAvatar: avatar => (avatar ? characters.find(character => character.avatar === avatar) || null : characters[0] || null),
        getConversationPals: () => [],
        getRoleplayCurrentCharacter: () => null,
        isAvatarInConversationGroup: (avatar, groupId, { personaId = currentPersonaId } = {}) => isConversationGroupMemberActive(getConversationGroupById(groupId, { personaId }), avatar),
        isConversationGroupMemberActive,
        resolveConversationGroupOpenTarget,
        getConversationGroupById,
        getConversationGroupThreadAnchor,
        getConversationPersonaId: () => currentPersonaId,
        getActiveConversationBranch: jest.fn((avatar, { branchId = '', groupId = null, personaId = currentPersonaId } = {}) => {
            const list = getBranchesList(avatar, groupId, personaId);
            if (!list.length) return null;
            return branchId ? (list.find(branch => branch.id === String(branchId)) || null) : list[0];
        }),
        getConversationBranches: jest.fn((avatar, { groupId = null } = {}) => getBranchesList(avatar, groupId, currentPersonaId)),
        setActiveConversationBranch: jest.fn(),
        switchConversationPersona,
        closeConversationSettings: jest.fn(),
        emitConversationWorkspaceStateChange: jest.fn(),
        ensureConversationStylesheet: jest.fn(),
        moveConversationTimelineWindowToLatest: jest.fn(),
        scheduleInterfaceRefresh: jest.fn(),
        getSettings: jest.fn((avatar, { groupId = null } = {}) => {
            if (!settingsByKey) return { enabled: false };
            return settingsByKey[threadKeyFor(avatar, groupId, currentPersonaId)] || { enabled: false };
        }),
        saveSettings: jest.fn(),
        requestConversationRuntimeStart: jest.fn(),
        applySettingsToPanel: jest.fn(),
        setTimeout: jest.fn(),
        toastr: { info: jest.fn(), warning: jest.fn() },
    });
    for (const name of [
        'getDefaultConversationAvatar',
        'resolveConversationOpenTarget',
        'selectConversationThread',
        'openConversationWorkspaceForAvatar',
        'openConversationWorkspaceFromWelcome',
    ]) {
        const body = chromeSource.match(new RegExp(`^(?:export )?(?:async )?function ${name}\\([\\s\\S]*?^}`, 'm'))[0];
        vm.runInContext(body.replace(/^export /, ''), context);
    }
    return context;
}

describe('Conversation workspace entry', () => {
    test('opens the empty workspace from Home on a fresh install', () => {
        const context = createWorkspaceContext();

        expect(context.openConversationWorkspaceFromWelcome()).toBe(true);
        expect(context.conversationState.conversationWorkspaceOpen).toBe(true);
        expect(context.conversationState.conversationSelectedAvatar).toBeNull();
        expect(context.ensureConversationStylesheet).toHaveBeenCalled();
        expect(context.scheduleInterfaceRefresh).toHaveBeenCalledWith({ syncControls: false });
        expect(context.requestConversationRuntimeStart).not.toHaveBeenCalled();
        expect(context.toastr.warning).not.toHaveBeenCalled();
    });

    test('keeps the remembered character and group when opening from Home', () => {
        const context = createWorkspaceContext([{ avatar: 'first.png' }, { avatar: 'remembered.png' }]);
        context.conversationState.conversationSelectedAvatar = 'remembered.png';
        context.conversationState.conversationSelectedGroupId = 'friends';

        expect(context.openConversationWorkspaceFromWelcome()).toBe(true);
        expect(context.conversationState.conversationSelectedAvatar).toBe('remembered.png');
        expect(context.conversationState.conversationSelectedGroupId).toBe('friends');
        expect(context.requestConversationRuntimeStart).toHaveBeenCalled();
        expect(context.saveSettings).not.toHaveBeenCalled();
    });

    for (const characters of [[], [{ avatar: 'remaining.png' }]]) {
        test(`recovers a deleted selection with ${characters.length} remaining characters`, () => {
            const context = createWorkspaceContext(characters);
            context.conversationState.conversationSelectedAvatar = 'deleted.png';

            expect(context.openConversationWorkspaceFromWelcome()).toBe(true);
            expect(context.conversationState.conversationSelectedAvatar).toBe(characters[0]?.avatar || null);
            expect(context.toastr.warning).not.toHaveBeenCalled();
        });
    }

    test('does not report a missing requested character or branch as opened', () => {
        const context = createWorkspaceContext([{ avatar: 'cat.png' }]);

        expect(context.openConversationWorkspaceForAvatar('cat.png', { branchId: 'missing' })).toBe(false);
        expect(context.conversationState.conversationWorkspaceOpen).toBe(false);
        expect(context.openConversationWorkspaceForAvatar('deleted.png')).toBe(false);
    });

    test('skips auto-focusing the Conversation input when auto_focus_chat_input is disabled', () => {
        const context = createWorkspaceContext([{ avatar: 'cat.png' }]);
        context.power_user = { auto_focus_chat_input: false };

        expect(context.openConversationWorkspaceForAvatar('cat.png', { showToast: false })).toBe(true);
        expect(context.setTimeout).not.toHaveBeenCalled();

        context.power_user.auto_focus_chat_input = true;
        expect(context.openConversationWorkspaceForAvatar('cat.png', { showToast: false })).toBe(true);
        expect(context.setTimeout).toHaveBeenCalledTimes(1);
    });
});

describe('Stale group opener resolution', () => {
    const palA = { avatar: 'A.png', name: 'Pal A' };
    const palB = { avatar: 'B.png', name: 'Pal B' };
    const palC = { avatar: 'C.png', name: 'Pal C' };
    const groupG = { id: 'G', is_conversation_group: true, members: ['A.png', 'C.png'], disabled_members: [] };
    const emptyGroup = { id: 'empty-G', is_conversation_group: true, members: ['deleted.png'], disabled_members: [] };

    test('resolves a removed pal with omitted branchId to the live group holder without touching solo state', () => {
        const context = createWorkspaceContext([palA, palB, palC], {
            groups: { G: groupG },
            branchesByKey: {
                'default-persona.png:group:G:A.png': [
                    { id: 'main', name: 'Main', navigationId: 'nav-group-main' },
                ],
                'default-persona.png:B.png': [
                    { id: 'main', name: 'Main', navigationId: 'nav-solo-b' },
                ],
            },
        });

        expect(context.openConversationWorkspaceForAvatar('B.png', { groupId: 'G', branchId: '' })).toBe(true);
        expect(context.conversationState.conversationWorkspaceOpen).toBe(true);
        expect(context.conversationState.conversationSelectedAvatar).toBe('A.png');
        expect(context.conversationState.conversationSelectedGroupId).toBe('G');
        expect(context.saveSettings).not.toHaveBeenCalled();
        expect(context.setActiveConversationBranch).not.toHaveBeenCalled();
    });

    test.each(['main', 'named'])('resolves a removed pal to the live group holder with branchId=%p without touching solo state', (branchId) => {
        const context = createWorkspaceContext([palA, palB, palC], {
            groups: { G: groupG },
            branchesByKey: {
                'default-persona.png:group:G:A.png': [
                    { id: 'main', name: 'Main', navigationId: 'nav-group-main' },
                    { id: 'named', name: 'Named', navigationId: 'nav-group-named' },
                ],
                'default-persona.png:B.png': [
                    { id: 'main', name: 'Main', navigationId: 'nav-solo-b' },
                ],
            },
        });

        expect(context.openConversationWorkspaceForAvatar('B.png', { groupId: 'G', branchId })).toBe(true);
        expect(context.conversationState.conversationWorkspaceOpen).toBe(true);
        expect(context.conversationState.conversationSelectedAvatar).toBe('A.png');
        expect(context.conversationState.conversationSelectedGroupId).toBe('G');
        expect(context.saveSettings).not.toHaveBeenCalled();
        expect(context.setActiveConversationBranch).toHaveBeenCalledWith('A.png', branchId, { groupId: 'G', persist: true });
    });

    test('resolves a removed member whose character card was deleted to the live group holder', () => {
        const context = createWorkspaceContext([palA, palC], {
            groups: { G: groupG },
        });

        expect(context.openConversationWorkspaceForAvatar('deleted-B.png', { groupId: 'G' })).toBe(true);
        expect(context.conversationState.conversationWorkspaceOpen).toBe(true);
        expect(context.conversationState.conversationSelectedAvatar).toBe('A.png');
        expect(context.conversationState.conversationSelectedGroupId).toBe('G');
    });

    test('refuses a missing branch, deleted group, or empty group without closing settings or mutating state', () => {
        const context = createWorkspaceContext([palA, palB, palC], {
            groups: { G: groupG, 'empty-G': emptyGroup },
            branchesByKey: {
                'default-persona.png:group:G:A.png': [{ id: 'main', name: 'Main' }],
            },
        });

        for (const [avatar, options] of [
            ['B.png', { groupId: 'G', branchId: 'missing' }],
            ['B.png', { groupId: 'deleted-G' }],
            ['B.png', { groupId: 'empty-G' }],
        ]) {
            expect(context.openConversationWorkspaceForAvatar(avatar, options)).toBe(false);
            expect(context.closeConversationSettings).not.toHaveBeenCalled();
            expect(context.conversationState).toEqual({
                conversationWorkspaceOpen: false,
                conversationSelectedAvatar: null,
                conversationSelectedGroupId: null,
            });
        }
    });

    test('refuses savedOnly stale group opens without calling getConversationGroupThreadAnchor', () => {
        const context = createWorkspaceContext([palA, palB, palC], {
            groups: { G: groupG },
            settingsByKey: {
                'default-persona.png:group:G:A.png': { enabled: true },
                'default-persona.png:B.png': { enabled: true },
            },
        });

        expect(context.openConversationWorkspaceForAvatar('B.png', { groupId: 'G', savedOnly: true })).toBe(false);
        expect(context.getConversationGroupThreadAnchor).not.toHaveBeenCalled();
        expect(context.closeConversationSettings).not.toHaveBeenCalled();
        expect(context.conversationState.conversationWorkspaceOpen).toBe(false);
    });

    test('refuses a deleted group before switching persona in selectConversationThread', async () => {
        const context = createWorkspaceContext([palA, palB, palC], {
            groups: { 'other.png:G': groupG },
        });

        await expect(context.selectConversationThread('B.png', { groupId: 'deleted-G', personaId: 'other.png' })).resolves.toBe(false);
        expect(context.switchConversationPersona).not.toHaveBeenCalled();
        expect(context.conversationState.conversationWorkspaceOpen).toBe(false);
    });

    test('switches persona and opens the resolved holder and branch on another persona', async () => {
        const otherGroup = { id: 'G', is_conversation_group: true, members: ['C.png', 'A.png'], disabled_members: [] };
        const context = createWorkspaceContext([palA, palB, palC], {
            groups: { 'other.png:G': otherGroup },
            anchors: { 'other.png:G': { avatar: 'C.png', character: palC } },
            branchesByKey: {
                'other.png:group:G:C.png': [{ id: 'main', name: 'Main', navigationId: 'nav-other' }],
            },
        });

        await expect(context.selectConversationThread('B.png', {
            groupId: 'G',
            personaId: 'other.png',
            branchId: 'main',
        })).resolves.toBe(true);
        expect(context.switchConversationPersona).toHaveBeenCalledWith('other.png', {
            readOnlyRoute: false,
            navigationGuard: expect.any(Function),
            automatic: true,
        });
        expect(context.conversationState.conversationWorkspaceOpen).toBe(true);
        expect(context.conversationState.conversationSelectedAvatar).toBe('C.png');
        expect(context.conversationState.conversationSelectedGroupId).toBe('G');
        expect(context.setActiveConversationBranch).toHaveBeenCalledWith('C.png', 'main', { groupId: 'G', persist: true });
    });
});

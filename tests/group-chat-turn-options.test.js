import { describe, expect, jest, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { getGroupGreetingText, getListRotateNextAvatar, getMemberChattiness, isListRotateEnabled } from '../public/scripts/group-chat-options.js';
import { getGroupMemberRole } from '../public/scripts/group-chat-roles.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const groupsSource = readFileSync(path.join(repoRoot, 'public', 'scripts', 'group-chats.js'), 'utf8').replace(/\r\n/g, '\n');
const scriptSource = readFileSync(path.join(repoRoot, 'public', 'script.js'), 'utf8').replace(/\r\n/g, '\n');

function loadFunctions(context, names) {
    for (const name of names) {
        const body = groupsSource.match(new RegExp(`^(?:export )?(?:async )?function ${name}\\([\\s\\S]*?^}`, 'm'))?.[0];
        if (!body) throw new Error(`Missing function ${name}`);
        vm.runInContext(body.replace(/^export /, ''), context);
    }
}

function naturalOrderContext(roll) {
    const characters = [
        { avatar: 'nova.png', name: 'Nova', talkativeness: '0.5' },
        { avatar: 'kit.png', name: 'Kit', talkativeness: '0' },
    ];
    const math = Object.create(Math);
    math.random = () => roll;
    const context = vm.createContext({
        Math: math, characters, talkativeness_default: 0.5, getMemberChattiness,
        extractAllWords: text => String(text).toLowerCase().split(/\W+/).filter(Boolean),
        characterMatchesName: (character, name) => Boolean(name) && character.name === name,
        getCharacterNames: character => [character.name],
        shuffle: list => list,
        onlyUnique: (value, index, list) => list.indexOf(value) === index,
    });
    loadFunctions(context, ['activateNaturalOrder']);
    return context;
}

describe('per-group chattiness in Natural order', () => {
    test('a group override changes who answers; without one the card value is used', () => {
        const context = naturalOrderContext(0.6);
        // Nova (0.5) and Kit (0) both miss a 0.6 roll; the random fallback picks from the chatty pool (Nova).
        expect(context.activateNaturalOrder(['nova.png', 'kit.png'], '', null, false, true, { member_talkativeness: {} })).toEqual([0]);
        expect(context.activateNaturalOrder(['nova.png', 'kit.png'], '', null, false, true,
            { member_talkativeness: { 'kit.png': 1, 'nova.png': 0 } })).toEqual([1]);
        // Older callers that pass no group still read the card.
        expect(context.activateNaturalOrder(['nova.png', 'kit.png'], '', null, false, true)).toEqual([0]);
    });

    test('generateGroupWrapper hands the group to Natural order and removing a member drops their override', () => {
        expect(groupsSource).toContain('activateNaturalOrder(enabledMembers, activationText, lastMessage, group.allow_self_responses, isUserInput, group);');
        expect(groupsSource).toContain('const talkativeness = getMemberChattiness(group, member, character, talkativeness_default);');
        expect(groupsSource).toContain('setMemberChattinessOverride(thisGroup, id, null);');
    });
});

describe('List order carries on from the last speaker', () => {
    test('a plain send in List order uses the shared rotation helper only when the group has it on', () => {
        const list = groupsSource.slice(groupsSource.indexOf('} else if (activationStrategy === group_activation_strategy.LIST && activeGroupTalkBurst && !isUserInput) {'));
        const branches = list.slice(0, list.indexOf('} else if (activationStrategy === group_activation_strategy.POOLED)'));
        expect(branches).toContain(`} else if (activationStrategy === group_activation_strategy.LIST && isListRotateEnabled(group)) {
            activatedMembers = activateListOrder([getListRotateNextAvatar(group, enabledMembers, chat)]);
        } else if (activationStrategy === group_activation_strategy.LIST) {
            activatedMembers = activateListOrder(enabledMembers);`);
    });

    async function createWith(checked) {
        const request = jest.fn(async () => ({ ok: true, json: async () => ({ id: 'new-group' }) }));
        const context = vm.createContext({
            $: selector => {
                const control = {
                    val: () => selector === '#rm_group_chat_name' ? 'New group' : '0',
                    prop: () => selector === '#rm_group_list_rotate' ? checked : false,
                    attr: () => '', find: () => control,
                };
                return control;
            },
            newGroupMembers: ['mira.png'], characters: [{ avatar: 'mira.png', name: 'Mira' }], onlyUnique: () => true,
            findGroupByMembers: () => null, isValidImageUrl: () => false, default_avatar: 'default.png',
            getGroupDirectorTimeoutSeconds: () => 30, getGroupTalkBurstCount: () => 3,
            getGroupActivationStrategy: group => Number(group?.activation_strategy ?? 4),
            group_activation_strategy: { NATURAL: 0 }, group_generation_mode: { SWAP: 0 }, hideMutedSprites: false,
            GROUP_MEMBER_MODELS_KEY: 'member_models', GROUP_MEMBER_PROFILES_KEY: 'member_profiles', fav_grp_checked: false, getRequestHeaders: () => ({}), fetch: request,
            createTagMapFromList() {}, getCharacters: async () => {}, select_rm_info() {},
            uuidv4: () => 'key', sendRoleplayLifecycle: (_url, body, _key, send) => send(JSON.stringify(body)),
        });
        loadFunctions(context, ['createGroup']);
        await context.createGroup();
        return JSON.parse(request.mock.calls[0][1].body);
    }

    test('a new group is created with carry-on on, unless the box was cleared', async () => {
        const created = await createWith(true);
        expect(created.list_rotate).toBe(true);
        expect(created.greeting_mode).toBe('member');
        expect(typeof created.greeting).toBe('string');
        expect(typeof created.scenario).toBe('string');
        expect((await createWith(false)).list_rotate).toBe(false);
    });

    test('the editor ticks the box for a new group and reads the saved value for an existing one', () => {
        expect(groupsSource).toContain('$(\'#rm_group_list_rotate\').prop(\'checked\', group ? isListRotateEnabled(group) : true);');
        expect(isListRotateEnabled({})).toBe(false);
        expect(isListRotateEnabled({ list_rotate: true })).toBe(true);
        expect(getListRotateNextAvatar({ members: ['a', 'b'], list_rotate: true }, ['a', 'b'], [{ original_avatar: 'a' }])).toBe('b');
    });
});

describe('group greeting and group scenario', () => {
    function greetingContext(group, characters) {
        const context = vm.createContext({
            chat: [], characters, chat_metadata: {}, system_avatar: 'img/five.png', system_message_types: { NARRATOR: 'narrator' },
            regex_placement: { AI_OUTPUT: 2 }, getRegexedString: text => text, getGroupGreetingText, getGroupMemberRole,
            getGroupMessageAudience: () => ({ present: group.members, whisper_to: [] }),
            getGroupEnabledMembers: item => item.members.filter(avatar => !item.disabled_members?.includes(avatar)),
            getCharacterIdByAvatar: avatar => characters.findIndex(character => character.avatar === avatar),
            getCharacterChatName: character => character.name, getThumbnailUrl: (_type, avatar) => `thumb/${avatar}`,
            getMessageTimeStamp: () => 'now', getSelectedGroupSpeakerAvatar: () => '',
            substituteGroupGreetingMacros: (text, _chid, name) => text.replaceAll('{{char}}', name),
            substituteParams: (text, { name2Override }) => text.replaceAll('{{char}}', name2Override),
            getGroupGreetingMember: () => ({ avatar: characters[0].avatar, message: { name: characters[0].name, mes: 'Card greeting' } }),
        });
        loadFunctions(context, ['buildGroupOwnGreetingMessage', 'addFreshGroupGreeting']);
        return context;
    }

    test('a Narrator / GM member posts the group greeting when the group has one', () => {
        const characters = [{ avatar: 'kit.png', name: 'Kit' }, { avatar: 'gm.png', name: 'Gamemaster' }];
        const group = { name: 'Crew', members: ['kit.png', 'gm.png'], member_roles: { 'gm.png': 'narrator' },
            greeting_mode: 'group', greeting: 'I am {{char}}. The storm rolls in.' };
        const context = greetingContext(group, characters);
        expect(context.addFreshGroupGreeting(group)).toBe(0);
        expect(context.chat[0]).toMatchObject({ name: 'Gamemaster', original_avatar: 'gm.png', force_avatar: 'thumb/gm.png',
            is_user: false, is_system: false, mes: 'I am Gamemaster. The storm rolls in.' });
        expect(context.chat[0].extra.group_scene.present).toEqual(['kit.png', 'gm.png']);
    });

    test('without a narrator the greeting is a narrator line; a member greeting stays the default', () => {
        const characters = [{ avatar: 'kit.png', name: 'Kit' }];
        const group = { name: 'Crew', members: ['kit.png'], greeting_mode: 'group', greeting: 'Welcome to {{char}}.' };
        const context = greetingContext(group, characters);
        context.addFreshGroupGreeting(group);
        expect(context.chat[0]).toMatchObject({ name: 'System', force_avatar: 'img/five.png', is_system: false,
            mes: 'Welcome to Crew.', extra: { type: 'narrator' } });
        expect(context.chat[0].original_avatar).toBeUndefined();

        const memberGroup = { name: 'Crew', members: ['kit.png'], greeting: 'Unused while a member greets' };
        const memberContext = greetingContext(memberGroup, characters);
        memberContext.addFreshGroupGreeting(memberGroup);
        expect(memberContext.chat[0].mes).toBe('Card greeting');
        const blank = { ...group, greeting: '   ' };
        const blankContext = greetingContext(blank, characters);
        blankContext.addFreshGroupGreeting(blank);
        expect(blankContext.chat[0].mes).toBe('Card greeting');
    });

    test('the page reads the chat scenario, then the group scenario, then the cards', () => {
        expect(groupsSource).toContain('const scenarioOverride = String(chat_metadata.scenario?.trim() ? chat_metadata.scenario : getGroupScenario(group));');
        expect(groupsSource).toContain('scenario: () => baseChatReplace(scenarioOverride?.trim()) || collectField(\'Scenario\', c => c.scenario),');
        expect(scriptSource).toContain('const scenarioText = resolveGroupScenario(chat_metadata.scenario, getGroupScenario(group), character.scenario);');
    });

    test('the editor offers the two ways to open a chat and a group scenario', () => {
        const indexHtml = readFileSync(path.join(repoRoot, 'public', 'index.html'), 'utf8');
        expect(indexHtml).toContain('<span id="rm_group_greeting_mode_label" data-i18n="Open new chats with">Open new chats with</span>');
        expect(indexHtml).toContain('<button type="button" data-greeting-mode="group" aria-pressed="false"><span data-i18n="Group greeting">Group greeting</span></button>');
        expect(indexHtml).toContain('<button type="button" data-greeting-mode="member" aria-pressed="true"><span data-i18n="A member\'s greeting">A member\'s greeting</span></button>');
        expect(indexHtml).toContain('<textarea id="rm_group_greeting" class="text_pole displayNone" rows="4" aria-label="Group greeting"');
        expect(indexHtml).toContain('<span data-i18n="Group scenario">Group scenario</span>');
        expect(indexHtml).toContain('data-i18n="Kept for every chat in this group unless a chat sets its own.">Kept for every chat in this group unless a chat sets its own.</p>');
    });
});

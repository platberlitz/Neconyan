import { describe, expect, jest, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { getListRotateNextAvatar, getMemberChattiness, isListRotateEnabled } from '../public/scripts/group-chat-options.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const groupsSource = readFileSync(path.join(repoRoot, 'public', 'scripts', 'group-chats.js'), 'utf8').replace(/\r\n/g, '\n');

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
            GROUP_MEMBER_MODELS_KEY: 'member_models', fav_grp_checked: false, getRequestHeaders: () => ({}), fetch: request,
            createTagMapFromList() {}, getCharacters: async () => {}, select_rm_info() {},
            uuidv4: () => 'key', sendRoleplayLifecycle: (_url, body, _key, send) => send(JSON.stringify(body)),
        });
        loadFunctions(context, ['createGroup']);
        await context.createGroup();
        return JSON.parse(request.mock.calls[0][1].body);
    }

    test('a new group is created with carry-on on, unless the box was cleared', async () => {
        expect((await createWith(true)).list_rotate).toBe(true);
        expect((await createWith(false)).list_rotate).toBe(false);
    });

    test('the editor ticks the box for a new group and reads the saved value for an existing one', () => {
        expect(groupsSource).toContain('$(\'#rm_group_list_rotate\').prop(\'checked\', group ? isListRotateEnabled(group) : true);');
        expect(isListRotateEnabled({})).toBe(false);
        expect(isListRotateEnabled({ list_rotate: true })).toBe(true);
        expect(getListRotateNextAvatar({ members: ['a', 'b'], list_rotate: true }, ['a', 'b'], [{ original_avatar: 'a' }])).toBe('b');
    });
});

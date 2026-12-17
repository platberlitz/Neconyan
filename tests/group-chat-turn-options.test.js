import { describe, expect, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { getMemberChattiness } from '../public/scripts/group-chat-options.js';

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

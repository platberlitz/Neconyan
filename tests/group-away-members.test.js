/* global globalThis */
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { afterAll, beforeAll, describe, expect, jest, test } from '@jest/globals';
import { readGroupScene } from '../public/scripts/group-chat-visibility.js';

const expressions = readFileSync(new URL('../public/scripts/extensions/expressions/index.js', import.meta.url), 'utf8');
const sceneUi = readFileSync(new URL('../public/scripts/group-chat-scene-ui.js', import.meta.url), 'utf8');
const extract = (source, name) => source.match(new RegExp(`^(?:export )?(?:async )?function ${name}\\([\\s\\S]*?^}`, 'm'))[0].replace(/^export /, '');

const group = { id: 'group', members: ['nova.png', 'kit.png', 'ash.png', 'mira.png'], disabled_members: ['kit.png'] };
const chatMetadata = { group_scene: { away: ['ash.png'] } };
const characters = group.members.map(avatar => ({ avatar, name: avatar.replace('.png', '').replace(/^./, letter => letter.toUpperCase()) }));

let state;
const getContext = () => state;
jest.unstable_mockModule('../public/scripts/extensions/guided-generations/scripts/shared.js', () => ({ getContext }));
const { pickGroupMember } = await import('../public/scripts/extensions/guided-generations/scripts/groupSelection.js');

function element() {
    const node = { children: [], dataset: {}, style: {}, append: (...items) => node.children.push(...items) };
    return node;
}

describe('away members in expressions', () => {
    const runtime = vm.createContext({ readGroupScene });
    vm.runInContext(extract(expressions, 'getGroupStageMembers'), runtime);

    test('sprites leave the stage for members who are away, and for muted members unless the group shows them', () => {
        const context = { chatMetadata };
        expect(runtime.getGroupStageMembers(context, group)).toEqual(['nova.png', 'mira.png']);
        expect(runtime.getGroupStageMembers(context, group, { muted: true })).toEqual(['nova.png', 'kit.png', 'mira.png']);
        expect(runtime.getGroupStageMembers({ chatMetadata: {} }, group)).toEqual(['nova.png', 'ash.png', 'mira.png']);
        expect(runtime.getGroupStageMembers({}, null)).toEqual([]);
    });

    test('every sprite pass reads the stage, and changing the scene redraws it', () => {
        expect(extract(expressions, 'visualNovelRemoveInactive')).toContain('const onStage = getGroupStageMembers(context, group);');
        expect(extract(expressions, 'visualNovelSetCharacterSprites')).toContain('getGroupStageMembers(context, group, { muted: !hideMutedSprites })');
        expect(extract(expressions, 'visualNovelUpdateLayers')).toContain('const filteredMembers = getGroupStageMembers(context, group);');
        expect(expressions).toContain('document.addEventListener(\'neconyan:group-scene-changed\', () => updateVisualNovelModeDebounced());');
        expect(extract(sceneUi, 'changeGroupScene')).toContain('document.dispatchEvent(new CustomEvent(\'neconyan:group-scene-changed\'));');
    });
});

describe('Guided Generations member picker', () => {
    let previousDocument;
    beforeAll(() => {
        previousDocument = globalThis.document;
        globalThis.document = { createElement: element };
    });
    afterAll(() => {
        globalThis.document = previousDocument;
    });

    test('lists only members who can answer now and returns their group position', async () => {
        let shown = [];
        state = {
            chatId: 'chat', groupId: 'group', groups: [group], characters, chatMetadata, POPUP_TYPE: { TEXT: 1 },
            callGenericPopup: async content => {
                const buttons = content.children.flatMap(child => child.children);
                shown = buttons.map(button => [button.textContent, button.dataset.result]);
                return Number(buttons.find(button => button.textContent === 'Mira').dataset.result);
            },
        };
        expect(await pickGroupMember()).toBe('3');
        expect(shown).toEqual([['Nova', '2'], ['Mira', '5']]);
    });

    test('a group with nobody able to answer shows no picker', async () => {
        const callGenericPopup = jest.fn();
        state = { chatId: 'chat', groupId: 'group', groups: [{ ...group, disabled_members: ['nova.png', 'kit.png', 'mira.png'] }], characters,
            chatMetadata, callGenericPopup, POPUP_TYPE: { TEXT: 1 } };
        expect(await pickGroupMember()).toBeNull();
        expect(callGenericPopup).not.toHaveBeenCalled();
    });
});

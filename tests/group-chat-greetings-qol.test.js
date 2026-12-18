import fs from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { getCharacterChatName } from '../public/scripts/character-names.js';

describe('group chat greetings QoL', () => {
    test('seeds fresh group chats with a member greeting before the first save', async () => {
        const groupChatSource = await fs.readFile(fileURLToPath(new URL('../public/scripts/group-chats.js', import.meta.url)), 'utf8');
        const getGroupChatBody = groupChatSource.slice(
            groupChatSource.indexOf('export async function getGroupChat'),
            groupChatSource.indexOf('/**\n * Retrieves the members of a group'),
        );

        expect(groupChatSource).toContain('import { getRegexedString, regex_placement } from \'./extensions/regex/engine.js\';');
        expect(groupChatSource).toContain('function buildGroupGreetingMessage(avatarId)');
        expect(groupChatSource).toContain('force_avatar: getThumbnailUrl(\'avatar\', character.avatar),');
        expect(groupChatSource).toContain('original_avatar: character.avatar,');
        expect(groupChatSource).toContain('const greeting = getGroupGreetingMember(group, getSelectedGroupSpeakerAvatar());');
        expect(getGroupChatBody).toContain('freshGroupGreetingMessageId = addFreshGroupGreeting(group);');
        expect(getGroupChatBody.indexOf('freshGroupGreetingMessageId = addFreshGroupGreeting(group);'))
            .toBeLessThan(getGroupChatBody.indexOf('const savedFreshGroupChat = await saveGroupChat(groupId, false);'));
        expect(getGroupChatBody).toContain('metadata.integrity = chat_metadata.integrity;');
        expect(getGroupChatBody.indexOf('metadata.integrity = chat_metadata.integrity;'))
            .toBeLessThan(getGroupChatBody.lastIndexOf('updateChatMetadata(metadata, true);'));
        expect(getGroupChatBody).toContain('if (freshGroupGreetingMessageId !== -1) await emitGroupGreetingMessageEvents(freshGroupGreetingMessageId, greetingStillCurrent);');
    });

    test('resolves macros in every member greeting as the greeting member', async () => {
        const groupChatSource = await fs.readFile(fileURLToPath(new URL('../public/scripts/group-chats.js', import.meta.url)), 'utf8');
        const start = groupChatSource.indexOf('/**\n * Resolves macros in a member\'s greeting');
        const end = groupChatSource.indexOf('function getGroupGreetingMember');
        const calls = [];
        const context = {
            this_chid: undefined,
            characters: [
                { name: 'Other', avatar: 'Other.png' },
                { name: 'Alice', avatar: 'Alice.png', first_mes: 'Hi {{user}}, I am {{char}}.', data: { alternate_greetings: ['Alt {{user}} from {{char}}'] } },
            ],
            getCharacterIdByAvatar: avatar => context.characters.findIndex(character => character.avatar === avatar),
            setCharacterId: value => { context.this_chid = value; },
            substituteParams: (text, options) => {
                calls.push({ chid: context.this_chid, options });
                return text.replace(/\{\{user\}\}/g, 'Pura').replace(/\{\{char\}\}/g, context.characters[context.this_chid].name);
            },
            getRegexedString: text => text,
            regex_placement: { AI_OUTPUT: 2 },
            getThumbnailUrl: (_type, avatar) => `/thumb/${avatar}`,
            getMessageTimeStamp: () => 'now',
            getGroupMessageAudience: () => null,
            getCharacterChatName,
        };

        expect(start).toBeGreaterThanOrEqual(0);
        expect(end).toBeGreaterThan(start);
        vm.createContext(context);
        vm.runInContext(`${groupChatSource.slice(start, end).replaceAll('this_chid', 'globalThis.this_chid')}\nglobalThis.message = buildGroupGreetingMessage('Alice.png');`, context);

        expect(context.message.mes).toBe('Hi Pura, I am Alice.');
        expect(context.message.swipes).toEqual(['Hi Pura, I am Alice.', 'Alt Pura from Alice']);
        expect(calls).toEqual([
            { chid: 1, options: { name2Override: 'Alice' } },
            { chid: 1, options: { name2Override: 'Alice' } },
        ]);
        expect(context.this_chid).toBeUndefined();
    });

    test('starts new group branches with fresh integrity metadata', async () => {
        const groupChatSource = await fs.readFile(fileURLToPath(new URL('../public/scripts/group-chats.js', import.meta.url)), 'utf8');
        const createNewGroupChatBody = groupChatSource.slice(
            groupChatSource.indexOf('export async function createNewGroupChat'),
            groupChatSource.indexOf('/**\n * Retrieves past chats for a specified group'),
        );

        expect(createNewGroupChatBody).toContain('group.chat_id = newChatName;');
        expect(createNewGroupChatBody).toContain('updateChatMetadata({ integrity: uuidv4() }, true);');
        expect(createNewGroupChatBody.indexOf('updateChatMetadata({ integrity: uuidv4() }, true);'))
            .toBeLessThan(createNewGroupChatBody.indexOf('await getGroupChat(group.id, false, { newlyCreated: true });'));
    });

    test('puts Add greeting and Hide bar in the Scene drawer footer', async () => {
        const indexSource = await fs.readFile(fileURLToPath(new URL('../public/index.html', import.meta.url)), 'utf8');
        const groupStyles = await fs.readFile(fileURLToPath(new URL('../public/css/neconyan-groups.css', import.meta.url)), 'utf8');
        const groupChatSource = await fs.readFile(fileURLToPath(new URL('../public/scripts/group-chats.js', import.meta.url)), 'utf8');
        const footer = indexSource.slice(indexSource.indexOf('<div class="group_scene_footer">'));
        const footerMarkup = footer.slice(0, footer.indexOf('</div>'));

        expect(footerMarkup).toContain('id="group_add_greeting"');
        expect(footerMarkup).toContain('class="fa-solid fa-hand-sparkles"');
        expect(footerMarkup).toContain('<span data-i18n="Add greeting">Add greeting</span>');
        expect(footerMarkup).toContain('id="group_speaker_hide"');
        expect(footerMarkup).toContain('<span data-i18n="Hide bar">Hide bar</span>');
        // The drawer sits outside the bar, so its buttons bind on the document.
        expect(groupChatSource).toContain('$(document).on(\'click\', \'#group_add_greeting\', addSelectedGroupGreeting);');
        // Labels show on every viewport: the old rule that hid them on phones is gone.
        expect(groupStyles).toMatch(/#group_scene_panel \.group_scene_footer\s*\{[^}]*grid-template-columns:\s*repeat\(2, minmax\(0, 1fr\)\);/);
    });

    test('hides the speaker controls behind a Show group bar row and the wand menu', async () => {
        const indexSource = await fs.readFile(fileURLToPath(new URL('../public/index.html', import.meta.url)), 'utf8');
        const wandMenuSource = await fs.readFile(fileURLToPath(new URL('../public/scripts/templates/wandMenu.html', import.meta.url)), 'utf8');
        const styleSource = await fs.readFile(fileURLToPath(new URL('../public/style.css', import.meta.url)), 'utf8');
        const groupChatSource = await fs.readFile(fileURLToPath(new URL('../public/scripts/group-chats.js', import.meta.url)), 'utf8');

        expect(indexSource).toContain('id="group_speaker_hide"');
        expect(indexSource).toMatch(/<div id="group_speaker_hidden_row"[^>]*class="displayNone"/);
        expect(indexSource).toContain('id="group_speaker_show"');
        expect(indexSource).toContain('Show group bar');
        expect(wandMenuSource).toContain('id="wand_group_speaker_controls"');

        // Hiding persists per account, and every way back runs through the same setter.
        expect(groupChatSource).toContain('const GROUP_SPEAKER_CONTROLS_HIDDEN_KEY = \'GroupSpeakerControlsHidden\';');
        expect(groupChatSource).toContain('$(document).on(\'click\', \'#group_speaker_hide\', () => {');
        expect(groupChatSource).toContain('setGroupSpeakerControlsHidden(true);');
        expect(groupChatSource).toContain('$(document).on(\'click\', \'#group_speaker_show\', () => {');
        expect(groupChatSource).toContain('$(document).on(\'click\', \'#wand_group_speaker_controls\', () => setGroupSpeakerControlsHidden(false));');
        expect(groupChatSource).toContain('container.toggleClass(\'displayNone\', !isAvailable || isHidden);');
        // Simple Mode hides the wand, so the in-chat row is the way back that always exists.
        expect(groupChatSource).toContain('$(\'#group_speaker_hidden_row\').toggleClass(\'displayNone\', !isAvailable || !isHidden);');
        expect(groupChatSource).toContain('document.body.classList.toggle(\'groupSpeakerControlsHidden\', isHidden);');

        // The wand entry only exists while a hidden bar is waiting to come back.
        expect(styleSource).toMatch(/#extensionsMenu>#wand_group_speaker_controls\s*\{\s*display:\s*none;\s*}/);
        expect(styleSource).toMatch(/body\.groupSpeakerControlsHidden\s+#extensionsMenu>#wand_group_speaker_controls\s*\{\s*display:\s*flex;\s*}/);
    });

    test('clears a stale typing indicator when generation finishes', async () => {
        const groupChatSource = await fs.readFile(fileURLToPath(new URL('../public/scripts/group-chats.js', import.meta.url)), 'utf8');
        const setterStart = groupChatSource.indexOf('function setGroupTypingIndicator');
        const setterEnd = groupChatSource.indexOf('\n}\n\nfunction isGroupSpeakerControlsHidden', setterStart) + 2;
        const setterSource = groupChatSource.slice(setterStart, setterEnd);
        const state = { text: 'Character is typing...', displayNone: false, isTyping: true };
        const elements = {
            '#group_typing_indicator': {
                length: 1,
                text: value => state.text = value,
                toggleClass: (_className, enabled) => state.displayNone = enabled,
            },
            '#group_speaker_controls': {
                toggleClass: (_className, enabled) => state.isTyping = enabled,
            },
        };

        expect(setterStart).toBeGreaterThanOrEqual(0);
        expect(setterEnd).toBeGreaterThan(setterStart);
        vm.runInNewContext(`let activeGroupTypingName = '';\n${setterSource}\nsetGroupTypingIndicator('');`, {
            $: selector => elements[selector],
            syncGroupSpeakingFace: () => {},
        });

        expect(state).toEqual({ text: '', displayNone: true, isTyping: false });
    });
});

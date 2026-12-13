/* global globalThis */
import fs from 'node:fs';
import vm from 'node:vm';
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';

const source = { kind: 'roleplay', key: 'original' };
const chat = [];
let current = true;
let book;
let character;
let selectedAvatar = 'Nova.png';
const saveChatConditional = jest.fn(async () => true);
const updateMessageBlock = jest.fn();
const emit = jest.fn();
const reloadCurrentChat = jest.fn();
const syncMesToSwipe = jest.fn();
let generating = false;
const hideChatMessageRange = jest.fn(async () => true);
const deleteMessage = jest.fn(async index => { chat.splice(index, 1); });
const loadWorldInfo = jest.fn(async () => structuredClone(book));
const saveWorldInfo = jest.fn(async () => 'Garden');

jest.unstable_mockModule('../public/script.js', () => ({
    chat, chat_metadata: {}, characters: [], deleteMessage, getOneCharacter: jest.fn(), getRequestHeaders: () => ({}),
    getThumbnailUrl: jest.fn(), name1: 'User', reloadCurrentChat, saveChatConditional,
    extractMessageBias: () => '', isGenerating: () => generating,
    select_selected_character: jest.fn(), syncMesToSwipe, this_chid: 0, updateMessageBlock, printCharactersDebounced: jest.fn(),
}));
jest.unstable_mockModule('../public/scripts/chats.js', () => ({ hideChatMessageRange }));
jest.unstable_mockModule('../public/scripts/events.js', () => ({ event_types: { MESSAGE_EDITED: 'edited', MESSAGE_UPDATED: 'updated' }, eventSource: { emit } }));
let locale = 'en';
const translations = new Map();
const t = (parts, ...values) => {
    const key = parts.reduce((text, part, index) => text + part + (index < parts.length - 1 ? `\${${index}}` : ''), '');
    const frame = translations.get(key) ?? key;
    return frame.replace(/\$\{(\d+)\}/g, (match, index) => values[index] ?? '');
};
jest.unstable_mockModule('../public/scripts/i18n.js', () => ({
    translate: (text, key = null) => translations.get(key ?? text) ?? text,
    t,
    getCurrentLocale: () => locale,
}));
jest.unstable_mockModule('../public/scripts/personas.js', () => ({ user_avatar: 'user.png' }));
jest.unstable_mockModule('../public/scripts/power-user.js', () => ({ power_user: { personas: {} } }));
jest.unstable_mockModule('../public/scripts/RossAscends-mods.js', () => ({ getMessageTimeStamp: () => 'today' }));
jest.unstable_mockModule('../public/scripts/slash-commands.js', () => ({ getNameAndAvatarForMessage: () => ({ name: 'Nova' }) }));
jest.unstable_mockModule('../public/scripts/world-info.js', () => ({
    world_names: ['Garden'], updateWorldInfoList: jest.fn(), loadWorldInfo, saveWorldInfo,
    createWorldInfoEntry: (_name, data) => (data.entries[1] = { uid: 1 }),
    deleteWorldInfoEntry: async (data, uid) => { delete data.entries[uid]; },
}));
jest.unstable_mockModule('../public/scripts/scratchpad/context.js', () => ({
    isCurrentSource: source => current && (source.kind !== 'general' || source.avatar === selectedAvatar),
    sourceCharacters: () => [{ name: 'Nova', avatar: selectedAvatar }],
    wireSource: source => ({ kind: source.kind, key: source.key }),
}));
const readMewmoryRecord = jest.fn();
const correctMewmoryRecord = jest.fn();
jest.unstable_mockModule('../public/scripts/scratchpad/api.js', () => ({ readMewmoryRecord, correctMewmoryRecord }));

let agents = [];
const saveAgent = jest.fn(async (id, { update }) => {
    const index = agents.findIndex(item => item.id === id);
    const next = update(structuredClone(agents[index]));
    if (next) agents[index] = next;
});
jest.unstable_mockModule('../public/scripts/extensions/in-chat-agents/agent-store.js', () => ({
    getAgentById: id => agents.find(item => item.id === id), saveAgent,
}));

let cssSnippets = [];
const saveSnippet = jest.fn();
const saveSnippetSettings = jest.fn();
jest.unstable_mockModule('../public/scripts/extensions/css-snippets/src/runtime.js', () => ({
    getSettings: () => ({ snippetList: cssSnippets }), saveSnippet, hasNoReadableRules: () => false,
    getCtx: () => ({ saveSettingsDebounced: saveSnippetSettings }),
}));

const dialogueColors = { characterColors: {} };
const applyCharacterBaseColor = jest.fn((key, color) => {
    if (!dialogueColors.characterColors[key]) return false;
    dialogueColors.characterColors[key].baseColor = color;
    return true;
});
const maybeAutoRecolorAfterColorChange = jest.fn();
jest.unstable_mockModule('../public/scripts/extensions/third-party/sillytavern-character-colors/src/state.js', () => ({
    get characterColors() { return dialogueColors.characterColors; },
}));
jest.unstable_mockModule('../public/scripts/extensions/third-party/sillytavern-character-colors/src/palettes.js', () => ({
    getBaseColor: entry => entry.baseColor,
}));
jest.unstable_mockModule('../public/scripts/extensions/third-party/sillytavern-character-colors/src/ui.js', () => ({
    applyCharacterBaseColor, maybeAutoRecolorAfterColorChange,
}));
const saveDialogueColors = jest.fn();
jest.unstable_mockModule('../public/scripts/extensions/third-party/sillytavern-character-colors/src/storage.js', () => ({
    saveData: saveDialogueColors,
}));

let regexScripts = [];
const saveScriptsByType = jest.fn(async () => {});
const loadRegexScripts = jest.fn(async () => {});
jest.unstable_mockModule('../public/scripts/extensions/regex/engine.js', () => ({
    SCRIPT_TYPES: { GLOBAL: 0 }, getScriptsByType: () => regexScripts, saveScriptsByType, RegexProvider: { instance: { clear() {} } },
}));
jest.unstable_mockModule('../public/scripts/extensions/regex/index.js', () => ({ loadRegexScripts }));
jest.unstable_mockModule('../public/scripts/utils.js', () => ({
    regexFromString: input => {
        const match = /^\/(.*)\/([a-z]*)$/s.exec(input);
        try {
            return match ? new RegExp(match[1], match[2]) : new RegExp(input);
        } catch {
            return undefined;
        }
    },
}));

const { addReplyVersion, prepareChange, replyVersionTarget } = await import('../public/scripts/scratchpad/changes.js');
const panelSource = fs.readFileSync(new URL('../public/scripts/scratchpad/index.js', import.meta.url), 'utf8');

beforeEach(() => {
    jest.clearAllMocks();
    translations.clear();
    locale = 'en';
    saveChatConditional.mockReset().mockResolvedValue(true);
    hideChatMessageRange.mockReset().mockResolvedValue(true);
    current = true;
    generating = false;
    selectedAvatar = 'Nova.png';
    chat.splice(0, chat.length, { name: 'Nova', mes: 'Original message.', is_system: false });
    book = { entries: { 0: { uid: 0, comment: 'Flower', key: ['flower'], content: 'Original lore.' } } };
    character = { name: 'Nova', data: { alternate_greetings: ['  Original greeting.  ', 'Another scene.\n\n---\n\nThe same greeting continues.'] } };
    jest.spyOn(globalThis, 'fetch').mockImplementation(async () => ({ ok: true, headers: { get: () => 'a'.repeat(64) }, json: async () => structuredClone(character) }));
});

afterEach(() => jest.restoreAllMocks());

describe('Scratchpad reviewed saves', () => {
    test('saves a reviewed Agent text only while Agents are shared and the text is unchanged', async () => {
        agents = [{ id: 'a-1', name: 'Scene Keeper', description: 'Keeps scenes.', prompt: 'Old prompt.', enabled: true }];
        const change = { type: 'agent', action: 'replace', agent: 'a-1', field: 'prompt', value: 'New prompt.' };
        await expect(prepareChange(change, source)).rejects.toThrow('Share Agents under Context');
        await expect(prepareChange({ ...change, agent: 'gone' }, source, { agentsShared: true })).rejects.toThrow('no saved Agent');
        const plan = await prepareChange(change, { kind: 'general', key: 'general', avatar: 'Nova.png' }, { agentsShared: true });
        expect(plan).toMatchObject({ target: 'Agent: Scene Keeper', field: 'Prompt', before: 'Old prompt.', after: 'New prompt.', editable: true });
        await plan.commit('Edited prompt.');
        expect(agents[0]).toEqual({ id: 'a-1', name: 'Scene Keeper', description: 'Keeps scenes.', prompt: 'Edited prompt.', enabled: true });

        const stale = await prepareChange({ ...change, value: 'Third.' }, source, { agentsShared: true });
        agents[0].prompt = 'Changed elsewhere.';
        await expect(stale.commit('Third.')).rejects.toThrow('changed while the review was open');
        expect(saveAgent).toHaveBeenCalledTimes(1);

        const refused = await prepareChange({ ...change, value: 'Fourth.' }, source, { agentsShared: true });
        saveAgent.mockRejectedValueOnce(Object.assign(new Error('Reload it'), { status: 409 }));
        await expect(refused.commit('Fourth.')).rejects.toThrow('changed while the review was open');
        expect(agents[0].prompt).toBe('Changed elsewhere.');

        const name = await prepareChange({ ...change, field: 'name', value: 'Keeper' }, source, { agentsShared: true });
        await expect(name.commit('   ')).rejects.toThrow('needs a name');
        await name.commit('  Night   Keeper ');
        expect(agents[0].name).toBe('Night Keeper');
    });

    test('saves a reviewed Author\'s Note only in Roleplay, while it is shared and unchanged', async () => {
        const { chat_metadata } = await import('../public/script.js');
        chat_metadata.note_prompt = 'Keep {{char}} calm.';
        try {
            const change = { type: 'authors-note', action: 'replace', value: 'Keep {{char}} wary.' };
            await expect(prepareChange(change, source)).rejects.toThrow('Share the Author\'s Note under Context');
            await expect(prepareChange(change, { kind: 'conversation', key: 'c' }, { authorsNoteShared: true })).rejects.toThrow('Roleplay chat');
            const plan = await prepareChange(change, source, { authorsNoteShared: true });
            expect(plan).toMatchObject({ target: 'Author\'s Note', field: 'This chat\'s note', before: 'Keep {{char}} calm.', after: 'Keep {{char}} wary.', editable: true });
            await plan.commit('Keep {{char}} very wary.');
            expect(chat_metadata.note_prompt).toBe('Keep {{char}} very wary.');
            expect(saveChatConditional).toHaveBeenCalledWith({ throwOnError: true });

            const stale = await prepareChange({ ...change, value: 'Third.' }, source, { authorsNoteShared: true });
            chat_metadata.note_prompt = 'Changed elsewhere.';
            await expect(stale.commit('Third.')).rejects.toThrow('changed while the review was open');
            expect(saveChatConditional).toHaveBeenCalledTimes(1);

            const refused = await prepareChange({ ...change, value: '' }, source, { authorsNoteShared: true });
            saveChatConditional.mockResolvedValueOnce(false);
            await expect(refused.commit('')).rejects.toThrow('was not saved');
            expect(chat_metadata.note_prompt).toBe('Changed elsewhere.');
            await refused.commit('');
            expect(chat_metadata.note_prompt).toBe('');
        } finally {
            delete chat_metadata.note_prompt;
        }
    });

    test('saves a reviewed regex script text only while Regexes are shared, valid and unchanged', async () => {
        regexScripts = [{ id: 'tidy', scriptName: 'Tidy', findRegex: '/colour/g', replaceString: 'color', disabled: false }];
        const change = { type: 'regex', action: 'replace', script: 'tidy', field: 'findRegex', value: '/colou?r/gi' };
        await expect(prepareChange(change, source)).rejects.toThrow('Share Regexes under Context');
        await expect(prepareChange({ ...change, script: 'gone' }, source, { regexShared: true })).rejects.toThrow('no global regex script');
        const plan = await prepareChange(change, { kind: 'general', key: 'general', avatar: 'Nova.png' }, { regexShared: true });
        expect(plan).toMatchObject({ target: 'Regex script: Tidy', field: 'Find pattern', before: '/colour/g', after: '/colou?r/gi', editable: true });
        await expect(plan.commit('/colou(r/g')).rejects.toThrow('not a valid regular expression');
        expect(saveScriptsByType).not.toHaveBeenCalled();
        await plan.commit('/colou?r/g');
        expect(regexScripts[0].findRegex).toBe('/colou?r/g');
        expect(saveScriptsByType).toHaveBeenCalledWith(regexScripts, 0);
        expect(loadRegexScripts).toHaveBeenCalledTimes(1);

        const stale = await prepareChange({ ...change, field: 'replaceString', value: 'hue' }, source, { regexShared: true });
        expect(stale.field).toBe('Replace with');
        regexScripts[0].replaceString = 'Changed elsewhere.';
        await expect(stale.commit('hue')).rejects.toThrow('changed while the review was open');
        expect(saveScriptsByType).toHaveBeenCalledTimes(1);

        const name = await prepareChange({ ...change, field: 'scriptName', value: 'Neat' }, source, { regexShared: true });
        await expect(name.commit('   ')).rejects.toThrow('needs a name');
        await name.commit('  Very   neat ');
        expect(regexScripts[0].scriptName).toBe('Very neat');
    });

    test('saves a reviewed CSS snippet text only while CSS Snippets are shared and the text is unchanged', async () => {
        cssSnippets = [
            { id: 'tidy', name: 'Tidy', content: '.mes { color: red; }', isDisabled: false, modifiedOn: 1 },
            { id: 'old', name: 'Old', content: '.x { top: 0; }', isDeleted: true, modifiedOn: 1 },
        ];
        const change = { type: 'css-snippet', action: 'replace', snippet: 'tidy', field: 'content', value: '.mes { color: blue; }' };
        await expect(prepareChange(change, source)).rejects.toThrow('Share CSS Snippets under Context');
        await expect(prepareChange({ ...change, snippet: 'gone' }, source, { cssSnippetsShared: true })).rejects.toThrow('no CSS snippet');
        await expect(prepareChange({ ...change, snippet: 'old' }, source, { cssSnippetsShared: true })).rejects.toThrow('no CSS snippet');
        const plan = await prepareChange(change, { kind: 'general', key: 'general', avatar: 'Nova.png' }, { cssSnippetsShared: true });
        expect(plan).toMatchObject({ target: 'CSS snippet: Tidy', field: 'CSS', before: '.mes { color: red; }', after: '.mes { color: blue; }', editable: true });
        await plan.commit('.mes { color: green; }');
        expect(cssSnippets[0].content).toBe('.mes { color: green; }');
        expect(cssSnippets[0].modifiedOn).toBeGreaterThan(1);
        expect(saveSnippetSettings).toHaveBeenCalledTimes(1);
        expect(saveSnippet).not.toHaveBeenCalled();

        const stale = await prepareChange({ ...change, value: '.mes { color: pink; }' }, source, { cssSnippetsShared: true });
        cssSnippets[0].content = '.changed { top: 0; }';
        await expect(stale.commit('.mes { color: pink; }')).rejects.toThrow('changed while the review was open');
        expect(saveSnippetSettings).toHaveBeenCalledTimes(1);

        const name = await prepareChange({ ...change, field: 'name', value: 'Neat' }, source, { cssSnippetsShared: true });
        expect(name.field).toBe('Name');
        await expect(name.commit('   ')).rejects.toThrow('needs a name');
        await name.commit('  Very   neat ');
        expect(cssSnippets[0].name).toBe('Very neat');
    });

    test('saves a reviewed dialogue colour only while Dialogue Colors are shared and the colour is unchanged', async () => {
        dialogueColors.characterColors = { nova: { name: 'Nova', baseColor: '#aa0000' } };
        const change = { type: 'dialogue-color', action: 'replace', character: 'Nova', value: '#112233' };
        await expect(prepareChange(change, source)).rejects.toThrow('Share Dialogue Colors under Context');
        await expect(prepareChange({ ...change, character: 'Milo' }, source, { dialogueColorsShared: true })).rejects.toThrow('no character with that name');
        const plan = await prepareChange(change, { kind: 'general', key: 'general', avatar: 'Nova.png' }, { dialogueColorsShared: true });
        expect(plan).toMatchObject({ target: 'Dialogue colour: Nova', field: 'Colour', before: '#aa0000', after: '#112233', editable: true });
        await expect(plan.commit('red')).rejects.toThrow('six hex digits');
        expect(applyCharacterBaseColor).not.toHaveBeenCalled();
        await plan.commit(' #445566 ');
        expect(applyCharacterBaseColor).toHaveBeenCalledWith('nova', '#445566', { saveImmediately: true });
        expect(dialogueColors.characterColors.nova.baseColor).toBe('#445566');
        expect(maybeAutoRecolorAfterColorChange).toHaveBeenCalledTimes(1);
        expect(saveDialogueColors).toHaveBeenCalledTimes(1);

        const stale = await prepareChange(change, source, { dialogueColorsShared: true });
        dialogueColors.characterColors.nova.baseColor = '#000000';
        await expect(stale.commit('#112233')).rejects.toThrow('changed while the review was open');
        expect(applyCharacterBaseColor).toHaveBeenCalledTimes(1);

        const refused = await prepareChange(change, source, { dialogueColorsShared: true });
        applyCharacterBaseColor.mockReturnValueOnce(false);
        await expect(refused.commit('#112233')).rejects.toThrow('was not saved');
    });

    test('saves a reviewed Mewmory correction only in Roleplay while Mewmory is shared, sending what was reviewed', async () => {
        const roleplay = { kind: 'roleplay', key: 'roleplay:story' };
        const change = { type: 'mewmory', action: 'replace', record: 'ferry', field: 'text', value: 'The ferry leaves at dusk.' };
        readMewmoryRecord.mockResolvedValue({ id: 'ferry', kind: 'event', version: 2, text: 'The ferry leaves at noon.', status: 'active' });
        await expect(prepareChange(change, roleplay, { sessionId: 's1' })).rejects.toThrow('Share Mewmory under Context');
        await expect(prepareChange(change, { kind: 'conversation', key: 'c' }, { mewmoryShared: true, sessionId: 's1' })).rejects.toThrow('only available in a Roleplay chat');
        expect(readMewmoryRecord).not.toHaveBeenCalled();
        const plan = await prepareChange(change, roleplay, { mewmoryShared: true, sessionId: 's1' });
        expect(readMewmoryRecord).toHaveBeenCalledWith({ kind: 'roleplay', key: 'roleplay:story' }, 's1', 'ferry');
        expect(plan).toMatchObject({ target: 'Mewmory: ferry', field: 'Memory text', before: 'The ferry leaves at noon.', after: 'The ferry leaves at dusk.', editable: true });
        expect(correctMewmoryRecord).not.toHaveBeenCalled();
        await plan.commit('  The ferry leaves at sunset. ');
        expect(correctMewmoryRecord).toHaveBeenCalledWith({ kind: 'roleplay', key: 'roleplay:story' }, 's1', 'ferry',
            { field: 'text', value: 'The ferry leaves at sunset.', expected: 'The ferry leaves at noon.', version: 2 });
        const status = await prepareChange({ ...change, field: 'status', value: 'resolved' }, roleplay, { mewmoryShared: true, sessionId: 's1' });
        expect(status).toMatchObject({ field: 'Status', before: 'active' });
        await status.commit('Resolved');
        expect(correctMewmoryRecord).toHaveBeenLastCalledWith(expect.anything(), 's1', 'ferry', { field: 'status', value: 'resolved', expected: 'active', version: 2 });
    });

    test.each([
        ['depth_prompt_prompt', 'New note', { data: { extensions: { depth_prompt: { prompt: 'New note' } } } }],
        ['depth_prompt_depth', 0, { data: { extensions: { depth_prompt: { depth: 0 } } } }],
        ['fav', false, { data: { extensions: { fav: false } }, fav: false }],
        ['talkativeness', 0, { data: { extensions: { talkativeness: 0 } }, talkativeness: 0 }],
        ['name', 'Renamed Nova', { data: { name: 'Renamed Nova' }, name: 'Renamed Nova' }],
        ['world', 'Garden', { data: { extensions: { world: 'Garden' } } }],
    ])('saves reviewed %s with the revision and correct card path', async (field, value, patch) => {
        const plan = await prepareChange({ type: 'character', character: 'Nova', field, value }, source);
        expect(globalThis.fetch).toHaveBeenCalledTimes(1);
        await plan.commit(plan.after);
        const [url, options] = globalThis.fetch.mock.calls[1];
        expect(url).toBe('/api/characters/merge-attributes');
        expect(JSON.parse(options.body)).toEqual({ avatar: 'Nova.png', expected_revision: 'a'.repeat(64), ...patch });
    });
    test('refuses a missing lorebook and invalid edited settings before saving', async () => {
        const plan = await prepareChange({ type: 'character', character: 'Nova', field: 'world', value: 'Missing' }, source);
        await expect(plan.commit(plan.after)).rejects.toThrow('no lorebook');
        expect(globalThis.fetch).toHaveBeenCalledTimes(1);
        const numeric = await prepareChange({ type: 'character', character: 'Nova', field: 'talkativeness', value: 0.5 }, source);
        await expect(numeric.commit('2')).rejects.toThrow('0 to 1');
        expect(globalThis.fetch).toHaveBeenCalledTimes(2);
    });
    test('refusals that name a lorebook, an entry or a character are built in the interface language and keep the name as typed', async () => {
        const { world_names } = await import('../public/scripts/world-info.js');
        translations.set('There is no lorebook called \'${0}\'.', 'Es gibt kein Lorebook namens \'${0}\'.');
        translations.set('The lorebook \'${0}\' could not be read.', 'Das Lorebook \'${0}\' konnte nicht gelesen werden.');
        translations.set('Entry ${0} is no longer in \'${1}\'.', 'Eintrag ${0} ist nicht mehr in \'${1}\'.');
        translations.set('Scratchpad can only change characters in this chat, and \'${0}\' is not one of them.', 'Scratchpad kann nur Charaktere in diesem Chat ändern, und \'${0}\' gehört nicht dazu.');
        const refusal = async change => {
            try {
                const plan = await prepareChange(change, source);
                await plan.commit(plan.after);
            } catch (error) {
                return error.message;
            }
            return null;
        };
        // History is a dictionary word in German, so the page localiser would rename it in text built without t.
        expect(await refusal({ type: 'lorebook', action: 'edit', book: 'History', uid: 0, content: 'New lore.' })).toBe('Es gibt kein Lorebook namens \'History\'.');
        expect(await refusal({ type: 'character', character: 'Nova', field: 'world', value: 'History' })).toBe('Es gibt kein Lorebook namens \'History\'.');
        expect(await refusal({ type: 'character', character: 'History', field: 'description', value: 'Text.' }))
            .toBe('Scratchpad kann nur Charaktere in diesem Chat ändern, und \'History\' gehört nicht dazu.');
        world_names.push('History');
        try {
            expect(await refusal({ type: 'lorebook', action: 'edit', book: 'History', uid: 4, content: 'New lore.' })).toBe('Eintrag 4 ist nicht mehr in \'History\'.');
            loadWorldInfo.mockResolvedValueOnce({});
            expect(await refusal({ type: 'lorebook', action: 'edit', book: 'History', uid: 0, content: 'New lore.' })).toBe('Das Lorebook \'History\' konnte nicht gelesen werden.');
        } finally {
            world_names.splice(world_names.indexOf('History'), 1);
        }
    });
    test('refuses a keyword over the limit typed into the review editor before saving', async () => {
        const plan = await prepareChange({ type: 'lorebook', action: 'edit', book: 'Garden', uid: 0, content: 'New lore.' }, source);
        const overLong = plan.after.replace(/^Keys:.*$/m, `Keys: ${'x'.repeat(501)}`);
        await expect(plan.commit(overLong)).rejects.toThrow('500 characters or fewer');
        expect(saveWorldInfo).not.toHaveBeenCalled();
        const atLimit = plan.after.replace(/^Keys:.*$/m, `Keys: ${'x'.repeat(500)}`);
        await plan.commit(atLimit);
        expect(saveWorldInfo).toHaveBeenCalledTimes(1);
        expect(saveWorldInfo.mock.calls[0][1].entries[0].key).toEqual(['x'.repeat(500)]);
    });
    test('validates the Keys line of both a new entry and an existing entry before review closes', async () => {
        const add = await prepareChange({ type: 'lorebook', action: 'add', book: 'Garden', title: 'Lamp', keys: ['flower'], content: 'New lore.' }, source);
        const edit = await prepareChange({ type: 'lorebook', action: 'edit', book: 'Garden', uid: 0, content: 'New lore.' }, source);
        for (const plan of [add, edit]) {
            expect(() => plan.validateEdit(plan.after)).not.toThrow();
            const overLong = plan.after.replace(/^Keys:.*$/m, `Keys: ${'x'.repeat(501)}`);
            expect(() => plan.validateEdit(overLong)).toThrow('500 characters or fewer');
            const atLimit = plan.after.replace(/^Keys:.*$/m, `Keys: ${'x'.repeat(500)}`);
            expect(() => plan.validateEdit(atLimit)).not.toThrow();
        }
    });
    test('renames a keyword beside an unchanged over-long keyword before saving', async () => {
        const long = 'y'.repeat(600);
        book.entries[0].key = ['pier', long];
        const plan = await prepareChange({ type: 'lorebook', action: 'edit', book: 'Garden', uid: 0, content: 'New lore.' }, source);
        const edited = plan.after.replace(/^Keys:.*$/m, `Keys: dock, ${long}`);
        await plan.commit(edited);
        expect(saveWorldInfo).toHaveBeenCalledTimes(1);
        expect(saveWorldInfo.mock.calls[0][1].entries[0].key).toEqual(['dock', long]);
    });
    test('renames a keyword beside a stored over-long keyword with a stray space', async () => {
        const long = `${'y'.repeat(600)} `;
        book.entries[0].key = ['pier', long];
        const plan = await prepareChange({ type: 'lorebook', action: 'edit', book: 'Garden', uid: 0, content: 'New lore.' }, source);
        const edited = plan.after.replace(/^Keys:.*$/m, `Keys: dock, ${'y'.repeat(600)}`);
        await plan.commit(edited);
        expect(saveWorldInfo).toHaveBeenCalledTimes(1);
        expect(saveWorldInfo.mock.calls[0][1].entries[0].key).toEqual(['dock', long]);
    });
    test('saves two stored slash literals separately when another keyword is renamed', async () => {
        book.entries[0].key = ['/me', '/gm', 'pier'];
        const plan = await prepareChange({ type: 'lorebook', action: 'edit', book: 'Garden', uid: 0, content: 'New lore.' }, source);
        const edited = plan.after.replace(/^Keys:.*$/m, 'Keys: /me, /gm, dock');
        expect(() => plan.validateEdit(edited)).not.toThrow();
        await plan.commit(edited);
        expect(saveWorldInfo).toHaveBeenCalledTimes(1);
        expect(saveWorldInfo.mock.calls[0][1].entries[0].key).toEqual(['/me', '/gm', 'dock']);
    });
    test('saves a comma-string regex proposal intact on add, activation-only edit and edited Review', async () => {
        const addPlan = await prepareChange({ type: 'lorebook', action: 'add', book: 'Garden', title: 'Fog', keys: '/fog{1,3}/, pier', content: 'Mist rolls in.' }, source);
        expect(addPlan.after).toContain('Keys: /fog{1,3}/, pier');
        await addPlan.commit(addPlan.after);
        expect(saveWorldInfo.mock.calls[0][1].entries[1].key).toEqual(['/fog{1,3}/', 'pier']);

        const addEdited = addPlan.after.replace(/^Keys:.*$/m, 'Keys: /fog{1,3}/, dock');
        expect(() => addPlan.validateEdit(addEdited)).not.toThrow();
        await addPlan.commit(addEdited);
        expect(saveWorldInfo.mock.calls[1][1].entries[1].key).toEqual(['/fog{1,3}/', 'dock']);

        const keysOnly = await prepareChange({ type: 'lorebook', action: 'edit', book: 'Garden', uid: 0, keys: '/fog{1,3}/, pier' }, source);
        expect(keysOnly.editable).toBe(false);
        await keysOnly.commit();
        expect(saveWorldInfo.mock.calls[2][1].entries[0].key).toEqual(['/fog{1,3}/', 'pier']);

        const textAndKeys = await prepareChange({ type: 'lorebook', action: 'edit', book: 'Garden', uid: 0, keys: '/fog{1,3}/, pier', content: 'New lore.' }, source);
        await textAndKeys.commit(textAndKeys.after.replace(/^Keys:.*$/m, 'Keys: /fog{1,3}/, dock'));
        expect(saveWorldInfo.mock.calls[3][1].entries[0].key).toEqual(['/fog{1,3}/', 'dock']);
    });
    test('preserves an unchanged over-long keyword on a body-only save', async () => {
        const long = 'y'.repeat(600);
        book.entries[0].key = [long];
        const plan = await prepareChange({ type: 'lorebook', action: 'edit', book: 'Garden', uid: 0, content: 'New lore.' }, source);
        await plan.commit(plan.after);
        expect(saveWorldInfo).toHaveBeenCalledTimes(1);
        expect(saveWorldInfo.mock.calls[0][1].entries[0].key).toEqual([long]);
    });
    test('preserves a stored keyword with a trailing space on a body-only save', async () => {
        book.entries[0].key = ['pier', 'dock '];
        const plan = await prepareChange({ type: 'lorebook', action: 'edit', book: 'Garden', uid: 0, content: 'New lore.' }, source);
        await plan.commit(plan.after);
        expect(saveWorldInfo).toHaveBeenCalledTimes(1);
        expect(saveWorldInfo.mock.calls[0][1].entries[0].key).toEqual(['pier', 'dock ']);
    });
    test('lets an edited line shrink below a stored list over 200 before saving', async () => {
        const stored = Array.from({ length: 205 }, (_, index) => `s${index}`);
        book.entries[0].key = stored;
        const plan = await prepareChange({ type: 'lorebook', action: 'edit', book: 'Garden', uid: 0, keys: stored.slice(0, 200), content: 'New lore.' }, source);
        const edited = plan.after.replace(/^Keys:.*$/m, `Keys: ${[...stored.slice(0, 200), 'restored'].join(', ')}`);
        await plan.commit(edited);
        expect(saveWorldInfo).toHaveBeenCalledTimes(1);
        expect(saveWorldInfo.mock.calls[0][1].entries[0].key).toHaveLength(201);
        expect(saveWorldInfo.mock.calls[0][1].entries[0].key[200]).toBe('restored');
    });
    test.each(['review', 'save'])('General waits for pending sharing settings before %s and refuses an unshared card', async stage => {
        let release;
        const queued = new Promise(resolve => { release = resolve; });
        let shared = true;
        const app = { source: { kind: 'general', key: 'general', avatar: selectedAvatar }, queue: stage === 'review' ? queued : Promise.resolve() };
        const commit = jest.fn();
        const prepare = jest.fn(async () => ({ before: 'Old.', after: 'New.', editable: false, commit }));
        const errors = [];
        const popup = jest.fn(async () => { app.queue = queued; return 1; });
        const runtime = vm.createContext({ app, prepareChange: prepare, currentSettings: () => ({ include: { card: shared } }), generalLorebooks: () => [],
            sameChat: () => true, requireScope() {}, reportError: error => errors.push(error.message),
            h: () => ({}), changeDiff: () => ({}), callGenericPopup: popup, POPUP_TYPE: { CONFIRM: 1 }, POPUP_RESULT: { AFFIRMATIVE: 1 },
            committedChanges: new Set(), toastr: { success: jest.fn() }, markChange: async () => true,
            t: (parts, ...values) => parts.reduce((text, part, index) => text + part + (values[index] ?? ''), ''),
        });
        for (const name of ['prepareReviewPlan', 'commitReviewPlan', 'reviewAndSaveChange']) {
            vm.runInContext(panelSource.match(new RegExp(`^async function ${name}\\([\\s\\S]*?^}`, 'm'))[0], runtime);
        }
        const pending = runtime.reviewAndSaveChange({ id: 'session' }, { sharedAvatar: selectedAvatar }, { change: { type: 'character', action: 'replace' } }, 'change');
        for (let i = 0; i < 6; i++) await Promise.resolve();
        expect(commit).not.toHaveBeenCalled();
        expect(prepare).toHaveBeenCalledTimes(stage === 'review' ? 0 : 1);
        shared = false;
        release();
        await pending;
        expect(commit).not.toHaveBeenCalled();
        expect(errors[0]).toMatch(/share the selected card|Share the selected character card/);
    });
    test.each(['edit', 'insert', 'hide', 'unhide', 'delete'])('General rejects message %s without touching the hidden chat', async action => {
        await expect(prepareChange({ type: 'chat', action, message: 0, after: 0, text: 'New.' }, { kind: 'general', key: 'general', avatar: selectedAvatar })).rejects.toThrow('Roleplay chats');
        expect(chat[0].mes).toBe('Original message.');
        expect(saveChatConditional).not.toHaveBeenCalled();
    });

    test.each(['add', 'edit', 'delete'])('General rejects lorebook %s before loading lore unless that book was shared by hand', async action => {
        const general = { kind: 'general', key: 'general', avatar: selectedAvatar };
        const change = { type: 'lorebook', action, book: 'Garden', uid: 0, content: 'New.' };
        await expect(prepareChange(change, general)).rejects.toThrow('Share that lorebook under Context');
        await expect(prepareChange(change, general, { sharedLorebook: 'Harbour' })).rejects.toThrow('Share that lorebook under Context');
        expect(loadWorldInfo).not.toHaveBeenCalled();
    });

    test('General saves a reviewed change to the lorebook that was shared by hand', async () => {
        const general = { kind: 'general', key: 'general', avatar: selectedAvatar };
        const plan = await prepareChange({ type: 'lorebook', action: 'edit', book: 'Garden', uid: 0, content: 'New lore.' }, general, { sharedLorebook: 'Garden' });
        await plan.commit(plan.after);
        expect(saveWorldInfo.mock.calls[0][1].entries[0].content).toBe('New lore.');
    });

    test('General saves changes to any shared lorebook and refuses the rest', async () => {
        const { world_names } = await import('../public/scripts/world-info.js');
        world_names.push('Harbour', 'Vault');
        try {
            const general = { kind: 'general', key: 'general', avatar: selectedAvatar };
            const sharedLorebooks = ['Harbour', 'Garden'];
            for (const name of sharedLorebooks) {
                const plan = await prepareChange({ type: 'lorebook', action: 'edit', book: name, uid: 0, content: `${name} lore.` }, general, { sharedLorebooks });
                await plan.commit(plan.after);
            }
            expect(saveWorldInfo.mock.calls.map(([name, data]) => [name, data.entries[0].content])).toEqual([['Harbour', 'Harbour lore.'], ['Garden', 'Garden lore.']]);
            loadWorldInfo.mockClear();
            await expect(prepareChange({ type: 'lorebook', action: 'edit', book: 'Vault', uid: 0, content: 'New.' }, general, { sharedLorebooks })).rejects.toThrow('Share that lorebook under Context');
            await expect(prepareChange({ type: 'lorebook', action: 'edit', book: 'Garden', uid: 0, content: 'New.' }, general, { sharedLorebooks: [], sharedLorebook: 'Garden' })).rejects.toThrow('Share that lorebook under Context');
            expect(loadWorldInfo).not.toHaveBeenCalled();
            const legacy = await prepareChange({ type: 'lorebook', action: 'edit', book: 'Garden', uid: 0, content: 'Legacy lore.' }, general, { sharedLorebook: 'Garden' });
            await legacy.commit(legacy.after);
            expect(saveWorldInfo).toHaveBeenLastCalledWith('Garden', expect.objectContaining({ entries: expect.objectContaining({ 0: expect.objectContaining({ content: 'Legacy lore.' }) }) }), expect.anything());
        } finally {
            world_names.splice(world_names.indexOf('Harbour'), 2);
        }
    });

    test('General refuses to save to a lorebook removed after review, and keeps saving to the other one', async () => {
        const { world_names } = await import('../public/scripts/world-info.js');
        world_names.push('Harbour');
        try {
            const contextSource = fs.readFileSync(new URL('../public/scripts/scratchpad/context.js', import.meta.url), 'utf8');
            let settings = { include: {}, lorebook: 'Harbour', lorebooks: ['Harbour', 'Garden'] };
            const general = { kind: 'general', key: 'general', avatar: selectedAvatar };
            const runtime = vm.createContext({ app: { source: general, queue: Promise.resolve() }, prepareChange, currentSettings: () => settings,
                sameChat: () => true, requireScope() {}, wireSource: value => value, applyBucket() {}, personaGuard() {}, imageGuard() {},
                t: (parts, ...values) => parts.reduce((text, part, index) => text + part + (values[index] ?? ''), ''),
            });
            vm.runInContext(contextSource.match(/^export function generalLorebooks\([\s\S]*?^}/m)[0].replace(/^export /, ''), runtime);
            for (const name of ['prepareReviewPlan', 'commitReviewPlan']) {
                vm.runInContext(panelSource.match(new RegExp(`^async function ${name}\\([\\s\\S]*?^}`, 'm'))[0], runtime);
            }
            const part = name => ({ index: 0, change: { type: 'lorebook', action: 'edit', book: name, uid: 0, content: `${name} lore.` } });
            const session = { id: 'session' };
            const message = { id: 'message' };
            const harbour = await runtime.prepareReviewPlan(general, session, message, part('Harbour'));
            const garden = await runtime.prepareReviewPlan(general, session, message, part('Garden'));
            settings = { ...settings, lorebook: 'Garden', lorebooks: ['Garden'] };
            await expect(runtime.commitReviewPlan(general, session, part('Harbour'), harbour, harbour.after)).rejects.toThrow('Share that lorebook in Scratchpad');
            expect(saveWorldInfo).not.toHaveBeenCalled();
            await runtime.commitReviewPlan(general, session, part('Garden'), garden, garden.after);
            expect(saveWorldInfo.mock.calls.map(([name, data]) => [name, data.entries[0].content])).toEqual([['Garden', 'Garden lore.']]);
            await expect(runtime.prepareReviewPlan(general, session, message, part('Harbour'))).rejects.toThrow('Share that lorebook under Context');
        } finally {
            world_names.splice(world_names.indexOf('Harbour'), 1);
        }
    });

    test('General permits new-character creation only after review approval', async () => {
        const general = { kind: 'general', key: 'general', avatar: selectedAvatar };
        const plan = await prepareChange({ type: 'character', action: 'create', character: { name: 'New Nova' } }, general);
        expect(globalThis.fetch).not.toHaveBeenCalled();
        globalThis.fetch.mockResolvedValueOnce({ ok: true, text: async () => 'New Nova.png' });
        await expect(plan.commit(plan.after)).resolves.toMatchObject({ committed: true });
    });

    test('General requires its selected card to have been shared and refuses a card swap during review', async () => {
        const general = { kind: 'general', key: 'general', avatar: selectedAvatar };
        const change = { type: 'character', character: 'Nova', field: 'description', value: 'New.' };
        await expect(prepareChange(change, general)).rejects.toThrow('Share the selected');
        await expect(prepareChange({ ...change, character: 'Kit' }, general, { sharedAvatar: selectedAvatar })).rejects.toThrow('selected, shared character');
        const plan = await prepareChange(change, general, { sharedAvatar: selectedAvatar });
        selectedAvatar = 'Other Nova.png';
        await expect(plan.commit(plan.after)).rejects.toThrow('changed');
        expect(globalThis.fetch).toHaveBeenCalledTimes(1);
        selectedAvatar = general.avatar;
        await expect(plan.commit(plan.after)).resolves.toEqual({ receipt: expect.objectContaining({ type: 'character', undoable: true,
            undo: { kind: 'character', avatar: general.avatar, field: 'description', before: '', after: 'New.' } }) });
        expect(JSON.parse(globalThis.fetch.mock.calls[1][1].body).avatar).toBe(general.avatar);
    });
    test('creates the reviewed character only on save, including its note and greetings', async () => {
        const plan = await prepareChange({ type: 'character', action: 'create', character: { name: 'New Nova', description: 'Draft.' },
            characterNote: '[curious;]', alternateGreetings: ['First alternate.', 'Second alternate.'] }, source);
        expect(globalThis.fetch).not.toHaveBeenCalled();
        const edited = JSON.parse(plan.after);
        edited.character.description = 'Reviewed description.';
        globalThis.fetch.mockResolvedValueOnce({ ok: true, text: async () => 'New Nova.png' });
        await expect(plan.commit(JSON.stringify(edited))).resolves.toMatchObject({ committed: true, avatar: 'New Nova.png' });
        const [url, options] = globalThis.fetch.mock.calls[0];
        expect(url).toBe('/api/characters/create');
        expect(options.body.get('ch_name')).toBe('New Nova');
        expect(options.body.get('description')).toBe('Reviewed description.');
        expect(options.body.get('depth_prompt_prompt')).toBe('[curious;]');
        expect(options.body.getAll('alternate_greetings')).toEqual(['First alternate.', 'Second alternate.']);
        expect(options.body.has('avatar')).toBe(false);
        await plan.commit(JSON.stringify(edited));
        expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    });

    test('recovers nested draft fields for review and revalidates conflicts before saving', async () => {
        const plan = await prepareChange({ type: 'character', action: 'create', character: { name: 'New Nova',
            characterNote: '  Keep this note.\n', alternate_greetings: ['  Keep this greeting.\n'] } }, source);
        const edited = JSON.parse(plan.after);
        expect(edited).toEqual({ character: { name: 'New Nova' }, characterNote: '  Keep this note.\n',
            alternateGreetings: ['  Keep this greeting.\n'], avatarPrompt: '' });
        expect(globalThis.fetch).not.toHaveBeenCalled();
        edited.character.characterNote = 'Conflicting note.';
        await expect(plan.commit(JSON.stringify(edited))).rejects.toThrow('Conflicting values');
        expect(globalThis.fetch).not.toHaveBeenCalled();
        delete edited.character.characterNote;
        globalThis.fetch.mockResolvedValueOnce({ ok: true, text: async () => 'New Nova.png' });
        await plan.commit(JSON.stringify(edited));
        const [, options] = globalThis.fetch.mock.calls[0];
        expect(options.body.get('depth_prompt_prompt')).toBe(edited.characterNote);
        expect(options.body.getAll('alternate_greetings')).toEqual(edited.alternateGreetings);
    });

    test('two saves started together on one review create the character once', async () => {
        const plan = await prepareChange({ type: 'character', action: 'create', character: { name: 'New Nova' } }, source);
        globalThis.fetch.mockResolvedValueOnce({ ok: true, text: async () => 'New Nova.png' });
        const [first, second] = await Promise.all([plan.commit(plan.after), plan.commit(plan.after)]);
        expect(second).toBe(first);
        expect(globalThis.fetch.mock.calls.filter(([url]) => url === '/api/characters/create')).toHaveLength(1);
    });

    test('a failed character save can be retried from the same review', async () => {
        const plan = await prepareChange({ type: 'character', action: 'create', character: { name: 'New Nova' } }, source);
        globalThis.fetch.mockResolvedValueOnce({ ok: false, status: 500, text: async () => 'Failed' });
        await expect(plan.commit(plan.after)).rejects.toThrow('Character creation failed');
        globalThis.fetch.mockResolvedValueOnce({ ok: true, text: async () => 'New Nova.png' });
        await expect(plan.commit(plan.after)).resolves.toMatchObject({ committed: true, avatar: 'New Nova.png' });
    });

    test('refuses invalid reviewed character JSON and a source switch before creation', async () => {
        const plan = await prepareChange({ type: 'character', action: 'create', character: { name: 'Nova' } }, source);
        await expect(plan.commit('{')).rejects.toThrow('valid JSON');
        await expect(plan.commit('{"character":{"name":"../Nova"}}')).rejects.toThrow('path separators');
        current = false;
        await expect(plan.commit(plan.after)).rejects.toThrow('changed');
        expect(globalThis.fetch).not.toHaveBeenCalled();
    });

    test('an unavailable avatar provider or failed save leaves the draft unapplied', async () => {
        const image = await prepareChange({ type: 'character', action: 'create', character: { name: 'Nova' }, avatarPrompt: 'A portrait.' }, source);
        await expect(image.commit(image.after)).rejects.toThrow('Quick Image Gen');
        expect(globalThis.fetch).not.toHaveBeenCalled();
        const plain = await prepareChange({ type: 'character', action: 'create', character: { name: 'Nova' } }, source);
        globalThis.fetch.mockResolvedValueOnce({ ok: false, status: 500, text: async () => 'Failed' });
        await expect(plain.commit(plain.after)).rejects.toThrow('Character creation failed');
    });

    test.each([false, true])('appends reviewed greetings after the saved list, empty=%s', async empty => {
        character.data.alternate_greetings = empty ? [] : character.data.alternate_greetings;
        const existing = structuredClone(character.data.alternate_greetings);
        const plan = await prepareChange({ type: 'character', action: 'append', character: 'Nova', field: 'alternate_greetings', value: ['Proposed greeting.'] }, source);
        expect(plan.after).toBe('Proposed greeting.');
        expect(plan.getAfterText('Reviewed greeting.\n\n---\n\nOne more greeting.')).toBe([...existing, 'Reviewed greeting.', 'One more greeting.'].join('\n\n---\n\n'));
        await plan.commit('Reviewed greeting.\n\n---\n\nOne more greeting.');
        const body = JSON.parse(globalThis.fetch.mock.calls[1][1].body);
        expect(body).toEqual({ avatar: 'Nova.png', expected_revision: 'a'.repeat(64), data: { alternate_greetings: [...existing, 'Reviewed greeting.', 'One more greeting.'] } });
        expect(character.data.alternate_greetings).toEqual(existing);
    });

    test('does not save an empty greeting addition after editing the review', async () => {
        const plan = await prepareChange({ type: 'character', action: 'append', character: 'Nova', field: 'alternate_greetings', value: ['Proposed greeting.'] }, source);
        await expect(plan.commit('   ')).rejects.toThrow('no new greetings');
        expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    });

    test('keeps whole-list replacement available for older greeting changes', async () => {
        const plan = await prepareChange({ type: 'character', character: 'Nova', field: 'alternate_greetings', value: ['Replacement.'] }, source);
        await plan.commit(plan.after);
        expect(JSON.parse(globalThis.fetch.mock.calls[1][1].body).data.alternate_greetings).toEqual(['Replacement.']);
    });

    test.each([
        { type: 'lorebook', action: 'delete', book: 'Garden', uid: 0 },
        { type: 'chat', action: 'delete', message: 0 },
    ])('reviews $type deletion as removed text without a placeholder addition', async change => {
        const plan = await prepareChange(change, source);
        expect(plan.before).toContain(change.type === 'chat' ? 'Original message.' : 'Original lore.');
        expect(plan.after).toBe('');
        expect(plan.editable).toBe(false);
    });

    test('keeps a large lorebook entry ID in plain digits in Where and the saved history', async () => {
        book = { entries: { 1234: { uid: 1234, comment: 'Flower', key: ['flower'], content: 'Original lore.' } } };
        const plan = await prepareChange({ type: 'lorebook', action: 'edit', book: 'Garden', uid: 1234, content: 'New lore.' }, source);
        expect(plan.target).toBe('Garden, entry 1234');
        const { receipt } = await plan.commit(plan.after);
        expect(receipt.target.label).toBe('Garden, entry 1234');
    });

    test('an unchanged lorebook header reads the same on both sides under a translated draft vocabulary', async () => {
        translations.set('scoped.scratchpad.lore_draft_title', 'Titel:');
        translations.set('scoped.scratchpad.lore_draft_keys', 'Schlüssel:');
        translations.set('scoped.scratchpad.lore_draft_active', 'Immer aktiv:');
        translations.set('scoped.scratchpad.lore_draft_yes', 'ja');
        translations.set('scoped.scratchpad.lore_draft_no', 'nein');
        const plan = await prepareChange({ type: 'lorebook', action: 'edit', book: 'Garden', uid: 0, content: 'New lore.' }, source);
        const header = text => text.split('\n').slice(0, 3);
        expect(header(plan.before)).toEqual(header(plan.after));
        expect(header(plan.after)).toEqual(['Titel: Flower', 'Schlüssel: flower', 'Immer aktiv: nein']);
        expect(plan.before).toContain('Original lore.');
        expect(plan.after).toContain('New lore.');
    });

    test.each(['add', 'edit', 'delete'])('refuses a lorebook %s after switching chats during the review', async action => {
        const plan = await prepareChange({ type: 'lorebook', action, book: 'Garden', uid: 0, content: 'New lore.' }, source);
        current = false;
        await expect(plan.commit(plan.after)).rejects.toThrow('changed');
        expect(saveWorldInfo).not.toHaveBeenCalled();
    });

    test('does not report a discarded lorebook save as successful', async () => {
        const plan = await prepareChange({ type: 'lorebook', action: 'edit', book: 'Garden', uid: 0, content: 'New lore.' }, source);
        saveWorldInfo.mockResolvedValueOnce(null);
        await expect(plan.commit(plan.after)).rejects.toThrow('not saved');
    });

    test('refuses lore changed after review and saves a fresh review', async () => {
        const change = { type: 'lorebook', action: 'edit', book: 'Garden', uid: 0, content: 'New lore.' };
        const old = await prepareChange(change, source);
        book.entries[0].content = 'Another edit.';
        await expect(old.commit(old.after)).rejects.toThrow('changed');
        expect(saveWorldInfo).not.toHaveBeenCalled();
        const fresh = await prepareChange(change, source);
        await fresh.commit(fresh.after);
        expect(saveWorldInfo.mock.calls[0][1].entries[0].content).toBe('New lore.');
    });

    test.each(['edit', 'insert', 'delete', 'hide', 'unhide'])('does not report a failed message %s as successful', async action => {
        const plan = await prepareChange({ type: 'chat', action, message: 0, after: 0, text: 'New message.' }, source);
        saveChatConditional.mockResolvedValueOnce(false);
        hideChatMessageRange.mockResolvedValueOnce(false);
        await expect(plan.commit(plan.after)).rejects.toThrow('saved');
    });

    test.each(['edit', 'insert', 'delete', 'hide', 'unhide'])('accepts a saved message %s', async action => {
        const plan = await prepareChange({ type: 'chat', action, message: 0, after: 0, text: 'New message.' }, source);
        const { receipt } = await plan.commit(plan.after);
        expect(receipt).toMatchObject({ type: 'chat', action, undoable: true, undo: { chatKey: 'original' } });
    });

    test('does not render or save a message edit into the newly selected chat', async () => {
        const plan = await prepareChange({ type: 'chat', action: 'edit', message: 0, text: 'New message.' }, source);
        emit.mockImplementationOnce(async () => { current = false; });
        await expect(plan.commit(plan.after)).rejects.toThrow('changed');
        expect(updateMessageBlock).not.toHaveBeenCalled();
        expect(saveChatConditional).not.toHaveBeenCalled();
    });

    test('adds a Scratchpad reply as a new shown version of the last story reply and keeps the earlier ones', async () => {
        chat.splice(0, chat.length, { name: 'User', is_user: true, mes: 'Hello.' },
            { name: 'Nova', mes: 'Second version.', is_system: false, swipe_id: 1, swipes: ['First version.', 'Second version.'], swipe_info: [{}, {}], extra: { model: 'story' } });
        const target = replyVersionTarget(source);
        expect(target).toMatchObject({ index: 1, name: 'Nova' });
        expect(saveChatConditional).not.toHaveBeenCalled();
        await addReplyVersion(source, target, 'From Scratchpad.');
        expect(chat[1]).toMatchObject({ mes: 'From Scratchpad.', swipe_id: 2, swipes: ['First version.', 'Second version.', 'From Scratchpad.'], extra: { api: 'manual', model: 'Scratchpad' } });
        expect(chat[1].swipe_info).toHaveLength(3);
        expect(syncMesToSwipe).toHaveBeenCalledWith(1);
        expect(syncMesToSwipe.mock.invocationCallOrder[0]).toBeLessThan(saveChatConditional.mock.invocationCallOrder[0]);
        expect(saveChatConditional).toHaveBeenCalledWith({ throwOnError: true });
        expect(reloadCurrentChat).toHaveBeenCalledTimes(1);
    });
    test('gives a reply without versions its first version list', async () => {
        await addReplyVersion(source, replyVersionTarget(source), 'From Scratchpad.');
        expect(chat[0]).toMatchObject({ mes: 'From Scratchpad.', swipe_id: 1, swipes: ['Original message.', 'From Scratchpad.'] });
    });
    test.each([
        ['outside Roleplay', () => {}, { kind: 'conversation', key: 'original' }, 'Roleplay'],
        ['in an empty chat', () => chat.splice(0, chat.length), source, 'no reply'],
        ['when the last message is the user\'s', () => chat.push({ name: 'User', is_user: true, mes: 'Mine.' }), source, 'yours'],
        ['when the last message is hidden', () => { chat[0].is_system = true; }, source, 'hidden'],
        ['after the chat changed', () => { current = false; }, source, 'chat changed'],
    ])('refuses a reply version %s', (_, arrange, from, message) => {
        arrange();
        expect(() => replyVersionTarget(from)).toThrow(message);
    });
    test.each([
        ['the last reply was edited', () => { chat[0].mes = 'Edited.'; }, 'story changed'],
        ['a new message arrived', () => chat.push({ name: 'Nova', mes: 'Newer.' }), 'story changed'],
        ['another chat was opened', () => { current = false; }, 'story changed'],
        ['a story reply is being written', () => { generating = true; }, 'still being written'],
    ])('adds nothing when %s after the confirmation opened', async (_, arrange, message) => {
        const target = replyVersionTarget(source);
        arrange();
        await expect(addReplyVersion(source, target, 'From Scratchpad.')).rejects.toThrow(message);
        expect(chat.every(item => !item.swipes)).toBe(true);
        expect(saveChatConditional).not.toHaveBeenCalled();
        expect(reloadCurrentChat).not.toHaveBeenCalled();
    });
    test('reports a refused save and does not redraw the chat', async () => {
        saveChatConditional.mockResolvedValue(false);
        await expect(addReplyVersion(source, replyVersionTarget(source), 'From Scratchpad.')).rejects.toThrow('not saved');
        expect(reloadCurrentChat).not.toHaveBeenCalled();
    });

    test('caps reviewed lorebook title and content edits while preserving untouched over-cap live fields', async () => {
        const addPlan = await prepareChange({ type: 'lorebook', action: 'add', book: 'Garden', title: 'Lamp', keys: ['flower'], content: 'Proposed.' }, source);
        const addDraft = `Title: ${'t'.repeat(305)}\nKeys: flower\nAlways active: no\n\n${'c'.repeat(200_005)}`;
        const addResult = await addPlan.commit(addDraft);
        const addedEntry = saveWorldInfo.mock.calls[0][1].entries[1];
        expect(addedEntry.comment).toBe('t'.repeat(300));
        expect(addedEntry.content).toBe('c'.repeat(200_000));
        expect(JSON.parse(addResult.receipt.undo.afterSnapshot)).toMatchObject({
            title: 't'.repeat(300),
            content: 'c'.repeat(200_000),
        });

        const longLiveTitle = 'L'.repeat(310);
        const longLiveContent = 'C'.repeat(200_005);
        book = { entries: { 0: { uid: 0, comment: longLiveTitle, key: ['flower'], content: longLiveContent } } };

        const bodyOnlyPlan = await prepareChange({ type: 'lorebook', action: 'edit', book: 'Garden', uid: 0, content: 'Updated.' }, source);
        await bodyOnlyPlan.commit(bodyOnlyPlan.after);
        expect(saveWorldInfo.mock.calls[1][1].entries[0]).toMatchObject({ comment: longLiveTitle, content: 'Updated.' });

        const titleOnlyPlan = await prepareChange({ type: 'lorebook', action: 'edit', book: 'Garden', uid: 0, title: 'Short title' }, source);
        await titleOnlyPlan.commit(titleOnlyPlan.after);
        expect(saveWorldInfo.mock.calls[2][1].entries[0]).toMatchObject({ comment: 'Short title', content: longLiveContent });

        const bothEditedPlan = await prepareChange({ type: 'lorebook', action: 'edit', book: 'Garden', uid: 0, title: 'Next', content: 'Next.' }, source);
        const editDraft = `Title: ${'n'.repeat(305)}\nKeys: flower\nAlways active: no\n\n${'b'.repeat(200_005)}`;
        const editResult = await bothEditedPlan.commit(editDraft);
        const editedEntry = saveWorldInfo.mock.calls[3][1].entries[0];
        expect(editedEntry.comment).toBe('n'.repeat(300));
        expect(editedEntry.content).toBe('b'.repeat(200_000));
        expect(JSON.parse(editResult.receipt.undo.afterSnapshot)).toMatchObject({
            title: 'n'.repeat(300),
            content: 'b'.repeat(200_000),
        });
    });

    test('caps reviewed character tags, greetings and text fields on save', async () => {
        const expected200Tags = Array.from({ length: 200 }, (_, index) => `tag-${index}`);
        const overTags = Array.from({ length: 205 }, (_, index) => `tag-${index}`).join(', ');
        const tagsPlan = await prepareChange({ type: 'character', character: 'Nova', field: 'tags', value: ['initial'] }, source);
        await tagsPlan.commit(overTags);
        expect(JSON.parse(globalThis.fetch.mock.calls[1][1].body).data.tags).toEqual(expected200Tags);

        const expected200Greetings = Array.from({ length: 200 }, (_, index) => `Greeting ${index}`);
        const overGreetings = Array.from({ length: 205 }, (_, index) => `Greeting ${index}`).join('\n---\n');
        const altPlan = await prepareChange({ type: 'character', character: 'Nova', field: 'alternate_greetings', value: ['One'] }, source);
        await altPlan.commit(overGreetings);
        expect(JSON.parse(globalThis.fetch.mock.calls[3][1].body).data.alternate_greetings).toEqual(expected200Greetings);

        const groupPlan = await prepareChange({ type: 'character', character: 'Nova', field: 'group_only_greetings', value: ['One'] }, source);
        await groupPlan.commit(overGreetings);
        expect(JSON.parse(globalThis.fetch.mock.calls[5][1].body).data.group_only_greetings).toEqual(expected200Greetings);

        const existing = structuredClone(character.data.alternate_greetings);
        const appendPlan = await prepareChange({ type: 'character', action: 'append', character: 'Nova', field: 'alternate_greetings', value: ['One'] }, source);
        expect(appendPlan.getAfterText(overGreetings)).toBe([...existing, ...expected200Greetings].join('\n\n---\n\n'));
        await appendPlan.commit(overGreetings);
        expect(JSON.parse(globalThis.fetch.mock.calls[7][1].body).data.alternate_greetings).toEqual([...existing, ...expected200Greetings]);

        const descPlan = await prepareChange({ type: 'character', character: 'Nova', field: 'description', value: 'Short' }, source);
        const descResult = await descPlan.commit('d'.repeat(200_005));
        const descPatch = JSON.parse(globalThis.fetch.mock.calls[9][1].body);
        expect(descPatch.description).toBe('d'.repeat(200_000));
        expect(descPatch.data.description).toBe('d'.repeat(200_000));
        expect(descResult.receipt.undo.after).toBe('d'.repeat(200_000));
    });

    test('caps reviewed Author\'s Note, Agent, regex, CSS snippet and Roleplay chat commits with matching undo records', async () => {
        const { chat_metadata } = await import('../public/script.js');
        chat_metadata.note_prompt = 'Old note.';
        try {
            const notePlan = await prepareChange({ type: 'authors-note', action: 'replace', value: 'New note.' }, source, { authorsNoteShared: true });
            const noteResult = await notePlan.commit('n'.repeat(200_005));
            expect(chat_metadata.note_prompt).toBe('n'.repeat(200_000));
            expect(noteResult.receipt.undo.after).toBe('n'.repeat(200_000));
        } finally {
            delete chat_metadata.note_prompt;
        }

        agents = [{ id: 'a-1', name: 'Scene Keeper', description: 'Desc', prompt: 'Old', enabled: true }];
        const agentNamePlan = await prepareChange({ type: 'agent', action: 'replace', agent: 'a-1', field: 'name', value: 'Keeper' }, source, { agentsShared: true });
        const agentNameResult = await agentNamePlan.commit(`${' '.repeat(205)}${'a'.repeat(205)}`);
        expect(agents[0].name).toBe('a'.repeat(200));
        expect(agentNameResult.receipt.undo.after).toBe('a'.repeat(200));
        const agentPromptPlan = await prepareChange({ type: 'agent', action: 'replace', agent: 'a-1', field: 'prompt', value: 'New' }, source, { agentsShared: true });
        const agentPromptResult = await agentPromptPlan.commit('p'.repeat(200_005));
        expect(agents[0].prompt).toBe('p'.repeat(200_000));
        expect(agentPromptResult.receipt.undo.after).toBe('p'.repeat(200_000));

        regexScripts = [{ id: 'tidy', scriptName: 'Tidy', findRegex: '/a/g', replaceString: 'b', disabled: false }];
        const regexNamePlan = await prepareChange({ type: 'regex', action: 'replace', script: 'tidy', field: 'scriptName', value: 'Neat' }, source, { regexShared: true });
        const regexNameResult = await regexNamePlan.commit('r'.repeat(205));
        expect(regexScripts[0].scriptName).toBe('r'.repeat(200));
        expect(regexNameResult.receipt.undo.after).toBe('r'.repeat(200));
        const regexReplacePlan = await prepareChange({ type: 'regex', action: 'replace', script: 'tidy', field: 'replaceString', value: 'c' }, source, { regexShared: true });
        const regexReplaceResult = await regexReplacePlan.commit('s'.repeat(200_005));
        expect(regexScripts[0].replaceString).toBe('s'.repeat(200_000));
        expect(regexReplaceResult.receipt.undo.after).toBe('s'.repeat(200_000));

        cssSnippets = [{ id: 'tidy', name: 'Tidy', content: '.a {}', isDisabled: false, modifiedOn: 1 }];
        const cssNamePlan = await prepareChange({ type: 'css-snippet', action: 'replace', snippet: 'tidy', field: 'name', value: 'Neat' }, source, { cssSnippetsShared: true });
        const cssNameResult = await cssNamePlan.commit('c'.repeat(205));
        expect(cssSnippets[0].name).toBe('c'.repeat(200));
        expect(cssNameResult.receipt.undo.after).toBe('c'.repeat(200));
        const cssContentPlan = await prepareChange({ type: 'css-snippet', action: 'replace', snippet: 'tidy', field: 'content', value: '.b {}' }, source, { cssSnippetsShared: true });
        const cssContentResult = await cssContentPlan.commit('x'.repeat(200_005));
        expect(cssSnippets[0].content).toBe('x'.repeat(200_000));
        expect(cssContentResult.receipt.undo.after).toBe('x'.repeat(200_000));

        const insertPlan = await prepareChange({ type: 'chat', action: 'insert', after: 0, text: 'Inserted.' }, source);
        const insertResult = await insertPlan.commit('i'.repeat(200_005));
        expect(chat[1].mes).toBe('i'.repeat(200_000));
        expect(insertResult.receipt.undo.message.mes).toBe('i'.repeat(200_000));

        const editPlan = await prepareChange({ type: 'chat', action: 'edit', message: 0, text: 'Edited.' }, source);
        const editResult = await editPlan.commit('e'.repeat(200_005));
        expect(chat[0].mes).toBe('e'.repeat(200_000));
        expect(editResult.receipt.undo.after).toBe('e'.repeat(200_000));
    });
});

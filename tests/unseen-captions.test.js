import { describe, expect, jest, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

import { formatInterfaceCount, formatLocaleSlots } from '../public/scripts/localization-format.js';
import { createNeconyanFolder, moveNeconyanLorebook, normalizeNeconyanLorebookFolders } from '../public/scripts/neconyan-lorebook-folders.js';
import { localizeString } from '../public/scripts/ui-localization.js';
import { uiText } from '../public/scripts/ui-text.js';

// Captions that used to reach the page in a shape no dictionary could match: two sentences glued into one error, a
// question put together from a type and an action, and a tooltip set again without its translation.

const read = file => readFileSync(new URL(`../public/scripts/${file}`, import.meta.url), 'utf8');

function functionSource(file, name) {
    const match = read(file).match(new RegExp(`^(?:export )?((?:async )?function ${name}\\([\\s\\S]*?^})`, 'm'));
    if (!match) throw new Error(`Missing function ${name} in ${file}`);
    return match[1];
}

/** The page's lookup functions over a small dictionary. An empty dictionary is the English page. */
function page(dictionary = {}) {
    const translate = text => dictionary[text] ?? text;
    return {
        t: (strings, ...values) => formatLocaleSlots(translate(strings.reduce((text, part, index) => `${text}\${${index - 1}}${part}`)), ...values),
        translate,
        getCurrentLocale: () => Object.keys(dictionary).length ? 'de-de' : 'en',
        localizeMessage: value => localizeString(String(value ?? ''), dictionary),
    };
}

const shownErrorSource = read('shown-error.js').match(/^const BROWSER_NETWORK_ERROR[\s\S]*?^}/m)[0].replace('export ', '');
const shown = (error, dictionary) => vm.runInNewContext(`${shownErrorSource}\nshownError`, page(dictionary))(error);

describe('an error made of two sentences', () => {
    const cases = {
        'a lorebook folder change that could not be put back': {
            async raise() {
                const context = vm.createContext({
                    world_info: { neconyanFolders: { folders: [createNeconyanFolder('Places', 'places')], assignments: { Notes: 'places' } } },
                    world_names: ['Notes'], NECONYAN_LOREBOOK_FOLDERS_KEY: 'neconyanFolders', normalizeNeconyanLorebookFolders,
                    saveSettings: async () => false, warnNeconyanFolderSaveFailure() {}, structuredClone, uiText,
                });
                vm.runInContext(`let neconyanLorebookFolderSaveChain = Promise.resolve();
                    ${functionSource('world-info.js', 'getNeconyanLorebookFolders')}
                    ${functionSource('world-info.js', 'updateNeconyanLorebookFolders')}`, context);
                return context.updateNeconyanLorebookFolders(metadata => moveNeconyanLorebook(metadata, 'Notes', ''));
            },
            sentences: ['Lorebook folders could not be saved.', 'The previous folder state could not be saved; retry before reloading.'],
        },
        'an assistant shortcut that could not be put back': {
            async raise() {
                const storage = new Map();
                const context = vm.createContext({
                    accountStorage: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value), removeItem: key => storage.delete(key) },
                    assistantAvatarKey: 'avatar', assistantVariantKey: 'variant', extension_settings: { expressionOverrides: [] },
                    characters: [{ avatar: 'Miso.png' }], getCurrentUserHandle: () => 'one', assertAssistantOpeningCurrent() {},
                    flushCharacterSaveDebounced: async () => {}, getCharacters: async () => {}, saveSettings: async () => false, uiText, Error,
                });
                vm.runInContext(functionSource('welcome-screen.js', 'activateInstalledAssistant'), context);
                return context.activateInstalledAssistant('miso', { avatar: 'Miso.png', spriteFolder: 'miso' }, { account: 'one' });
            },
            sentences: ['The assistant was installed, but its shortcut could not be saved.', 'The previous shortcut could not be saved; retry before reloading.'],
        },
    };

    test.each(Object.keys(cases))('keeps its English and is translated sentence by sentence (%s)', async name => {
        const { raise, sentences } = cases[name];
        const error = await raise().then(() => { throw new Error('Nothing failed.'); }, failure => failure);
        const dictionary = { [sentences[0]]: 'Erster Satz.', [sentences[1]]: 'Zweiter Satz.' };

        expect(error.message).toBe(sentences.join(' '));
        expect([...error.messageParts]).toEqual(sentences);
        expect(shown(error, dictionary)).toBe('Erster Satz. Zweiter Satz.');
        expect(shown(error)).toBe(sentences.join(' '));
    });
});

test('a setup that cannot be put back says where the old one is kept, in two sentences', async () => {
    const context = vm.createContext({
        ...page(), uiText, formatLocaleSlots, structuredClone, storageContext: {}, AGENT_LIBRARY_REQUEST_BODY: '',
        normalizeAgentSetupPreset: preset => preset, normalizeAgent: agent => agent,
        assertStorageContext() {}, areAgentsLoaded: () => true, saveSettings: async () => true, getRequestHeaders: () => ({}),
        // The library can be read before the write, but not again to put the old records back.
        fetch: jest.fn(async () => ({ ok: false })).mockImplementationOnce(async () => ({ ok: true, json: async () => ({ inChatAgents: [] }) })),
        isAgentEnabledForAnyScope: () => false, isSameStoredAgentRecord: () => false,
        saveAgentSetupPreset: async () => ({ id: 'recovery', name: 'Recovery before Scene' }),
        writeAgentSnapshot: async () => { throw new Error('Write failed.'); },
    });
    vm.runInContext(`let agentSaveChain = Promise.resolve(); let agentSetupApplying = false; let globalSettings = {};
        ${functionSource('extensions/in-chat-agents/agent-store.js', 'applyAgentSetupPreset')}`, context);
    const error = await context.applyAgentSetupPreset({ id: 'scene', name: 'Scene', agents: [] }, { updateAgents: () => [{ id: 'a' }] })
        .then(() => { throw new Error('Nothing failed.'); }, failure => failure);
    const note = 'Recovery needs attention. The saved setup “Recovery before Scene” retains the previous configuration.';
    const dictionary = {
        'Write failed.': 'Schreiben fehlgeschlagen.',
        'Recovery needs attention. The saved setup “${0}” retains the previous configuration.': 'Wiederherstellung prüfen. „${0}“ enthält den alten Stand.',
    };

    expect(error.message).toBe(`Write failed. ${note}`);
    expect([...error.messageParts]).toEqual(['Write failed.', note]);
    expect(shown(error, dictionary)).toBe('Schreiben fehlgeschlagen. Wiederherstellung prüfen. „Recovery before Scene“ enthält den alten Stand.');
});

describe('the errors in the Pawthfinder activity log', () => {
    const german = {
        'Error: ${0}': 'Fehler: ${0}',
        'Stage ${0} failed: ${1}': 'Stufe ${0} fehlgeschlagen: ${1}',
        'Last error: ${0}: ${1}': 'Letzter Fehler: ${0}: ${1}',
        'No answer.\nTry again.': 'Keine Antwort.\nVersuche es erneut.',
        'The run stopped.': 'Der Lauf wurde angehalten.',
    };

    function log(error, dictionary) {
        const context = vm.createContext({ ...page(dictionary), formatLocaleSlots, formatInterfaceCount });
        const file = 'extensions/in-chat-agents/pathfinder-settings-ui.js';
        vm.runInContext(['formatTime', 'formatRetrievalHead', 'formatSelectedEntryCount', 'formatRetrievalDetail', 'formatPipelineSummary']
            .map(name => functionSource(file, name)).join('\n'), context);
        return {
            detail: context.formatRetrievalDetail({ mode: 'pipeline', metadata: { error } }),
            summary: context.formatPipelineSummary([{ type: 'pipeline_error', stageName: 'selector', error }]),
        };
    }

    test.each([
        ['a failed stage', 'Stage 2 failed: No answer.\nTry again.', 'Stufe 2 fehlgeschlagen: Keine Antwort.\nVersuche es erneut.'],
        ['another error', 'The run stopped.', 'Der Lauf wurde angehalten.'],
    ])('are translated, and stay as written in English (%s)', (_, error, translated) => {
        expect(log(error, german).detail.endsWith(`\n\n  Fehler: ${translated}`)).toBe(true);
        expect(log(error).detail.endsWith(`\n\n  Error: ${error}`)).toBe(true);
    });

    test('translates the last error of the recent activity', () => {
        expect(log('The run stopped.', german).summary).toContain('\n  Letzter Fehler: selector: Der Lauf wurde angehalten.');
        expect(log('The run stopped.').summary).toContain('\n  Last error: selector: The run stopped.');
    });
});

describe('the question before a lorebook is overwritten', () => {
    const german = {
        'Create lorebook': 'Lorebook erstellen',
        'Import lorebook': 'Lorebook importieren',
        'A lorebook with the same name already exists:': 'Ein Lorebook mit demselben Namen existiert bereits:',
        'Do you want to overwrite it?': 'Möchtest du es überschreiben?',
        'Lorebook not created. A lorebook with the same name already exists:': 'Erstellen abgebrochen. Ein Lorebook mit demselben Namen existiert bereits:',
        'Lorebook not imported. A lorebook with the same name already exists:': 'Import abgebrochen. Ein Lorebook mit demselben Namen existiert bereits:',
        'Overwriting Existing Lorebook:': 'Vorhandenes Lorebook wird überschrieben:',
    };
    const callers = {
        Create: {
            name: 'createNewWorldInfo', run: context => context.createNewWorldInfo('Lore & <b>', { interactive: true }),
            title: 'Create lorebook', cancelled: 'Lorebook not created. A lorebook with the same name already exists:',
        },
        Import: {
            name: 'importWorldInfo', run: context => context.importWorldInfo({ name: 'Lore & <b>.json' }),
            title: 'Import lorebook', cancelled: 'Lorebook not imported. A lorebook with the same name already exists:',
        },
    };

    async function ask(action, dictionary, answer = false) {
        const calls = [];
        const stop = new Error('The question was answered.');
        const context = vm.createContext({
            ...page(dictionary), world_names: ['Lore & <b>'], formatLocaleSlots, uiText, console: { log() {} },
            Popup: { show: { confirm: async (...args) => { calls.push(args); return answer; } } },
            toastr: { warning: (...args) => calls.push(args), info: (...args) => calls.push(args), error() {} },
            equalsIgnoreCaseAndAccents: (a, b) => a === b,
            findMatchingLorebookName: (names, name) => names.find(item => item === name),
            getCanonicalWorldInfoName: async name => name, loadWorldInfo: async () => ({}), getWorldInfoTargetRevision: () => '',
            parseJsonFile: async () => ({ entries: {} }), reviewLorebookRepair: async book => book,
            FormData: class { append() {} set() {} },
            // Everything after the question is another test's business.
            replaceWorldInfoData: async () => { throw stop; }, blockWorldInfoSaves: () => { throw stop; },
        });
        vm.runInContext([
            functionSource('utils.js', 'escapeHtml'), functionSource('utils.js', 'checkOverwriteExistingData'),
            functionSource('world-info.js', callers[action].name),
        ].join('\n'), context);
        await callers[action].run(context).catch(error => { if (error !== stop) throw error; });
        return calls.map(call => call.slice(0, 2));
    }
    const name = 'Lore &amp; &lt;b&gt;';

    test.each(Object.keys(callers))('reads as whole translated sentences (%s)', async action => {
        const title = german[callers[action].title];
        const cancelled = german[callers[action].cancelled];
        const question = [title, `<p>${german['A lorebook with the same name already exists:']}<br />${name}</p>${german['Do you want to overwrite it?']}`];

        expect(await ask(action, german)).toEqual([question, [`${cancelled}<br />${name}`, title]]);
        expect(await ask(action, german, true)).toEqual([question, [`${german['Overwriting Existing Lorebook:']}<br />${name}`, title]]);
    });

    test.each(Object.keys(callers))('says lorebook in English (%s)', async action => {
        const { title, cancelled } = callers[action];
        const question = [title, `<p>A lorebook with the same name already exists:<br />${name}</p>Do you want to overwrite it?`];

        expect(await ask(action)).toEqual([question, [`${cancelled}<br />${name}`, title]]);
        expect(await ask(action, {}, true)).toEqual([question, [`Overwriting Existing Lorebook:<br />${name}`, title]]);
    });
});

describe('the notice before an extension change reloads the page', () => {
    const german = {
        'Enabling extension ${0} and reloading...': 'Erweiterung ${0} wird aktiviert, die Seite lädt neu...',
        'Disabling extension ${0} and reloading...': 'Erweiterung ${0} wird deaktiviert, die Seite lädt neu...',
    };

    async function run(action, enabled, dictionary) {
        const notices = [];
        const changes = [];
        const context = vm.createContext({
            ...page(dictionary), uiText, console: { info() {} }, setTimeout, Event: class {}, SlashCommandClosure: class {},
            $: () => ({ val: () => [{ dispatchEvent() {} }] }),
            isFalseBoolean: () => false, findExtension: () => ({ name: 'Miso', enabled }),
            toastr: { info: text => notices.push(text), success() {}, warning() {} },
            enableExtension: async () => { changes.push('enable'); }, disableExtension: async () => { changes.push('disable'); },
        });
        vm.runInContext(functionSource('extensions-slashcommands.js', 'getExtensionActionCallback'), context);
        await context.getExtensionActionCallback(action)({}, 'Miso');
        return { notices, changes };
    }

    test.each([
        ['enable', false, 'enable', 'Enabling'],
        ['disable', true, 'disable', 'Disabling'],
        ['toggle', true, 'disable', 'Disabling'],
        ['toggle', false, 'enable', 'Enabling'],
    ])('names what happens (%s, extension enabled: %s)', async (action, enabled, change, word) => {
        const english = `${word} extension \${0} and reloading...`;

        expect(await run(action, enabled)).toEqual({ notices: [english.replace('${0}', 'Miso')], changes: [change] });
        expect((await run(action, enabled, german)).notices).toEqual([german[english].replace('${0}', 'Miso')]);
    });
});

describe('the notices of the extension commands are whole sentences', () => {
    const german = {
        'Give the name of the extension to enable.': 'Welche Erweiterung soll an?',
        'Give the name of the extension to disable.': 'Welche Erweiterung soll aus?',
        'Give the name of the extension to toggle.': 'Welche Erweiterung soll wechseln?',
        'Extension ${0} enabled.': '${0} ist jetzt an.',
        'Extension ${0} disabled.': '${0} ist jetzt aus.',
    };

    async function run(action, name, enabled, dictionary = {}) {
        const notices = [];
        const host = page(dictionary);
        // What the page's localiser does with a notice once it is on the page.
        const note = kind => text => notices.push([kind, host.localizeMessage(text)]);
        const context = vm.createContext({
            ...host, uiText, console: { info() {} }, SlashCommandClosure: class {},
            isFalseBoolean: () => true, findExtension: () => ({ name: 'Miso', enabled }),
            toastr: { info: note('info'), success: note('success'), warning: note('warning') },
            enableExtension: async () => {}, disableExtension: async () => {},
        });
        const names = read('extensions-slashcommands.js').match(/^const MISSING_NAME = [\s\S]*?^}\);/m)[0];
        vm.runInContext(`${names}\n${functionSource('extensions-slashcommands.js', 'getExtensionActionCallback')}`, context);
        return { answer: await context.getExtensionActionCallback(action)({ reload: 'false' }, name), notices };
    }

    test.each(['enable', 'disable', 'toggle'])('asks for the missing name (%s)', async action => {
        const english = `Give the name of the extension to ${action}.`;

        expect(await run(action, '', false)).toEqual({ answer: '', notices: [['warning', english]] });
        expect((await run(action, '', false, german)).notices).toEqual([['warning', german[english]]]);
    });

    test.each([
        ['enable', false, 'enabled'],
        ['disable', true, 'disabled'],
        ['toggle', true, 'disabled'],
        ['toggle', false, 'enabled'],
    ])('says what was done (%s, extension enabled before: %s)', async (action, enabled, word) => {
        const english = `Extension \${0} ${word}.`;

        expect(await run(action, 'Miso', enabled)).toEqual({ answer: 'Miso', notices: [['success', english.replace('${0}', 'Miso')]] });
        expect((await run(action, 'Miso', enabled, german)).notices).toEqual([['success', german[english].replace('${0}', 'Miso')]]);
    });
});

test('the play button keeps a translated tooltip when playback starts, pauses and ends', () => {
    const source = read('audio-player.js');
    const method = name => {
        const found = source.match(new RegExp(`^ {4}${name}\\(\\) \\{[\\s\\S]*?^ {4}}`, 'm'))?.[0];
        if (!found) throw new Error(`Missing method ${name}`);
        return found;
    };
    const titles = dictionary => {
        const setAttribute = jest.fn();
        const player = vm.runInNewContext(`({ ${['onAudioPlay', 'onAudioPause', 'onAudioEnded'].map(method).join(', ')} })`, page(dictionary));
        Object.assign(player, { options: {}, elements: { playPauseBtn: { setAttribute, classList: { add() {}, remove() {} } } } });
        player.onAudioPlay();
        player.onAudioPause();
        player.onAudioEnded();
        return setAttribute.mock.calls;
    };

    expect(titles({ Play: 'Abspielen', Pause: 'Pause (de)' })).toEqual([['title', 'Pause (de)'], ['title', 'Abspielen'], ['title', 'Abspielen']]);
    expect(titles()).toEqual([['title', 'Pause'], ['title', 'Play'], ['title', 'Play']]);
});

/* global globalThis */
import { parse } from '@adobe/css-tools';
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, jest, test } from '@jest/globals';
import { applyRegexScriptList } from '../public/scripts/extensions/in-chat-agents/regex-scripts.js';

const EXTENSION = '../public/scripts/extensions/third-party/sillytavern-character-colors';
const MODULE_NAME = 'dialogue-colors';
const SFX_ID = 'dialogue-colors:sound-effects:v1';
const SFX_TRIM_ID = 'dialogue-colors:trim-sound-effect-tags:v1';
const TRIM_IDS = [
    'dialogue-colors:trim-font-tags:v1',
    'dialogue-colors:trim-color-blocks:v1',
    'dialogue-colors:trim-css-effects:v1',
];
const AI_OUTPUT = 2;

const extensionSettings = {};
let serverSettings = {};
let setExtensionPrompt;
let storage;
let state;
let prompts;
let openChatId;
// Imports check that the chat did not change while the file was read, which
// compares these objects by identity.
const openChat = { chat: [], chatMetadata: {} };

function clone(value) {
    return JSON.parse(JSON.stringify(value));
}

function stubElement() {
    return {
        style: {},
        classList: { add() {}, remove() {}, contains: () => false, toggle() {} },
        appendChild() {},
        setAttribute() {},
        addEventListener() {},
        querySelector: () => null,
        querySelectorAll: () => [],
    };
}

function existingUserRecord() {
    return {
        version: 10,
        timestamp: '2026-10-01T00:00:00.000Z',
        writerId: 'test-writer',
        sequence: 1,
        autoSyncEnabled: false,
        settings: { themeMode: 'auto' },
        globalSettings: { themeMode: 'auto' },
        colorData: {},
        presets: {},
        customPalettes: {},
        customPaletteMeta: {},
        customGradientPresets: {},
        ui: {},
    };
}

// Reloading the page reads the saved account settings again.
async function loadPage({ soundEffects = true } = {}) {
    jest.resetModules();
    for (const key of Object.keys(extensionSettings)) delete extensionSettings[key];
    Object.assign(extensionSettings, clone(serverSettings));
    if (!Array.isArray(extensionSettings.regex)) extensionSettings.regex = [];
    setExtensionPrompt = jest.fn();
    await jest.unstable_mockModule(`${EXTENSION}/src/st-api.js`, () => ({
        converter: { makeHtml: value => String(value) },
        power_user: { quote_text_color: '#888888', encode_tags: false, personas: {} },
        escapeHtml: value => String(value),
        escapeRegex: value => String(value),
        extension_settings: extensionSettings,
        getContext: () => ({ ...openChat, characters: [], name1: 'User', name2: 'Alice', chatId: openChatId }),
        eventSource: { on() {}, emit() {} },
        event_types: {},
        setExtensionPrompt: (...args) => setExtensionPrompt(...args),
        saveSettings: async () => {
            serverSettings = clone({ [MODULE_NAME]: extensionSettings[MODULE_NAME], regex: extensionSettings.regex });
            return true;
        },
        saveSettingsDebounced() {},
        saveCharacterDebounced() {},
        getCharacters: () => [],
        extension_prompt_types: { IN_CHAT: 1 },
        extension_prompt_roles: { SYSTEM: 0, USER: 1, ASSISTANT: 2 },
        generateQuietPrompt: async () => '',
        registerMacro() {},
        getRequestHeaders: () => ({}),
        saveMetadata() {},
        saveMetadataDebounced() {},
        promptManager: null,
    }));
    storage = await import(`${EXTENSION}/src/storage.js`);
    state = await import(`${EXTENSION}/src/state.js`);
    prompts = await import(`${EXTENSION}/src/prompts.js`);
    state.settings.enabled = true;
    state.settings.coloringEngine = 'llm';
    state.settings.promptMode = 'inject';
    state.settings.autoPromptMode = false;
    state.settings.soundEffects = soundEffects;
}

async function settleSaves() {
    await jest.advanceTimersByTimeAsync(2000);
}

function regexIds() {
    return extensionSettings.regex.map(rule => rule.id);
}

function findRule(id) {
    return extensionSettings.regex.find(rule => rule.id === id);
}

beforeEach(async () => {
    jest.useFakeTimers();
    serverSettings = {};
    openChatId = undefined;
    globalThis.document = {
        hidden: false,
        body: stubElement(),
        documentElement: stubElement(),
        activeElement: null,
        querySelector: () => null,
        querySelectorAll: () => [],
        getElementById: () => null,
        createElement: stubElement,
        addEventListener() {},
        removeEventListener() {},
    };
    globalThis.getComputedStyle = () => ({ backgroundColor: 'rgb(0, 0, 0)', getPropertyValue: () => '' });
    globalThis.window = {
        innerWidth: 1024,
        innerHeight: 768,
        addEventListener() {},
        matchMedia: () => ({ matches: false, addEventListener() {} }),
    };
    globalThis.requestAnimationFrame = () => 0;
    globalThis.cancelAnimationFrame = () => {};
    globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
    globalThis.toastr = { info() {}, success() {}, warning() {}, error() {} };
    globalThis.fetch = jest.fn(async (_url, options) => {
        const names = JSON.parse(options.body).extensionSettings || [];
        const extension_settings = {};
        for (const name of names) {
            if (Object.hasOwn(serverSettings, name)) extension_settings[name] = clone(serverSettings[name]);
        }
        return { ok: true, status: 200, json: async () => ({ extension_settings }) };
    });
});

describe('Dialogue Colors sound effects setting', () => {
    test('is on by default and backfilled for settings saved before it existed', async () => {
        await loadPage();
        expect(state.TOGGLE_SETTING_DEFAULTS.soundEffects).toBe(true);
        expect(state.PORTABLE_SETTING_KEYS).toContain('soundEffects');

        delete state.settings.soundEffects;
        storage.normalizeToggleSettings();
        expect(state.settings.soundEffects).toBe(true);
    });

    test('has a note under the switch naming, by their visible labels, the modes where it does nothing', () => {
        const ui = readFileSync(new URL(`${EXTENSION}/src/ui.js`, import.meta.url), 'utf8');
        const cell = ui.match(/<div class="dc-stack dc-toggle-with-note">(.*?)<\/div>/)?.[1] ?? '';
        expect(cell).toMatch(/^<label class="checkbox_label"><input type="checkbox" id="dc-sound-effects" aria-describedby="dc-sound-effects-note"[^>]*><span>Sound effects<\/span><\/label><small id="dc-sound-effects-note">[^<]+<\/small>$/);

        const note = cell.match(/<small id="dc-sound-effects-note">([^<]+)<\/small>/)[1];
        expect(note).toBe('Does nothing with \'Use the colorize profile\', or with \'Local (DOM-only)\' unless \'Ask for hidden speaker color blocks\' is on.');
        expect(ui).toContain('<option value="profile">Use the colorize profile</option>');
        expect(ui).toContain('<option value="dom">Local (DOM-only)</option>');
        expect(ui).toContain('<input type="checkbox" id="dc-stealth-colors"><span>Ask for hidden speaker color blocks</span>');

        const english = JSON.parse(readFileSync(new URL('../public/locales/neconyan/en.json', import.meta.url), 'utf8'));
        expect(english[note]).toBe(note);
        expect(Object.keys(english).filter(key => key.includes('Ask for hidden speaker color blocks') && key !== 'Ask for hidden speaker color blocks')).toEqual([note]);
    });
});

describe('Dialogue Colors sound effect rules', () => {
    test('a new account gets both rules beside the trim rules', async () => {
        await loadPage();
        expect(storage.hasInstalledTrimRules()).toBe(false);
        expect(storage.ensureRegexScript()).toBe(true);
        expect(regexIds()).toEqual([...TRIM_IDS, SFX_ID, SFX_TRIM_ID]);
        expect(findRule(SFX_ID)).toMatchObject({
            scriptName: '[Dialogue Colors] Sound Effects',
            disabled: false,
            markdownOnly: true,
            promptOnly: false,
            placement: [AI_OUTPUT],
        });
        expect(findRule(SFX_TRIM_ID)).toMatchObject({
            scriptName: '[Dialogue Colors] Trim Sound Effect Tags (Prompt)',
            disabled: false,
            markdownOnly: false,
            promptOnly: true,
            placement: [AI_OUTPUT],
        });
        expect(storage.hasInstalledTrimRules()).toBe(true);
    });

    test('an existing account that already has the trim rules gets the rules once, and the seed survives a reload', async () => {
        await loadPage();
        storage.ensureRegexScript();
        serverSettings = {
            [MODULE_NAME]: existingUserRecord(),
            regex: clone(extensionSettings.regex.filter(rule => TRIM_IDS.includes(rule.id))),
        };

        await loadPage();
        expect(regexIds()).toEqual(TRIM_IDS);
        expect(storage.hasInstalledTrimRules()).toBe(false);
        expect(storage.ensureRegexScript()).toBe(true);
        expect(regexIds()).toEqual([...TRIM_IDS, SFX_ID, SFX_TRIM_ID]);
        await settleSaves();

        expect(serverSettings.regex.map(rule => rule.id)).toEqual([...TRIM_IDS, SFX_ID, SFX_TRIM_ID]);
        expect(serverSettings[MODULE_NAME].ui.seededRegexRules).toEqual([SFX_ID, SFX_TRIM_ID]);

        await loadPage();
        expect(storage.hasInstalledTrimRules()).toBe(true);
        expect(storage.ensureRegexScript()).toBe(false);
        expect(regexIds()).toEqual([...TRIM_IDS, SFX_ID, SFX_TRIM_ID]);
    });

    test('deleting or switching off a sound effect rule sticks across reloads, while the trim rules still come back', async () => {
        await loadPage();
        storage.ensureRegexScript();
        await settleSaves();

        extensionSettings.regex = extensionSettings.regex.filter(rule => rule.id !== SFX_ID && rule.id !== TRIM_IDS[0]);
        findRule(SFX_TRIM_ID).disabled = true;
        serverSettings.regex = clone(extensionSettings.regex);

        await loadPage();
        expect(storage.hasInstalledTrimRules()).toBe(false);
        storage.ensureRegexScript();
        await settleSaves();
        expect(findRule(TRIM_IDS[0])).toBeTruthy();
        expect(findRule(SFX_ID)).toBeUndefined();
        expect(findRule(SFX_TRIM_ID).disabled).toBe(true);

        await loadPage();
        expect(storage.hasInstalledTrimRules()).toBe(true);
        expect(storage.ensureRegexScript()).toBe(false);
        expect(findRule(SFX_ID)).toBeUndefined();
        expect(findRule(SFX_TRIM_ID).disabled).toBe(true);
    });

    test('keeps edits people make to a sound effect rule', async () => {
        await loadPage();
        storage.ensureRegexScript();
        findRule(SFX_ID).replaceString = '<b>$1</b>';
        storage.ensureRegexScript();
        expect(findRule(SFX_ID).replaceString).toBe('<b>$1</b>');
    });

    test('adds nothing while Sound effects is off', async () => {
        await loadPage({ soundEffects: false });
        storage.ensureRegexScript();
        expect(regexIds()).toEqual(TRIM_IDS);
        expect(storage.hasInstalledTrimRules()).toBe(true);
    });

    test('switching Sound effects back on restores deleted and disabled rules', async () => {
        await loadPage();
        storage.ensureRegexScript();
        findRule(SFX_ID).replaceString = '<b>$1</b>';
        findRule(SFX_ID).disabled = true;
        extensionSettings.regex = extensionSettings.regex.filter(rule => rule.id !== SFX_TRIM_ID);

        expect(storage.restoreSoundEffectRules()).toBe(true);
        expect(findRule(SFX_ID)).toMatchObject({ disabled: false, replaceString: '<b>$1</b>' });
        expect(findRule(SFX_TRIM_ID)).toMatchObject({ disabled: false, promptOnly: true });
        await settleSaves();
        expect(serverSettings.regex.map(rule => rule.id)).toEqual([...TRIM_IDS, SFX_ID, SFX_TRIM_ID]);

        expect(storage.restoreSoundEffectRules()).toBe(false);
    });

    test('leaves a person\'s own rule with the same name alone', async () => {
        serverSettings = { regex: [{ id: 'mine', scriptName: '[Dialogue Colors] Sound Effects', findRegex: '/x/g', replaceString: 'y', placement: [AI_OUTPUT] }] };
        await loadPage();
        storage.ensureRegexScript();
        expect(extensionSettings.regex.filter(rule => rule.scriptName === '[Dialogue Colors] Sound Effects')).toEqual([
            expect.objectContaining({ id: 'mine' }),
        ]);
        expect(findRule(SFX_TRIM_ID)).toBeTruthy();
    });

    test('the three trim rules keep their definitions and still come back when deleted or switched off', async () => {
        const shared = { replaceString: '', trimStrings: [], placement: [AI_OUTPUT], disabled: false, runOnEdit: true, substituteRegex: 0, minDepth: null, maxDepth: null };
        const trimRules = [
            { ...shared, id: TRIM_IDS[0], scriptName: '[Dialogue Colors] Trim Exact Font Tags', findRegex: '/<font(?:\\s+[^<>]*?)?\\s*\\/?>|<\\/font\\s*>/gi', markdownOnly: false, promptOnly: true },
            { ...shared, id: TRIM_IDS[1], scriptName: '[Dialogue Colors] Trim Color Blocks', findRegex: '/\\[COLORS?:[^\\]]*\\]/gi', markdownOnly: true, promptOnly: true },
            { ...shared, id: TRIM_IDS[2], scriptName: '[Dialogue Colors] Trim CSS Effects (Prompt)', findRegex: '/<span[^>]*style=["\'][^"\']*(?:transform|skew|rotate|scale|opacity|filter|text-shadow|translate)[^"\']*["\'][^>]*>(.*?)<\\/span>/gi', replaceString: '$1', markdownOnly: false, promptOnly: true },
        ];

        await loadPage();
        storage.ensureRegexScript();
        expect(TRIM_IDS.map(findRule)).toEqual(trimRules);
        await settleSaves();

        extensionSettings.regex = extensionSettings.regex.filter(rule => rule.id !== TRIM_IDS[1]);
        findRule(TRIM_IDS[0]).disabled = true;
        findRule(TRIM_IDS[2]).replaceString = 'edited';
        serverSettings = { [MODULE_NAME]: extensionSettings[MODULE_NAME], regex: clone(extensionSettings.regex) };

        await loadPage();
        expect(storage.hasInstalledTrimRules()).toBe(false);
        expect(storage.ensureRegexScript()).toBe(true);
        expect(TRIM_IDS.map(findRule)).toEqual(trimRules);
    });

    test('a newer record from another device without the seed does not bring a deleted rule back', async () => {
        await loadPage();
        storage.ensureRegexScript();
        await settleSaves();
        extensionSettings.regex = extensionSettings.regex.filter(rule => rule.id !== SFX_ID);
        serverSettings.regex = clone(extensionSettings.regex);
        await loadPage();

        // A device that loaded before the seed was written still saves its own ui.
        const seededRecord = clone(serverSettings[MODULE_NAME]);
        const otherDevice = { ...seededRecord, writerId: 'other-device', sequence: 1, timestamp: '2030-01-01T00:00:00.000Z', ui: { pinnedCharacters: [] } };
        // The poll takes the server's copy without merging.
        expect(storage.applyAutoSyncRecord(clone(otherDevice), { serverVerified: true })).toBe('apply');
        storage.ensureRegexScript();
        expect(findRule(SFX_ID)).toBeUndefined();
        expect(storage.hasInstalledTrimRules()).toBe(true);
        expect(storage.getAutoSyncRecord(false).ui).toEqual({ pinnedCharacters: [], seededRegexRules: [SFX_ID, SFX_TRIM_ID] });

        expect(storage.mergeIncomingAutoSyncRecord(clone(otherDevice)).ui).toEqual({ pinnedCharacters: [], seededRegexRules: [SFX_ID, SFX_TRIM_ID] });
    });

    test('host settings writes and reloads keep the seed beside the regex list, so a deleted rule stays gone', async () => {
        await loadPage();
        storage.ensureRegexScript();
        await settleSaves();
        // Deleting on the Regex page saves the whole settings object, seed and rules together.
        extensionSettings.regex = extensionSettings.regex.filter(rule => rule.id !== SFX_ID);
        serverSettings = clone({ [MODULE_NAME]: extensionSettings[MODULE_NAME], regex: extensionSettings.regex });

        // Time Machine, Custom CSS, Catelier bindings and the Conversation store rewrite the
        // stored file around their own key, and the page adopts only the new version number.
        serverSettings = { ...clone(serverSettings), power_user: { custom_css: '.x {}' } };
        storage.ensureRegexScript();
        expect(findRule(SFX_ID)).toBeUndefined();

        // A conflict reload, or the host loading settings, swaps in the stored copy wholesale.
        extensionSettings[MODULE_NAME] = clone(serverSettings[MODULE_NAME]);
        extensionSettings.regex = clone(serverSettings.regex);
        expect(storage.hasInstalledTrimRules()).toBe(true);
        expect(storage.ensureRegexScript()).toBe(false);
        expect(findRule(SFX_ID)).toBeUndefined();

        await loadPage();
        expect(storage.hasInstalledTrimRules()).toBe(true);
        expect(storage.ensureRegexScript()).toBe(false);
        expect(findRule(SFX_ID)).toBeUndefined();
        expect(findRule(SFX_TRIM_ID)).toBeDefined();
    });

    test('a failure while adding the sound effect rules still saves the trim rules and ends the setup task', async () => {
        await loadPage();
        storage.ensureRegexScript();
        serverSettings = { [MODULE_NAME]: existingUserRecord(), regex: clone(extensionSettings.regex.filter(rule => rule.id !== TRIM_IDS[0] && TRIM_IDS.includes(rule.id))) };
        await loadPage();
        const error = jest.spyOn(console, 'error').mockImplementation(() => {});
        try {
            // Recording the seed throws, after the font trim rule was put back.
            Object.freeze(storage.getAutoSyncRecord(true).ui);
            expect(storage.ensureRegexScript()).toBe(true);
            expect(error).toHaveBeenCalledWith('[Dialogue Colors] Failed to add the sound effect rules:', expect.any(TypeError));
            await settleSaves();
            expect(serverSettings.regex.map(rule => rule.id)).toEqual(expect.arrayContaining(TRIM_IDS));
            expect(storage.hasInstalledTrimRules()).toBe(true);
        } finally {
            error.mockRestore();
        }
    });

    test('switching Sound effects back on refreshes an open Regex page and the open chat', async () => {
        await loadPage();
        storage.ensureRegexScript();
        const calls = [];
        storage.soundEffectRuleRefresh.load = async () => ({
            core: { reloadCurrentChat: async () => calls.push('reloadCurrentChat') },
            regex: { loadRegexScripts: async () => calls.push('loadRegexScripts') },
        });

        extensionSettings.regex = extensionSettings.regex.filter(rule => rule.id !== SFX_ID);
        openChatId = 'chat-1';
        expect(storage.restoreSoundEffectRulesAndRefresh()).toBe(true);
        await jest.advanceTimersByTimeAsync(0);
        expect(calls).toEqual(['loadRegexScripts', 'reloadCurrentChat']);

        calls.length = 0;
        expect(storage.restoreSoundEffectRulesAndRefresh()).toBe(false);
        findRule(SFX_ID).disabled = true;
        openChatId = undefined;
        expect(storage.restoreSoundEffectRulesAndRefresh()).toBe(true);
        await jest.advanceTimersByTimeAsync(0);
        expect(calls).toEqual(['loadRegexScripts']);
    });

    test('restoring defaults or undoing puts deleted rules back only when Sound effects comes back on', async () => {
        await loadPage();
        storage.ensureRegexScript();
        storage.soundEffectRuleRefresh.load = async () => ({ core: {}, regex: {} });
        const deleteRule = () => { extensionSettings.regex = extensionSettings.regex.filter(rule => rule.id !== SFX_ID); };

        deleteRule();
        storage.restoreAllSettingsToDefaults();
        expect(findRule(SFX_ID)).toBeUndefined();

        state.settings.soundEffects = false;
        storage.restoreAllSettingsToDefaults();
        expect(state.settings.soundEffects).toBe(true);
        expect(findRule(SFX_ID)).toMatchObject({ disabled: false });

        // The undo for Restore all defaults applies a snapshot the same way.
        deleteRule();
        storage.applySettingsSnapshotWithRefresh({ ...storage.buildFullSettingsSnapshot(), soundEffects: false });
        expect(findRule(SFX_ID)).toBeUndefined();
        storage.applySettingsSnapshotWithRefresh({ ...storage.buildFullSettingsSnapshot(), soundEffects: true });
        expect(findRule(SFX_ID)).toMatchObject({ disabled: false });
        deleteRule();
        storage.applySettingsSnapshotWithRefresh({ ...storage.buildFullSettingsSnapshot(), soundEffects: true });
        expect(findRule(SFX_ID)).toBeUndefined();
    });

    test('importing settings puts deleted rules back only when Sound effects comes back on', async () => {
        await loadPage();
        storage.ensureRegexScript();
        storage.soundEffectRuleRefresh.load = async () => ({ core: {}, regex: {} });
        const importSoundEffectsOn = async () => {
            const portable = storage.buildPortableSettingsSnapshot();
            const analysis = await storage.analyzeSettingsImport(JSON.stringify({ version: portable.colorSchemaVersion, settings: { ...portable, soundEffects: true } }));
            expect(analysis).toMatchObject({ ok: true });
            const applying = storage.applySettingsImport(analysis.payload, { mode: 'merge', applyScope: false });
            await settleSaves();
            expect((await applying).ok).toBe(true);
            expect(state.settings.soundEffects).toBe(true);
        };

        extensionSettings.regex = extensionSettings.regex.filter(rule => rule.id !== SFX_ID);
        await importSoundEffectsOn();
        expect(findRule(SFX_ID)).toBeUndefined();

        state.settings.soundEffects = false;
        await importSoundEffectsOn();
        expect(findRule(SFX_ID)).toMatchObject({ disabled: false });
    });
});

describe('Dialogue Colors sound effect prompt', () => {
    test('asks for <sfx> tags in the injected prompt and the local stealth prompt', async () => {
        await loadPage();
        expect(prompts.buildMinimalPromptInstruction()).toContain(`- ${prompts.SOUND_EFFECTS_PROMPT_RULE}`);
        expect(prompts.SOUND_EFFECTS_PROMPT_RULE).toContain('<sfx>');
        expect(prompts.flushPromptInjection()).toContain(prompts.SOUND_EFFECTS_PROMPT_RULE);

        state.settings.coloringEngine = 'dom';
        state.settings.domStealthColors = true;
        expect(prompts.buildDomStealthColorsInstruction()).toContain(prompts.SOUND_EFFECTS_PROMPT_RULE);
    });

    test('turning Sound effects off removes the line', async () => {
        await loadPage();
        state.settings.soundEffects = false;
        expect(prompts.buildMinimalPromptInstruction()).not.toContain('<sfx>');
        expect(prompts.buildMinimalPromptInstruction()).toContain('<font color=');
        expect(prompts.buildDomStealthColorsInstruction()).not.toContain('<sfx>');

        prompts.flushPromptInjection();
        const sent = setExtensionPrompt.mock.calls.at(-1)[1];
        expect(sent).toContain('<font color=');
        expect(sent).not.toContain('<sfx>');
    });

    test('the modes named in the note under the switch send the reply model nothing', async () => {
        await loadPage();
        state.settings.promptMode = 'profile';
        expect(prompts.flushPromptInjection()).toBe('');

        state.settings.promptMode = 'inject';
        state.settings.coloringEngine = 'dom';
        state.settings.domStealthColors = false;
        expect(prompts.flushPromptInjection()).toBe('');
        expect(setExtensionPrompt.mock.calls.at(-1)[1]).toBe('');
    });
});

describe('Dialogue Colors sound effect rendering', () => {
    const reply = 'The door went <sfx>BOOM!</sfx> and then <sfx class="loud">knock-knock</sfx>. "Hi," <font color="#3366cc">she said</font>.';

    async function installedRules() {
        await loadPage();
        storage.ensureRegexScript();
        return extensionSettings.regex;
    }

    test('on screen, each tagged sound becomes a styled span', async () => {
        const shown = applyRegexScriptList(reply, await installedRules(), AI_OUTPUT, { isMarkdown: true });
        expect(shown).toBe('The door went <span class="dc-sfx">BOOM!</span> and then <span class="dc-sfx">knock-knock</span>. "Hi," <font color="#3366cc">she said</font>.');
    });

    test('the copy sent to the AI keeps the word and drops the tag', async () => {
        const sent = applyRegexScriptList(`${reply} Stray </sfx> tag.`, await installedRules(), AI_OUTPUT, { isPrompt: true });
        expect(sent).toBe('The door went BOOM! and then knock-knock. "Hi," she said. Stray  tag.');
    });

    test('the saved message itself is left as written', async () => {
        expect(applyRegexScriptList(reply, await installedRules(), AI_OUTPUT, {})).toBe(reply);
    });

    test('a tag left open across lines is not styled', async () => {
        const text = '<sfx>CRA\nSH</sfx>';
        expect(applyRegexScriptList(text, await installedRules(), AI_OUTPUT, { isMarkdown: true })).toBe(text);
    });

    test('the on-screen rule stays a plain class swap without macros, inline styles or captures beyond $1', async () => {
        await loadPage();
        const replacement = storage.SOUND_EFFECTS_RULE.replaceString;
        expect(replacement).toBe('<span class="dc-sfx">$1</span>');
        expect(replacement).not.toContain('{{');
        expect(replacement).not.toContain('$<');
        expect(replacement).not.toContain('style=');
    });
});

describe('Dialogue Colors sound effect styles', () => {
    const css = readFileSync(new URL(`${EXTENSION}/style.css`, import.meta.url), 'utf8');
    const sheet = parse(css).stylesheet.rules;
    const declarations = rule => Object.fromEntries((rule.declarations || [])
        .filter(item => item.type === 'declaration')
        .map(item => [item.property, item.value]));

    const rulesFor = selector => sheet.filter(rule => rule.type === 'rule' && rule.selectors.includes(selector));
    const popFrames = sheet.find(rule => rule.type === 'keyframes' && rule.name === 'dc-sfx-pop').keyframes
        .filter(frame => frame.type === 'keyframe');
    const ACCENT = /var\(--neco-(?:ginger|ginger-hover|accent-deep)\b/;
    const PAINT = /^(?:color|-webkit-text-fill-color|-webkit-text-stroke(?:-color)?|text-shadow|box-shadow|background(?:-color|-image)?|border(?:-[a-z]+)*|outline(?:-color)?|text-decoration(?:-color)?|filter)$/;

    const POPPING = '.mes[data-dc-sfx-pop] .custom-dc-sfx';

    test('styles the sanitised class, and only a marked fresh reply gets the one-off animation', () => {
        const values = declarations(rulesFor('.custom-dc-sfx')[0]);
        expect(values['font-weight']).toBe('800');
        expect(values.animation).toBeUndefined();
        expect(declarations(rulesFor(POPPING)[0]).animation).toMatch(/^dc-sfx-pop \d+ms ease-out 1$/);

        // Nothing else starts the pop, so a message drawn again stays still.
        const animated = sheet.filter(rule => rule.type === 'rule'
            && rule.selectors.some(selector => selector.includes('dc-sfx'))
            && /dc-sfx-pop/.test(declarations(rule).animation || declarations(rule)['animation-name'] || ''));
        expect(animated.flatMap(rule => rule.selectors)).toEqual([POPPING]);
    });

    test('takes every tint, glow and animation colour from the accent, with no fixed colours', () => {
        const base = declarations(rulesFor('.custom-dc-sfx')[0]);
        expect(base.color).toMatch(/var\(--neco-ginger\b/);
        expect(base['text-shadow']).toMatch(/var\(--neco-ginger\b/);
        expect(base['-webkit-text-fill-color']).toBe('currentColor');

        const light = declarations(rulesFor(':root[data-sb-surface-tone=\'light\'] .custom-dc-sfx')[0]);
        expect(light.color).toMatch(/var\(--neco-accent-deep\b/);

        const peak = popFrames.map(frame => declarations(frame)['text-shadow']).filter(Boolean).join(' ');
        expect(peak).toMatch(/var\(--neco-ginger\b/);
        expect(peak).toMatch(/var\(--neco-ginger-hover\b/);

        const painted = [
            ...sheet.filter(rule => rule.type === 'rule' && rule.selectors.some(selector => selector.includes('dc-sfx'))),
            ...popFrames,
        ].flatMap(rule => (rule.declarations || []).filter(item => item.type === 'declaration'));
        expect(painted.length).toBeGreaterThan(10);
        for (const { value } of painted) {
            expect(value).not.toMatch(/#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch)\(/i);
            // Regex replacements would expand $1, $<name> and macros.
            expect(value).not.toMatch(/\$|\{\{/);
        }
        const tinted = painted.filter(({ property, value }) => PAINT.test(property) && value !== 'currentColor' && value !== 'none');
        expect(tinted.length).toBeGreaterThanOrEqual(4);
        for (const { property, value } of tinted) {
            expect({ property, value }).toEqual({ property, value: expect.stringMatching(ACCENT) });
        }
    });

    test('stops the animation for reduced motion, both the system setting and the app setting', () => {
        const media = sheet.filter(rule => rule.type === 'media' && rule.media.includes('prefers-reduced-motion: reduce'));
        const guarded = media.flatMap(rule => rule.rules)
            .filter(rule => rule.type === 'rule' && rule.selectors.includes(POPPING));
        expect(guarded.map(rule => declarations(rule).animation)).toContain('none');

        const appSetting = sheet.find(rule => rule.type === 'rule' && rule.selectors.includes(`body.reduced-motion ${POPPING}`));
        expect(declarations(appSetting).animation).toBe('none');
    });

    test('holds the animation while the Send lock is held', () => {
        const streaming = sheet.find(rule => rule.type === 'rule' && rule.selectors.includes(`body[data-generating] ${POPPING}`));
        expect(declarations(streaming)['animation-play-state']).toBe('paused');
    });
});

describe('Dialogue Colors sound effect pop marker', () => {
    const ATTRIBUTE = 'data-dc-sfx-pop';

    function fakeMessage(id, { effects = 1, visible = true, running = [], swipe = 0 } = {}) {
        const attributes = new Map([['swipeid', String(swipe)]]);
        const message = {
            id,
            attributes,
            getAttribute: name => attributes.get(name) ?? null,
            hasAttribute: name => attributes.has(name),
            setAttribute: (name, value) => attributes.set(name, value),
            removeAttribute: name => attributes.delete(name),
            querySelector: selector => (selector === '.custom-dc-sfx' && effects ? {} : null),
            getClientRects: () => (visible ? [{}] : []),
            getAnimations: () => running.map(animationName => ({ animationName, playState: 'running' })),
            closest: selector => (selector === `.mes[${ATTRIBUTE}]` && attributes.has(ATTRIBUTE) ? message : null),
        };
        return message;
    }

    function fakeDocument(messages, { reducedClass = false, reducedQuery = false } = {}) {
        return {
            body: { classList: { contains: name => name === 'reduced-motion' && reducedClass } },
            defaultView: { matchMedia: query => ({ matches: query === '(prefers-reduced-motion: reduce)' && reducedQuery }) },
            querySelectorAll: selector => (selector === `#chat .mes[${ATTRIBUTE}]` ? messages.filter(message => message.hasAttribute(ATTRIBUTE)) : []),
            querySelector: selector => messages.find(message => selector === `#chat .mes[mesid="${message.id}"]`) || null,
        };
    }

    const load = () => import(`${EXTENSION}/src/sound-effect-pop.js`);

    test('marks a reply that has just arrived and clears the mark on the one before', async () => {
        const { markFreshSoundEffects } = await load();
        const older = fakeMessage(3);
        const fresh = fakeMessage(4);
        const doc = fakeDocument([older, fresh]);
        expect(markFreshSoundEffects(3, 'normal', doc)).toBe(true);
        expect(older.hasAttribute(ATTRIBUTE)).toBe(true);
        expect(markFreshSoundEffects('4', 'swipe', doc)).toBe(true);
        expect(older.hasAttribute(ATTRIBUTE)).toBe(false);
        expect(fresh.hasAttribute(ATTRIBUTE)).toBe(true);
    });

    test('leaves greetings, reduced motion, hidden chats and replies without sound effects still', async () => {
        const { markFreshSoundEffects } = await load();
        const cases = [
            [fakeDocument([fakeMessage(0)]), 0, 'first_message'],
            [fakeDocument([fakeMessage(1)], { reducedClass: true }), 1, 'normal'],
            [fakeDocument([fakeMessage(1)], { reducedQuery: true }), 1, 'normal'],
            [fakeDocument([fakeMessage(1, { visible: false })]), 1, 'normal'],
            [fakeDocument([fakeMessage(1, { effects: 0 })]), 1, 'normal'],
            [fakeDocument([fakeMessage(1)]), undefined, 'normal'],
        ];
        for (const [doc, id, type] of cases) {
            expect(markFreshSoundEffects(id, type, doc)).toBe(false);
        }
    });

    test('takes the mark off once every pop in the message has played', async () => {
        const { handleSoundEffectPopEnd } = await load();
        const playing = fakeMessage(2, { running: ['dc-sfx-pop'] });
        playing.setAttribute(ATTRIBUTE, '');
        handleSoundEffectPopEnd({ animationName: 'dc-sfx-pop', target: playing });
        expect(playing.hasAttribute(ATTRIBUTE)).toBe(true);

        const done = fakeMessage(2);
        done.setAttribute(ATTRIBUTE, '');
        handleSoundEffectPopEnd({ animationName: 'dc-gradient-drift', target: done });
        expect(done.hasAttribute(ATTRIBUTE)).toBe(true);
        handleSoundEffectPopEnd({ animationName: 'dc-sfx-pop', target: done });
        expect(done.hasAttribute(ATTRIBUTE)).toBe(false);
    });

    test('a timer takes the mark off when the end of the pop is never reported', async () => {
        const { markFreshSoundEffects } = await load();
        const running = ['dc-sfx-pop'];
        const message = fakeMessage(6, { running });
        expect(markFreshSoundEffects(6, 'normal', fakeDocument([message]))).toBe(true);

        // Still popping (or held while the Send lock is on), so the mark stays.
        await jest.advanceTimersByTimeAsync(1000);
        expect(message.hasAttribute(ATTRIBUTE)).toBe(true);

        running.length = 0;
        await jest.advanceTimersByTimeAsync(1000);
        expect(message.hasAttribute(ATTRIBUTE)).toBe(false);
    });

    test('swiping back to an older reply while the new swipe pops stops the pop', async () => {
        const { handleSoundEffectPopStart, markFreshSoundEffects } = await load();
        const message = fakeMessage(5, { swipe: 1 });
        expect(markFreshSoundEffects(5, 'swipe', fakeDocument([message]))).toBe(true);
        expect(message.getAttribute(ATTRIBUTE)).toBe('1');

        // The new swipe itself keeps popping.
        handleSoundEffectPopStart({ animationName: 'dc-sfx-pop', target: message });
        expect(message.hasAttribute(ATTRIBUTE)).toBe(true);

        // The host redraws the same element for the older swipe.
        message.attributes.set('swipeid', '0');
        handleSoundEffectPopStart({ animationName: 'dc-gradient-drift', target: message });
        expect(message.hasAttribute(ATTRIBUTE)).toBe(true);
        handleSoundEffectPopStart({ animationName: 'dc-sfx-pop', target: message });
        expect(message.hasAttribute(ATTRIBUTE)).toBe(false);
    });

    test('is wired to the host event for new replies', () => {
        const main = readFileSync(new URL(`${EXTENSION}/src/main.js`, import.meta.url), 'utf8');
        expect(main).toMatch(/eventSource\.on\(event_types\.CHARACTER_MESSAGE_RENDERED, \(messageId, type\) => markFreshSoundEffects\(messageId, type\)\)/);
        expect(main).toContain('installSoundEffectPopCleanup();');
    });
});

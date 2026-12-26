import { describe, expect, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { sendDelete } from '../public/scripts/litterbox-policy.js';

function extractFunction(source, name) {
    let start = source.indexOf(`function ${name}(`);
    if (start < 0) throw new Error(`Could not find ${name}`);
    if (source.slice(start - 6, start) === 'async ') start -= 6;

    const signatureEnd = source.indexOf(') {', start);
    const bodyStart = source.indexOf('{', signatureEnd);
    let depth = 0;
    let opened = false;
    for (let index = bodyStart; index < source.length; index++) {
        if (source[index] === '{') {
            opened = true;
            depth++;
        } else if (source[index] === '}' && opened && --depth === 0) {
            return source.slice(start, index + 1);
        }
    }

    throw new Error(`Could not finish ${name}`);
}

const worldInfoSource = readFileSync(new URL('../public/scripts/world-info.js', import.meta.url), 'utf8');
const personaSource = readFileSync(new URL('../public/scripts/personas.js', import.meta.url), 'utf8');
const scriptSource = readFileSync(new URL('../public/script.js', import.meta.url), 'utf8');
const cleanupSource = readFileSync(new URL('../public/scripts/lorebook-link-cleanup.js', import.meta.url), 'utf8');
const rewriteSource = readFileSync(new URL('../public/scripts/lorebook-link-rewrite.js', import.meta.url), 'utf8');

describe('Lorebook control actions', () => {
    test('clearing selection disables old entry tools and clears the count', async () => {
        let summaryCleared = false;
        const control = {
            handlers: ['previous book'], disabled: false,
            prop(_, value) { this.disabled = value; return this; },
            off() { this.handlers = []; return this; },
            html() { return this; },
        };
        const context = vm.createContext({
            $: () => control, navigation_option: { none: 0 }, desktopSelectedWorldInfoUid: null,
            getWorldInfoDesktopEditorElements: () => ({ workspace: {}, host: control }),
            isWorldInfoDesktopSplitLayout: () => false, syncWorldInfoDesktopEditorPopout() {},
            clearEntryList() {}, clearWorldInfoDesktopEditor() {}, updateWorldInfoWorkspaceState() {}, setWorldInfoDesktopEditorPopout() {},
            updateWorldInfoResultsSummary: () => { summaryCleared = true; },
            createEntryFolderUI: () => null,
        });
        vm.runInContext(extractFunction(worldInfoSource, 'displayWorldEntries'), context);
        await context.displayWorldEntries(null, null);
        expect(control.handlers).toEqual([]);
        expect(control.disabled).toBe(true);
        expect(summaryCleared).toBe(true);
    });

    test('Expand and Collapse work when their label or icon is clicked', async () => {
        class HTMLElement {
            constructor(id) { this.id = id; }
            closest(selector) { return selector === this.id ? {} : null; }
        }
        const start = scriptSource.lastIndexOf('document.addEventListener(\'click\', function (e) {', scriptSource.indexOf('e.target.closest(\'#OpenAllWIEntries\')'));
        const end = scriptSource.indexOf('\n    });', start);
        const expression = scriptSource.slice(start, end + 6).replace('document.addEventListener(\'click\', ', '');
        const calls = [];
        const drawers = [{ id: 1 }, { id: 2 }];
        const handler = vm.runInNewContext(`(${expression})`, {
            HTMLElement, document: { querySelectorAll: () => drawers }, delay: async () => {},
            toggleDrawer: (drawer, open) => calls.push([drawer.id, open]),
        });
        handler({ target: new HTMLElement('#OpenAllWIEntries') });
        await Promise.resolve();
        handler({ target: new HTMLElement('#CloseAllWIEntries') });
        expect(calls).toEqual([[1, true], [2, true], [1, false], [2, false]]);
    });

    test('enabling a legacy probability saves its default and original-data mirror together', async () => {
        let onInput;
        let checked = false;
        let shownValue;
        const toggle = {
            data: () => 7,
            on: (_, callback) => { onInput = callback; },
            prop: (_, value) => value === undefined ? checked : (checked = value),
        };
        const data = { entries: { 7: { uid: 7, probability: null, useProbability: false } } };
        const mirrors = {};
        let saved;
        const context = vm.createContext({
            $: value => value,
            setWIOriginalDataValue: (_, uid, path, value) => { mirrors[path] = value; },
            saveWorldInfo: async (_, value) => { saved = { data: structuredClone(value), mirrors: { ...mirrors } }; },
        });
        vm.runInContext(extractFunction(worldInfoSource, 'handleProbabilityToggleHelper'), context);
        context.handleProbabilityToggleHelper({
            probabilityToggle: toggle, data, entry: data.entries[7], name: 'Legacy',
            probabilityInput: { val: value => { shownValue = value; } },
            probabilityContainer: { length: 1, show() {}, hide() {} },
        });
        checked = true;
        await onInput.call(toggle);
        expect(shownValue).toBe(100);
        expect(saved.data.entries[7]).toMatchObject({ probability: 100, useProbability: true });
        expect(saved.mirrors).toEqual({ 'extensions.useProbability': true, 'extensions.probability': 100 });
    });
});

describe('Persona lorebook links', () => {
    function personaContext({ saveSettings = async () => true } = {}) {
        const controls = new Map();
        const control = selector => {
            if (!controls.has(selector)) {
                controls.set(selector, {
                    label: '', disabled: false, classes: {},
                    text(value) { this.label = value; return this; },
                    prop(_, value) { this.disabled = value; return this; },
                    attr() { return this; }, trigger() { return this; },
                    toggleClass(name, value) { this.classes[name] = value; return this; }, val: () => '',
                });
            }
            return controls.get(selector);
        };
        const context = vm.createContext({
            $: control, control, world_names: ['Notes'], user_avatar: 'active.png',
            power_user: {
                personas: { 'active.png': 'Active', 'other.png': 'Other', 'similar.png': 'Similar', 'dotted.png': 'Dotted' },
                persona_description_lorebook: 'Notes',
                persona_descriptions: {
                    'active.png': { lorebook: 'Notes' }, 'other.png': { lorebook: 'Notes' },
                    'similar.png': { lorebook: 'Notes 2' }, 'case.png': { lorebook: 'notes' }, 'dotted.png': { lorebook: 'Notes. ' },
                },
            },
            t: (parts, ...values) => parts.reduce((text, part, index) => text + part + (values[index] ?? ''), ''),
            getRequestHeaders: () => ({}), fetch: async () => ({ ok: true, json: async () => ({ ok: true }) }),
            blockWorldInfoSaves: () => () => {}, settleWorldInfoSave: async () => {}, invalidateWorldInfoCache() {},
            worldInfoCommittedEntryInstances: new Map(), worldInfoEditor: null, selected_world_info: [], saveSettingsDebounced() {},
            updateNeconyanLorebookFolders: async () => {},
            eventSource: { emit: async () => {} }, event_types: { WORLDINFO_DELETED: 'deleted' },
            saveSettings, sendDelete,
        });
        context.updateWorldInfoList = async () => { context.world_names.length = 0; };
        vm.runInContext(extractFunction(rewriteSource, 'linkPointsAt'), context);
        vm.runInContext(extractFunction(rewriteSource, 'planPersonaLorebookRewrites'), context);
        vm.runInContext(extractFunction(cleanupSource, 'showPersonaLorebook'), context);
        vm.runInContext(extractFunction(cleanupSource, 'rewritePersonaLinks'), context);
        vm.runInContext(extractFunction(personaSource, 'updatePersonaLorebookActions'), context);
        context.setPersonaDescription = () => context.updatePersonaLorebookActions();
        context.unlinkDeletedWorldInfo = name => context.rewritePersonaLinks(name, null);
        vm.runInContext(extractFunction(worldInfoSource, 'deleteWorldInfo'), context);
        return context;
    }

    const lorebooks = context => Object.fromEntries(Object.entries(context.power_user.persona_descriptions).map(([avatar, item]) => [avatar, item.lorebook]));

    test('deleting a linked book clears it from every persona and missing links cannot be opened', async () => {
        const context = personaContext();
        const { control } = context;
        context.world_names = undefined;
        context.updatePersonaLorebookActions();
        expect(control('#persona_lore_status').label).toBe('Loading lorebooks...');
        expect(control('#persona_lore_open_button').disabled).toBe(true);
        expect(control('#persona_lore_choose_button').disabled).toBe(true);
        context.world_names = ['Notes'];
        context.updatePersonaLorebookActions();
        expect(control('#persona_lore_open_button').disabled).toBe(false);
        expect(control('#persona_lore_choose_button').disabled).toBe(false);
        await context.deleteWorldInfo('Notes');
        expect(control('#persona_lore_status').label).toBe('None');
        expect(control('#persona_lore_open_button').disabled).toBe(true);
        expect(control('#persona_lore_button').classes.world_set).toBe(false);
        expect(context.power_user.persona_description_lorebook).toBe('');
        expect(lorebooks(context)).toEqual({ 'active.png': '', 'other.png': '', 'similar.png': 'Notes 2', 'case.png': 'notes', 'dotted.png': '' });
        context.user_avatar = 'other.png';
        context.updatePersonaLorebookActions();
        expect(control('#persona_lore_status').label).toBe('None');
        context.user_avatar = 'similar.png';
        context.updatePersonaLorebookActions();
        expect(control('#persona_lore_status').label).toBe('Missing: Notes 2');
    });

    test('renaming a linked book moves every persona link and saves before the controls change', async () => {
        const order = [];
        const context = personaContext({ saveSettings: async (_, options) => { order.push(['save', options, context.power_user.persona_description_lorebook]); return true; } });
        context.world_names = ['Renamed', 'Notes 2', 'notes'];
        const update = context.updatePersonaLorebookActions;
        context.updatePersonaLorebookActions = () => { order.push(['refresh']); update(); };
        await expect(context.rewritePersonaLinks('Notes', 'Renamed')).resolves.toBe(3);
        expect(order[0]).toEqual(['save', { returnResult: true }, 'Renamed']);
        expect(order.slice(1).every(([kind]) => kind === 'refresh')).toBe(true);
        expect(lorebooks(context)).toEqual({ 'active.png': 'Renamed', 'other.png': 'Renamed', 'similar.png': 'Notes 2', 'case.png': 'notes', 'dotted.png': 'Renamed' });
        expect(context.control('#persona_lore_status').label).toBe('Renamed');
        expect(context.control('#persona_lore_button').classes.world_set).toBe(true);
        context.user_avatar = 'other.png';
        context.updatePersonaLorebookActions();
        expect(context.control('#persona_lore_status').label).toBe('Renamed');
        await expect(context.rewritePersonaLinks('Notes', 'Again')).resolves.toBe(0);
    });

    test('a failed settings save puts every persona link back and keeps the controls on the old book', async () => {
        const context = personaContext({ saveSettings: async () => false });
        const before = lorebooks(context);
        await expect(context.rewritePersonaLinks('Notes', null)).rejects.toThrow('Settings could not be saved.');
        expect(lorebooks(context)).toEqual(before);
        expect(context.power_user.persona_description_lorebook).toBe('Notes');
        expect(context.control('#persona_lore_status').label).toBe('Notes');
        expect(context.control('#persona_lore_button').classes.world_set).toBe(true);

        const thrown = personaContext({ saveSettings: async () => { throw new Error('offline'); } });
        await expect(thrown.rewritePersonaLinks('Notes', 'Renamed')).rejects.toThrow('offline');
        expect(lorebooks(thrown)).toEqual(before);
        expect(thrown.power_user.persona_description_lorebook).toBe('Notes');
    });

    test('a rollback keeps a persona link the user changed while the save was running', async () => {
        let release;
        const context = personaContext({ saveSettings: () => new Promise(resolve => { release = resolve; }) });
        const pending = context.rewritePersonaLinks('Notes', 'Renamed');
        context.power_user.persona_descriptions['other.png'].lorebook = 'Chosen';
        release(false);
        await expect(pending).rejects.toThrow('Settings could not be saved.');
        expect(lorebooks(context)).toMatchObject({ 'active.png': 'Notes', 'other.png': 'Chosen', 'dotted.png': 'Notes. ' });
    });
});

describe('Notebook links in the link-cleanup report', () => {
    const context = vm.createContext({
        t: (strings, ...values) => strings.reduce((text, part, index) => text + part + (index < values.length ? values[index] : ''), ''),
    });
    vm.runInContext(extractFunction(cleanupSource, 'skippedReason'), context);
    vm.runInContext(extractFunction(cleanupSource, 'notebookResults'), context);

    test('a damaged part names only that part, and a whole notebook says it was left as it is', () => {
        const result = context.notebookResults({
            links: 5,
            skipped: [
                { notebookId: 'a', name: 'Notebook', part: 'associations', code: 'NOTEBOOK_CONTROL_DAMAGED' },
                { notebookId: 'a', name: 'Notebook', part: 'bindings', code: 'NOTEBOOK_SCHEMA_UNSUPPORTED' },
                { notebookId: 'b', name: 'Second', part: 'policies', code: 'NOTEBOOK_CONTROL_DAMAGED' },
                { notebookId: 'c', name: null, part: 'notebook', code: 'NOTEBOOK_CONTROL_DAMAGED' },
                { notebookId: 'd', name: 'Fourth', part: 'notebook', code: 'NOTEBOOK_SCHEMA_UNSUPPORTED' },
                { notebookId: 'd', name: 'Fourth', part: 'notebook', code: 'NOTEBOOK_SCHEMA_UNSUPPORTED' },
            ],
        });
        expect(result.moved).toBe(5);
        expect(JSON.parse(JSON.stringify(result.failed))).toEqual([
            { label: 'Notebook \'Notebook\'', reason: 'Its related lorebooks and entries could not be updated, so they were left as they are. Everything else in it was updated.', notebook: true },
            { label: 'Notebook \'Notebook\'', reason: 'Its lore links could not be updated, so they were left as they are. Everything else in it was updated.', notebook: true },
            { label: 'Notebook \'Second\'', reason: 'Its context settings could not be updated, so they were left as they are. Everything else in it was updated.', notebook: true },
            { label: 'Notebook \'c\'', reason: 'It could not be read, so it was left as it is.', notebook: true },
            { label: 'Notebook \'Fourth\'', reason: 'It was saved by a newer version of Neconyan, so it was left as it is.', notebook: true },
        ]);
    });

    test('a warning with only Notebook parts leaves out the advice about the missing-lorebook notice', () => {
        const shown = [];
        const reporter = vm.createContext({
            t: context.t,
            i18n: { localizeMessage: text => text },
            escapeHtml: text => String(text),
            toastr: { error: (body, title) => shown.push({ body, title }) },
        });
        vm.runInContext(extractFunction(cleanupSource, 'reportFailures'), reporter);
        const notebookOnly = { label: 'Notebook \'A\'', reason: 'Why.', notebook: true };
        reporter.reportFailures('Old', 'New', [notebookOnly]);
        reporter.reportFailures('Old', null, [notebookOnly, { label: 'this chat', reason: 'Why.' }]);
        expect(shown.map(item => item.title)).toEqual(['Lorebook links not fully updated', 'Lorebook links not fully updated']);
        expect(shown[0].body).not.toContain('missing-lorebook notice');
        expect(shown[0].body).toContain('<li data-i18n-ignore>Notebook \'A\': Why.</li>');
        expect(shown[1].body).toContain('missing-lorebook notice');
    });

    test('no report adds nothing', () => {
        expect(JSON.parse(JSON.stringify(context.notebookResults(null)))).toEqual({ moved: 0, failed: [] });
    });
});

describe('Lorebook workspace state', () => {
    const stateSource = extractFunction(worldInfoSource, 'getWorldInfoWorkspaceState');
    const context = vm.createContext({});
    vm.runInContext(stateSource, context);

    test('returns a distinct state for each empty or filtered workspace', () => {
        expect(context.getWorldInfoWorkspaceState({ libraryCount: 0 }).kind).toBe('library-empty');
        expect(context.getWorldInfoWorkspaceState({ libraryCount: 2 }).kind).toBe('no-selection');
        expect(context.getWorldInfoWorkspaceState({ libraryCount: 2, selectedName: 'Notes', totalEntries: 0 }).kind).toBe('book-empty');
        expect(context.getWorldInfoWorkspaceState({ libraryCount: 2, selectedName: 'Notes', totalEntries: 2, filteredEntries: 0 }).kind).toBe('filtered-empty');
        expect(context.getWorldInfoWorkspaceState({ libraryCount: 2, selectedName: 'Notes', totalEntries: 2, filteredEntries: 1 }).kind).toBe('entries');
    });
});

describe('Embedded Persona panel visibility', () => {
    test('recognises the managed panel and keeps the old drawer fallback', () => {
        class HTMLElement {}
        const embedded = new HTMLElement();
        embedded.hidden = false;
        embedded.getClientRects = () => [{}];
        const legacy = new HTMLElement();
        legacy.classList = { contains: () => false };
        legacy.getClientRects = () => [{}];
        const context = vm.createContext({
            HTMLElement,
            document: {
                querySelector: selector => selector.includes('#right-nav-panel') ? embedded : null,
                getElementById: () => legacy,
            },
        });
        vm.runInContext(extractFunction(personaSource, 'isPersonaPanelOpen'), context);
        expect(context.isPersonaPanelOpen()).toBe(true);

        embedded.hidden = true;
        expect(context.isPersonaPanelOpen()).toBe(false);

        context.document.querySelector = () => null;
        legacy.classList = { contains: className => className === 'openDrawer' };
        expect(context.isPersonaPanelOpen()).toBe(true);
    });
});

describe('restoring a lorebook that was switched on for all chats', () => {
    test.each([
        ['after a reload', ['Other'], { global: true }, ['Other', 'Lore']],
        ['again after a failed save', ['Other', 'Lore'], { global: true }, ['Other', 'Lore']],
        ['that was off', ['Other'], {}, ['Other']],
    ])('%s, the settings to save match the live list', async (_name, live, links, expected) => {
        const context = vm.createContext({
            // Separate arrays, as they are after a reload.
            selected_world_info: [...live], world_info: { globalSelect: ['Other'] },
            importModule: async () => ({}), t: parts => parts.join(''), translate: value => value,
            runLorebookLinkSteps: async () => ({ moved: 0, failed: [] }),
        });
        vm.runInContext(extractFunction(cleanupSource, 'restoreLorebookLinks').replaceAll('await import(', 'await importModule('), context);
        await context.restoreLorebookLinks('Lore', links);
        expect(context.selected_world_info).toEqual(expected);
        expect(context.world_info.globalSelect).toEqual(expected);
    });

    test('keeps a selection the person changes while links are being restored', async () => {
        const context = vm.createContext({
            selected_world_info: ['Other'], world_info: { globalSelect: ['Other'] },
            importModule: async () => ({}), t: parts => parts.join(''), translate: value => value,
            // The selector replaces the whole list when the person changes it.
            runLorebookLinkSteps: async () => {
                context.selected_world_info = ['Other', 'Third'];
                return { moved: 0, failed: [] };
            },
        });
        vm.runInContext(extractFunction(cleanupSource, 'restoreLorebookLinks').replaceAll('await import(', 'await importModule('), context);
        await context.restoreLorebookLinks('Lore', { global: true });
        expect(context.selected_world_info).toEqual(['Other', 'Third', 'Lore']);
        expect(context.world_info.globalSelect).toEqual(['Other', 'Third', 'Lore']);
    });
});

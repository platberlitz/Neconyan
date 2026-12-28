/* eslint-disable playwright/no-standalone-expect -- These are parameterised Jest tests. */
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import lodash from 'lodash';

import { event_types } from '../public/scripts/events.js';
import { sendDelete } from '../public/scripts/litterbox-policy.js';
import { StructuredCloneMap } from '../public/scripts/util/StructuredCloneMap.js';
import { escapeCharacterBookRegex, getFreeCharacterBookEntryId, normalizeCharacterBookPosition, serializeWorldInfoEntry } from '../public/scripts/world-info-character-book.js';
import { convertCharacterBookEntry } from '../public/scripts/world-info-character-book-entry.js';
import { NECONYAN_LOREBOOK_FOLDERS_KEY, normalizeNeconyanLorebookFolders, renameNeconyanLorebookAssignment, unfileNeconyanLorebook } from '../public/scripts/neconyan-lorebook-folders.js';
import { sendCompanionResultToLorebook } from '../public/scripts/extensions/in-chat-agents/companion/lorebook-sender.js';
import { planLorebookRepair, repairChangeText, repairDefectText } from '../public/scripts/neconyan-lorebook-repair.js';
import { formatLocaleSlots } from '../public/scripts/localization-format.js';
import { uiText } from '../public/scripts/ui-text.js';
import { planWorldInfoVectorization } from '../public/scripts/world-info-vectorize.js';
import { bindVectorEnabledSettingsStore, getPersistableVectorSettings, getVectorEnabledState, normalizeVectorEnabledOptions } from '../public/scripts/extensions/vectors/settings-utils.js';

const source = readFileSync(new URL('../public/scripts/world-info.js', import.meta.url), 'utf8');
const utilsSource = readFileSync(new URL('../public/scripts/utils.js', import.meta.url), 'utf8');
const vectorsSource = readFileSync(new URL('../public/scripts/extensions/vectors/index.js', import.meta.url), 'utf8');

function functionSource(name, text = source) {
    const match = text.match(new RegExp(`^(?:export )?((?:async )?function ${name}\\([\\s\\S]*?^})`, 'm'));
    if (!match) throw new Error(`Missing function ${name}`);
    return match[1];
}

function deferred() {
    let resolve;
    let reject;
    const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
    return { promise, resolve, reject };
}

function book() {
    return {
        entries: {
            0: { uid: 0, content: 'Original', depth: 4, extensions: { foreign: 'entry metadata' } },
            1: { uid: 1, content: 'Delete this' },
            2: { uid: 2, content: 'Update this' },
        },
        extensions: { foreign: { retained: true } },
    };
}

function createDomElement(tag) {
    let text = '';
    return {
        tagName: tag.toUpperCase(), children: [], className: '',
        append(...children) {
            children.forEach(child => { child.parentElement = this; this.children.push(child); });
        },
        get textContent() { return text + this.children.map(child => child.textContent).join(''); },
        set textContent(value) { text = String(value); this.children = []; },
    };
}

function domElements(root, tag) {
    return [root, ...root.children.flatMap(child => domElements(child, tag))].filter(element => element.tagName === tag.toUpperCase());
}

function createHost(initialBook = book()) {
    const books = new Map([['Lore', structuredClone(initialBook)]]);
    const holds = new Map();
    const renders = [];
    const elements = new Map();
    let editorData;
    class HostPopup {
        static instances = [];
        static show = { input: jest.fn(async () => 'Renamed') };
        static onShow = jest.fn(async () => 1);
        constructor(content, type, input, options) {
            Object.assign(this, { content, type, input, options });
            HostPopup.instances.push(this);
        }
        show() { return HostPopup.onShow(this); }
    }
    const context = vm.createContext({
        lodash, structuredClone, Map, WeakMap, Set, TextEncoder, FormData, console,
        escapeHtml: value => String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'),
        callGenericPopup: jest.fn(async () => {}), POPUP_TYPE: { TEXT: 1, CONFIRM: 2 },
        escapeCharacterBookRegex, getFreeCharacterBookEntryId, normalizeCharacterBookPosition, serializeWorldInfoEntry, convertCharacterBookEntry,
        NECONYAN_LOREBOOK_FOLDERS_KEY, normalizeNeconyanLorebookFolders, renameNeconyanLorebookAssignment, unfileNeconyanLorebook,
        planLorebookRepair, repairChangeText, repairDefectText, planWorldInfoVectorization,
        setTimeout, clearTimeout, event_types,
        worldInfoCache: new StructuredCloneMap({ cloneOnGet: true, cloneOnSet: false }),
        worldInfoEditorLoadId: 0,
        world_names: ['Lore'], selected_world_info: [], world_info: {},
        power_user: {}, chat_metadata: {}, characters: [],
        debounce_timeout: { relaxed: 1000 }, MAX_WORLD_INFO_NAME_BYTES: 234,
        navigation_option: { none: -2000, previous: -1000 }, desktopSelectedWorldInfoUid: null,
        extension_settings: {}, updateEditor: jest.fn(async () => {}), POPUP_RESULT: { AFFIRMATIVE: 1 },
        newWorldInfoEntryTemplate: { content: '', depth: 4 },
        world_info_position: { before: 0, after: 1 }, world_info_logic: { AND_ANY: 0 },
        extension_prompt_roles: { SYSTEM: 0 }, DEFAULT_DEPTH: 4, DEFAULT_WEIGHT: 100,
        getRequestHeaders: () => ({}), getSanitizedFilename: async name => name.replace(/[/?]/g, ''),
        equalsIgnoreCaseAndAccents: (a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }) === 0,
        findMatchingLorebookName: (names, name) => names.find(item => item === name),
        checkOverwriteExistingData: async () => true,
        parseJsonFile: async file => JSON.parse(await file.text()),
        t: (strings, ...values) => String.raw({ raw: strings }, ...values),
        translate: text => text, shownError: error => String(error?.message ?? error), uiText, formatLocaleSlots,
        toastr: { error: jest.fn(), success: jest.fn(), warning: jest.fn(), info: jest.fn() },
        Popup: HostPopup,
        sendDelete, saveSettingsDebounced: jest.fn(), updateWorldInfoLinks: jest.fn(async () => {}), unlinkDeletedWorldInfo: jest.fn(async () => {}), syncOpenCardLorebookField: jest.fn(),
        saveSettings: jest.fn(async () => true),
        clearWorldInfoDesktopEditor: jest.fn(),
        document: { activeElement: null, createElement: createDomElement },
        eventSource: { emit: jest.fn(async () => {}) },
        displayWorldEntries: jest.fn(async (_name, data) => { editorData = data; }),
    });
    context.$ = value => {
        if (typeof value !== 'string') return value;
        if (!elements.has(value)) {
            const element = {
                value: value === '#world_editor_select' ? '0' : '',
                val(next) { if (arguments.length) { this.value = String(next); return this; } return this.value; },
                find() { return this; },
                prop() { return this; },
                trigger() {
                    if (value === '#world_editor_select') renders.push(context.showWorldEditor(context.world_names[Number(this.value)]));
                    return this;
                },
            };
            elements.set(value, element);
        }
        return elements.get(value);
    };
    context.updateWorldInfoList = jest.fn(async () => { context.world_names = [...books.keys()]; });
    context.fetch = jest.fn(async (url, options) => {
        const body = options.body instanceof FormData ? options.body : JSON.parse(options.body);
        const held = holds.get(url)?.shift();
        const readData = url === '/api/worldinfo/get' ? structuredClone(books.get(body.name)) : undefined;
        if (held) {
            held.started.resolve();
            const status = await held.result.promise;
            if (status !== 200) return { ok: false, status, statusText: 'Rejected' };
        }
        let result;
        switch (url) {
            case '/api/worldinfo/get':
                return { ok: Boolean(readData), json: async () => readData, headers: { get: () => readData ? JSON.stringify(readData) : null } };
            case '/api/worldinfo/edit': {
                const name = body.name.replace(/[/?]/g, '');
                if (body.revision !== undefined && body.revision !== (books.has(name) ? JSON.stringify(books.get(name)) : null)) return { ok: false, status: 409 };
                books.set(name, structuredClone(body.data));
                result = { ok: true, name, revision: JSON.stringify(body.data) };
                break;
            }
            case '/api/worldinfo/rename':
                books.delete(body.oldName);
                books.set(body.newName, structuredClone(body.data));
                result = { ok: true, name: body.newName, revision: JSON.stringify(body.data), notebooks: { links: 1, notebooks: ['nb'], skipped: [] } };
                break;
            case '/api/worldinfo/delete':
                books.delete(body.name);
                result = { ok: true, notebooks: { links: 2, notebooks: ['nb'], skipped: [] } };
                break;
            case '/api/worldinfo/import': {
                const name = String(body.get('name'));
                books.set(name, JSON.parse(String(body.get('convertedData') ?? await body.get('avatar').text())));
                result = { name, revision: JSON.stringify(books.get(name)) };
                break;
            }
            default: throw new Error(`Unexpected request ${url}`);
        }
        return { ok: true, json: async () => result };
    });
    vm.runInContext(source.slice(source.indexOf('const pendingWorldInfoSaves'), source.indexOf('const saveSettingsDebounced')), context);
    const functions = [
        'reloadEditor', 'showWorldEditor', 'hideWorldEditor', 'loadWorldInfo', 'loadWorldInfoCopy',
        'cloneWorldInfoData', 'getWorldInfoCachedData', 'mergeWorldInfoData', 'mergeWorldInfoChanges', 'trackWorldInfoEntryRender', 'invalidateWorldInfoCache', '_save', 'cancelPendingWorldInfoSave',
        'getWorldInfoLoadedRevision', 'worldInfoRevisionError', 'getWorldInfoTargetRevision', 'advanceWorldInfoLocalRevision', 'recordWorldInfoLocalRevision',
        'settleWorldInfoSave', 'blockWorldInfoSaves', 'getCanonicalWorldInfoName', 'saveWorldInfo',
        'replaceWorldInfoData', 'renameWorldInfo', 'deleteWorldInfo', 'reviewLorebookRepair', 'importWorldInfo', 'importWorldInfoFiles', 'importWorldInfoBatch',
        'getNeconyanLorebookFolders', 'updateNeconyanLorebookFolders', 'warnNeconyanFolderSaveFailure',
        'getWIOriginalDataIndex', 'setWIOriginalDataValue', 'deleteWIOriginalDataValue', 'syncWIOriginalDataEntry', 'duplicateWorldInfoEntry',
        'getFreeWorldEntryUid', 'createWorldInfoEntry', 'appendWIOriginalDataEntry', 'handleNumberInputHelper',
        'convertCharacterBook', 'parseRegexFromString', 'vectorizeWorldInfoEntries',
    ];
    vm.runInContext(functions.map(name => functionSource(name)).join('\n') + '\n' + functionSource('setValueByPath', utilsSource), context);
    return {
        context, books,
        get editorData() { return editorData; },
        async render() { await Promise.all(renders.splice(0)); },
        hold(url = '/api/worldinfo/edit') {
            const held = { started: deferred(), result: deferred() };
            if (!holds.has(url)) holds.set(url, []);
            holds.get(url).push(held);
            return held;
        },
        nativeDepthInput() {
            const handlers = new Map();
            const metadata = new Map();
            const input = {
                value: '',
                data(key, value) { if (arguments.length > 1) { metadata.set(key, value); return this; } return metadata.get(key); },
                val(value) { if (arguments.length) { this.value = value; return this; } return this.value; },
                on(event, handler) { handlers.set(event, handler); return this; },
                off(event) { handlers.delete(event); return this; },
                one(event, handler) { handlers.set(event, handler); return this; },
                matches: () => true, closest: () => true,
                async edit(value) { this.value = value; await handlers.get('input').call(this); },
                blur() {
                    context.document.activeElement = null;
                    handlers.get('blur.worldInfoReload')?.();
                },
            };
            context.handleNumberInputHelper({ inputElem: input, entry: editorData.entries[0], entryKey: 'depth', data: editorData, name: 'Lore', min: 0, max: 100 });
            context.document.activeElement = input;
            return input;
        },
    };
}

afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
});

describe('shared World Info saves', () => {
    test('ordinary saves reject another tab changing a loaded book', async () => {
        const { context, books } = createHost();
        const original = await context.loadWorldInfo('Lore');
        original.entries[0].content = 'Unsaved local draft';
        books.get('Lore').entries[0].content = 'Newer linked note publication';
        await expect(context.saveWorldInfo('Lore', original, true)).rejects.toMatchObject({ status: 409,
            message: 'This lorebook has changed since you opened it. Nothing was overwritten; copy your draft, then reload before saving again.' });
        expect(books.get('Lore').entries[0].content).toBe('Newer linked note publication');
    });

    test('refreshing the known revision cannot make an older draft safe to save', async () => {
        const { context, books } = createHost();
        const original = await context.loadWorldInfo('Lore');
        original.entries[0].content = 'Unsaved local draft';
        books.get('Lore').entries[0].content = 'Another tab saved this';
        context.invalidateWorldInfoCache('Lore');
        const latest = await context.loadWorldInfo('Lore');
        expect(latest.entries[0].content).toBe('Another tab saved this');
        await expect(context.saveWorldInfo('Lore', original, true, { conditional: true })).rejects.toMatchObject({ status: 409 });
        expect(books.get('Lore').entries[0].content).toBe('Another tab saved this');
    });

    test('conditional saves reject missing revisions and changes from another client', async () => {
        const { context, books } = createHost();
        const original = await context.loadWorldInfo('Lore');
        original.entries[0].content = 'Local edit';
        books.get('Lore').entries[1].content = 'Another client saved this';
        await expect(context.saveWorldInfo('Lore', original, true, { conditional: true })).rejects.toMatchObject({ status: 409 });
        expect(books.get('Lore').entries[0].content).toBe('Original');
        expect(books.get('Lore').entries[1].content).toBe('Another client saved this');

        const refreshed = await context.loadWorldInfo('Lore');
        refreshed.entries[0].content = 'New attempt';
        context.invalidateWorldInfoCache('Lore');
        const fetch = context.fetch;
        context.fetch = jest.fn(async (...args) => {
            const response = await fetch(...args);
            if (args[0] === '/api/worldinfo/get') response.headers = { get: () => null };
            return response;
        });
        const missingRevision = await context.loadWorldInfo('Lore');
        missingRevision.entries[0].content = 'Unsafe without a loaded revision';
        context.fetch.mockClear();
        await expect(context.saveWorldInfo('Lore', missingRevision, true, { conditional: true })).rejects.toMatchObject({ status: 409 });
        expect(context.fetch).not.toHaveBeenCalled();
        expect(books.get('Lore').entries[0].content).toBe('Original');
    });

    test('a cloned full-book write must carry its original loaded revision', async () => {
        const { context, books } = createHost();
        const loaded = await context.loadWorldInfo('Lore');
        const draft = structuredClone(loaded);
        draft.entries[0].content = 'Cloned draft';
        await expect(context.saveWorldInfo('Lore', draft, true)).rejects.toMatchObject({ status: 409 });
        expect(books.get('Lore')).toEqual(book());
        const revision = context.getWorldInfoLoadedRevision(loaded);
        books.get('Lore').entries[0].content = 'Another client';
        await expect(context.saveWorldInfo('Lore', draft, true, { revision })).rejects.toMatchObject({ status: 409 });
        expect(books.get('Lore').entries[0].content).toBe('Another client');
    });

    test('clearing the newest-known revision does not discard a loaded copy\'s guard', async () => {
        const { context, books } = createHost();
        const loaded = await context.loadWorldInfo('Lore');
        loaded.entries[0].content = 'Guarded draft';
        vm.runInContext('worldInfoKnownRevisions.clear()', context);
        await context.saveWorldInfo('Lore', loaded, true);
        expect(books.get('Lore').entries[0].content).toBe('Guarded draft');
        const edit = JSON.parse(context.fetch.mock.calls.find(([url]) => url === '/api/worldinfo/edit')[1].body);
        expect(edit.revision).toBe(JSON.stringify(book()));
    });

    test('sending a companion entry retains the load baseline and preserves a concurrent native edit', async () => {
        const { context, books } = createHost();
        const started = deferred();
        const release = deferred();
        const sender = {
            chatMetadata: { world_info: 'Lore' },
            getWorldInfoNames: () => ['Lore'],
            loadWorldInfo: async (...args) => {
                const data = await context.loadWorldInfo(...args);
                started.resolve();
                await release.promise;
                return data;
            },
            saveWorldInfo: context.saveWorldInfo,
            createWorldInfoEntry: context.createWorldInfoEntry,
        };
        const sending = sendCompanionResultToLorebook('**A new entry**\nKeys: new, entry\nNew content', sender, { success: jest.fn(), error: jest.fn() });
        await Promise.race([started.promise, sending.then(() => { throw new Error('The sender completed before reading its target book.'); })]);
        const native = await context.loadWorldInfo('Lore');
        native.entries[0].content = 'Latest native edit';
        await context.saveWorldInfo('Lore', native, true);
        release.resolve();
        expect(await sending).toMatchObject({ bookName: 'Lore', created: 1 });
        expect(books.get('Lore').entries[0].content).toBe('Latest native edit');
        expect(Object.values(books.get('Lore').entries).some(entry => entry.comment === 'A new entry')).toBe(true);
    });

    test.each(['create', 'duplicate'])('stale native %s avoids card IDs reserved in the latest cache', async operation => {
        const host = createHost();
        const { context } = host;
        const imported = context.convertCharacterBook({ entries: [
            { id: 74, content: 'First', foreign: 'kept' },
            { id: 0, content: 'Second' },
        ] });
        await context.replaceWorldInfoData('Lore', imported);
        const native = await context.loadWorldInfo('Lore');
        const external = await context.loadWorldInfo('Lore');
        const externalEntry = context.createWorldInfoEntry('Lore', external);
        externalEntry.content = 'External';
        context.syncWIOriginalDataEntry(external, externalEntry.uid);
        const held = host.hold();
        const externalSave = context.saveWorldInfo('Lore', external, true);
        await held.started.promise;

        const nativeEntry = operation === 'create'
            ? context.createWorldInfoEntry('Lore', native) : context.duplicateWorldInfoEntry(native, 0);
        nativeEntry.content = 'Native';
        context.syncWIOriginalDataEntry(native, nativeEntry.uid);
        const nativeSave = context.saveWorldInfo('Lore', native, true);
        held.result.resolve(200);
        await externalSave;
        await nativeSave;

        const saved = host.books.get('Lore');
        expect([externalEntry.uid, nativeEntry.uid]).toEqual([2, 3]);
        expect(saved.originalData.entries.map(entry => entry.id)).toEqual([74, 0, 1, 2]);
        expect(saved.originalData.entries[saved.originalDataUidMap[externalEntry.uid]]).toMatchObject({ id: 1, content: 'External' });
        expect(saved.originalData.entries[saved.originalDataUidMap[nativeEntry.uid]]).toMatchObject({ id: 2, content: 'Native' });
        expect(saved.originalData.entries[0]).toMatchObject({ id: 74, content: 'First', foreign: 'kept' });
    });

    test('a duplicate retains allocated card ID zero rather than its source card ID', async () => {
        const host = createHost();
        const native = host.context.convertCharacterBook({ entries: [{ id: 74, content: 'Original', foreign: 'kept' }] });
        const duplicate = host.context.duplicateWorldInfoEntry(native, 0);
        host.context.syncWIOriginalDataEntry(native, duplicate.uid);
        expect(duplicate.uid).toBe(1);
        expect(native.originalData.entries.map(entry => entry.id)).toEqual([74, 0]);
        expect(native.originalData.entries[1]).toMatchObject({ id: 0, foreign: 'kept', content: 'Original' });
    });

    test('a stale native edit cannot resurrect a deleted entry', async () => {
        const host = createHost();
        await host.context.showWorldEditor('Lore');
        host.nativeDepthInput();
        const native = host.editorData;
        const external = await host.context.loadWorldInfo('Lore');
        delete external.entries[0];
        await host.context.saveWorldInfo('Lore', external, true);

        native.entries[0].depth = 99;
        const result = await host.context.saveWorldInfo('Lore', native, true);
        expect(host.books.get('Lore').entries).not.toHaveProperty('0');
        expect(result).toBeNull();
    });

    test.each(['edit', 'delete'])('a stale native %s cannot target a replacement with the same UID and contents', async operation => {
        const host = createHost();
        await host.context.showWorldEditor('Lore');
        host.nativeDepthInput();
        const native = host.editorData;
        const original = structuredClone(native.entries[0]);
        const external = await host.context.loadWorldInfo('Lore');
        delete external.entries[0];
        await host.context.saveWorldInfo('Lore', external, true);
        const replacement = await host.context.loadWorldInfo('Lore');
        const entry = host.context.createWorldInfoEntry('Lore', replacement);
        expect(entry.uid).toBe(0);
        Object.assign(entry, original);
        await host.context.saveWorldInfo('Lore', replacement, true);

        if (operation === 'edit') native.entries[0].depth = 99;
        else delete native.entries[0];
        const result = await host.context.saveWorldInfo('Lore', native, true);
        expect(host.books.get('Lore').entries[0]).toEqual(original);
        expect(result).toBeNull();
    });

    test('a failed immediate external save cannot lose the native delayed edit it superseded', async () => {
        jest.useFakeTimers();
        const host = createHost();
        await host.context.showWorldEditor('Lore');
        const native = host.editorData;
        await host.nativeDepthInput().edit(8);
        const external = await host.context.loadWorldInfo('Lore');
        external.entries[2].content = 'Fail this external write';
        const fetch = host.context.fetch;
        host.context.fetch = jest.fn((url, options) => {
            const data = JSON.parse(options.body).data;
            return url === '/api/worldinfo/edit' && data.entries[2]?.content === 'Fail this external write'
                ? Promise.resolve({ ok: false, status: 500 }) : fetch(url, options);
        });
        await expect(host.context.saveWorldInfo('Lore', external, true)).rejects.toThrow('World Info save failed');

        native.entries[1].content = 'Later native edit';
        await host.context.saveWorldInfo('Lore', native, true);
        expect(host.books.get('Lore').entries[0].depth).toBe(8);
        expect(host.books.get('Lore').entries[1].content).toBe('Later native edit');
        expect(host.books.get('Lore').entries[2].content).toBe('Update this');
    });

    test('unrelated native saves preserve a reused entry without adopting its instance', async () => {
        const host = createHost();
        await host.context.showWorldEditor('Lore');
        host.nativeDepthInput();
        const native = host.editorData;
        const external = await host.context.loadWorldInfo('Lore');
        delete external.entries[0];
        await host.context.saveWorldInfo('Lore', external, true);
        const replacement = await host.context.loadWorldInfo('Lore');
        Object.assign(host.context.createWorldInfoEntry('Lore', replacement), book().entries[0]);
        await host.context.saveWorldInfo('Lore', replacement, true);

        native.entries[1].content = 'Unrelated native edit';
        await expect(host.context.saveWorldInfo('Lore', native, true)).resolves.toBe('Lore');
        expect(host.books.get('Lore').entries[0]).toEqual(book().entries[0]);
        const fresh = await host.context.loadWorldInfo('Lore');
        fresh.entries[0].depth = 6;
        await expect(host.context.saveWorldInfo('Lore', fresh, true)).resolves.toBe('Lore');
        delete native.entries[0];
        await expect(host.context.saveWorldInfo('Lore', native, true)).resolves.toBeNull();
        expect(host.books.get('Lore').entries[0].depth).toBe(6);
        expect(host.books.get('Lore').entries[1].content).toBe('Unrelated native edit');
        expect(Object.keys(host.books.get('Lore'))).toEqual(['entries', 'extensions']);
        expect(Object.getOwnPropertySymbols(fresh)).toEqual([]);
    });

    test('a failed deletion does not invalidate the committed entry instance', async () => {
        const host = createHost();
        const native = await host.context.loadWorldInfo('Lore');
        const external = await host.context.loadWorldInfo('Lore');
        delete external.entries[0];
        const held = host.hold();
        const saving = host.context.saveWorldInfo('Lore', external, true);
        const rejected = saving.catch(error => error);
        await held.started.promise;
        native.entries[0].depth = 8;
        await expect(host.context.saveWorldInfo('Lore', native, true)).resolves.toBeNull();
        held.result.resolve(500);
        expect(await rejected).toHaveProperty('message', 'World Info save failed with status 500');
        await expect(host.context.saveWorldInfo('Lore', native, true)).resolves.toBe('Lore');
        expect(host.books.get('Lore').entries[0].depth).toBe(8);
    });

    test.each(['replace', 'import'])('a completed %s invalidates old entry instances even when the book is identical', async operation => {
        const host = createHost();
        const native = await host.context.loadWorldInfo('Lore');
        if (operation === 'replace') await host.context.replaceWorldInfoData('Lore', book());
        else await host.context.importWorldInfo(new File([JSON.stringify(book())], 'Lore.json'));
        delete native.entries[0];
        await expect(host.context.saveWorldInfo('Lore', native, true)).resolves.toBeNull();
        expect(host.books.get('Lore')).toEqual(book());
    });

    test('a rejected stale imported entry edit leaves both native and original entry records intact', async () => {
        const host = createHost();
        const card = { entries: [{ id: 42, content: 'Original', extensions: { foreign: true } }] };
        await host.context.replaceWorldInfoData('Lore', host.context.convertCharacterBook(card));
        const native = await host.context.loadWorldInfo('Lore');
        const external = await host.context.loadWorldInfo('Lore');
        delete external.entries[0];
        host.context.deleteWIOriginalDataValue(external, 0);
        await host.context.saveWorldInfo('Lore', external, true);
        native.entries[0].content = 'Stale';
        host.context.setWIOriginalDataValue(native, 0, 'content', 'Stale');
        await expect(host.context.saveWorldInfo('Lore', native, true)).resolves.toBeNull();
        expect(host.books.get('Lore')).toMatchObject({ entries: {}, originalData: { entries: [] }, originalDataUidMap: {} });
    });

    test('a successful external edit is not reverted when the native writer saves again', async () => {
        jest.useFakeTimers();
        const host = createHost();
        await host.context.showWorldEditor('Lore');
        const native = host.editorData;
        await host.nativeDepthInput().edit(8);
        const external = await host.context.loadWorldInfo('Lore');
        external.entries[0].depth = 10;
        await host.context.saveWorldInfo('Lore', external, true);
        native.entries[1].content = 'Later native edit';
        await host.context.saveWorldInfo('Lore', native, true);
        expect(host.books.get('Lore').entries[0].depth).toBe(10);
        expect(host.books.get('Lore').entries[1].content).toBe('Later native edit');
    });

    test('newer native edits remain queued when the external save behind its flushed draft fails', async () => {
        jest.useFakeTimers();
        const host = createHost();
        await host.context.showWorldEditor('Lore');
        const native = host.editorData;
        const input = host.nativeDepthInput();
        await input.edit(8);
        const external = await host.context.loadWorldInfo('Lore');
        external.entries[2].content = 'External';
        const nativeWrite = host.hold();
        const externalWrite = host.hold();
        const saving = host.context.saveWorldInfo('Lore', external, true);
        const rejected = saving.catch(error => error);
        await nativeWrite.started.promise;
        await input.edit(9);
        const latestSave = host.context.saveWorldInfo('Lore', native, true);
        nativeWrite.result.resolve(200);
        await externalWrite.started.promise;
        externalWrite.result.resolve(500);
        expect(await rejected).toHaveProperty('message', 'World Info save failed with status 500');
        await latestSave;
        expect(host.books.get('Lore').entries[0].depth).toBe(9);
        expect(host.context.worldInfoCache.get('Lore')).toEqual(host.books.get('Lore'));
    });

    test('reloading cannot restore an invalid stale draft into the native editor', async () => {
        const host = createHost();
        await host.context.showWorldEditor('Lore');
        const native = host.editorData;
        const external = await host.context.loadWorldInfo('Lore');
        delete external.entries[0];
        const held = host.hold();
        const saving = host.context.saveWorldInfo('Lore', external, true);
        await held.started.promise;
        native.entries[0].depth = 99;
        held.result.resolve(200);
        await saving;
        await host.render();
        expect(host.editorData.entries).not.toHaveProperty('0');
    });

    test('refreshing an open editor cannot give its unsaved text the revision of a newer publication', async () => {
        const host = createHost();
        await host.context.showWorldEditor('Lore');
        const originalRevision = host.context.getWorldInfoLoadedRevision(host.editorData);
        host.editorData.entries[0].content = 'Unsaved older editor text';
        host.books.get('Lore').entries[0].content = 'Newer note publication';
        host.context.invalidateWorldInfoCache('Lore');
        await host.context.showWorldEditor('Lore');
        expect(host.editorData.entries[0].content).toBe('Unsaved older editor text');
        await expect(host.context.saveWorldInfo('Lore', host.editorData, true)).rejects.toMatchObject({ status: 409 });
        expect(host.context.getWorldInfoLoadedRevision(host.editorData)).toBe(originalRevision);
        expect(host.books.get('Lore').entries[0].content).toBe('Newer note publication');
    });

    test('a clean editor refresh adopts the newer loaded revision without a false conflict', async () => {
        const host = createHost();
        await host.context.showWorldEditor('Lore');
        host.books.get('Lore').entries[0].content = 'Newer note publication';
        const revision = JSON.stringify(host.books.get('Lore'));
        host.context.invalidateWorldInfoCache('Lore');
        await host.context.showWorldEditor('Lore');
        expect(host.editorData.entries[0].content).toBe('Newer note publication');
        host.editorData.entries[0].depth = 7;
        await host.context.saveWorldInfo('Lore', host.editorData, true);
        expect(host.books.get('Lore').entries[0]).toMatchObject({ content: 'Newer note publication', depth: 7 });
        const edits = host.context.fetch.mock.calls.filter(([url]) => url === '/api/worldinfo/edit');
        expect(JSON.parse(edits[0][1].body).revision).toBe(revision);
    });

    test('background saves do not select a lorebook when the native editor has no selection', async () => {
        const host = createHost();
        host.context.$('#world_editor_select').val('');
        await host.context.saveWorldInfo('Lore', await host.context.loadWorldInfo('Lore'), true);
        await host.render();
        expect(host.context.displayWorldEntries).not.toHaveBeenCalled();
        host.context.reloadEditor('Lore', true);
        await host.render();
        expect(host.context.displayWorldEntries).toHaveBeenCalled();
    });

    test('an open native editor preserves external creation, deletion, updates and book metadata', async () => {
        jest.useFakeTimers();
        const host = createHost();
        const { context, books } = host;
        await context.showWorldEditor('Lore');
        const input = host.nativeDepthInput();
        const external = await context.loadWorldInfo('Lore');
        const created = context.createWorldInfoEntry('Lore', external);
        created.content = 'Created externally';
        delete external.entries[1];
        external.entries[2].content = 'External update';
        external.extensions.neconyan_pathfinder = { version: 1, tree: { id: 'root', children: [] } };

        await expect(context.saveWorldInfo('Lore', external, true)).resolves.toBe('Lore');
        await input.edit(8);
        await context.settleWorldInfoSave('Lore');

        expect(books.get('Lore')).toMatchObject({
            entries: { 0: { depth: 8, extensions: { foreign: 'entry metadata' } }, 2: { content: 'External update' }, 3: { content: 'Created externally' } },
            extensions: external.extensions,
        });
        expect(books.get('Lore').entries).not.toHaveProperty('1');
        input.blur();
        jest.runOnlyPendingTimers();
        await host.render();
        expect(host.editorData).toEqual(books.get('Lore'));
    });

    test('native edits made during a pending external save survive its completion and editor reload', async () => {
        jest.useFakeTimers();
        const host = createHost();
        const { context, books } = host;
        await context.showWorldEditor('Lore');
        const input = host.nativeDepthInput();
        const external = await context.loadWorldInfo('Lore');
        external.entries[0].content = 'External content';
        const held = host.hold();
        const saving = context.saveWorldInfo('Lore', external, true);
        await held.started.promise;

        await input.edit(9);
        held.result.resolve(200);
        await saving;
        expect(context.worldInfoCache.get('Lore').entries[0].depth).toBe(9);
        await input.edit(10);
        await context.settleWorldInfoSave('Lore');
        expect(books.get('Lore').entries[0]).toMatchObject({ content: 'External content', depth: 10 });
        input.blur();
        jest.runOnlyPendingTimers();
        await host.render();
        expect(host.editorData.entries[0]).toMatchObject({ content: 'External content', depth: 10 });
        const firstWrite = JSON.parse(context.fetch.mock.calls.find(([url]) => url === '/api/worldinfo/edit')[1].body);
        expect(firstWrite.data.entries[0].depth).toBe(4);
    });

    test('reload preserves native model changes not yet submitted to the shared saver', async () => {
        const host = createHost();
        await host.context.showWorldEditor('Lore');
        const external = await host.context.loadWorldInfo('Lore');
        external.entries[2].content = 'External content';
        const held = host.hold();
        const saving = host.context.saveWorldInfo('Lore', external, true);
        await held.started.promise;
        host.editorData.entries[0].depth = 11;
        held.result.resolve(200);
        await saving;
        await host.render();
        expect(host.editorData.entries[0].depth).toBe(11);
        await host.context.saveWorldInfo('Lore', host.editorData, true);
        expect(host.books.get('Lore').entries[0].depth).toBe(11);
        expect(host.books.get('Lore').entries[2].content).toBe('External content');
    });

    test('a copy loaded before a native save only changes its own fields', async () => {
        const host = createHost();
        const native = await host.context.loadWorldInfo('Lore');
        const external = await host.context.loadWorldInfo('Lore');
        native.entries[0].depth = 12;
        await host.context.saveWorldInfo('Lore', native, true);
        external.entries[0].content = 'External content';
        await host.context.saveWorldInfo('Lore', external, true);
        native.entries[0].extensions.foreign = 'Updated metadata';
        await host.context.saveWorldInfo('Lore', native, true);
        expect(host.books.get('Lore').entries[0]).toMatchObject({ content: 'External content', depth: 12, extensions: { foreign: 'Updated metadata' } });
    });

    test('native saves preserve independently cloned external data and unchanged event identity', async () => {
        const host = createHost();
        const native = await host.context.loadWorldInfo('Lore');
        const loadedExternal = await host.context.loadWorldInfo('Lore');
        const external = structuredClone(loadedExternal);
        external.entries[2].content = 'External content';
        await host.context.saveWorldInfo('Lore', external, true, { revision: host.context.getWorldInfoLoadedRevision(loadedExternal) });
        expect(host.context.eventSource.emit.mock.calls[0][2]).toBe(external);
        native.entries[0].depth = 12;
        await host.context.saveWorldInfo('Lore', native, true);
        expect(host.books.get('Lore').entries[0].depth).toBe(12);
        expect(host.books.get('Lore').entries[2].content).toBe('External content');
    });

    test('native creation does not reuse a UID allocated by a pending external save', async () => {
        const host = createHost();
        const native = await host.context.loadWorldInfo('Lore');
        const external = await host.context.loadWorldInfo('Lore');
        const externalEntry = host.context.createWorldInfoEntry('Lore', external);
        externalEntry.content = 'External';
        const held = host.hold();
        const saving = host.context.saveWorldInfo('Lore', external, true);
        await held.started.promise;
        const nativeEntry = host.context.createWorldInfoEntry('Lore', native);
        nativeEntry.content = 'Native';
        expect(nativeEntry.uid).not.toBe(externalEntry.uid);
        const nativeSave = host.context.saveWorldInfo('Lore', native, true);
        held.result.resolve(200);
        await saving;
        await nativeSave;
        expect(host.books.get('Lore').entries[externalEntry.uid].content).toBe('External');
        expect(host.books.get('Lore').entries[nativeEntry.uid].content).toBe('Native');
    });

    test('editor initialisation is not treated as an edit to native or imported fields', async () => {
        const initial = book();
        initial.originalData = { entries: [{ id: 0, content: 'Original', extensions: {} }] };
        const host = createHost(initial);
        const native = await host.context.loadWorldInfo('Lore');
        native.entries[0].depth = 8;
        const finishRender = host.context.trackWorldInfoEntryRender(native, 0);
        native.entries[0].excludeRecursion = false;
        host.context.setWIOriginalDataValue(native, 0, 'extensions.exclude_recursion', false);
        finishRender();
        const external = await host.context.loadWorldInfo('Lore');
        external.entries[0].excludeRecursion = true;
        host.context.setWIOriginalDataValue(external, 0, 'extensions.exclude_recursion', true);
        await host.context.saveWorldInfo('Lore', external, true);
        await host.context.saveWorldInfo('Lore', native, true);
        expect(host.books.get('Lore').entries[0]).toMatchObject({ depth: 8, excludeRecursion: true });
        expect(host.books.get('Lore').originalData.entries[0].extensions.exclude_recursion).toBe(true);
    });

    test('rejected optimistic data is absent from a fresh load and can be retried without false duplicates', async () => {
        const host = createHost();
        const external = await host.context.loadWorldInfo('Lore');
        contextCreate(external);
        const held = host.hold();
        const saving = host.context.saveWorldInfo('Lore', external, true);
        const rejection = saving.catch(error => error);
        await held.started.promise;
        held.result.resolve(500);
        expect(await rejection).toHaveProperty('message', 'World Info save failed with status 500');

        expect(host.context.worldInfoCache.has('Lore')).toBe(false);
        const retry = await host.context.loadWorldInfo('Lore');
        expect(retry.entries).not.toHaveProperty('3');
        contextCreate(retry);
        await expect(host.context.saveWorldInfo('Lore', retry, true)).resolves.toBe('Lore');
        expect(host.books.get('Lore').entries[3].content).toBe('Created externally');

        function contextCreate(data) {
            host.context.createWorldInfoEntry('Lore', data).content = 'Created externally';
        }
    });

    test.each([false, true])('an older failure cannot invalidate a newer snapshot (identical data: %s)', async (identical) => {
        const host = createHost();
        const first = await host.context.loadWorldInfo('Lore');
        const second = await host.context.loadWorldInfo('Lore');
        first.entries[0].content = 'First';
        if (identical) second.entries[0].content = 'First';
        else second.entries[2].content = 'Second';
        const held = host.hold();
        const firstSave = host.context.saveWorldInfo('Lore', first, true);
        const rejection = firstSave.catch(error => error);
        await held.started.promise;
        const secondSave = host.context.saveWorldInfo('Lore', second, true);
        const optimistic = host.context.worldInfoCache.get('Lore');
        held.result.resolve(500);
        expect(await rejection).toHaveProperty('message', 'World Info save failed with status 500');
        expect(host.context.worldInfoCache.get('Lore')).toEqual(optimistic);
        await secondSave;
        expect(host.context.worldInfoCache.get('Lore')).toEqual(host.books.get('Lore'));
    });

    test('overlapping failures on a reused object retain all changes on retry', async () => {
        const host = createHost();
        const data = await host.context.loadWorldInfo('Lore');
        const first = host.hold();
        const second = host.hold();
        data.entries[0].depth = 20;
        const one = host.context.saveWorldInfo('Lore', data, true);
        const rejectedOne = one.catch(error => error);
        await first.started.promise;
        data.entries[2].content = 'Second';
        const two = host.context.saveWorldInfo('Lore', data, true);
        const rejectedTwo = two.catch(error => error);
        first.result.resolve(500);
        expect(await rejectedOne).toHaveProperty('message', 'World Info save failed with status 500');
        await second.started.promise;
        second.result.resolve(500);
        expect(await rejectedTwo).toHaveProperty('message', 'World Info save failed with status 500');
        expect(host.context.worldInfoCache.has('Lore')).toBe(false);
        await host.context.loadWorldInfo('Lore');
        await host.context.saveWorldInfo('Lore', data, true);
        expect(host.books.get('Lore').entries[0].depth).toBe(20);
        expect(host.books.get('Lore').entries[2].content).toBe('Second');
    });

    test('debouncing snapshots input and reports a background rejection without poisoning the cache', async () => {
        jest.useFakeTimers();
        jest.spyOn(console, 'error').mockImplementation(() => {});
        const host = createHost();
        const data = await host.context.loadWorldInfo('Lore');
        data.entries[0].depth = 6;
        await expect(host.context.saveWorldInfo('Lore', data)).resolves.toBeUndefined();
        data.entries[0].depth = 7;
        expect(host.context.worldInfoCache.get('Lore').entries[0].depth).toBe(6);
        const held = host.hold();
        held.result.resolve(500);
        const reported = deferred();
        host.context.toastr.error.mockImplementation(() => reported.resolve());
        jest.runOnlyPendingTimers();
        await reported.promise;
        expect(host.context.toastr.error).toHaveBeenCalled();
        expect(host.context.worldInfoCache.has('Lore')).toBe(false);
        await host.context.saveWorldInfo('Lore', data, true);
        expect(host.books.get('Lore').entries[0].depth).toBe(7);
    });

    test('a later failed save restores a prior committed baseline, not a cancelled debounce', async () => {
        jest.useFakeTimers();
        const host = createHost();
        const data = await host.context.loadWorldInfo('Lore');
        data.entries[0].depth = 5;
        await host.context.saveWorldInfo('Lore', data, true);
        data.entries[0].depth = 6;
        await host.context.saveWorldInfo('Lore', data);
        data.entries[2].content = 'Draft';
        const held = host.hold();
        const saving = host.context.saveWorldInfo('Lore', data, true);
        const rejection = saving.catch(error => error);
        await held.started.promise;
        held.result.reject(new Error('Offline'));
        expect(await rejection).toHaveProperty('message', 'Offline');
        await host.context.loadWorldInfo('Lore');
        await host.context.saveWorldInfo('Lore', data, true);
        expect(host.books.get('Lore').entries[0].depth).toBe(6);
        expect(host.books.get('Lore').entries[2].content).toBe('Draft');
    });

    test('repeated debounced edits do not retain a book-sized snapshot for every keystroke', async () => {
        jest.useFakeTimers();
        const host = createHost();
        const data = await host.context.loadWorldInfo('Lore');
        for (let depth = 1; depth <= 50; depth++) {
            data.entries[0].depth = depth;
            await host.context.saveWorldInfo('Lore', data);
        }
        const baselineDepth = vm.runInContext('(data) => { let count = 0; for (let record = worldInfoDataSnapshots.get(data); record; record = record.previous) count++; return count; }', host.context);
        expect(baselineDepth(data)).toBe(2);
        await host.context.settleWorldInfoSave('Lore');
        expect(host.books.get('Lore').entries[0].depth).toBe(50);
    });

    test.each([['', {}], ['Lore', null], ['Lore', []], ['Lore', {}], ['Lore', { entries: [] }], ['Lore', { entries: { 0: null } }]])('invalid arguments resolve null (%s, %j)', async (name, data) => {
        const host = createHost();
        await expect(host.context.saveWorldInfo(name, data, true)).resolves.toBeNull();
        expect(host.context.fetch).not.toHaveBeenCalled();
    });

    test('immediate saves return the actual canonical server name', async () => {
        const host = createHost();
        await expect(host.context.saveWorldInfo('New/Book', { entries: {} }, true)).resolves.toBe('NewBook');
        expect(host.context.worldInfoCache.has('New/Book')).toBe(false);
        expect(host.context.worldInfoCache.get('NewBook')).toEqual({ entries: {} });
    });

    test('merges imported entry records by mapped UID while preserving card IDs and unknown metadata', async () => {
        const imported = book();
        imported.originalData = {
            extensions: { foreign: 'book metadata' },
            entries: [2, 0, 1].map(uid => ({ id: uid + 40, content: imported.entries[uid].content, extensions: { foreign: `original-${uid}` } })),
        };
        imported.originalDataUidMap = { 2: 0, 0: 1, 1: 2 };
        const host = createHost(imported);
        const native = await host.context.loadWorldInfo('Lore');
        const external = await host.context.loadWorldInfo('Lore');
        delete external.entries[1];
        host.context.deleteWIOriginalDataValue(external, '1');
        external.entries[3] = { uid: 3, content: 'New', extensions: { neconyan_pathfinder: { version: 1, nodeId: 'node' } } };
        external.originalData.entries.push({ id: 3, content: 'New', extensions: external.entries[3].extensions });
        external.originalDataUidMap[3] = 2;
        external.extensions.neconyan_pathfinder = external.originalData.extensions.neconyan_pathfinder = { version: 1, tree: { id: 'root' } };
        await host.context.saveWorldInfo('Lore', external, true);
        native.entries[0].content = 'Native draft';
        host.context.setWIOriginalDataValue(native, 0, 'content', 'Native draft');
        await host.context.saveWorldInfo('Lore', native, true);
        const saved = host.books.get('Lore');
        expect(saved.originalData.entries.map(entry => entry.id)).toEqual([42, 40, 3]);
        expect(saved.originalData.entries[1]).toMatchObject({ content: 'Native draft', extensions: { foreign: 'original-0' } });
        expect(saved.originalData.entries[2].extensions).toEqual(external.entries[3].extensions);
        expect(saved.originalData.extensions).toEqual(external.originalData.extensions);
        expect(saved.originalDataUidMap).toEqual({ 2: 0, 0: 1, 3: 2 });
        expect(saved.entries).not.toHaveProperty('1');
    });

    test('foreign metadata keys cannot modify object prototypes during a merge', () => {
        const host = createHost();
        const draft = JSON.parse('{"entries":{},"extensions":{"__proto__":{"polluted":true},"constructor":{"prototype":{"polluted":true}}}}');
        const merged = host.context.mergeWorldInfoData({ entries: {}, extensions: {} }, draft, { entries: {}, extensions: { retained: true } });
        expect(merged.extensions).toHaveProperty('retained', true);
        expect(Object.hasOwn(merged.extensions, '__proto__')).toBe(true);
        expect({}.polluted).toBeUndefined();
    });

    test('independent additions to a previously absent extensions object preserve both namespaces', () => {
        const host = createHost();
        const merged = host.context.mergeWorldInfoData({ entries: {} }, { entries: {}, extensions: { native: true } }, { entries: {}, extensions: { external: true } });
        expect(merged.extensions).toEqual({ native: true, external: true });
    });
});

describe('whole-lorebook Vectorization saves', () => {
    function vectorBook() {
        return { entries: {
            0: { uid: 0, constant: false, vectorized: false, key: ['saved'], content: 'Normal', extensions: { foreign: true } },
            1: { uid: 1, constant: true, vectorized: false, content: 'Constant' },
            2: { uid: 2, constant: false, vectorized: true, content: 'Vectorized' },
            3: { uid: 3, disable: true, content: '' },
        }, originalData: { entries: [
            { id: 71, constant: true, content: 'Constant', extensions: { vectorized: false, foreign: 'kept' } },
            { id: 70, constant: false, content: 'Normal', keys: ['saved'], extensions: { vectorized: false, foreign: true } },
            { id: 73, enabled: false, content: '' },
            { id: 72, constant: false, content: 'Vectorized', extensions: { vectorized: true } },
        ] }, originalDataUidMap: { 0: 1, 1: 0, 2: 3, 3: 2 } };
    }

    function choose(context, inputs = {}, result = 1) {
        context.Popup.onShow.mockImplementation(async popup => {
            for (const input of domElements(popup.content, 'input')) {
                if (Object.hasOwn(inputs, input.id)) input.checked = inputs[input.id];
            }
            return result;
        });
    }

    test.each([null, 0, 1001])('cancel or non-affirmative result %s writes nothing', async result => {
        const host = createHost(vectorBook());
        await host.context.showWorldEditor('Lore');
        const before = structuredClone(host.editorData);
        choose(host.context, {}, result);
        const save = jest.spyOn(host.context, 'saveWorldInfo');
        await host.context.vectorizeWorldInfoEntries('Lore', host.editorData);
        expect(save).not.toHaveBeenCalled();
        expect(host.editorData).toEqual(before);
        expect(host.context.saveSettingsDebounced).not.toHaveBeenCalled();
        expect(host.context.toastr.success).not.toHaveBeenCalled();
    });

    test.each([{ entries: {} }, { entries: { 0: { uid: 0, vectorized: true } } }])('no-op book %j never prompts or writes', async data => {
        const host = createHost(data);
        await host.context.showWorldEditor('Lore');
        const save = jest.spyOn(host.context, 'saveWorldInfo');
        await host.context.vectorizeWorldInfoEntries('Lore', host.editorData);
        expect(host.context.Popup.onShow).not.toHaveBeenCalled();
        expect(save).not.toHaveBeenCalled();
        expect(host.context.toastr.info).toHaveBeenCalledWith(Object.keys(data.entries).length
            ? 'All entries in this lorebook are already vectorized.' : 'This lorebook has no entries.');
    });

    test('constants-only dialog keeps constants but honours the default retrieval choice', async () => {
        const host = createHost({ entries: { 0: { uid: 0, constant: true } } });
        await host.context.showWorldEditor('Lore');
        const save = jest.spyOn(host.context, 'saveWorldInfo');
        await host.context.vectorizeWorldInfoEntries('Lore', host.editorData);
        const popup = host.context.Popup.instances[0];
        expect(popup.options).toEqual({ leftAlign: true, okButton: 'Vectorize all', cancelButton: 'Cancel' });
        expect(popup.type).toBe(2);
        expect(domElements(popup.content, 'input').map(({ id, checked }) => ({ id, checked }))).toEqual([
            { id: 'world_vectorize_include_constants', checked: false },
            { id: 'world_vectorize_enable_retrieval', checked: true },
        ]);
        expect(save).not.toHaveBeenCalled();
        expect(host.editorData.entries[0].constant).toBe(true);
        expect(host.context.extension_settings.vectors.enabled_world_info).toBe(true);
        expect(host.context.saveSettingsDebounced).toHaveBeenCalledTimes(1);
        expect(host.context.toastr.info).toHaveBeenCalledWith('No entries changed. Constant entries were skipped. Lorebook retrieval is now on.');
    });

    test('constants-only dialog with retrieval unticked writes neither the book nor settings', async () => {
        const host = createHost({ entries: { 0: { uid: 0, constant: true } } });
        await host.context.showWorldEditor('Lore');
        choose(host.context, { world_vectorize_enable_retrieval: false });
        const save = jest.spyOn(host.context, 'saveWorldInfo');
        await host.context.vectorizeWorldInfoEntries('Lore', host.editorData);
        expect(save).not.toHaveBeenCalled();
        expect(host.context.saveSettingsDebounced).not.toHaveBeenCalled();
        expect(host.context.toastr.info).toHaveBeenCalledWith('No entries changed. Constant entries were skipped.');
    });

    test('checkbox descriptions live inside left-aligned tappable labels, with disabled-extension guidance', async () => {
        const host = createHost(vectorBook());
        host.context.extension_settings.disabledExtensions = ['vectors'];
        await host.context.showWorldEditor('Lore');
        choose(host.context, {}, null);
        await host.context.vectorizeWorldInfoEntries('Lore', host.editorData);
        const content = host.context.Popup.instances[0].content;
        const labels = domElements(content, 'label');
        expect(labels).toHaveLength(2);
        expect(labels.map(label => domElements(label, 'small')[0].textContent)).toEqual([
            'They stop being inserted every time and are added only when their keywords or meaning match.',
            'Changes the Vectorization setting for every active lorebook, not just this one.',
        ]);
        expect(labels[0].textContent).toContain('Include constant entries (1)');
        expect(labels.every(label => label.className === 'checkbox_label alignItemsStart alignitemsflexstart padding10')).toBe(true);
        expect(labels.every(label => domElements(label, 'small')[0].className === 'fontsize80p')).toBe(true);
        expect(labels.every(label => label.children[0].className === 'alignSelfStart' && domElements(label, 'input')[0].className === 'margin0')).toBe(true);
        expect(domElements(content, 'li').map(item => item.textContent)).toEqual([
            'Keyword entries to change: 2', 'Already vectorized: 1', 'Disabled entries: 1. They stay disabled.',
        ]);
        expect(content.textContent).toContain('Vectorization is switched off in Extensions. Entries are marked, but they are not searched until you switch it on.');
    });

    test('one immediate save updates mapped original flags, keeps disabled entries and refreshes', async () => {
        const host = createHost(vectorBook());
        await host.context.showWorldEditor('Lore');
        const vectors = { enabled_chats: false, enabled_files: true, enabled_world_info: false, source: 'transformers', enabled_for_all: true };
        const runtime = {};
        const syncUI = jest.fn();
        bindVectorEnabledSettingsStore(runtime, vectors, syncUI);
        host.context.extension_settings.vectors = vectors;
        const save = jest.spyOn(host.context, 'saveWorldInfo');
        const data = host.editorData;
        await host.context.vectorizeWorldInfoEntries('Lore', data);
        expect(save).toHaveBeenCalledTimes(1);
        expect(save).toHaveBeenCalledWith('Lore', data, true);
        expect(host.books.get('Lore').entries).toEqual({
            0: { ...vectorBook().entries[0], vectorized: true },
            1: vectorBook().entries[1], 2: vectorBook().entries[2],
            3: { ...vectorBook().entries[3], constant: false, vectorized: true },
        });
        expect(host.books.get('Lore').originalData.entries[1]).toMatchObject({ id: 70, constant: false, keys: ['saved'], extensions: { vectorized: true, foreign: true } });
        expect(host.books.get('Lore').originalData.entries[2]).toEqual({ id: 73, enabled: false, content: '', constant: false, extensions: { vectorized: true } });
        expect(host.books.get('Lore').originalData.entries[0]).toEqual(vectorBook().originalData.entries[0]);
        expect(host.context.updateEditor).toHaveBeenCalledWith(-1000);
        expect(host.context.extension_settings.vectors).toBe(vectors);
        expect(vectors).toMatchObject({ enabled_chats: false, enabled_files: true, enabled_world_info: true, source: 'transformers', enabled_for_all: true });
        expect(runtime.enabled_world_info).toBe(true);
        expect(syncUI).toHaveBeenCalledTimes(1);
        expect(host.context.saveSettingsDebounced).toHaveBeenCalledTimes(1);
        expect(host.context.toastr.success).toHaveBeenCalledWith('Entries marked for Vectorization: 2');
        expect(host.context.Popup.instances[0].content.textContent).toContain('\'Search all enabled entries\' is on, so retrieval already searches every enabled entry, marked or not.');
    });

    test('opting into constants and out of retrieval changes only the entry states', async () => {
        const host = createHost(vectorBook());
        await host.context.showWorldEditor('Lore');
        choose(host.context, { world_vectorize_include_constants: true, world_vectorize_enable_retrieval: false });
        await host.context.vectorizeWorldInfoEntries('Lore', host.editorData);
        expect(host.books.get('Lore').entries[1]).toMatchObject({ constant: false, vectorized: true });
        expect(host.books.get('Lore').originalData.entries[0]).toMatchObject({ constant: false, extensions: { vectorized: true, foreign: 'kept' } });
        expect(host.context.saveSettingsDebounced).not.toHaveBeenCalled();
        expect(host.context.extension_settings.vectors).toBeUndefined();
        expect(host.context.toastr.success).toHaveBeenCalledWith('Entries marked for Vectorization: 3 Lorebook retrieval is off, so they are not searched yet.');
    });

    test('retrieval already on omits that checkbox and does not save settings again', async () => {
        const host = createHost(vectorBook());
        host.context.extension_settings.vectors = { enabled_world_info: true };
        await host.context.showWorldEditor('Lore');
        await host.context.vectorizeWorldInfoEntries('Lore', host.editorData);
        expect(domElements(host.context.Popup.instances[0].content, 'input')).toHaveLength(1);
        expect(host.context.saveSettingsDebounced).not.toHaveBeenCalled();
    });

    test('uses the exposed Vectorization API to save only lorebook retrieval', async () => {
        const host = createHost(vectorBook());
        const { context } = host;
        const settings = { enabled_chats: false, enabled_files: true, enabled_world_info: false, source: 'transformers' };
        const store = context.extension_settings.vectors = { ...settings };
        Object.assign(context, {
            settings, normalizeVectorEnabledOptions, getPersistableVectorSettings,
            ensureVectorSettingsStore: () => store,
            bindVectorSettingsStore: () => bindVectorEnabledSettingsStore(settings, store),
            syncVectorEnabledControls: jest.fn(), getVectorStorageState: () => getVectorEnabledState(settings),
        });
        vm.runInContext(['persistVectorSettings', 'setVectorStorageEnabled'].map(name => functionSource(name, vectorsSource)).join('\n'), context);
        const setEnabled = jest.fn(context.setVectorStorageEnabled);
        context.SillyTavern = { vectors: { setEnabled } };
        await context.showWorldEditor('Lore');
        await context.vectorizeWorldInfoEntries('Lore', host.editorData);
        expect(setEnabled).toHaveBeenCalledTimes(1);
        expect(setEnabled).toHaveBeenCalledWith({ worldInfo: true });
        expect(store).toMatchObject({ enabled_world_info: true, enabled_chats: false, enabled_files: true, source: 'transformers' });
        expect(context.extension_settings.vectors).toBe(store);
        expect(context.saveSettingsDebounced).toHaveBeenCalledTimes(1);
        expect(context.syncVectorEnabledControls).toHaveBeenCalled();
    });

    test('updates native storage keys and original-data UIDs independently', async () => {
        const initial = vectorBook();
        initial.entries[7] = initial.entries[0];
        delete initial.entries[0];
        initial.entries[12] = initial.entries[1];
        delete initial.entries[1];
        const host = createHost(initial);
        await host.context.showWorldEditor('Lore');
        choose(host.context, { world_vectorize_include_constants: true });
        await host.context.vectorizeWorldInfoEntries('Lore', host.editorData);
        expect(host.books.get('Lore').entries[7]).toMatchObject({ uid: 0, constant: false, vectorized: true });
        expect(host.books.get('Lore').entries[12]).toMatchObject({ uid: 1, constant: false, vectorized: true });
        expect(host.books.get('Lore').originalData.entries[1]).toMatchObject({ id: 70, constant: false, extensions: { vectorized: true } });
        expect(host.books.get('Lore').originalData.entries[0]).toMatchObject({ id: 71, constant: false, extensions: { vectorized: true } });
        expect(host.context.toastr.error).not.toHaveBeenCalled();
    });

    test.each(['null', 'reject'])('save failure %s restores exact native and original flag presence', async failure => {
        const host = createHost(vectorBook());
        await host.context.showWorldEditor('Lore');
        const data = host.editorData;
        const before = structuredClone(data);
        jest.spyOn(console, 'error').mockImplementation(() => {});
        if (failure === 'null') host.context.saveWorldInfo = jest.fn(async () => null);
        else {
            const fetch = host.context.fetch;
            host.context.fetch = jest.fn((url, options) => url === '/api/worldinfo/edit'
                ? Promise.resolve({ ok: false, status: 500 }) : fetch(url, options));
        }
        await host.context.vectorizeWorldInfoEntries('Lore', data);
        expect(data).toEqual(before);
        expect(host.books.get('Lore')).toEqual(vectorBook());
        expect(host.context.toastr.success).not.toHaveBeenCalled();
        expect(host.context.toastr.error).toHaveBeenCalledWith('Could not save the lorebook, so no entries were changed. Reload it and try again.');
        expect(host.context.extension_settings.vectors).toBeUndefined();
        expect(host.context.saveSettingsDebounced).not.toHaveBeenCalled();
        expect(host.context.updateEditor).not.toHaveBeenCalled();
    });

    test('a changed editor during confirmation cannot write to its old book', async () => {
        const host = createHost(vectorBook());
        await host.context.showWorldEditor('Lore');
        const data = host.editorData;
        host.context.Popup.onShow.mockImplementation(async () => {
            await host.context.hideWorldEditor();
            return 1;
        });
        const save = jest.spyOn(host.context, 'saveWorldInfo');
        await host.context.vectorizeWorldInfoEntries('Lore', data);
        expect(save).not.toHaveBeenCalled();
        expect(data).toEqual(vectorBook());
        expect(host.context.toastr.warning).toHaveBeenCalledWith('This lorebook changed while the dialog was open. Nothing was changed; try again.');
    });

    test('replacing the same book data during confirmation warns and writes nothing', async () => {
        const host = createHost(vectorBook());
        const { context } = host;
        await context.showWorldEditor('Lore');
        const data = host.editorData;
        context.replacement = structuredClone(data);
        context.Popup.onShow.mockImplementation(async () => {
            vm.runInContext('worldInfoEditor.data = replacement', context);
            return 1;
        });
        const save = jest.spyOn(context, 'saveWorldInfo');
        await context.vectorizeWorldInfoEntries('Lore', data);
        expect(save).not.toHaveBeenCalled();
        expect(data).toEqual(vectorBook());
        expect(context.toastr.warning).toHaveBeenCalledWith('This lorebook changed while the dialog was open. Nothing was changed; try again.');
        expect(context.saveSettingsDebounced).not.toHaveBeenCalled();
    });

    test('preserves the actionable conflict message after rollback', async () => {
        const host = createHost(vectorBook());
        await host.context.showWorldEditor('Lore');
        const data = host.editorData;
        const before = structuredClone(data);
        host.books.get('Lore').entries[2].content = 'Newer remote edit';
        jest.spyOn(console, 'error').mockImplementation(() => {});
        await host.context.vectorizeWorldInfoEntries('Lore', data);
        expect(data).toEqual(before);
        expect(host.context.toastr.error).toHaveBeenCalledWith('This lorebook has changed since you opened it. Nothing was overwritten; copy your draft, then reload before saving again.');
        expect(host.context.toastr.success).not.toHaveBeenCalled();
        expect(host.context.saveSettingsDebounced).not.toHaveBeenCalled();
    });

    test('the real path setter throws on null extensions and the whole operation rolls back', async () => {
        const initial = vectorBook();
        initial.originalData.entries[2].extensions = null;
        const host = createHost(initial);
        await host.context.showWorldEditor('Lore');
        const data = host.editorData;
        const before = structuredClone(data);
        const save = jest.spyOn(host.context, 'saveWorldInfo');
        jest.spyOn(console, 'error').mockImplementation(() => {});
        await host.context.vectorizeWorldInfoEntries('Lore', data);
        expect(save).not.toHaveBeenCalled();
        expect(data).toEqual(before);
        expect(host.context.toastr.error).toHaveBeenCalledWith('Could not save the lorebook, so no entries were changed. Reload it and try again.');
        expect(host.context.toastr.success).not.toHaveBeenCalled();
        expect(host.context.saveSettingsDebounced).not.toHaveBeenCalled();
    });

    test('an imported-record update failure cannot leave partially changed entry states', async () => {
        const host = createHost(vectorBook());
        await host.context.showWorldEditor('Lore');
        const data = host.editorData;
        const before = structuredClone(data);
        const sync = host.context.setWIOriginalDataValue;
        host.context.setWIOriginalDataValue = (target, uid, key, value) => {
            if (uid === 3 && key === 'extensions.vectorized') throw new Error('Malformed imported extension record');
            sync(target, uid, key, value);
        };
        const save = jest.spyOn(host.context, 'saveWorldInfo');
        jest.spyOn(console, 'error').mockImplementation(() => {});
        await host.context.vectorizeWorldInfoEntries('Lore', data);
        expect(save).not.toHaveBeenCalled();
        expect(data).toEqual(before);
        expect(host.context.toastr.error).toHaveBeenCalled();
        expect(host.context.toastr.success).not.toHaveBeenCalled();
        expect(host.context.saveSettingsDebounced).not.toHaveBeenCalled();
    });

    test('re-entrant clicks share one dialog and one save, and a switched editor is not refreshed', async () => {
        const host = createHost(vectorBook());
        await host.context.showWorldEditor('Lore');
        const data = host.editorData;
        const held = host.hold();
        const saving = host.context.vectorizeWorldInfoEntries('Lore', data);
        await held.started.promise;
        await host.context.vectorizeWorldInfoEntries('Lore', data);
        await host.context.hideWorldEditor();
        held.result.resolve(200);
        await saving;
        expect(host.context.Popup.onShow).toHaveBeenCalledTimes(1);
        expect(host.context.fetch.mock.calls.filter(([url]) => url === '/api/worldinfo/edit')).toHaveLength(1);
        expect(host.context.updateEditor).not.toHaveBeenCalled();
    });

    test('puts the lorebook name in text nodes, not interpreted HTML', async () => {
        const host = createHost(vectorBook());
        const name = '<img src=x onerror=alert(1)>';
        host.books.set(name, vectorBook());
        await host.context.showWorldEditor(name);
        choose(host.context, {}, null);
        await host.context.vectorizeWorldInfoEntries(name, host.editorData);
        const content = host.context.Popup.instances[0].content;
        expect(content.textContent).toContain(`Entries in '${name}' will also match by meaning with Vectorization. Their keywords are kept and still work.`);
        expect(domElements(content, 'img')).toHaveLength(0);
    });
});

describe('World Info lifecycle coordination', () => {
    test('the native duplicate action copies current metadata and announces the installed replacement', async () => {
        const host = createHost();
        const { context } = host;
        context.name = 'Lore';
        context.data = await context.loadWorldInfo('Lore');
        const external = await context.loadWorldInfo('Lore');
        external.extensions.neconyan_pathfinder = { version: 1, tree: { id: 'root' } };
        await context.saveWorldInfo('Lore', external, true);
        context.data.entries[0].depth = 6;
        host.books.set('Copy', { entries: {}, extensions: { obsolete: true } });
        context.world_names.push('Copy');
        await context.loadWorldInfo('Copy');
        context.Popup.show.input.mockResolvedValue('Co/py');
        context.getFreeWorldName = () => 'Lore (1)';
        const start = source.indexOf('$(\'#world_duplicate\').off(\'click\').on(\'click\', async () => {');
        const end = source.indexOf('\n    });', start);
        const duplicate = vm.runInContext(`(${source.slice(source.indexOf('async () => {', start), end)}\n})`, context);
        await duplicate();
        const copied = host.books.get('Copy');
        expect(copied.extensions).toEqual(external.extensions);
        expect(copied.entries[0].depth).toBe(6);
        expect(copied).not.toHaveProperty('originalData');
        expect(context.worldInfoCache.get('Copy')).toEqual(copied);
        expect(context.eventSource.emit).toHaveBeenLastCalledWith(event_types.WORLDINFO_UPDATED, 'Copy', copied, { replaced: true });
    });

    test('batch file imports keep healthy native and card JSON files, report damage and escape filenames', async () => {
        const host = createHost();
        const native = book();
        const card = { spec: 'lorebook_v3', data: { name: 'Card JSON', extensions: { foreign: true }, entries: [
            { id: 4, keys: ['Card lore'], content: 'Imported card lore', extensions: { foreign: 'kept' } },
        ] } };
        const results = await host.context.importWorldInfoFiles([
            new File([JSON.stringify(native)], 'First.json'),
            new File(['not JSON'], '<Broken>.json'),
            new File([JSON.stringify(card)], 'Last.json'),
        ]);
        expect(results.map(result => result.status)).toEqual(['imported', 'failed', 'imported']);
        expect(host.books.get('First')).toEqual(native);
        expect(Object.values(host.books.get('Last').entries)[0].content).toBe('Imported card lore');
        expect(host.books.get('Last').originalData.extensions).toEqual({ foreign: true });
        const summary = host.context.callGenericPopup.mock.calls[0][0];
        expect(summary).toContain('2 imported');
        expect(summary).toContain('1 failed');
        expect(summary).toContain('&lt;Broken&gt;.json');
        expect(summary).not.toContain('<Broken>');
        expect(host.context.toastr.success).not.toHaveBeenCalled();
        expect(host.context.toastr.error).not.toHaveBeenCalled();
    });

    test('batch overwrite refusals leave the book untouched and continue to the next file', async () => {
        const host = createHost();
        host.context.checkOverwriteExistingData = jest.fn(async (_kind, names, name) => !names.includes(name));
        const results = await host.context.importWorldInfoFiles([
            new File([JSON.stringify({ entries: {} })], 'Lore.json'),
            new File([JSON.stringify(book())], 'New.json'),
            new File([JSON.stringify({ entries: {} })], 'New.json'),
        ]);
        expect(results.map(result => result.status)).toEqual(['skipped', 'imported', 'skipped']);
        expect(host.books.get('Lore')).toEqual(book());
        expect(host.books.get('New')).toEqual(book());
        expect(host.context.callGenericPopup.mock.calls[0][0]).toContain('2 skipped');
    });

    test('batch source choice opens the file picker in its click action and retains the character-card scan', async () => {
        const host = createHost();
        let options;
        host.context.POPUP_RESULT = { CUSTOM1: 1001, CUSTOM2: 1002 };
        host.context.importEmbeddedWorldInfoBatch = jest.fn(async () => {});
        const click = jest.fn();
        host.context.document.getElementById = jest.fn(() => ({ click }));
        host.context.Popup = class {
            constructor(_content, _type, _input, value) { options = value; }
            async show() { return 1002; }
        };
        await host.context.importWorldInfoBatch();
        expect(host.context.importEmbeddedWorldInfoBatch).toHaveBeenCalledTimes(1);
        expect(options.customButtons.map(button => button.text)).toEqual(['Lorebook files', 'Character cards']);
        options.customButtons[0].action();
        expect(host.context.document.getElementById).toHaveBeenCalledWith('world_import_file');
        expect(click).toHaveBeenCalledTimes(1);
    });

    test('the embedded-lorebook summary gives each count to its own translatable phrase', async () => {
        const host = createHost();
        const context = host.context;
        vm.runInContext(functionSource('importEmbeddedWorldInfoBatch'), context);
        // Stand-in translations that move the count, as a translator may.
        const phrases = { '${0} imported': 'Importiert: ${0}', '${0} overwrote existing': 'davon überschrieben: ${0}', '${0} skipped': 'übersprungen: ${0}' };
        context.t = (strings, ...values) => {
            const key = strings.reduce((text, part, index) => text + part + (index < values.length ? `\${${index}}` : ''), '');
            return (phrases[key] ?? key).replace(/\$\{(\d+)\}/g, (_match, index) => values[index]);
        };
        const candidates = [
            { chid: 0, characterName: 'Alice', bookName: 'Alice Lore', collision: true },
            { chid: 1, characterName: 'Bob', bookName: 'Bob Lore', collision: false },
        ];
        const node = () => ({ style: {}, dataset: {}, classList: { add() {} }, appendChild() {}, setAttribute() {}, addEventListener() {}, querySelectorAll: () => [] });
        context.document.createElement = () => ({ ...node(), find: () => ({ each(callback) { for (const candidate of candidates) callback.call({ data: () => candidate.chid }); } }) });
        context.getEntitiesList = () => candidates.map(candidate => ({ type: 'character', id: candidate.chid, item: { name: candidate.characterName, data: { character_book: { name: candidate.bookName } } } }));
        context.detectEmbeddedLorebookCandidates = () => candidates;
        context.POPUP_TYPE = { TEXT: 1, CONFIRM: 2 };
        context.callGenericPopup = jest.fn(async () => true);
        context.toastr.info = jest.fn();
        // Alice replaces an existing book; Bob's card turns out to have none.
        context.importEmbeddedWorldInfoForCharacter = async chid => chid === 0
            ? { chid, characterName: 'Alice', bookName: 'Alice Lore', status: 'imported', collision: true }
            : { chid, characterName: 'Bob', bookName: '', status: 'skipped', collision: false };
        await context.importEmbeddedWorldInfoBatch();
        const summary = context.callGenericPopup.mock.calls[1][0];
        expect(summary).toContain('<div>Importiert: 1, davon überschrieben: 1, übersprungen: 1.</div>');
    });

    test('converted card imports publish and cache the installed native data, not the old book', async () => {
        const host = createHost();
        await host.context.loadWorldInfo('Lore');
        const characterBook = {
            extensions: { foreign: true, neconyan_pathfinder: { version: 1, tree: { id: 'root' } } },
            entries: [{ id: 42, content: 'Imported', extensions: { neconyan_pathfinder: { version: 1, nodeId: 'root' } } }],
        };
        await host.context.importWorldInfo(new File([JSON.stringify({ spec: 'lorebook_v3', data: characterBook })], 'Lore.json'));
        const saved = host.books.get('Lore');
        expect(saved.entries[0]).toMatchObject({ uid: 0, content: 'Imported', extensions: characterBook.entries[0].extensions });
        expect(saved.extensions).toEqual(characterBook.extensions);
        expect(saved.originalData).toEqual(characterBook);
        expect(host.context.worldInfoCache.get('Lore')).toEqual(saved);
        expect(host.context.eventSource.emit).toHaveBeenLastCalledWith(event_types.WORLDINFO_UPDATED, 'Lore', saved, { replaced: true });
    });

    test.each([
        ['Apply fixes and import', 'AFFIRMATIVE', [7, 8]],
        ['Import as-is', 'CUSTOM1', ['7', 7]],
    ])('broken entry ids are listed before import: %s', async (_label, choice, uids) => {
        const host = createHost();
        const shown = [];
        const element = () => ({ textContent: '', className: '', children: [], setAttribute() {}, append(...items) { this.children.push(...items); } });
        host.context.document = { activeElement: null, createElement: element };
        host.context.POPUP_TYPE = { TEXT: 1, CONFIRM: 2 };
        host.context.POPUP_RESULT = { AFFIRMATIVE: 1, CUSTOM1: 1001 };
        host.context.Popup = class { constructor(content, type, _text, options) { shown.push({ content, type, options }); } async show() { return host.context.POPUP_RESULT[choice]; } };
        const broken = { entries: { 0: { uid: '7', content: 'Tavern', comment: 'Tavern' }, 1: { uid: 7, content: 'Inn', comment: 'Inn' } } };
        await host.context.importWorldInfo(new File([JSON.stringify(broken)], 'Lore.json'));
        expect(shown).toHaveLength(1);
        const [, , list] = shown[0].content.children;
        expect(list.children.map(item => item.textContent)).toEqual(['Tavern: id "7" → 8', 'Inn: slot "1" → "7"']);
        expect(shown[0].options.customButtons[0].text).toBe('Import as-is');
        expect(Object.values(host.books.get('Lore').entries).map(entry => entry.uid).sort()).toEqual(uids);
    });

    test('a save redirected by rename also honours a subsequent target deletion block', async () => {
        const host = createHost();
        const releaseRename = host.context.blockWorldInfoSaves('Lore');
        const releaseDelete = host.context.blockWorldInfoSaves('Renamed');
        const saving = host.context.saveWorldInfo('Lore', book(), true);
        releaseRename('Renamed');
        await Promise.resolve();
        releaseDelete(null);
        await expect(saving).resolves.toBeNull();
        expect(host.context.fetch).not.toHaveBeenCalled();
    });

    test('replacement flushes a queued native edit before installing new data, with no later resurrection', async () => {
        jest.useFakeTimers();
        const host = createHost();
        const data = await host.context.loadWorldInfo('Lore');
        data.entries[0].depth = 8;
        await host.context.saveWorldInfo('Lore', data);
        const replacement = { entries: { 7: { uid: 7, content: 'Replacement' } } };
        await host.context.replaceWorldInfoData('Lore', replacement);
        jest.runOnlyPendingTimers();
        expect(host.books.get('Lore')).toEqual(replacement);
        expect(host.context.worldInfoCache.get('Lore')).toEqual(replacement);
        expect(host.context.fetch.mock.calls.filter(([url]) => url === '/api/worldinfo/edit')).toHaveLength(2);
        expect(host.context.eventSource.emit).toHaveBeenLastCalledWith(event_types.WORLDINFO_UPDATED, 'Lore', replacement, { replaced: true });
    });

    test('rename keeps newer external data and retargets a blocked save to its committed name', async () => {
        const host = createHost();
        const staleEditor = await host.context.loadWorldInfo('Lore');
        const external = await host.context.loadWorldInfo('Lore');
        external.extensions.neconyan_pathfinder = { version: 1, tree: { id: 'root' } };
        await host.context.saveWorldInfo('Lore', external, true);
        const held = host.hold('/api/worldinfo/rename');
        const renaming = host.context.renameWorldInfo('Lore', staleEditor);
        await held.started.promise;
        staleEditor.entries[0].depth = 9;
        const saving = host.context.saveWorldInfo('Lore', staleEditor, true);
        held.result.resolve(200);
        await renaming;
        await expect(saving).resolves.toBe('Renamed');
        expect(host.books.has('Lore')).toBe(false);
        expect(host.context.worldInfoCache.has('Lore')).toBe(false);
        expect(host.books.get('Renamed')).toMatchObject({ entries: { 0: { depth: 9 } }, extensions: external.extensions });
        expect(host.context.eventSource.emit).toHaveBeenCalledWith(event_types.WORLDINFO_RENAMED, 'Lore', 'Renamed');
    });

    test('rename and delete pass the server report on Notebook links to the link cleanup', async () => {
        const host = createHost();
        const data = await host.context.loadWorldInfo('Lore');
        await host.context.renameWorldInfo('Lore', data);
        expect(host.context.updateWorldInfoLinks).toHaveBeenCalledWith('Lore', 'Renamed', { links: 1, notebooks: ['nb'], skipped: [] });
        await host.context.deleteWorldInfo('Renamed');
        expect(host.context.unlinkDeletedWorldInfo).toHaveBeenCalledWith('Renamed', { links: 2, notebooks: ['nb'], skipped: [] }, { litterboxId: undefined, global: false });
    });

    test.each(['delete', 'replace', 'import'])('%s discards blocked saves and publishes only installed data', async operation => {
        const host = createHost();
        await host.context.showWorldEditor('Lore');
        const staleEditor = host.editorData;
        const replacement = { entries: { 9: { uid: 9, content: 'Replacement' } }, extensions: { new: true } };
        const held = host.hold(`/api/worldinfo/${operation === 'replace' ? 'edit' : operation}`);
        const observed = [];
        host.context.eventSource.emit.mockImplementation(async (event, name, data, details) => {
            if (event === event_types.WORLDINFO_DELETED) observed.push(host.context.worldInfoCache.has(name));
            if (details?.replaced) observed.push(await host.context.loadWorldInfo(name));
        });
        const changing = operation === 'delete' ? host.context.deleteWorldInfo('Lore')
            : operation === 'replace' ? host.context.replaceWorldInfoData('Lore', replacement)
                : host.context.importWorldInfo(new File([JSON.stringify(replacement)], 'Lore.json'));
        await held.started.promise;
        staleEditor.entries[0].depth = 99;
        const saving = host.context.saveWorldInfo('Lore', staleEditor, true);
        held.result.resolve(200);
        await changing;
        await expect(saving).resolves.toBeNull();
        expect(host.books.get('Lore')).toEqual(operation === 'delete' ? undefined : replacement);
        expect(observed).toEqual(operation === 'delete' ? [false] : [replacement]);
        const calls = host.context.eventSource.emit.mock.calls;
        expect(calls).toEqual(operation === 'delete'
            ? [[event_types.WORLDINFO_DELETED, 'Lore']]
            : [[event_types.WORLDINFO_UPDATED, 'Lore', replacement, { replaced: true }]]);
    });

    test.each(['rename', 'delete', 'replace', 'import'])('failed %s does not announce success or discard waiting edits', async operation => {
        jest.spyOn(console, 'error').mockImplementation(() => {});
        const host = createHost();
        const data = await host.context.loadWorldInfo('Lore');
        const held = host.hold(`/api/worldinfo/${operation === 'replace' ? 'edit' : operation}`);
        const changing = operation === 'rename' ? host.context.renameWorldInfo('Lore', data)
            : operation === 'delete' ? host.context.deleteWorldInfo('Lore')
                : operation === 'replace' ? host.context.replaceWorldInfoData('Lore', { entries: {} })
                    : host.context.importWorldInfo(new File(['{"entries":{}}'], 'Lore.json'));
        const settled = changing.catch(error => error);
        await held.started.promise;
        data.entries[0].depth = 17;
        const saving = host.context.saveWorldInfo('Lore', data, true);
        held.result.resolve(500);
        expect((await settled)?.message).toBe(operation === 'replace' ? 'World Info save failed with status 500' : undefined);
        await expect(saving).resolves.toBe('Lore');
        expect(host.books.get('Lore').entries[0].depth).toBe(17);
        expect(host.context.eventSource.emit.mock.calls.every(([event, , , details]) => event === event_types.WORLDINFO_UPDATED && !details?.replaced)).toBe(true);
    });

    test.each(['delete', 'replace'])('a delayed read cannot resurrect data after %s', async operation => {
        const host = createHost();
        const held = host.hold('/api/worldinfo/get');
        const reading = host.context.loadWorldInfo('Lore');
        await held.started.promise;
        const replacement = { entries: {} };
        if (operation === 'delete') await host.context.deleteWorldInfo('Lore');
        else await host.context.replaceWorldInfoData('Lore', replacement);
        held.result.resolve(200);
        await expect(reading).resolves.toEqual(operation === 'delete' ? null : replacement);
        expect(host.context.worldInfoCache.get('Lore')).toEqual(operation === 'delete' ? undefined : replacement);
    });
});

describe('global lorebook selection', () => {
    function createSelectionHost() {
        const host = createHost();
        const { context } = host;
        Object.assign(context, {
            // The delayed save has to be the app's own: a private timer would take its place here.
            saveSettingsLater: jest.fn(), debounce: () => jest.fn(),
            isTrueBoolean: value => value === 'true',
            getWIElement: () => ({ length: 1, text: () => 'Lore', prop: () => {} }),
            world_info_depth: 2, world_info_min_activations: 0, world_info_min_activations_depth_max: 0,
            world_info_budget: 25, world_info_include_names: true, world_info_recursive: false,
            world_info_overflow_alert: false, world_info_case_sensitive: false, world_info_match_whole_words: false,
            world_info_character_strategy: 1, world_info_budget_cap: 0, world_info_use_group_scoring: false,
            world_info_max_recursion_steps: 0, world_info_natural: {},
        });
        const picker = { value: [], val(next) { if (arguments.length) { this.value = next; return this; } return this.value; }, trigger() { return this; } };
        context.$ = () => picker;
        vm.runInContext([
            source.slice(source.indexOf('const saveSettingsDebounced'), source.indexOf('const sortFn')),
            functionSource('getWorldInfoSettings'),
            functionSource('onWorldInfoChange'),
        ].join('\n'), context);
        return { context, picker };
    }

    test.each([
        ['the dropdown', [], ({ context, picker }) => { picker.value = ['0']; context.onWorldInfoChange('__notSlashCommand__'); }, ['Lore']],
        ['/world with no name', ['Lore'], ({ context }) => context.onWorldInfoChange({}, ''), []],
        ['/world with a name', [], ({ context }) => context.onWorldInfoChange({}, 'Lore'), ['Lore']],
    ])('a change through %s is in the settings and marks them changed at once', (_path, before, change, expected) => {
        const host = createSelectionHost();
        // Separate arrays, as a change made in place would otherwise show through a shared one.
        host.context.selected_world_info = [...before];
        host.context.world_info = { globalSelect: [...before] };

        change(host);

        expect(host.context.getWorldInfoSettings().world_info.globalSelect).toEqual(expected);
        expect(host.context.saveSettingsLater).toHaveBeenCalledTimes(1);
    });
});

describe('lorebooks read for a prompt scan', () => {
    function createScanHost() {
        const host = createHost();
        const { context } = host;
        const copies = jest.fn(structuredClone);
        Object.assign(context, {
            METADATA_KEY: 'world_info', selected_world_info: ['Lore'], structuredClone: copies,
            world_info_character_strategy: 0, world_info_insertion_strategy: {},
            getCharacterLore: async () => [], getChatLore: async () => [], getPersonaLore: async () => [],
            prepareWorldInfoEntries: ({ globalLore }) => globalLore,
        });
        vm.runInContext(['getWorldEntries', 'getGlobalLore', 'getSortedEntries'].map(name => functionSource(name)).join('\n'), context);
        return { ...host, copies };
    }

    test('a book already in memory is copied once, and once more for the entries handed out', async () => {
        const { context, copies } = createScanHost();
        await context.getSortedEntries();
        copies.mockClear();
        await context.getSortedEntries();
        expect(copies).toHaveBeenCalledTimes(2);
    });

    test('an extension changing scanned entries never reaches the shared book', async () => {
        const { context, books } = createScanHost();
        const before = structuredClone(books.get('Lore'));
        context.eventSource.emit = jest.fn(async (_type, { globalLore }) => {
            for (const entry of globalLore) {
                entry.content = 'Changed by an extension';
                entry.key?.push('extra');
            }
        });
        const [entry] = await context.getSortedEntries();
        entry.content = 'Changed after the scan';
        expect(context.eventSource.emit).toHaveBeenCalled();
        expect(await context.loadWorldInfo('Lore')).toEqual(before);
    });

    test('a book first read by a scan can still be edited, and still refuses a newer copy on the server', async () => {
        const { context, books } = createScanHost();
        await context.getSortedEntries();
        const draft = await context.loadWorldInfo('Lore');
        draft.entries[0].content = 'My edit';
        await context.saveWorldInfo('Lore', draft, true);
        expect(books.get('Lore').entries[0].content).toBe('My edit');

        await context.getSortedEntries();
        const stale = await context.loadWorldInfo('Lore');
        stale.entries[0].content = 'My second edit';
        books.get('Lore').entries[0].content = 'Written elsewhere';
        await expect(context.saveWorldInfo('Lore', stale, true)).rejects.toMatchObject({ status: 409 });
        expect(books.get('Lore').entries[0].content).toBe('Written elsewhere');
    });
});

/* global globalThis */
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import fs from 'node:fs';
import { load } from 'cheerio';
import { assembleLocaleData } from '../public/scripts/locale-assembly.js';
import { formatLocaleSlots } from '../public/scripts/localization-format.js';
import { normalizeLanguageList, normalizeLocaleId } from '../public/scripts/page-locale.js';

// The real public/scripts/i18n.js, run in Node with its imports mocked and the few browser objects it touches replaced
// by small stand-ins. These tests cover how the two tables are loaded and read: a 'scoped.' key is looked up in the
// scoped table only, every other key in the matching dictionary, and each table alone is enough to count as loaded.
// The assembly itself is covered by tests/locale-scoped-keys.node.js. The in-app check happens in stage 4.

const PORTUGUESE = [{ lang: 'pt-br', display: 'Português (Brasil)' }];
const FILES = {
    'pt-br.json': { Open: 'Abrir', Close: 'Fechar' },
    'neconyan/en-aliases.json': { 'old.symbolic': 'Plain English', 'scoped.x.short': 'Completed', 'scoped.x.template': 'Message ${0}, image ${1}' },
    'neconyan/pt-br.json': {
        'old.symbolic': 'Inglês simples',
        'scoped.x.short': 'Concluído',
        'scoped.x.template': 'Mensagem ${0}, imagem ${1}',
        'scoped.x.title': 'Título',
        'scoped.x.empty': '',
    },
};
const SCOPED_ONLY = { 'pt-br.json': {}, 'neconyan/pt-br.json': { 'scoped.x.short': 'Concluído', 'scoped.x.title': 'Título' } };
const DICTIONARY_ONLY = { 'pt-br.json': { Open: 'Abrir' }, 'neconyan/pt-br.json': {} };

class FakeElement {
    constructor(attributes = {}, text = '') {
        this.nodeType = 1;
        this.attributes = { ...attributes };
        this.textContent = text;
        this.isConnected = true;
        this.parentElement = null;
    }
    getAttribute(name) { return Object.hasOwn(this.attributes, name) ? this.attributes[name] : null; }
    hasAttribute(name) { return Object.hasOwn(this.attributes, name); }
    setAttribute(name, value) { this.attributes[name] = value; }
    querySelectorAll() { return []; }
}

class FakeDocument {
    constructor() { this.documentElement = {}; }
    querySelectorAll() { return []; }
}

const element = (key, text = '', attributes = {}) => new FakeElement({ 'data-i18n': key, ...attributes }, text);

// Just enough of jQuery for applyLocale() and getMissingTranslations(): the page's data-i18n elements are `page.elements`.
function createJquery(page) {
    const wrap = items => ({
        each(callback) {
            items.forEach((item, index) => callback.call(item, index, item));
            return this;
        },
        find: selector => wrap(selector === '[data-i18n]' ? page.elements : []),
        get: index => items[index],
        on: jest.fn(),
        data: name => items[0].getAttribute(`data-${name}`),
        attr: name => items[0].getAttribute(name),
        text: () => items[0].textContent,
    });
    return target => wrap(typeof target === 'string' ? [] : [target]);
}

function installPage({ tracking = false } = {}) {
    const page = { document: new FakeDocument(), elements: [], observers: [] };
    globalThis.Document = FakeDocument;
    globalThis.Element = FakeElement;
    globalThis.Node = { ELEMENT_NODE: 1, TEXT_NODE: 3 };
    globalThis.document = page.document;
    globalThis.MutationObserver = class {
        constructor(callback) { page.observers.push(callback); }
        observe() {}
    };
    globalThis.$ = createJquery(page);
    globalThis.toastr = { success: jest.fn(), info: jest.fn(), warning: jest.fn() };
    globalThis.localStorage = { getItem: key => (tracking && key === 'trackDynamicTranslate' ? 'true' : null), setItem: jest.fn() };
    return page;
}

function installFetch({ languages, files, failing }) {
    const ok = data => ({ ok: true, json: async () => data });
    globalThis.fetch = jest.fn(async url => {
        const name = String(url).replace(/^\.?\/?locales\//, '');
        if (failing.includes(name)) throw new TypeError('Failed to fetch');
        if (name === 'lang.json') return ok(languages);
        return Object.hasOwn(files, name) ? ok(files[name]) : { ok: false, json: async () => ({}) };
    });
}

function registerMocks(locale) {
    const mocks = {
        localizeControls: jest.fn(),
        localizeString: jest.fn((text, dictionary) => dictionary[text] ?? text),
        registerDebugFunction: jest.fn(),
        updateSecretDisplay: jest.fn(),
    };
    jest.unstable_mockModule('../public/scripts/page-locale.js', () => ({
        BROWSER_LANGUAGE: 'browser',
        addLanguageOptions: jest.fn(),
        browserLanguages: jest.fn(() => []),
        initialLanguageChoice: jest.fn(() => ({ locale, suggested: locale, prompt: false, record: null })),
        isNewLanguageInstallation: jest.fn(() => false),
        normalizeLanguageList,
        normalizeLocaleId,
        readLanguageChoice: jest.fn(() => null),
        saveLanguagePreference: jest.fn(),
        storedLanguage: jest.fn(() => null),
        writeLanguageChoice: jest.fn(),
    }));
    jest.unstable_mockModule('../public/scripts/power-user.js', () => ({ registerDebugFunction: mocks.registerDebugFunction }));
    jest.unstable_mockModule('../public/scripts/secrets.js', () => ({ updateSecretDisplay: mocks.updateSecretDisplay }));
    jest.unstable_mockModule('../public/scripts/ui-localization.js', () => ({
        discardLocaleProvenance: jest.fn(),
        localizeControls: mocks.localizeControls,
        localizeString: mocks.localizeString,
        rememberLocalizedAttribute: jest.fn(),
        serializeLocalizedControls: jest.fn(),
    }));
    return mocks;
}

// Imports a fresh i18n.js. It does not call initLocales(), so a test can look things up before loading.
async function importI18n({ locale = 'pt-br', languages = PORTUGUESE, files = FILES, failing = [], tracking = false } = {}) {
    const page = installPage({ tracking });
    installFetch({ languages, files, failing });
    const mocks = registerMocks(locale);
    const i18n = await import('../public/scripts/i18n.js');
    return { i18n, page, mocks };
}

async function loadI18n(options) {
    const loaded = await importI18n(options);
    await loaded.i18n.initLocales({});
    return loaded;
}

describe('scoped key lookups', () => {
    beforeEach(() => {
        jest.resetModules();
        jest.spyOn(console, 'log').mockImplementation(() => {});
        jest.spyOn(console, 'warn').mockImplementation(() => {});
        jest.spyOn(console, 'table').mockImplementation(() => {});
    });

    afterEach(() => {
        jest.restoreAllMocks();
        for (const name of ['Document', 'Element', 'Node', 'document', 'MutationObserver', '$', 'toastr', 'localStorage', 'fetch']) delete globalThis[name];
    });

    describe('translate', () => {
        test('a scoped route can opt into an approved exact fallback only when its scoped entry is absent', async () => {
            const { i18n } = await loadI18n();
            i18n.addLocaleData('pt-br', {
                'Shared English': 'Ordinary value',
                'scoped.test.distinct': 'Scoped value',
                'scoped.test.identity': 'Shared English',
                'scoped.test.empty': '',
                'Empty ordinary': '',
            });
            const english = 'Shared English';
            const compatibility = { fallbackKey: english };
            expect(i18n.translate(english, 'scoped.test.distinct', compatibility)).toBe('Scoped value');
            expect(i18n.translate(english, 'scoped.test.identity', compatibility)).toBe(english);
            expect(i18n.translate(english, 'scoped.test.empty', compatibility)).toBe(english);
            expect(i18n.translate(english, 'scoped.test.absent', compatibility)).toBe('Ordinary value');
            expect(i18n.translate(english, 'scoped.test.absent', { fallbackKey: 'Empty ordinary' })).toBe(english);
            expect(i18n.translate(english, 'scoped.test.absent', { fallbackKey: 'scoped.test.distinct' })).toBe(english);
            expect(i18n.translate(english, 'ordinary.missing', compatibility)).toBe(english);
            expect(i18n.translate(english, 'scoped.test.absent')).toBe(english);
            expect(i18n.translate(english)).toBe('Ordinary value');
        });

        test('M125 callers keep installed Turkish frames and interpolate opaque values', async () => {
            const locale = 'tr-tr';
            const readLocale = file => JSON.parse(fs.readFileSync(new URL(`../public/locales/${file}`, import.meta.url), 'utf8'));
            const files = {
                'tr-tr.json': readLocale('tr-tr.json'),
                'neconyan/tr-tr.json': readLocale('neconyan/tr-tr.json'),
                'neconyan/en-aliases.json': readLocale('neconyan/en-aliases.json'),
            };
            const { i18n } = await loadI18n({ locale, languages: readLocale('lang.json'), files });
            const name = 'Main $& ${1}';
            const type = 'data $& ${0}';
            const witness = [
                ['user.js', 'scoped.passkeys.added_and_used', 'Added ${0}, last used ${1}', ['28 Nov', '29 Nov'], '28 Nov eklendi, son kullanım 29 Nov'],
                ['user.js', 'scoped.passkeys.remove_named', 'Remove ${0}', [name], `${name} öğesini kaldırın`],
                ['power-user.js', 'scoped.accent_profiles.apply_title', 'Apply ${0}', [name], `Uygula: ${name}`],
                ['creator/index.js', 'scoped.creator.add_tags', 'Add tags', [], 'Etiket ekle'],
                ['creator/interview.js', 'scoped.creator.edit_collaborator_named', 'Edit ${0} details', [name], `${name} ayrıntılarını düzenle`],
                ['notebooks/notes-panels.js', 'scoped.notebooks.lore_published_at', 'Published ${0}', ['28 Nov'], 'Yayımlanma: 28 Nov'],
                ['neconyan-conversation/settings-panel.js', 'scoped.conversation.schedule_updated', 'Updated ${0}', ['28 Nov'], 'Güncellendi: 28 Nov'],
                ['extensions/third-party/MacroEnhanced/src/help/reference-ui.js', 'scoped.macro_enhanced.returns_type', 'Returns ${0}', [type], `Dönüş değeri: ${type}`],
                ['extensions/third-party/Neconyan-Regex-Agent-Themes/src/ui.js', 'scoped.regex_themes.preview', 'Preview ${0}', [name], `Önizle: ${name}`],
                ['extensions/quick-reply/src/ui/quick-reply-helpers.js', 'scoped.quick_reply.insert_macro', 'Insert ${0}', ['{{user}}'], 'Ekle: {{user}}'],
                ['neconyan-lorebook-tools.js', 'scoped.lorebook_health.note_tally', '${0} notes', [2], '2 not'],
            ];
            for (const [path, key, english, values, expected] of witness) {
                const source = fs.readFileSync(new URL(`../public/scripts/${path}`, import.meta.url), 'utf8');
                const calls = Array.from(source.matchAll(/translate\(\s*'([^']+)',\s*'(scoped\.[^']+)',\s*\{\s*fallbackKey:\s*'([^']+)'\s*\}/g));
                const call = calls.find(([, , candidate]) => candidate === key);
                expect(call?.slice(1)).toEqual([english, key, english]);
                expect(formatLocaleSlots(i18n.translate(english, key, { fallbackKey: english }), ...values)).toBe(expected);
            }
        });

        test('a scoped key reads the scoped table, and a plain key reads the matching dictionary', async () => {
            const { i18n } = await loadI18n();

            expect(i18n.getCurrentLocale()).toBe('pt-br');
            expect(i18n.translate('Open')).toBe('Abrir');
            expect(i18n.translate('Completed', 'scoped.x.short')).toBe('Concluído');
            expect(i18n.translate('Message ${0}, image ${1}', 'scoped.x.template')).toBe('Mensagem ${0}, imagem ${1}');
            expect(i18n.translate('scoped.x.short')).toBe('Concluído');
            // The English caption of a scoped key finds nothing: it is not an alias of the key.
            expect(i18n.translate('Completed')).toBe('Completed');
            expect(i18n.translate('Message ${0}, image ${1}')).toBe('Message ${0}, image ${1}');
            // A symbolic key from the catalogue is still aliased under its English text.
            expect(i18n.translate('Plain English')).toBe('Inglês simples');
        });

        test('a scoped key with no entry returns the English text', async () => {
            const { i18n } = await loadI18n();

            expect(i18n.translate('Nothing here', 'scoped.x.unknown')).toBe('Nothing here');
            expect(i18n.translate('Unknown')).toBe('Unknown');
            // An empty value counts as no translation, as it does for every other key.
            expect(i18n.translate('Empty', 'scoped.x.empty')).toBe('Empty');
        });

        test('the t tag keeps reading the matching dictionary only', async () => {
            const { i18n } = await loadI18n({ files: { ...FILES, 'pt-br.json': { 'Open ${0}': 'Abrir ${0}' } } });

            const name = 'chat';
            expect(i18n.t`Open ${name}`).toBe('Abrir chat');
        });

        test('a lookup made before loading returns the English text', async () => {
            const { i18n } = await importI18n();

            expect(i18n.translate('Completed', 'scoped.x.short')).toBe('Completed');
            expect(i18n.translate('Open')).toBe('Open');
            expect(i18n.getCurrentLocale()).toBe('en');
        });

        test('data in the scoped table alone is enough: scoped keys translate and plain keys stay English', async () => {
            const { i18n } = await loadI18n({ files: SCOPED_ONLY });

            expect(i18n.getCurrentLocale()).toBe('pt-br');
            expect(globalThis.document.documentElement.lang).toBe('pt-br');
            expect(i18n.translate('Completed', 'scoped.x.short')).toBe('Concluído');
            expect(i18n.translate('Open')).toBe('Open');
        });

        test('data in the matching dictionary alone is enough: plain keys translate and scoped keys stay English', async () => {
            const { i18n } = await loadI18n({ files: DICTIONARY_ONLY });

            expect(i18n.getCurrentLocale()).toBe('pt-br');
            expect(i18n.translate('Open')).toBe('Abrir');
            expect(i18n.translate('Completed', 'scoped.x.short')).toBe('Completed');
        });

        test('with no data in either table the interface falls back to English', async () => {
            const { i18n } = await loadI18n({ files: {} });

            expect(i18n.getCurrentLocale()).toBe('en');
            expect(globalThis.document.documentElement.lang).toBe('en');
            expect(i18n.translate('Completed', 'scoped.x.short')).toBe('Completed');
        });

        test.each([
            ['the dictionary', 'pt-br.json'],
            ['the catalogue', 'neconyan/en-aliases.json'],
            ['the supplement', 'neconyan/pt-br.json'],
        ])('a failed fetch of %s clears both tables and shows English everywhere, scoped lookups included', async (_name, failing) => {
            const { i18n, mocks, page } = await loadI18n({ failing: [failing] });

            expect(i18n.getCurrentLocale()).toBe('en');
            expect(globalThis.document.documentElement.lang).toBe('en');
            expect(console.warn).toHaveBeenCalledWith('Dictionary unavailable; using English.', expect.any(TypeError));
            for (const [english, key] of [['Completed', 'scoped.x.short'], ['Open', 'Open'], ['Title', 'scoped.x.title']]) {
                expect(i18n.translate(english, key)).toBe(english);
            }
            // The page is left as the markup wrote it: nothing is applied, and the observer stays quiet.
            const caption = element('scoped.x.short', 'Completed');
            page.elements.push(caption);
            i18n.applyLocale();
            page.observers[0]([{ addedNodes: [caption], attributeName: null, target: caption }]);
            expect(caption.textContent).toBe('Completed');
            expect(mocks.localizeControls).not.toHaveBeenCalled();
            // Both tables exist but are empty, so data added later is accepted into either one.
            i18n.addLocaleData('en', { 'scoped.x.late': 'Tarde', Late: 'Tarde também' });
            expect(i18n.translate('Late', 'scoped.x.late')).toBe('Tarde');
            expect(i18n.translate('Late')).toBe('Tarde também');
        });

        test('the English interface returns the English text for every scoped key', async () => {
            const { i18n } = await loadI18n({ locale: 'en' });

            expect(i18n.getCurrentLocale()).toBe('en');
            expect(globalThis.fetch.mock.calls.map(([url]) => String(url))).toEqual(['/locales/lang.json']);
            expect(i18n.translate('Completed', 'scoped.x.short')).toBe('Completed');
            expect(i18n.translate('Open')).toBe('Open');
        });

        test('an English dictionary that is loaded ignores a scoped entry it should not hold', async () => {
            const english = { lang: 'en', display: 'English' };
            const { i18n } = await loadI18n({
                locale: 'en', languages: [english, ...PORTUGUESE], files: { 'en.json': { Open: 'Opened', 'scoped.x.short': 'Stray' } },
            });

            expect(i18n.getCurrentLocale()).toBe('en');
            expect(i18n.translate('Open')).toBe('Opened');
            expect(i18n.translate('Completed', 'scoped.x.short')).toBe('Completed');
            expect(globalThis.fetch.mock.calls.map(([url]) => String(url))).toEqual(['/locales/lang.json', './locales/en.json']);
        });
    });

    describe('data-i18n elements', () => {
        test('a nested insertion localises each connected subtree once and ignores removed nodes', async () => {
            const { page, mocks } = await loadI18n();
            mocks.localizeControls.mockClear();
            const panel = new FakeElement();
            const child = element('Open', 'Open');
            child.parentElement = panel;
            panel.querySelectorAll = () => [child];
            const removed = element('Open', 'Open');
            removed.isConnected = false;
            page.observers[0]([
                { addedNodes: [panel, removed] },
                { addedNodes: [child, child] },
                { addedNodes: [{ nodeType: 3, parentElement: child }, { nodeType: 3, parentElement: child }] },
            ]);
            expect(child.textContent).toBe('Abrir');
            expect(removed.textContent).toBe('Open');
            expect(mocks.localizeControls).toHaveBeenCalledTimes(1);
            expect(mocks.localizeControls.mock.calls[0][0]).toBe(panel);
        });

        test('replacing text does not reapply a parent data-i18n key', async () => {
            const { page, mocks } = await loadI18n();
            mocks.localizeControls.mockClear();
            const parent = element('Open', 'Updated caption');
            page.observers[0]([{ addedNodes: [{ nodeType: 3, parentElement: parent }] }]);
            expect(parent.textContent).toBe('Updated caption');
            expect(mocks.localizeControls).toHaveBeenCalledTimes(1);
        });

        test('a scoped key sets text or an attribute from the scoped table, in any position of a multi-key list', async () => {
            const { i18n, page } = await loadI18n();
            const text = element('scoped.x.short', 'Completed');
            const attribute = element('[title]scoped.x.title', 'Body', { title: 'Title' });
            const both = element('[title]Open;scoped.x.short', 'Completed', { title: 'Open' });
            const empty = element('scoped.x.empty', 'Kept English?');
            page.elements.push(text, attribute, both, empty);
            i18n.applyLocale();

            expect(text.textContent).toBe('Concluído');
            expect(attribute.getAttribute('title')).toBe('Título');
            expect(attribute.textContent).toBe('Body');
            expect(both.getAttribute('title')).toBe('Abrir');
            expect(both.textContent).toBe('Concluído');
            // An empty value is applied, as it is for a plain key.
            expect(empty.textContent).toBe('');
        });

        test('a plain key still reads the matching dictionary, and the English text of a scoped key matches nothing', async () => {
            const { i18n, page } = await loadI18n();
            const plain = element('Open', 'Open');
            const alias = element('Plain English', 'Plain English');
            const english = element('Completed', 'Completed');
            const unknown = element('scoped.x.unknown', 'Left as written');
            page.elements.push(plain, alias, english, unknown);
            i18n.applyLocale();

            expect(plain.textContent).toBe('Abrir');
            expect(alias.textContent).toBe('Inglês simples');
            expect(english.textContent).toBe('Completed');
            expect(unknown.textContent).toBe('Left as written');
        });

        test('with data only in the scoped table the page is still applied, and the localiser gets an empty dictionary', async () => {
            const { i18n, mocks, page } = await loadI18n({ files: SCOPED_ONLY });
            const text = element('scoped.x.short', 'Completed');
            const plain = element('Open', 'Open');
            page.elements.push(text, plain);
            i18n.applyLocale();

            expect(text.textContent).toBe('Concluído');
            expect(plain.textContent).toBe('Open');
            expect(mocks.localizeControls).toHaveBeenLastCalledWith(page.document, {});
        });

        test('with data only in the matching dictionary a scoped key keeps its markup text', async () => {
            const { i18n, page } = await loadI18n({ files: DICTIONARY_ONLY });
            const text = element('scoped.x.short', 'Completed');
            const plain = element('Open', 'Open');
            page.elements.push(text, plain);
            i18n.applyLocale();

            expect(text.textContent).toBe('Completed');
            expect(plain.textContent).toBe('Abrir');
        });

        test('the observer translates added and changed elements from either table once either has data', async () => {
            const { page } = await loadI18n({ files: SCOPED_ONLY });
            const added = element('scoped.x.short', 'Completed');
            const changed = element('[title]scoped.x.title', '', { title: 'Title' });
            page.observers[0]([
                { addedNodes: [added], attributeName: null, target: added },
                { addedNodes: [], attributeName: 'data-i18n', target: changed },
            ]);

            expect(added.textContent).toBe('Concluído');
            expect(changed.getAttribute('title')).toBe('Título');
        });
    });

    describe('what the run-time localiser reads', () => {
        test('the localiser and localizeMessage get the matching dictionary, with no scoped key and no scoped alias in it', async () => {
            const { i18n, mocks, page } = await loadI18n();
            const [root, dictionary] = mocks.localizeControls.mock.calls[0];

            expect(root).toBe(page.document);
            expect(Object.keys(dictionary).sort()).toEqual(['Close', 'Open', 'Plain English', 'old.symbolic']);
            expect(i18n.localizeMessage('Completed')).toBe('Completed');
            expect(i18n.localizeMessage('Open')).toBe('Abrir');
            expect(mocks.localizeString.mock.calls.every(([, used]) => used === dictionary)).toBe(true);
        });

        test('localizeMessage returns the text as written before loading', async () => {
            const { i18n } = await importI18n();

            expect(i18n.localizeMessage('Open')).toBe('Open');
            expect(i18n.localizeMessage(undefined)).toBe('');
        });
    });

    describe('addLocaleData', () => {
        test('a scoped key goes to the scoped table and a plain key to the dictionary, and nothing is overridden', async () => {
            const { i18n, mocks } = await loadI18n();
            i18n.addLocaleData('pt-br', {
                'scoped.x.new': 'Novo', 'scoped.x.short': 'Override?', Extra: 'Extra pt', Open: 'Override?',
            });

            expect(i18n.translate('New', 'scoped.x.new')).toBe('Novo');
            expect(i18n.translate('Extra')).toBe('Extra pt');
            expect(i18n.translate('Completed', 'scoped.x.short')).toBe('Concluído');
            expect(i18n.translate('Open')).toBe('Abrir');
            // The scoped addition is not reachable through the matching dictionary.
            i18n.applyLocale();
            const dictionary = mocks.localizeControls.mock.calls.at(-1)[1];
            expect(Object.hasOwn(dictionary, 'scoped.x.new')).toBe(false);
            expect(Object.hasOwn(dictionary, 'New')).toBe(false);
            expect(Object.hasOwn(dictionary, 'Extra')).toBe(true);
        });

        test('data for another language, or added before loading, is ignored', async () => {
            const before = await importI18n();
            before.i18n.addLocaleData('pt-br', { 'scoped.x.new': 'Novo' });
            expect(console.warn).toHaveBeenCalledWith('Localization data not loaded yet. Additional data will not be added.');
            expect(before.i18n.translate('New', 'scoped.x.new')).toBe('New');

            jest.resetModules();
            const { i18n } = await loadI18n();
            i18n.addLocaleData('de-de', { 'scoped.x.new': 'Neu' });
            expect(i18n.translate('New', 'scoped.x.new')).toBe('New');
        });

        test.each([['PT-pt', 'pt-br'], ['pt-br', 'PT-pt']])('first registration wins for %s followed by %s', async (first, second) => {
            const { i18n } = await loadI18n();
            i18n.addLocaleData(first, {
                Extra: 'Primeiro', 'scoped.x.extra': 'Primeiro escopo', First: 'Um', 'scoped.x.first': 'Um escopo',
                Open: 'Override?', 'scoped.x.short': 'Override?',
            });
            i18n.addLocaleData(second, {
                Extra: 'Segundo', 'scoped.x.extra': 'Segundo escopo', Second: 'Dois', 'scoped.x.second': 'Dois escopos',
                Open: 'Override?', 'scoped.x.short': 'Override?',
            });

            expect(i18n.translate('Extra')).toBe('Primeiro');
            expect(i18n.translate('Extra scope', 'scoped.x.extra')).toBe('Primeiro escopo');
            expect(i18n.translate('First')).toBe('Um');
            expect(i18n.translate('First scope', 'scoped.x.first')).toBe('Um escopo');
            expect(i18n.translate('Second')).toBe('Dois');
            expect(i18n.translate('Second scope', 'scoped.x.second')).toBe('Dois escopos');
            expect(i18n.translate('Open')).toBe('Abrir');
            expect(i18n.translate('Completed', 'scoped.x.short')).toBe('Concluído');
        });

        test('a non-Portuguese interface ignores both Portuguese IDs', async () => {
            const { i18n } = await loadI18n({ locale: 'en', files: {} });
            for (const code of ['pt-pt', 'pt-br']) {
                i18n.addLocaleData(code, { Extra: 'Um', 'scoped.x.extra': 'Um escopo' });
            }

            expect(i18n.getCurrentLocale()).toBe('en');
            expect(i18n.translate('Extra')).toBe('Extra');
            expect(i18n.translate('Extra scope', 'scoped.x.extra')).toBe('Extra scope');
        });

        test('a scoped entry added to an English interface counts as data, so the observer starts working', async () => {
            const { i18n, page } = await loadI18n({ files: {} });
            const before = element('scoped.x.short', 'Completed');
            page.observers[0]([{ addedNodes: [before], attributeName: null, target: before }]);
            expect(before.textContent).toBe('Completed');

            i18n.addLocaleData('en', { 'scoped.x.short': 'Done' });
            const after = element('scoped.x.short', 'Completed');
            page.observers[0]([{ addedNodes: [after], attributeName: null, target: after }]);
            expect(after.textContent).toBe('Done');
            expect(i18n.translate('Completed', 'scoped.x.short')).toBe('Done');
            const reapplied = element('scoped.x.short', 'Completed');
            page.elements.push(reapplied);
            i18n.applyLocale();
            expect(reapplied.textContent).toBe('Done');
        });
    });

    describe('missing translation tracking and the debug report', () => {
        const registeredReport = mocks => mocks.registerDebugFunction.mock.calls.find(([id]) => id === 'getMissingTranslations')[3];
        const reportedKeys = () => console.table.mock.calls.at(-1)[0].map(row => row.key);

        test('translate tracks a missing key in whichever table applies, and not a scoped key that is present', async () => {
            const { i18n, mocks } = await loadI18n({ tracking: true });
            i18n.translate('Completed', 'scoped.x.short');
            i18n.translate('Open');
            i18n.translate('Nothing here', 'scoped.x.unknown');
            i18n.translate('Unknown plain');
            await registeredReport(mocks)();

            expect([...reportedKeys()].sort()).toEqual(['Unknown plain', 'scoped.x.unknown']);
        });

        test('repeated reports exclude their own missing caption from the list, dynamic map and toast count', async () => {
            const { i18n, mocks } = await loadI18n({ tracking: true });
            i18n.translate('Unknown plain');
            for (let pass = 0; pass < 2; pass++) {
                await registeredReport(mocks)();
                expect(reportedKeys()).toEqual(['Unknown plain']);
                expect(console.log.mock.calls.at(-1)[0]).toEqual({ 'Unknown plain': 'Unknown plain' });
                expect(globalThis.toastr.success).toHaveBeenLastCalledWith('Missing translations: 1. Their full list is in the developer console (press F12 to open it).');
            }
        });

        test('the debug report uses the same lookup, so a present scoped key is not reported missing', async () => {
            const { mocks, page } = await loadI18n({ tracking: true });
            page.elements.push(
                element('scoped.x.short', 'Completed'),
                element('[title]scoped.x.title', '', { title: 'Title' }),
                element('scoped.x.unknown', 'Unknown'),
                element('Open', 'Open'),
                element('Absent plain', 'Absent plain'),
                element('[title]scoped.x.absent', '', { title: 'Absent title' }),
            );
            await registeredReport(mocks)();

            expect(console.table.mock.calls.at(-1)[0]).toEqual([
                { key: 'Absent plain', language: 'pt-br', value: 'Absent plain' },
                { key: '[title]scoped.x.absent', language: 'pt-br', value: 'Absent title' },
                { key: 'scoped.x.unknown', language: 'pt-br', value: 'Unknown' },
            ].sort((a, b) => a.language.localeCompare(b.language) || a.key.localeCompare(b.key)));
            expect(globalThis.toastr.success).toHaveBeenCalledTimes(1);
        });

        test('tracking is off for an English interface, so scoped lookups track nothing', async () => {
            const { i18n, mocks } = await loadI18n({ locale: 'en', tracking: true, files: {} });
            i18n.translate('Nothing here', 'scoped.x.unknown');
            await registeredReport(mocks)();

            expect(reportedKeys()).not.toContain('scoped.x.unknown');
        });
    });
});

// A data-i18n value is split on ';' into separate keys, so a caption whose whole sentence is the key must not contain one.
// The key is read from the real page and the expected text is the merged dictionary value for that key in each language.
const readLocaleJson = name => JSON.parse(fs.readFileSync(new URL(`../public/locales/${name}`, import.meta.url), 'utf8'));
const indexHtml = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const LOCALES = readLocaleJson('lang.json').map(item => item.lang).filter(lang => lang !== 'en');
const DEEPSEEK_HINT_KEY = load(indexHtml)('[data-reasoning-legacy-hint][data-source="deepseek"]').attr('data-i18n');

// The nine captions (ten elements) that used to hold a semicolon and so were cut into two keys. Each is read from its real page.
const PAGES = {
    index: load(indexHtml),
    expressions: load(fs.readFileSync(new URL('../public/scripts/extensions/expressions/settings.html', import.meta.url), 'utf8')),
};
const CAPTIONS = [
    { id: 'C1', page: 'index', selector: 'small[data-i18n^="Provider schema requires model support"]' },
    { id: 'C2', page: 'index', selector: 'small[data-i18n^="Otherwise, the assistant prefill supplies"]' },
    { id: 'C3', page: 'index', selector: 'small[data-i18n^="Words match from a word start"]' },
    { id: 'C4', page: 'index', selector: '.nn-vt-desc[data-i18n^="Show toasts and new Conversation DMs"]' },
    { id: 'C5', page: 'index', selector: '#extension_floating_prompt', attribute: 'placeholder' },
    { id: 'C6', page: 'index', selector: '#an_panel_chat small.an-row-desc[data-i18n^="1 sends on every reply"]' },
    { id: 'C7', page: 'index', selector: '#an_panel_defaults small.an-row-desc[data-i18n^="1 sends on every reply"]' },
    { id: 'C8', page: 'expressions', selector: '#expression_persona_hint small' },
    { id: 'C9', page: 'expressions', selector: '#expressions_background_hint' },
    { id: 'C10', page: 'expressions', selector: '#expressions_upscale_hint' },
];

// The element's data-i18n, the key it holds and the text it shows (its placeholder for a textarea).
function readCaption({ id, page, selector, attribute }) {
    const matches = PAGES[page](selector);
    expect({ id, matched: matches.length }).toEqual({ id, matched: 1 });
    const dataI18n = matches.attr('data-i18n');
    const key = attribute ? dataI18n.replace(/^\[placeholder\]/, '') : dataI18n;
    const shown = attribute ? matches.attr(attribute) : matches.text().trim();
    return { dataI18n, key, shown };
}

function localeFiles(lang) {
    return {
        [`${lang}.json`]: readLocaleJson(`${lang}.json`),
        [`neconyan/${lang}.json`]: readLocaleJson(`neconyan/${lang}.json`),
        'neconyan/en.json': readLocaleJson('neconyan/en.json'),
    };
}

describe('a data-i18n caption is one key', () => {
    beforeEach(() => {
        jest.resetModules();
        jest.spyOn(console, 'log').mockImplementation(() => {});
        jest.spyOn(console, 'warn').mockImplementation(() => {});
        jest.spyOn(console, 'table').mockImplementation(() => {});
    });

    afterEach(() => {
        jest.restoreAllMocks();
        for (const name of ['Document', 'Element', 'Node', 'document', 'MutationObserver', '$', 'toastr', 'localStorage', 'fetch']) delete globalThis[name];
    });

    test.each(LOCALES)('the DeepSeek effort hint is translated as a whole in %s', async lang => {
        const files = localeFiles(lang);
        const expected = assembleLocaleData({
            base: files[`${lang}.json`],
            supplement: files[`neconyan/${lang}.json`],
            catalogue: files['neconyan/en.json'],
        }).dictionary[DEEPSEEK_HINT_KEY];
        expect(typeof expected === 'string' && expected.length > 0 && expected !== DEEPSEEK_HINT_KEY).toBe(true);

        const { i18n, page } = await loadI18n({ locale: lang, languages: [{ lang, display: lang }], files });
        const caption = element(DEEPSEEK_HINT_KEY, DEEPSEEK_HINT_KEY);
        page.elements.push(caption);
        i18n.applyLocale();
        expect(caption.textContent).toBe(expected);
    });

    test.each(LOCALES)('the nine semicolon captions are translated whole in %s', async lang => {
        const files = localeFiles(lang);
        const { dictionary } = assembleLocaleData({
            base: files[`${lang}.json`],
            supplement: files[`neconyan/${lang}.json`],
            catalogue: files['neconyan/en.json'],
        });
        const { i18n, page } = await loadI18n({ locale: lang, languages: [{ lang, display: lang }], files });
        for (const item of CAPTIONS) {
            const { dataI18n, key } = readCaption(item);
            // A semicolon cuts the key into two half keys, so a caption that holds one can never be translated.
            expect({ id: item.id, hasSemicolon: key.includes(';') }).toEqual({ id: item.id, hasSemicolon: false });
            const expected = dictionary[key];
            expect({ id: item.id, translated: typeof expected === 'string' && expected.length > 0 && expected !== key }).toEqual({ id: item.id, translated: true });
            const caption = item.attribute ? element(dataI18n, '', { [item.attribute]: key }) : element(dataI18n, key);
            page.elements.push(caption);
            i18n.applyLocale();
            expect({ id: item.id, shown: item.attribute ? caption.getAttribute(item.attribute) : caption.textContent }).toEqual({ id: item.id, shown: expected });
        }
    });

    test('each caption key is its own English text in the catalogue', () => {
        const catalogue = readLocaleJson('neconyan/en.json');
        for (const item of CAPTIONS) {
            const { key, shown } = readCaption(item);
            expect({ id: item.id, catalogue: catalogue[key] }).toEqual({ id: item.id, catalogue: shown });
        }
    });

    // Documents why the guard in tests/data-i18n-one-key.node.js exists. If i18n.js ever learns to escape a semicolon,
    // delete this control and the guard together.
    test('a semicolon in a key cuts it', async () => {
        const key = 'Alpha one; Beta two';
        const files = { ...FILES, 'neconyan/pt-br.json': { ...FILES['neconyan/pt-br.json'], [key]: 'Alfa um e Beta dois' } };
        const { i18n, page } = await loadI18n({ files });
        const caption = element(key, key);
        page.elements.push(caption);
        i18n.applyLocale();
        expect(caption.textContent).toBe(key);
    });
});

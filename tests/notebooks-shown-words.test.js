import fs from 'node:fs';
import vm from 'node:vm';
import { beforeEach, describe, expect, jest, test } from '@jest/globals';

// The real i18n.js needs a browser. These read a test dictionary where the app reads the loaded locale, with the same key rules.
let dictionary = {};
const translate = (text, key = null) => dictionary[key ?? text] ?? text;
const fill = (frame, values) => frame.replace(/\$\{(\d+)\}/g, (slot, index) => index in values ? String(values[index]) : slot);
const t = (strings, ...values) => fill(translate(strings.reduce((key, part, index) => key + part + (index < values.length ? `\${${index}}` : ''), '')), values);
const localizeMessage = text => translate(String(text ?? ''));
jest.unstable_mockModule('../public/scripts/i18n.js', () => ({ t, translate, localizeMessage, getCurrentLocale: () => 'de-de' }));
const { leftOutReason, PHRASE_FRAMES, versionReason } = await import('../public/scripts/notebooks/user-text.js');
const { formatInterfaceCount, formatLocaleSlots } = await import('../public/scripts/localization-format.js');

const read = name => fs.readFileSync(new URL(`../public/scripts/${name}`, import.meta.url), 'utf8');
const functionSource = (text, name) => text.match(new RegExp(`(?:export )?(?:async )?function ${name}\\([^]*?\\n}`, 'm'))[0].replace(/^export /, '');

beforeEach(() => { dictionary = {}; });

describe('Why a note version was kept', () => {
    test('a saved code is shown in words and in the interface language; an unknown code stays as it is', () => {
        expect(versionReason('canvas-create')).toBe('canvas created');
        expect(versionReason('before-trash')).toBe('before it went to the trash');
        dictionary = { 'scoped.notebooks.version_canvas_create': 'Canvas erstellt' };
        expect(versionReason('canvas-create')).toBe('Canvas erstellt');
        expect(versionReason('something-new')).toBe('something-new');
        expect(versionReason('constructor')).toBe('constructor');
    });

    test('every reason the server saves has words', () => {
        const saved = new Set();
        for (const file of fs.readdirSync(new URL('../src/notebooks/', import.meta.url)).filter(name => name.endsWith('.js'))) {
            const code = fs.readFileSync(new URL(`../src/notebooks/${file}`, import.meta.url), 'utf8');
            for (const [, reason] of code.matchAll(/origin[^\n]*?\breason: '([a-z-]+)'/g)) saved.add(reason);
        }
        saved.delete('autosave');
        expect(saved.size).toBeGreaterThan(8);
        // A code of one word can equal its own words in English ('import' does not), so the scoped key is what is checked.
        dictionary = new Proxy({}, { get: (_target, key) => String(key).startsWith('scoped.notebooks.version_') ? 'words' : undefined });
        expect([...saved].filter(reason => versionReason(reason) !== 'words')).toEqual([]);
    });

    test('a history line names who and why once, with its number of saves', () => {
        const panels = read('notebooks/notes-panels.js');
        const context = vm.createContext({ versionReason, translate, formatInterfaceCount, formatLocaleSlots, getCurrentLocale: () => 'en', formatTime: () => '11:03' });
        vm.runInContext(`${panels.match(/^const ORIGIN_LABEL = [^]*?};$/m)[0]}\n${panels.match(/^const REASON_NAMES_ORIGIN = .*$/m)[0]}\n${functionSource(panels, 'versionLine')}`, context);
        expect(context.versionLine({ at: 1, origin: 'user', reason: 'edit', saves: 3 }, true)).toBe('11:03: You, edited (3 saves), current');
        expect(context.versionLine({ at: 1, reason: 'autosave' }, false)).toBe('11:03: You');
        expect(context.versionLine({ at: 1, origin: 'assistant', reason: 'assistant' }, false)).toBe('11:03: changed by the assistant');
        expect(context.versionLine({ at: 1, origin: 'system', reason: 'checkpoint' }, false)).toBe('11:03: Neconyan, kept automatically');
        dictionary = { You: 'Du', 'scoped.notebooks.version_edit': 'bearbeitet', 'scoped.notebooks.current_version': '${0} (aktuell)' };
        expect(context.versionLine({ at: 1, origin: 'user', reason: 'edit' }, true)).toBe('11:03: Du, bearbeitet (aktuell)');
    });
});

describe('Why a file was left out', () => {
    test('a code is shown in words, and an unknown one as the caller words it', () => {
        expect(leftOutReason('too-deep')).toBe('inside too many folders');
        expect(leftOutReason('hidden')).toBe('hidden');
        dictionary = { 'scoped.notebooks.left_nested_archive': 'Archiv im Archiv' };
        expect(leftOutReason('nested-archive')).toBe('Archiv im Archiv');
        expect(leftOutReason('odd-file')).toBe('odd-file');
        expect(leftOutReason('odd-file', 'odd file')).toBe('odd file');
    });

    test('every reason an import and a notebook check report has words', () => {
        const codes = file => [...fs.readFileSync(new URL(`../src/notebooks/${file}`, import.meta.url), 'utf8')
            .matchAll(/(?:excluded|skipped|unreadable)\.push\(\{[^}]*reason: '([a-z0-9-]+)'/g)].map(match => match[1]);
        const all = [...codes('transfer.js'), ...codes('store.js')];
        expect(all.length).toBeGreaterThan(10);
        expect(all.filter(code => leftOutReason(code, 'unknown') === 'unknown')).toEqual([]);
    });
});

test('a note held back whole shows its code in words, while a heading of the same name stays as written', async () => {
    dictionary = { 'scoped.notebooks.region_note': 'ganze Notiz', 'scoped.notebooks.region_unresolved': 'nicht gefunden', 'scoped.notebooks.no_notes_used': 'keine Notizen' };
    const h = (_tag, _attributes, ...children) => ({ children: children.flat() });
    const popup = jest.fn();
    const context = vm.createContext({ h, translate, t, notice: text => text, contextItem: () => '', usedItem: () => '', formatTime: () => '11:03', callGenericPopup: popup, POPUP_TYPE: {},
        userPhrase: (strings, ...values) => strings.reduce((text, part, index) => text + part + (values[index] ?? ''), '') });
    vm.runInContext(functionSource(read('notebooks/notes-panels.js'), 'contextPreview'), context);
    const item = (noteId, ...regions) => ({ notebookId: 'book', noteId, title: noteId, regions });
    const preview = { usedTokens: 1, budgetTokens: 2, items: [], excludedBound: [item('a', 'note'), item('b', 'unresolved'), item('c', 'note', 'unresolved')], withheld: [item('a'), item('b')] };
    await context.contextPreview({ failed: () => false, request: async route => route === '/context/preview' ? preview : { records: [{ at: 1, items: [] }] } }, { chat: 'chat' });
    const shown = JSON.stringify(popup.mock.calls[0][0]);
    expect(shown).toContain('Sent through the lorebook instead: a (ganze Notiz); b (nicht gefunden); c (note, unresolved).');
    expect(shown).toContain('keine Notizen');
});

// As src/notebooks/store.js answers a rename or a move: one entry per other note, with its number of changed links.
test.each([
    ['no links', [], []],
    ['one link', [1], [['success', 'Updated 1 link in other notes.']]],
    ['three links in two notes', [2, 1], [['success', 'Updated 3 links in other notes.']]],
])('renaming a note reports the links it changed: %s', async (_name, links, notices) => {
    const toast = jest.fn();
    const context = vm.createContext({ toast, translate, t, formatInterfaceCount, getCurrentLocale: () => 'en', newOperationId: () => 'move', failed: () => false,
        request: async () => ({ status: 'success', updatedLinks: links.map((count, index) => ({ noteId: `n${index}`, title: 'Plan', links: count })), unresolved: [] }),
        reloadNote: async () => {}, refreshTree: async () => {}, app: { state: { notebookId: 'book', note: { id: 'n', path: 'Old.md', revision: 'r' } } } });
    vm.runInContext(functionSource(read('notebooks/notes-app.js'), 'moveNote'), context);
    await context.moveNote({ title: 'New', folder: '' });
    expect(toast.mock.calls).toEqual(notices);
});

test('each frame that begins with the user\'s words is one that a Notes file writes', () => {
    const code = ['notes-panels.js', 'notes-app.js', 'notes-dialogs.js', 'canvas.js'].map(name => read(`notebooks/${name}`)).join('\n');
    const written = new Set([...code.matchAll(/userPhrase`((?:[^`\\]|\\.)*)`/g)].map(([, body]) => {
        // Number the slots; a slot can hold braces, so count them.
        let frame = '', index = 0;
        for (let at = 0; at < body.length; at++) {
            if (!body.startsWith('${', at)) { frame += body[at]; continue; }
            let depth = 1;
            for (at += 2; depth && at < body.length; at++) depth += body[at] === '{' ? 1 : body[at] === '}' ? -1 : 0;
            at--;
            frame += `\${${index++}}`;
        }
        return frame.trim();
    }));
    expect(PHRASE_FRAMES.filter(frame => !written.has(frame))).toEqual([]);
});

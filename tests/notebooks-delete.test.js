/* global globalThis */
import { expect, jest, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = read('notes-dialogs.js');
const appSource = read('notes-app.js');
const extract = (text, name) => text.match(new RegExp(`(?:export )?(?:async )?function ${name}\\([^]*?\\n}`, 'm'))[0].replace(/^export /, '');
function read(name) {
    return readFileSync(new URL(`../public/scripts/notebooks/${name}`, import.meta.url), 'utf8');
}

const tag = (strings, ...values) => strings.reduce((sentence, part, index) => sentence + part + (index < values.length ? String(values[index]) : ''), '');
const notes = (account, notebookId, noteId) => `neconyan-notes-draft:${encodeURIComponent(account)}:${notebookId}:${noteId}`;

function storage() {
    const values = new Map();
    const original = globalThis.localStorage;
    globalThis.localStorage = {
        get length() { return values.size; },
        key: index => [...values.keys()][index] ?? null,
        getItem: key => values.get(key) ?? null,
        setItem: (key, value) => { values.set(key, String(value)); },
        removeItem: key => { values.delete(key); },
    };
    return { values, restore: () => { globalThis.localStorage = original; } };
}

function element(tag, attributes = {}, ...children) {
    const classes = new Set();
    return {
        tagName: tag.toUpperCase(), attributes, children: children.flat().filter(Boolean), textContent: attributes.text ?? '',
        classList: { add: (...names) => names.forEach(name => classes.add(name)), remove: (...names) => names.forEach(name => classes.delete(name)), contains: name => classes.has(name) },
        append(...items) { this.children.push(...items.flat().filter(Boolean)); },
    };
}
const all = node => [node, ...(node?.children ?? []).filter(node => typeof node === 'object').flatMap(all)];
const text = node => typeof node === 'string' ? node : `${node.textContent ?? ''}${(node.children ?? []).map(text).join('')}`;

test('deleting drafts for one notebook keeps every other notebook and account', async () => {
    const { values, restore } = storage();
    const drafts = await import('../public/scripts/notebooks/drafts.js');
    const canvas = await import('../public/scripts/notebooks/canvas-drafts.js');
    try {
        values.set(notes('owner', 'nb_a', 'n_1'), 'one');
        values.set(notes('owner', 'nb_a', 'n_2'), 'two');
        values.set(notes('owner', 'nb_ab', 'n_1'), 'other notebook');
        values.set(notes('other', 'nb_a', 'n_1'), 'other account');
        values.set('neconyan-canvas-draft:owner:nb_a:cv_1', 'canvas');
        values.set('neconyan-canvas-draft:owner:nb_ab:cv_1', 'other canvas');
        values.set('neconyan_notes_prefs', '{}');
        expect(drafts.clearNotebookDrafts('owner', 'nb_a')).toBe(2);
        expect(canvas.clearNotebookCanvasDrafts('owner', 'nb_a')).toBe(1);
        expect([...values.keys()].sort()).toEqual(['neconyan-canvas-draft:owner:nb_ab:cv_1', 'neconyan_notes_prefs', notes('other', 'nb_a', 'n_1'), notes('owner', 'nb_ab', 'n_1')].sort());
        expect(drafts.clearNotebookDrafts('owner', 'nb_a')).toBe(0);
    } finally {
        restore();
    }
    expect(drafts.clearNotebookDrafts('owner', 'nb_a')).toBe(0);
    expect(canvas.clearNotebookCanvasDrafts('owner', 'nb_a')).toBe(0);
});

test('forgetting a notebook drops its drafts, history and open note, and only touches the selection when it is the open one', async () => {
    const { values, restore } = storage();
    try {
        values.set(notes('owner', 'nb_a', 'n_1'), 'draft');
        values.set(notes('owner', 'nb_b', 'n_1'), 'kept');
        const base = {
            built: true, notebookId: 'nb_b', tree: { folders: [] }, note: { id: 'n_1' }, folder: 'Inbox', search: { q: 'x' }, searchQuery: 'x', dirty: true, saveConflict: true,
            pending: { text: 'x' }, saving: true, savePromise: null, saveTimer: 1, status: 'saving', workspaceView: 'graph', remoteChanged: true, remoteRevision: 4,
            noteRequestVersion: 1, treeRequestVersion: 1, workspaceVersion: 1,
        };
        const run = notebookId => {
            const state = { ...structuredClone(base), back: [{ notebookId: 'nb_a', noteId: 'n_1' }, { notebookId: 'nb_b', noteId: 'n_1' }] };
            const writes = [];
            const rendered = [];
            const context = vm.createContext({ app: { state, elements: { banner: element('div') }, graphView: { clear: () => rendered.push('graph') },
                tableView: { clear: () => rendered.push('table') }, canvasView: { clear: () => rendered.push('canvas') } },
            clear: node => { node.children = []; node.textContent = ''; },
            writePrefs: patch => writes.push(patch), renderEditor: () => rendered.push('editor'), applyLayout: () => rendered.push('layout'),
            clearTimeout: jest.fn(), clearNotebookDrafts: jest.fn(() => 1), clearNotebookCanvasDrafts: jest.fn(() => 0) });
            vm.runInContext(extract(appSource, 'forgetNotebook'), context);
            context.forgetNotebook(notebookId);
            return { state, writes, rendered, context };
        };

        const other = run('nb_a');
        expect(other.state.notebookId).toBe('nb_b');
        expect(other.state.note).toEqual({ id: 'n_1' });
        expect(other.state.dirty).toBe(true);
        expect(other.state.back).toEqual([{ notebookId: 'nb_b', noteId: 'n_1' }]);
        expect(other.writes).toEqual([]);
        expect(other.rendered).toEqual([]);

        const open = run('nb_b');
        expect(open.state).toMatchObject({ notebookId: null, tree: null, note: null, folder: null, search: null, searchQuery: '', dirty: false, saveConflict: false,
            pending: null, saving: false, savePromise: null, status: 'idle', workspaceView: 'note', remoteChanged: false, remoteRevision: null, back: [{ notebookId: 'nb_a', noteId: 'n_1' }] });
        expect(open.state.noteRequestVersion).toBe(2);
        expect(open.state.treeRequestVersion).toBe(2);
        expect(open.state.workspaceVersion).toBe(2);
        expect(open.context.clearTimeout).toHaveBeenCalledWith(1);
        expect(open.writes).toEqual([{ noteId: null, notebookId: null }]);
        expect(open.rendered).toEqual(['graph', 'table', 'canvas', 'editor', 'layout']);
    } finally {
        restore();
    }
});

async function openDeleteDialog({ notebooks = [{ id: 'nb_a', name: 'Plans', noteCount: 2 }, { id: 'nb_b', name: 'Other', noteCount: 0 }], adapter = {}, deleteResult, savePromise = null } = {}) {
    const state = { open: true, account: 'owner', notebooks, notebookId: 'nb_a', savePromise, saveTimer: 7 };
    const clearTimer = jest.fn();
    const calls = [];
    const order = [];
    const request = jest.fn(async (route, body) => {
        calls.push([route, body]);
        if (route === '/obsidian/status') return { status: 'success', adapter };
        return deleteResult ? deleteResult() : { status: 'success', committed: true, notebookId: 'nb_a', deleted: { id: 'nb_a' }, replacement: null, notebooks: [{ id: 'nb_b' }] };
    });
    let content;
    let options;
    const okButton = element('div');
    const app = { state, request, failed: jest.fn(() => false), forgetNotebook: jest.fn(async () => { order.push('forget'); }),
        loadNotebooks: jest.fn(async () => { order.push('load'); }), userToast: jest.fn((...args) => order.push(args)), toast: jest.fn((...args) => order.push(args)) };
    const context = vm.createContext({ app, h: element, t: tag, userPhrase: tag, POPUP_RESULT: { AFFIRMATIVE: 1, NEGATIVE: 0, CANCELLED: null }, POPUP_TYPE: { CONFIRM: 1 },
        newOperationId: () => 'delete-notebook:op-1', clearTimeout: clearTimer,
        callGenericPopup: async (node, _type, _value, configured) => {
            content = node; options = configured; configured.onOpen({ okButton }); return 0;
        } });
    vm.runInContext(`${extract(source, 'dialog')}\n${extract(source, 'deleteNotebook')}`, context);
    await context.deleteNotebook(app);
    const confirm = (result = 1, popupOk = okButton) => options.onClosing({ result, okButton: popupOk });
    const deletes = () => request.mock.calls.filter(([route]) => route === '/delete');
    return { state, calls, order, request, app, options, okButton, confirm, deletes, clearTimer,
        paragraphs: () => all(content).filter(node => node.tagName === 'P').map(text),
        heading: () => text(all(content).find(node => node.tagName === 'H3')) };
}

test('the delete dialog names the notebook and its notes, warns about what is lost and deletes only after confirmation', async () => {
    const f = await openDeleteDialog();
    expect(f.heading()).toBe('Delete the notebook \'Plans\' and its 2 notes?');
    expect(f.paragraphs()).toEqual([
        'This cannot be undone. The notebook, its notes and its Trash are deleted for good.',
        'Lore published from this notebook stays in its lorebooks.',
    ]);
    expect(f.options.okButton).toBe('Delete notebook');
    expect(f.options.cancelButton).toBe('Keep notebook');
    expect(f.okButton.classList.contains('notes-danger')).toBe(true);
    expect(f.calls).toEqual([['/obsidian/status', { notebookId: 'nb_a' }]]);

    expect(await f.confirm(0)).toBe(true);
    expect(f.deletes()).toEqual([]);

    expect(await f.confirm()).toBe(true);
    expect(f.deletes()).toEqual([['/delete', { operationId: 'delete-notebook:op-1', notebookId: 'nb_a', confirm: 'delete-permanently' }]]);
    expect(f.order).toEqual(['forget', 'load', ['success', 'Notebook \'Plans\' deleted.']]);
    expect(f.okButton.classList.contains('disabled')).toBe(false);
    expect(f.clearTimer.mock.calls).toEqual([[7], [null]]);
    expect(f.state.saveTimer).toBeNull();
});

test('the delete waits for a save already in flight and cancels the queued autosave first', async () => {
    let release;
    const saving = new Promise(resolve => { release = resolve; });
    const f = await openDeleteDialog({ savePromise: saving });
    const closing = f.confirm();
    expect(f.clearTimer).toHaveBeenCalledWith(7);
    expect(f.state.saveTimer).toBeNull();
    expect(f.deletes()).toEqual([]);
    expect(f.okButton.classList.contains('disabled')).toBe(true);
    expect(await f.confirm()).toBe(false);

    release();
    expect(await closing).toBe(true);
    expect(f.deletes()).toHaveLength(1);
});

test('the delete dialog counts one note, mentions sync and the replacement notebook', async () => {
    const only = await openDeleteDialog({ notebooks: [{ id: 'nb_a', name: 'Solo', noteCount: 1 }], adapter: { configured: true, running: false },
        deleteResult: () => ({ status: 'success', replacement: { id: 'nb_new', name: 'Notebook' } }) });
    expect(only.heading()).toBe('Delete the notebook \'Solo\' and its 1 note?');
    expect(only.paragraphs()).toEqual([
        'This cannot be undone. The notebook, its notes and its Trash are deleted for good.',
        'Lore published from this notebook stays in its lorebooks.',
        'Obsidian sync for this notebook stops.',
        'This is the only notebook, so a fresh empty notebook is created in its place.',
    ]);
    await only.confirm();
    expect(only.app.loadNotebooks).toHaveBeenCalledWith('nb_new');
    expect(only.order.at(-1)).toEqual(['success', 'Notebook \'Solo\' deleted. A fresh empty notebook was created in its place.']);

    const empty = await openDeleteDialog({ notebooks: [{ id: 'nb_a', name: 'Empty', noteCount: 0 }], adapter: { configured: false, running: true } });
    expect(empty.heading()).toBe('Delete the empty notebook \'Empty\'?');
    expect(empty.paragraphs()).toEqual([
        'This cannot be undone. The notebook, its notes and its Trash are deleted for good.',
        'Lore published from this notebook stays in its lorebooks.',
        'Obsidian sync for this notebook stops.',
        'This is the only notebook, so a fresh empty notebook is created in its place.',
    ]);

    const unconfigured = await openDeleteDialog({ adapter: { configured: false, running: false } });
    expect(unconfigured.paragraphs()).toHaveLength(2);
});

test('a failed delete keeps the dialog open and reuses its operation id on retry', async () => {
    const f = await openDeleteDialog({ deleteResult: () => ({ status: 'failure' }) });
    f.app.failed.mockReturnValue(true);
    expect(await f.confirm()).toBe(false);
    expect(f.okButton.classList.contains('disabled')).toBe(false);
    expect(f.app.forgetNotebook).not.toHaveBeenCalled();

    f.app.failed.mockReturnValue(false);
    f.request.mockImplementationOnce(async () => ({ status: 'success', notebookId: 'nb_a' }));
    expect(await f.confirm()).toBe(true);
    expect(f.deletes().map(([, body]) => body.operationId)).toEqual(['delete-notebook:op-1', 'delete-notebook:op-1']);
    expect(f.app.forgetNotebook).toHaveBeenCalledTimes(1);
});

test('a notebook deleted elsewhere is forgotten without an error, and a failed request reports it', async () => {
    const gone = await openDeleteDialog({ deleteResult: () => ({ status: 'not_found' }) });
    expect(await gone.confirm()).toBe(true);
    expect(gone.app.forgetNotebook).toHaveBeenCalledWith('nb_a');
    expect(gone.app.loadNotebooks).toHaveBeenCalledWith();
    expect(gone.order).toEqual(['forget', 'load']);

    const broken = await openDeleteDialog();
    broken.request.mockImplementationOnce(() => Promise.reject(new Error('offline')));
    expect(await broken.confirm()).toBe(false);
    expect(broken.order).toEqual([['error', 'The notebook could not be deleted. Try again.']]);
});

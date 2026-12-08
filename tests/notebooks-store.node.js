import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fixture } from './roleplay-transactions-fixture.js';

const { withRoleplayAccount } = await import('../src/roleplay-store.js');
const store = await import('../src/notebooks/store.js');
const { searchEntries, backlinksTo, outgoingLinks } = await import('../src/notebooks/note-index.js');
const { extractLinks, splitFrontmatter, resolveSection, sectionBody } = await import('../src/notebooks/markdown.js');

let counter = 0;
const op = label => `test:${label}:${++counter}`;

function prepared(t) {
    const f = fixture(t, false, 'notes-owner');
    const run = operation => withRoleplayAccount(f.scope, f.scope, operation);
    const notebook = run(lease => store.ensureDefaultNotebookLocked(lease));
    return { f, run, notebookId: notebook.id, root: f.scope.directories.root };
}

test('a note created without a chat persists with a stable identity', t => {
    const { run, notebookId, root } = prepared(t);
    const created = run(lease => store.createNoteLocked(lease, { operationId: op('create'), notebookId, title: 'First idea', text: '' }));
    assert.equal(created.status, 'success');
    assert.match(created.noteId, /^n_[a-f0-9]{16}$/);
    const file = path.join(root, 'notebooks', notebookId, created.path);
    assert.ok(fs.existsSync(file));
    const { entry } = run(lease => {
        store.invalidateNotebookCache(lease);
        return store.readNoteLocked(lease, { notebookId, noteId: created.noteId });
    });
    assert.equal(entry.id, created.noteId);
    assert.equal(entry.text, '');
});

test('unicode titles and bodies survive and colliding names never overwrite', t => {
    const { run, notebookId } = prepared(t);
    const first = run(lease => store.createNoteLocked(lease, { operationId: op('a'), notebookId, title: 'Café 猫', text: '  leading\n\nemoji 🐱\n' }));
    const second = run(lease => store.createNoteLocked(lease, { operationId: op('b'), notebookId, title: 'café 猫', text: 'other' }));
    assert.notEqual(first.path, second.path);
    const a = run(lease => store.readNoteLocked(lease, { notebookId, noteId: first.noteId }).entry);
    assert.equal(a.text, '  leading\n\nemoji 🐱\n');
    const b = run(lease => store.readNoteLocked(lease, { notebookId, noteId: second.noteId }).entry);
    assert.equal(b.text, 'other');
});

test('operation replays return the original result and reused ids with new arguments fail', t => {
    const { run, notebookId } = prepared(t);
    const id = op('replay');
    const first = run(lease => store.createNoteLocked(lease, { operationId: id, notebookId, title: 'Once', text: 'x' }));
    const again = run(lease => store.createNoteLocked(lease, { operationId: id, notebookId, title: 'Once', text: 'x' }));
    assert.equal(again.noteId, first.noteId);
    assert.equal(again.replayed, true);
    const listed = run(lease => store.loadNotebookLocked(lease, notebookId).entries.filter(entry => entry.title === 'Once'));
    assert.equal(listed.length, 1);
    assert.throws(() => run(lease => store.createNoteLocked(lease, { operationId: id, notebookId, title: 'Twice', text: 'x' })), error => error.code === 'OPERATION_REUSED');
    const append = op('append');
    const appendArgs = { operationId: append, notebookId, noteId: first.noteId, expectedRevision: first.revision, changes: [{ type: 'append', markdown: 'More' }] };
    run(lease => store.updateNoteLocked(lease, appendArgs));
    run(lease => store.updateNoteLocked(lease, appendArgs));
    const text = run(lease => store.readNoteLocked(lease, { notebookId, noteId: first.noteId }).entry.text);
    assert.equal(text.match(/More/g).length, 1);
});

test('stale revisions conflict instead of overwriting', t => {
    const { run, notebookId } = prepared(t);
    const note = run(lease => store.createNoteLocked(lease, { operationId: op('c'), notebookId, title: 'Shared', text: 'base' }));
    run(lease => store.updateNoteLocked(lease, { operationId: op('u1'), notebookId, noteId: note.noteId, expectedRevision: note.revision, changes: [{ type: 'replace_all', markdown: 'client one' }] }));
    assert.throws(() => run(lease => store.updateNoteLocked(lease, { operationId: op('u2'), notebookId, noteId: note.noteId, expectedRevision: note.revision, changes: [{ type: 'replace_all', markdown: 'client two' }] })),
        error => error.code === 'NOTE_CONFLICT' && error.status === 409);
    assert.equal(run(lease => store.readNoteLocked(lease, { notebookId, noteId: note.noteId }).entry.text), 'client one');
});

test('section edits preserve unknown frontmatter, code fences and unrelated sections', t => {
    const { run, notebookId } = prepared(t);
    const source = '---\ntitle: Magic system\nweird:\n  nested: [1, {a: b}]\n# comment kept\n---\n# Magic system\n\n## Established rules\nHealing transfers the injury to the healer.\n\n```js\nconst link = "[[Not a link]]";\n```\n\n## Unresolved ideas\nCould two healers share it?\n\n## Discarded idea\nHealing consumes memories.\n';
    const note = run(lease => store.createNoteLocked(lease, { operationId: op('m'), notebookId, title: 'Magic system', text: source }));
    const heading = resolveSection(source, { kind: 'heading', path: ['Magic system', 'Unresolved ideas'] });
    assert.equal(heading.status, 'ok');
    const body = sectionBody(source, heading.heading);
    const result = run(lease => store.updateNoteLocked(lease, { operationId: op('s'), notebookId, noteId: note.noteId, expectedRevision: note.revision,
        changes: [{ type: 'replace_section', selector: { kind: 'heading', path: ['Magic system', 'Unresolved ideas'] }, expectedTextHash: store.sectionHash(body), markdown: 'Could three healers share it?' }] }));
    const text = run(lease => store.readNoteLocked(lease, { notebookId, noteId: note.noteId }).entry.text);
    assert.ok(text.startsWith('---\ntitle: Magic system\nweird:\n  nested: [1, {a: b}]\n# comment kept\n---\n'));
    assert.ok(text.includes('const link = "[[Not a link]]";'));
    assert.ok(text.includes('Healing transfers the injury to the healer.'));
    assert.ok(text.includes('Could three healers share it?'));
    assert.ok(!text.includes('Could two healers'));
    assert.ok(text.includes('Healing consumes memories.'));
    assert.deepEqual(result.changedRegions.length > 0, true);
    assert.throws(() => run(lease => store.updateNoteLocked(lease, { operationId: op('s2'), notebookId, noteId: note.noteId, expectedRevision: result.revision,
        changes: [{ type: 'replace_section', selector: { kind: 'heading', path: ['Magic system', 'Unresolved ideas'] }, expectedTextHash: store.sectionHash(body), markdown: 'stale' }] })), error => error.status === 409);
    const links = extractLinks(text);
    assert.equal(links.some(link => link.target === 'Not a link'), false);
    assert.equal(splitFrontmatter(text).data.weird.nested[1].a, 'b');
});

test('selection edits reject stale and ambiguous matches', t => {
    const { run, notebookId } = prepared(t);
    const note = run(lease => store.createNoteLocked(lease, { operationId: op('sel'), notebookId, title: 'Sel', text: 'cat dog cat' }));
    assert.throws(() => run(lease => store.updateNoteLocked(lease, { operationId: op('sel1'), notebookId, noteId: note.noteId, expectedRevision: note.revision, changes: [{ type: 'replace_selection', find: 'cat', replace: 'owl' }] })), error => error.code === 'NOTE_SELECTION_AMBIGUOUS');
    assert.throws(() => run(lease => store.updateNoteLocked(lease, { operationId: op('sel2'), notebookId, noteId: note.noteId, expectedRevision: note.revision, changes: [{ type: 'replace_selection', find: 'bird', replace: 'owl' }] })), error => error.code === 'NOTE_SELECTION_STALE');
    const ok = run(lease => store.updateNoteLocked(lease, { operationId: op('sel3'), notebookId, noteId: note.noteId, expectedRevision: note.revision, changes: [{ type: 'replace_selection', find: 'dog', replace: 'owl' }] }));
    assert.equal(ok.status, 'success');
    assert.equal(run(lease => store.readNoteLocked(lease, { notebookId, noteId: note.noteId }).entry.text), 'cat owl cat');
});

test('rename updates real links but not code examples, and backlinks follow', t => {
    const { run, notebookId } = prepared(t);
    const target = run(lease => store.createNoteLocked(lease, { operationId: op('t'), notebookId, folder: 'Worldbuilding', title: 'Magic system', text: '# Magic system\n' }));
    const linker = run(lease => store.createNoteLocked(lease, { operationId: op('l'), notebookId, title: 'Linker', text: 'See [[Magic system|Healing rules]] and [[Magic system#Established rules]].\n\n`[[Magic system]]` literal\n\n```\n[[Magic system]]\n```\n' }));
    let state = run(lease => store.loadNotebookLocked(lease, notebookId));
    const back = backlinksTo(state.entries, state.byId.get(target.noteId));
    assert.equal(back.length, 1);
    assert.equal(back[0].id, linker.noteId);
    const moved = run(lease => store.moveNoteLocked(lease, { operationId: op('mv'), notebookId, noteId: target.noteId, title: 'Magic rules', expectedRevision: target.revision }));
    assert.equal(moved.status, 'success');
    const text = run(lease => store.readNoteLocked(lease, { notebookId, noteId: linker.noteId }).entry.text);
    assert.ok(text.includes('[[Magic rules|Healing rules]]'));
    assert.ok(text.includes('[[Magic rules#Established rules]]'));
    assert.ok(text.includes('`[[Magic system]]` literal'));
    assert.ok(text.includes('```\n[[Magic system]]\n```'));
    state = run(lease => store.loadNotebookLocked(lease, notebookId));
    assert.equal(state.byId.get(target.noteId).path, 'Worldbuilding/Magic rules.md');
    const out = outgoingLinks(state.entries, state.byId.get(linker.noteId));
    assert.ok(out.every(link => link.status === 'resolved'));
});

test('duplicate titles produce ambiguity, not an arbitrary target', t => {
    const { run, notebookId } = prepared(t);
    run(lease => store.createNoteLocked(lease, { operationId: op('d1'), notebookId, folder: 'A', title: 'Twin', text: '' }));
    run(lease => store.createNoteLocked(lease, { operationId: op('d2'), notebookId, folder: 'B', title: 'Twin', text: '' }));
    const linker = run(lease => store.createNoteLocked(lease, { operationId: op('d3'), notebookId, title: 'Ref', text: '[[Twin]] [[A/Twin]] [[Ghost]]' }));
    const state = run(lease => store.loadNotebookLocked(lease, notebookId));
    const out = outgoingLinks(state.entries, state.byId.get(linker.noteId));
    assert.equal(out[0].status, 'ambiguous');
    assert.equal(out[0].candidates.length, 2);
    assert.equal(out[1].status, 'resolved');
    assert.equal(out[2].status, 'missing');
});

test('search finds titles and body text with snippets', t => {
    const { run, notebookId } = prepared(t);
    run(lease => store.createNoteLocked(lease, { operationId: op('s1'), notebookId, title: 'Harbour', text: 'The lighthouse keeper sings.' }));
    run(lease => store.createNoteLocked(lease, { operationId: op('s2'), notebookId, title: 'Lighthouse', text: '---\ntags: [coast]\n---\nTall.' }));
    const state = run(lease => store.loadNotebookLocked(lease, notebookId));
    const result = searchEntries(state.entries, { query: 'lighthouse' });
    assert.equal(result.total, 2);
    assert.equal(result.results[0].title, 'Lighthouse');
    assert.ok(result.results.some(row => row.snippet && row.snippet.includes('lighthouse')));
    assert.equal(searchEntries(state.entries, { tag: 'coast' }).total, 1);
});

test('trash, restore and permanent delete are distinct', t => {
    const { run, notebookId } = prepared(t);
    const note = run(lease => store.createNoteLocked(lease, { operationId: op('tr'), notebookId, title: 'Bin me', text: 'keep this' }));
    const trashed = run(lease => store.trashNoteLocked(lease, { operationId: op('tr1'), notebookId, noteId: note.noteId }));
    assert.throws(() => run(lease => store.readNoteLocked(lease, { notebookId, noteId: note.noteId })), error => error.status === 404);
    const restored = run(lease => store.restoreTrashLocked(lease, { operationId: op('tr2'), notebookId, trashId: trashed.trashId }));
    assert.equal(restored.sameIdentity, true);
    assert.equal(run(lease => store.readNoteLocked(lease, { notebookId, noteId: note.noteId }).entry.text), 'keep this');
    const again = run(lease => store.trashNoteLocked(lease, { operationId: op('tr3'), notebookId, noteId: note.noteId }));
    run(lease => store.deleteTrashLocked(lease, { operationId: op('tr4'), notebookId, trashId: again.trashId }));
    assert.equal(run(lease => store.listTrashLocked(lease, notebookId)).length, 0);
});

test('restoring an old revision is a new change and stale restores offer a copy', t => {
    const { run, notebookId } = prepared(t);
    const note = run(lease => store.createNoteLocked(lease, { operationId: op('h'), notebookId, title: 'Hist', text: 'one' }));
    const two = run(lease => store.updateNoteLocked(lease, { operationId: op('h2'), notebookId, noteId: note.noteId, expectedRevision: note.revision, reason: 'checkpoint', changes: [{ type: 'replace_all', markdown: 'two' }] }));
    const history = run(lease => store.listHistoryLocked(lease, { notebookId, noteId: note.noteId }));
    const original = history.find(entry => entry.revision === note.revision);
    assert.ok(original);
    assert.throws(() => run(lease => store.restoreRevisionLocked(lease, { operationId: op('h3'), notebookId, noteId: note.noteId, historyId: original.id, expectedRevision: note.revision })), error => error.status === 409);
    const copy = run(lease => store.restoreRevisionLocked(lease, { operationId: op('h4'), notebookId, noteId: note.noteId, historyId: original.id, asCopy: true }));
    assert.notEqual(copy.noteId, note.noteId);
    const restored = run(lease => store.restoreRevisionLocked(lease, { operationId: op('h5'), notebookId, noteId: note.noteId, historyId: original.id, expectedRevision: two.revision }));
    assert.equal(restored.status, 'success');
    assert.equal(run(lease => store.readNoteLocked(lease, { notebookId, noteId: note.noteId }).entry.text), 'one');
    const after = run(lease => store.listHistoryLocked(lease, { notebookId, noteId: note.noteId }));
    assert.ok(after.some(entry => entry.revision === two.revision));
});

test('external edits, deletes and duplicate ids are reconciled without overwriting', t => {
    const { run, notebookId, root } = prepared(t);
    const note = run(lease => store.createNoteLocked(lease, { operationId: op('x'), notebookId, title: 'Ext', text: 'mine' }));
    const content = path.join(root, 'notebooks', notebookId);
    fs.writeFileSync(path.join(content, note.path), 'theirs');
    fs.writeFileSync(path.join(content, 'Copied.md'), `---\nneconyan_id: ${note.noteId}\n---\ncopy`);
    const state = run(lease => store.loadNotebookLocked(lease, notebookId, { force: true }));
    assert.equal(state.byId.get(note.noteId).text, 'theirs');
    const copied = state.entries.find(entry => entry.path === 'Copied.md');
    assert.ok(copied);
    assert.notEqual(copied.id, note.noteId);
    const history = run(lease => store.listHistoryLocked(lease, { notebookId, noteId: note.noteId }));
    assert.ok(history.some(entry => entry.origin === 'external'));
    fs.rmSync(path.join(content, note.path));
    const after = run(lease => store.loadNotebookLocked(lease, notebookId, { force: true }));
    assert.equal(after.byId.has(note.noteId), false);
    const trash = run(lease => store.listTrashLocked(lease, notebookId));
    assert.ok(trash.some(entry => entry.noteId === note.noteId && entry.origin === 'external'));
});

test('a lost cache index is rebuilt from files and the manifest', t => {
    const { run, notebookId } = prepared(t);
    const note = run(lease => store.createNoteLocked(lease, { operationId: op('i'), notebookId, title: 'Indexed', text: 'body words' }));
    run(lease => store.setFavouriteLocked(lease, { operationId: op('i2'), notebookId, noteId: note.noteId, favourite: true }));
    const state = run(lease => {
        store.invalidateNotebookCache(lease);
        return store.loadNotebookLocked(lease, notebookId, { force: true });
    });
    assert.equal(state.byId.get(note.noteId).favourite, true);
    assert.equal(searchEntries(state.entries, { query: 'body words' }).total, 1);
});

test('paths reject traversal and unsafe names', async () => {
    const { normaliseRelativePath } = await import('../src/notebooks/paths.js');
    for (const bad of ['../x.md', 'a/../../x.md', 'C:/x.md', '\\\\server\\x', 'a\u0000b.md', '.obsidian/app.json', 'CON.md']) {
        assert.throws(() => normaliseRelativePath(bad), bad);
    }
    assert.equal(normaliseRelativePath('Worldbuilding/Magic system.md'), 'Worldbuilding/Magic system.md');
});

const deletion = await import('../src/notebooks/deletion.js');
const controlOf = (root, notebookId) => path.join(root, 'notebook-control', notebookId);
const contentOf = (root, notebookId) => path.join(root, 'notebooks', notebookId);
const tombstoneOf = (root, notebookId) => path.join(root, 'notebook-control', '_deleted', notebookId);
const gone = directory => !fs.existsSync(directory);

test('deleting a notebook removes its files, replays once and refuses a missing notebook', t => {
    const { run, notebookId, root } = prepared(t);
    const otherId = run(lease => store.createNotebookLocked(lease, { operationId: op('other'), name: 'Other' })).notebook.id;
    run(lease => store.createNoteLocked(lease, { operationId: op('note'), notebookId, title: 'Doomed', text: 'gone soon' }));
    run(lease => store.loadNotebookLocked(lease, notebookId));
    const operationId = op('delete');

    const first = run(lease => store.deleteNotebookLocked(lease, { operationId, notebookId }));
    assert.equal(first.status, 'success');
    assert.equal(first.committed, true);
    assert.equal(first.permanentlyDeleted, true);
    assert.equal(first.replayed, undefined);
    assert.deepEqual(first.deleted, { id: notebookId, name: 'Notebook', noteCount: 1 });
    assert.ok(gone(controlOf(root, notebookId)), 'the control folder is removed');
    assert.ok(gone(contentOf(root, notebookId)), 'the content folder is removed');
    assert.deepEqual(run(lease => store.listNotebookIdsLocked(lease)), [otherId]);
    assert.throws(() => run(lease => store.readManifestLocked(lease, notebookId)), error => error.code === 'NOTEBOOK_NOT_FOUND' && error.status === 404);
    assert.throws(() => run(lease => store.loadNotebookLocked(lease, notebookId)), error => error.code === 'NOTEBOOK_NOT_FOUND');

    const again = run(lease => store.deleteNotebookLocked(lease, { operationId, notebookId }));
    assert.equal(again.replayed, true);
    assert.deepEqual(again.deleted, first.deleted, 'a replay returns the original result although the notebook is gone');
    assert.throws(() => run(lease => store.deleteNotebookLocked(lease, { operationId, notebookId: otherId })), error => error.code === 'OPERATION_REUSED' && error.status === 409);
    assert.throws(() => run(lease => store.deleteNotebookLocked(lease, { operationId: op('missing'), notebookId })), error => error.code === 'NOTEBOOK_NOT_FOUND' && error.status === 404);
    assert.throws(() => run(lease => store.deleteNotebookLocked(lease, { operationId: op('invalid'), notebookId: 'nb_../x' })), error => error.code === 'NOTEBOOK_NOT_FOUND' && error.status === 404);
    assert.deepEqual(run(lease => store.listNotebookIdsLocked(lease)), [otherId], 'the other notebook is untouched');
});

test('deleting the last notebook leaves a fresh empty one behind', async t => {
    const { f, run, notebookId, root } = prepared(t);
    const result = await deletion.deleteNotebook(f.scope, { operationId: op('last'), notebookId });
    assert.equal(result.status, 'success');
    assert.match(result.replacement.id, /^nb_[a-f0-9]{16}$/);
    assert.notEqual(result.replacement.id, notebookId);
    assert.equal(result.replacement.name, 'Notebook');
    assert.equal(result.replacement.noteCount, 0);
    assert.deepEqual(result.notebooks.map(notebook => notebook.id), [result.replacement.id]);
    assert.deepEqual(result.imports, []);
    assert.ok(gone(contentOf(root, notebookId)));
    assert.ok(fs.existsSync(controlOf(root, result.replacement.id)), 'the replacement is on disk');
    const kept = await deletion.deleteNotebook(f.scope, { operationId: op('kept'), notebookId: result.replacement.id });
    // Deleting the replacement creates another one, and the first stays deleted.
    assert.notEqual(kept.replacement.id, result.replacement.id);
    assert.deepEqual(run(lease => store.listNotebookIdsLocked(lease)), [kept.replacement.id]);
});

test('an interrupted deletion is finished and nothing rebuilds the notebook', t => {
    const { run, notebookId, root } = prepared(t);
    const manifest = JSON.parse(fs.readFileSync(path.join(controlOf(root, notebookId), 'manifest.json'), 'utf8'));
    const marker = { schema: 1, operationId: op('interrupted'), at: new Date().toISOString(), id: notebookId, name: manifest.name, noteCount: 1 };

    // 1. The journal entry exists but the marker was never written: the notebook is intact and deletes normally.
    const planned = marker.operationId;
    run(lease => store.createNoteLocked(lease, { operationId: op('note'), notebookId, title: 'Doomed', text: 'still here' }));
    run(lease => store.runOperationLocked(lease, { operationId: planned, kind: 'delete-notebook', args: { notebookId } }, () => ({ pending: true })));
    assert.deepEqual(run(lease => store.deletedNotebookIdsLocked(lease)), []);
    assert.equal(run(lease => store.readManifestLocked(lease, notebookId)).name, manifest.name);

    // 2. The marker is durable but nothing has moved yet: the notebook already counts as gone.
    fs.writeFileSync(path.join(controlOf(root, notebookId), 'deletion.json'), JSON.stringify(marker));
    assert.deepEqual(run(lease => store.deletedNotebookIdsLocked(lease)), [notebookId]);
    assert.deepEqual(run(lease => store.listNotebookIdsLocked(lease)), []);
    assert.throws(() => run(lease => store.readManifestLocked(lease, notebookId)), error => error.code === 'NOTEBOOK_NOT_FOUND' && error.status === 404);
    assert.throws(() => run(lease => store.loadNotebookLocked(lease, notebookId)), error => error.code === 'NOTEBOOK_NOT_FOUND');
    assert.throws(() => run(lease => store.createNotebookRecordLocked(lease, { id: notebookId, name: 'Rebuilt' })), error => error.code === 'NOTEBOOK_DELETED' && error.status === 409);
    assert.ok(fs.existsSync(path.join(contentOf(root, notebookId), 'Inbox')), 'a failed delete leaves the content in place for the sweep');

    // 3. The control folder moved aside and the content folder is still there: the sweep removes the rest.
    fs.mkdirSync(path.dirname(tombstoneOf(root, notebookId)), { recursive: true });
    fs.renameSync(controlOf(root, notebookId), tombstoneOf(root, notebookId));
    assert.deepEqual(run(lease => store.deletedNotebookIdsLocked(lease)), [notebookId]);
    assert.ok(fs.existsSync(tombstoneOf(root, notebookId)), 'the interruption is reproduced before the sweep');

    const recovered = run(lease => deletion.recoverDeletedNotebooksLocked(lease));
    assert.deepEqual(recovered, [{ id: notebookId, name: manifest.name, noteCount: 1 }]);
    assert.ok(gone(contentOf(root, notebookId)), 'the content folder is removed by the sweep');
    assert.ok(gone(tombstoneOf(root, notebookId)), 'the moved folder is removed by the sweep');
    assert.ok(gone(controlOf(root, notebookId)), 'no control folder comes back');
    assert.deepEqual(run(lease => store.deletedNotebookIdsLocked(lease)), []);
    assert.deepEqual(run(lease => deletion.recoverDeletedNotebooksLocked(lease)), [], 'a second sweep has nothing to do');
    const journal = JSON.parse(fs.readFileSync(path.join(root, 'notebook-control', '_operations.json'), 'utf8'));
    assert.equal(journal.entries[planned].state, 'done', 'the interrupted operation finished and keeps its replay record');
    assert.equal(journal.entries[planned].result.deleted.noteCount, 1);
    const replay = run(lease => store.deleteNotebookLocked(lease, { operationId: planned, notebookId }));
    assert.equal(replay.replayed, true);
    assert.equal(replay.deleted.noteCount, 1);
    assert.ok(!fs.existsSync(tombstoneOf(root, notebookId)), 'a replay leaves nothing behind');
});

test('a retried request for an interrupted deletion reports the finished deletion', async t => {
    const { f, run, notebookId, root } = prepared(t);
    run(lease => store.createNoteLocked(lease, { operationId: op('note'), notebookId, title: 'Doomed', text: 'still here' }));
    const operationId = op('interrupted');
    run(lease => store.runOperationLocked(lease, { operationId, kind: 'delete-notebook', args: { notebookId } }, ({ setPlan }) => {
        setPlan({ type: 'delete-notebook', notebookId, deleted: { id: notebookId, name: 'Notebook', noteCount: 1 } });
        return { pending: true };
    }));
    const moved = tombstoneOf(root, notebookId);
    fs.mkdirSync(path.dirname(moved), { recursive: true });
    fs.renameSync(controlOf(root, notebookId), moved);
    assert.ok(fs.existsSync(contentOf(root, notebookId)));

    const retried = await deletion.deleteNotebook(f.scope, { operationId, notebookId });
    assert.equal(retried.replayed, true);
    assert.deepEqual(retried.deleted, { id: notebookId, name: 'Notebook', noteCount: 1 });
    assert.ok(gone(contentOf(root, notebookId)), 'the retry finishes the removal');
    assert.ok(gone(moved));
    assert.match(retried.replacement.id, /^nb_[a-f0-9]{16}$/);
    assert.deepEqual(run(lease => store.listNotebookIdsLocked(lease)), [retried.replacement.id]);
    const late = deletion.deleteNotebook(f.scope, { operationId: op('late'), notebookId });
    await assert.rejects(late, error => error.code === 'NOTEBOOK_NOT_FOUND' && error.status === 404);
});

test('deleting a notebook prunes the records that point at it and keeps the delete replay record', t => {
    const { run, notebookId, root } = prepared(t);
    const note = run(lease => store.createNoteLocked(lease, { operationId: op('note'), notebookId, title: 'Doomed', text: 'body' }));
    const stale = op('stale');
    run(lease => store.runOperationLocked(lease, { operationId: stale, kind: 'update-note', args: { notebookId } }, ({ setPlan }) => {
        setPlan({ type: 'write', notebookId, noteId: note.noteId });
        return { pending: true };
    }));
    const unrelated = op('unrelated');
    run(lease => store.runOperationLocked(lease, { operationId: unrelated, kind: 'rename-notebook', args: { notebookId: 'nb_0000000000000000' } }, ({ setPlan }) => {
        setPlan({ type: 'write', notebookId: 'nb_0000000000000000', noteId: 'n_0000000000000000' });
        return { pending: true };
    }));
    const operationId = op('delete');
    run(lease => store.deleteNotebookLocked(lease, { operationId, notebookId }));
    const journal = JSON.parse(fs.readFileSync(path.join(root, 'notebook-control', '_operations.json'), 'utf8'));
    assert.equal(journal.entries[stale], undefined, 'a pending change to a deleted note can never finish');
    assert.equal(journal.entries[unrelated].state, 'pending', 'other pending changes are kept');
    assert.equal(journal.entries[operationId].state, 'done', 'the delete keeps its replay record');
});

test('the deletion helpers refuse anything that is not a notebook id before touching the disk', t => {
    const { run, notebookId, root } = prepared(t);
    const operationId = op('guard');
    for (const bad of ['../x', `..${path.sep}..${path.sep}${notebookId}`, `notebooks/${notebookId}`, 'nb_0000000000000000/..', '']) {
        assert.throws(() => run(lease => store.markNotebookDeletionLocked(lease, { operationId, notebookId: bad })), error => error.code === 'NOTEBOOK_NOT_FOUND' && error.status === 404, `mark ${JSON.stringify(bad)}`);
        assert.throws(() => run(lease => store.deleteNotebookLocked(lease, { operationId, notebookId: bad })), error => error.code === 'NOTEBOOK_NOT_FOUND' && error.status === 404, `delete ${JSON.stringify(bad)}`);
        assert.throws(() => run(lease => store.finishNotebookDeletionLocked(lease, bad)), error => error.code === 'NOTEBOOK_NOT_FOUND' && error.status === 404, `finish ${JSON.stringify(bad)}`);
    }
    assert.ok(fs.existsSync(path.join(contentOf(root, notebookId), 'Inbox')), 'the notebook itself is untouched');
    assert.ok(!fs.existsSync(path.join(root, 'notebook-control', '_deleted')), 'nothing was moved aside');
    assert.ok(!fs.existsSync(path.join(root, 'notebook-control', 'x')), 'nothing was created outside a notebook folder');
    assert.ok(!fs.existsSync(path.join(root, 'notebook-control', '_operations.json')), 'a refused request opens no journal entry');
});

test('what points at a notebook is pruned while its tombstone still exists, so a crash repeats the pruning', t => {
    const { run, notebookId, root } = prepared(t);
    const seen = [];
    const operationId = op('prune');
    const forgetReferences = (lease, id) => seen.push({ id, tombstone: fs.existsSync(tombstoneOf(root, id)), journalClosed: store.readOperationLocked(lease, operationId)?.state ?? null });
    const result = run(lease => store.deleteNotebookLocked(lease, { operationId, notebookId, forgetReferences }));
    assert.deepEqual(seen, [{ id: notebookId, tombstone: true, journalClosed: 'done' }], 'references go while the tombstone is on disk and the replay record is already written');
    assert.ok(gone(tombstoneOf(root, notebookId)), 'the tombstone goes last');
    assert.match(result.replacement.id, /^nb_[a-f0-9]{16}$/, 'the result carries the replacement');
    assert.equal(run(lease => store.readOperationLocked(lease, operationId)).result.replacement.id, result.replacement.id, 'the stored replay result names the same replacement');
});

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fixture } from './roleplay-transactions-fixture.js';
import { withRoleplayAccount } from '../src/roleplay-store.js';
import * as litterbox from '../src/litterbox/store.js';
import { recoverLitterboxLocked } from '../src/litterbox/recovery.js';
import { keyToEnv } from '../src/util.js';

const BOOK = 'worlds/Harbour.json';

function setup(t) {
    const f = fixture(t);
    const { directories } = f.scope;
    fs.mkdirSync(path.join(directories.root, 'worlds'), { recursive: true });
    fs.writeFileSync(path.join(directories.root, BOOK), '{"entries":{}}');
    const locked = operation => withRoleplayAccount({ owner: f.scope.owner, directories }, null, operation);
    const live = relative => path.join(directories.root, relative);
    const folder = id => path.join(directories.root, 'litterbox', 'items', id);
    const staged = async (kind = 'lorebook', files = [[BOOK, 'record']]) => {
        const item = litterbox.createItem(directories, { kind, label: 'Harbour', origin: { file: files[0][0] } });
        t.after(() => litterbox.releaseItem(item));
        for (const [relative, role] of files) await litterbox.copyIntoItem(item, relative, role);
        return litterbox.markStaged(item);
    };
    const committed = async () => {
        const item = await staged();
        fs.unlinkSync(live(BOOK));
        locked(lease => litterbox.commitItemLocked(lease, item));
        return item;
    };
    // What a new server process sees: nothing is in progress any more.
    const recover = (kinds = {}) => locked(lease => recoverLitterboxLocked(lease, directories, kinds));
    const crash = item => { litterbox.releaseItem(item); return item; };
    return { ...f, directories, locked, live, folder, staged, committed, recover, crash };
}

/** A character with one chat: the smallest kind with a main file and a file that hangs from it. */
const CARD = 'characters/Harbour.png';
const CHAT = 'chats/Harbour/Pier.jsonl';
function character(s) {
    fs.mkdirSync(path.dirname(s.live(CHAT)), { recursive: true });
    fs.writeFileSync(s.live(CARD), 'card');
    fs.writeFileSync(s.live(CHAT), 'chat');
    return s.staged('character', [[CARD, 'card'], [CHAT, 'chat']]);
}

test('the Litterbox is on until it is switched off', t => {
    setup(t);
    assert.equal(litterbox.litterboxEnabled(), true);
    const key = keyToEnv('litterbox.enabled');
    process.env[key] = 'false';
    t.after(() => { delete process.env[key]; });
    assert.equal(litterbox.litterboxEnabled(), false);
});

test('a copy is whole, separate and private before anything is deleted', async t => {
    const s = setup(t);
    fs.linkSync(s.live(BOOK), s.live('worlds/Linked.json'));
    const item = await s.staged('lorebook', [[BOOK, 'record']]);
    const sync = litterbox.createItem(s.directories, { kind: 'lorebook', label: 'Harbour', origin: {} });
    t.after(() => litterbox.releaseItem(sync));
    litterbox.copyIntoItemSync(sync, BOOK, 'record');
    assert.deepEqual(sync.manifest.files, item.manifest.files);
    for (const entry of [item, sync]) {
        const copy = fs.lstatSync(litterbox.payloadPath(entry, BOOK));
        assert.equal(copy.nlink, 1);
        assert.equal(copy.isFile(), true);
        assert.equal(litterbox.payloadIntact(entry, entry.manifest.files[0]), true);
    }
    assert.equal(item.manifest.bytes, fs.statSync(s.live(BOOK)).size);
    assert.equal(litterbox.readItem(s.directories, item.id).manifest.state, 'staged');
});

test('a source or path outside the library is refused', async t => {
    const s = setup(t);
    const item = litterbox.createItem(s.directories, { kind: 'lorebook', label: 'x', origin: {} });
    t.after(() => litterbox.releaseItem(item));
    for (const bad of ['../secret', 'worlds/../../secret', '/etc/passwd', 'worlds//a', './a', '', 'litterbox/settings.json', 'a\0b']) {
        await assert.rejects(litterbox.copyIntoItem(item, bad, 'record'), { code: 'LITTERBOX_INVALID' }, bad);
    }
    fs.symlinkSync(s.live(BOOK), s.live('worlds/Link.json'));
    await assert.rejects(litterbox.copyIntoItem(item, 'worlds/Link.json', 'record'), { code: 'LITTERBOX_INVALID' });
    fs.symlinkSync(s.live('worlds'), s.live('elsewhere'));
    await assert.rejects(litterbox.copyIntoItem(item, 'elsewhere/Harbour.json', 'record'), { code: 'LITTERBOX_INVALID' });
    await assert.rejects(litterbox.copyIntoItem(item, 'worlds/Missing.json', 'record'), { code: 'LITTERBOX_SOURCE_CHANGED' });
    assert.throws(() => litterbox.markStaged(item), { code: 'LITTERBOX_INVALID' });
});

test('an original that changed or vanished after the copy stops the delete', async t => {
    const s = setup(t);
    const item = await s.staged();
    s.locked(lease => litterbox.assertOriginalsUnchangedLocked(lease, item));
    fs.writeFileSync(s.live(BOOK), '{"entries":[]}');
    assert.throws(() => s.locked(lease => litterbox.assertOriginalsUnchangedLocked(lease, item)),
        { code: 'LITTERBOX_SOURCE_CHANGED', message: 'This changed while it was being moved. Nothing was deleted. Try again.' });
    fs.unlinkSync(s.live(BOOK));
    assert.throws(() => s.locked(lease => litterbox.assertOriginalsUnchangedLocked(lease, item)), { code: 'LITTERBOX_SOURCE_CHANGED' });
});

test('only the allowed state moves are possible', async t => {
    const s = setup(t);
    const { directories, locked } = s;
    const item = await s.staged();
    assert.throws(() => litterbox.markStaged(item), { code: 'LITTERBOX_INVALID' });
    assert.throws(() => locked(lease => litterbox.beginRestoreLocked(lease, item.id, [{}])), { code: 'LITTERBOX_ITEM_GONE' });
    assert.throws(() => locked(lease => litterbox.beginPurgeLocked(lease, item.id)), { code: 'LITTERBOX_ITEM_GONE' });
    fs.unlinkSync(s.live(BOOK));
    const receipt = locked(lease => litterbox.commitItemLocked(lease, item, 5000));
    assert.deepEqual(receipt, { id: item.id, batch: item.id, kind: 'lorebook', label: 'Harbour' });
    assert.throws(() => locked(lease => litterbox.commitItemLocked(lease, item)), { code: 'LITTERBOX_INVALID' });
    assert.throws(() => litterbox.discardItem(directories, item.id), { code: 'LITTERBOX_INVALID' });

    const restoring = locked(lease => litterbox.beginRestoreLocked(lease, item.id, [{ role: 'record' }, { role: 'chat' }]));
    assert.deepEqual(restoring.manifest.restore.steps.map(step => step.operationKey), [1, 2].map(n => `litterbox:${item.id}:restore:${n}`));
    assert.throws(() => locked(lease => litterbox.beginPurgeLocked(lease, item.id)), { code: 'LITTERBOX_RESTORING' });
    assert.throws(() => litterbox.discardItem(directories, item.id), { code: 'LITTERBOX_INVALID' });
    locked(lease => litterbox.refuseRestoreLocked(lease, restoring));
    assert.equal(litterbox.readItem(directories, item.id).manifest.state, 'committed');

    const again = locked(lease => litterbox.beginRestoreLocked(lease, item.id, [{ role: 'record' }, { role: 'chat' }]));
    locked(lease => litterbox.markRestoreStepLocked(lease, again, 1, { name: 'Harbour' }));
    assert.throws(() => locked(lease => litterbox.refuseRestoreLocked(lease, again)), { code: 'LITTERBOX_INVALID' });
    assert.throws(() => locked(lease => litterbox.finishRestoreLocked(lease, again)), { code: 'LITTERBOX_INVALID' });
    const resumed = locked(lease => litterbox.beginRestoreLocked(lease, item.id, [{ role: 'other' }]));
    assert.deepEqual(resumed.manifest.restore.steps.map(step => [step.role, step.done]), [['record', true], ['chat', false]]);
    locked(lease => litterbox.markRestoreStepLocked(lease, resumed, 2));
    locked(lease => litterbox.finishRestoreLocked(lease, resumed));
    assert.throws(() => litterbox.readItem(directories, item.id), { code: 'LITTERBOX_ITEM_GONE', status: 404 });
    assert.deepEqual(litterbox.itemFolders(directories), []);
});

test('the list is newest first, in pages, with totals and without unfinished copies', async t => {
    const s = setup(t);
    const ids = [];
    for (let index = 0; index < 3; index++) {
        fs.writeFileSync(s.live(BOOK), '{"entries":{}}');
        const item = await s.staged();
        s.locked(lease => litterbox.commitItemLocked(lease, item, 1000 + index));
        ids.unshift(item.id);
    }
    await s.staged();
    const all = litterbox.listItems(s.directories);
    assert.deepEqual(all.items.map(item => item.id), ids);
    assert.deepEqual([all.total, all.count, all.bytes], [3, 3, 42]);
    assert.deepEqual(litterbox.listItems(s.directories, { offset: 1, limit: 1 }).items.map(item => item.id), [ids[1]]);
    assert.equal(litterbox.listItems(s.directories, { kind: 'preset' }).total, 0);
    assert.equal(litterbox.listItems(s.directories, { kind: ['preset', 'lorebook'] }).total, 3);
});

test('a purge leaves every list at once and then removes the files', async t => {
    const s = setup(t);
    const item = await s.committed();
    const purging = s.locked(lease => litterbox.beginPurgeLocked(lease, item.id));
    assert.equal(fs.existsSync(litterbox.payloadPath(purging, BOOK)), true);
    assert.equal(litterbox.listItems(s.directories).total, 0);
    assert.throws(() => litterbox.readItem(s.directories, item.id), { code: 'LITTERBOX_ITEM_GONE' });
    litterbox.finishPurge(s.directories, item.id);
    assert.deepEqual(fs.readdirSync(path.dirname(s.folder(item.id))), []);
});

test('a damaged record is kept, shown as unreadable and only removed on request', async t => {
    const s = setup(t);
    const damaged = await s.committed();
    fs.writeFileSync(path.join(s.folder(damaged.id), 'manifest.json'), '{"schema":1,');
    fs.writeFileSync(s.live(BOOK), '{}');
    const newer = await s.committed();
    const manifest = path.join(s.folder(newer.id), 'manifest.json');
    fs.writeFileSync(manifest, JSON.stringify({ ...JSON.parse(fs.readFileSync(manifest, 'utf8')), schema: 2 }));
    s.recover();
    assert.deepEqual(new Set(litterbox.listItems(s.directories).items.map(item => `${item.id} ${item.kind}`)), new Set([`${damaged.id} unreadable`, `${newer.id} unreadable`]));
    assert.equal(fs.existsSync(path.join(s.folder(damaged.id), 'manifest.damaged')), true);
    assert.equal(fs.existsSync(manifest), true, 'a record from a later version stays for that version');
    assert.throws(() => litterbox.readItem(s.directories, damaged.id), { code: 'LITTERBOX_ITEM_UNREADABLE' });
    assert.throws(() => s.locked(lease => litterbox.beginPurgeLocked(lease, damaged.id)), { code: 'LITTERBOX_ITEM_UNREADABLE' });
    assert.equal(fs.existsSync(path.join(s.folder(damaged.id), 'payload', BOOK)), true);
    s.locked(lease => litterbox.removeUnreadableLocked(lease, damaged.id));
    litterbox.finishPurge(s.directories, damaged.id);
    assert.equal(litterbox.listItems(s.directories).total, 1);
});

test('a record that cannot be read for a moment is not called damaged', async t => {
    const s = setup(t);
    const item = await s.committed();
    const manifest = path.join(s.folder(item.id), 'manifest.json');
    const read = fs.readFileSync;
    t.mock.method(fs, 'readFileSync', (filename, ...rest) => {
        if (filename === manifest) throw Object.assign(new Error('busy'), { code: 'EIO' });
        return read(filename, ...rest);
    });
    assert.throws(() => litterbox.listItems(s.directories), { code: 'EIO' });
    t.mock.restoreAll();
    assert.equal(litterbox.listItems(s.directories).items[0].kind, 'lorebook');
});

test('recovery: a copy that was never finished is removed and the library is untouched', async t => {
    const s = setup(t);
    const item = litterbox.createItem(s.directories, { kind: 'lorebook', label: 'x', origin: {} });
    await litterbox.copyIntoItem(item, BOOK, 'record');
    assert.deepEqual(s.recover().discarded, [], 'a copy still being made is left alone');
    s.crash(item);
    const bare = litterbox.newLitterboxId();
    fs.mkdirSync(path.join(s.folder(bare), 'payload'), { recursive: true });
    assert.deepEqual(new Set(s.recover().discarded), new Set([item.id, bare]));
    assert.deepEqual(litterbox.itemFolders(s.directories), []);
    assert.equal(fs.existsSync(s.live(BOOK)), true);
});

test('recovery: a delete that never ran drops its spare copy', async t => {
    const s = setup(t);
    const item = s.crash(await s.staged());
    assert.deepEqual(s.recover().discarded, [item.id]);
    assert.equal(fs.existsSync(s.live(BOOK)), true);
});

test('recovery: a delete that ran keeps its copy', async t => {
    const s = setup(t);
    const item = s.crash(await character(s));
    fs.unlinkSync(s.live(CARD));
    const leftovers = [];
    assert.deepEqual(s.recover({ character: { finishDeleteLocked: (_lease, found) => leftovers.push(found.id) } }).committed, [item.id]);
    assert.deepEqual(leftovers, [item.id]);
    const saved = litterbox.readItem(s.directories, item.id);
    assert.equal(saved.manifest.state, 'committed');
    assert.ok(saved.manifest.deletedAt > 0);
    assert.equal(saved.manifest.files.every(file => litterbox.payloadIntact(saved, file)), true);
});

test('recovery: a delete that stopped half way puts the missing files back', async t => {
    const s = setup(t);
    const item = s.crash(await character(s));
    fs.unlinkSync(s.live(CHAT));
    assert.deepEqual(s.recover().waiting, [item.id], 'without a way back the copy is kept');
    const putBackMissingLocked = (_lease, found) => fs.copyFileSync(litterbox.payloadPath(found, CHAT), s.live(CHAT));
    assert.deepEqual(s.recover({ character: { putBackMissingLocked } }).putBack, [item.id]);
    assert.equal(fs.readFileSync(s.live(CHAT), 'utf8'), 'chat');
    assert.deepEqual(litterbox.itemFolders(s.directories), []);
});

test('recovery: a copy that differs from the library is never thrown away', async t => {
    const s = setup(t);
    const item = s.crash(await s.staged());
    fs.writeFileSync(s.live(BOOK), '{"entries":{"0":{}}}');
    assert.deepEqual(s.recover().committed, [item.id]);
    assert.equal(fs.readFileSync(s.live(BOOK), 'utf8'), '{"entries":{"0":{}}}');
    assert.equal(litterbox.listItems(s.directories).total, 1);
});

test('recovery: a restore goes on where it stopped, and one bad item does not stop the rest', async t => {
    const s = setup(t);
    const bad = await s.committed();
    fs.writeFileSync(s.live(BOOK), '{"entries":{}}');
    const good = await s.committed();
    for (const item of [bad, good]) s.locked(lease => litterbox.beginRestoreLocked(lease, item.id, [{ role: 'record' }]));
    t.mock.method(console, 'error', () => {});
    const resumeRestoreLocked = (lease, item) => {
        if (item.id === bad.id) throw new Error('no');
        litterbox.markRestoreStepLocked(lease, item, 1);
        litterbox.finishRestoreLocked(lease, item);
    };
    const report = s.recover({ lorebook: { resumeRestoreLocked } });
    assert.deepEqual(report.restored, [good.id]);
    assert.deepEqual(report.failed, [{ id: bad.id, message: 'no' }]);
    assert.equal(litterbox.readItem(s.directories, bad.id).manifest.state, 'restoring');
    assert.deepEqual(s.recover({ lorebook: { resumeRestoreLocked: () => false } }).waiting, [bad.id]);
});

test('recovery: a purge that stopped is finished, before or after its folder was renamed', async t => {
    const s = setup(t);
    const first = await s.committed();
    fs.writeFileSync(s.live(BOOK), '{"entries":{}}');
    const second = await s.committed();
    s.locked(lease => litterbox.beginPurgeLocked(lease, first.id));
    const manifest = path.join(s.folder(second.id), 'manifest.json');
    fs.writeFileSync(manifest, JSON.stringify({ ...JSON.parse(fs.readFileSync(manifest, 'utf8')), state: 'purging' }));
    assert.deepEqual(new Set(s.recover().purged), new Set([first.id, second.id]));
    assert.deepEqual(fs.readdirSync(path.dirname(s.folder(first.id))), []);
});

test('removing a spare copy can stop at any point without leaving half an item', async t => {
    const s = setup(t);
    const item = s.crash(await s.staged());
    const remove = fs.rmSync;
    t.mock.method(fs, 'rmSync', (target, ...rest) => {
        if (String(target).includes(item.id)) throw new Error('stopped');
        return remove(target, ...rest);
    });
    assert.throws(() => litterbox.discardItem(s.directories, item.id), /stopped/);
    t.mock.restoreAll();
    assert.deepEqual(litterbox.itemFolders(s.directories), [{ id: item.id, purging: true }]);
    assert.deepEqual(s.recover().purged, [item.id]);
});

test('the timer starts at 30 days and an unreadable choice counts as Never', t => {
    const s = setup(t);
    assert.equal(litterbox.readLitterboxSettings(s.directories).retentionDays, 30);
    s.locked(lease => litterbox.writeLitterboxSettingsLocked(lease, { retentionDays: null }));
    assert.equal(litterbox.readLitterboxSettings(s.directories).retentionDays, null);
    s.locked(lease => litterbox.writeLitterboxSettingsLocked(lease, { retentionDays: 365 }));
    assert.equal(litterbox.readLitterboxSettings(s.directories).retentionDays, 365);
    for (const retentionDays of [0, 366, 1.5, '30', undefined]) {
        assert.throws(() => s.locked(lease => litterbox.writeLitterboxSettingsLocked(lease, { retentionDays })), { code: 'LITTERBOX_SETTINGS_INVALID', status: 400 });
    }
    fs.writeFileSync(path.join(s.directories.root, 'litterbox', 'settings.json'), 'x');
    assert.equal(litterbox.readLitterboxSettings(s.directories).retentionDays, null);
});

test('timer records survive a damaged file, and a full disk is noticed first', t => {
    const s = setup(t);
    const empty = { schema: 1, lastPassAt: null, items: {}, purgedTargets: [] };
    assert.deepEqual(litterbox.readLitterboxState(s.directories), empty);
    s.locked(lease => litterbox.writeLitterboxStateLocked(lease, { ...empty, lastPassAt: 7 }));
    assert.equal(litterbox.readLitterboxState(s.directories).lastPassAt, 7);
    fs.writeFileSync(path.join(s.directories.root, 'litterbox', 'state.json'), 'x');
    assert.deepEqual(litterbox.readLitterboxState(s.directories), empty);
    assert.equal(litterbox.freeSpaceFor(s.directories, 1), true);
    assert.equal(litterbox.freeSpaceFor(s.directories, Number.MAX_SAFE_INTEGER), false);
    assert.equal(litterbox.noRoom('Alice').status, 507);
});

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fixture, png, writeJournal } from './roleplay-transactions-fixture.js';
import { write as writeCard } from '../src/character-card-parser.js';
import { captureRoleplayStorageSource, readRoleplayEntity } from '../src/generation/roleplay-source.js';
import { readRoleplayAccount, roleplayStoreDirectory, withRoleplayAccount } from '../src/roleplay-store.js';
import { bootstrapRoleplayAccount, commitRoleplayLifecycleLocked, commitSingleChatWrite } from '../src/roleplay-lifecycle.js';
import { roleplayNativeHost } from '../src/endpoints/chats.js';
import { acceptSelectedRoleplayChanges, readRoleplayRecoveryReview, resetRoleplayRecoveryReviews,
    startRoleplayRecoveryReview } from '../src/roleplay-selective-recovery.js';

const card = (name, description = 'Original') => writeCard(png, JSON.stringify({ name, description }));

function replaceFile(filename, bytes) {
    fs.writeFileSync(filename + '.copy', bytes ?? fs.readFileSync(filename));
    fs.renameSync(filename + '.copy', filename);
}

async function review(scope, options) {
    const started = startRoleplayRecoveryReview(scope, options);
    await started.done;
    return readRoleplayRecoveryReview(scope, started.id);
}

function stateBytes(scope) {
    return fs.readFileSync(path.join(roleplayStoreDirectory(scope), 'state.json'));
}

function recoveryRoot(f) {
    return path.join(path.dirname(f.scope.directories.root), '_roleplay-recovery');
}

function backups(f) {
    const root = recoveryRoot(f);
    if (!fs.existsSync(root)) return [];
    return fs.readdirSync(root).flatMap(store => fs.readdirSync(path.join(root, store)).map(entry => path.join(root, store, entry)));
}

/** A library with every kind of row: edited, replaced and copied files, damage, healthy, missing and untracked files. */
function library(t) {
    resetRoleplayRecoveryReviews();
    const f = fixture(t);
    const characters = f.scope.directories.characters;
    for (const name of ['Luna', 'Mira', 'Broken', 'Gone', 'Twin']) fs.writeFileSync(path.join(characters, name + '.png'), card(name));
    commitSingleChatWrite(f.scope, f.input(), roleplayNativeHost);
    for (const name of ['Nova', 'Luna', 'Mira', 'Broken', 'Gone', 'Twin']) readRoleplayEntity(f.scope, 'character', name + '.png');
    readRoleplayEntity(f.scope, 'group', 'group');
    const before = readRoleplayAccount(f.scope);
    fs.writeFileSync(path.join(characters, 'Fresh.png'), card('Fresh'));
    const nova = path.join(characters, 'Nova.png');
    const inode = fs.statSync(nova).ino;
    fs.writeFileSync(nova, card('Nova', 'Edited in place'));
    assert.equal(fs.statSync(nova).ino, inode, 'the edit keeps the file identity');
    fs.writeFileSync(path.join(characters, 'Mira.png'), card('Mira', 'Also edited'));
    fs.writeFileSync(path.join(characters, 'Broken.png'), Buffer.from('not a png'));
    fs.rmSync(path.join(characters, 'Gone.png'));
    replaceFile(path.join(characters, 'Twin.png'));
    replaceFile(f.filename, Buffer.concat([fs.readFileSync(f.filename), Buffer.from('\n' + JSON.stringify({ name: 'Nova', is_user: false, mes: 'Edited elsewhere' }))]));
    const ids = Object.fromEntries(Object.entries(before.resources).map(([id, resource]) => [resource.kind === 'chat' ? resource.locator.chat : resource.locator.avatar ?? resource.locator.groupId, id]));
    return { ...f, before, ids };
}

test('a review sorts every tracked file into changes, problems and healthy files without writing anything', async t => {
    const f = library(t);
    const state = stateBytes(f.scope);
    const result = await review(f.scope);
    assert.equal(result.status, 'ready');
    assert.equal(result.pending, null);
    const candidates = Object.fromEntries(result.candidates.map(row => [row.id, row]));
    assert.deepEqual(Object.keys(candidates).sort(), [f.ids['Nova.png'], f.ids['Mira.png'], f.ids['Twin.png'], f.ids.Source].sort());
    assert.equal(candidates[f.ids['Nova.png']].change, 'edited');
    assert.equal(candidates[f.ids['Nova.png']].name, 'Nova');
    assert.equal(candidates[f.ids['Nova.png']].path, 'characters/Nova.png');
    assert.equal(candidates[f.ids['Nova.png']].size, fs.statSync(path.join(f.scope.directories.characters, 'Nova.png')).size);
    assert.equal(candidates[f.ids['Twin.png']].change, 'copied');
    assert.equal(candidates[f.ids.Source].change, 'replaced');
    assert.equal(candidates[f.ids.Source].context, 'Nova');
    assert.equal(candidates[f.ids.Source].path, 'chats/Nova/Source.jsonl');
    const attention = Object.fromEntries(result.attention.map(row => [row.id, row]));
    assert.equal(attention[f.ids['Broken.png']].problem, 'damaged');
    assert.match(attention[f.ids['Broken.png']].reason, /PNG/);
    assert.equal(attention[f.ids['Gone.png']].problem, 'missing');
    assert.deepEqual(result.counts, { tracked: 8, healthy: 2, candidates: 4, attention: 2, untracked: 1 });
    for (const row of [...result.candidates, ...result.attention]) {
        assert.equal(row.observed, undefined, 'internal evidence stays on the server');
        assert.equal(row.head, undefined);
    }
    assert.deepEqual(stateBytes(f.scope), state);
    assert.deepEqual(backups(f), []);
});

test('accepting a selection backs up and adopts only those files; everything else stays protected', async t => {
    const f = library(t);
    const result = await review(f.scope);
    const chosen = [f.ids['Nova.png'], f.ids.Source];
    const novaBytes = fs.readFileSync(path.join(f.scope.directories.characters, 'Nova.png'));
    const chatBytes = fs.readFileSync(f.filename);
    const receipt = acceptSelectedRoleplayChanges(f.scope, { review: result.review, select: chosen });
    assert.equal(receipt.accepted, 2);
    assert.equal(receipt.bytes, novaBytes.length + chatBytes.length);
    assert.match(receipt.backup, /^_roleplay-recovery\/[0-9a-f]{64}\/selected-[0-9a-f-]{36}$/);
    const backup = path.join(path.dirname(f.scope.directories.root), ...receipt.backup.split('/'));
    const saved = fs.readdirSync(backup, { recursive: true }).filter(entry => fs.statSync(path.join(backup, entry)).isFile()).sort();
    assert.deepEqual(saved, ['characters/Nova.png', 'chats/Nova/Source.jsonl', 'manifest.json'].map(name => name.split('/').join(path.sep)));
    assert.deepEqual(fs.readFileSync(path.join(backup, 'characters', 'Nova.png')), novaBytes);
    assert.deepEqual(fs.readFileSync(path.join(backup, 'chats', 'Nova', 'Source.jsonl')), chatBytes);
    assert.notEqual(fs.statSync(path.join(backup, 'characters', 'Nova.png')).ino, fs.statSync(path.join(f.scope.directories.characters, 'Nova.png')).ino);
    const manifest = JSON.parse(fs.readFileSync(path.join(backup, 'manifest.json'), 'utf8'));
    assert.equal(manifest.kind, 'selected-roleplay-repair');
    assert.deepEqual(manifest.files.map(file => file.id).sort(), [...chosen].sort());
    for (const file of manifest.files) assert.deepEqual(file.previous, f.before.resources[file.id], 'the previous tracking record is kept');

    const after = readRoleplayAccount(f.scope);
    assert.equal(after.dataEpoch, f.before.dataEpoch, 'selective repair keeps the account and its other records');
    assert.equal(after.accountId, f.before.accountId);
    assert.deepEqual(after.paths, f.before.paths);
    for (const [id, resource] of Object.entries(f.before.resources)) {
        if (chosen.includes(id)) {
            assert.equal(after.resources[id].revision, resource.revision + 1);
            assert.equal(after.resources[id].head.writeId, null);
            assert.notEqual(after.resources[id].head.rawHash, resource.head.rawHash);
        } else {
            assert.deepEqual(after.resources[id], resource, `${resource.kind} ${id} is untouched`);
        }
    }
    assert.equal(readRoleplayEntity(f.scope, 'character', 'Nova.png').data.data.description, 'Edited in place');
    assert.ok(captureRoleplayStorageSource(f.scope, f.locator));
    assert.throws(() => readRoleplayEntity(f.scope, 'character', 'Mira.png'), { code: 'ROLEPLAY_SOURCE_CHANGED', reason: 'protected-file' });
    assert.throws(() => readRoleplayEntity(f.scope, 'character', 'Twin.png'), { code: 'ROLEPLAY_SOURCE_CHANGED' });
    assert.throws(() => readRoleplayEntity(f.scope, 'character', 'Broken.png'));
    assert.deepEqual(fs.readFileSync(path.join(f.scope.directories.characters, 'Broken.png')), Buffer.from('not a png'), 'damaged files are never overwritten');

    assert.deepEqual(acceptSelectedRoleplayChanges(f.scope, { review: result.review, select: [...chosen].reverse() }), receipt, 'a lost response can be retried');
    assert.throws(() => acceptSelectedRoleplayChanges(f.scope, { review: result.review, select: [f.ids['Mira.png']] }), { code: 'ROLEPLAY_RECOVERY_CHANGED' });
    assert.equal(backups(f).length, 1);

    const again = await review(f.scope);
    assert.deepEqual(again.candidates.map(row => row.id).sort(), [f.ids['Mira.png'], f.ids['Twin.png']].sort(), 'unselected changes are still found');
    assert.equal(again.counts.healthy, 4);

    const source = captureRoleplayStorageSource(f.scope, f.locator);
    commitSingleChatWrite(f.scope, { operationKey: 'after-selective-repair', sourceKind: 'storage', source, mode: 'update',
        records: [...f.records, { name: 'Nova', is_user: false, mes: 'After repair' }] }, roleplayNativeHost);
    assert.match(fs.readFileSync(f.filename, 'utf8'), /After repair/);
    assert.deepEqual(fs.readFileSync(path.join(backup, 'chats', 'Nova', 'Source.jsonl')), chatBytes, 'the backup stays independent of later saves');
});

test('a source captured before the repair can no longer save over the accepted file', async t => {
    resetRoleplayRecoveryReviews();
    const f = fixture(t);
    commitSingleChatWrite(f.scope, f.input(), roleplayNativeHost);
    const old = captureRoleplayStorageSource(f.scope, f.locator);
    fs.writeFileSync(f.filename, fs.readFileSync(f.filename, 'utf8') + '\n' + JSON.stringify({ name: 'User', is_user: true, mes: 'Typed in another app' }));
    const result = await review(f.scope);
    acceptSelectedRoleplayChanges(f.scope, { review: result.review, select: result.candidates.map(row => row.id) });
    assert.throws(() => commitSingleChatWrite(f.scope, { operationKey: 'stale', sourceKind: 'storage', source: old, mode: 'update', records: f.records }, roleplayNativeHost), { code: 'ROLEPLAY_SOURCE_CHANGED' });
    assert.match(fs.readFileSync(f.filename, 'utf8'), /Typed in another app/);
});

test('files that change after the review are refused without a backup or a tracking change', async t => {
    const f = library(t);
    const result = await review(f.scope);
    fs.writeFileSync(path.join(f.scope.directories.characters, 'Nova.png'), card('Nova', 'Edited twice'));
    const state = stateBytes(f.scope);
    assert.throws(() => acceptSelectedRoleplayChanges(f.scope, { review: result.review, select: [f.ids['Nova.png'], f.ids['Mira.png']] }),
        error => error.code === 'ROLEPLAY_RECOVERY_CHANGED' && error.status === 409 && error.stale.join() === f.ids['Nova.png']);
    assert.deepEqual(stateBytes(f.scope), state);
    assert.deepEqual(backups(f), []);
    const fresh = await review(f.scope);
    const receipt = acceptSelectedRoleplayChanges(f.scope, { review: fresh.review, select: [f.ids['Nova.png']] });
    assert.equal(receipt.accepted, 1);
});

test('empty, unknown, duplicate, problem and expired selections are refused', async t => {
    const f = library(t);
    const result = await review(f.scope);
    const state = stateBytes(f.scope);
    const refused = [
        [{ review: result.review, select: [] }, 'ROLEPLAY_RECOVERY_INVALID'],
        [{ review: result.review }, 'ROLEPLAY_RECOVERY_INVALID'],
        [{ review: result.review, select: [f.ids['Nova.png'], f.ids['Nova.png']] }, 'ROLEPLAY_RECOVERY_INVALID'],
        [{ review: result.review, select: [f.ids['Luna.png']] }, 'ROLEPLAY_RECOVERY_INVALID'],
        [{ review: result.review, select: [f.ids['Broken.png']] }, 'ROLEPLAY_RECOVERY_INVALID'],
        [{ review: result.review, select: ['../state.json'] }, 'ROLEPLAY_RECOVERY_INVALID'],
        [{ review: 'not-a-review', select: [f.ids['Nova.png']] }, 'ROLEPLAY_RECOVERY_INVALID'],
        [{ review: '00000000-0000-4000-8000-000000000000', select: [f.ids['Nova.png']] }, 'ROLEPLAY_RECOVERY_CHANGED'],
    ];
    for (const [body, code] of refused) assert.throws(() => acceptSelectedRoleplayChanges(f.scope, body), { code }, JSON.stringify(body));
    assert.throws(() => acceptSelectedRoleplayChanges({ ...f.scope, owner: 'someone-else' }, { review: result.review, select: [f.ids['Nova.png']] }), { code: 'ROLEPLAY_RECOVERY_CHANGED' });
    assert.deepEqual(stateBytes(f.scope), state);
    assert.deepEqual(backups(f), []);
});

test('low disk space and interrupted backups leave tracking and the library unchanged', async t => {
    const f = library(t);
    const result = await review(f.scope);
    const select = [f.ids['Nova.png'], f.ids.Source];
    const state = stateBytes(f.scope);
    assert.throws(() => acceptSelectedRoleplayChanges(f.scope, { review: result.review, select }, { statfs: () => ({ bavail: 1, bsize: 4096 }) }),
        error => error.code === 'ROLEPLAY_RECOVERY_SPACE' && error.status === 507 && error.needed > 0);
    assert.deepEqual(backups(f), []);
    let written = 0;
    assert.throws(() => acceptSelectedRoleplayChanges(f.scope, { review: result.review, select }, { afterBackupFile: () => {
        written += 1;
        if (written === 2) throw Object.assign(new Error('disk full'), { code: 'ENOSPC' });
    } }), { code: 'ROLEPLAY_RECOVERY_SPACE' });
    assert.deepEqual(backups(f), [], 'the partial backup is removed');
    assert.deepEqual(stateBytes(f.scope), state);
    assert.throws(() => acceptSelectedRoleplayChanges(f.scope, { review: result.review, select }, { afterBackupFile: () => {
        fs.writeFileSync(path.join(f.scope.directories.characters, 'Nova.png'), card('Nova', 'Saved during the backup'));
    } }), error => error.code === 'ROLEPLAY_RECOVERY_CHANGED' && error.stale.includes(f.ids['Nova.png']));
    assert.deepEqual(backups(f), [], 'a backup of bytes that changed underneath is discarded');
    assert.deepEqual(stateBytes(f.scope), state);
    assert.match(fs.readFileSync(path.join(f.scope.directories.characters, 'Nova.png')).toString('latin1'), /Saved during the backup|chara/);
});

test('a leftover partial backup from a crash is cleared before the next repair', async t => {
    const f = library(t);
    const result = await review(f.scope);
    const store = path.join(recoveryRoot(f), path.basename(roleplayStoreDirectory(f.scope)));
    fs.mkdirSync(path.join(store, '.partial-crashed', 'characters'), { recursive: true });
    fs.writeFileSync(path.join(store, '.partial-crashed', 'characters', 'Nova.png'), 'half');
    const receipt = acceptSelectedRoleplayChanges(f.scope, { review: result.review, select: [f.ids['Nova.png']] });
    assert.deepEqual(fs.readdirSync(store), [path.basename(receipt.backup)]);
});

test('unfinished saves are flagged and pending operations stop selective repair', async t => {
    const f = library(t);
    const journal = writeJournal(f);
    const flagged = await review(f.scope);
    assert.equal(flagged.attention.find(row => row.id === f.ids.Source).problem, 'unfinished-save');
    assert.ok(!flagged.candidates.some(row => row.id === f.ids.Source), 'a chat with an unfinished save is never offered');
    fs.rmSync(journal.filename);

    const filename = path.join(f.scope.directories.characters, 'Luna.png');
    const original = fs.renameSync;
    fs.renameSync = function (source, destination) {
        if (destination === filename && source.endsWith('.tmp')) throw Object.assign(new Error('interrupted'), { code: 'EIO' });
        return original.apply(fs, arguments);
    };
    try {
        assert.throws(() => withRoleplayAccount(f.scope, null, lease => commitRoleplayLifecycleLocked(lease, {
            operationKey: 'edit', action: 'character-update', intent: { avatar: 'Luna.png' },
            steps: [{ op: 'update', kind: 'character', locator: { avatar: 'Luna.png' }, bytes: card('Luna', 'Pending') }],
        })), { code: 'EIO' });
    } finally { fs.renameSync = original; }
    const pending = await review(f.scope);
    assert.equal(pending.pending, 'lifecycle');
    const state = stateBytes(f.scope);
    assert.throws(() => acceptSelectedRoleplayChanges(f.scope, { review: pending.review, select: [f.ids['Nova.png']] }), { code: 'ROLEPLAY_RECOVERY_PENDING' });
    assert.deepEqual(stateBytes(f.scope), state);
    assert.deepEqual(backups(f), []);
});

test('a focused review checks only the chat and its cards', async t => {
    const f = library(t);
    const result = await review(f.scope, { focus: { chat: f.locator } });
    assert.deepEqual(result.focus, { chat: 'Source', group: false });
    assert.deepEqual(result.candidates.map(row => row.id).sort(), [f.ids['Nova.png'], f.ids.Source].sort());
    assert.deepEqual(result.attention, []);
    assert.equal(result.counts.tracked, 2);
    await assert.rejects(review(f.scope, { focus: { chat: { group: false, chat: '../x', avatar: 'Nova.png' } } }));
});

test('a focused group review includes the group file and its members', async t => {
    resetRoleplayRecoveryReviews();
    const f = fixture(t, true);
    commitSingleChatWrite(f.scope, f.input(), roleplayNativeHost);
    readRoleplayEntity(f.scope, 'character', 'Nova.png');
    readRoleplayEntity(f.scope, 'group', 'group');
    const groupFile = path.join(f.scope.directories.groups, 'group.json');
    fs.writeFileSync(groupFile, JSON.stringify({ id: 'group', name: 'Night shift', members: ['Nova.png'], chats: ['Source', 'New'] }));
    replaceFile(f.filename);
    const result = await review(f.scope, { focus: { chat: f.locator, groupId: 'group' } });
    const rows = Object.fromEntries(result.candidates.map(row => [row.kind, row]));
    assert.deepEqual(Object.keys(rows).sort(), ['chat', 'group']);
    assert.equal(rows.group.name, 'Night shift');
    assert.equal(rows.chat.context, 'Night shift');
    assert.equal(rows.chat.change, 'copied');
    assert.equal(rows.chat.path, 'groupChats/Source.jsonl');
    acceptSelectedRoleplayChanges(f.scope, { review: result.review, select: result.candidates.map(row => row.id) });
    readRoleplayEntity(f.scope, 'group', 'group');
    assert.ok(captureRoleplayStorageSource(f.scope, f.locator));
    bootstrapRoleplayAccount(f.scope, roleplayNativeHost);
});

test('rechecking an unchanged library reuses earlier hashes', async t => {
    const f = library(t);
    await review(f.scope);
    const open = fs.promises.open;
    let opened = 0;
    fs.promises.open = function () { opened += 1; return open.apply(fs.promises, arguments); };
    try {
        const again = await review(f.scope);
        assert.equal(again.counts.healthy, 2);
    } finally { fs.promises.open = open; }
    assert.equal(opened, 5, 'only the group name and the four files whose bytes differ from their records are read again');
});

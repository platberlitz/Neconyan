import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fixture } from './roleplay-transactions-fixture.js';

const { retainUploadedArchive } = await import('../src/operations/input-files.js');
const { captureAccountImport } = await import('../src/operations/account-import.js');
const { captureAccountBackup } = await import('../src/operations/account-backup.js');
const { captureMaintenancePlan, maintenanceReport } = await import('../src/operations/maintenance-scan.js');
const { openSavedBinary } = await import('../src/operations/binary-files.js');
const { admitOperation, finalizeOperation, readOperation } = await import('../src/operations/store.js');
const { runOperation } = await import('../src/operations/jobs.js');
const { resetRoleplayAccount } = await import('../src/roleplay-store.js');
const { createManuscript, listManuscripts, readManuscript, saveManuscript } = await import('../src/story-studio/manuscripts.js');
const { readStoryStudioState, saveStoryStudioState } = await import('../src/endpoints/story-studio.js');

function setup(t, owner) {
    const f = fixture(t, false, owner);
    return { f, base: { owner, directories: f.scope.directories } };
}

function writtenStory(directories) {
    const story = createManuscript(directories, { title: 'The Lamplighter' });
    const chat = structuredClone(story.chat);
    chat[0].manuscript.revision = crypto.randomUUID();
    chat.push({ name: 'Narrator', is_user: false, is_system: false, mes: 'The lamps came on, one by one. 🐈', extra: { image: 'user/images/lamp.png' } });
    saveManuscript(directories, { id: story.id, revision: story.revision, chat });
    const locator = { scope: 'standalone', chatId: story.id };
    const state = readStoryStudioState(directories, locator);
    saveStoryStudioState(directories, locator, { archive: [{ id: 'cut', originalIndex: 0, text: 'A cut line' }] }, state.revisions);
    return { id: story.id, chat, locator };
}

async function restore(p, key, input) {
    const plan = await captureAccountImport(p.base, p.f.scope, input, { defaults: { directories: [], files: [] } });
    const accepted = admitOperation(p.base, p.f.scope, { key, kind: 'account-import', input, plan, label: 'Restore', applyTarget: { kind: 'account', id: 'import' } });
    finalizeOperation({ ...p.base, job: accepted.job });
    await runOperation({ ...p.base, job: accepted.job, signal: new AbortController().signal, progress: async () => {} });
    assert.equal(readOperation(p.base, key).state, 'completed');
}

test('an account backup carries a blank story, and a complete restore into an empty account brings it back', async t => {
    const source = setup(t, 'story-source');
    fs.writeFileSync(path.join(source.base.directories.root, 'settings.json'), '{}');
    const { id, chat, locator } = writtenStory(source.base.directories);
    const plan = captureAccountBackup(source.base, source.f.scope, { handle: source.base.owner }, { includeSecrets: false });
    const backup = admitOperation(source.base, source.f.scope, { key: 'story-backup', kind: 'account-backup', input: {}, plan, label: 'Backup' });
    await runOperation({ ...source.base, job: backup.job, signal: new AbortController().signal, progress: async () => {} });
    const output = openSavedBinary(source.base, 'story-backup');
    let bytes;
    try { bytes = fs.readFileSync(output.fd); } finally { fs.closeSync(output.fd); }

    const target = setup(t, 'story-target');
    assert.deepEqual(listManuscripts(target.base.directories), []);
    const upload = path.join(path.dirname(target.base.directories.root), 'story-backup.zip');
    fs.writeFileSync(upload, bytes);
    const retained = await retainUploadedArchive(target.base, target.f.scope, 'story-upload', upload);
    await restore(target, 'story-restore', { mode: 'zip', inputId: retained.id, content: 'all' });
    const [listed] = listManuscripts(target.base.directories);
    assert.equal(listed.title, 'The Lamplighter');
    assert.deepEqual(readManuscript(target.base.directories, id).chat, chat);
    assert.equal(readStoryStudioState(target.base.directories, locator).archive[0].text, 'A cut line');
});

test('an account reset removes blank stories', t => {
    const p = setup(t, 'story-reset');
    writtenStory(p.base.directories);
    resetRoleplayAccount(p.base, p.f.scope, 'reset', { operationKey: 'story-reset' });
    assert.deepEqual(listManuscripts(p.base.directories), []);
    assert.equal(fs.existsSync(path.join(p.base.directories.root, 'story-studio')), false);
});

test('maintenance never offers a blank story for deletion and keeps the pictures it uses', t => {
    const p = setup(t, 'story-maintenance');
    const { id } = writtenStory(p.base.directories);
    const images = path.join(p.base.directories.root, 'user', 'images');
    fs.mkdirSync(images, { recursive: true });
    p.base.directories.userImages = images;
    fs.writeFileSync(path.join(images, 'lamp.png'), 'used');
    fs.writeFileSync(path.join(images, 'spare.png'), 'unused');
    const report = JSON.stringify(maintenanceReport(captureMaintenancePlan(p.base)));
    assert.equal(report.includes(id), false);
    assert.equal(report.includes('lamp.png'), false);
    assert.equal(report.includes('spare.png'), true);
});

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { unzipSync } from 'fflate';
import { castForModel, newPerson, renderCastEntry } from '../public/scripts/extensions/third-party/Neconyan-Story-Mode/src/cast-model.js';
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
const { mutateState } = await import('../src/mewmory/store.js');

function setup(t, owner) {
    const f = fixture(t, false, owner);
    return { f, base: { owner, directories: f.scope.directories } };
}

const IDEAS = { version: 1, items: ['open', 'chosen', 'discarded'].map(status => ({ id: status, title: `The ferry ${status} 🐈`, text: '', status })) };

function writtenStory(directories) {
    const story = createManuscript(directories, { title: 'The Lamplighter' });
    const chat = structuredClone(story.chat);
    chat[0].manuscript.revision = crypto.randomUUID();
    chat.push({ name: 'Narrator', is_user: false, is_system: false, mes: 'The lamps came on, one by one. 🐈', extra: { image: 'user/images/lamp.png' } });
    saveManuscript(directories, { id: story.id, revision: story.revision, chat });
    const locator = { scope: 'standalone', chatId: story.id };
    const state = readStoryStudioState(directories, locator);
    saveStoryStudioState(directories, locator, { archive: [{ id: 'cut', originalIndex: 0, text: 'A cut line' }], ideas: IDEAS }, state.revisions);
    return { id: story.id, chat, locator };
}

/** Switches Mewmory on in a blank story, and gives back its two files. */
function remembered(directories, id) {
    const locator = { chat: id, avatar: '', group: false, standalone: true };
    mutateState(directories, locator, state => { state.enabled = true; });
    return ['mewmory.json', 'mewmory.recovery.json'].map(name => path.join('story-studio', 'manuscripts', id, name));
}

async function restore(p, key, input) {
    const plan = await captureAccountImport(p.base, p.f.scope, input, { defaults: { directories: [], files: [] } });
    const accepted = admitOperation(p.base, p.f.scope, { key, kind: 'account-import', input, plan, label: 'Restore', applyTarget: { kind: 'account', id: 'import' } });
    finalizeOperation({ ...p.base, job: accepted.job });
    await runOperation({ ...p.base, job: accepted.job, signal: new AbortController().signal, progress: async () => {} });
    assert.equal(readOperation(p.base, key).state, 'completed');
}

async function backUp(p, key) {
    const plan = captureAccountBackup(p.base, p.f.scope, { handle: p.base.owner }, { includeSecrets: false });
    const backup = admitOperation(p.base, p.f.scope, { key, kind: 'account-backup', input: {}, plan, label: 'Backup' });
    await runOperation({ ...p.base, job: backup.job, signal: new AbortController().signal, progress: async () => {} });
    const output = openSavedBinary(p.base, key);
    try { return fs.readFileSync(output.fd); } finally { fs.closeSync(output.fd); }
}

test('an account backup carries a blank story, and a complete restore into an empty account brings it back with its ideas', async t => {
    const source = setup(t, 'story-source');
    fs.writeFileSync(path.join(source.base.directories.root, 'settings.json'), '{}');
    const { id, chat, locator } = writtenStory(source.base.directories);
    const memories = remembered(source.base.directories, id);
    const bytes = await backUp(source, 'story-backup');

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
    assert.deepEqual(readStoryStudioState(target.base.directories, locator).ideas, IDEAS);
    for (const file of memories) {
        assert.deepEqual(fs.readFileSync(path.join(target.base.directories.root, file)), fs.readFileSync(path.join(source.base.directories.root, file)), file);
    }
});

test('an account backup keeps the Cast, Private notes and people switched Off, and a complete restore brings them back', async t => {
    const source = setup(t, 'cast-source');
    const { root } = source.base.directories;
    fs.writeFileSync(path.join(root, 'settings.json'), '{}');
    const { id } = writtenStory(source.base.directories);
    const people = [
        newPerson({ name: 'Mara', role: 'Keeps the lamps', privateNotes: 'She lit the fire herself 🐈', loreUid: 0 }),
        newPerson({ name: 'Quill', role: 'The ferryman', privateNotes: 'Comes back in chapter nine', presence: 'off', loreUid: 1 }),
    ];
    const metadata = { story_mode: { enabled: true, cast: { version: 1, people } }, world_info: 'Lamplighter Book' };
    assert.deepEqual(castForModel(metadata.story_mode.cast).map(person => person.name), ['Mara']);

    const story = readManuscript(source.base.directories, id);
    const chat = structuredClone(story.chat);
    chat[0].manuscript.revision = crypto.randomUUID();
    Object.assign(chat[0].chat_metadata, structuredClone(metadata));
    saveManuscript(source.base.directories, { id, revision: story.revision, chat });
    const [header, ...passages] = source.f.records;
    fs.writeFileSync(source.f.filename, [{ ...header, chat_metadata: metadata }, ...passages].map(row => JSON.stringify(row)).join('\n'));
    fs.mkdirSync(path.join(root, 'worlds'), { recursive: true });
    fs.writeFileSync(path.join(root, 'worlds', 'Lamplighter Book.json'), JSON.stringify({
        entries: Object.fromEntries(people.map((person, uid) => [uid, { uid, ...renderCastEntry(person) }])),
    }));

    const files = [`story-studio/manuscripts/${id}/manuscript.jsonl`, 'chats/Nova/Source.jsonl', 'worlds/Lamplighter Book.json'];
    const castIn = text => JSON.parse(text.split('\n')[0]).chat_metadata.story_mode.cast.people;
    const check = read => {
        assert.deepEqual(castIn(read(files[0])), people);
        assert.deepEqual(castIn(read(files[1])), people);
        const { entries } = JSON.parse(read(files[2]));
        assert.equal(entries[0].disable, false);
        assert.equal(entries[1].comment, 'Quill');
        assert.equal(entries[1].disable, true);
        assert.equal(entries[1].agentBlacklisted, true);
    };

    const bytes = await backUp(source, 'cast-backup');
    const zip = unzipSync(bytes);
    check(name => {
        const entry = Object.keys(zip).find(key => key === name || key.endsWith(`/${name}`));
        assert.ok(entry, `${name} is in the backup`);
        return Buffer.from(zip[entry]).toString('utf8');
    });

    const target = setup(t, 'cast-target');
    fs.rmSync(target.f.filename);
    const upload = path.join(path.dirname(target.base.directories.root), 'cast-backup.zip');
    fs.writeFileSync(upload, bytes);
    const retained = await retainUploadedArchive(target.base, target.f.scope, 'cast-upload', upload);
    await restore(target, 'cast-restore', { mode: 'zip', inputId: retained.id, content: 'all' });
    check(name => fs.readFileSync(path.join(target.base.directories.root, name), 'utf8'));
});

test('an account reset removes blank stories', t => {
    const p = setup(t, 'story-reset');
    const [memories] = remembered(p.base.directories, writtenStory(p.base.directories).id);
    assert.ok(fs.existsSync(path.join(p.base.directories.root, memories)));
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

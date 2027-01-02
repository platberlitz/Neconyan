/* global globalThis */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { temporaryDirectory, withAsyncWriteLimits, withDiskRoom, withWriteLimits } from './full-disk-helpers.js';
import { fixture } from './roleplay-transactions-fixture.js';
import { writeFileAtomic, writeFileAtomicSync } from '../src/atomic-file.js';

// The fixture sets the config path, which these modules read while they load.
const { createManuscript, manuscriptDirectory, readManuscript, saveManuscript } = await import('../src/story-studio/manuscripts.js');
const { mutateState, readState, statePath, writeJson } = await import('../src/mewmory/store.js');
const { migrateGroupChatsMetadataFormat } = await import('../src/endpoints/groups.js');
const { getUserDirectoriesList, initUserStorage, migrateSystemPrompts } = await import('../src/users.js');
const { persistCharXAssets } = await import('../src/charx.js');
const { writeMetadataIndex } = await import('../src/endpoints/image-metadata.js');
const { diskCache } = await import('../src/endpoints/characters.js');

after(() => diskCache.dispose());

const root = fileURLToPath(new URL('../', import.meta.url));
const temporaryFiles = directory => fs.readdirSync(directory, { recursive: true }).filter(name => String(name).includes('.neconyan-write-'));

function story(t) {
    const f = fixture(t);
    const directories = f.scope.directories;
    const { id } = createManuscript(directories, { title: 'Long story' });
    const save = (text, revision) => {
        const current = readManuscript(directories, id);
        const chat = structuredClone(current.chat);
        chat[0].manuscript.revision = revision;
        chat.push({ name: 'Writer', is_user: false, mes: text });
        return saveManuscript(directories, { id, chat, revision: current.revision, allowShrink: true });
    };
    save('first part '.repeat(500), 'aaaaaaa1');
    save('second part '.repeat(500), 'aaaaaaa2');
    const directory = manuscriptDirectory(directories, id);
    const files = ['manuscript.jsonl', 'manuscript.previous.jsonl'].map(name => path.join(directory, name));
    return { directory, files, save, read: () => readManuscript(directories, id) };
}

test('a story save keeps the story and its previous copy when neither fits', t => {
    const { directory, files, save, read } = story(t);
    const before = files.map(file => fs.readFileSync(file, 'utf8'));
    assert.throws(() => withDiskRoom(1500, () => save('third part '.repeat(500), 'aaaaaaa3')), { code: 'ENOSPC' });
    assert.deepEqual(files.map(file => fs.readFileSync(file, 'utf8')), before);
    assert.equal(read().revision, 'aaaaaaa2');
    assert.deepEqual(temporaryFiles(directory), []);
});

test('a story save keeps the story when only its previous copy fits', t => {
    const { directory, files, save, read } = story(t);
    const before = fs.readFileSync(files[0], 'utf8');
    assert.throws(() => withDiskRoom(Buffer.byteLength(before) + 1500, () => save('third part '.repeat(500), 'aaaaaaa3')), { code: 'ENOSPC' });
    assert.equal(fs.readFileSync(files[0], 'utf8'), before);
    assert.equal(fs.readFileSync(files[1], 'utf8'), before);
    assert.deepEqual(temporaryFiles(directory), []);
    save('third part '.repeat(500), 'aaaaaaa3');
    assert.equal(read().revision, 'aaaaaaa3');
});

test('a Mewmory file that only partly fits keeps the old file', t => {
    const directory = temporaryDirectory(t);
    const filename = path.join(directory, 'memory.json');
    writeJson(filename, { memories: 'old' });
    const before = fs.readFileSync(filename, 'utf8');
    assert.throws(() => withDiskRoom(1500, () => writeJson(filename, { memories: 'new '.repeat(1000) })), { code: 'ENOSPC' });
    assert.equal(fs.readFileSync(filename, 'utf8'), before);
    assert.deepEqual(fs.readdirSync(directory), ['memory.json']);
});

test('a Mewmory change that only partly fits keeps the memories of the chat', async t => {
    const f = fixture(t);
    const { directories } = f.scope;
    const change = text => mutateState(directories, f.locator, state => { state.fullDiskTest = text; });
    await change('old');
    const filename = statePath(directories, f.locator);
    const before = fs.readFileSync(filename, 'utf8');
    await assert.rejects(async () => withDiskRoom(1500, () => change('new '.repeat(1000))), { code: 'ENOSPC' });
    assert.equal(fs.readFileSync(filename, 'utf8'), before);
    await change('newer');
    assert.equal(readState(directories, f.locator).fullDiskTest, 'newer');
});

test('the group chat migration keeps the chat and runs again after a full disk', async t => {
    const f = fixture(t);
    const { directories } = f.scope;
    const chat = path.join(directories.groupChats, 'old-chat.jsonl');
    const group = path.join(directories.groups, 'old-group.json');
    fs.writeFileSync(chat, JSON.stringify({ name: 'A', is_user: false, mes: 'words '.repeat(1000) }));
    fs.writeFileSync(group, JSON.stringify({ id: 'old-group', members: [], chats: ['old-chat'], chat_id: 'old-chat', chat_metadata: { note: 'kept' }, past_metadata: {} }));
    const before = [chat, group].map(file => fs.readFileSync(file, 'utf8'));
    await withDiskRoom(1500, () => migrateGroupChatsMetadataFormat([directories]));
    assert.deepEqual([chat, group].map(file => fs.readFileSync(file, 'utf8')), before);
    await migrateGroupChatsMetadataFormat([directories]);
    const [header, message] = fs.readFileSync(chat, 'utf8').trim().split('\n').map(line => JSON.parse(line));
    assert.equal(header.chat_metadata.note, 'kept');
    assert.equal(message.mes, 'words '.repeat(1000));
});

test('the system prompt migration moves every prompt after a full disk', async t => {
    const dataRoot = temporaryDirectory(t);
    const previousRoot = globalThis.DATA_ROOT;
    t.after(() => { globalThis.DATA_ROOT = previousRoot; });
    globalThis.DATA_ROOT = dataRoot;
    await initUserStorage(dataRoot);
    const [directories] = await getUserDirectoriesList();
    for (const folder of [directories.instruct, directories.sysprompt, directories.backups]) fs.mkdirSync(folder, { recursive: true });
    const names = ['a', 'b', 'c'];
    const preset = name => path.join(directories.instruct, `${name}.json`);
    for (const name of names) fs.writeFileSync(preset(name), JSON.stringify({ name, system_prompt: `my ${name} prompt`, output_sequence: name.repeat(2000) }));
    await withDiskRoom(3000, () => migrateSystemPrompts());
    for (const name of names) assert.equal(JSON.parse(fs.readFileSync(preset(name), 'utf8')).output_sequence, name.repeat(2000));
    assert.equal(fs.existsSync(path.join(directories.sysprompt, '.migrated')), false);
    await migrateSystemPrompts();
    for (const name of names) {
        assert.equal(JSON.parse(fs.readFileSync(path.join(directories.sysprompt, `[Migrated] ${name}.json`), 'utf8')).content, `my ${name} prompt`);
        assert.equal('system_prompt' in JSON.parse(fs.readFileSync(preset(name), 'utf8')), false);
    }
});

test('a card import that does not fit keeps the old sprites and backgrounds', t => {
    const f = fixture(t);
    const directories = { ...f.scope.directories, userImages: path.join(f.root, 'images') };
    const sprites = path.join(directories.characters, 'Cat');
    const backgrounds = path.join(sprites, 'backgrounds');
    fs.mkdirSync(backgrounds, { recursive: true });
    const list = () => [...fs.readdirSync(sprites), ...fs.readdirSync(backgrounds)].sort();
    fs.writeFileSync(path.join(sprites, 'joy.png'), 'old sprite');
    fs.writeFileSync(path.join(backgrounds, 'room.png'), 'old background');
    const assets = [
        { zipPath: 'joy', storageCategory: 'sprite', baseName: 'joy', ext: 'webp', name: 'joy' },
        { zipPath: 'room', storageCategory: 'background', baseName: 'room', ext: 'webp', name: 'room' },
    ];
    const pictures = new Map(assets.map(asset => [asset.zipPath, Buffer.from('new '.repeat(1000))]));
    const store = () => persistCharXAssets(assets, pictures, directories, 'Cat');
    assert.deepEqual(withDiskRoom(1500, store), { sprites: 0, backgrounds: 0, misc: 0 });
    assert.deepEqual(list(), ['backgrounds', 'joy.png', 'room.png']);
    assert.deepEqual(store(), { sprites: 1, backgrounds: 1, misc: 0 });
    assert.deepEqual(list(), ['backgrounds', 'joy.webp', 'room.webp']);
});

test('image details that only partly fit keep the old file', async t => {
    const directory = temporaryDirectory(t);
    await writeMetadataIndex(directory, { version: 1, images: {}, folders: [] });
    const files = fs.readdirSync(directory);
    const before = fs.readFileSync(path.join(directory, files[0]), 'utf8');
    await assert.rejects(withAsyncWriteLimits({ room: 1500 }, () => writeMetadataIndex(directory, { version: 1, images: { a: { note: 'x'.repeat(4000) } }, folders: [] })), { code: 'ENOSPC' });
    assert.equal(fs.readFileSync(path.join(directory, files[0]), 'utf8'), before);
    assert.deepEqual(fs.readdirSync(directory), files);
});

test('writes that the disk takes in pieces end up whole', async t => {
    const directory = temporaryDirectory(t);
    const filename = path.join(directory, 'file.txt');
    const text = 'naïve café 猫 '.repeat(300);
    for (const data of [text, Buffer.from(text)]) {
        withWriteLimits({ piece: 7 }, () => writeFileAtomicSync(filename, data));
        assert.equal(fs.readFileSync(filename, 'utf8'), text);
        fs.rmSync(filename);
        await withAsyncWriteLimits({ piece: 7 }, () => writeFileAtomic(filename, data));
        assert.equal(fs.readFileSync(filename, 'utf8'), text);
        fs.rmSync(filename);
    }
});

test('writes to one file finish in the order they were asked for, also after a failure', async t => {
    const filename = path.join(temporaryDirectory(t), 'file.txt');
    await assert.rejects(withAsyncWriteLimits({ room: 1500 }, () => writeFileAtomic(filename, 'x'.repeat(4000))), { code: 'ENOSPC' });
    await Promise.all(Array.from({ length: 20 }, (_, index) => writeFileAtomic(filename, String(index).repeat(20000 - index * 900))));
    assert.equal(fs.readFileSync(filename, 'utf8'), '19'.repeat(20000 - 19 * 900));
});

test('a requested mode is used, and the mode of an existing file is kept', { skip: process.platform === 'win32' }, async t => {
    const directory = temporaryDirectory(t);
    for (const [name, write] of [['sync', writeFileAtomicSync], ['async', writeFileAtomic]]) {
        const filename = path.join(directory, name);
        await write(filename, 'secret', { mode: 0o600, fsync: false });
        assert.equal(fs.statSync(filename).mode & 0o777, 0o600);
        await write(filename, 'secret again');
        assert.equal(fs.statSync(filename).mode & 0o777, 0o600);
    }
});

test('server files are not written through the library that ignores a full disk', () => {
    // Thumbnails are made again from the picture, so that file is the one left to move.
    const allowed = [path.join('src', 'endpoints', 'thumbnails.js')];
    const found = ['src', 'android', 'ios'].flatMap(folder => fs.readdirSync(path.join(root, folder), { recursive: true })
        .map(name => path.join(folder, String(name)))
        .filter(name => /\.(?:m?js)$/.test(name) && /from 'write-file-atomic'/.test(fs.readFileSync(path.join(root, name), 'utf8'))));
    assert.deepEqual(found.filter(name => !allowed.includes(name)), []);
});

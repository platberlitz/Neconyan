import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

import { fixture } from './roleplay-transactions-fixture.js';
import { tryWriteFileSync } from '../src/util.js';

// The fixture sets the config path, which the settings route reads while it loads.
const { router: settingsRouter } = await import('../src/endpoints/settings.js');
const { diskCache } = await import('../src/endpoints/characters.js');

after(() => diskCache.dispose());

const posixOnly = { skip: process.platform === 'win32' };

function temporaryDirectory(t) {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'neconyan-full-disk-'));
    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
    return directory;
}

/** Writes at most `piece` bytes per call and `room` bytes in total, then fails the way a full disk does. */
function withWriteLimits({ room = Infinity, piece = Infinity }, operation) {
    const original = fs.writeSync;
    let left = room;
    fs.writeSync = (descriptor, data, ...rest) => {
        const text = typeof data === 'string';
        const bytes = text ? Buffer.from(data, rest[1]) : Buffer.from(data.buffer, data.byteOffset, data.byteLength);
        const offset = text ? 0 : rest[0] ?? 0;
        const length = text ? bytes.byteLength : rest[1] ?? bytes.byteLength - offset;
        const position = text ? rest[0] : rest[2];
        if (length > 0 && left === 0) throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });
        const written = original(descriptor, bytes, offset, Math.min(length, left, piece), position);
        left -= written;
        return written;
    };
    try {
        return operation();
    } finally {
        fs.writeSync = original;
    }
}

const withDiskRoom = (room, operation) => withWriteLimits({ room }, operation);

for (const durable of [false, true]) {
    for (const [name, data] of [['text', 'new '.repeat(1000)], ['bytes', Buffer.from('new '.repeat(1000))]]) {
        test(`a disk with room for part of the ${name} keeps the old file${durable ? ' (durable)' : ''}`, t => {
            const directory = temporaryDirectory(t);
            const filename = path.join(directory, 'settings.json');
            fs.writeFileSync(filename, 'old contents');
            assert.throws(() => withDiskRoom(1500, () => tryWriteFileSync(filename, data, undefined, { durable })), { code: 'ENOSPC' });
            assert.equal(fs.readFileSync(filename, 'utf8'), 'old contents');
            assert.deepEqual(fs.readdirSync(directory), ['settings.json']);
        });
    }
}

test('a disk with room for part of a new file leaves no file behind', t => {
    const directory = temporaryDirectory(t);
    assert.throws(() => withDiskRoom(1500, () => tryWriteFileSync(path.join(directory, 'new.json'), 'x'.repeat(4000))), { code: 'ENOSPC' });
    assert.deepEqual(fs.readdirSync(directory), []);
});

test('a disk with room for part of the recovery file leaves the original untouched', t => {
    const directory = temporaryDirectory(t);
    const filename = path.join(directory, 'chat.jsonl');
    const before = 'old '.repeat(1000);
    fs.writeFileSync(filename, before);
    assert.throws(() => withDiskRoom(1500, () => tryWriteFileSync(filename, 'new', 'utf8', { preserveFileIdentity: true })), { code: 'ENOSPC' });
    assert.equal(fs.readFileSync(filename, 'utf8'), before);
    assert.deepEqual(fs.readdirSync(directory), ['chat.jsonl']);
});

test('a settings save that only partly fits is refused and keeps the old settings', t => {
    const f = fixture(t);
    const filename = path.join(f.scope.directories.root, 'settings.json');
    const before = JSON.stringify({ _version: 1, _settingsRevision: 1, marker: 'old' }, null, 4);
    fs.writeFileSync(filename, before);
    const answer = { status: 200 };
    const response = {
        status: code => { answer.status = code; return response; },
        send: body => { answer.body = body; return response; },
    };
    const save = settingsRouter.stack.find(layer => layer.route?.path === '/save').route.stack[0].handle;
    withDiskRoom(1500, () => save({
        body: { _version: 1, _settingsRevision: 1, marker: 'new', filler: 'x'.repeat(4000) },
        get: () => undefined,
        user: { directories: f.scope.directories, profile: { handle: f.scope.owner ?? 'fixture' } },
    }, response));
    assert.equal(answer.status, 500);
    assert.equal(fs.readFileSync(filename, 'utf8'), before);
});

test('a write the system splits into pieces is still saved whole', t => {
    const filename = path.join(temporaryDirectory(t), 'settings.json');
    const text = 'Meowlcome, 猫 '.repeat(500);
    withWriteLimits({ piece: 7 }, () => tryWriteFileSync(filename, text));
    assert.equal(fs.readFileSync(filename, 'utf8'), text);
});

test('text encodings, empty files and byte views are written as before', t => {
    const directory = temporaryDirectory(t);
    const filename = path.join(directory, 'data');
    tryWriteFileSync(filename, 'caf\u00e9', 'latin1');
    assert.deepEqual([...fs.readFileSync(filename)], [0x63, 0x61, 0x66, 0xe9]);
    tryWriteFileSync(filename, '');
    assert.equal(fs.statSync(filename).size, 0);
    tryWriteFileSync(filename, new Uint8Array([9, 1, 2, 3, 9]).subarray(1, 4));
    assert.deepEqual([...fs.readFileSync(filename)], [1, 2, 3]);
});

test('replacing a file keeps its permissions unless the caller sets them', posixOnly, t => {
    const directory = temporaryDirectory(t);
    const mode = name => fs.statSync(path.join(directory, name)).mode & 0o777;
    for (const existing of [0o640, 0o666, 0o444]) {
        const name = `existing-${existing}`;
        fs.writeFileSync(path.join(directory, name), 'old');
        fs.chmodSync(path.join(directory, name), existing);
        tryWriteFileSync(path.join(directory, name), 'new');
        assert.equal(mode(name), existing);
    }
    tryWriteFileSync(path.join(directory, 'existing-438'), 'private', { mode: 0o600 });
    assert.equal(mode('existing-438'), 0o600);
    tryWriteFileSync(path.join(directory, 'fresh'), 'new');
    assert.equal(mode('fresh'), 0o666 & ~process.umask());
});

test('writing through a symbolic link updates its target and keeps the link', posixOnly, t => {
    const directory = temporaryDirectory(t);
    const target = path.join(directory, 'elsewhere', 'target.json');
    const link = path.join(directory, 'link.json');
    fs.mkdirSync(path.dirname(target));
    fs.writeFileSync(target, 'old');
    fs.symlinkSync(target, link);
    tryWriteFileSync(link, 'new');
    assert.equal(fs.lstatSync(link).isSymbolicLink(), true);
    assert.equal(fs.readFileSync(target, 'utf8'), 'new');
    assert.throws(() => withDiskRoom(1500, () => tryWriteFileSync(link, 'x'.repeat(4000))), { code: 'ENOSPC' });
    assert.equal(fs.readFileSync(target, 'utf8'), 'new');
    assert.deepEqual(fs.readdirSync(path.dirname(target)), ['target.json']);
});

test('a failed write keeps the error code of the system', posixOnly, t => {
    const directory = temporaryDirectory(t);
    const folder = path.join(directory, 'folder');
    fs.mkdirSync(folder);
    assert.throws(() => tryWriteFileSync(folder, 'new'), { code: 'EISDIR' });
    assert.deepEqual(fs.readdirSync(directory), ['folder']);
});

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import yauzl from 'yauzl';
import { litterboxAccount, START } from './litterbox-timer-helpers.js';

/** Every file in a zip, by name. */
const unzip = bytes => new Promise((resolve, reject) => yauzl.fromBuffer(bytes, { lazyEntries: true }, (error, zip) => {
    if (error) return reject(error);
    const files = {};
    zip.on('error', reject);
    zip.on('end', () => resolve(files));
    zip.on('entry', entry => zip.openReadStream(entry, async (failure, stream) => {
        if (failure) return reject(failure);
        const parts = [];
        for await (const part of stream) parts.push(part);
        files[entry.fileName] = Buffer.concat(parts).toString('utf8');
        zip.readEntry();
    }));
    zip.readEntry();
}));

const itemFolder = (f, id) => path.join(f.root, 'litterbox', 'items', id);

test('an item downloads as its own files and stays where it is', async t => {
    const f = await litterboxAccount(t);
    const post = await f.serve();
    const id = f.add('Harbour', START);
    const { status, name, bytes } = await post('/download', { id });
    assert.equal(status, 200);
    assert.match(name, /Harbour\.zip/);
    assert.deepEqual(await unzip(bytes), { 'worlds/Harbour.json': JSON.stringify({ entries: {}, name: 'Harbour' }) });
    assert.deepEqual(f.ids(), [id]);
});

test('a damaged item can still be downloaded', async t => {
    const f = await litterboxAccount(t);
    const post = await f.serve();
    const id = f.add('Harbour', START);
    fs.writeFileSync(path.join(itemFolder(f, id), 'manifest.json'), 'not a record');
    assert.equal((await post('/list')).json.items[0].kind, 'unreadable');
    const { status, name, bytes } = await post('/download', { id });
    assert.equal(status, 200);
    assert.match(name, /litterbox-item\.zip/);
    assert.deepEqual(Object.keys(await unzip(bytes)), ['worlds/Harbour.json']);
});

test('a download of something that is gone, or of a made-up id, is refused', async t => {
    const f = await litterboxAccount(t);
    const post = await f.serve();
    for (const id of ['../../settings', '', '7b0a3c1e-0000-4000-8000-000000000000']) {
        const { status, json } = await post('/download', { id });
        assert.equal(status, 404);
        assert.equal(json.code, 'LITTERBOX_ITEM_GONE');
    }
});

test('the list counts every kind, also while one kind is shown', async t => {
    const f = await litterboxAccount(t);
    const post = await f.serve();
    f.add('One', START);
    f.add('Two', START);
    f.add('Preset', START, { kind: 'preset', folder: 'OpenAI Settings' });
    const { json } = await post('/list', { kind: 'preset' });
    assert.deepEqual(json.kinds, { lorebook: 2, preset: 1 });
    assert.equal(json.total, 1);
});

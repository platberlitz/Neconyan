import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import express from 'express';
import sanitize from 'sanitize-filename';
import { fixture } from './roleplay-transactions-fixture.js';
import { sanitizeSpriteFolderPart } from '../public/scripts/extensions/expressions/sprite-folder.js';

const { deleteSpriteFiles, exportSpriteFiles, listSpriteFiles, saveSpriteFiles, spriteFolderParts } = await import('../src/generation/sprite-storage.js');
const { importRisuSprites, router, selectZipSprites } = await import('../src/endpoints/sprites.js');
const { getImageBuffers } = await import('../src/util.js');
const { captureSpriteRequest, admitSpriteJob } = await import('../src/generation/sprite-jobs.js');
const { roleplayAccountStamp } = await import('../src/roleplay-store.js');
const { ROLEPLAY_SETTINGS_MAX_BYTES } = await import('../src/settings-read-limit.js');

const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jM7kAAAAASUVORK5CYII=', 'base64');

test('ordinary sprite writers retain the existing format until the replacement is confirmed', t => {
    const f = fixture(t);
    const directory = path.join(f.scope.directories.characters, 'Nova');
    fs.mkdirSync(directory);
    fs.writeFileSync(path.join(directory, 'joy.jpg'), image);
    assert.throws(() => saveSpriteFiles(f.scope.directories, 'Nova', [{ filename: 'joy.png', bytes: image }], {
        beforePublish: () => { throw new Error('simulated write failure'); },
    }), /simulated write failure/);
    assert.deepEqual(fs.readFileSync(path.join(directory, 'joy.jpg')), image);
    assert.equal(fs.existsSync(path.join(directory, 'joy.png')), false);
    assert.equal(saveSpriteFiles(f.scope.directories, 'Nova', [{ filename: 'joy.png', bytes: image }]), 1);
    assert.deepEqual(fs.readdirSync(directory), ['joy.png']);
    const saved = listSpriteFiles(f.scope.directories, 'Nova');
    assert.equal(saved[0].label, 'joy');
    assert.match(saved[0].path, /^\/characters\/Nova\/joy.png\?t=\d+/);
    assert.equal(deleteSpriteFiles(f.scope.directories, 'Nova', 'joy'), 1);
    assert.deepEqual(listSpriteFiles(f.scope.directories, 'Nova'), []);
});

test('sprite HTTP/import writers reject symlink folders and exact-path aliases', t => {
    const f = fixture(t);
    const directory = path.join(f.scope.directories.characters, 'Nova');
    const outside = path.join(f.root, 'outside-sprites');
    fs.mkdirSync(outside);
    fs.writeFileSync(path.join(outside, 'joy.png'), image);
    fs.symlinkSync(outside, directory);
    assert.throws(() => saveSpriteFiles(f.scope.directories, 'Nova', [{ filename: 'joy.png', bytes: image }]));
    assert.throws(() => deleteSpriteFiles(f.scope.directories, 'Nova', 'joy'));
    assert.throws(() => listSpriteFiles(f.scope.directories, 'Nova'));
    assert.throws(() => exportSpriteFiles(f.scope.directories, 'Nova'));
    assert.deepEqual(fs.readdirSync(outside), ['joy.png']);
    for (const name of ['../Nova', 'Nova/../other', 'Nova/x/extra', '/Nova', 'Nova\\x']) {
        assert.throws(() => saveSpriteFiles(f.scope.directories, name, [{ filename: 'joy.png', bytes: image }]), { code: 'SPRITE_INVALID' });
    }
});

test('character names with filename-unsafe characters map to one sanitised folder for writes, lists and URLs', t => {
    const f = fixture(t);
    saveSpriteFiles(f.scope.directories, 'Re:Zero', [{ filename: 'joy.png', bytes: image }]);
    assert.ok(fs.existsSync(path.join(f.scope.directories.characters, 'ReZero', 'joy.png')));
    const [listed] = listSpriteFiles(f.scope.directories, 'Re:Zero');
    assert.equal(listed.label, 'joy');
    assert.match(listed.path, /^\/characters\/ReZero\/joy\.png\?t=/);
    assert.equal(deleteSpriteFiles(f.scope.directories, 'Re:Zero', 'joy'), 1);
});

test('the browser and server sprite folder sanitiser matches sanitize-filename exactly', () => {
    const names = ['Kris | The One Who Purrs', 'Re:Zero', 'a?b<c>d"e*f', 'tab\there', 'c1\u0085', 'CON', 'lpt1.txt', 'com5',
        'trailing. . ', '...', '.', 'dot.', 'Ámélie 🐱', '🐱'.repeat(70), 'é'.repeat(200), `${'a'.repeat(254)}🐱`, 'lone\ud800', '  spaced  '];
    for (const name of names) assert.equal(sanitizeSpriteFolderPart(name), sanitize(name), JSON.stringify(name));
});

test('sprite folder names reject traversal and SVG files are refused', t => {
    assert.deepEqual(spriteFolderParts('Bob/formal'), ['Bob', 'formal']);
    for (const name of ['', '..', 'a/../b', 'a\\b', 'a/b/c', '/']) assert.equal(spriteFolderParts(name), null, name);
    const f = fixture(t);
    assert.throws(() => saveSpriteFiles(f.scope.directories, 'Mira', [{ filename: 'joy.svg', bytes: image }]), /./);
});

test('ZIP sprite uploads keep the first image per expression and skip unsafe or empty entries', () => {
    const picked = selectZipSprites([
        ['joy.png', image],
        ['JOY.webp', image],
        ['anger.svg', image],
        ['fear:x.png', image],
        ['sadness.png', Buffer.alloc(0)],
        ['surprise.png', image],
    ]);
    assert.deepEqual(picked.map(item => item.filename), ['joy.png', 'surprise.png']);
});

test('sprite export preserves all variants and formats, isolates the selected set, and can be reimported', t => {
    const f = fixture(t);
    const original = [{ filename: 'joy.png', bytes: image }, { filename: 'joy-2.webp', bytes: Buffer.from('webp fixture') }];
    saveSpriteFiles(f.scope.directories, 'cast/mira', original);
    saveSpriteFiles(f.scope.directories, 'cast/sol', [{ filename: 'anger.png', bytes: image }]);
    const exported = exportSpriteFiles(f.scope.directories, 'cast/mira');
    assert.deepEqual(exported, [original[1], original[0]]);
    saveSpriteFiles(f.scope.directories, 'restored', exported);
    assert.deepEqual(exportSpriteFiles(f.scope.directories, 'restored'), exported);
    assert.deepEqual(exportSpriteFiles(f.scope.directories, 'missing'), []);
    assert.throws(() => exportSpriteFiles(f.scope.directories, '../outside'), { code: 'SPRITE_INVALID' });
});

test('the export endpoint downloads a usable ZIP with original filenames and rejects missing or unsafe sets', async t => {
    const f = fixture(t);
    const files = [{ filename: 'joy.png', bytes: image }, { filename: 'joy-2.png', bytes: image }];
    saveSpriteFiles(f.scope.directories, 'Persona/set', files);
    const app = express();
    app.use(express.json(), (request, response, next) => { request.user = { directories: f.scope.directories }; next(); }, router);
    const server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    t.after(() => { server.closeAllConnections(); server.close(); });
    const request = name => fetch(`http://127.0.0.1:${server.address().port}/export`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name }),
    });
    const response = await request('Persona/set');
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-disposition'), /Persona-set-expressions.zip/);
    const zip = path.join(f.root, 'export.zip');
    fs.writeFileSync(zip, Buffer.from(await response.arrayBuffer()));
    const unpacked = await getImageBuffers(zip);
    assert.deepEqual(unpacked.map(([filename, bytes]) => ({ filename, bytes })), [files[1], files[0]]);
    assert.equal((await request('missing')).status, 404);
    assert.equal((await request('../outside')).status, 409);
});

test('refused uploads, deletes, ZIPs and exports say what went wrong', async t => {
    const f = fixture(t);
    const uploads = path.join(f.root, 'uploads');
    fs.mkdirSync(uploads, { recursive: true });
    const app = express();
    app.use(express.json(), (request, response, next) => {
        request.user = { directories: f.scope.directories };
        const { upload, ...body } = request.body;
        request.body = body;
        if (upload) {
            fs.writeFileSync(path.join(uploads, 'upload'), upload === 'large' ? '' : 'not a picture');
            if (upload === 'large') fs.truncateSync(path.join(uploads, 'upload'), 25 * 1024 * 1024 + 1);
            request.file = { destination: uploads, filename: 'upload', originalname: 'joy.png' };
        }
        next();
    }, router);
    const server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    t.after(() => { server.closeAllConnections(); server.close(); });
    for (const [route, body, status] of [
        ['export', { name: 'missing' }, 404],
        ['export', { name: '../outside' }, 409],
        ['delete', { name: 'Nova' }, 400],
        ['delete', { name: '../outside', label: 'joy' }, 409],
        ['upload', { name: 'Nova', label: 'joy' }, 400],
        ['upload', { name: 'Nova', upload: 'small' }, 400],
        ['upload', { name: 'Nova', label: 'joy', upload: 'large' }, 413],
        ['upload', { name: '../outside', label: 'joy', upload: 'small' }, 409],
        ['upload-zip', { name: 'Nova' }, 400],
    ]) {
        const response = await fetch(`http://127.0.0.1:${server.address().port}/${route}`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
        });
        const name = `${route} ${JSON.stringify(body)}`;
        assert.equal(response.status, status, name);
        assert.match(response.headers.get('content-type'), /json/, name);
        const answer = await response.json();
        assert.ok(answer.error.length > 10 && answer.code, name);
        assert.ok(!answer.error.includes(f.root), name);
        assert.equal(fs.existsSync(path.join(uploads, 'upload')), false, `${name} leaves no temporary file`);
    }
});

test('settings larger than 8 MiB still list sprites, and an oversized file returns a named JSON error', async t => {
    const f = fixture(t);
    const filename = path.join(f.scope.directories.root, 'settings.json');
    // Padding inside valid JSON: larger than the old 8 MiB limit that failed as damaged records.
    fs.writeFileSync(filename, JSON.stringify({ extension_settings: { expressions: { custom: ['joy-soft'] } }, padding: 'x'.repeat(9 * 1024 * 1024) }));
    saveSpriteFiles(f.scope.directories, 'Nova', [{ filename: 'joy-soft.png', bytes: image }]);
    assert.equal(listSpriteFiles(f.scope.directories, 'Nova')[0].label, 'joy-soft');

    const app = express();
    app.use((request, response, next) => { request.user = { directories: f.scope.directories }; next(); }, router);
    const server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    t.after(() => { server.closeAllConnections(); server.close(); });
    const list = () => fetch(`http://127.0.0.1:${server.address().port}/get?name=Nova`);
    const listed = await list();
    assert.equal(listed.status, 200);
    assert.equal((await listed.json())[0].label, 'joy-soft');

    // A sparse file keeps the test quick: the size check refuses before any bytes are read.
    fs.truncateSync(filename, ROLEPLAY_SETTINGS_MAX_BYTES + 1);
    const refused = await list();
    assert.equal(refused.status, 413);
    const body = await refused.json();
    assert.equal(body.code, 'ROLEPLAY_SETTINGS_TOO_LARGE');
    assert.match(body.error, /settings file is larger than Neconyan can read \(more than 64 MiB\)/);
    assert.doesNotMatch(body.error, /saved reply records|needs recovery/);
    assert.ok(!JSON.stringify(body).includes(f.root), 'the response names no server path');
    // Invalid names keep their existing status.
    assert.equal((await fetch(`http://127.0.0.1:${server.address().port}/get?name=${encodeURIComponent('../outside')}`)).status, 409);
});

test('custom labels and rapid replacements retain their identity and invalidate the image URL', t => {
    const f = fixture(t);
    fs.writeFileSync(path.join(f.scope.directories.root, 'settings.json'), JSON.stringify({ extension_settings: { expressions: { custom: ['joy-soft'] } } }));
    saveSpriteFiles(f.scope.directories, 'cast/mira', [{ filename: 'joy-soft-2.png', bytes: image }]);
    const filename = path.join(f.scope.directories.characters, 'cast', 'mira', 'joy-soft-2.png');
    fs.utimesSync(filename, 1000, 1000.1);
    const first = listSpriteFiles(f.scope.directories, 'cast/mira')[0];
    fs.utimesSync(filename, 1000, 1000.2);
    const second = listSpriteFiles(f.scope.directories, 'cast/mira')[0];
    assert.equal(first.label, 'joy-soft');
    assert.equal(second.label, 'joy-soft');
    assert.notEqual(first.path, second.path);
});

test('ordinary sprite writes cannot absorb a native accepted target or another account epoch', t => {
    const f = fixture(t);
    fs.writeFileSync(path.join(f.scope.directories.root, 'settings.json'), JSON.stringify({ extension_settings: {
        expressions: {}, 'quick-image-gen': { provider: 'together', togetherKey: 'fixture-key' },
    } }));
    const account = roleplayAccountStamp(f.scope);
    const source = f.source();
    const request = captureSpriteRequest(f.scope, account, source, { avatar: 'Nova.png', labels: ['joy'] });
    admitSpriteJob(f.scope, account, { operationKey: 'busy', source, request });
    assert.throws(() => saveSpriteFiles(f.scope.directories, 'Nova', [{ filename: 'joy.png', bytes: image }]), { code: 'MEDIA_TARGET_BUSY' });
    assert.throws(() => deleteSpriteFiles(f.scope.directories, 'Nova', 'joy'), { code: 'MEDIA_TARGET_BUSY' });
    assert.deepEqual(listSpriteFiles(f.scope.directories, 'Nova'), []);
    assert.throws(() => saveSpriteFiles(f.scope.directories, 'Other', [{ filename: 'joy.png', bytes: image }], {
        account: { ...account, dataEpoch: account.dataEpoch + 1 },
    }), { code: 'ROLEPLAY_ACCOUNT_CHANGED' });
});

test('Risu sprites keep existing named variants and remove embedded assets only after successful import', t => {
    const f = fixture(t);
    saveSpriteFiles(f.scope.directories, 'Nova', [{ filename: 'joy.png', bytes: image }]);
    const card = { data: { name: 'Nova', extensions: { risuai: {
        additionalAssets: [['joy', Buffer.from('other bytes').toString('base64')]],
        emotions: [['anger', image.toString('base64')]],
    } } } };
    importRisuSprites(f.scope.directories, card);
    assert.deepEqual(fs.readFileSync(path.join(f.scope.directories.characters, 'Nova', 'joy.png')), image);
    assert.deepEqual(Object.keys(card.data.extensions.risuai), []);
    assert.equal(listSpriteFiles(f.scope.directories, 'Nova').length, 2);
    const invalid = { data: { name: 'Nova', extensions: { risuai: { emotions: [['../escape', image.toString('base64')]] } } } };
    assert.throws(() => importRisuSprites(f.scope.directories, invalid), { code: 'SPRITE_INVALID' });
    assert.equal(invalid.data.extensions.risuai.emotions.length, 1);
});

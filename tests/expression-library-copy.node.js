import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fixture } from './roleplay-transactions-fixture.js';

const { copyWithLibrary, previewLibraryCopy, LIBRARY_COPY_BUSY, LIBRARY_COPY_MEMBER } = await import('../src/generation/expression-library-copy.js');
const { expressionSpriteQueue } = await import('../src/generation/expression-sprite-queue.js');
const { findLibrarySet, putLibraryFaces, readLibraryObject } = await import('../src/boxes-and-kitties/art/library.js');
const { cleanAndEncodeSpriteWebp } = await import('../src/boxes-and-kitties/art/sprite-cleanup.js');
const { libraryRootFor } = await import('../src/boxes-and-kitties/service.js');
const { decodeServerImage, encodeServerImage } = await import('../src/media-codecs.js');

const AVATAR = 'Nova.png';

async function picture(colour, size = 24) {
    const data = new Uint8ClampedArray(size * size * 4);
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) if (x > 5 && x < 16 && y > 3) data.set([...colour, 255], (y * size + x) * 4);
    return Buffer.from(await encodeServerImage({ width: size, height: size, data }));
}

const centre = async bytes => {
    const image = await decodeServerImage(bytes, 4096 * 4096);
    return [...image.data.slice((12 * image.width + 10) * 4, (12 * image.width + 10) * 4 + 4)];
};

const near = (actual, expected) => actual.forEach((value, index) => assert.ok(Math.abs(value - expected[index]) <= 12, `${actual} is not ${expected}`));

async function setup(t) {
    const f = fixture(t);
    const directories = f.scope.directories;
    directories.avatars ??= path.join(directories.root, 'User Avatars');
    fs.mkdirSync(directories.avatars, { recursive: true });
    fs.mkdirSync(path.join(directories.characters, 'Nova'), { recursive: true });
    fs.writeFileSync(path.join(directories.characters, AVATAR), 'card');
    const root = await libraryRootFor(directories);
    const folder = path.join(directories.characters, 'Nova');
    const put = (name, bytes) => fs.writeFileSync(path.join(folder, name), bytes);
    const owner = { kind: 'character', avatar: AVATAR, name: 'Nova' };
    const copy = (direction, map, extra) => copyWithLibrary(directories, { name: 'Nova', owner, direction, map, ...extra });
    const stock = async (face, colour) => {
        const encoded = await cleanAndEncodeSpriteWebp(await picture(colour), { removeBackground: false, trimPadding: false });
        await putLibraryFaces(root, { kind: 'character', owner: AVATAR, name: 'Nova', faces: [{ face, ...encoded }], source: 'upload' });
    };
    const set = () => findLibrarySet(root, 'character', AVATAR).set;
    return { ...f, directories, root, folder, put, owner, copy, stock, set };
}

test('chat pictures reach the Library with their transparency and size', async t => {
    const f = await setup(t);
    f.put('neutral.png', await picture([200, 40, 60]));
    f.put('joy.png', await picture([20, 90, 220]));
    const result = await f.copy('to-library', [{ face: 'neutral', label: 'neutral' }, { face: 'pleased', label: 'joy' }]);
    assert.deepEqual(result, { copied: 2, kept: 0, unchanged: 0, skipped: [] });
    const face = f.set().faces.pleased;
    assert.deepEqual([face.width, face.height], [24, 24]);
    const { bytes } = readLibraryObject(f.root, face.assetId);
    near(await centre(bytes), [20, 90, 220, 255]);
    assert.equal((await decodeServerImage(bytes, 4096 * 4096)).data[3], 0);
});

test('a second copy changes nothing, and Replace is needed to swap a picture', async t => {
    const f = await setup(t);
    const map = [{ face: 'neutral', label: 'neutral' }];
    f.put('neutral.png', await picture([200, 40, 60]));
    await f.copy('to-library', map);
    const first = f.set().faces.neutral.assetId;
    assert.deepEqual(await f.copy('to-library', map, { replace: true }), { copied: 0, kept: 0, unchanged: 1, skipped: [] });
    f.put('neutral.png', await picture([20, 90, 220]));
    assert.deepEqual(await f.copy('to-library', map), { copied: 0, kept: 1, unchanged: 0, skipped: [] });
    assert.equal(f.set().faces.neutral.assetId, first);
    assert.equal((await f.copy('to-library', map, { replace: true })).copied, 1);
    assert.notEqual(f.set().faces.neutral.assetId, first);
});

test('pictures that cannot be used are skipped with a reason while the rest are copied', async t => {
    const f = await setup(t);
    f.put('neutral.png', await picture([200, 40, 60]));
    f.put('anger.png', Buffer.concat([await picture([200, 40, 60]), Buffer.alloc(6 * 1024 * 1024)]));
    f.put('fear.gif', Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64'));
    const result = await f.copy('to-library', [
        { face: 'neutral', label: 'neutral' }, { face: 'grim', label: 'anger' }, { face: 'worried', label: 'fear' }, { face: 'shocked', label: 'surprise' }]);
    assert.equal(result.copied, 1);
    assert.deepEqual(result.skipped, [
        { face: 'grim', label: 'anger', reason: 'file is larger than 6 MiB' },
        { face: 'worried', label: 'fear', reason: 'not a PNG, JPEG or WebP picture' },
        { face: 'shocked', label: 'surprise', reason: 'the file is missing' }]);
});

test('Library pictures become chat sprites and never touch extra pictures', async t => {
    const f = await setup(t);
    await f.stock('neutral', [200, 40, 60]);
    await f.stock('pleased', [20, 90, 220]);
    const old = await picture([5, 5, 5]);
    f.put('joy.png', old);
    f.put('joy-1.png', old);
    const map = [{ face: 'neutral', label: 'neutral' }, { face: 'pleased', label: 'joy' }];
    assert.deepEqual(await f.copy('from-library', map), { copied: 1, kept: 1, unchanged: 0, skipped: [] });
    assert.deepEqual(fs.readFileSync(path.join(f.folder, 'joy.png')), old);
    assert.deepEqual(await f.copy('from-library', map, { replace: true }), { copied: 1, kept: 0, unchanged: 1, skipped: [] });
    near(await centre(fs.readFileSync(path.join(f.folder, 'joy.png'))), [20, 90, 220, 255]);
    assert.deepEqual(fs.readFileSync(path.join(f.folder, 'joy-1.png')), old);
});

test('similar moods are only filled when asked, and never replace a picture', async t => {
    const f = await setup(t);
    await f.stock('pleased', [20, 90, 220]);
    const old = await picture([5, 5, 5]);
    f.put('relief.png', old);
    const map = [{ face: 'pleased', label: 'joy' }];
    assert.equal((await f.copy('from-library', map)).copied, 1);
    assert.equal(fs.existsSync(path.join(f.folder, 'gratitude.png')), false);
    const filled = await f.copy('from-library', map, { replace: true, fillSimilar: true });
    assert.ok(filled.copied >= 3);
    assert.ok(fs.existsSync(path.join(f.folder, 'gratitude.png')));
    assert.deepEqual(fs.readFileSync(path.join(f.folder, 'relief.png')), old);
});

test('the preview lists both sides and suggests where each picture goes', async t => {
    const f = await setup(t);
    f.put('joy.png', await picture([20, 90, 220]));
    f.put('fear.gif', Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64'));
    await f.stock('neutral', [200, 40, 60]);
    const preview = await previewLibraryCopy(f.directories, { name: 'Nova', owner: f.owner, labels: ['neutral', 'joy'] });
    assert.deepEqual(preview.expressions.map(item => [item.label, item.copyable]).sort(), [['fear', false], ['joy', true]]);
    assert.match(preview.expressions.find(item => item.label === 'joy').path, /^\/characters\/Nova\/joy\.png\?t=/);
    assert.deepEqual(preview.faces.map(item => item.face), ['neutral']);
    assert.equal(preview.toLibrary.find(row => row.face === 'pleased').label, 'joy');
    assert.deepEqual(preview.fromLibrary, [{ face: 'neutral', label: 'neutral' }]);
});

test('personas use their own folder and Library set', async t => {
    const f = await setup(t);
    fs.writeFileSync(path.join(f.directories.avatars, 'me.png'), 'avatar');
    const name = `__personas/${createHash('sha256').update('me.png').digest('hex')}`;
    const folder = path.join(f.directories.characters, ...name.split('/'));
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, 'neutral.png'), await picture([200, 40, 60]));
    const body = { name, owner: { kind: 'persona', avatar: 'me.png' }, direction: 'to-library', map: [{ face: 'neutral', label: 'neutral' }] };
    assert.equal((await copyWithLibrary(f.directories, body)).copied, 1);
    assert.ok(findLibrarySet(f.root, 'persona', 'me.png').set);
    await assert.rejects(copyWithLibrary(f.directories, { ...body, name: 'Nova' }), { status: 400 });
    await assert.rejects(copyWithLibrary(f.directories, { ...body, owner: f.owner }), { status: 400 });
});

test('missing owners, shared-card members and bad copy lists are refused', async t => {
    const f = await setup(t);
    const map = [{ face: 'neutral', label: 'neutral' }];
    await assert.rejects(copyWithLibrary(f.directories, { name: 'Nova', owner: { kind: 'character', avatar: 'Gone.png' }, direction: 'to-library', map }), { status: 404 });
    await assert.rejects(copyWithLibrary(f.directories, { name: 'Nova', owner: { kind: 'character', avatar: '../Nova.png' }, direction: 'to-library', map }), { status: 400 });
    await assert.rejects(copyWithLibrary(f.directories, { name: 'expression-sets/abc', owner: f.owner, direction: 'to-library', map }), { message: LIBRARY_COPY_MEMBER });
    const bad = [
        [[]], [[{ face: 'smirking', label: 'joy' }]], [[{ face: 'neutral', label: '../x' }]], [[{ face: 'neutral', label: 'x'.repeat(81) }]],
        [[{ face: 'neutral', label: 'joy', extra: 1 }]], [Array(65).fill(map[0])], [[...map, { face: 'neutral', label: 'joy' }]],
        [map, { replace: 'yes' }], [map, { extra: true }]];
    for (const [rows, extra] of bad) await assert.rejects(f.copy('to-library', rows, extra), { status: 400 });
    await assert.rejects(f.copy('sideways', map), { status: 400 });
});

test('copying waits until sprites for that folder have finished drawing', async t => {
    const f = await setup(t);
    t.mock.method(expressionSpriteQueue, 'list', () => ({ jobs: [], pending: 1, qig: {} }));
    for (const direction of ['to-library', 'from-library']) {
        await assert.rejects(f.copy(direction, [{ face: 'neutral', label: 'neutral' }]), { status: 409, message: LIBRARY_COPY_BUSY });
    }
});

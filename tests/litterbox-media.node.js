import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import express from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { keyToEnv, setConfigFilePath } from '../src/util.js';

setConfigFilePath(fileURLToPath(new URL('../default/config.yaml', import.meta.url)));
const { router: avatarsRouter } = await import('../src/endpoints/avatars.js');
const { router: backgroundsRouter } = await import('../src/endpoints/backgrounds.js');
const { router: litterboxRouter, recoverLitterbox } = await import('../src/endpoints/litterbox.js');
const { readMetadataIndex, writeMetadataIndex } = await import('../src/endpoints/image-metadata.js');
const { readNavigationState, writeNavigationState } = await import('../src/chat-navigation-state.js');
const { initialiseRoleplayAccount, withRoleplayAccount } = await import('../src/roleplay-store.js');
const { USER_DIRECTORY_TEMPLATE } = await import('../src/constants.js');

const IMAGE = Buffer.from('the image, byte for byte');
const MODIFIED = new Date('2025-03-04T05:06:07.000Z');
const ENTRY = { folderIds: ['night', 'gone'], hash: 'fixture', aspectRatio: 1.5 };

async function prepared(t, { enabled = true } = {}) {
    const flag = keyToEnv('litterbox.enabled');
    if (enabled) process.env[flag] = 'true';
    const owner = 'litterbox-media';
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'neconyan-litterbox-media-'));
    t.after(() => {
        delete process.env[flag];
        fs.rmSync(temp, { recursive: true, force: true });
    });
    const root = path.join(temp, owner);
    const directories = { ...Object.fromEntries(Object.entries(USER_DIRECTORY_TEMPLATE).map(([key, value]) => [key, path.join(root, value)])), root };
    for (const folder of Object.values(directories)) fs.mkdirSync(folder, { recursive: true });
    const base = initialiseRoleplayAccount({ owner, directories });

    const app = express();
    app.use(express.json());
    app.use((request, _response, next) => {
        request.user = { directories, profile: { handle: owner } };
        next();
    });
    app.use('/api/avatars', avatarsRouter);
    app.use('/api/backgrounds', backgroundsRouter);
    app.use('/api/litterbox', litterboxRouter);
    const server = await new Promise(resolve => {
        const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
    });
    t.after(() => new Promise(resolve => {
        server.close(resolve);
        server.closeAllConnections();
    }));
    const post = async (url, body = {}) => {
        const response = await fetch(`http://127.0.0.1:${server.address().port}/api/${url}`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
        });
        const text = await response.text();
        let json = null;
        try { json = JSON.parse(text); } catch { /* a status without a body */ }
        return { status: response.status, json, text };
    };
    const persona = path.join(directories.avatars, 'User.png');
    const background = path.join(directories.backgrounds, 'Moon.webp');
    for (const file of [persona, background]) {
        fs.writeFileSync(file, IMAGE);
        fs.utimesSync(file, MODIFIED, MODIFIED);
    }
    fs.writeFileSync(path.join(root, 'settings.json'), JSON.stringify({ power_user: {
        personas: { 'User.png': 'Kris' }, default_persona: 'User.png',
        persona_descriptions: { 'User.png': { description: 'Likes cats.', lorebook: 'Cats', connections: [{ type: 'character', id: 'Nova.png' }] } },
    } }));
    await writeMetadataIndex(root, {
        version: 1, images: { 'backgrounds/Moon.webp': ENTRY },
        folders: [{ id: 'night', name: 'Night', thumbnailFile: 'Moon.webp' }, { id: 'day', name: 'Day', thumbnailFile: 'Sun.webp' }],
    });
    const items = async () => (await post('litterbox/list')).json;
    const itemFolders = () => {
        const folder = path.join(root, 'litterbox', 'items');
        return fs.existsSync(folder) ? fs.readdirSync(folder) : [];
    };
    return { root, directories, base, post, persona, background, items, itemFolders, index: () => readMetadataIndex(root) };
}

test('a deleted persona waits in the Litterbox and comes back with everything the page needs', async t => {
    const p = await prepared(t);
    const deleted = await p.post('avatars/delete', { avatar: 'User.png' });
    assert.equal(deleted.status, 200);
    assert.equal(deleted.json.result, 'ok');
    assert.equal(deleted.json.litterbox.label, 'Kris');
    assert.equal(fs.existsSync(p.persona), false);
    assert.deepEqual((await p.items()).items.map(({ kind, label }) => ({ kind, label })), [{ kind: 'persona', label: 'Kris' }]);

    const { json: restored } = await p.post('litterbox/restore', { id: deleted.json.litterbox.id });
    assert.equal(restored.name, 'User.png');
    assert.equal(restored.renamedFrom, null);
    assert.deepEqual(restored.report, []);
    assert.deepEqual(restored.linked.persona, {
        name: 'Kris', default: true,
        description: { description: 'Likes cats.', lorebook: 'Cats', connections: [{ type: 'character', id: 'Nova.png' }] },
    });
    assert.deepEqual(fs.readFileSync(p.persona), IMAGE);
    assert.equal(fs.statSync(p.persona).mtimeMs, MODIFIED.getTime());

    const waiting = await p.items();
    assert.equal(waiting.items.length, 0);
    assert.deepEqual(waiting.restored.map(answer => answer.id), [restored.id], 'kept until the page has written the description');
    assert.equal((await p.post('litterbox/restore/done', { id: restored.id })).status, 200);
    assert.deepEqual((await p.items()).restored, []);
    assert.deepEqual(p.itemFolders(), []);
});

test('Conversation links retired with a persona are reported on restore and not made again', async t => {
    const p = await prepared(t);
    withRoleplayAccount(p.base, null, lease => {
        const document = readNavigationState(lease);
        document.personas['User.png'] = randomUUID();
        writeNavigationState(lease, document);
    });
    const links = () => withRoleplayAccount(p.base, null, lease => readNavigationState(lease).personas);
    const { json } = await p.post('avatars/delete', { avatar: 'User.png' });
    assert.deepEqual(links(), {});
    const { json: restored } = await p.post('litterbox/restore', { id: json.litterbox.id });
    assert.deepEqual(restored.report, [{ code: 'conversation-links' }]);
    assert.deepEqual(links(), {});
});

test('a persona image that changes while it is copied is not deleted and keeps its links', async t => {
    const p = await prepared(t);
    withRoleplayAccount(p.base, null, lease => {
        const document = readNavigationState(lease);
        document.personas['User.png'] = randomUUID();
        writeNavigationState(lease, document);
    });
    const copyFile = fs.promises.copyFile.bind(fs.promises);
    t.mock.method(fs.promises, 'copyFile', async (source, ...rest) => {
        await copyFile(source, ...rest);
        fs.writeFileSync(source, 'a newer image');
    });
    const refused = await p.post('avatars/delete', { avatar: 'User.png' });
    assert.equal(refused.status, 409);
    assert.equal(refused.json.code, 'LITTERBOX_SOURCE_CHANGED');
    assert.equal(fs.readFileSync(p.persona, 'utf8'), 'a newer image');
    assert.equal(withRoleplayAccount(p.base, null, lease => Object.keys(readNavigationState(lease).personas).length), 1);
    assert.deepEqual(p.itemFolders(), []);
});

test('a deleted background comes back with its folders and as their cover', async t => {
    const p = await prepared(t);
    const deleted = await p.post('backgrounds/delete', { bg: 'Moon.webp' });
    assert.equal(deleted.json.litterbox.label, 'Moon');
    assert.equal(fs.existsSync(p.background), false);
    let index = await p.index();
    assert.deepEqual(index.images, {});
    assert.equal(index.folders[0].thumbnailFile, '');

    const { json: restored } = await p.post('litterbox/restore', { id: deleted.json.litterbox.id });
    assert.equal(restored.name, 'Moon.webp');
    assert.deepEqual(fs.readFileSync(p.background), IMAGE);
    assert.equal(fs.statSync(p.background).mtimeMs, MODIFIED.getTime());
    index = await p.index();
    assert.deepEqual(index.images['backgrounds/Moon.webp'], { ...ENTRY, folderIds: ['night'] }, 'a folder that no longer exists is left out');
    assert.deepEqual(index.folders.map(folder => folder.thumbnailFile), ['Moon.webp', 'Sun.webp']);
    assert.deepEqual(p.itemFolders(), [], 'the server needs no word from the page');
});

test('a folder that got another cover meanwhile keeps it', async t => {
    const p = await prepared(t);
    const { json } = await p.post('backgrounds/delete', { bg: 'Moon.webp' });
    const changed = await p.index();
    changed.folders[0].thumbnailFile = 'Stars.webp';
    changed.images['backgrounds/Moon.webp'] = { folderIds: [], hash: 'made while listing' };
    await writeMetadataIndex(p.root, changed);
    await p.post('litterbox/restore', { id: json.litterbox.id });
    const index = await p.index();
    assert.equal(index.folders[0].thumbnailFile, 'Stars.webp');
    assert.deepEqual(index.images['backgrounds/Moon.webp'], { folderIds: ['night'], hash: 'made while listing' });
});

test('a taken file name gives a copy beside it, and its folders follow the new name', async t => {
    const p = await prepared(t);
    const { json } = await p.post('backgrounds/delete', { bg: 'Moon.webp' });
    fs.writeFileSync(p.background, 'another picture');
    const { json: restored } = await p.post('litterbox/restore', { id: json.litterbox.id });
    assert.equal(restored.name, 'Moon (restored).webp');
    assert.equal(restored.renamedFrom, 'Moon.webp');
    assert.equal(fs.readFileSync(p.background, 'utf8'), 'another picture');
    assert.deepEqual(fs.readFileSync(path.join(p.directories.backgrounds, restored.name)), IMAGE);
    const index = await p.index();
    assert.deepEqual(index.images[`backgrounds/${restored.name}`].folderIds, ['night']);
    assert.equal(index.folders[0].thumbnailFile, restored.name);
});

test('folders that could not be written after a restore are written with the next list', async t => {
    const p = await prepared(t);
    const { json } = await p.post('backgrounds/delete', { bg: 'Moon.webp' });
    const indexFile = fs.readdirSync(p.root).find(name => name.endsWith('.json') && fs.readFileSync(path.join(p.root, name), 'utf8').includes('"Night"'));
    const saved = fs.readFileSync(path.join(p.root, indexFile));
    // A folder in its place makes the write fail.
    fs.rmSync(path.join(p.root, indexFile));
    fs.mkdirSync(path.join(p.root, indexFile));
    const logged = t.mock.method(console, 'error', () => {});
    const restored = await p.post('litterbox/restore', { id: json.litterbox.id });
    assert.equal(restored.status, 200);
    assert.ok(logged.mock.callCount() > 0);
    assert.equal(p.itemFolders().length, 1);
    fs.rmdirSync(path.join(p.root, indexFile));
    fs.writeFileSync(path.join(p.root, indexFile), saved);
    assert.deepEqual((await p.items()).restored, []);
    assert.deepEqual((await p.index()).images['backgrounds/Moon.webp'].folderIds, ['night']);
    assert.deepEqual(p.itemFolders(), []);
});

for (const [kind, url, body] of [['persona', 'avatars/delete', { avatar: 'User.png' }], ['background', 'backgrounds/delete', { bg: 'Moon.webp' }]]) {
    test(`a ${kind} is deleted as before when it is not meant for the Litterbox`, async t => {
        for (const disposal of ['for-good', 'internal']) {
            const p = await prepared(t);
            const answer = await p.post(url, { ...body, disposal });
            assert.equal(answer.status, 200);
            assert.equal(answer.json?.litterbox, undefined);
            assert.equal(fs.existsSync(p[kind]), false);
            assert.deepEqual(p.itemFolders(), []);
        }
        const p = await prepared(t);
        assert.equal((await p.post(url, { ...body, disposal: 'later' })).status, 400);
        assert.equal(fs.existsSync(p[kind]), true);
    });

    test(`a ${kind} is deleted as before while the Litterbox is off`, async t => {
        const p = await prepared(t, { enabled: false });
        const answer = await p.post(url, body);
        assert.equal(answer.text, kind === 'persona' ? '{"result":"ok"}' : 'ok');
        assert.equal(fs.existsSync(p[kind]), false);
        assert.deepEqual(p.itemFolders(), []);
    });

    test(`a full disk leaves the ${kind} where it is`, async t => {
        const p = await prepared(t);
        t.mock.method(fs, 'statfsSync', () => ({ bavail: 0, bsize: 4096 }));
        const refused = await p.post(url, body);
        assert.equal(refused.status, 507);
        assert.equal(refused.json.code, 'LITTERBOX_NO_ROOM');
        assert.deepEqual(fs.readFileSync(p[kind]), IMAGE);
        assert.deepEqual(p.itemFolders(), []);
    });

    test(`a ${kind} that cannot be deleted stays and leaves no copy`, async t => {
        const p = await prepared(t);
        t.mock.method(console, 'error', () => {});
        const unlinkSync = fs.unlinkSync.bind(fs);
        const failing = t.mock.method(fs, 'unlinkSync', filename => {
            if (filename === p[kind]) throw Object.assign(new Error('in use'), { code: 'EBUSY' });
            return unlinkSync(filename);
        });
        assert.equal((await p.post(url, body)).status, 500);
        failing.mock.restore();
        assert.deepEqual(fs.readFileSync(p[kind]), IMAGE);
        assert.deepEqual(p.itemFolders(), []);
    });

    test(`a server that stops right after the ${kind} is gone still has it in the Litterbox`, async t => {
        const p = await prepared(t);
        t.mock.method(console, 'error', () => {});
        const unlinkSync = fs.unlinkSync.bind(fs);
        const renameSync = fs.renameSync.bind(fs);
        let stopped = false;
        const mocks = [
            t.mock.method(fs, 'unlinkSync', filename => {
                unlinkSync(filename);
                if (filename === p[kind]) stopped = true;
            }),
            t.mock.method(fs, 'renameSync', (from, to) => {
                if (stopped && String(to).endsWith('manifest.json')) throw new Error('stopped');
                return renameSync(from, to);
            }),
        ];
        assert.equal((await p.post(url, body)).status, 500);
        for (const mock of mocks) mock.mock.restore();
        assert.equal(fs.existsSync(p[kind]), false);
        recoverLitterbox(p.base);
        const [item] = (await p.items()).items;
        assert.equal(item.kind, kind);
        await p.post('litterbox/restore', { id: item.id });
        assert.deepEqual(fs.readFileSync(p[kind]), IMAGE);
    });
}

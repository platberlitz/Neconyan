import assert from 'node:assert/strict';
import express from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { keyToEnv, setConfigFilePath } from '../src/util.js';

setConfigFilePath(fileURLToPath(new URL('../default/config.yaml', import.meta.url)));
const { router: worldInfoRouter } = await import('../src/endpoints/worldinfo.js');
const { router: presetsRouter } = await import('../src/endpoints/presets.js');
const { router: litterboxRouter } = await import('../src/endpoints/litterbox.js');
const contentManager = await import('../src/endpoints/content-manager.js');
const { initialiseRoleplayAccount, withRoleplayAccount } = await import('../src/roleplay-store.js');
const { USER_DIRECTORY_TEMPLATE } = await import('../src/constants.js');
const { worldInfoHistoryPath } = await import('../src/world-info-history.js');
const notebooks = await import('../src/notebooks/store.js');
const { loadCurrentState } = await import('../src/mewmory/sources.js');
const { statePath } = await import('../src/mewmory/store.js');
const litterbox = await import('../src/litterbox/store.js');
const { LITTERBOX_KIND_HOOKS } = await import('../src/litterbox/kinds.js');
const { recoverLitterboxLocked } = await import('../src/litterbox/recovery.js');

const DEFAULT_PRESET = 'Pura\'s Director Preset 17.0';
const book = text => JSON.stringify({ entries: { 3: { uid: 3, comment: 'Magic', content: text, key: ['magic'] } } }, null, 4);
const HISTORY = '{"history":"kept byte for byte"}\n';

async function prepared(t, { enabled = true } = {}) {
    const flag = keyToEnv('litterbox.enabled');
    process.env[flag] = String(enabled);
    const owner = 'litterbox-authoring';
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'neconyan-litterbox-authoring-'));
    t.after(() => {
        delete process.env[flag];
        fs.rmSync(temp, { recursive: true, force: true });
    });
    const root = path.join(temp, owner);
    const directories = { ...Object.fromEntries(Object.entries(USER_DIRECTORY_TEMPLATE).map(([key, value]) => [key, path.join(root, value)])), root };
    for (const folder of Object.values(directories)) fs.mkdirSync(folder, { recursive: true });
    const scope = initialiseRoleplayAccount({ owner, directories });
    const run = operation => withRoleplayAccount(scope, scope, operation);
    run(lease => notebooks.ensureDefaultNotebookLocked(lease));

    const app = express();
    app.use(express.json());
    app.use((request, _response, next) => {
        request.user = { directories, profile: { handle: owner } };
        next();
    });
    app.use('/api/worldinfo', worldInfoRouter);
    app.use('/api/presets', presetsRouter);
    app.use('/api/litterbox', litterboxRouter);
    const server = await new Promise(resolve => {
        const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
    });
    t.after(() => new Promise(resolve => {
        server.close(resolve);
        server.closeAllConnections();
    }));
    const post = async (url, body = {}) => {
        const response = await fetch(`http://127.0.0.1:${server.address().port}${url}`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
        });
        const text = await response.text();
        let json = null;
        try { json = JSON.parse(text); } catch { /* a status without a body */ }
        return { status: response.status, json, text };
    };
    const world = name => path.join(directories.worlds, `${name}.json`);
    const addBook = (name, text = name) => {
        fs.writeFileSync(world(name), book(text));
        fs.mkdirSync(path.dirname(worldInfoHistoryPath(world(name))), { recursive: true });
        fs.writeFileSync(worldInfoHistoryPath(world(name)), HISTORY);
    };
    const list = async () => (await post('/api/litterbox/list')).json;
    const recover = () => run(lease => recoverLitterboxLocked(lease, directories, LITTERBOX_KIND_HOOKS));
    const itemFolder = id => path.join(root, 'litterbox', 'items', id);
    return { root, directories, run, post, world, addBook, list, recover, itemFolder };
}

const read = file => fs.readFileSync(file, 'utf8');

/** Makes one call fail once, in the way a full or failing disk would. */
function failOnce(t, method, matches, code = 'EIO') {
    const original = fs[method];
    const stub = t.mock.method(fs, method, (...args) => {
        if (!matches(...args)) return original.apply(fs, args);
        stub.mock.restore();
        throw Object.assign(new Error('Injected failure.'), { code });
    });
}

test('a deleted lorebook waits in the Litterbox and comes back byte for byte with its history', async t => {
    const f = await prepared(t);
    f.addBook('Atlas');
    const saved = read(f.world('Atlas'));
    const deleted = await f.post('/api/worldinfo/delete', { name: 'Atlas' });
    assert.equal(deleted.status, 200);
    assert.equal(deleted.json.litterbox.kind, 'lorebook');
    assert.equal(deleted.json.litterbox.label, 'Atlas');
    assert.equal(fs.existsSync(f.world('Atlas')), false);
    assert.equal(fs.existsSync(worldInfoHistoryPath(f.world('Atlas'))), false);

    const listed = await f.list();
    assert.equal(listed.total, 1);
    assert.equal(listed.items[0].id, deleted.json.litterbox.id);
    assert.equal(listed.settings.retentionDays, 30);

    const restored = await f.post('/api/litterbox/restore', { id: deleted.json.litterbox.id });
    assert.equal(restored.status, 200, restored.text);
    assert.deepEqual([restored.json.name, restored.json.renamedFrom, restored.json.report], ['Atlas', null, []]);
    assert.equal(read(f.world('Atlas')), saved);
    assert.equal(read(worldInfoHistoryPath(f.world('Atlas'))), HISTORY);
    assert.equal((await f.list()).total, 0);
    assert.equal((await f.post('/api/litterbox/restore', { id: deleted.json.litterbox.id })).status, 404);
});

test('a lorebook whose name is taken comes back beside the live one', async t => {
    const f = await prepared(t);
    const ids = [];
    for (const text of ['first', 'second', 'third']) {
        f.addBook('Atlas', text);
        ids.push((await f.post('/api/worldinfo/delete', { name: 'Atlas' })).json.litterbox.id);
    }
    f.addBook('Atlas', 'live');
    const names = [];
    for (const id of ids) names.push((await f.post('/api/litterbox/restore', { id })).json);
    assert.deepEqual(names.map(answer => answer.name), ['Atlas (restored)', 'Atlas (restored 2)', 'Atlas (restored 3)']);
    assert.equal(names[0].renamedFrom, 'Atlas');
    assert.equal(read(f.world('Atlas')), book('live'));
    assert.equal(read(f.world('Atlas (restored 2)')), book('second'));
    assert.equal(read(worldInfoHistoryPath(f.world('Atlas (restored)'))), HISTORY);
});

const toldTimeMachine = f => litterbox.readLitterboxState(f.directories).purgedTargets.map(line => `${line.kind} ${line.target}`);

test('a delete for good, or one the app makes for itself, leaves nothing behind', async t => {
    const f = await prepared(t);
    for (const disposal of ['for-good', 'internal']) {
        f.addBook('Atlas');
        const deleted = await f.post('/api/worldinfo/delete', { name: 'Atlas', disposal });
        assert.equal(deleted.status, 200);
        assert.equal('litterbox' in deleted.json, false);
        assert.equal(fs.existsSync(f.world('Atlas')), false);
    }
    assert.equal((await f.list()).total, 0);
    f.addBook('Atlas');
    const refused = await f.post('/api/worldinfo/delete', { name: 'Atlas', disposal: 'shred' });
    assert.equal(refused.status, 400);
    assert.equal(refused.json.code, 'LITTERBOX_DISPOSAL_INVALID');
    assert.equal(fs.existsSync(f.world('Atlas')), true);
});

test('with the switch off, deletes answer and behave as before', async t => {
    const f = await prepared(t, { enabled: false });
    f.addBook('Atlas');
    assert.deepEqual((await f.post('/api/worldinfo/delete', { name: 'Atlas' })).json, { ok: true, notebooks: { links: 0, notebooks: [], skipped: [] } });
    fs.writeFileSync(path.join(f.directories.openAI_Settings, 'Mine.json'), '{}');
    assert.equal((await f.post('/api/presets/delete', { apiId: 'openai', name: 'Mine' })).text, 'OK');
    assert.deepEqual(litterbox.itemFolders(f.directories), []);
    assert.deepEqual(toldTimeMachine(f), ['lorebook Atlas', 'preset openai/Mine']);
});

test('the Time Machine is told what was deleted for good, and nothing else', async t => {
    const f = await prepared(t);
    const preset = () => fs.writeFileSync(path.join(f.directories.openAI_Settings, 'Mine.json'), '{}');
    const remove = async disposal => {
        f.addBook('Atlas');
        preset();
        for (const [url, body] of [['/api/worldinfo/delete', { name: 'Atlas' }], ['/api/presets/delete', { apiId: 'openai', name: 'Mine' }]]) {
            assert.equal((await f.post(url, { ...body, disposal })).status, 200);
        }
    };
    await remove('internal');
    assert.deepEqual(toldTimeMachine(f), []);
    await remove(undefined);
    await remove('for-good');
    assert.deepEqual(toldTimeMachine(f), [], 'a copy of each still waits in the Litterbox');
    for (const { id } of (await f.list()).items) assert.equal((await f.post('/api/litterbox/delete', { id })).status, 200);
    assert.deepEqual(toldTimeMachine(f).sort(), ['lorebook Atlas', 'preset openai/Mine']);
});

test('a delete that fails keeps the lorebook and leaves no copy', async t => {
    const f = await prepared(t);
    f.addBook('Atlas');
    t.mock.method(console, 'error', () => {});
    failOnce(t, 'unlinkSync', file => file === f.world('Atlas'));
    assert.equal((await f.post('/api/worldinfo/delete', { name: 'Atlas' })).status, 500);
    assert.equal(read(f.world('Atlas')), book('Atlas'));
    assert.equal(read(worldInfoHistoryPath(f.world('Atlas'))), HISTORY);
    assert.equal((await f.list()).total, 0);
    assert.deepEqual(fs.readdirSync(path.join(f.root, 'litterbox', 'items')), []);
});

test('no room for the copy means nothing is deleted', async t => {
    const f = await prepared(t);
    f.addBook('Atlas');
    t.mock.method(fs, 'statfsSync', () => ({ bavail: 0, bsize: 4096 }));
    const refused = await f.post('/api/worldinfo/delete', { name: 'Atlas' });
    assert.equal(refused.status, 507);
    assert.equal(refused.json.code, 'LITTERBOX_NO_ROOM');
    assert.equal(read(f.world('Atlas')), book('Atlas'));
});

test('a bundled preset keeps its deleted marker while it waits and loses it on restore', async t => {
    const f = await prepared(t);
    const file = path.join(f.directories.openAI_Settings, `${DEFAULT_PRESET}.json`);
    fs.writeFileSync(file, '{"temperature": 0.7}');
    const bundled = contentManager.findDefaultPreset(f.directories, { folder: f.directories.openAI_Settings, name: DEFAULT_PRESET });
    assert.ok(bundled);
    const deleted = await f.post('/api/presets/delete', { apiId: 'openai', name: DEFAULT_PRESET });
    assert.equal(deleted.json.litterbox.kind, 'preset');
    assert.equal(contentManager.isDefaultPresetDeleted(f.directories, bundled), true);
    const restored = await f.post('/api/litterbox/restore', { id: deleted.json.litterbox.id });
    assert.equal(restored.json.origin.apiId, 'openai');
    assert.equal(read(file), '{"temperature": 0.7}');
    assert.equal(contentManager.isDefaultPresetDeleted(f.directories, bundled), false);
});

test('a template restored beside a live one carries its new name inside', async t => {
    const f = await prepared(t);
    const file = path.join(f.directories.instruct, 'Alpaca Mine.json');
    fs.writeFileSync(file, JSON.stringify({ name: 'Alpaca Mine', wrap: true }));
    const { id } = (await f.post('/api/presets/delete', { apiId: 'instruct', name: 'Alpaca Mine' })).json.litterbox;
    fs.writeFileSync(file, JSON.stringify({ name: 'Alpaca Mine', wrap: false }));
    const restored = await f.post('/api/litterbox/restore', { id });
    assert.equal(restored.json.name, 'Alpaca Mine (restored)');
    assert.deepEqual(JSON.parse(read(path.join(f.directories.instruct, 'Alpaca Mine (restored).json'))), { name: 'Alpaca Mine (restored)', wrap: true });
    assert.equal(JSON.parse(read(file)).wrap, false);
});

test('deleting for good clears what chats learned from a book, unless a book of that name is left', async t => {
    const f = await prepared(t);
    const locator = { avatar: 'Mara.png', chat: 'Gift', group: false };
    fs.mkdirSync(path.join(f.directories.chats, 'Mara'));
    const { messages } = JSON.parse(read(fileURLToPath(new URL('./fixtures/mewmory-gift.json', import.meta.url))));
    fs.writeFileSync(path.join(f.directories.chats, 'Mara', 'Gift.jsonl'), [{ chat_metadata: { integrity: 'fixture' } }, ...messages].map(value => JSON.stringify(value)).join('\n'));
    fs.writeFileSync(path.join(f.root, 'settings.json'), JSON.stringify({ world_info: { globalSelect: ['Atlas'] } }));
    f.addBook('Atlas', 'Lighthouse detail');
    await loadCurrentState(f.directories, locator);
    const remembered = () => read(statePath(f.directories, locator)).includes('Lighthouse detail');
    assert.equal(remembered(), true);

    const remove = async () => (await f.post('/api/worldinfo/delete', { name: 'Atlas' })).json.litterbox.id;
    const first = await remove();
    assert.equal(remembered(), true, 'the book can still come back');
    f.addBook('Atlas');
    assert.equal((await f.post('/api/litterbox/delete', { id: first })).status, 200);
    assert.equal(remembered(), true, 'a live book holds the name');
    const second = await remove();
    f.addBook('Atlas');
    const third = await remove();
    await f.post('/api/litterbox/delete', { id: second });
    assert.equal(remembered(), true, 'another copy still waits');
    await f.post('/api/litterbox/delete', { id: third });
    assert.equal(remembered(), false);
    assert.equal((await f.list()).total, 0);
});

test('a server that stops halfway through a delete leaves the book in the Litterbox', async t => {
    const f = await prepared(t);
    f.addBook('Atlas');
    const id = f.run(lease => {
        const item = litterbox.createItem(f.directories, { kind: 'lorebook', label: 'Atlas', origin: { name: 'Atlas' } });
        litterbox.copyIntoItemSync(item, 'worlds/Atlas.json', 'record');
        litterbox.copyIntoItemSync(item, litterbox.itemPathOf(f.directories, worldInfoHistoryPath(f.world('Atlas'))), 'history');
        litterbox.markStaged(item, {});
        fs.unlinkSync(f.world('Atlas'));
        litterbox.releaseItem(item);
        assert.ok(lease);
        return item.id;
    });
    assert.deepEqual(f.recover().committed, [id]);
    assert.equal(fs.existsSync(worldInfoHistoryPath(f.world('Atlas'))), false);
    await f.post('/api/litterbox/restore', { id });
    assert.equal(read(f.world('Atlas')), book('Atlas'));
    assert.equal(read(worldInfoHistoryPath(f.world('Atlas'))), HISTORY);
});

test('a restore cut short is finished by recovery without a second copy', async t => {
    const f = await prepared(t);
    f.addBook('Atlas');
    const { id } = (await f.post('/api/worldinfo/delete', { name: 'Atlas' })).json.litterbox;
    t.mock.method(console, 'error', () => {});
    const history = worldInfoHistoryPath(f.world('Atlas'));
    failOnce(t, 'renameSync', (_from, to) => to === history);
    assert.equal((await f.post('/api/litterbox/restore', { id })).status, 500);
    assert.equal(read(f.world('Atlas')), book('Atlas'));
    assert.equal(fs.existsSync(f.itemFolder(id)), true, 'the copy stays until everything is back');
    assert.deepEqual(f.recover().restored, [id]);
    assert.equal(read(history), HISTORY);
    assert.deepEqual(fs.readdirSync(f.directories.worlds).filter(name => name.endsWith('.json')), ['Atlas.json']);
    assert.equal((await f.list()).total, 0);
});

test('a damaged copy is refused and stays; a damaged extra is skipped and named', async t => {
    const f = await prepared(t);
    f.addBook('Atlas');
    const { id } = (await f.post('/api/worldinfo/delete', { name: 'Atlas' })).json.litterbox;
    const payload = path.join(f.itemFolder(id), 'payload', 'worlds', 'Atlas.json');
    const good = fs.readFileSync(payload);
    fs.writeFileSync(payload, 'damaged');
    const refused = await f.post('/api/litterbox/restore', { id });
    assert.equal(refused.status, 409);
    assert.equal(refused.json.code, 'LITTERBOX_PAYLOAD_DAMAGED');
    assert.equal((await f.list()).total, 1);
    fs.writeFileSync(payload, good);
    fs.writeFileSync(path.join(f.itemFolder(id), 'payload', litterbox.itemPathOf(f.directories, worldInfoHistoryPath(f.world('Atlas')))), 'damaged');
    const restored = await f.post('/api/litterbox/restore', { id });
    assert.deepEqual(restored.json.report, [{ code: 'file-damaged', role: 'history' }]);
    assert.equal(read(f.world('Atlas')), book('Atlas'));
});

test('links only the page can write stay on record until it confirms them', async t => {
    const f = await prepared(t);
    f.addBook('Atlas');
    const { id } = (await f.post('/api/worldinfo/delete', { name: 'Atlas' })).json.litterbox;
    const links = { characters: ['Nova.png'] };
    assert.equal((await f.post('/api/litterbox/annotate', { id, linked: { lorebookLinks: links } })).status, 200);
    const restored = await f.post('/api/litterbox/restore', { id });
    assert.deepEqual(restored.json.linked.lorebookLinks, links);
    f.recover();
    const listed = await f.list();
    assert.equal(listed.total, 0);
    assert.deepEqual(listed.restored, [restored.json]);
    assert.equal((await f.post('/api/litterbox/restore/done', { id })).status, 200);
    assert.deepEqual((await f.list()).restored, []);
    assert.equal(fs.existsSync(f.itemFolder(id)), false);
    assert.equal(read(f.world('Atlas')), book('Atlas'));
    assert.equal((await f.post('/api/litterbox/restore/done', { id })).status, 200);
});

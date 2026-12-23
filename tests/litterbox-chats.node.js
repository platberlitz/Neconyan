import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import express from 'express';
import { fixture, memoryParent } from './roleplay-transactions-fixture.js';
import { normaliseRoleplayLocator, readRoleplayChat, readRoleplayEntity } from '../src/generation/roleplay-source.js';
import { router as characterRouter } from '../src/endpoints/characters.js';
import { roleplayNativeHost, router as chatRouter } from '../src/endpoints/chats.js';
import { router as groupRouter } from '../src/endpoints/groups.js';
import { router as litterboxRouter } from '../src/endpoints/litterbox.js';
import { normalizeStoryStudioLocator, storyStudioSidecarPath } from '../src/endpoints/story-studio.js';
import { parseChatJsonl } from '../src/chat-recovery.js';
import { ensureEntityDateAdded } from '../src/entity-date-added.js';
import { chatMemoryFiles, chatPath, readSavedMemory } from '../src/mewmory/store.js';
import { commitSingleChatWrite, commitSingleGroupUpdateLocked } from '../src/roleplay-lifecycle.js';
import { readRoleplayAccount, roleplayPathKey, withRoleplayAccount } from '../src/roleplay-store.js';
import * as scratchpad from '../src/scratchpad/store.js';
import { sharedScratchpadFiles } from '../src/scratchpad/shared-sessions.js';
import { litterboxRoot, readAllItems } from '../src/litterbox/store.js';
import { keyToEnv } from '../src/util.js';

const AVATAR = 'Nova.png';
const GROUP = 'group';
const messages = rows => rows.slice(1).map(row => row.mes);
const savedMessages = filename => messages(parseChatJsonl(fs.readFileSync(filename)).records);

/** Two chats of one character or group. 'Second' has memory and a Meownuscript file. */
async function prepared(t, owner, { group = false, tracked = true, enabled = true } = {}) {
    const f = fixture(t, group, `litterbox-chats-${owner}`);
    const env = keyToEnv('litterbox.enabled');
    if (enabled) process.env[env] = 'true';
    t.after(() => { delete process.env[env]; });
    const { root } = f.scope.directories;
    const directories = { ...f.scope.directories, worlds: path.join(root, 'worlds'), thumbnailsAvatar: path.join(root, 'thumbs'), thumbnailsAvatarMobile: path.join(root, 'thumbs-mobile') };
    fs.mkdirSync(directories.worlds, { recursive: true });
    const base = { owner: f.scope.owner, directories };
    const locator = chat => ({ group, chat, avatar: group ? null : AVATAR });
    const file = chat => chatPath(directories, locator(chat));
    memoryParent(f, 'Second');
    const second = file('Second');
    fs.writeFileSync(second, [f.records[0], { name: 'User', is_user: true, mes: 'Another day' }].map(row => JSON.stringify(row)).join('\n'));
    fs.utimesSync(second, new Date(1_700_000_000_000), new Date(1_700_000_000_000));
    const memory = chatMemoryFiles(directories, locator('Second'));
    const sidecar = storyStudioSidecarPath(directories, normalizeStoryStudioLocator(locator('Second')));
    fs.mkdirSync(path.dirname(sidecar), { recursive: true });
    fs.writeFileSync(sidecar, JSON.stringify({ archive: [{ id: 'a', text: 'Draft' }] }));
    const record = path.join(directories.groups, `${GROUP}.json`);
    const shared = sharedScratchpadFiles(root, { kind: 'group', id: GROUP });
    const writeSessions = name => withRoleplayAccount(base, null, lease => {
        const bucket = scratchpad.readBucketLocked(lease, { kind: 'roleplay', key: `group:${GROUP}:Source`, scope: { kind: 'group', id: GROUP } });
        scratchpad.createSession(bucket, { name });
        scratchpad.writeBucketLocked(lease, bucket);
    });
    if (group) {
        // 'Never' is listed without a file, as happens after a chat was removed by hand.
        fs.writeFileSync(record, JSON.stringify({ ...JSON.parse(fs.readFileSync(record, 'utf8')), name: 'The Pack', chat_id: 'Second', chats: ['Source', 'Second', 'Never'] }));
        fs.writeFileSync(path.join(root, 'settings.json'), JSON.stringify({ tag_map: { [GROUP]: ['tag-1'] } }));
        ensureEntityDateAdded(root, 'groups', `${GROUP}.json`, 1234);
        writeSessions('Ideas');
    }
    if (tracked) {
        if (group) readRoleplayEntity(f.scope, 'group', GROUP);
        else readRoleplayEntity(f.scope, 'character', AVATAR);
        readRoleplayChat(f.scope, locator('Source'));
        readRoleplayChat(f.scope, locator('Second'));
    }

    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { req.user = { profile: { handle: f.scope.owner }, directories }; next(); });
    app.use('/api/characters', characterRouter);
    app.use('/api/groups', groupRouter);
    app.use('/api/chats', chatRouter);
    app.use('/api/litterbox', litterboxRouter);
    const listening = await new Promise(resolve => { const value = app.listen(0, '127.0.0.1', () => resolve(value)); });
    t.after(() => new Promise(resolve => { listening.closeAllConnections(); listening.close(resolve); }));
    const post = async (route, body) => {
        const response = await fetch(`http://127.0.0.1:${listening.address().port}/api${route}`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
        const text = await response.text();
        let json = null;
        try { json = JSON.parse(text); } catch { /* status-only responses */ }
        return { status: response.status, body: json };
    };
    const files = { source: file('Source'), second, archive: memory.archive, guard: memory.guard, sidecar, ...(group ? { record, ...shared } : {}) };
    const kept = Object.fromEntries(Object.entries(files).map(([name, filename]) => [name, fs.readFileSync(filename)]));
    const present = () => Object.keys(files).filter(name => fs.existsSync(files[name]));
    const items = () => readAllItems(directories).items;
    const removeChat = (body = {}) => group ? post('/chats/group/delete', { id: 'Second', ...body }) : post('/chats/delete', { avatar_url: AVATAR, chatfile: 'Second.jsonl', ...body });
    const removeGroup = (body = {}) => post('/groups/delete', { id: GROUP, ...body });
    const openChat = async chat => (await (group ? post('/chats/group/get', { id: chat }) : post('/chats/get', { avatar_url: AVATAR, ch_name: 'Nova', file_name: chat }))).body;
    const restore = (id, options) => post('/litterbox/restore', { id, options });
    const listed = () => JSON.parse(fs.readFileSync(record, 'utf8')).chats;
    /** A new chat in a slot, made the way the app makes one. */
    const makeChat = (chat, mes) => commitSingleChatWrite(f.scope, {
        operationKey: `make-${chat}-${mes}`, mode: 'create', sourceKind: 'storage', destination: locator(chat),
        expectedVacancy: readRoleplayAccount(f.scope).paths[roleplayPathKey(readRoleplayAccount(f.scope), 'chat', normaliseRoleplayLocator(locator(chat)))]?.generation ?? 0,
        records: [{ user_name: 'User', character_name: 'Nova', chat_metadata: {} }, { name: 'User', is_user: true, mes }],
        force: true, allowShrink: true, backup: { deferBackup: true },
    }, roleplayNativeHost);
    return { f, base, directories, files, kept, present, post, items, removeChat, removeGroup, openChat, restore, listed, makeChat, writeSessions, locator, file };
}

const CHAT = ['source', 'second', 'archive', 'guard', 'sidecar'];
const WHOLE_GROUP = [...CHAT, 'record', 'sessions', 'selection'];

/** From the nth change to an item on, no manifest can be written: the server stopped there. */
function stopAtManifestWrite(t, directories, nth) {
    const original = fs.renameSync;
    const root = litterboxRoot(directories);
    let count = 0;
    const mock = t.mock.method(fs, 'renameSync', function (from, to) {
        if (String(to).startsWith(root) && path.basename(String(to)) === 'manifest.json' && ++count >= nth) throw Object.assign(new Error('stopped here'), { code: 'EIO' });
        return original.call(fs, from, to);
    });
    return { restore: () => mock.mock.restore(), hit: () => count >= nth };
}

for (const group of [false, true]) {
    const kind = group ? 'group-chat' : 'chat';
    for (const tracked of [true, false]) {
        test(`a deleted ${kind} comes back with its memory and Meownuscript file (${tracked ? 'known to the store' : 'never opened'})`, async t => {
            const p = await prepared(t, `one-${group}-${tracked}`, { group, tracked });
            const rest = p.present().filter(name => !['second', 'archive', 'guard', 'sidecar'].includes(name));
            const deleted = await p.removeChat();
            assert.equal(deleted.status, 200, JSON.stringify(deleted.body));
            assert.deepEqual({ kind: deleted.body.litterbox.kind, label: deleted.body.litterbox.label }, { kind, label: 'Second' });
            assert.deepEqual(p.present(), rest);
            const [item] = p.items();
            assert.equal(item.manifest.state, 'committed');
            assert.deepEqual(item.manifest.files.map(file => file.role).sort(), ['chat', 'memory-archive', 'memory-guard', 'story-sidecar']);
            assert.equal(item.manifest.origin.position, group ? 1 : null);
            // The page takes the chat out of the group's list once the delete has worked.
            if (group) {
                const { instanceId, revision, rawHash } = readRoleplayEntity(p.f.scope, 'group', GROUP);
                const saved = JSON.parse(fs.readFileSync(p.files.record, 'utf8'));
                withRoleplayAccount(p.base, null, lease => commitSingleGroupUpdateLocked(lease, {
                    operationKey: 'page-edit', source: { instanceId, revision, rawHash }, group: { ...saved, chats: ['Source', 'Never'], chat_id: 'Source' } }));
            }

            const restored = await p.restore(item.id);
            assert.equal(restored.status, 200, JSON.stringify(restored.body));
            assert.deepEqual({ name: restored.body.name, renamedFrom: restored.body.renamedFrom, report: restored.body.report }, { name: 'Second', renamedFrom: null, report: [] });
            assert.equal(p.items().length, 0);
            for (const name of ['archive', 'guard', 'sidecar']) assert.deepEqual(fs.readFileSync(p.files[name]), p.kept[name], name);
            assert.deepEqual(messages(await p.openChat('Second')), ['Another day']);
            if (group) assert.deepEqual(p.listed(), ['Source', 'Second', 'Never']);
            assert.equal((await p.removeChat()).status, 200, 'and it can be deleted again');
            assert.equal(p.items().length, 1);
        });
    }

    test(`a ${kind} whose name is taken comes back under another one, with its memory`, async t => {
        const p = await prepared(t, `taken-${group}`, { group });
        await p.removeChat();
        p.makeChat('Second', 'A newer chat');
        const restored = await p.restore(p.items()[0].id);
        assert.equal(restored.status, 200, JSON.stringify(restored.body));
        assert.deepEqual({ name: restored.body.name, renamedFrom: restored.body.renamedFrom }, { name: 'Second (restored)', renamedFrom: 'Second' });
        assert.deepEqual(savedMessages(p.file('Second')), ['A newer chat']);
        assert.deepEqual(messages(await p.openChat('Second (restored)')), ['Another day']);
        const memory = readSavedMemory(chatMemoryFiles(p.directories, p.locator('Second (restored)')).archive, false);
        assert.equal(memory.storyId, JSON.parse(p.kept.archive).storyId);
        assert.equal(memory.locator.chat, 'Second (restored)');
        if (group) assert.ok(p.listed().includes('Second (restored)'));
    });

    test(`memory files left at the place of a ${kind} count as a taken name`, async t => {
        const p = await prepared(t, `stray-${group}`, { group });
        await p.removeChat();
        fs.writeFileSync(p.files.archive, p.kept.archive);
        fs.writeFileSync(p.files.guard, p.kept.guard);
        const restored = await p.restore(p.items()[0].id);
        assert.equal(restored.status, 200, JSON.stringify(restored.body));
        assert.equal(restored.body.name, 'Second (restored)');
        assert.deepEqual(fs.readFileSync(p.files.archive), p.kept.archive);
    });

    test(`a ${kind} waits for the ${group ? 'group' : 'character'} it belongs to`, async t => {
        const p = await prepared(t, `owner-${group}`, { group });
        await p.removeChat();
        const chat = p.items()[0].id;
        const owner = group ? await p.removeGroup() : await p.post('/characters/delete', { avatar_url: AVATAR, delete_chats: true });
        assert.equal(owner.status, 200);
        const refused = await p.restore(chat);
        assert.deepEqual({ status: refused.status, code: refused.body.code, owner: refused.body.owner }, { status: 409, code: 'LITTERBOX_OWNER_IN_LITTERBOX', owner: owner.body.litterbox.id });
        assert.equal((await p.post('/litterbox/delete', { id: owner.body.litterbox.id })).status, 200);
        const gone = await p.restore(chat);
        assert.deepEqual({ status: gone.status, code: gone.body.code }, { status: 409, code: 'LITTERBOX_OWNER_GONE' });
        assert.deepEqual(p.items().map(item => [item.id, item.manifest.state]), [[chat, 'committed']]);
    });

    test(`a repeated delete of a ${kind} answers with the same item`, async t => {
        const p = await prepared(t, `repeat-${group}`, { group });
        const body = { roleplay: { operationKey: 'same-request' } };
        const first = await p.removeChat(body);
        const again = await p.removeChat(body);
        assert.equal(again.status, 200, JSON.stringify(again.body));
        assert.deepEqual(again.body.litterbox, first.body.litterbox);
        // A new chat under the old name is not touched by the old request, and leaves no copy behind.
        p.makeChat('Second', 'A newer chat');
        assert.equal((await p.removeChat(body)).status, 200);
        assert.deepEqual(savedMessages(p.file('Second')), ['A newer chat']);
        assert.equal(p.items().length, 1);
    });

    test(`deleting a ${kind} for good keeps no copy`, async t => {
        const p = await prepared(t, `good-${group}`, { group });
        const deleted = await p.removeChat({ disposal: 'for-good' });
        assert.equal(deleted.status, 200);
        assert.equal(deleted.body.litterbox, undefined);
        assert.ok(!p.present().some(name => ['second', 'archive', 'guard', 'sidecar'].includes(name)));
        assert.equal(p.items().length, 0);
    });

    test(`a ${kind} that changes while it is copied is not deleted`, async t => {
        const p = await prepared(t, `changed-${group}`, { group });
        const original = fs.promises.copyFile;
        const mock = t.mock.method(fs.promises, 'copyFile', async function (from, ...rest) {
            await original.call(fs.promises, from, ...rest);
            if (from === p.files.second) fs.appendFileSync(from, `\n${JSON.stringify({ name: 'Nova', mes: 'A late reply' })}`);
        });
        const refused = await p.removeChat();
        mock.mock.restore();
        assert.deepEqual({ status: refused.status, code: refused.body.code }, { status: 409, code: 'LITTERBOX_SOURCE_CHANGED' });
        assert.deepEqual(savedMessages(p.files.second), ['Another day', 'A late reply']);
        assert.equal(p.items().length, 0);
    });
}

for (const tracked of [true, false]) {
    test(`a deleted group comes back with every chat and its Scratchpad sessions (${tracked ? 'known to the store' : 'never opened'})`, async t => {
        const p = await prepared(t, `group-${tracked}`, { group: true, tracked });
        const deleted = await p.removeGroup();
        assert.equal(deleted.status, 200, JSON.stringify(deleted.body));
        assert.deepEqual({ kind: deleted.body.litterbox.kind, label: deleted.body.litterbox.label }, { kind: 'group', label: 'The Pack' });
        assert.deepEqual(p.present(), []);
        const [item] = p.items();
        assert.deepEqual(item.manifest.counts, { chats: 2 });
        assert.deepEqual(item.manifest.linked, { tags: ['tag-1'] });
        const restored = await p.restore(item.id);
        assert.equal(restored.status, 200, JSON.stringify(restored.body));
        assert.deepEqual(restored.body.report, []);
        await assertGroupBack(p);
        assert.equal((await p.post('/litterbox/restore/done', { id: item.id })).status, 200);
        assert.equal(p.items().length, 0);
        assert.equal((await p.removeGroup()).status, 200, 'and it can be deleted again');
        assert.deepEqual(p.present(), []);
    });
}

async function assertGroupBack(p) {
    assert.deepEqual(p.present(), WHOLE_GROUP);
    for (const name of ['record', 'archive', 'guard', 'sidecar', 'sessions', 'selection']) assert.deepEqual(fs.readFileSync(p.files[name]), p.kept[name], name);
    assert.deepEqual(messages(await p.openChat('Source')), savedMessages(p.files.source));
    assert.deepEqual(messages(await p.openChat('Second')), ['Another day']);
    assert.equal(ensureEntityDateAdded(p.directories.root, 'groups', `${GROUP}.json`, 9), 1234);
    assert.equal(readRoleplayAccount(p.f.scope).pending, null);
}

test('a group restore cut short at any step ends in the same place', async t => {
    let cut = 1;
    for (; cut < 40; cut++) {
        const p = await prepared(t, `cut-${cut}`, { group: true });
        await p.removeGroup();
        const [{ id }] = p.items();
        const stop = stopAtManifestWrite(t, p.directories, cut);
        const answer = await p.restore(id);
        stop.restore();
        if (!stop.hit()) {
            assert.equal(answer.status, 200);
            break;
        }
        assert.notEqual(answer.status, 200, `step ${cut}`);
        assert.equal((await p.post('/litterbox/list', {})).status, 200);
        const again = await p.restore(id);
        assert.equal(again.status, 200, `step ${cut}: ${JSON.stringify(again.body)}`);
        await assertGroupBack(p);
        assert.equal((await p.post('/litterbox/restore/done', { id })).status, 200);
        assert.equal(p.items().length, 0);
    }
    assert.ok(cut > 6 && cut < 40, `every step was cut once (${cut})`);
});

test('a group is not restored over another one with its id', async t => {
    const p = await prepared(t, 'group-taken', { group: true, tracked: false });
    await p.removeGroup();
    fs.writeFileSync(p.files.record, JSON.stringify({ ...JSON.parse(p.kept.record), name: 'Someone else' }));
    const refused = await p.restore(p.items()[0].id);
    assert.deepEqual({ status: refused.status, code: refused.body.code }, { status: 409, code: 'LITTERBOX_NAME_TAKEN' });
    assert.equal(JSON.parse(fs.readFileSync(p.files.record, 'utf8')).name, 'Someone else');
    assert.equal(p.items()[0].manifest.state, 'committed');
});

test('a group lists a chat under the name it came back with, and keeps newer Scratchpad sessions', async t => {
    const p = await prepared(t, 'group-renamed', { group: true });
    await p.removeGroup();
    p.makeChat('Second', 'A newer chat');
    p.writeSessions('Newer ideas');
    const newer = fs.readFileSync(p.files.sessions);
    const restored = await p.restore(p.items()[0].id);
    assert.equal(restored.status, 200, JSON.stringify(restored.body));
    assert.deepEqual(p.listed(), ['Source', 'Second (restored)', 'Never']);
    assert.equal(JSON.parse(fs.readFileSync(p.files.record, 'utf8')).chat_id, 'Second (restored)');
    assert.deepEqual(fs.readFileSync(p.files.sessions), newer);
    assert.ok(restored.body.report.some(entry => entry.code === 'scratchpad-newer'));
    assert.deepEqual(restored.body.report.filter(entry => entry.code === 'chat-renamed'), [{ code: 'chat-renamed', from: 'Second', to: 'Second (restored)' }]);
});

test('a group whose delete stops half-way gets its chats back', async t => {
    const p = await prepared(t, 'group-half', { group: true, tracked: false });
    const original = fs.unlinkSync;
    const mock = t.mock.method(fs, 'unlinkSync', function (filename) {
        if (filename === p.files.record) throw Object.assign(new Error('stopped here'), { code: 'EIO' });
        return original.call(fs, filename);
    });
    const failed = await p.removeGroup();
    mock.mock.restore();
    assert.equal(failed.status, 500);
    assert.deepEqual(p.present(), WHOLE_GROUP);
    for (const [name, bytes] of Object.entries(p.kept)) assert.deepEqual(fs.readFileSync(p.files[name]), bytes, name);
    assert.equal(p.items().length, 0);
    assert.deepEqual(messages(await p.openChat('Second')), ['Another day'], 'and no mark says the chat was deleted');
});

test('a group file nobody can read is deleted and restored as it was', async t => {
    const p = await prepared(t, 'group-damaged', { group: true, tracked: false });
    fs.writeFileSync(p.files.record, '{ broken');
    const deleted = await p.removeGroup();
    assert.equal(deleted.status, 200, JSON.stringify(deleted.body));
    assert.equal(deleted.body.litterbox.label, GROUP);
    assert.ok(!fs.existsSync(p.files.record));
    const restored = await p.restore(deleted.body.litterbox.id);
    assert.equal(restored.status, 200, JSON.stringify(restored.body));
    assert.equal(fs.readFileSync(p.files.record, 'utf8'), '{ broken');
});

test('with the switch off a group and its chats are deleted as before', async t => {
    const p = await prepared(t, 'off', { group: true, enabled: false });
    assert.deepEqual(Object.keys((await p.removeChat()).body).sort(), ['ok', 'roleplay']);
    assert.equal((await p.removeGroup()).body.litterbox, undefined);
    assert.deepEqual(p.present(), []);
    assert.ok(!fs.existsSync(litterboxRoot(p.directories)));
});

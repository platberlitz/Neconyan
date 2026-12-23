import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import express from 'express';
import { fixture, memoryParent, png } from './roleplay-transactions-fixture.js';
import { readRoleplayChat, readRoleplayEntity } from '../src/generation/roleplay-source.js';
import { router as characterRouter } from '../src/endpoints/characters.js';
import { roleplayNativeHost, router as chatRouter } from '../src/endpoints/chats.js';
import { recoverLitterbox, router as litterboxRouter } from '../src/endpoints/litterbox.js';
import { normalizeStoryStudioLocator, storyStudioSidecarPath } from '../src/endpoints/story-studio.js';
import { write as writeCard } from '../src/character-card-parser.js';
import { parseChatJsonl } from '../src/chat-recovery.js';
import { ensureEntityDateAdded, removeEntityDateAdded } from '../src/entity-date-added.js';
import { getEntityLastChat, setEntityLastChat } from '../src/entity-last-chat.js';
import { hash, newState, syncSources } from '../src/mewmory/core.js';
import { buildMemoryRecoveryGuard, chatMemoryFiles, readSharedMemories, updateSharedMemories } from '../src/mewmory/store.js';
import { commitRoleplayLifecycleLocked, commitSingleChatWrite } from '../src/roleplay-lifecycle.js';
import { readRoleplayAccount, roleplayPathKey, withRoleplayAccount } from '../src/roleplay-store.js';
import * as scratchpad from '../src/scratchpad/store.js';
import { sharedScratchpadFiles } from '../src/scratchpad/shared-sessions.js';
import { captureCharacter } from '../src/litterbox/kinds.js';
import { litterboxRoot, readAllItems, readLitterboxState, releaseItem } from '../src/litterbox/store.js';
import { keyToEnv } from '../src/util.js';

const AVATAR = 'Nova.png';
const cardFor = (name, description = 'Original') => {
    const fields = { name, description, personality: '', scenario: '', first_mes: '', mes_example: '' };
    return writeCard(png, JSON.stringify({ ...fields, spec: 'chara_card_v2', spec_version: '2.0', data: { ...fields, creator_notes: '', system_prompt: '',
        post_history_instructions: '', alternate_greetings: [], tags: [], creator: '', character_version: '', extensions: {} } }));
};
const messages = rows => rows.slice(1).map(row => row.mes);

/** A character with two chats, memory, a Meownuscript file, a stray file, Scratchpad sessions and settings of its own. */
async function prepared(t, owner, { enabled = true, tracked = true } = {}) {
    const f = fixture(t, false, `litterbox-characters-${owner}`);
    const env = keyToEnv('litterbox.enabled');
    process.env[env] = String(enabled);
    t.after(() => { delete process.env[env]; });
    const directories = { ...f.scope.directories, worlds: path.join(f.scope.directories.root, 'worlds'), thumbnailsAvatar: path.join(f.scope.directories.root, 'thumbs'), thumbnailsAvatarMobile: path.join(f.scope.directories.root, 'thumbs-mobile') };
    fs.mkdirSync(directories.worlds, { recursive: true });
    const base = { owner: f.scope.owner, directories };
    const card = path.join(directories.characters, AVATAR);
    fs.writeFileSync(card, cardFor('Nova'));
    const folder = path.dirname(f.filename);
    const second = path.join(folder, 'Second.jsonl');
    memoryParent(f, 'Second');
    fs.writeFileSync(second, [f.records[0], { name: 'User', is_user: true, mes: 'Another day' }].map(row => JSON.stringify(row)).join('\n'));
    fs.utimesSync(second, new Date(1_700_000_000_000), new Date(1_700_000_000_000));
    fs.writeFileSync(path.join(folder, 'notes.txt'), 'kept by hand');
    const sourceLocator = { group: false, chat: 'Source', avatar: AVATAR };
    const secondLocator = { ...sourceLocator, chat: 'Second' };
    const memory = chatMemoryFiles(directories, secondLocator);
    const sidecar = storyStudioSidecarPath(directories, normalizeStoryStudioLocator(sourceLocator));
    fs.mkdirSync(path.dirname(sidecar), { recursive: true });
    fs.writeFileSync(sidecar, JSON.stringify({ archive: [{ id: 'a', text: 'Draft' }] }));
    fs.writeFileSync(path.join(f.scope.directories.root, 'settings.json'), JSON.stringify({
        tag_map: { [AVATAR]: ['tag-1'], 'Other.png': ['tag-2'] },
        accountStorage: { [`AlertWI_${AVATAR}`]: '1', assistant: AVATAR, neconyanAssistantVariant: 'miso', unrelated: 'x' },
        world_info_settings: { world_info: { cardEntryExclusions: { cards: [{ avatar: AVATAR, entries: [{ book: 'Lore', uid: 1, title: 'A' }] }] } } },
        extension_settings: {
            character_allowed_regex: ['Other.png', AVATAR],
            gallery: { folders: { [AVATAR]: 'nova-pics' } },
            character_attachments: { [AVATAR]: [] },
        },
    }));
    ensureEntityDateAdded(f.scope.directories.root, 'characters', AVATAR, 1234);
    setEntityLastChat(f.scope.directories.root, AVATAR, 'Second');
    const shared = sharedScratchpadFiles(f.scope.directories.root, { kind: 'character', id: AVATAR });
    const writeSessions = name => withRoleplayAccount(base, null, lease => {
        const bucket = scratchpad.readBucketLocked(lease, { kind: 'roleplay', key: `character:${AVATAR}:Source`, scope: { kind: 'character', id: AVATAR } });
        scratchpad.createSession(bucket, { name });
        scratchpad.writeBucketLocked(lease, bucket);
    });
    writeSessions('Ideas');
    if (tracked) {
        commitSingleChatWrite(f.scope, f.input(), roleplayNativeHost);
        readRoleplayEntity(f.scope, 'character', AVATAR);
        readRoleplayChat(f.scope, secondLocator);
    }

    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { req.user = { profile: { handle: f.scope.owner }, directories }; next(); });
    app.use('/api/characters', characterRouter);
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
    const files = { card, source: f.filename, second, notes: path.join(folder, 'notes.txt'), archive: memory.archive, guard: memory.guard, sidecar, sessions: shared.sessions, selection: shared.selection };
    const kept = Object.fromEntries(Object.entries(files).map(([name, filename]) => [name, fs.readFileSync(filename)]));
    const sourceMessages = messages(parseChatJsonl(kept.source).records);
    const present = () => Object.keys(files).filter(name => fs.existsSync(files[name]));
    const remove = (body = {}) => post('/characters/delete', { avatar_url: AVATAR, delete_chats: true, ...body });
    const items = () => readAllItems(directories).items;
    const openChat = async name => (await post('/chats/get', { avatar_url: AVATAR, ch_name: 'Nova', file_name: name })).body;
    return { f, sourceMessages, base, directories, folder, files, kept, present, post, remove, items, openChat, writeSessions, sourceLocator, secondLocator };
}

const ALL = ['card', 'source', 'second', 'notes', 'archive', 'guard', 'sidecar', 'sessions', 'selection'];

async function assertBack(p) {
    assert.deepEqual(p.present(), ALL);
    for (const name of ['card', 'notes', 'archive', 'guard', 'sidecar', 'sessions', 'selection']) assert.deepEqual(fs.readFileSync(p.files[name]), p.kept[name], name);
    assert.deepEqual(messages(await p.openChat('Source')), p.sourceMessages);
    assert.deepEqual(messages(await p.openChat('Second')), ['Another day']);
    assert.equal(ensureEntityDateAdded(p.directories.root, 'characters', AVATAR, 9), 1234);
    assert.equal(getEntityLastChat(p.directories.root, AVATAR), 'Second');
    assert.equal(readRoleplayAccount(p.f.scope).pending, null);
}

/** Lets a call fail the first time its file name matches, like a full disk or a stopped server. */
function failOnce(t, method, matches) {
    const original = fs[method];
    let armed = true;
    const mock = t.mock.method(fs, method, function (...args) {
        if (armed && args.some(arg => typeof arg === 'string' && matches(arg))) {
            armed = false;
            throw Object.assign(new Error('stopped here'), { code: 'EIO' });
        }
        return original.apply(this, args);
    });
    return { restore: () => mock.mock.restore(), hit: () => !armed };
}

for (const tracked of [true, false]) {
    test(`a deleted character moves with all it owns and comes back whole (${tracked ? 'known to the store' : 'never opened'})`, async t => {
        const p = await prepared(t, `whole-${tracked}`, { tracked });
        const deleted = await p.remove();
        assert.equal(deleted.status, 200, JSON.stringify(deleted.body));
        assert.deepEqual({ kind: deleted.body.litterbox.kind, label: deleted.body.litterbox.label }, { kind: 'character', label: 'Nova' });
        assert.deepEqual(p.present(), []);
        assert.equal(getEntityLastChat(p.directories.root, AVATAR), undefined);

        const [item] = p.items();
        assert.equal(item.manifest.state, 'committed');
        assert.deepEqual(item.manifest.files.map(file => file.role).sort(),
            ['card', 'chat', 'chat', 'leftover', 'memory-archive', 'memory-guard', 'scratchpad-selection', 'scratchpad-sessions', 'story-sidecar']);
        assert.deepEqual(item.manifest.counts, { chats: 2 });
        assert.deepEqual(item.manifest.mewmory.stories.map(story => story.locator.chat), ['Second']);
        assert.ok(item.manifest.mewmory.stories[0].storyId);
        assert.deepEqual(item.manifest.linked, {
            tags: ['tag-1'], accountStorage: { [`AlertWI_${AVATAR}`]: '1', assistant: AVATAR, neconyanAssistantVariant: 'miso' },
            entryExclusions: [{ book: 'Lore', uid: 1, title: 'A' }], galleryFolder: 'nova-pics', regexAllowed: true,
        });

        const restored = await p.post('/litterbox/restore', { id: item.id });
        assert.equal(restored.status, 200, JSON.stringify(restored.body));
        assert.deepEqual(restored.body.report, []);
        assert.deepEqual(restored.body.linked.tags, ['tag-1']);
        await assertBack(p);
        assert.equal(Math.round(fs.statSync(p.files.second).mtimeMs), 1_700_000_000_000);
        assert.ok((await p.post('/characters/all', {})).body.some(character => character.avatar === AVATAR));

        // The kept copy goes once the page has written the links.
        assert.equal(p.items().length, 1);
        assert.equal((await p.post('/litterbox/restore/done', { id: item.id })).status, 200);
        assert.equal(p.items().length, 0);
        assert.equal((await p.remove()).status, 200, 'and it can be deleted again');
        assert.deepEqual(p.present(), []);
    });
}

test('a character dated by its file comes back, fractions of a millisecond or not', async t => {
    const p = await prepared(t);
    removeEntityDateAdded(p.directories.root, 'characters', AVATAR);
    ensureEntityDateAdded(p.directories.root, 'characters', AVATAR, 1234.567, 1234.567);
    await p.remove();
    const { status, body } = await p.post('/litterbox/restore', { id: p.items()[0].id });
    assert.equal(status, 200, JSON.stringify(body));
    assert.ok(fs.existsSync(path.join(p.directories.characters, AVATAR)));
});

test('without its chats only the card and its Scratchpad sessions move', async t => {
    const p = await prepared(t, 'keep-chats');
    assert.equal((await p.remove({ delete_chats: false })).status, 200);
    assert.deepEqual(p.present(), ['source', 'second', 'notes', 'archive', 'guard', 'sidecar']);
    const [item] = p.items();
    assert.deepEqual(item.manifest.files.map(file => file.role), ['card', 'scratchpad-sessions', 'scratchpad-selection']);
    assert.equal((await p.post('/litterbox/restore', { id: item.id })).status, 200);
    await assertBack(p);
});

const toldTimeMachine = directories => readLitterboxState(directories).purgedTargets.map(line => `${line.kind} ${line.target}`);

test('for good, and with the Litterbox switched off, nothing is kept', async t => {
    const p = await prepared(t, 'for-good');
    assert.equal((await p.remove({ disposal: 'sideways' })).status, 400);
    assert.deepEqual(p.present(), ALL);
    const deleted = await p.remove({ disposal: 'for-good' });
    assert.deepEqual([deleted.status, deleted.body], [200, null]);
    assert.deepEqual(p.present(), []);
    assert.deepEqual(p.items(), []);
    assert.deepEqual(toldTimeMachine(p.directories), ['character Nova.png']);

    const off = await prepared(t, 'off', { enabled: false });
    assert.deepEqual((await off.remove()).body, null);
    assert.deepEqual(off.present(), []);
    assert.deepEqual(off.items(), []);
    assert.deepEqual(toldTimeMachine(off.directories), ['character Nova.png']);
});

test('a chat saved while the copy is made stops the delete', async t => {
    const p = await prepared(t, 'changed');
    const original = fs.promises.copyFile;
    const mock = t.mock.method(fs.promises, 'copyFile', async (source, ...rest) => {
        await original(source, ...rest);
        if (source === p.files.second) fs.appendFileSync(source, `\n${JSON.stringify({ name: 'User', is_user: true, mes: 'Just now' })}`);
    });
    const refused = await p.remove();
    mock.mock.restore();
    assert.deepEqual([refused.status, refused.body.code], [409, 'LITTERBOX_SOURCE_CHANGED']);
    assert.deepEqual(p.present(), ALL);
    assert.equal(p.items().length, 0);

    // A chat that did not exist yet when the copy was made counts as well.
    const late = path.join(p.folder, 'Late.jsonl');
    const again = t.mock.method(fs.promises, 'copyFile', async (source, ...rest) => {
        await original(source, ...rest);
        if (source === p.files.card) fs.writeFileSync(late, fs.readFileSync(p.files.source));
    });
    assert.equal((await p.remove()).body.code, 'LITTERBOX_SOURCE_CHANGED');
    again.mock.restore();
    assert.equal(fs.existsSync(late), true);
    assert.deepEqual(p.present(), ALL);
});

test('no room for a copy deletes nothing', async t => {
    const p = await prepared(t, 'full');
    const mock = t.mock.method(fs, 'statfsSync', () => ({ bavail: 0, bsize: 4096 }));
    const refused = await p.remove();
    mock.mock.restore();
    assert.deepEqual([refused.status, refused.body.code], [507, 'LITTERBOX_NO_ROOM']);
    assert.deepEqual(p.present(), ALL);
    assert.equal(p.items().length, 0);
});

test('a delete that fails part of the way ends whole, on one side or the other', async t => {
    for (const [name, tracked, method, file] of [
        ['journal-card', true, 'unlinkSync', 'card'], ['journal-chat', true, 'unlinkSync', 'second'],
        ['plain-card', false, 'unlinkSync', 'card'], ['plain-memory', false, 'rmSync', 'archive'],
    ]) {
        await t.test(name, async t => {
            const p = await prepared(t, `fail-${name}`, { tracked });
            const failure = failOnce(t, method, filename => path.resolve(filename) === path.resolve(p.files[file]));
            const answer = await p.remove();
            const hit = failure.hit();
            failure.restore();
            assert.ok(hit, 'the failure was reached');
            assert.notEqual(answer.status, 200);
            assert.equal((await p.post('/litterbox/list', {})).status, 200);
            const [item] = p.items();
            if (item) {
                assert.equal(item.manifest.state, 'committed');
                assert.deepEqual(p.present(), []);
                assert.equal((await p.post('/litterbox/restore', { id: item.id })).status, 200);
            }
            await assertBack(p);
        });
    }
});

test('a delete cut off by a crash is settled at the next start', async t => {
    const p = await prepared(t, 'crash-delete', { tracked: false });
    // The server stops between removing the chats and removing the card.
    const item = await captureCharacter({ base: p.base, avatar: AVATAR, deleteChats: true });
    releaseItem(item);
    fs.rmSync(p.folder, { recursive: true });
    recoverLitterbox(p.base);
    assert.equal(p.items().length, 0);
    await assertBack(p);
    assert.deepEqual(fs.readFileSync(p.files.second), p.kept.second);

    // And here after the card, with the memory still in place.
    const later = await captureCharacter({ base: p.base, avatar: AVATAR, deleteChats: false });
    releaseItem(later);
    fs.rmSync(p.files.card);
    recoverLitterbox(p.base);
    assert.equal(p.items()[0].manifest.state, 'committed');
    assert.deepEqual(p.present(), ['source', 'second', 'notes', 'archive', 'guard', 'sidecar']);
});

test('a restore cut off after any step ends the same', async t => {
    // card, two chats, memory, Meownuscript file, stray file, Scratchpad sessions and selection, last chat
    for (let stop = 1; stop <= 9; stop++) {
        await t.test(`after step ${stop}`, async t => {
            const p = await prepared(t, `crash-restore-${stop}`);
            await p.remove();
            const { id } = p.items()[0];
            const manifest = path.join(litterboxRoot(p.directories), 'items', id, 'manifest.json');
            const original = fs.renameSync;
            let stopped = false;
            // The step has happened, but the server stops before it is ticked off.
            const mock = t.mock.method(fs, 'renameSync', function (from, to) {
                if (path.resolve(String(to)) === manifest) {
                    stopped ||= (JSON.parse(fs.readFileSync(from, 'utf8')).restore?.steps ?? []).filter(step => step.done).length >= stop;
                    if (stopped) throw new Error('stopped here');
                }
                return original.call(this, from, to);
            });
            const cut = await p.post('/litterbox/restore', { id });
            assert.equal(cut.status, 500, JSON.stringify(cut.body));
            mock.mock.restore();
            recoverLitterbox(p.base);
            await assertBack(p);
            const { body } = await p.post('/litterbox/list', {});
            assert.equal(body.items.length, 0);
            assert.deepEqual(body.restored.map(answer => [answer.id, answer.linked.tags, answer.report]), [[id, ['tag-1'], []]]);
        });
    }
});

test('another character with the same file name blocks the restore, and its chats can still come back', async t => {
    const p = await prepared(t, 'taken');
    await p.remove();
    const [item] = p.items();
    withRoleplayAccount(p.base, null, lease => commitRoleplayLifecycleLocked(lease, { action: 'test-create', intent: { avatar: AVATAR },
        steps: [{ op: 'create', kind: 'character', locator: { avatar: AVATAR }, bytes: cardFor('Nova', 'A different one') }] }));
    const newer = fs.readFileSync(p.files.card);
    const { paths, ...account } = readRoleplayAccount(p.f.scope);
    commitSingleChatWrite(p.f.scope, { operationKey: 'new-chat', mode: 'create', sourceKind: 'storage', destination: p.secondLocator,
        expectedVacancy: paths[roleplayPathKey(account, 'chat', p.secondLocator)].generation, backup: { deferBackup: true },
        records: [p.f.records[0], { name: 'User', is_user: true, mes: 'New life' }] }, roleplayNativeHost);

    const refused = await p.post('/litterbox/restore', { id: item.id });
    assert.deepEqual([refused.status, refused.body.code], [409, 'LITTERBOX_NAME_TAKEN']);
    assert.equal(p.items()[0].manifest.state, 'committed');

    const answer = await p.post('/litterbox/restore', { id: item.id, options: { chatsOnly: true } });
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
    assert.equal(answer.body.partial, true);
    assert.deepEqual(answer.body.linked, {});
    assert.deepEqual(answer.body.report, [{ code: 'chat-renamed', from: 'Second', to: 'Second (restored)' }]);
    assert.deepEqual(fs.readFileSync(p.files.card), newer);
    assert.deepEqual(messages(await p.openChat('Second')), ['New life']);
    assert.deepEqual(messages(await p.openChat('Second (restored)')), ['Another day']);
    assert.deepEqual(messages(await p.openChat('Source')), p.sourceMessages);
    const refiled = chatMemoryFiles(p.directories, { ...p.secondLocator, chat: 'Second (restored)' });
    assert.equal(JSON.parse(fs.readFileSync(refiled.archive, 'utf8')).locator.chat, 'Second (restored)');

    // The old card is still there to restore once the name is free.
    const [rest] = p.items();
    assert.equal(rest.manifest.state, 'committed');
    assert.deepEqual(rest.manifest.files.map(file => file.role).sort(), ['card', 'leftover', 'scratchpad-selection', 'scratchpad-sessions']);
    assert.deepEqual(rest.manifest.linked.tags, ['tag-1']);
    assert.equal((await p.remove({ disposal: 'for-good', delete_chats: false })).status, 200);
    assert.equal((await p.post('/litterbox/restore', { id: rest.id })).status, 200);
    assert.deepEqual(fs.readFileSync(p.files.card), p.kept.card);
});

test('newer Scratchpad sessions stay, and the answer says so', async t => {
    const p = await prepared(t, 'scratchpad');
    await p.remove();
    p.writeSessions('Newer');
    const newer = fs.readFileSync(p.files.sessions);
    const { body } = await p.post('/litterbox/restore', { id: p.items()[0].id });
    assert.deepEqual(body.report, [{ code: 'scratchpad-newer', name: 'Nova' }]);
    assert.deepEqual(fs.readFileSync(p.files.sessions), newer);
});

test('a damaged copy of one chat does not hold back the rest', async t => {
    const p = await prepared(t, 'damaged');
    await p.remove();
    const [item] = p.items();
    const copy = path.join(item.directory, 'payload', path.relative(p.directories.root, p.files.source));
    fs.writeFileSync(copy, 'not the chat');
    const { status, body } = await p.post('/litterbox/restore', { id: item.id });
    assert.equal(status, 200, JSON.stringify(body));
    assert.deepEqual(body.report, [{ code: 'file-damaged', role: 'chat', name: 'Source' }]);
    assert.deepEqual(p.present(), ALL.filter(name => name !== 'source'));
});

test('files the store cannot read go back as they were', async t => {
    const p = await prepared(t, 'unreadable', { tracked: false });
    fs.writeFileSync(p.files.card, 'not a card');
    fs.writeFileSync(p.files.second, 'not a chat');
    assert.equal((await p.remove()).status, 200);
    const [item] = p.items();
    assert.equal(item.manifest.label, 'Nova');
    const { status, body } = await p.post('/litterbox/restore', { id: item.id });
    assert.equal(status, 200, JSON.stringify(body));
    assert.equal(fs.readFileSync(p.files.card, 'utf8'), 'not a card');
    assert.equal(fs.readFileSync(p.files.second, 'utf8'), 'not a chat');
});

test('what other stories learnt from a character stays until the character is deleted for good', async t => {
    const p = await prepared(t, 'purge');
    // A group story that has read this character's card.
    const locator = { group: true, chat: 'Party', avatar: null };
    const files = chatMemoryFiles(p.directories, locator);
    const id = 'character:' + hash(AVATAR).slice(0, 32);
    const state = syncSources(newState(locator), [{ name: 'User', is_user: true, mes: 'Hello all' }],
        [{ id, type: 'character', entityId: id, name: 'Nova', text: 'Nova likes tea', meta: { avatar: AVATAR } }]);
    state.revision = 1;
    fs.writeFileSync(files.archive, JSON.stringify(state));
    fs.writeFileSync(files.guard, JSON.stringify(buildMemoryRecoveryGuard(state)));
    fs.mkdirSync(p.directories.groupChats, { recursive: true });
    fs.writeFileSync(path.join(p.directories.groupChats, 'Party.jsonl'), p.kept.second);
    const { storyId } = JSON.parse(p.kept.archive);
    updateSharedMemories(p.directories, entries => [...entries, { id: 'shared-1', storyId, text: 'Nova likes tea' }]);
    const learnt = () => fs.readFileSync(files.archive, 'utf8').includes('Nova likes tea');
    assert.ok(learnt());

    await p.remove();
    assert.ok(learnt());
    assert.equal(readSharedMemories(p.directories).length, 1);
    const [first] = p.items();
    await p.post('/litterbox/restore', { id: first.id });
    await p.post('/litterbox/restore/done', { id: first.id });
    await p.remove();
    const [second] = p.items();

    assert.equal((await p.post('/litterbox/delete', { id: second.id })).status, 200);
    assert.equal(p.items().length, 0);
    assert.equal(fs.existsSync(second.directory), false);
    assert.equal(learnt(), false);
});

test('Scratchpad sessions kept with one chat follow it to its restored copy', async t => {
    const p = await prepared(t, 'sessions');
    const fileFor = instanceId => scratchpad.scratchpadFile(p.directories.root, { kind: 'roleplay', key: `roleplay:${instanceId}` });
    const before = readRoleplayChat(p.f.scope, p.sourceLocator).instanceId;
    withRoleplayAccount(p.base, null, lease => {
        const bucket = scratchpad.readChatBucketLocked(lease, { kind: 'roleplay', key: `roleplay:${before}` });
        scratchpad.createSession(bucket, { name: 'About this chat' });
        scratchpad.writeChatBucketLocked(lease, bucket);
    });
    assert.ok(fs.existsSync(fileFor(before)));
    await p.remove();
    await p.post('/litterbox/restore', { id: p.items()[0].id });
    const after = readRoleplayChat(p.f.scope, p.sourceLocator).instanceId;
    assert.notEqual(after, before);
    assert.equal(fs.existsSync(fileFor(before)), false);
    const found = withRoleplayAccount(p.base, null, lease => scratchpad.readChatBucketLocked(lease, { kind: 'roleplay', key: `roleplay:${after}` }));
    assert.deepEqual(found.sessions.map(session => session.name), ['About this chat']);
});

test('a hard-linked card moves as a plain copy', async t => {
    const p = await prepared(t, 'linked', { tracked: false });
    const elsewhere = path.join(p.directories.root, 'elsewhere.png');
    fs.linkSync(p.files.card, elsewhere);
    assert.equal((await p.remove()).status, 200);
    assert.deepEqual(fs.readFileSync(elsewhere), p.kept.card);
    assert.equal((await p.post('/litterbox/restore', { id: p.items()[0].id })).status, 200);
    assert.equal(fs.statSync(p.files.card).nlink, 1);
    await assertBack(p);
});

test('a character whose file name Mewmory refuses, such as one with a pipe, still moves and comes back', async t => {
    const p = await prepared(t, 'pipe');
    const avatar = 'Alice | Test.png';
    const card = path.join(p.directories.characters, avatar);
    const chat = path.join(p.directories.chats, 'Alice | Test', 'First.jsonl');
    fs.writeFileSync(card, cardFor('Alice'));
    fs.mkdirSync(path.dirname(chat), { recursive: true });
    fs.writeFileSync(chat, [{ chat_metadata: {} }, { name: 'User', is_user: true, mes: 'Hello there' }].map(row => JSON.stringify(row)).join('\n'));
    // A restored chat carries the account store's own mark in its first line, so the messages are compared.
    const messages = () => fs.readFileSync(chat, 'utf8').trim().split('\n').slice(1).map(row => JSON.parse(row));
    const before = { card: fs.readFileSync(card), messages: messages() };

    const single = await p.post('/chats/delete', { avatar_url: avatar, chatfile: 'First.jsonl' });
    assert.equal(single.status, 200, JSON.stringify(single.body));
    assert.equal(fs.existsSync(chat), false);
    const chatBack = await p.post('/litterbox/restore', { id: single.body.litterbox.id });
    assert.equal(chatBack.status, 200, JSON.stringify(chatBack.body));
    assert.deepEqual(messages(), before.messages);

    const added = ensureEntityDateAdded(p.directories.root, 'characters', avatar, 1_700_000_000_000);
    const deleted = await p.post('/characters/delete', { avatar_url: avatar, delete_chats: true });
    assert.equal(deleted.status, 200, JSON.stringify(deleted.body));
    assert.deepEqual([fs.existsSync(card), fs.existsSync(chat)], [false, false]);
    const [item] = p.items();
    assert.deepEqual(item.manifest.files.map(file => file.role).sort(), ['card', 'chat']);

    const restored = await p.post('/litterbox/restore', { id: item.id });
    assert.equal(restored.status, 200, JSON.stringify(restored.body));
    assert.deepEqual(restored.body.report, []);
    assert.deepEqual(fs.readFileSync(card), before.card);
    assert.equal(ensureEntityDateAdded(p.directories.root, 'characters', avatar, 1), added);
    assert.deepEqual(messages(), before.messages);
});

test('another device that still has the deleted character open cannot overwrite what was kept', async t => {
    const p = await prepared(t, 'late-save');
    const open = await p.openChat('Source');
    // What a page that has this chat open sends with every save.
    const { instanceId, revision, rawHash } = readRoleplayChat(p.f.scope, p.sourceLocator);
    const source = { instanceId, revision, rawHash };
    const { accountId, dataEpoch } = readRoleplayAccount(p.f.scope);
    const account = { accountId, dataEpoch };
    assert.equal((await p.remove()).status, 200);
    const [item] = p.items();
    const keptFiles = () => item.manifest.files.map(file => fs.readFileSync(path.join(item.directory, 'payload', file.path)).toString('base64'));
    const before = keptFiles();

    const late = [...open, { name: 'User', is_user: true, mes: 'Typed on the other device' }];
    const lateSave = (operationKey, extra = {}) => p.post('/chats/save', {
        avatar_url: AVATAR, ch_name: 'Nova', file_name: 'Source', chat: late, roleplay: { account, operationKey, source }, ...extra });
    const answers = {
        save: await lateSave('late-1'),
        force: await lateSave('late-2', { force: true }),
        edit: await p.post('/characters/edit-attribute', { avatar_url: AVATAR, ch_name: 'Nova', field: 'description', value: 'Late' }),
        merge: await p.post('/characters/merge-attributes', { avatar: AVATAR, data: { creator_notes: 'Late' } }),
    };
    // The chat folder is gone, so a save stops before it writes. A permanent delete gives the same answer.
    assert.deepEqual([answers.save, answers.force].map(answer => answer.body.code), ['ROLEPLAY_IO_ERROR', 'ROLEPLAY_IO_ERROR'], JSON.stringify(answers));
    for (const [name, answer] of Object.entries(answers)) assert.ok(answer.status >= 400, `${name}: ${answer.status} ${JSON.stringify(answer.body)}`);
    assert.deepEqual(p.present(), [], 'nothing came back by itself');
    assert.deepEqual(keptFiles(), before);

    assert.equal((await p.post('/litterbox/restore', { id: item.id })).status, 200);
    await assertBack(p);
    for (const [key, extra] of [['late-3', {}], ['late-4', { force: true }]]) {
        const answer = await lateSave(key, extra);
        assert.equal(answer.status, 400, `${key}: ${JSON.stringify(answer.body)}`);
        assert.equal(answer.body.code, 'ROLEPLAY_SOURCE_CHANGED', `${key}: the restored chat is not the one that page has open`);
    }
    await assertBack(p);
});

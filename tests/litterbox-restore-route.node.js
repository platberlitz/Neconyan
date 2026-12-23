import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import express from 'express';
import { fixture, png } from './roleplay-transactions-fixture.js';
import { captureRoleplaySource, readRoleplayChat, readRoleplayEntity, ROLEPLAY_METADATA_KEY } from '../src/generation/roleplay-source.js';
import { router as characterRouter } from '../src/endpoints/characters.js';
import { router as groupRouter } from '../src/endpoints/groups.js';
import { roleplayNativeHost, router as chatRouter } from '../src/endpoints/chats.js';
import { write as writeCard } from '../src/character-card-parser.js';
import { parseChatJsonl } from '../src/chat-recovery.js';
import { readRoleplayAccount, roleplayHash, roleplayLease, roleplayPathKey, withRoleplayAccountLock } from '../src/roleplay-store.js';
import { commitRoleplayLifecycleLocked, commitSingleChatWrite, commitSingleChatWriteLocked, forgetRoleplayReceiptLocked } from '../src/roleplay-lifecycle.js';

const fields = { name: 'Nova', description: 'Original', personality: '', scenario: '', first_mes: '', mes_example: '' };
const card = { ...fields, spec: 'chara_card_v2', spec_version: '2.0', data: { ...fields, creator_notes: '', system_prompt: '',
    post_history_instructions: '', alternate_greetings: [], tags: [], creator: '', character_version: '', extensions: {} } };

async function server(t, f) {
    const directories = { ...f.scope.directories, thumbnailsAvatar: path.join(f.root, 'thumbs'), thumbnailsAvatarMobile: path.join(f.root, 'thumbs-mobile') };
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { req.user = { profile: { handle: f.scope.owner }, directories }; next(); });
    app.use('/api/characters', characterRouter);
    app.use('/api/groups', groupRouter);
    app.use('/api/chats', chatRouter);
    const listening = await new Promise(resolve => { const value = app.listen(0, '127.0.0.1', () => resolve(value)); });
    t.after(() => new Promise(resolve => { listening.closeAllConnections(); listening.close(resolve); }));
    return async (route, body) => {
        const response = await fetch(`http://127.0.0.1:${listening.address().port}/api${route}`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
        const text = await response.text();
        let json = null;
        try { json = JSON.parse(text); } catch { /* status-only responses */ }
        return { status: response.status, body: json };
    };
}

const slot = (f, kind, locator) => {
    const state = readRoleplayAccount(f.scope);
    return state.paths[roleplayPathKey(state, kind, locator)];
};

function restoredRecords(bytes) {
    const { status, records } = parseChatJsonl(bytes);
    assert.equal(status, 'ok');
    delete records[0].chat_metadata[ROLEPLAY_METADATA_KEY];
    delete records[0].chat_metadata.integrity;
    return records;
}

function restoreChat(f, locator, bytes, operationKey) {
    const input = { operationKey, mode: 'create', sourceKind: 'storage', destination: locator,
        expectedVacancy: slot(f, 'chat', locator)?.generation ?? 0, records: restoredRecords(bytes),
        force: true, allowShrink: true, backup: { deferBackup: true } };
    return { input, result: commitSingleChatWrite(f.scope, input, roleplayNativeHost) };
}

const messages = rows => rows.slice(1).map(row => row.mes);

test('a deleted character and its chats come back through the store and stay usable', async t => {
    const f = fixture(t, false, 'litterbox-route-character');
    const avatar = path.join(f.scope.directories.characters, 'Nova.png');
    fs.writeFileSync(avatar, writeCard(png, JSON.stringify(card)));
    const second = { ...f.locator, chat: 'Second' };
    const secondFile = path.join(path.dirname(f.filename), 'Second.jsonl');
    fs.writeFileSync(secondFile, [f.records[0], { name: 'User', is_user: true, mes: 'Another day' }].map(row => JSON.stringify(row)).join('\n'));
    const post = await server(t, f);

    // One chat has been saved through the store, so it carries the store's own marker; the other has only been read.
    commitSingleChatWrite(f.scope, f.input(), roleplayNativeHost);
    const before = { character: readRoleplayEntity(f.scope, 'character', 'Nova.png'), source: readRoleplayChat(f.scope, f.locator), second: readRoleplayChat(f.scope, second) };
    const kept = { avatar: fs.readFileSync(avatar), source: fs.readFileSync(f.filename), second: fs.readFileSync(secondFile) };
    assert.equal((await post('/characters/delete', { avatar_url: 'Nova.png', delete_chats: true })).status, 200);
    assert.equal(slot(f, 'character', { avatar: 'Nova.png' }).instanceId, null);
    assert.equal(slot(f, 'chat', f.locator).instanceId, null);

    withRoleplayAccountLock(f.scope, lease => commitRoleplayLifecycleLocked(lease, { action: 'litterbox-restore', intent: { avatar: 'Nova.png' },
        steps: [{ op: 'create', kind: 'character', locator: { avatar: 'Nova.png' }, bytes: kept.avatar }],
        auxiliary: [{ task: 'date-added-create', entity: 'characters', id: 'Nova.png', time: 1234 }] }));
    const first = restoreChat(f, f.locator, kept.source, 'litterbox:test:restore:1');
    assert.deepEqual(commitSingleChatWrite(f.scope, first.input, roleplayNativeHost), first.result, 'a repeated step is the same action');
    restoreChat(f, second, kept.second, 'litterbox:test:restore:2');
    withRoleplayAccountLock(f.scope, lease => {
        const { state } = roleplayLease(lease);
        for (const key of ['litterbox:test:restore:1', 'litterbox:test:restore:2']) {
            const receipt = roleplayHash([state.accountId, 'chat-write', key]);
            assert.ok(state.submissions[receipt]);
            forgetRoleplayReceiptLocked(lease, 'chat-write', key);
            assert.equal(state.submissions[receipt], undefined);
        }
    });

    assert.deepEqual(fs.readFileSync(avatar), kept.avatar);
    const character = readRoleplayEntity(f.scope, 'character', 'Nova.png');
    assert.deepEqual(character.data, before.character.data);
    assert.notEqual(character.instanceId, before.character.instanceId);
    assert.deepEqual(messages(readRoleplayChat(f.scope, f.locator).records), messages(before.source.records));
    assert.deepEqual(messages(readRoleplayChat(f.scope, second).records), messages(before.second.records));

    const opened = await post('/chats/get', { avatar_url: 'Nova.png', ch_name: 'Nova', file_name: 'Source' });
    assert.equal(opened.status, 200, JSON.stringify(opened.body));
    assert.deepEqual(messages(opened.body), messages(before.source.records));
    const listed = await post('/characters/chats', { avatar_url: 'Nova.png', simple: true });
    assert.deepEqual(Object.values(listed.body).map(row => path.parse(row.file_name).name).sort(), ['Second', 'Source']);

    // The restored chat takes an ordinary save and can be deleted again.
    const source = captureRoleplaySource(f.scope, { locator: f.locator });
    const current = readRoleplayChat(f.scope, f.locator).records;
    const saved = commitSingleChatWrite(f.scope, { operationKey: 'after-restore', mode: 'update', source, backup: { deferBackup: true },
        records: [...current, { name: 'Nova', is_user: false, mes: 'Back again' }] }, roleplayNativeHost);
    assert.ok(saved);
    assert.equal(messages(readRoleplayChat(f.scope, f.locator).records).at(-1), 'Back again');
    assert.equal((await post('/characters/edit-attribute', { avatar_url: 'Nova.png', ch_name: 'Nova', field: 'description', value: 'Edited' })).status, 200);
    assert.equal((await post('/characters/delete', { avatar_url: 'Nova.png', delete_chats: true })).status, 200);
    assert.equal(fs.existsSync(f.filename), false);
    assert.equal(readRoleplayAccount(f.scope).pending, null);
});

test('a deleted group and its chat come back through the store and stay usable', async t => {
    const f = fixture(t, true, 'litterbox-route-group');
    const groupFile = path.join(f.scope.directories.groups, 'group.json');
    const post = await server(t, f);
    commitSingleChatWrite(f.scope, f.input(), roleplayNativeHost);
    const before = readRoleplayChat(f.scope, f.locator);
    const kept = { group: fs.readFileSync(groupFile), chat: fs.readFileSync(f.filename) };
    const deleted = await post('/groups/delete', { id: 'group' });
    assert.equal(deleted.status, 200, JSON.stringify(deleted.body));
    assert.equal(fs.existsSync(f.filename), false);

    withRoleplayAccountLock(f.scope, lease => {
        commitRoleplayLifecycleLocked(lease, { action: 'litterbox-restore', intent: { groupId: 'group' },
            steps: [{ op: 'create', kind: 'group', locator: { groupId: 'group' }, bytes: kept.group }],
            auxiliary: [{ task: 'date-added-create', entity: 'groups', id: 'group.json', time: 1234 }] });
        const { state } = roleplayLease(lease);
        commitSingleChatWriteLocked(lease, { operationKey: 'litterbox:group:restore:1', mode: 'create', sourceKind: 'storage', destination: f.locator,
            expectedVacancy: state.paths[roleplayPathKey(state, 'chat', f.locator)].generation, records: restoredRecords(kept.chat),
            force: true, allowShrink: true, backup: { deferBackup: true } }, roleplayNativeHost);
        forgetRoleplayReceiptLocked(lease, 'chat-write', 'litterbox:group:restore:1');
    });

    assert.deepEqual(messages(readRoleplayChat(f.scope, f.locator).records), messages(before.records));
    const opened = await post('/chats/group/get', { id: 'Source' });
    assert.equal(opened.status, 200, JSON.stringify(opened.body));
    assert.deepEqual(messages(opened.body), messages(before.records));
    // Capturing with its group proves the store accepts the pair for the next reply.
    const source = captureRoleplaySource(f.scope, { locator: f.locator, groupId: 'group' });
    commitSingleChatWrite(f.scope, { operationKey: 'after-restore', mode: 'update', source, groupId: 'group', backup: { deferBackup: true },
        records: [...readRoleplayChat(f.scope, f.locator).records, { name: 'Nova', is_user: false, mes: 'Back again' }] }, roleplayNativeHost);
    assert.equal(messages(readRoleplayChat(f.scope, f.locator).records).at(-1), 'Back again');
    assert.equal(readRoleplayAccount(f.scope).pending, null);
});

test('a chat file copied back without the store is refused', async t => {
    const f = fixture(t, false, 'litterbox-route-copy');
    const post = await server(t, f);
    commitSingleChatWrite(f.scope, f.input(), roleplayNativeHost);
    const kept = fs.readFileSync(f.filename);
    assert.equal((await post('/chats/delete', { avatar_url: 'Nova.png', chatfile: 'Source.jsonl' })).status, 200);
    assert.equal(slot(f, 'chat', f.locator).instanceId, null);
    fs.mkdirSync(path.dirname(f.filename), { recursive: true });
    fs.writeFileSync(f.filename, kept);
    assert.throws(() => readRoleplayChat(f.scope, f.locator), error => /^ROLEPLAY_/.test(error.code));
});

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import express from 'express';
import { fixture } from './roleplay-transactions-fixture.js';
import { readRoleplayChat, readRoleplayEntity } from '../src/generation/roleplay-source.js';
import { router as groupRouter } from '../src/endpoints/groups.js';
import { readRoleplayAccount, roleplayPathKey, withRoleplayAccountLock } from '../src/roleplay-store.js';
import * as scratchpad from '../src/scratchpad/store.js';

async function groupServer(t, f) {
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { req.user = { profile: { handle: f.scope.owner }, directories: f.scope.directories }; next(); });
    app.use('/api/groups', groupRouter);
    const server = await new Promise(resolve => { const listening = app.listen(0, '127.0.0.1', () => resolve(listening)); });
    t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
    const base = `http://127.0.0.1:${server.address().port}/api/groups`;
    return async (route, body) => {
        const response = await fetch(base + route, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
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

test('a group create is recorded and a replay returns the same group', async t => {
    const f = fixture(t, true, 'group-create');
    const post = await groupServer(t, f);
    const body = { name: 'Crew', members: ['Nova.png'], chats: [], chat_id: '', roleplay: { operationKey: 'create-1' } };
    const first = await post('/create', body);
    assert.equal(first.status, 200, JSON.stringify(first.body));
    const id = first.body.id;
    const file = path.join(f.scope.directories.groups, `${id}.json`);
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).name, 'Crew');
    assert.equal(first.body.__roleplay.source.revision, 1);
    assert.equal(readRoleplayEntity(f.scope, 'group', id).instanceId, first.body.__roleplay.source.instanceId);
    const replay = await post('/create', body);
    assert.equal(replay.status, 200);
    assert.equal(replay.body.id, id);
    assert.equal(fs.readdirSync(f.scope.directories.groups).filter(name => name !== 'group.json').length, 1);
    const conflict = await post('/create', { ...body, name: 'Different' });
    assert.equal(conflict.body.code, 'ROLEPLAY_INTENT_CONFLICT');
});

test('a group create keeps muted sprites, member models and the saved reply order', async t => {
    const f = fixture(t, true, 'group-create-settings');
    const post = await groupServer(t, f);
    const saved = async (key, body) => {
        const result = await post('/create', { name: 'Crew', members: ['Nova.png', 'Other.png'], chats: [], chat_id: '',
            roleplay: { operationKey: key }, ...body });
        assert.equal(result.status, 200, JSON.stringify(result.body));
        return JSON.parse(fs.readFileSync(path.join(f.scope.directories.groups, `${result.body.id}.json`), 'utf8'));
    };
    const group = await saved('create-settings', { hideMutedSprites: true, activation_strategy: 0,
        member_models: { 'Other.png': 'fixture-override', 'Stranger.png': 'leaked', 'Nova.png': 7 },
        member_profiles: { 'Other.png': 'member', 'Stranger.png': 'leaked', 'Nova.png': '' },
        member_talkativeness: { 'Other.png': 0.7, 'Nova.png': 1.5, 'Stranger.png': 0.2 } });
    assert.equal(group.hideMutedSprites, true);
    assert.deepEqual(group.member_models, { 'Other.png': 'fixture-override' });
    assert.deepEqual(group.member_profiles, { 'Other.png': 'member' }, 'only current members with a profile id are kept');
    assert.deepEqual(group.member_talkativeness, { 'Other.png': 0.7 }, 'only current members with a 0 to 1 chattiness are kept');
    assert.equal(group.list_rotate, false, 'list rotation stays off unless the page asks for it');
    assert.equal((await saved('create-rotate', { list_rotate: true })).list_rotate, true);
    assert.equal((await saved('create-rotate-text', { list_rotate: 'yes' })).list_rotate, false);
    assert.deepEqual([group.greeting, group.greeting_mode, group.scenario], ['', 'member', ''], 'a group opens as before unless told otherwise');
    const opening = await saved('create-opening', { greeting: 'The storm rolls in.', greeting_mode: 'group', scenario: 'A harbour tavern.' });
    assert.deepEqual([opening.greeting, opening.greeting_mode, opening.scenario], ['The storm rolls in.', 'group', 'A harbour tavern.']);
    const junk = await saved('create-opening-junk', { greeting: { text: 'x' }, greeting_mode: 'everyone', scenario: ['x'] });
    assert.deepEqual([junk.greeting, junk.greeting_mode, junk.scenario], ['', 'member', '']);
    assert.equal(group.activation_strategy, 0, 'an explicit Natural order stays Natural');
    const plain = await saved('create-defaults', {});
    assert.equal(plain.hideMutedSprites, false);
    assert.deepEqual(plain.member_models, {});
    assert.deepEqual(plain.member_profiles, {});
    assert.deepEqual(plain.member_talkativeness, {});
    assert.deepEqual((await saved('create-bad-chattiness', { member_talkativeness: ['Nova.png'] })).member_talkativeness, {});
    assert.equal(plain.activation_strategy, 4, 'a group saved without a reply order uses Scene Director');
});

test('a protected group delete retires the group and its tracked chats and replays by key', async t => {
    const f = fixture(t, true, 'group-delete');
    const post = await groupServer(t, f);
    const group = readRoleplayEntity(f.scope, 'group', 'group');
    const chat = readRoleplayChat(f.scope, f.locator);
    // An untracked chat listed by the group is discarded with it.
    const untracked = path.join(f.scope.directories.groupChats, 'New.jsonl');
    fs.writeFileSync(untracked, fs.readFileSync(f.filename));
    withRoleplayAccountLock(f.scope, lease => {
        const bucket = scratchpad.readBucketLocked(lease, { kind: 'roleplay', key: 'group:group:Source', scope: { kind: 'group', id: 'group' } });
        scratchpad.createSession(bucket, { name: 'Group planning' });
        scratchpad.writeBucketLocked(lease, bucket);
    });
    const shared = scratchpad.scratchpadFile(f.scope.directories.root, { kind: 'roleplay', key: 'shared:group:group' });
    const selection = scratchpad.scratchpadFile(f.scope.directories.root, { kind: 'roleplay', key: 'selection:group:group' });
    const body = { id: 'group', roleplay: { operationKey: 'drop-1' } };
    const first = await post('/delete', body);
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.equal(first.body.roleplay.result.action, 'group-delete');
    for (const file of [f.filename, untracked, path.join(f.scope.directories.groups, 'group.json')]) assert.equal(fs.existsSync(file), false, file);
    const state = readRoleplayAccount(f.scope);
    assert.equal(state.pending, null);
    assert.equal(state.resources[group.instanceId].status, 'deleted');
    assert.equal(state.resources[chat.instanceId].status, 'deleted');
    assert.equal(fs.existsSync(shared), false);
    assert.equal(fs.existsSync(selection), false);
    assert.deepEqual(slot(f, 'group', { groupId: 'group' }), { generation: 1, instanceId: null });
    const replay = await post('/delete', body);
    assert.equal(replay.status, 200);
    assert.deepEqual(replay.body.roleplay.result, first.body.roleplay.result);
});

test('a group delete refuses an out-of-band edit and keeps every file', async t => {
    const f = fixture(t, true, 'group-changed');
    const post = await groupServer(t, f);
    readRoleplayEntity(f.scope, 'group', 'group');
    readRoleplayChat(f.scope, f.locator);
    fs.appendFileSync(f.filename, '\n{"name":"Nova","mes":"outside"}');
    const result = await post('/delete', { id: 'group', roleplay: { operationKey: 'drop-2' } });
    assert.equal(result.body.code, 'ROLEPLAY_SOURCE_CHANGED');
    assert.equal(fs.existsSync(f.filename), true);
    assert.equal(fs.existsSync(path.join(f.scope.directories.groups, 'group.json')), true);
    assert.equal(readRoleplayAccount(f.scope).pending, null);
});

test('an untracked group still deletes through the legacy path', async t => {
    const f = fixture(t, true, 'group-legacy');
    const post = await groupServer(t, f);
    const result = await post('/delete', { id: 'group' });
    assert.equal(result.status, 200, JSON.stringify(result.body));
    assert.equal(fs.existsSync(path.join(f.scope.directories.groups, 'group.json')), false);
    assert.equal(fs.existsSync(f.filename), false);
});

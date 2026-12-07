import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import express from 'express';
import { fixture } from './roleplay-transactions-fixture.js';
import { readRoleplayChat, readRoleplayEntity } from '../src/generation/roleplay-source.js';
import { router as groupRouter } from '../src/endpoints/groups.js';
import {
    router as storyStudioRouter, deleteGroupStoryStudioSidecars, normalizeStoryStudioLocator, storyStudioSidecarPath,
} from '../src/endpoints/story-studio.js';

async function server(t, f) {
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { req.user = { profile: { handle: f.scope.owner }, directories: f.scope.directories }; next(); });
    app.use('/api/groups', groupRouter);
    app.use('/api/story-studio', storyStudioRouter);
    const listening = await new Promise(resolve => { const value = app.listen(0, '127.0.0.1', () => resolve(value)); });
    t.after(() => new Promise(resolve => { listening.closeAllConnections(); listening.close(resolve); }));
    const base = `http://127.0.0.1:${listening.address().port}/api`;
    return async (route, body) => {
        const response = await fetch(base + route, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Neconyan-Account': f.scope.owner }, body: JSON.stringify(body) });
        const text = await response.text();
        let json = null;
        try { json = JSON.parse(text); } catch { /* status-only responses */ }
        return { status: response.status, body: json };
    };
}

const sidecar = (f, locator) => storyStudioSidecarPath(f.scope.directories, normalizeStoryStudioLocator(locator));

/** Saves through the route with the identity the Story Mode client modules send. */
async function save(post, identity, id) {
    const read = await post('/story-studio/state/get', identity);
    const result = await post('/story-studio/state/save', { ...identity, expectedRevisions: read.body.state.revisions, patch: { archive: [{ id, text: 'Group passage' }] } });
    assert.equal(result.status, 200, JSON.stringify(result.body));
}

test('a client identity with a groupId saves under the group scope', async t => {
    const f = fixture(t, true, 'studio-group-identity');
    const post = await server(t, f);
    // archive.js sends a null avatar; librarian.js and character-chat.js send '' or the speaking member's avatar.
    for (const avatar of [null, '', 'Nova.png']) {
        await save(post, { chatId: 'Source', avatar, groupId: 'group' }, `from-${avatar}`);
    }
    const file = sidecar(f, { group: true, chat: 'Source' });
    assert.match(path.relative(f.scope.directories.root, file), /^story-studio[\\/]group[\\/]/);
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).archive[0].id, 'from-Nova.png');
    assert.equal(fs.existsSync(path.join(f.scope.directories.root, 'story-studio', 'character')), false, 'no character sidecar is written for a group chat');
    const read = await post('/story-studio/state/get', { chatId: 'Source', avatar: '', groupId: 'group' });
    assert.deepEqual(read.body.state.archive, [{ id: 'from-Nova.png', text: 'Group passage' }]);
    const solo = await post('/story-studio/state/get', { chatId: 'Source', avatar: 'Nova.png', groupId: '' });
    assert.deepEqual(solo.body.state.archive, [], 'an empty groupId is a character chat');
});

for (const tracked of [false, true]) {
    const label = tracked ? 'a protected' : 'an untracked';

    test(`${label} group delete removes the Story Studio sidecars of every chat it lists`, async t => {
        const f = fixture(t, true, `studio-group-delete-${label}`);
        const post = await server(t, f);
        // The fixture group lists Source (written) and New (listed only).
        fs.writeFileSync(path.join(f.scope.directories.groupChats, 'New.jsonl'), fs.readFileSync(f.filename));
        if (tracked) {
            readRoleplayEntity(f.scope, 'group', 'group');
            readRoleplayChat(f.scope, f.locator);
        }
        await save(post, { chatId: 'Source', avatar: null, groupId: 'group' }, 'source');
        await save(post, { chatId: 'New', avatar: '', groupId: 'group' }, 'new');
        await save(post, { chatId: 'Elsewhere', avatar: null, groupId: 'other' }, 'other-group');
        await save(post, { chatId: 'Source', avatar: 'Nova.png', groupId: null }, 'solo');
        const removed = [sidecar(f, { group: true, chat: 'Source' }), sidecar(f, { group: true, chat: 'New' })];
        const kept = [sidecar(f, { group: true, chat: 'Elsewhere' }), sidecar(f, { avatar: 'Nova.png', chat: 'Source' })];
        for (const file of [...removed, ...kept]) assert.equal(fs.existsSync(file), true, file);

        const result = await post('/groups/delete', { id: 'group', ...(tracked ? { roleplay: { operationKey: 'studio-drop' } } : {}) });
        assert.equal(result.status, 200, JSON.stringify(result.body));
        if (tracked) assert.equal(result.body.roleplay.result.action, 'group-delete');
        assert.equal(fs.existsSync(path.join(f.scope.directories.groups, 'group.json')), false);
        for (const file of removed) assert.equal(fs.existsSync(file), false, `removed ${file}`);
        for (const file of kept) assert.equal(fs.existsSync(file), true, `kept ${file}`);
    });
}

test('the group helper removes only existing sidecars and never throws', t => {
    const f = fixture(t, true, 'studio-group-helper');
    const file = sidecar(f, { group: true, chat: 'Source' });
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '{}');
    assert.equal(deleteGroupStoryStudioSidecars(f.scope.directories, ['Source', 'Missing', '']), 1);
    assert.equal(fs.existsSync(file), false);
    assert.equal(deleteGroupStoryStudioSidecars(f.scope.directories, null), 0);
    assert.equal(deleteGroupStoryStudioSidecars({}, ['Source']), 0);
});

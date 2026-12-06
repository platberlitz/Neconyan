import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import express from 'express';
import { fixture } from './roleplay-transactions-fixture.js';
import { readRoleplayChat } from '../src/generation/roleplay-source.js';
import { router as chatRouter } from '../src/endpoints/chats.js';
import {
    router as storyStudioRouter, deleteStoryStudioSidecar, renameStoryStudioSidecar, storyStudioSidecarPath, normalizeStoryStudioLocator,
    STORY_STUDIO_LIMITS,
} from '../src/endpoints/story-studio.js';

function userRoot(t) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neconyan-story-studio-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    return { root };
}

async function server(t, directories, { signedIn = true, handle = 'owner' } = {}) {
    const app = express();
    app.use(express.json({ limit: '4mb' }));
    if (signedIn) app.use((req, _res, next) => { req.user = { profile: { handle }, directories }; next(); });
    app.use('/api/story-studio', storyStudioRouter);
    app.use('/api/chats', chatRouter);
    const listening = await new Promise(resolve => { const value = app.listen(0, '127.0.0.1', () => resolve(value)); });
    t.after(() => new Promise(resolve => { listening.closeAllConnections(); listening.close(resolve); }));
    const base = `http://127.0.0.1:${listening.address().port}/api`;
    return async (route, body) => {
        const response = await fetch(base + route, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
        const text = await response.text();
        let json = null;
        try { json = JSON.parse(text); } catch { /* status-only responses */ }
        return { status: response.status, body: json };
    };
}

const solo = { scope: 'character', characterAvatar: 'Nova.png', chatId: 'Source' };
const sidecarFile = (directories, locator) => storyStudioSidecarPath(directories, normalizeStoryStudioLocator(locator));

test('get returns the default state without writing a file', async t => {
    const directories = userRoot(t);
    const post = await server(t, directories);
    const result = await post('/story-studio/state/get', solo);
    assert.equal(result.status, 200);
    assert.deepEqual(result.body, {
        ok: true,
        state: {
            version: 1, chatId: 'Source', updatedAt: 0, archive: [],
            librarian: {
                lastAnalyzedMesId: null, lastAnalyzedRev: null, rollingSummary: '',
                structuredState: { events: [], stateChanges: [], openThreads: [] },
                contradictions: [], suggestions: [], timelineEvents: [], activityLog: [],
            },
            characterChats: [],
        },
    });
    assert.equal(fs.existsSync(path.join(directories.root, 'story-studio')), false);
});

test('save merges only the provided slices and stores one hashed file per chat', async t => {
    const directories = userRoot(t);
    const post = await server(t, directories);
    const archive = [{ id: 'a', originalIndex: 1, text: 'Cut scene' }];
    let result = await post('/story-studio/state/save', { ...solo, patch: { archive } });
    assert.equal(result.status, 200);
    assert.deepEqual(result.body.state.archive, archive);
    assert.ok(result.body.state.updatedAt > 0);

    result = await post('/story-studio/state/save', { ...solo, patch: { librarian: { rollingSummary: 'So far', lastAnalyzedMesId: 4 } } });
    assert.deepEqual(result.body.state.archive, archive, 'an omitted slice keeps its saved value');
    assert.equal(result.body.state.librarian.rollingSummary, 'So far');
    assert.equal(result.body.state.librarian.lastAnalyzedMesId, 4);
    assert.deepEqual(result.body.state.librarian.structuredState, { events: [], stateChanges: [], openThreads: [] });

    const file = sidecarFile(directories, solo);
    assert.match(path.relative(directories.root, file), /^story-studio[\\/]character[\\/][0-9a-f]{64}\.story-studio\.json$/);
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), result.body.state);
    assert.deepEqual((await post('/story-studio/state/get', solo)).body.state, result.body.state);

    const other = await post('/story-studio/state/get', { ...solo, characterAvatar: 'Other.png' });
    assert.deepEqual(other.body.state.archive, [], 'the same chat name under another character is a separate sidecar');
});

test('save bounds every growing list', async t => {
    const directories = userRoot(t);
    const post = await server(t, directories);
    const many = (count, extra = {}) => Array.from({ length: count }, (_, index) => ({ index, ...extra }));
    const result = await post('/story-studio/state/save', {
        ...solo,
        patch: {
            archive: many(250),
            librarian: { contradictions: many(150), suggestions: many(150), timelineEvents: many(250), activityLog: many(50) },
            characterChats: many(25, { messages: many(100) }),
        },
    });
    assert.equal(result.status, 200);
    const { state } = result.body;
    assert.equal(state.archive.length, STORY_STUDIO_LIMITS.archive);
    assert.equal(state.archive.at(-1).index, 249, 'the newest entries are kept');
    assert.equal(state.librarian.contradictions.length, 100);
    assert.equal(state.librarian.suggestions.length, 100);
    assert.equal(state.librarian.timelineEvents.length, 200);
    assert.equal(state.librarian.activityLog.length, 30);
    assert.equal(state.characterChats.length, 20);
    assert.ok(state.characterChats.every(thread => thread.messages.length === 80));
});

test('save refuses a state larger than 2 MiB and leaves the saved file alone', async t => {
    const directories = userRoot(t);
    const post = await server(t, directories);
    await post('/story-studio/state/save', { ...solo, patch: { librarian: { rollingSummary: 'Kept' } } });
    const before = fs.readFileSync(sidecarFile(directories, solo), 'utf8');
    const result = await post('/story-studio/state/save', { ...solo, patch: { archive: [{ text: 'x'.repeat(2 * 1024 * 1024) }] } });
    assert.equal(result.status, 413);
    assert.equal(result.body.code, 'STORY_STUDIO_STATE_TOO_LARGE');
    assert.equal(fs.readFileSync(sidecarFile(directories, solo), 'utf8'), before);
});

test('clone copies a branch and trims it to maxMesId', async t => {
    const directories = userRoot(t);
    const post = await server(t, directories);
    await post('/story-studio/state/save', {
        ...solo,
        patch: {
            archive: [{ id: 'early', originalIndex: 2 }, { id: 'late', originalIndex: 9 }],
            librarian: {
                lastAnalyzedMesId: 12,
                contradictions: [{ id: 'c1', mesId: 3 }, { id: 'c2', mesId: 8 }],
                timelineEvents: [{ id: 't1', mesId: 5 }, { id: 't2', mesId: 11 }],
                suggestions: [{ id: 's1' }],
            },
            characterChats: [{ id: 'thread', cutoffMesId: 10, messages: [{ role: 'user', text: 'Hi' }] }],
        },
    });
    const result = await post('/story-studio/state/clone', { scope: 'character', characterAvatar: 'Nova.png', fromChatId: 'Source', toChatId: 'Branch', maxMesId: 5 });
    assert.equal(result.status, 200);
    const { state } = result.body;
    assert.equal(state.chatId, 'Branch');
    assert.deepEqual(state.archive.map(item => item.id), ['early']);
    assert.equal(state.librarian.lastAnalyzedMesId, 5);
    assert.deepEqual(state.librarian.contradictions.map(item => item.id), ['c1']);
    assert.deepEqual(state.librarian.timelineEvents.map(item => item.id), ['t1']);
    assert.deepEqual(state.librarian.suggestions.map(item => item.id), ['s1']);
    assert.equal(state.characterChats[0].cutoffMesId, 5);
    assert.deepEqual((await post('/story-studio/state/get', { ...solo, chatId: 'Branch' })).body.state, state);
    assert.equal((await post('/story-studio/state/get', solo)).body.state.archive.length, 2, 'the source is unchanged');

    const whole = await post('/story-studio/state/clone', { scope: 'character', characterAvatar: 'Nova.png', fromChatId: 'Source', toChatId: 'Copy' });
    assert.equal(whole.body.state.archive.length, 2, 'without maxMesId the whole state is copied');
    assert.equal(whole.body.state.librarian.lastAnalyzedMesId, 12);
});

test('group sidecars are keyed by chat id and stored under the group scope', async t => {
    const directories = userRoot(t);
    const post = await server(t, directories);
    const group = { scope: 'group', groupId: 'g1', chatId: 'Party' };
    await post('/story-studio/state/save', { ...group, patch: { archive: [{ id: 'g' }] } });
    assert.match(path.relative(directories.root, sidecarFile(directories, group)), /^story-studio[\\/]group[\\/]/);
    assert.deepEqual((await post('/story-studio/state/get', { scope: 'group', chatId: 'Party' })).body.state.archive, [{ id: 'g' }]);
});

test('requests are refused when signed out or malformed, and avatars cannot escape the account folder', async t => {
    const directories = userRoot(t);
    const signedOut = await server(t, directories, { signedIn: false });
    assert.equal((await signedOut('/story-studio/state/get', solo)).status, 401);
    const post = await server(t, directories);
    assert.equal((await post('/story-studio/state/get', { ...solo, scope: 'world' })).body.code, 'STORY_STUDIO_INVALID_REQUEST');
    assert.equal((await post('/story-studio/state/get', { scope: 'character', chatId: 'Source' })).status, 400);
    assert.equal((await post('/story-studio/state/get', { ...solo, chatId: '' })).status, 400);
    assert.equal((await post('/story-studio/state/save', { ...solo, patch: 'nope' })).status, 400);
    await post('/story-studio/state/save', { ...solo, characterAvatar: '../../escape.png', chatId: '../../x', patch: { archive: [{ id: 'safe' }] } });
    const written = fs.readdirSync(path.join(directories.root, 'story-studio', 'character'));
    assert.equal(written.length, 1);
    assert.match(written[0], /^[0-9a-f]{64}\.story-studio\.json$/);
    assert.deepEqual(fs.readdirSync(directories.root), ['story-studio']);
});

test('an unreadable sidecar falls back to the default state', async t => {
    const directories = userRoot(t);
    const post = await server(t, directories);
    const file = sidecarFile(directories, solo);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '{broken');
    const result = await post('/story-studio/state/get', solo);
    assert.equal(result.status, 200);
    assert.deepEqual(result.body.state.archive, []);
});

test('rename and delete helpers move and remove a sidecar and never throw', t => {
    const directories = userRoot(t);
    const source = { group: false, avatar: 'Nova.png', chat: 'Source' };
    const destination = { ...source, chat: 'Moved' };
    assert.equal(renameStoryStudioSidecar(directories, source, destination), false, 'nothing to move');
    const from = sidecarFile(directories, source);
    fs.mkdirSync(path.dirname(from), { recursive: true });
    fs.writeFileSync(from, JSON.stringify({ chatId: 'Source', archive: [{ id: 'kept' }] }));
    assert.equal(renameStoryStudioSidecar(directories, source, destination), true);
    assert.equal(fs.existsSync(from), false);
    const moved = JSON.parse(fs.readFileSync(sidecarFile(directories, destination), 'utf8'));
    assert.equal(moved.chatId, 'Moved');
    assert.deepEqual(moved.archive, [{ id: 'kept' }]);
    assert.equal(deleteStoryStudioSidecar(directories, destination), true);
    assert.equal(fs.existsSync(sidecarFile(directories, destination)), false);
    assert.equal(deleteStoryStudioSidecar(directories, destination), false);
    assert.equal(deleteStoryStudioSidecar({}, destination), false, 'a missing account root is reported, not thrown');
    assert.equal(renameStoryStudioSidecar(directories, { chat: '' }, destination), false);
});

function seedSidecar(directories, locator) {
    const file = sidecarFile(directories, locator);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ chatId: locator.chat, archive: [{ id: 'seed' }] }));
    return file;
}

for (const tracked of [false, true]) {
    const label = tracked ? 'protected' : 'untracked';

    test(`${label} chat rename and delete carry the Story Studio sidecar`, async t => {
        const f = fixture(t, false, `studio-${label}`);
        if (tracked) readRoleplayChat(f.scope, f.locator);
        const post = await server(t, f.scope.directories, { handle: f.scope.owner });
        const source = seedSidecar(f.scope.directories, f.locator);
        const renamed = await post('/chats/rename', { original_file: 'Source.jsonl', renamed_file: 'Moved.jsonl', avatar_url: 'Nova.png' });
        assert.equal(renamed.status, 200, JSON.stringify(renamed.body));
        assert.equal(fs.existsSync(source), false);
        const moved = sidecarFile(f.scope.directories, { ...f.locator, chat: 'Moved' });
        assert.equal(JSON.parse(fs.readFileSync(moved, 'utf8')).archive[0].id, 'seed');
        const deleted = await post('/chats/delete', { chatfile: 'Moved.jsonl', avatar_url: 'Nova.png' });
        assert.equal(deleted.status, 200, JSON.stringify(deleted.body));
        assert.equal(fs.existsSync(moved), false);
    });

    test(`${label} group chat delete removes the Story Studio sidecar`, async t => {
        const f = fixture(t, true, `studio-group-${label}`);
        if (tracked) readRoleplayChat(f.scope, f.locator);
        const post = await server(t, f.scope.directories, { handle: f.scope.owner });
        const file = seedSidecar(f.scope.directories, f.locator);
        const deleted = await post('/chats/group/delete', { id: 'Source' });
        assert.equal(deleted.status, 200, JSON.stringify(deleted.body));
        assert.equal(fs.existsSync(file), false);
    });
}

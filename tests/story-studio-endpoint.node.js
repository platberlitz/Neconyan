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
    const post = async (route, body, account = handle) => {
        const response = await fetch(base + route, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(account ? { 'X-Neconyan-Account': account } : {}) }, body: JSON.stringify(body) });
        const text = await response.text();
        let json = null;
        try { json = JSON.parse(text); } catch { /* status-only responses */ }
        return { status: response.status, body: json };
    };
    return Object.assign(post, { save: async body => {
        const read = await post('/story-studio/state/get', body);
        return post('/story-studio/state/save', { ...body, expectedRevisions: read.body?.state?.revisions });
    } });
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
            characterChats: { version: 1, activeId: null, threads: [] },
            ideas: { version: 1, items: [] },
            revisions: result.body.state.revisions,
        },
    });
    assert.equal(fs.existsSync(path.join(directories.root, 'story-studio')), false);
});

test('save merges only the provided slices and stores one hashed file per chat', async t => {
    const directories = userRoot(t);
    const post = await server(t, directories);
    const archive = [{ id: 'a', originalIndex: 1, text: 'Cut scene' }];
    let result = await post.save({ ...solo, patch: { archive } });
    assert.equal(result.status, 200);
    assert.deepEqual(result.body.state.archive, archive);
    assert.ok(result.body.state.updatedAt > 0);

    result = await post.save({ ...solo, patch: { librarian: { rollingSummary: 'So far', lastAnalyzedMesId: 4 } } });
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

test('archive capacity is atomic, with no discarded entries', async t => {
    const directories = userRoot(t);
    const post = await server(t, directories);
    const archive = Array.from({ length: STORY_STUDIO_LIMITS.archive }, (_, index) => ({ id: String(index), text: 'Saved ' + index }));
    assert.equal((await post.save({ ...solo, patch: { archive } })).status, 200);
    const saved = fs.readFileSync(sidecarFile(directories, solo));
    for (const [patch, status] of [
        [{ archive: [...archive, { id: 'extra', text: 'Overflow' }] }, 413],
        [{ archive: [archive[0], archive[0]] }, 400],
        [{ archive: {} }, 400],
        [{ characterChats: { version: 1, activeId: null, threads: {} } }, 400],
        [{ librarian: { contradictions: Array(101).fill({}) } }, 413],
    ]) {
        assert.equal((await post.save({ ...solo, patch })).status, status);
        assert.deepEqual(fs.readFileSync(sidecarFile(directories, solo)), saved);
    }
});

test('save refuses a state larger than 2.5 MiB and leaves the saved file alone', async t => {
    const directories = userRoot(t);
    const post = await server(t, directories);
    await post.save({ ...solo, patch: { librarian: { rollingSummary: 'Kept' } } });
    const before = fs.readFileSync(sidecarFile(directories, solo), 'utf8');
    const result = await post.save({ ...solo, patch: { archive: [{ id: 'large', text: 'x'.repeat(2.5 * 1024 * 1024) }] } });
    assert.equal(result.status, 413);
    assert.equal(result.body.code, 'STORY_STUDIO_STATE_TOO_LARGE');
    assert.equal(fs.readFileSync(sidecarFile(directories, solo), 'utf8'), before);
});

test('clone copies a branch and trims it to maxMesId', async t => {
    const directories = userRoot(t);
    const post = await server(t, directories);
    await post.save({
        ...solo,
        patch: {
            archive: [{ id: 'early', text: 'First', originalIndex: 2 }, { id: 'late', text: 'Last', originalIndex: 9 }],
            librarian: {
                lastAnalyzedMesId: 12,
                contradictions: [{ id: 'c1', mesId: 3 }, { id: 'c2', mesId: 8 }],
                timelineEvents: [{ id: 't1', mesId: 5 }, { id: 't2', mesId: 11 }],
                suggestions: [{ id: 's1' }],
            },
            characterChats: { version: 1, activeId: 'thread', threads: [{ id: 'thread', cutoffMesId: 10, messages: [{ role: 'user', text: 'Hi' }] }] },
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
    assert.equal(state.characterChats.threads[0].cutoffMesId, 5);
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
    await post.save({ ...group, patch: { archive: [{ id: 'g', text: 'Saved prose' }] } });
    assert.match(path.relative(directories.root, sidecarFile(directories, group)), /^story-studio[\\/]group[\\/]/);
    assert.deepEqual((await post('/story-studio/state/get', { scope: 'group', chatId: 'Party' })).body.state.archive, [{ id: 'g', text: 'Saved prose' }]);
});

test('requests are refused when signed out or malformed, and avatars cannot escape the account folder', async t => {
    const directories = userRoot(t);
    const signedOut = await server(t, directories, { signedIn: false });
    assert.equal((await signedOut('/story-studio/state/get', solo)).status, 401);
    const post = await server(t, directories);
    assert.equal((await post('/story-studio/state/get', { ...solo, scope: 'world' })).body.code, 'STORY_STUDIO_INVALID_REQUEST');
    assert.equal((await post('/story-studio/state/get', { scope: 'character', chatId: 'Source' })).status, 400);
    assert.equal((await post('/story-studio/state/get', { ...solo, chatId: '' })).status, 400);
    assert.equal((await post.save({ ...solo, patch: 'nope' })).status, 400);
    await post.save({ ...solo, characterAvatar: '../../escape.png', chatId: '../../x', patch: { archive: [{ id: 'safe', text: 'Saved prose' }] } });
    const written = fs.readdirSync(path.join(directories.root, 'story-studio', 'character'));
    assert.equal(written.length, 1);
    assert.match(written[0], /^[0-9a-f]{64}\.story-studio\.json$/);
    assert.deepEqual(fs.readdirSync(directories.root), ['story-studio']);
});

test('an unreadable sidecar cannot be read or overwritten', async t => {
    const directories = userRoot(t);
    const post = await server(t, directories);
    const file = sidecarFile(directories, solo);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '{broken');
    const result = await post('/story-studio/state/get', solo);
    assert.equal(result.status, 422);
    assert.equal((await post.save({ ...solo, patch: { archive: [] } })).status, 422);
    assert.equal(fs.readFileSync(file, 'utf8'), '{broken');
});

test('rename and delete helpers move and remove a sidecar and never throw', t => {
    const directories = userRoot(t);
    const source = { group: false, avatar: 'Nova.png', chat: 'Source' };
    const destination = { ...source, chat: 'Moved' };
    assert.equal(renameStoryStudioSidecar(directories, source, destination), false, 'nothing to move');
    const from = sidecarFile(directories, source);
    fs.mkdirSync(path.dirname(from), { recursive: true });
    fs.writeFileSync(from, JSON.stringify({ chatId: 'Source', archive: [{ id: 'kept', text: 'Saved prose' }] }));
    assert.equal(renameStoryStudioSidecar(directories, source, destination), true);
    assert.equal(fs.existsSync(from), false);
    const moved = JSON.parse(fs.readFileSync(sidecarFile(directories, destination), 'utf8'));
    assert.equal(moved.chatId, 'Source', 'atomic relocation preserves the original bytes');
    assert.deepEqual(moved.archive, [{ id: 'kept', text: 'Saved prose' }]);
    assert.equal(deleteStoryStudioSidecar(directories, destination), true);
    assert.equal(fs.existsSync(sidecarFile(directories, destination)), false);
    assert.equal(deleteStoryStudioSidecar(directories, destination), false);
    assert.equal(deleteStoryStudioSidecar({}, destination), false, 'a missing account root is reported, not thrown');
    assert.equal(renameStoryStudioSidecar(directories, { chat: '' }, destination), false);
});

function seedSidecar(directories, locator) {
    const file = sidecarFile(directories, locator);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ chatId: locator.chat, archive: [{ id: 'seed', text: 'Saved prose' }] }));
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

test('two archive replacements require their own observed revision; a different slice remains independent', async t => {
    const post = await server(t, userRoot(t));
    const initial = (await post('/story-studio/state/get', solo)).body.state;
    const change = { ...solo, expectedRevisions: initial.revisions, patch: { archive: [{ id: 'one', text: 'Original' }] } };
    assert.equal((await post('/story-studio/state/save', { ...change, expectedRevisions: {} })).status, 428);
    assert.equal((await post('/story-studio/state/save', change)).status, 200);
    assert.equal((await post('/story-studio/state/save', change)).status, 409);
    assert.equal((await post('/story-studio/state/save', { ...change, patch: { librarian: { rollingSummary: 'Kept' } } })).status, 200);
    assert.deepEqual((await post('/story-studio/state/get', solo)).body.state.archive, change.patch.archive);
});

test('an account switch denies get, save and clone before reading either account', async t => {
    const dirsA = userRoot(t);
    const dirsB = userRoot(t);
    const a = await server(t, dirsA, { handle: 'a' });
    const b = await server(t, dirsB, { handle: 'b' });
    for (const populated of [false, true]) {
        const expectedRevisions = (await a('/story-studio/state/get', solo)).body.state.revisions;
        if (populated) {
            for (const [post, text] of [[a, 'Private A'], [b, 'Private B']]) {
                assert.equal((await post('/story-studio/state/save', { ...solo, expectedRevisions, patch: { archive: [{ id: 'one', text }] } })).status, 200);
            }
        }
        const read = dirs => fs.existsSync(sidecarFile(dirs, solo)) ? fs.readFileSync(sidecarFile(dirs, solo)) : null;
        const before = [read(dirsA), read(dirsB)];
        for (const header of ['a', '']) {
            for (const action of ['get', 'save', 'clone']) {
                const result = await b('/story-studio/state/' + action, { ...solo, fromChatId: solo.chatId, toChatId: 'Branch', expectedRevisions, patch: { archive: [] } }, header);
                assert.equal(result.status, 409);
                assert.equal(result.body.state, undefined);
            }
        }
        assert.deepEqual([read(dirsA), read(dirsB)], before);
        assert.equal(fs.existsSync(sidecarFile(dirsB, { ...solo, chatId: 'Branch' })), false);
        assert.equal((await b('/story-studio/state/get', solo)).status, 200);
    }
});

test('legacy threads migrate deterministically; clone retry preserves later edits', async t => {
    const dirs = userRoot(t);
    const file = sidecarFile(dirs, solo);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const threads = [{ id: 'one', messages: [{ role: 'user', text: 'Mine' }] }, { id: 'two', messages: [] }];
    fs.writeFileSync(file, JSON.stringify({ chatId: 'Source', characterChats: threads, archive: [], librarian: { activity: [{ at: 1 }] } }));
    const post = await server(t, dirs);
    const original = (await post('/story-studio/state/get', solo)).body.state;
    assert.deepEqual(original.characterChats, { version: 1, activeId: 'one', threads });
    assert.deepEqual(original.librarian.activity, [{ at: 1 }]);
    const clone = { ...solo, fromChatId: 'Source', toChatId: 'Branch', operationId: 'fork' };
    const first = await post('/story-studio/state/clone', clone);
    assert.equal(first.status, 200);
    await post.save({ ...solo, chatId: 'Branch', patch: { archive: [{ id: 'later', text: 'After fork' }] } });
    assert.equal((await post('/story-studio/state/clone', clone)).body.state.archive[0].id, 'later');
    assert.equal((await post('/story-studio/state/clone', { ...clone, operationId: 'different' })).status, 409);
});

test('forks retain only Character Chat history with knowledge at or before the fork', async t => {
    const post = await server(t, userRoot(t));
    const early = { role: 'user', text: 'Old scene', knownThroughMesId: 1 };
    const late = { role: 'character', text: 'Future event', knownThroughMesId: 7 };
    const legacy = { role: 'character', text: 'Unstamped' };
    const characterChats = { version: 1, activeId: 'latest', threads: [
        { id: 'latest', cutoffMesId: null, messages: [early, late, early] },
        { id: 'future', cutoffMesId: 9, messages: [legacy] },
        { id: 'bounded', cutoffMesId: 2, messages: [legacy] },
        { id: 'unknown', cutoffMesId: null, messages: [legacy, early] },
    ] };
    assert.equal((await post.save({ ...solo, patch: { characterChats } })).status, 200);
    const fork = await post('/story-studio/state/clone', { ...solo, fromChatId: solo.chatId, toChatId: 'Early', maxMesId: 3 });
    assert.equal(fork.status, 200);
    const saved = (await post('/story-studio/state/get', { ...solo, chatId: 'Early' })).body.state.characterChats;
    assert.equal(saved.activeId, 'latest');
    assert.deepEqual(saved.threads.map(thread => thread.messages), [[early], [], [legacy], []]);
    assert.deepEqual((await post('/story-studio/state/get', solo)).body.state.characterChats, characterChats);
});

test('early forks remove future Librarian knowledge and preserve attributable history on readback', async t => {
    const post = await server(t, userRoot(t));
    const clone = async (chatId, maxMesId) => {
        const result = await post('/story-studio/state/clone', { ...solo, fromChatId: solo.chatId, toChatId: chatId, maxMesId });
        assert.equal(result.status, 200);
        const read = await post('/story-studio/state/get', { ...solo, chatId });
        assert.equal(read.status, 200);
        assert.deepEqual(read.body.state, result.body.state);
        return read.body.state.librarian;
    };
    const records = kind => [
        { mesId: 0, text: 'First ' + kind },
        { sourceMesIds: [1, 2], text: 'Bounded ' + kind },
        { mesId: 8, text: 'Last ' + kind },
        { mesId: 1, sourceMesIds: [1, 8], text: 'Depends on later ' + kind },
        { text: 'Undated ' + kind },
    ];
    const structured = kind => [...records(kind), 'Opaque ' + kind];
    const librarian = {
        version: 1, lastAnalyzedMesId: 8, lastAnalyzedRev: 'rev-eight', rollingSummary: 'The final chapter.',
        passageRevisions: { 0: 'first', 2: 'second', 8: 'last' },
        structuredState: { events: structured('event'), stateChanges: structured('change'), openThreads: structured('thread'),
            oldNotes: { secret: 'The final clue.' } },
        activityLog: records('legacy activity'), activity: records('modern activity'),
        suggestions: records('suggestion'), contradictions: records('contradiction'), timelineEvents: records('timeline event'),
    };
    const safeAliases = {
        contradictions: [{ mes_id: ' 1 ', description: 'Early legacy contradiction' }],
        timelineEvents: [{ passage: '2.0', event: 'Early legacy timeline event' }],
    };
    librarian.contradictions.push(...safeAliases.contradictions, { mes_id: ' 8 ', description: 'Late legacy contradiction' });
    librarian.timelineEvents.push(...safeAliases.timelineEvents, { passage: '8.0', event: 'Late legacy timeline event' });
    const saved = await post.save({ ...solo, patch: { librarian } });
    assert.equal(saved.status, 200);
    const early = await clone('Early Librarian', 2);
    assert.equal(early.rollingSummary, '');
    assert.equal(early.lastAnalyzedRev, null);
    assert.equal(early.lastAnalyzedMesId, 2);
    assert.deepEqual(early.passageRevisions, { 0: 'first', 2: 'second' });
    const knownFields = ['events', 'stateChanges', 'openThreads'];
    assert.deepEqual(Object.keys(early.structuredState).sort(), knownFields.slice().sort());
    for (const key of knownFields) assert.deepEqual(early.structuredState[key], librarian.structuredState[key].slice(0, 2));
    for (const key of ['activity', 'activityLog']) assert.deepEqual(early[key], librarian[key].slice(0, 2));
    for (const key of ['suggestions', 'contradictions', 'timelineEvents']) {
        assert.deepEqual(early[key], [librarian[key][0], librarian[key][1], librarian[key][4], ...(safeAliases[key] ?? [])]);
    }
    for (const cutoff of [8, 10, undefined]) assert.deepEqual(await clone('Full Librarian ' + cutoff, cutoff), librarian);
    assert.deepEqual((await post('/story-studio/state/get', solo)).body.state, saved.body.state);

    // A stale high-water mark leaves opaque history intact but cannot authorize an explicitly later record.
    assert.equal((await post.save({ ...solo, patch: { librarian: { ...librarian, lastAnalyzedMesId: 1 } } })).status, 200);
    const partial = await clone('Stale high water', 2);
    assert.equal(partial.rollingSummary, librarian.rollingSummary);
    for (const key of knownFields) {
        const items = librarian.structuredState[key];
        assert.deepEqual(partial.structuredState[key], [items[0], items[1], items[4], items[5]]);
    }
    for (const key of ['activity', 'activityLog']) assert.deepEqual(partial[key], [librarian[key][0], librarian[key][1], librarian[key][4]]);

    const activityLog = [{ mesId: -1 }, { mesId: '1' }, { mesId: 0.5 }, { sourceMesIds: [] },
        { mesId: 1, sourceMesIds: [-1] }, { sourceMesIds: [Number.MAX_SAFE_INTEGER + 1] }, { sourceMesIds: [0] }];
    assert.equal((await post.save({ ...solo, patch: { librarian: { ...librarian, activityLog } } })).status, 200);
    assert.deepEqual((await clone('Uncertain provenance', 2)).activityLog, [{ sourceMesIds: [0] }]);
});

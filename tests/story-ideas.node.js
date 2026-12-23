import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import express from 'express';
import { router, normalizeStoryStudioLocator, storyStudioSidecarPath } from '../src/endpoints/story-studio.js';
import { IDEA_LIMITS } from '../src/story-studio/idea-limits.js';
import { captureSource, fetchStudioState, saveStudioState } from '../public/scripts/extensions/third-party/Neconyan-Story-Mode/src/state-contract.js';

const solo = { scope: 'character', characterAvatar: 'Nova.png', chatId: 'Source' };
const context = { currentUserHandle: 'owner', characterId: 0, characters: [{ name: 'Nova', avatar: 'Nova.png' }], groupId: null, getCurrentChatId: () => 'Source' };
const idea = (id, extra = {}) => ({ id, title: `Idea ${id}`, text: 'The ferry comes back.', status: 'open', ...extra });
const list = (...items) => ({ version: 1, items });

async function server(t) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neconyan-story-ideas-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const directories = { root, worlds: path.join(root, 'worlds') };
    fs.mkdirSync(directories.worlds);
    const app = express();
    app.use(express.json({ limit: '4mb' }));
    app.use((req, _res, next) => { req.user = { profile: { handle: 'owner' }, directories }; next(); });
    app.use('/api/story-studio', router);
    const listening = await new Promise(resolve => { const value = app.listen(0, '127.0.0.1', () => resolve(value)); });
    t.after(() => new Promise(resolve => { listening.closeAllConnections(); listening.close(resolve); }));
    const origin = `http://127.0.0.1:${listening.address().port}`;
    const fetchImpl = (url, init) => fetch(origin + url, init);
    const post = async (route, body) => {
        const response = await fetchImpl(`/api/story-studio${route}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Neconyan-Account': 'owner' }, body: JSON.stringify(body) });
        return { status: response.status, body: await response.json() };
    };
    const read = async (locator = solo) => (await post('/state/get', locator)).body.state;
    const save = async (patch, locator = solo) => post('/state/save', { ...locator, patch, expectedRevisions: (await read(locator)).revisions });
    const file = (locator = solo) => storyStudioSidecarPath(directories, normalizeStoryStudioLocator(locator));
    return { post, read, save, file, fetchImpl };
}

test('ideas save beside the story with a revision of their own', async t => {
    const { read, save } = await server(t);
    await save({ archive: [{ id: 'a', originalIndex: 1, text: 'Cut' }] });
    const before = await read();
    const saved = await save({ ideas: list(idea('one', { status: 'chosen', later: 'kept' })) });
    assert.equal(saved.status, 200);
    const after = await read();
    assert.deepEqual(after.ideas, list(idea('one', { status: 'chosen', later: 'kept' })), 'a field from a newer version is kept');
    assert.notEqual(after.revisions.ideas, before.revisions.ideas);
    for (const slice of ['archive', 'librarian', 'characterChats']) assert.equal(after.revisions[slice], before.revisions[slice]);
    assert.deepEqual(after.archive, before.archive);
});

test('a save from an older copy of the ideas is refused, and changes nothing', async t => {
    const { post, read, save } = await server(t);
    const { revisions } = await read();
    assert.equal((await save({ ideas: list(idea('one')) })).status, 200);
    const late = await post('/state/save', { ...solo, patch: { ideas: list(idea('two')) }, expectedRevisions: revisions });
    assert.equal(late.status, 409);
    assert.equal(late.body.code, 'STORY_STUDIO_CONFLICT');
    assert.deepEqual((await read()).ideas, list(idea('one')));
});

test('ideas past a limit are refused whole, by UTF-8 size, and the saved ones stay', async t => {
    const { save, file } = await server(t);
    const cat = '🐈';
    const fits = list(idea('title', { title: cat.repeat(IDEA_LIMITS.titleBytes / 4), text: cat.repeat(IDEA_LIMITS.textBytes / 4) }));
    assert.equal((await save({ ideas: fits })).status, 200);
    const before = fs.readFileSync(file());
    const over = [
        [list(...Array.from({ length: IDEA_LIMITS.ideas + 1 }, (_, index) => idea(String(index)))), 'Ideas are full. Delete some discarded ideas for good to make room.'],
        [list(...Array.from({ length: 64 }, (_, index) => idea(String(index), { text: 'x'.repeat(IDEA_LIMITS.textBytes) }))), 'Ideas are full. Delete some discarded ideas for good to make room.'],
        [list(idea('t', { title: cat.repeat(IDEA_LIMITS.titleBytes / 4) + 'x' })), 'That title is too long. Shorten it, then save again.'],
        [list(idea('t', { text: cat.repeat(IDEA_LIMITS.textBytes / 4) + 'x' })), 'That idea is too long. Shorten it, then save again.'],
        [list(idea('t', { premise: cat.repeat(IDEA_LIMITS.textBytes / 4) + 'x' })), 'That idea is too long. Shorten it, then save again.'],
    ];
    for (const [ideas, message] of over) {
        const { status, body } = await save({ ideas });
        assert.equal(status, 413);
        assert.equal(body.code, 'STORY_IDEAS_TOO_LARGE');
        assert.equal(body.error?.message ?? body.message ?? body.error, message);
        assert.deepEqual(fs.readFileSync(file()), before);
    }
    for (const ideas of [[], { version: 2, items: [] }, { version: 1 }, list({ title: 'No id' }), list(idea('same'), idea('same'))]) {
        assert.equal((await save({ ideas })).status, 400);
        assert.deepEqual(fs.readFileSync(file()), before);
    }
});

test('a story saved before ideas existed opens, and keeps everything on its first idea', async t => {
    const { read, save, file } = await server(t);
    await save({ archive: [{ id: 'a', originalIndex: 1, text: 'Cut' }] });
    const old = JSON.parse(fs.readFileSync(file(), 'utf8'));
    delete old.ideas;
    delete old.revisions.ideas;
    fs.writeFileSync(file(), JSON.stringify(old));
    assert.deepEqual((await read()).ideas, list());
    assert.equal((await save({ ideas: list(idea('one')) })).status, 200);
    const state = await read();
    assert.deepEqual(state.archive, old.archive);
    assert.deepEqual(state.ideas, list(idea('one')));

    // An older server's copy of a story keeps the ideas but not their revision.
    const copied = JSON.parse(fs.readFileSync(file(), 'utf8'));
    delete copied.revisions.ideas;
    fs.writeFileSync(file(), JSON.stringify(copied));
    assert.deepEqual((await read()).ideas, list(idea('one')));
    assert.equal((await read()).revisions.ideas, (await read()).revisions.ideas);
    assert.equal((await save({ ideas: list(idea('two')) })).status, 200);
});

test('a duplicated blank story and a branch each get ideas of their own', async t => {
    const { post, read, save } = await server(t);
    const { story } = (await post('/manuscripts/create', { title: 'The Lamplighter' })).body;
    const original = { scope: 'standalone', chatId: story.id };
    const ideas = list(idea('one', { status: 'chosen', anchor: 9, usedAs: [{ way: 'beat', at: 5 }] }), idea('two', { status: 'discarded' }));
    assert.equal((await save({ ideas }, original)).status, 200);
    const copy = { scope: 'standalone', chatId: (await post('/manuscripts/duplicate', { id: story.id })).body.story.id };
    assert.deepEqual((await read(copy)).ideas, ideas);
    assert.equal((await save({ ideas: list(idea('three')) }, copy)).status, 200);
    assert.deepEqual((await read(original)).ideas, ideas);

    assert.equal((await save({ ideas })).status, 200);
    const cloned = await post('/state/clone', { scope: 'character', characterAvatar: 'Nova.png', groupId: null, fromChatId: 'Source', toChatId: 'Branch', maxMesId: 1 });
    assert.equal(cloned.status, 200);
    const branch = { ...solo, chatId: 'Branch' };
    assert.deepEqual((await read(branch)).ideas, ideas);
    assert.equal((await save({ ideas: list() }, branch)).status, 200);
    assert.deepEqual((await read()).ideas, ideas);
});

test('a group story keeps ideas of its own', async t => {
    const { read, save, file } = await server(t);
    const party = { scope: 'group', groupId: 'g1', chatId: 'Source' };
    assert.equal((await save({ ideas: list(idea('solo')) })).status, 200);
    assert.deepEqual((await read(party)).ideas, list(), 'a group chat of the same name starts with none');
    assert.equal((await save({ ideas: list(idea('party', { status: 'chosen' })) }, party)).status, 200);
    assert.notEqual(file(party), file());
    assert.deepEqual((await read(party)).ideas, list(idea('party', { status: 'chosen' })));
    assert.deepEqual((await read()).ideas, list(idea('solo')));
});

test('the page works with a server that has no ideas, and with one that sends more than it knows', async t => {
    const { fetchImpl } = await server(t);
    const source = captureSource(context);
    const alter = change => async (url, init) => {
        const body = await (await fetchImpl(url, init)).json();
        change(body.state);
        return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
    };
    const options = fetchFrom => ({ source, getContext: () => context, fetchImpl: fetchFrom });
    const older = await fetchStudioState(options(alter(state => { delete state.ideas; delete state.revisions.ideas; })));
    assert.equal(older.ideas, undefined);
    const newer = await fetchStudioState(options(alter(state => { state.somethingNew = { items: [] }; })));
    assert.deepEqual(newer.ideas, list());
    const saved = await saveStudioState({ ideas: list(idea('one')) }, { ...options(fetchImpl), expectedRevisions: newer.revisions });
    assert.deepEqual(saved.ideas, list(idea('one')));
});

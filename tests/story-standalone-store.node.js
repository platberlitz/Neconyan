import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import express from 'express';
import { router as storyStudioRouter } from '../src/endpoints/story-studio.js';
import { MANUSCRIPT_MAX_BYTES } from '../src/story-studio/manuscripts.js';

function userRoot(t) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neconyan-manuscripts-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    return { root, backups: path.join(root, 'backups') };
}

async function server(t, directories, { signedIn = true, handle = 'owner' } = {}) {
    const app = express();
    app.use('/api/story-studio/manuscripts/save', express.json({ limit: '9mb' }));
    app.use('/api/story-studio', express.json({ limit: '4mb' }));
    if (signedIn) app.use((req, _res, next) => { req.user = { profile: { handle }, directories }; next(); });
    app.use('/api/story-studio', storyStudioRouter);
    const listening = await new Promise(resolve => { const value = app.listen(0, '127.0.0.1', () => resolve(value)); });
    t.after(() => new Promise(resolve => { listening.closeAllConnections(); listening.close(resolve); }));
    const base = `http://127.0.0.1:${listening.address().port}/api/story-studio`;
    return async (route, body = {}, account = handle) => {
        const response = await fetch(base + route, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(account ? { 'X-Neconyan-Account': account } : {}) }, body: JSON.stringify(body) });
        return { status: response.status, body: await response.json().catch(() => null) };
    };
}

const folderOf = (directories, id) => path.join(directories.root, 'story-studio', 'manuscripts', id);
const fileOf = (directories, id) => path.join(folderOf(directories, id), 'manuscript.jsonl');
const passage = (mes, extra = {}) => ({ name: 'Narrator', is_user: false, is_system: false, send_date: 1, mes, extra: {}, ...extra });
/** What the browser sends: the story as it stands, carrying the revision this save will become. */
function nextSave(story, passages, extra = {}) {
    const header = structuredClone(story.chat[0]);
    header.manuscript.revision = crypto.randomUUID();
    return { id: story.id, revision: story.revision, chat: [header, ...passages], ...extra };
}
const textOf = chat => chat.map(line => JSON.stringify(line)).join('\n');

test('a new blank story is a title and an empty page, with nothing else made in the account', async t => {
    const directories = userRoot(t);
    const post = await server(t, directories);
    const created = await post('/manuscripts/create', { title: '  The Lamplighter\n' });
    assert.equal(created.status, 200);
    const { story } = created.body;
    assert.match(story.id, /^ms_[0-9a-f]{16}$/);
    assert.equal(story.title, 'The Lamplighter');
    assert.equal(story.passages, 0);
    assert.equal(story.chat.length, 1);
    assert.deepEqual(story.chat[0].chat_metadata, { story_mode: { enabled: true } });
    assert.deepEqual(fs.readdirSync(directories.root), ['story-studio']);
    assert.deepEqual(fs.readdirSync(path.join(directories.root, 'story-studio')), ['manuscripts']);

    const untitled = await post('/manuscripts/create', {});
    assert.equal(untitled.body.story.title, 'Untitled story');
    const listed = await post('/manuscripts/list');
    assert.deepEqual(new Set(listed.body.stories.map(item => item.title)), new Set(['The Lamplighter', 'Untitled story']));
    assert.equal(Object.hasOwn(listed.body.stories[0], 'chat'), false, 'the list never carries the prose');
});

test('a save answers with the revision and the exact bytes written, and the story reads back the same', async t => {
    const directories = userRoot(t);
    const post = await server(t, directories);
    const { story } = (await post('/manuscripts/create', { title: 'Tides' })).body;
    const request = nextSave(story, [passage('The tide went out.'), passage('It took the pier with it.')]);
    request.chat[0].chat_metadata.story_mode.outline = 'One: the pier.';
    const saved = await post('/manuscripts/save', request);
    assert.equal(saved.status, 200);
    assert.equal(saved.body.story.revision, request.chat[0].manuscript.revision);
    assert.equal(saved.body.story.bytes, new TextEncoder().encode(textOf(request.chat)).length);
    assert.equal(saved.body.story.bytes, fs.statSync(fileOf(directories, story.id)).size);
    assert.equal(saved.body.story.words, 10);
    assert.equal(saved.body.story.passages, 2);

    const read = await post('/manuscripts/get', { id: story.id });
    assert.deepEqual(read.body.story.chat, request.chat);
    assert.equal(read.body.story.revision, saved.body.story.revision);
});

test('a save from an older revision is refused and changes nothing', async t => {
    const directories = userRoot(t);
    const post = await server(t, directories);
    const { story } = (await post('/manuscripts/create', { title: 'Two tabs' })).body;
    const first = nextSave(story, [passage('From the first tab.')]);
    assert.equal((await post('/manuscripts/save', first)).status, 200);
    const before = fs.readFileSync(fileOf(directories, story.id));

    const stale = await post('/manuscripts/save', nextSave(story, [passage('From the second tab.')]));
    assert.equal(stale.status, 409);
    assert.equal(stale.body.code, 'STORY_CONFLICT');
    assert.equal(stale.body.revision, first.chat[0].manuscript.revision, 'the answer names the saved revision, so a lost answer can be recognised');
    assert.deepEqual(fs.readFileSync(fileOf(directories, story.id)), before);
});

test('losing passages needs an explicit allowance', async t => {
    const directories = userRoot(t);
    const post = await server(t, directories);
    const { story } = (await post('/manuscripts/create', {})).body;
    const two = nextSave(story, [passage('One.'), passage('Two.')]);
    await post('/manuscripts/save', two);
    const current = { id: story.id, revision: two.chat[0].manuscript.revision, chat: two.chat };
    const refused = await post('/manuscripts/save', nextSave(current, [passage('One.')]));
    assert.equal(refused.status, 409);
    assert.equal(refused.body.code, 'STORY_WOULD_SHRINK');
    assert.equal((await post('/manuscripts/get', { id: story.id })).body.story.passages, 2);
    assert.equal((await post('/manuscripts/save', nextSave(current, [passage('One.')], { allowShrink: true }))).status, 200);
    assert.equal((await post('/manuscripts/get', { id: story.id })).body.story.passages, 1);
});

test('the size limit counts UTF-8 bytes, refuses the whole save and never trims', async t => {
    const directories = userRoot(t);
    const post = await server(t, directories);
    const { story } = (await post('/manuscripts/create', {})).body;
    const unit = '雨が降る🐈';
    assert.equal(Buffer.byteLength(unit), new TextEncoder().encode(unit).length);
    const small = nextSave(story, [passage(unit)]);
    const saved = await post('/manuscripts/save', small);
    assert.equal(saved.body.story.bytes, new TextEncoder().encode(textOf(small.chat)).length);
    const before = fs.readFileSync(fileOf(directories, story.id));

    // Fewer characters than the limit has bytes: only a byte count can refuse this one.
    const mes = '雨'.repeat(Math.ceil(MANUSCRIPT_MAX_BYTES / 3));
    assert.ok(mes.length < MANUSCRIPT_MAX_BYTES);
    const current = { id: story.id, revision: small.chat[0].manuscript.revision, chat: small.chat };
    const refused = await post('/manuscripts/save', nextSave(current, [passage(mes)]));
    assert.equal(refused.status, 413);
    assert.equal(refused.body.code, 'STORY_TOO_LARGE');
    assert.equal(refused.body.limit, MANUSCRIPT_MAX_BYTES);
    assert.deepEqual(fs.readFileSync(fileOf(directories, story.id)), before);

    const fits = nextSave(current, [passage('')]);
    fits.chat[1].mes = '雨'.repeat(Math.floor((MANUSCRIPT_MAX_BYTES - Buffer.byteLength(textOf(fits.chat))) / 3));
    const accepted = await post('/manuscripts/save', fits);
    assert.equal(accepted.status, 200, 'a story just under the limit still fits through the request parser');
    assert.equal(accepted.body.story.bytes, fs.statSync(fileOf(directories, story.id)).size);
});

test('one account never reaches another, and an id can only name a story folder', async t => {
    const first = userRoot(t);
    const second = userRoot(t);
    const owner = await server(t, first, { handle: 'owner' });
    const other = await server(t, second, { handle: 'other' });
    const { story } = (await owner('/manuscripts/create', { title: 'Private' })).body;
    assert.deepEqual((await other('/manuscripts/list')).body.stories, []);
    for (const [route, body] of [['get', {}], ['rename', { title: 'Mine' }], ['duplicate', {}], ['delete', {}], ['save', nextSave(story, [passage('Mine.')])]]) {
        const result = await other(`/manuscripts/${route}`, { ...body, id: story.id });
        assert.equal(result.status, 404, route);
    }
    const switched = await other('/manuscripts/get', { id: story.id }, 'owner');
    assert.equal(switched.status, 409);
    assert.equal(switched.body.code, 'STORY_STUDIO_ACCOUNT_CHANGED');
    for (const id of ['', '..', '../manuscripts', 'ms_0123456789abcde', 'ms_0123456789ABCDEF', 'ms_0123456789abcdef/..', `${story.id}\n`, null, { id: story.id }]) {
        const result = await owner('/manuscripts/get', { id });
        assert.equal(result.status, 400, JSON.stringify(id));
        assert.equal((await owner('/manuscripts/delete', { id })).status, 400);
    }
    const signedOut = await server(t, first, { signedIn: false });
    assert.equal((await signedOut('/manuscripts/list', {}, null)).status, 401);
    assert.equal((await owner('/manuscripts/get', { id: story.id })).body.story.title, 'Private');
});

test('rename and duplicate keep the prose, and a copy carries its own saved working data', async t => {
    const directories = userRoot(t);
    const post = await server(t, directories);
    const { story } = (await post('/manuscripts/create', { title: 'Draft' })).body;
    const request = nextSave(story, [passage('Rain.')]);
    await post('/manuscripts/save', request);
    const renamed = await post('/manuscripts/rename', { id: story.id, title: 'Rainfall' });
    assert.equal(renamed.body.story.title, 'Rainfall');
    assert.equal((await post('/manuscripts/rename', { id: story.id, title: '   ' })).status, 400);
    const still = nextSave({ ...story, revision: request.chat[0].manuscript.revision, chat: request.chat }, [passage('Rain.'), passage('Again.')]);
    assert.equal((await post('/manuscripts/save', still)).body.story.title, 'Rainfall', 'a rename does not disturb the open story');

    const locator = { scope: 'standalone', chatId: story.id };
    const state = (await post('/state/get', locator)).body.state;
    const archive = [{ id: 'cut', originalIndex: 0, text: 'A cut line' }];
    assert.equal((await post('/state/save', { ...locator, patch: { archive }, expectedRevisions: state.revisions })).status, 200);

    const copy = (await post('/manuscripts/duplicate', { id: story.id })).body.story;
    assert.notEqual(copy.id, story.id);
    assert.equal(copy.title, 'Rainfall copy');
    const read = (await post('/manuscripts/get', { id: copy.id })).body.story;
    assert.deepEqual(read.chat.slice(1).map(item => item.mes), ['Rain.', 'Again.']);
    assert.equal(read.chat[0].manuscript.id, copy.id);
    assert.deepEqual((await post('/state/get', { scope: 'standalone', chatId: copy.id })).body.state.archive, archive);
});

test('delete keeps one recovery copy and removes the story with its saved working data', async t => {
    const directories = userRoot(t);
    const post = await server(t, directories);
    const { story } = (await post('/manuscripts/create', { title: '../Lamp & light' })).body;
    await post('/manuscripts/save', nextSave(story, [passage('Rain.')]));
    const locator = { scope: 'standalone', chatId: story.id };
    const state = (await post('/state/get', locator)).body.state;
    await post('/state/save', { ...locator, patch: { archive: [{ id: 'cut', originalIndex: 0, text: 'A cut line' }] }, expectedRevisions: state.revisions });
    const sidecars = path.join(directories.root, 'story-studio', 'standalone');
    assert.equal(fs.readdirSync(sidecars).length, 1);
    const saved = fs.readFileSync(fileOf(directories, story.id), 'utf8');

    const removed = await post('/manuscripts/delete', { id: story.id });
    assert.equal(removed.status, 200);
    assert.equal(fs.existsSync(folderOf(directories, story.id)), false);
    assert.deepEqual(fs.readdirSync(sidecars), []);
    const [backup] = fs.readdirSync(directories.backups);
    assert.match(backup, /^chat_meownuscript_lamp_light_\d{8}-\d{6}_ms_[0-9a-f]{16}\.jsonl$/);
    assert.equal(fs.readFileSync(path.join(directories.backups, backup), 'utf8'), saved);
    assert.equal((await post('/manuscripts/get', { id: story.id })).status, 404);
    assert.equal((await post('/state/save', { ...locator, patch: { archive: [] }, expectedRevisions: state.revisions })).status, 404, 'a late save cannot bring the working data back');
});

test('a damaged story opens from the copy saved before it and is never written over', async t => {
    const directories = userRoot(t);
    const post = await server(t, directories);
    const { story } = (await post('/manuscripts/create', { title: 'Damaged' })).body;
    const first = nextSave(story, [passage('One.')]);
    await post('/manuscripts/save', first);
    const second = nextSave({ id: story.id, revision: first.chat[0].manuscript.revision, chat: first.chat }, [passage('One.'), passage('Two.')]);
    await post('/manuscripts/save', second);
    fs.writeFileSync(fileOf(directories, story.id), '{"chat_metadata":{}');

    const read = await post('/manuscripts/get', { id: story.id });
    assert.equal(read.status, 422);
    assert.equal(read.body.code, 'STORY_DAMAGED');
    assert.deepEqual(read.body.previous.chat, first.chat);
    assert.equal(read.body.previous.title, 'Damaged');
    const refused = await post('/manuscripts/save', nextSave({ id: story.id, revision: second.chat[0].manuscript.revision, chat: second.chat }, [passage('Three.')], { allowShrink: true }));
    assert.equal(refused.status, 422);
    assert.equal(fs.readFileSync(fileOf(directories, story.id), 'utf8'), '{"chat_metadata":{}');
    const copy = await post('/manuscripts/duplicate', { id: story.id });
    assert.equal(copy.status, 200);
    assert.deepEqual((await post('/manuscripts/get', { id: copy.body.story.id })).body.story.chat.slice(1), first.chat.slice(1));

    fs.rmSync(path.join(folderOf(directories, story.id), 'manuscript.previous.jsonl'));
    const alone = await post('/manuscripts/get', { id: story.id });
    assert.equal(alone.status, 422);
    assert.equal(alone.body.previous, undefined);
    assert.equal((await post('/manuscripts/list')).body.stories.length, 2, 'a damaged story stays in the list');
});

test('a server stopped in the middle of saving leaves a whole story behind', async t => {
    const directories = userRoot(t);
    const module = new URL('../src/story-studio/manuscripts.js', import.meta.url).href;
    const code = `
        import crypto from 'node:crypto';
        const { createManuscript, saveManuscript } = await import(${JSON.stringify(module)});
        const directories = ${JSON.stringify(directories)};
        let story = createManuscript(directories, { title: 'Crash' });
        const mes = 'Rain. '.repeat(200000);
        process.stdout.write(story.id);
        for (let index = 0; ; index += 1) {
            const chat = structuredClone(story.chat);
            chat[0].manuscript.revision = crypto.randomUUID();
            chat[1] = { mes: mes + index };
            const saved = saveManuscript(directories, { id: story.id, revision: story.revision, chat });
            story = { ...story, revision: saved.revision, chat };
        }`;
    for (const delay of [60, 95, 140]) {
        const child = spawn(process.execPath, ['--input-type=module', '-e', code], { stdio: ['ignore', 'pipe', 'inherit'] });
        const [id] = await once(child.stdout, 'data');
        await new Promise(resolve => setTimeout(resolve, delay));
        child.kill('SIGKILL');
        await once(child, 'exit');
        const { readManuscript } = await import('../src/story-studio/manuscripts.js');
        const story = readManuscript(directories, String(id));
        assert.ok(story.chat.length === 1 || /Rain\. \d+$/.test(story.chat[1].mes), 'either the old or the new story, complete');
    }
});

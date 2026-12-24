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
import { initialiseRoleplayAccount, roleplayAccountBase } from '../src/roleplay-store.js';
import { MANUSCRIPT_MAX_BYTES } from '../src/story-studio/manuscripts.js';
import { fixture } from './roleplay-transactions-fixture.js';

function userRoot(t, handle = 'owner') {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'neconyan-manuscripts-'));
    const root = path.join(base, handle);
    fs.mkdirSync(root, { recursive: true });
    t.after(() => fs.rmSync(base, { recursive: true, force: true }));
    return { root, backups: path.join(root, 'backups'), worlds: path.join(root, 'worlds') };
}

async function server(t, directories, { signedIn = true, handle = 'owner' } = {}) {
    const app = express();
    app.use('/api/story-studio/manuscripts/save', express.json({ limit: '9mb' }));
    app.use('/api/story-studio/manuscripts/import', express.json({ limit: '16mb' }));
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
    const first = userRoot(t, 'owner');
    const second = userRoot(t, 'other');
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

const bookOf = (directories, name) => path.join(directories.worlds, `${name}.json`);
const storyFolders = directories => fs.readdirSync(path.join(directories.root, 'story-studio', 'manuscripts'));
const lorebooks = directories => fs.readdirSync(directories.worlds).filter(name => name.endsWith('.json')).sort();

/** A saved story linked to a lorebook. `bookFor(id)` names it; no `lore` leaves its file out. */
async function linkedStory(post, directories, { bookFor = id => `Chat Book ${id}`, lore = 'The lamp has been out for years.', cast, prose = 'Rain.' } = {}) {
    fs.mkdirSync(directories.worlds, { recursive: true });
    const { story } = (await post('/manuscripts/create', { title: 'Lamp' })).body;
    const book = bookFor(story.id);
    if (lore) fs.writeFileSync(bookOf(directories, book), `${JSON.stringify({ entries: { 0: { uid: 0, key: ['lamp'], content: lore } }, extra: 'kept' }, null, 1)}\n`);
    const request = nextSave(story, [passage(prose)]);
    request.chat[0].chat_metadata.world_info = book;
    if (cast) request.chat[0].chat_metadata.story_mode.cast = cast;
    assert.equal((await post('/manuscripts/save', request)).status, 200);
    return { id: story.id, book, header: request.chat[0], revision: request.chat[0].manuscript.revision, chat: request.chat };
}

for (const [account, open] of [
    ['a new account', t => userRoot(t)],
    ['an account with saved chats', t => {
        const { directories } = fixture(t).scope;
        assert.ok(roleplayAccountBase(directories), 'this account has the file lock');
        return directories;
    }],
]) {
    for (const cast of [undefined, { version: 1, story: 'first', people: [{ id: 'p_1', name: 'Mara', presence: 'mentioned', privateNotes: 'Knows.' }] }]) {
        test(`a duplicate gets its own copy of the lorebook in ${account}, ${cast ? 'with' : 'without'} a cast`, async t => {
            const directories = open(t);
            directories.worlds ??= path.join(directories.root, 'worlds');
            const post = await server(t, directories);
            const { id, book } = await linkedStory(post, directories, { cast });
            const before = [fs.readFileSync(fileOf(directories, id)), fs.readFileSync(bookOf(directories, book))];
            const known = lorebooks(directories);

            const { status, body } = await post('/manuscripts/duplicate', { id });
            assert.equal(status, 200);
            const metadata = (await post('/manuscripts/get', { id: body.story.id })).body.story.chat[0].chat_metadata;
            assert.equal(metadata.world_info, `Chat Book ${body.story.id}`);
            assert.deepEqual(metadata.story_mode.cast, cast);
            assert.deepEqual(lorebooks(directories), [...known, `${metadata.world_info}.json`].sort());
            assert.deepEqual(fs.readFileSync(bookOf(directories, metadata.world_info)), before[1]);

            fs.writeFileSync(bookOf(directories, metadata.world_info), '{"entries":{}}');
            assert.deepEqual(fs.readFileSync(fileOf(directories, id)), before[0]);
            assert.deepEqual(fs.readFileSync(bookOf(directories, book)), before[1]);
        });
    }
}

test('a duplicate of a story with no lorebook, or with its lorebook file gone, starts with none', async t => {
    const directories = userRoot(t);
    directories.worlds = path.join(directories.root, 'worlds');
    const post = await server(t, directories);
    const { story } = (await post('/manuscripts/create', { title: 'Plain' })).body;
    const plain = (await post('/manuscripts/duplicate', { id: story.id })).body.story;
    assert.equal(fs.existsSync(directories.worlds), false);
    const gone = await linkedStory(post, directories, { lore: '' });
    const before = fs.readFileSync(fileOf(directories, gone.id));
    const copy = (await post('/manuscripts/duplicate', { id: gone.id })).body.story;
    for (const id of [plain.id, copy.id]) {
        assert.equal(Object.hasOwn((await post('/manuscripts/get', { id })).body.story.chat[0].chat_metadata, 'world_info'), false);
    }
    assert.deepEqual(lorebooks(directories), []);
    assert.deepEqual(fs.readFileSync(fileOf(directories, gone.id)), before);
});

test('a duplicate never writes over a lorebook that already has its name', async t => {
    const directories = userRoot(t);
    directories.worlds = path.join(directories.root, 'worlds');
    const post = await server(t, directories);
    const { id } = await linkedStory(post, directories);
    const random = crypto.randomBytes;
    t.mock.method(crypto, 'randomBytes', (size, ...rest) => (size === 8 ? Buffer.from('abcdef0123456789', 'hex') : random(size, ...rest)));
    fs.writeFileSync(bookOf(directories, 'Chat Book ms_abcdef0123456789'), 'someone else\'s');
    const copy = (await post('/manuscripts/duplicate', { id })).body.story;
    assert.equal(copy.id, 'ms_abcdef0123456789');
    const { world_info: name } = (await post('/manuscripts/get', { id: copy.id })).body.story.chat[0].chat_metadata;
    assert.equal(name, 'Chat Book ms_abcdef0123456789 2');
    assert.equal(fs.existsSync(bookOf(directories, name)), true);
    assert.equal(fs.readFileSync(bookOf(directories, 'Chat Book ms_abcdef0123456789'), 'utf8'), 'someone else\'s');
});

test('a lorebook linked by hand, or by an earlier duplicate, stays shared', async t => {
    const directories = userRoot(t);
    directories.worlds = path.join(directories.root, 'worlds');
    const post = await server(t, directories);
    for (const book of ['The Harbour', 'Chat Book ms_0123456789abcdef', 'Chat Book notes']) {
        const { id } = await linkedStory(post, directories, { bookFor: () => book });
        const known = lorebooks(directories);
        const copy = (await post('/manuscripts/duplicate', { id })).body.story;
        assert.equal((await post('/manuscripts/get', { id: copy.id })).body.story.chat[0].chat_metadata.world_info, book);
        assert.deepEqual(lorebooks(directories), known);
    }
});

test('a duplicate that fails part way leaves no story and no lorebook behind', async t => {
    const directories = userRoot(t);
    directories.worlds = path.join(directories.root, 'worlds');
    const post = await server(t, directories);
    const refused = async (id, status) => {
        const before = [storyFolders(directories), lorebooks(directories), fs.readFileSync(fileOf(directories, id))];
        assert.equal((await post('/manuscripts/duplicate', { id })).status, status);
        assert.deepEqual([storyFolders(directories), lorebooks(directories), fs.readFileSync(fileOf(directories, id))], before);
    };

    const full = await linkedStory(post, directories);
    const request = nextSave(full, [passage('')]);
    request.chat[1].mes = 'a'.repeat(MANUSCRIPT_MAX_BYTES - Buffer.byteLength(textOf(request.chat)));
    assert.equal((await post('/manuscripts/save', request)).status, 200);
    await refused(full.id, 413);

    const unreadable = await linkedStory(post, directories, { lore: '' });
    fs.mkdirSync(bookOf(directories, unreadable.book));
    await refused(unreadable.id, 500);

    const { id } = await linkedStory(post, directories);
    const sidecars = path.join(directories.root, 'story-studio', 'standalone');
    const locator = { scope: 'standalone', chatId: id };
    const { revisions } = (await post('/state/get', locator)).body.state;
    assert.equal((await post('/state/save', { ...locator, patch: { archive: [{ id: 'cut', originalIndex: 0, text: 'A cut line' }] }, expectedRevisions: revisions })).status, 200);
    const [sidecar] = fs.readdirSync(sidecars);
    fs.rmSync(path.join(sidecars, sidecar), { recursive: true });
    fs.mkdirSync(path.join(sidecars, sidecar));
    await refused(id, 500);
    assert.deepEqual(fs.readdirSync(sidecars), [sidecar]);
});

const imported = (extra = {}) => ({
    title: 'The Harbour',
    metadata: { story_mode: { outline: [], beats: [], cast: { version: 1, people: [{ id: 'p_1', name: 'Coco', presence: 'mentioned', loreUid: 0 }] } } },
    passages: [passage('The tide went out.'), passage('Coco waited.')],
    lorebook: { entries: { 0: { uid: 0, key: ['Coco'], comment: 'Coco', content: 'The harbour cat.' } } },
    state: {
        archive: [{ id: 'cut', originalIndex: 1, text: 'A cut line' }],
        ideas: { version: 1, items: [idea('i_1', 'A storm')] },
    },
    ...extra,
});
const idea = (id, title) => ({
    id, kind: 'idea', topic: '', title, text: '', parentId: null, status: 'chosen', pinned: false, source: 'writer',
    premise: '', anchor: 1, usedAs: [], createdAt: 1, updatedAt: 1,
});
const sidecarFiles = directories => {
    const folder = path.join(directories.root, 'story-studio', 'standalone');
    return fs.existsSync(folder) ? fs.readdirSync(folder) : [];
};

for (const [account, open] of [
    ['a new account', t => userRoot(t)],
    ['an account with saved chats', t => fixture(t).scope.directories],
]) {
    test(`a story from a file brings its people, lorebook, ideas and archive in ${account}`, async t => {
        const directories = open(t);
        directories.worlds ??= path.join(directories.root, 'worlds');
        const post = await server(t, directories);
        const other = await linkedStory(post, directories);
        const before = [fs.readFileSync(fileOf(directories, other.id)), fs.readFileSync(bookOf(directories, other.book))];

        const body = imported();
        body.metadata.world_info = other.book;
        const { status, body: answer } = await post('/manuscripts/import', body);
        assert.equal(status, 200, JSON.stringify(answer));
        assert.equal(answer.story.title, 'The Harbour');
        assert.equal(Object.hasOwn(answer.story, 'chat'), false);

        const { story } = (await post('/manuscripts/get', { id: answer.story.id })).body;
        assert.deepEqual(story.chat.slice(1).map(message => message.mes), ['The tide went out.', 'Coco waited.']);
        const metadata = story.chat[0].chat_metadata;
        assert.equal(metadata.world_info, `Chat Book ${story.id}`, 'a lorebook named in the file is never linked');
        assert.equal(metadata.story_mode.enabled, true);
        assert.equal(metadata.story_mode.cast.story, story.id, 'the new story owns its people from the start');
        assert.deepEqual(JSON.parse(fs.readFileSync(bookOf(directories, metadata.world_info), 'utf8')), body.lorebook);
        const { state } = (await post('/state/get', { scope: 'standalone', chatId: story.id })).body;
        assert.deepEqual(state.ideas, body.state.ideas);
        assert.equal(state.archive[0].text, 'A cut line');
        assert.deepEqual([fs.readFileSync(fileOf(directories, other.id)), fs.readFileSync(bookOf(directories, other.book))], before);
    });
}

test('a story from a file never takes the title or the files of a story already here', async t => {
    const directories = userRoot(t);
    directories.worlds = path.join(directories.root, 'worlds');
    const post = await server(t, directories);
    const titles = [];
    for (let time = 0; time < 3; time++) titles.push((await post('/manuscripts/import', imported({ title: time ? 'the harbour' : 'The Harbour' }))).body.story.title);
    assert.deepEqual(titles, ['The Harbour', 'the harbour 2', 'the harbour 3']);
    const long = 'x'.repeat(200);
    assert.equal((await post('/manuscripts/import', imported({ title: long }))).body.story.title, long);
    assert.equal((await post('/manuscripts/import', imported({ title: long }))).body.story.title, `${'x'.repeat(198)} 2`);
    assert.equal(storyFolders(directories).length, 5);
    assert.equal(lorebooks(directories).length, 5);
    assert.equal(sidecarFiles(directories).length, 5);
});

test('a story from a file that cannot be written whole leaves nothing behind', async t => {
    const directories = userRoot(t);
    directories.worlds = path.join(directories.root, 'worlds');
    fs.mkdirSync(directories.worlds);
    const post = await server(t, directories);
    await linkedStory(post, directories);
    const refused = async (body, status, code) => {
        const before = [storyFolders(directories), lorebooks(directories), sidecarFiles(directories)];
        const answer = await post('/manuscripts/import', body);
        assert.equal(answer.status, status, JSON.stringify(answer.body));
        if (code) assert.equal(answer.body.code, code);
        assert.deepEqual([storyFolders(directories), lorebooks(directories), sidecarFiles(directories)], before);
    };
    const invalid = 'STORY_STUDIO_INVALID_REQUEST';
    await refused({}, 400, invalid);
    await refused(imported({ passages: [{ text: 'No prose here' }] }), 400, invalid);
    await refused(imported({ lorebook: { entries: { 0: { uid: 4, content: '' } } } }), 400, invalid);
    await refused(imported({ lorebook: { entries: { __proto__x: { uid: 0, content: '' } } } }), 400, invalid);
    await refused(imported({ state: { characterChats: [] } }), 400, invalid);
    await refused(imported({ state: { archive: 'none' } }), 400);
    await refused(imported({ state: { ideas: { version: 1, items: [{ ...idea('i_1', 'Long'), text: 'x'.repeat(9000) }] } } }), 413, 'STORY_IDEAS_TOO_LARGE');
    const crowd = imported();
    crowd.metadata.story_mode.cast.people[0].looks = 'x'.repeat(300 * 1024);
    await refused(crowd, 413, 'STORY_CAST_TOO_LARGE');
    // The prose is measured last, when the lorebook and the ideas are already on disk.
    await refused(imported({ passages: [passage('a'.repeat(MANUSCRIPT_MAX_BYTES))] }), 413, 'STORY_TOO_LARGE');

    const sidecars = path.join(directories.root, 'story-studio', 'standalone');
    fs.rmSync(sidecars, { recursive: true, force: true });
    fs.writeFileSync(sidecars, 'in the way');
    const before = [storyFolders(directories), lorebooks(directories)];
    assert.equal((await post('/manuscripts/import', imported())).status, 500);
    assert.deepEqual([storyFolders(directories), lorebooks(directories)], before);
    assert.equal((await post('/manuscripts/import', imported(), 'someone-else')).status, 409);
    assert.deepEqual([storyFolders(directories), lorebooks(directories)], before);
});

/** A linked story of three passages with headings, beats, a person, an idea and archived text around the second one. */
async function storyToBranch(post, directories) {
    const story = await linkedStory(post, directories, { cast: { version: 1, story: 'first', people: [{ id: 'p_1', name: 'Coco', presence: 'mentioned', loreUid: 0, privateNotes: 'Knows.' }] } });
    const request = nextSave(story, [passage('Rain.'), passage('The lamp went out.'), passage('Morning.')]);
    Object.assign(request.chat[0].chat_metadata.story_mode, {
        outline: [{ id: 'o_1', kind: 'chapter', anchor: 0, title: 'One' }, { id: 'o_2', kind: 'chapter', anchor: 2, title: 'Two' }],
        beats: [
            { id: 'b_1', anchor: 0, text: 'Dark', status: 'done', written: 1, accepted: true },
            { id: 'b_2', anchor: 1, text: 'Dawn', status: 'done', written: 2, accepted: true },
            { id: 'b_3', anchor: 2, text: 'Noon', status: 'pending', written: null },
        ],
    });
    assert.equal((await post('/manuscripts/save', request)).status, 200);
    const locator = { scope: 'standalone', chatId: story.id };
    const { revisions } = (await post('/state/get', locator)).body.state;
    const patch = {
        archive: [{ id: 'early', originalIndex: 1, text: 'A cut line' }, { id: 'late', originalIndex: 3, text: 'A later cut' }],
        ideas: { version: 1, items: [idea('i_1', 'A storm'), idea('i_2', 'A calm')] },
    };
    assert.equal((await post('/state/save', { ...locator, patch, expectedRevisions: revisions })).status, 200);
    return story;
}

/** Every file of an account with its bytes. */
function everyFile(directories) {
    return Object.fromEntries(fs.readdirSync(directories.root, { recursive: true, withFileTypes: true })
        .filter(entry => entry.isFile()).map(entry => path.join(entry.parentPath, entry.name)).sort()
        .map(name => [name, fs.readFileSync(name, 'base64')]));
}

test('a branch keeps the story up to its passage with a lorebook, people and ideas of its own, and the source keeps every byte', async t => {
    const directories = userRoot(t);
    directories.worlds = path.join(directories.root, 'worlds');
    const post = await server(t, directories);
    const { id, book } = await storyToBranch(post, directories);
    const before = everyFile(directories);

    const { status, body } = await post('/manuscripts/branch', { id, mesId: 1, label: 'The lamp went out.' });
    assert.equal(status, 200);
    assert.equal(body.story.title, 'Lamp - branch');
    assert.equal(Object.hasOwn(body.story, 'chat'), false);
    const { chat } = (await post('/manuscripts/get', { id: body.story.id })).body.story;
    assert.deepEqual(chat.slice(1).map(item => item.mes), ['Rain.', 'The lamp went out.']);
    const metadata = chat[0].chat_metadata;
    assert.equal(metadata.world_info, `Chat Book ${body.story.id}`);
    assert.equal(fs.readFileSync(bookOf(directories, metadata.world_info), 'utf8'), fs.readFileSync(bookOf(directories, book), 'utf8'));
    const { outline, beats, cast, timeline } = metadata.story_mode;
    assert.deepEqual(outline.map(item => item.id), ['o_1']);
    assert.deepEqual(beats, [
        { id: 'b_1', anchor: 0, text: 'Dark', status: 'done', written: 1, accepted: true },
        { id: 'b_2', anchor: 1, text: 'Dawn', status: 'pending', written: null },
    ]);
    assert.equal(cast.people[0].privateNotes, 'Knows.');
    assert.deepEqual([timeline.parentChatId, timeline.forkMesId, timeline.forkLabel], [id, 1, 'The lamp went out.']);
    const { state } = (await post('/state/get', { scope: 'standalone', chatId: body.story.id })).body;
    assert.deepEqual(state.ideas.items.map(item => item.id), ['i_1', 'i_2']);
    assert.ok(state.archive.some(item => item.id === 'early'));
    assert.equal(state.archive.some(item => item.id === 'late'), false);

    const second = (await post('/manuscripts/branch', { id: body.story.id, mesId: 0, label: 'Rain.' })).body.story;
    assert.equal(second.title, 'Lamp - branch 2', 'a branch never takes a title already in use');
    const listed = (await post('/manuscripts/timelines')).body.stories;
    assert.deepEqual(Object.fromEntries(listed.map(item => [item.id, item.timeline?.parentChatId ?? null])), { [id]: null, [body.story.id]: id, [second.id]: body.story.id });

    const after = everyFile(directories);
    for (const [name, bytes] of Object.entries(before)) assert.equal(after[name], bytes, name);
});

test('a branch that cannot be made whole leaves nothing behind', async t => {
    const directories = userRoot(t);
    directories.worlds = path.join(directories.root, 'worlds');
    const post = await server(t, directories);
    const { id } = await storyToBranch(post, directories);
    const refused = async (body, status, account) => {
        const before = everyFile(directories);
        assert.equal((await post('/manuscripts/branch', body, account)).status, status);
        assert.deepEqual(everyFile(directories), before);
    };
    for (const mesId of [3, -1, 0.5, '1', undefined]) await refused({ id, mesId }, 400);
    await refused({ id: 'ms_0000000000000000', mesId: 0 }, 404);
    await refused({ id, mesId: 1 }, 409, 'someone-else');

    const rename = fs.renameSync;
    const failing = pattern => t.mock.method(fs, 'renameSync', (from, to) => {
        if (pattern.test(String(to))) throw new Error('disk full');
        return rename(from, to);
    });
    for (const pattern of [/worlds/, /story-studio\.json$/, /manuscript\.jsonl$|manuscripts\/ms_[0-9a-f]+$|meta\.json$/]) {
        const mocked = failing(pattern);
        await refused({ id, mesId: 1 }, 500);
        assert.ok(mocked.mock.calls.some(call => call.error), `${pattern} was reached`);
        mocked.mock.restore();
    }

    fs.writeFileSync(fileOf(directories, id), 'damaged');
    await refused({ id, mesId: 1 }, 422);
});

test('delete moves the story to the Litterbox and removes it with its saved working data', async t => {
    const directories = userRoot(t);
    initialiseRoleplayAccount({ owner: 'owner', directories });
    const post = await server(t, directories);
    const { story } = (await post('/manuscripts/create', { title: '../Lamp & light' })).body;
    await post('/manuscripts/save', nextSave(story, [passage('Rain.')]));
    const locator = { scope: 'standalone', chatId: story.id };
    const state = (await post('/state/get', locator)).body.state;
    await post('/state/save', { ...locator, patch: { archive: [{ id: 'cut', originalIndex: 0, text: 'A cut line' }] }, expectedRevisions: state.revisions });
    const sidecars = path.join(directories.root, 'story-studio', 'standalone');
    assert.equal(fs.readdirSync(sidecars).length, 1);

    const removed = await post('/manuscripts/delete', { id: story.id });
    assert.equal(removed.status, 200);
    assert.equal(typeof removed.body.litterbox?.id, 'string');
    assert.equal(removed.body.story?.backup, null);
    assert.equal(fs.existsSync(folderOf(directories, story.id)), false);
    assert.deepEqual(fs.readdirSync(sidecars), []);
    assert.equal(fs.existsSync(directories.backups) ? fs.readdirSync(directories.backups).length : 0, 0);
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

test('the casts of other stories are read without changing them, and one damaged story does not hide the rest', async t => {
    const directories = userRoot(t);
    directories.worlds = path.join(directories.root, 'worlds');
    const post = await server(t, directories);
    assert.deepEqual((await post('/manuscripts/casts')).body.stories, []);
    await post('/manuscripts/create', { title: 'Nobody here' });
    const whole = (await post('/manuscripts/import', imported())).body.story;
    const damaged = (await post('/manuscripts/import', imported({ title: 'Torn' }))).body.story;
    const lost = (await post('/manuscripts/import', imported({ title: 'Lost' }))).body.story;
    const { story } = (await post('/manuscripts/get', { id: damaged.id })).body;
    assert.equal((await post('/manuscripts/save', nextSave(story, [passage('One.'), passage('Two.'), passage('Three.')]))).status, 200);
    fs.writeFileSync(fileOf(directories, damaged.id), '{"chat_metadata":{');
    fs.writeFileSync(fileOf(directories, lost.id), 'not a story');
    fs.rmSync(path.join(folderOf(directories, lost.id), 'manuscript.previous.jsonl'), { force: true });

    const bytes = () => [whole, damaged, lost].map(item => fs.readdirSync(folderOf(directories, item.id)).sort()
        .map(name => [name, fs.readFileSync(path.join(folderOf(directories, item.id), name), 'utf8')]));
    const before = bytes();
    const { status, body } = await post('/manuscripts/casts');
    assert.equal(status, 200, JSON.stringify(body));
    assert.deepEqual(body.stories.map(item => item.title).sort(), ['The Harbour', 'Torn']);
    for (const item of body.stories) {
        assert.deepEqual(Object.keys(item).sort(), ['id', 'people', 'title', 'updated']);
        assert.deepEqual(item.people.map(person => person.name), ['Coco']);
    }
    assert.deepEqual(bytes(), before);

    const stranger = await server(t, userRoot(t));
    assert.deepEqual((await stranger('/manuscripts/casts')).body.stories, []);
    assert.equal((await post('/manuscripts/casts', {}, 'someone-else')).status, 409);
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

test('a story\'s lorebook link moves, goes and comes back without touching anything else in it', async t => {
    const directories = { ...userRoot(t) };
    directories.worlds = path.join(directories.root, 'worlds');
    const post = await server(t, directories);
    const people = { version: 1, people: [{ id: 'kuro', name: 'Kuro', privateNotes: 'Only for me', loreUid: 0 }] };
    const story = await linkedStory(post, directories, { bookFor: () => 'Harbour', cast: people, prose: 'Kuro lit the lamp.' });
    const plain = (await post('/manuscripts/create', { title: 'Plain' })).body.story;
    const listed = async () => (await post('/manuscripts/lorebooks')).body.stories;
    const link = async (id, from, to) => (await post('/manuscripts/lorebook', { id, from, to })).body.story;
    const read = async id => (await post('/manuscripts/get', { id })).body.story.chat;
    const book = fs.readFileSync(bookOf(directories, 'Harbour'));
    assert.deepEqual(await listed(), [{ id: story.id, title: 'Lamp', lorebook: 'Harbour' }]);

    for (const [from, to] of [['Harbour', 'Old harbour'], ['Old harbour', ''], ['', 'Harbour']]) {
        assert.deepEqual(await link(story.id, from, to), { id: story.id, title: 'Lamp', lorebook: to, changed: true });
        const [header, ...passages] = await read(story.id);
        assert.equal(header.chat_metadata.world_info, to || undefined);
        assert.equal(Object.hasOwn(header.chat_metadata, 'world_info'), Boolean(to));
        assert.deepEqual({ ...header.chat_metadata, world_info: 'Harbour' }, story.header.chat_metadata);
        assert.equal(textOf(passages), textOf(story.chat.slice(1)));
    }
    assert.deepEqual(fs.readFileSync(bookOf(directories, 'Harbour')), book);

    const kept = fs.readFileSync(fileOf(directories, story.id));
    assert.deepEqual(await link(story.id, '', 'Another'), { id: story.id, title: 'Lamp', lorebook: 'Harbour', changed: false });
    assert.deepEqual(await link(story.id, 'Elsewhere', ''), { id: story.id, title: 'Lamp', lorebook: 'Harbour', changed: false });
    assert.equal((await post('/manuscripts/lorebook', { id: story.id, from: 'Harbour' })).status, 400);
    assert.equal((await post('/manuscripts/lorebook', { id: 'ms_0000000000000000', from: '', to: 'Harbour' })).status, 404);
    assert.equal((await post('/manuscripts/lorebook', { id: story.id, from: 'Harbour', to: '' }, 'someone-else')).status, 409);
    assert.deepEqual(fs.readFileSync(fileOf(directories, story.id)), kept);

    fs.writeFileSync(fileOf(directories, plain.id), 'not a story');
    assert.equal((await post('/manuscripts/lorebook', { id: plain.id, from: '', to: 'Harbour' })).status, 422);
    assert.equal(fs.readFileSync(fileOf(directories, plain.id), 'utf8'), 'not a story');
    assert.deepEqual((await listed()).map(item => item.id), [story.id]);
});

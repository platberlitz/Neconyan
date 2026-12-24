import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import express from 'express';
import { fixture } from './roleplay-transactions-fixture.js';
import { PASSAGES, blankStoryServer, emptyAccount, fileBytes, passage, storyFolder } from './mewmory-blank-story-fixture.js';
import { MODEL_FIELDS, newPerson, renderCastEntry } from '../public/scripts/extensions/third-party/Neconyan-Story-Mode/src/cast-model.js';

const { captureRoleplayWorldInfo } = await import('../src/generation/world-info.js');
const { captureRoleplaySource } = await import('../src/generation/roleplay-source.js');
const { admitRoleplayJob } = await import('../src/roleplay-jobs.js');
const { getJob, releaseJob } = await import('../src/jobs/store.js');
const { runRoleplayReplyJob } = await import('../src/generation/roleplay-execution.js');
const { router: chatsRouter } = await import('../src/endpoints/chats.js');
const { router: storyStudioRouter, readStoryStudioState, saveStoryStudioState } = await import('../src/endpoints/story-studio.js');
const defaultChatPreset = JSON.parse(fs.readFileSync(new URL('./fixtures/openai-default-preset.json', import.meta.url), 'utf8'));

const SOURCE_ROOT = new URL('../src/', import.meta.url);
const PRIVATE = 'SENTINEL-PRIVATE-NOTE';
const SECRET = 'SENTINEL-SECRET';

/** An Off person with a different sentinel in every field, the name included. */
function offPerson() {
    return newPerson({
        name: 'SENTINEL-OFF-NAME', aliases: ['SENTINEL-OFF-ALIAS'], presence: 'off', privateNotes: 'SENTINEL-OFF-PRIVATE',
        ...Object.fromEntries(MODEL_FIELDS.map(field => [field, `SENTINEL-OFF-${field}`])),
    });
}

function castOf(people) {
    return { version: 1, people: people.map((person, uid) => ({ ...person, loreUid: uid })) };
}

function bookOf(cast) {
    return {
        entries: Object.fromEntries(cast.people.map(person => [person.loreUid, {
            uid: person.loreUid, position: 0, order: 100, probability: 100, useProbability: true, selective: true,
            selectiveLogic: 0, ...renderCastEntry(person),
        }])),
    };
}

/** Runs one server-owned reply for a card story and returns everything the model was sent, as text. */
async function serverReply(f, cast, prose) {
    const book = 'Chat Book Source';
    f.records[0].chat_metadata = { world_info: book, story_mode: { enabled: true, cast } };
    f.records[1] = { ...f.records[1], mes: prose, extra: {} };
    fs.writeFileSync(f.filename, f.records.map(record => JSON.stringify(record)).join('\n'));
    f.scope.directories.worlds = path.join(f.scope.directories.root, 'worlds');
    fs.mkdirSync(f.scope.directories.worlds, { recursive: true });
    fs.writeFileSync(path.join(f.scope.directories.worlds, `${book}.json`), JSON.stringify(bookOf(cast)));
    fs.writeFileSync(path.join(f.scope.directories.root, 'settings.json'), JSON.stringify({
        world_info_settings: { world_info_budget: 100, world_info_depth: 4 },
    }));
    const account = { accountId: f.scope.accountId, dataEpoch: f.scope.dataEpoch };
    const source = captureRoleplaySource(f.scope, { locator: f.locator });
    const worldInfo = captureRoleplayWorldInfo(f.scope, account, source, { avatar: 'Nova.png', maxContext: 2000 });
    assert.deepEqual(worldInfo.names.chat, [book], 'the server reads this story\'s own lorebook');
    const { jobId } = admitRoleplayJob(f.scope, account, {
        operationKey: crypto.randomUUID(), effect: 'append', source,
        request: { binding: { profileId: 'saved', fingerprint: 'bound' }, serverPrompt: true, messages: [],
            maxTokens: 20, characterName: 'Nova', worldInfo },
    });
    releaseJob(f.scope.directories, jobId);
    let sent;
    await runRoleplayReplyJob({ job: getJob(f.scope.directories, jobId), directories: f.scope.directories,
        owner: f.scope.owner, signal: new AbortController().signal }, {
        contextLimit: () => 4096,
        promptBackend: () => ({ backend: 'chat', preset: defaultChatPreset }),
        generate: async ({ beforeDispatch, ...request }) => {
            beforeDispatch();
            // Only what goes to the provider. The job's own bookkeeping holds the whole chat file and stays on the server.
            const { messages, preparedText, preparedMessages, functionTools, rawOptions, modelOverride, overridePayload } = request;
            assert.ok(messages.length > 0);
            sent = JSON.stringify({ messages, preparedText, preparedMessages, functionTools, rawOptions, modelOverride, overridePayload });
            return { text: 'And so it went.' };
        },
    });
    assert.ok(sent, 'the job reached the model');
    return sent;
}

test('a server-owned reply gets the people who are mentioned, never Private notes and never anyone Off', async t => {
    const cast = castOf([
        newPerson({ name: 'Mara', aliases: ['the ferrywoman'], role: 'Rows the night boat', secret: SECRET, privateNotes: PRIVATE }),
        newPerson({ name: 'Tolly', role: 'Keeps the lamps', presence: 'always', privateNotes: PRIVATE }),
        newPerson({ name: 'Bram', role: 'Sells rope at the pier', privateNotes: PRIVATE }),
        offPerson(),
    ]);
    const sent = await serverReply(fixture(t), cast, 'Mara pushed off from the bank.');
    assert.ok(sent.includes('Rows the night boat'), 'a mentioned person is sent');
    assert.ok(sent.includes(SECRET), 'a Secret goes with the person');
    assert.ok(sent.includes('Keeps the lamps'), 'Always is sent without a mention');
    assert.ok(!sent.includes('Sells rope at the pier'), 'nobody mentioned Bram');
    assert.ok(!sent.includes(PRIVATE));
    assert.ok(!sent.includes('SENTINEL-OFF'));
});

test('an alias brings someone in on the server too, and a mention does not bring back someone Off', async t => {
    const cast = castOf([
        newPerson({ name: 'Mara', aliases: ['the ferrywoman'], role: 'Rows the night boat', privateNotes: PRIVATE }),
        newPerson({ name: 'Quill', role: 'SENTINEL-OFF-role', presence: 'off', privateNotes: PRIVATE }),
    ]);
    const sent = await serverReply(fixture(t), cast, 'Quill waved to the ferrywoman.');
    assert.ok(sent.includes('Rows the night boat'));
    assert.ok(sent.includes('Quill waved'), 'a name in the prose is part of the story');
    assert.ok(!sent.includes('SENTINEL-OFF'));
    assert.ok(!sent.includes(PRIVATE));
});

test('no server code reads the cast except the size check and the blank story files, and nothing that writes a reply can list it', () => {
    const files = fs.readdirSync(SOURCE_ROOT, { recursive: true }).map(String).filter(file => file.endsWith('.js'));
    const text = file => fs.readFileSync(new URL(file.split(path.sep).join('/'), SOURCE_ROOT), 'utf8');
    const named = pattern => files.filter(file => pattern.test(text(file))).map(file => file.split(path.sep).join('/')).sort();
    const readsCast = files.filter(file => /story_mode/.test(text(file)) && /\.cast\b/.test(text(file)));
    assert.deepEqual(readsCast.map(file => file.split(path.sep).join('/')).sort(), ['story-studio/cast-limits.js', 'story-studio/manuscripts.js']);
    assert.deepEqual(named(/cast-limits\.js'/), ['endpoints/chats.js', 'story-studio/manuscripts.js']);
    // The cast list for Copy from another story answers the writer's own request and has no other caller.
    assert.deepEqual(named(/listManuscriptCasts/), ['endpoints/story-studio.js', 'story-studio/manuscripts.js']);
    const uses = text('endpoints/story-studio.js').split('\n').filter(line => line.includes('listManuscriptCasts') && !line.trimStart().startsWith('assertManuscriptId'));
    assert.deepEqual(uses, ['route(\'/manuscripts/casts\', directories => listManuscriptCasts(directories), \'stories\');']);
    // Nothing that runs a reply reads blank story files. Litterbox stores and restores deleted copies without reading
    // them for a model, and Mewmory hands every reader the reduced story from standalone-source.js, without the cast,
    // the ideas or the notes; the tests below look at what it sends and saves.
    assert.deepEqual(named(/story-studio\/manuscripts\.js'/), ['account-search.js', 'endpoints/mewmory.js', 'endpoints/story-studio.js',
        'litterbox/story-kind.js', 'mewmory/standalone-source.js', 'mewmory/store.js', 'operations/import-stories.js']);
    assert.ok(!text('endpoints/mewmory.js').includes('readManuscript'));
    assert.ok(!/story_mode/.test(text('mewmory/store.js')));
});

async function listen(t, directories, handle) {
    const app = express();
    app.use(express.json({ limit: '9mb' }));
    app.use((request, _response, next) => { request.user = { profile: { handle }, directories }; next(); });
    app.use('/api/chats', chatsRouter);
    app.use('/api/story-studio', storyStudioRouter);
    const server = await new Promise(resolve => { const value = app.listen(0, '127.0.0.1', () => resolve(value)); });
    t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
    return async (route, body) => {
        const response = await fetch(`http://127.0.0.1:${server.address().port}/api${route}`, {
            method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Neconyan-Account': handle }, body: JSON.stringify(body),
        });
        return { status: response.status, body: await response.json(), evidence: JSON.parse(response.headers.get('X-Neconyan-Roleplay') || 'null') };
    };
}

/** Requests nobody can make from the app: each one is past a different limit. */
const tooMuch = () => ({
    'a text field': castOf([newPerson({ name: 'Mara', looks: 'a'.repeat(4097) })]),
    'a field in Thai': castOf([newPerson({ name: 'Mara', privateNotes: 'ก'.repeat(1366) })]),
    'a name': castOf([newPerson({ name: '🐈'.repeat(65) })]),
    'another name': castOf([newPerson({ name: 'Mara', aliases: ['b'.repeat(129)] })]),
    'the number of people': castOf(Array.from({ length: 61 }, (_, index) => newPerson({ name: `Person ${index}` }))),
    'the whole cast': castOf(Array.from({ length: 60 }, (_, index) => newPerson({ name: `Person ${index}`, looks: 'a'.repeat(4096), wants: 'b'.repeat(4096) }))),
});

for (const group of [false, true]) {
    test(`a ${group ? 'group' : 'card'} story keeps Private notes in its own save and refuses a cast past its limits`, async t => {
        const f = fixture(t, group);
        const post = await listen(t, f.scope.directories, f.scope.owner);
        const fields = group ? { id: f.locator.chat } : { avatar_url: f.locator.avatar, file_name: f.locator.chat };
        const route = name => `/chats${group ? '/group' : ''}/${name}`;
        const save = async cast => {
            const { evidence } = await post(route('get'), fields);
            const chat = structuredClone(f.records);
            chat[0].chat_metadata = { story_mode: { enabled: true, cast } };
            return post(route('save'), { ...fields, chat, deferBackup: true,
                roleplay: { account: evidence.account, operationKey: crypto.randomUUID(), source: evidence.source } });
        };
        assert.equal((await save(castOf([newPerson({ name: 'Mara', privateNotes: PRIVATE }), offPerson()]))).status, 200);
        const saved = fs.readFileSync(f.filename, 'utf8');
        assert.ok(saved.includes(PRIVATE));
        assert.ok(saved.includes('SENTINEL-OFF-NAME'));
        for (const [what, cast] of Object.entries(tooMuch())) {
            const refused = await save(cast);
            assert.equal(refused.status, 413, what);
            assert.equal(refused.body.code, 'STORY_CAST_TOO_LARGE', what);
            assert.equal(fs.readFileSync(f.filename, 'utf8'), saved, `${what}: the saved story is untouched`);
        }
    });
}

test('a blank story keeps its cast through Save and Duplicate and refuses a cast past its limits', async t => {
    const f = fixture(t);
    const post = await listen(t, f.scope.directories, f.scope.owner);
    const { story } = (await post('/story-studio/manuscripts/create', { title: 'The Ferry' })).body;
    const next = (current, cast) => {
        const header = structuredClone(current.chat[0]);
        header.manuscript.revision = crypto.randomUUID();
        header.chat_metadata.story_mode.cast = cast;
        return { id: story.id, revision: current.revision, chat: [header] };
    };
    const file = path.join(f.scope.directories.root, 'story-studio', 'manuscripts', story.id, 'manuscript.jsonl');
    const kept = castOf([newPerson({ name: 'Mara', privateNotes: PRIVATE }), offPerson()]);
    const first = next(story, kept);
    assert.equal((await post('/story-studio/manuscripts/save', first)).status, 200);
    const saved = fs.readFileSync(file, 'utf8');
    assert.ok(saved.includes(PRIVATE));
    const current = { chat: first.chat, revision: first.chat[0].manuscript.revision };
    for (const [what, cast] of Object.entries(tooMuch())) {
        const refused = await post('/story-studio/manuscripts/save', next(current, cast));
        assert.equal(refused.status, 413, what);
        assert.equal(refused.body.code, 'STORY_CAST_TOO_LARGE', what);
        assert.equal(fs.readFileSync(file, 'utf8'), saved, `${what}: the saved story is untouched`);
    }
    const copy = await post('/story-studio/manuscripts/duplicate', { id: story.id });
    assert.equal(copy.status, 200);
    const copyFile = path.join(f.scope.directories.root, 'story-studio', 'manuscripts', copy.body.story.id, 'manuscript.jsonl');
    const copied = JSON.parse(fs.readFileSync(copyFile, 'utf8').split('\n')[0]);
    assert.deepEqual(copied.chat_metadata.story_mode.cast, kept);
});

/** A told blank story with people, an idea of each kind and Mewmory on. */
async function storyWithSecrets(t, people, configure) {
    const directories = emptyAccount(t);
    const server = await blankStoryServer(t, directories, { configure });
    const { id } = await server.stories.create('The Ferry');
    const cast = castOf(people);
    const book = `Chat Book ${id}`;
    const bookFile = path.join(directories.worlds, book + '.json');
    fs.writeFileSync(bookFile, JSON.stringify(bookOf(cast)));
    const passages = [passage(PASSAGES.eyes), passage(PASSAGES.gift), passage('The rain begins.')];
    await server.stories.write(id, passages, { world_info: book, story_mode: { enabled: true, cast } });
    const locator = { scope: 'standalone', chatId: id };
    saveStoryStudioState(directories, locator, {
        archive: [{ id: 'cut', originalIndex: 0, text: 'SENTINEL-CUT' }],
        ideas: { version: 1, items: ['open', 'discarded'].map(status => ({ id: status, title: `SENTINEL-IDEA-${status}`, text: `SENTINEL-IDEA-TEXT-${status}`, status })) },
    }, readStoryStudioState(directories, locator).revisions);
    await server.stories.enable(id);
    const saved = () => Object.keys(fileBytes(storyFolder(directories, id))).filter(name => name.startsWith('mewmory'))
        .map(name => fs.readFileSync(path.join(storyFolder(directories, id), name), 'utf8')).join('\n');
    return { ...server, directories, id, passages, bookFile, saved };
}

test('Mewmory in a blank story reads the Cast entries, and never Private notes, anyone Off or an idea', async t => {
    const { must, stories, provider, id, passages, saved } = await storyWithSecrets(t, [
        newPerson({ name: 'Mara', role: 'Rows the night boat', secret: SECRET, privateNotes: PRIVATE }), offPerson(),
    ]);
    await stories.record(id, { checkpoint: true });
    const locator = stories.locator(id);
    const prepared = await stories.prepare(id, passages);
    assert.equal(prepared.status, 200, JSON.stringify(prepared.body));
    const answers = [prepared.body];
    for (const [route, body] of [['inspect', {}], ['recall', { query: 'Mara' }], ['search', { query: 'SENTINEL', mode: 'keyword' }],
        ['export', {}], ['export/markdown', {}]]) answers.push(await must(`/mewmory/${route}`, { locator, ...body }));
    provider.mode.reply = { choices: [{ message: { content: JSON.stringify({ answer: 'An archivist.', memories: [1] }) } }] };
    answers.push(await must('/mewmory/ask', { locator, question: 'Who is Mara?' }));
    const sent = JSON.stringify(provider.calls);
    assert.ok(sent.includes('Rows the night boat'), 'the entry of someone who is on is read');
    assert.ok(sent.includes('Mara accepts the gift'));
    for (const [what, text] of Object.entries({ 'sent to a model': sent, 'kept with the memories': saved(), 'given to the page or an export': JSON.stringify(answers) })) {
        assert.ok(text.length > 100, what);
        for (const sentinel of [PRIVATE, 'SENTINEL-OFF', 'SENTINEL-IDEA', 'SENTINEL-CUT']) assert.ok(!text.includes(sentinel), `${sentinel} was ${what}`);
    }
});

test('switching a person Off takes their entry out of what Mewmory keeps', async t => {
    const { stories, provider, id, bookFile, saved } = await storyWithSecrets(t, [newPerson({ name: 'Bram', role: 'Sells rope at the pier' })]);
    await stories.record(id);
    assert.ok(saved().includes('Sells rope at the pier'));
    const off = castOf([newPerson({ name: 'Bram', role: 'Sells rope at the pier', presence: 'off' })]);
    fs.writeFileSync(bookFile, JSON.stringify(bookOf(off)));
    await stories.inspect(id);
    assert.ok(!saved().includes('Sells rope at the pier'));
    provider.calls.length = 0;
    await stories.record(id);
    assert.ok(!JSON.stringify(provider.calls).includes('Sells rope at the pier'));
});

test('the writer\'s persona is not a character in a blank story', async t => {
    const { directories, stories, provider, id, saved } = await storyWithSecrets(t, [newPerson({ name: 'Mara' })]);
    fs.writeFileSync(path.join(directories.root, 'settings.json'), JSON.stringify({ name1: 'SENTINEL-PERSONA', user_avatar: 'me.png',
        power_user: { personas: { 'me.png': 'SENTINEL-PERSONA' }, persona_descriptions: { 'me.png': { description: 'SENTINEL-PERSONA-TEXT' } } } }));
    const view = await stories.record(id);
    for (const text of [JSON.stringify(view), saved(), JSON.stringify(provider.calls)]) assert.ok(!text.includes('SENTINEL-PERSONA'));
    assert.ok(!saved().includes('character:player'));
});

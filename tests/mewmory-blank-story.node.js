import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { PASSAGES, blankStoryServer, emptyAccount, fileBytes, passage, storyFolder } from './mewmory-blank-story-fixture.js';

const { mutateState, readChat, readState, removeSourceMemory, renameWorldMemory, statePath } = await import('../src/mewmory/store.js');
const { loadCurrentState } = await import('../src/mewmory/sources.js');
const { scanProcessing } = await import('../src/mewmory/worker.js');
const { saveManuscript } = await import('../src/story-studio/manuscripts.js');
const { sourceEligible } = await import('../src/mewmory/core.js');

const texts = view => view.records.map(record => record.text).sort();
const says = (view, words) => view.records.some(record => record.text.includes(words));
const lorebook = entries => JSON.stringify({ entries: Object.fromEntries(entries.map((entry, uid) => [uid, { uid, key: [], comment: '', content: '', disable: false, ...entry }])) });

/** A blank story with a lorebook of its own, Mewmory on and its first passages read. */
async function toldStory(t, { passages = [passage(PASSAGES.eyes), passage(PASSAGES.gift)], entries = null, metadata = {}, configure, checkpoint } = {}) {
    const directories = emptyAccount(t);
    const server = await blankStoryServer(t, directories, { configure });
    const { id } = await server.stories.create('The Lamplighter');
    const book = `Chat Book ${id}`;
    if (entries) fs.writeFileSync(path.join(directories.worlds, book + '.json'), lorebook(entries));
    await server.stories.write(id, passages, { ...(entries ? { world_info: book } : {}), ...metadata });
    await server.stories.enable(id);
    const view = await server.stories.record(id, checkpoint ? { checkpoint } : {});
    return { directories, ...server, id, book, view, passages, file: path.join(storyFolder(directories, id), 'mewmory.json') };
}

test('passages of a blank story are recorded as narration and recalled for its next passage', async t => {
    const passages = [passage(PASSAGES.eyes), passage(PASSAGES.gift), passage('The rain goes on.'), passage('Mara opens her bag.')];
    const { stories, provider, id, view, directories } = await toldStory(t, { passages });
    assert.ok(says(view, 'Mara accepted the gift'));
    const read = provider.calls.filter(call => call.model === 'extractor').flatMap(call => JSON.parse(call.messages.at(-1).content).sources ?? []);
    const prose = read.filter(source => source.type === 'chat');
    assert.ok(prose.some(source => source.text.includes('silver eyes')));
    assert.ok(prose.every(source => !source.speaker && source.isPlayer !== true), 'nobody speaks a passage');
    assert.ok(read.every(source => source.type !== 'character'), 'there is no card and no player');

    const { status, body } = await stories.prepare(id, passages);
    assert.equal(status, 200, JSON.stringify(body));
    assert.equal(body.enabled, true);
    assert.match(body.memoryText + body.npcText, /Mara accepted the gift/);
    assert.equal(fs.existsSync(path.join(directories.root, 'mewmory/stories')), false);
    assert.equal(fs.existsSync(path.join(directories.root, 'mewmory/recovery')), false);
});

test('the story is listed by its title and exported under it', async t => {
    const { must, stories, id } = await toldStory(t);
    const { stories: listed } = await must('/mewmory/config/get');
    assert.deepEqual(listed.map(story => [story.title, story.locator, story.enabled]), [['The Lamplighter', stories.locator(id), true]]);
    assert.match((await must('/mewmory/export/markdown', { locator: stories.locator(id) })).markdown, /^# Mewmory: The Lamplighter/);
});

test('a chapter summary and memories stand in for older passages together', async t => {
    const passages = [passage(PASSAGES.eyes), passage(PASSAGES.gift), passage('The rain goes on.')];
    const { stories, id, directories, view } = await toldStory(t, { passages });
    const summarised = passages.map((item, index) => index > 1 ? item : { ...item, is_system: true, extra: { story_mode: { compacted: true } } });
    await stories.write(id, summarised, { story_mode: { enabled: true, summaries: { items: [{ id: 's1', text: 'Mara took a gift.' }] } } });
    const after = await stories.inspect(id);
    assert.deepEqual(texts(after), texts(view), 'summarising a chapter does not throw away what was read in it');
    assert.ok(after.records.every(record => record.eligible));
    const state = readState(directories, stories.locator(id));
    assert.ok(state.timeline.every(ref => sourceEligible(state, ref)));
    const { body } = await stories.prepare(id, summarised);
    assert.match(body.memoryText + body.npcText, /Mara accepted the gift/);
});

test('a passage kept off the record stays in the prompt, because nothing stands in for it', async t => {
    const passages = [passage('The lamps go out.'), passage('The rain begins.'), passage('Hidden from memory.', { extra: { mewmoryExclude: true } }),
        ...Array.from({ length: 12 }, (_, index) => passage(`Passage ${index}. ` + 'The rain goes on. '.repeat(40)))];
    const { stories, id } = await toldStory(t, { passages, checkpoint: true, configure: config => Object.assign(config, { historyWindow: 1024 }) });
    const { body } = await stories.prepare(id, passages);
    assert.ok(body.excludedIndices.includes(0), 'a passage Mewmory has read is left out');
    assert.ok(body.excludedIndices.includes(1));
    assert.ok(!body.excludedIndices.includes(2), 'one it may not read is still sent');
});

test('Retry recalls nothing drawn from the passage it rewrites, and still searches with the text it keeps', async t => {
    const passages = [PASSAGES.gift, 'The rain begins.', 'Her bag is heavy. Mara has silver eyes.'].map(text => passage(text));
    const { stories, id } = await toldStory(t, { passages, configure: config => { config.retrieval.queryMessages = 1; } });
    const kept = passages.map((item, index) => index === 2 ? { ...item, mes: 'Her bag is heavy.' } : item);
    const sent = async extra => {
        const { status, body } = await stories.prepare(id, kept, extra);
        assert.equal(status, 200);
        return body.npcText + '\n' + body.memoryText;
    };
    const continued = await sent({});
    assert.match(continued, /Mara\nMara/);
    const retried = await sent({ rewritesLast: true });
    assert.doesNotMatch(retried, /Mara\nMara/, 'who she is was read in the passage being rewritten');
    assert.match(retried, /placed it in her bag/, 'an earlier passage is remembered through the words that stay');
});

test('Retry sends an earlier passage again when the memory standing in for it also comes from the text being replaced', async t => {
    const passages = ['The lamps go out.', 'The rain begins.', 'Someone lights the lamps again.'].map(text => passage(text));
    const remember = body => {
        const { sources } = JSON.parse(body.messages.at(-1).content);
        const refs = (...texts) => sources.filter(source => source.type === 'chat' && texts.some(text => source.text.includes(text)))
            .map(({ id, revision }) => ({ id, revision }));
        const records = [
            { id: 'event:lamps', kind: 'event', text: 'The lamps were dark for an hour.', refs: refs('The lamps go out.', 'lights the lamps') },
            { id: 'event:rain', kind: 'event', text: 'The rain began at the lamps of the harbour.', refs: refs('The rain begins.') },
        ].filter(record => record.refs.length);
        return { choices: [{ message: { content: JSON.stringify({ records, interviews: [], activeNpcIds: [] }) } }] };
    };
    const { stories, id, view } = await toldStory(t, { passages, checkpoint: true, configure: (config, provider) => {
        Object.assign(config, { historyMode: 'messages', recentMessages: 1, historyBatchMessages: 1 });
        provider.mode.reply = remember;
    } });
    assert.equal(view.records.find(record => record.id === 'event:lamps').refs.length, 2, 'one memory of the first and the last passage');
    const prepared = async (history, extra) => {
        const { status, body } = await stories.prepare(id, history, extra);
        assert.equal(status, 200);
        return body;
    };

    const continued = await prepared(passages);
    assert.deepEqual(continued.excludedIndices, [0, 1]);
    assert.match(continued.memoryText, /dark for an hour/);

    const kept = [...passages.slice(0, 2), { ...passages[2], mes: 'Someone lights' }];
    const retried = await prepared(kept, { rewritesLast: true });
    assert.doesNotMatch(retried.memoryText, /dark for an hour/);
    assert.deepEqual(retried.excludedIndices, [1], 'the first passage is back, and the second still has its own memory');
    assert.equal(retried.history.excludedMessages, 1);

    // A passage the model wrote whole is written again without itself in the prompt.
    const swiped = await prepared(passages.slice(0, 2));
    assert.doesNotMatch(swiped.memoryText, /dark for an hour/);
    assert.deepEqual(swiped.excludedIndices, []);
});

test('an unread passage is never left out of the prompt', async t => {
    const passages = [passage('The lamps go out.'), passage('The rain begins.')];
    const { stories, id } = await toldStory(t, { passages, checkpoint: true, configure: config => Object.assign(config, { historyWindow: 1024 }) });
    const longer = [...passages, ...Array.from({ length: 12 }, (_, index) => passage(`Passage ${index}. ` + 'The rain goes on. '.repeat(40)))];
    await stories.write(id, longer);
    const { body } = await stories.prepare(id, longer);
    assert.deepEqual(body.excludedIndices, [0, 1]);
});

test('a branch has the memories up to its passage and none from after it', async t => {
    const passages = [passage(PASSAGES.eyes), passage(PASSAGES.gift), passage(PASSAGES.receipt)];
    const { stories, must, id, view, file, directories } = await toldStory(t, { passages });
    assert.ok(says(view, 'accepted the gift'));
    const parentBytes = fs.readFileSync(file);
    const { story } = await must('/story-studio/manuscripts/branch', { id, mesId: 0, label: 'She refuses' });
    assert.equal(story.memoriesLeftOut, undefined);
    assert.deepEqual(fs.readFileSync(file), parentBytes, 'the first story is only read');
    const childFile = path.join(storyFolder(directories, story.id), 'mewmory.json');
    const child = fs.readFileSync(childFile, 'utf8');
    for (const later of ['gift', 'receipt', 'too quickly']) assert.ok(!child.includes(later), `the branch knows nothing of '${later}'`);
    assert.ok(child.includes('silver eyes'));

    // The first story goes on. The branch must not hear about it, not even on its first opening.
    await stories.write(id, [...passages, passage('Mara burns the letter at midnight.')]);
    await stories.record(id);
    const opened = await stories.inspect(story.id);
    assert.ok(!JSON.stringify(opened).includes('midnight') && !JSON.stringify(opened).includes('gift'));
});

test('a branch opened before its memories were made gets the same cut', async t => {
    const passages = [passage(PASSAGES.eyes), passage(PASSAGES.gift), passage(PASSAGES.receipt)];
    const { stories, must, id, directories } = await toldStory(t, { passages });
    const { story } = await must('/story-studio/manuscripts/branch', { id, mesId: 0 });
    // The rest of the branch happens to begin with the words the first story used, so only the branch point tells them apart.
    await stories.write(story.id, [passages[0], passage(PASSAGES.gift)]);
    for (const name of ['mewmory.json', 'mewmory.recovery.json']) fs.rmSync(path.join(storyFolder(directories, story.id), name));
    const view = await stories.inspect(story.id);
    assert.equal(view.parent?.branchId, (await stories.inspect(id)).branchId);
    assert.ok(view.records.some(record => record.appearance?.includes('Silver eyes')));
    assert.ok(!says(view, 'accepted the gift'));
});

test('a story is still branched and duplicated when its memories cannot be read, and says so', async t => {
    const { must, id, file, directories } = await toldStory(t);
    fs.writeFileSync(file, '{ damaged');
    fs.writeFileSync(path.join(path.dirname(file), 'mewmory.recovery.json'), '{ damaged');
    for (const [route, body] of [['branch', { id, mesId: 0 }], ['duplicate', { id }]]) {
        const { story } = await must('/story-studio/manuscripts/' + route, body);
        assert.equal(story.memoriesLeftOut, true);
        assert.deepEqual(fs.readdirSync(storyFolder(directories, story.id)).sort(), ['manuscript.jsonl', 'meta.json']);
    }
    assert.equal(fs.readFileSync(file, 'utf8'), '{ damaged', 'the damaged file is left for a repair');
});

test('a duplicate takes its memories along and shares no file or lorebook with its source', async t => {
    const { stories, must, id, book, view, file, directories } = await toldStory(t, { entries: [{ comment: 'Lamp', content: 'The lamp burns blue.' }] });
    const { story } = await must('/story-studio/manuscripts/duplicate', { id });
    const copyFile = path.join(storyFolder(directories, story.id), 'mewmory.json');
    assert.notEqual(fs.statSync(copyFile).ino, fs.statSync(file).ino);
    const copy = await stories.inspect(story.id);
    assert.deepEqual(texts(copy), texts(view));
    assert.notEqual(copy.branchId, view.branchId);

    const before = fs.readFileSync(file);
    const record = copy.records.find(item => item.kind === 'event');
    await must('/mewmory/record/action', { locator: stories.locator(story.id), revision: copy.revision, id: record.id, action: 'exclude_on' });
    assert.deepEqual(fs.readFileSync(file), before);
    // What the copy knows from the lorebook now follows its own book, so the first book can go without touching it.
    await loadCurrentState(directories, stories.locator(story.id));
    const lore = state => Object.values(state.sources).filter(source => source.type === 'lore').flatMap(source => source.revisions.map(revision => revision.meta.world));
    assert.deepEqual([...new Set(lore(readState(directories, stories.locator(story.id))))], [`Chat Book ${story.id}`]);
    assert.deepEqual([...new Set(lore(readState(directories, stories.locator(id))))], [book]);
});

test('a copy made right after a passage was lengthened keeps every memory, and the first story is not written', async t => {
    const { stories, must, id, view, file, passages } = await toldStory(t);
    const last = passages.length - 1;
    await stories.write(id, passages.map((item, index) => index === last ? { ...item, mes: item.mes + ' The rain begins.' } : item));
    const before = fs.readFileSync(file);
    const duplicate = (await must('/story-studio/manuscripts/duplicate', { id })).story;
    const branch = (await must('/story-studio/manuscripts/branch', { id, mesId: last, label: 'Rain' })).story;
    assert.deepEqual(fs.readFileSync(file), before);
    for (const copy of [duplicate, branch]) assert.deepEqual(texts(await stories.inspect(copy.id)), texts(view));
});

test('deleting a story removes its memories, and nothing later brings the folder back', async t => {
    const { stories, must, post, id, passages, directories } = await toldStory(t);
    await must('/story-studio/manuscripts/delete', { id });
    const gone = () => assert.equal(fs.existsSync(storyFolder(directories, id)), false);
    gone();
    await scanProcessing(directories);
    gone();
    assert.throws(() => mutateState(directories, stories.locator(id), current => { current.enabled = true; }));
    for (const [route, body] of [['/mewmory/inspect', {}], ['/mewmory/process', {}], ['/mewmory/enabled', { enabled: true, revision: 0 }], ['/mewmory/recall', { query: 'gift' }]]) {
        await post(route, { locator: stories.locator(id), ...body });
        gone();
    }
    await stories.prepare(id, passages);
    gone();
    assert.deepEqual(fs.readdirSync(path.join(directories.root, 'story-studio/manuscripts')), [], 'no lock or other leftover either');
    assert.deepEqual((await must('/mewmory/config/get')).stories, []);
});

test('the delete question is told about memories only when there are some', async t => {
    const { must, post, stories, id, file } = await toldStory(t);
    const asked = async story => (await must('/story-studio/manuscripts/memories', { id: story })).story;
    assert.deepEqual(await asked(id), { any: true });
    const quiet = await stories.create('Never opened');
    assert.deepEqual(await asked(quiet.id), { any: false });
    await stories.inspect(quiet.id);
    assert.deepEqual(await asked(quiet.id), { any: false }, 'looking at the panel leaves an empty file behind, which is no memory');
    fs.writeFileSync(file, '{ damaged');
    assert.deepEqual(await asked(id), { any: true }, 'a file that cannot be read may hold memories');
    assert.equal((await post('/story-studio/manuscripts/memories', { id: '../elsewhere' })).status, 400);
});

test('a story deleted while it is being read stays deleted', async t => {
    const directories = emptyAccount(t);
    const { stories, must, provider } = await blankStoryServer(t, directories);
    const { id } = await stories.create('Interrupted');
    await stories.write(id, [passage(PASSAGES.eyes), passage(PASSAGES.gift)]);
    const view = await stories.enable(id);
    provider.mode.hold = 'extractor';
    await must('/mewmory/process', { locator: stories.locator(id), revision: view.revision, background: true });
    const reading = () => provider.calls.some(call => call.model === 'extractor' && !call.completedAt);
    while (!reading()) await new Promise(resolve => setImmediate(resolve));
    await must('/story-studio/manuscripts/delete', { id });
    await fetch(provider.url.replace(/\/v1$/, '') + '/fixture/release', { method: 'POST', body: '{}' });
    const { waitForProcessing } = await import('../src/mewmory/worker.js');
    await waitForProcessing(directories, stories.locator(id)).catch(() => {});
    assert.equal(fs.existsSync(storyFolder(directories, id)), false);
});

test('turning Mewmory off keeps the memories and writes nothing to the story', async t => {
    const { stories, must, id, view, directories } = await toldStory(t);
    const story = path.join(storyFolder(directories, id), 'manuscript.jsonl');
    const before = fs.readFileSync(story);
    const off = await must('/mewmory/enabled', { locator: stories.locator(id), enabled: false, revision: view.revision });
    assert.equal(off.enabled, false);
    assert.deepEqual(texts(off), texts(view));
    assert.equal(off.visibilityRestore, null);
    assert.deepEqual(fs.readFileSync(story), before);
});

test('hiding, sharing and card routes refuse a blank story', async t => {
    const { stories, post, id } = await toldStory(t);
    const locator = stories.locator(id);
    for (const route of ['/visibility/restore', '/review/show', '/shared', '/share', '/shared/bring', '/associate']) {
        const { status, body } = await post('/mewmory' + route, { locator, revision: 1 });
        assert.equal(status, 400, route);
        assert.equal(body.error, 'This part of Mewmory does not work in a blank story.', route);
    }
    assert.equal((await post('/mewmory/associate', { locator: { chat: 'A', avatar: 'A.png', group: false }, parent: locator })).status, 400);
});

test('every Mewmory route is either known to work in a blank story or refused', () => {
    const source = fs.readFileSync(new URL('../src/endpoints/mewmory.js', import.meta.url), 'utf8');
    const routes = [...source.matchAll(/^route\('([^']+)'/gm)].map(match => match[1]);
    const allowed = [...source.match(/STANDALONE_ROUTES = new Set\(\[([\s\S]*?)\]\)/)[1].matchAll(/'([^']+)'/g)].map(match => match[1]);
    assert.deepEqual(allowed.filter(route => !routes.includes(route)), []);
    assert.deepEqual(routes.filter(route => !allowed.includes(route)).sort(), ['/associate', '/review/show',
        '/share', '/shared', '/shared/bring', '/shared/remove', '/visibility/restore']);
});

test('the account settings load and save while a blank story is the open chat', async t => {
    const { stories, must, id } = await toldStory(t);
    const locator = stories.locator(id);
    const { config } = await must('/mewmory/config/get', { locator });
    const saved = await must('/mewmory/config/save', { locator, config: { ...config, recentMessages: 7 } });
    assert.equal(saved.config.recentMessages, 7);
    assert.equal((await must('/mewmory/config/get', { locator })).config.recentMessages, 7);
});

test('deleting or renaming a lorebook reaches the memories of blank stories', async t => {
    const { stories, id, directories } = await toldStory(t, { entries: [{ comment: 'Lamp', content: 'The lamp burns blue.' }] });
    const other = 'Shared book';
    fs.writeFileSync(path.join(directories.worlds, other + '.json'), lorebook([{ comment: 'Tide', content: 'The tide is late.' }]));
    await stories.write(id, readChat(directories, stories.locator(id)).messages.map(item => ({ ...item, name: 'Narrator' })), { world_info: other });
    await loadCurrentState(directories, stories.locator(id));
    const stored = () => fs.readFileSync(statePath(directories, stories.locator(id)), 'utf8');
    assert.ok(stored().includes('The tide is late.'));
    renameWorldMemory(directories, other, 'Tide book');
    assert.ok(stored().includes('"world":"Tide book"'));
    removeSourceMemory(directories, { world: 'Tide book' });
    assert.ok(!stored().includes('The tide is late.'));
});

test('a story saved while its passages are being read loses nothing', async t => {
    const directories = emptyAccount(t);
    const { stories, must, provider } = await blankStoryServer(t, directories);
    const { waitForProcessing } = await import('../src/mewmory/worker.js');
    const { id } = await stories.create('Busy');
    const passages = [passage(PASSAGES.eyes), passage(PASSAGES.gift)];
    await stories.write(id, passages);
    const view = await stories.enable(id);
    provider.mode.hold = 'extractor';
    await must('/mewmory/process', { locator: stories.locator(id), revision: view.revision, background: true });
    while (!provider.calls.some(call => call.model === 'extractor' && !call.completedAt)) await new Promise(resolve => setImmediate(resolve));
    await stories.write(id, [...passages, passage('Written meanwhile.')]);
    await fetch(provider.url.replace(/\/v1$/, '') + '/fixture/release', { method: 'POST', body: '{}' });
    await waitForProcessing(directories, stories.locator(id));
    const { story } = await must('/story-studio/manuscripts/get', { id });
    assert.deepEqual(story.chat.slice(1).map(item => item.mes), [PASSAGES.eyes, PASSAGES.gift, 'Written meanwhile.']);
    assert.ok(says(await stories.record(id), 'accepted the gift'));
});

test('a story save and a Mewmory write cannot interleave, so saving needs no lock', async t => {
    const { stories, id, directories, passages } = await toldStory(t);
    // Everything queued during a synchronous section runs after it: a save cannot start inside a Mewmory write, nor the other way round.
    const order = [];
    const queued = () => { order.push('other request'); };
    process.nextTick(queued);
    const result = mutateState(directories, stories.locator(id), state => { state.reviewedAt = 1; order.push('memory write'); });
    order.push('memory written');
    assert.equal(typeof result.then, 'undefined');
    const saved = readFileStory(directories, id);
    saved.chat[0].manuscript.revision = '00000000-0000-4000-8000-000000000001';
    process.nextTick(queued);
    const answer = saveManuscript(directories, { id, revision: saved.revision, chat: saved.chat });
    order.push('story saved');
    assert.equal(typeof answer.then, 'undefined');
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(order, ['memory write', 'memory written', 'story saved', 'other request', 'other request']);
    // A locked section refuses to wait for anything, so none can be left open across a pause.
    const { withChatFileLocks } = await import('../src/chat-file-lock.js');
    const lock = path.join(directories.root, 'probe');
    assert.throws(() => withChatFileLocks([lock], async () => {}));
    assert.throws(() => withChatFileLocks([lock], () => Promise.resolve()));
    // One process owns the data folder, and nothing here hands files to another thread or process.
    for (const folder of ['mewmory', 'story-studio']) {
        const root = new URL(`../src/${folder}/`, import.meta.url);
        for (const name of fs.readdirSync(root).filter(file => file.endsWith('.js'))) {
            assert.doesNotMatch(fs.readFileSync(new URL(name, root), 'utf8'), /worker_threads|child_process/, `${folder}/${name}`);
        }
    }
    for (const name of ['mewmory.js', 'story-studio.js']) {
        assert.doesNotMatch(fs.readFileSync(new URL('../src/endpoints/' + name, import.meta.url), 'utf8'), /worker_threads|child_process/);
    }
    assert.equal(passages.length, saved.chat.length - 1);
});

function readFileStory(directories, id) {
    const chat = fs.readFileSync(path.join(storyFolder(directories, id), 'manuscript.jsonl'), 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line));
    return { chat, revision: chat[0].manuscript.revision };
}

test('memory locks sit outside the story folder and are gone afterwards', async t => {
    const { directories, id, stories } = await toldStory(t);
    let seen = [];
    mutateState(directories, stories.locator(id), state => {
        state.reviewedAt = 2;
        seen = [fs.readdirSync(storyFolder(directories, id)), fs.readdirSync(path.dirname(storyFolder(directories, id)))];
    });
    assert.ok(seen[0].every(name => !name.includes('lock')));
    assert.ok(seen[1].some(name => name.startsWith('.neconyan-chat-')));
    assert.deepEqual(Object.keys(fileBytes(path.dirname(storyFolder(directories, id)))).filter(name => name.includes('lock')), []);
});

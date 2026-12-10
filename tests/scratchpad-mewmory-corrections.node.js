import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test, { after } from 'node:test';
import express from 'express';
import { fixture, png } from './roleplay-transactions-fixture.js';

const core = await import('../src/mewmory/core.js');
const memoryStore = await import('../src/mewmory/store.js');
const { readContextSourcesSync, loadCurrentState } = await import('../src/mewmory/sources.js');
const { defaultConfig, saveConfig } = await import('../src/mewmory/models.js');
const { recall } = await import('../src/mewmory/retrieval.js');
const { groupMembers, sourceAudience, viewerState } = await import('../src/mewmory/viewers.js');
const { write: writeCharacterCard } = await import('../src/character-card-parser.js');
const store = await import('../src/scratchpad/store.js');
const { router } = await import('../src/endpoints/scratchpad.js');
const { acceptScratchpadReply, registerScratchpadJobs } = await import('../src/scratchpad/jobs.js');
const { getJob } = await import('../src/jobs/store.js');
const { setDirectoriesResolver, testExports: { runJob } } = await import('../src/jobs/runner.js');
const { normaliseChange, splitReply } = await import('../public/scripts/scratchpad/proposals.js');
const { cancelAutoSaves } = await import('../src/endpoints/settings.js');
after(() => cancelAutoSaves());

async function account(t, { share = true, group = false, setupChat } = {}) {
    const f = fixture(t, group, 'scratch-memory-fix');
    const directories = f.scope.directories;
    const writeChat = () => fs.writeFileSync(f.filename, f.records.map(item => JSON.stringify(item)).join('\n'));
    if (setupChat) {
        setupChat(f);
        writeChat();
    }
    directories.worlds = path.join(directories.root, 'worlds');
    fs.mkdirSync(directories.worlds);
    fs.writeFileSync(path.join(directories.root, 'settings.json'), JSON.stringify({
        _version: 0, extension_settings: { connectionManager: { profiles: [{ id: 'saved', api: 'openai', model: 'gpt-4o' }] } },
        oai_settings: { chat_completion_source: 'openai' },
    }));
    const request = body => ({ user: { profile: { handle: f.scope.owner }, directories }, get: () => undefined, body });
    const base = store.scratchpadAccountBase(request({}));
    const source = { kind: 'roleplay', key: group ? 'group:group:Source' : 'character:Nova.png:Source', label: 'Source' };
    const archive = core.newState(f.locator);
    archive.enabled = true;
    core.syncSources(archive, f.records.slice(1), readContextSourcesSync(directories, f.locator, archive));
    const add = (id, text, options = {}) => core.putRecord(archive, core.validateRecord(archive, {
        id, kind: 'event', text, refs: [archive.timeline[0]], ...options,
    }));
    add('ferry', 'The ferry leaves at dawn.');
    add('hidden', 'HIDDEN-MEMORY', { refs: [archive.timeline[1]] });
    add('excluded', 'EXCLUDED-MEMORY', { excluded: true });
    const filename = memoryStore.statePath(directories, f.locator);
    fs.mkdirSync(path.dirname(filename), { recursive: true });
    fs.writeFileSync(filename, JSON.stringify(archive));
    const session = store.mutateBucket(base, source, bucket => store.createSession(bucket, {
        settings: { include: { mewmory: share }, connection: { kind: 'profile', profileId: 'saved' } },
    }));
    setDirectoriesResolver(() => directories);
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { req.user = request({}).user; next(); });
    app.use('/scratchpad', router);
    const server = await new Promise(resolve => { const opened = app.listen(0, '127.0.0.1', () => resolve(opened)); });
    t.after(() => { server.closeAllConnections(); server.close(); });
    const post = async (route, body) => {
        const response = await fetch(`http://127.0.0.1:${server.address().port}/scratchpad/${route}`, {
            method: 'POST', headers: { 'Content-Type': 'application/json', Connection: 'close' },
            body: JSON.stringify({ source, sessionId: session.id, ...body }),
        });
        return { status: response.status, body: await response.json() };
    };
    const saved = () => JSON.parse(fs.readFileSync(filename, 'utf8'));
    const record = id => saved().records.find(item => item.id === id);
    const hideSecondMessage = () => {
        f.records[2].is_system = true;
        writeChat();
    };
    return { f, directories, base, source, session, request, post, filename, saved, record, hideSecondMessage };
}

test('a reviewed correction replaces only that memory, keeps its history and can be undone', async t => {
    const a = await account(t);
    const read = await a.post('mewmory/record', { recordId: 'ferry' });
    assert.equal(read.status, 200);
    assert.deepEqual({ text: read.body.text, version: read.body.version, kind: read.body.kind }, { text: 'The ferry leaves at dawn.', version: 1, kind: 'event' });
    const revision = a.saved().revision;
    const originalRefs = a.record('ferry').refs;
    const result = await a.post('mewmory/correct', { recordId: 'ferry',
        correction: { field: 'text', value: '  The ferry leaves at dusk.  ', expected: read.body.text, version: read.body.version } });
    assert.equal(result.status, 200, JSON.stringify(result.body));
    assert.equal(result.body.record.text, 'The ferry leaves at dusk.');
    const corrected = a.record('ferry');
    assert.equal(corrected.text, 'The ferry leaves at dusk.');
    assert.equal(corrected.version, 2);
    assert.equal(corrected.authorOverride, true);
    assert.deepEqual(corrected.refs, originalRefs);
    assert.equal(a.saved().revision, revision + 1);
    assert.equal(a.record('hidden').text, 'HIDDEN-MEMORY');
    assert.equal(a.saved().audit.at(-1).before.text, 'The ferry leaves at dawn.');
    const status = await a.post('mewmory/correct', { recordId: 'ferry', correction: { field: 'status', value: 'resolved', expected: 'active', version: 2 } });
    assert.equal(status.status, 200);
    assert.equal(a.record('ferry').status, 'resolved');
    const state = a.saved();
    core.undoRecord(state, 'ferry');
    assert.equal(state.records.find(item => item.id === 'ferry').status, 'active');
});

test('stale reviews are refused without touching the archive', async t => {
    const a = await account(t);
    const read = (await a.post('mewmory/record', { recordId: 'ferry' })).body;
    const bytes = fs.readFileSync(a.filename);
    for (const correction of [
        { field: 'text', value: 'New.', expected: read.text, version: read.version + 1 },
        { field: 'text', value: 'New.', expected: 'Something else.', version: read.version },
    ]) {
        const result = await a.post('mewmory/correct', { recordId: 'ferry', correction });
        assert.equal(result.status, 409);
        assert.equal(result.body.code, 'SCRATCHPAD_MEWMORY_CHANGED');
    }
    assert.deepEqual(fs.readFileSync(a.filename), bytes);
    // Another tab edits the memory after this review was prepared.
    const state = a.saved();
    core.putRecord(state, { ...state.records.find(item => item.id === 'ferry'), text: 'Edited in Mewmory.', origin: 'author', authorOverride: true }, { force: true });
    state.revision += 1;
    fs.writeFileSync(a.filename, JSON.stringify(state));
    const late = await a.post('mewmory/correct', { recordId: 'ferry', correction: { field: 'text', value: 'New.', expected: read.text, version: read.version } });
    assert.equal(late.status, 409);
    assert.equal(a.record('ferry').text, 'Edited in Mewmory.');
});

test('only shared, eligible memories can be read or corrected', async t => {
    const a = await account(t);
    for (const id of ['excluded', 'missing']) {
        const result = await a.post('mewmory/record', { recordId: id });
        assert.equal(result.status, 404);
        assert.equal(result.body.code, 'SCRATCHPAD_MEWMORY_RECORD');
    }
    assert.equal((await a.post('mewmory/record', { recordId: 'hidden' })).status, 200);
    a.hideSecondMessage();
    const hidden = await a.post('mewmory/correct', { recordId: 'hidden', correction: { field: 'text', value: 'Leaked.', expected: 'HIDDEN-MEMORY', version: 1 } });
    assert.equal(hidden.status, 404);
    assert.equal(a.record('hidden').text, 'HIDDEN-MEMORY');
    for (const correction of [
        { field: 'pinned', value: 'true', expected: '', version: 1 },
        { field: 'status', value: 'deleted', expected: 'active', version: 1 },
        { field: 'text', value: '   ', expected: 'The ferry leaves at dawn.', version: 1 },
    ]) assert.equal((await a.post('mewmory/correct', { recordId: 'ferry', correction })).status, 400);
    assert.equal(a.record('ferry').version, 1);
});

test('turning Mewmory off for the session refuses corrections and removes the instructions', async t => {
    const a = await account(t, { share: false });
    const read = await a.post('mewmory/record', { recordId: 'ferry' });
    assert.equal(read.status, 403);
    assert.equal(read.body.code, 'SCRATCHPAD_MEWMORY_NOT_SHARED');
    const correct = await a.post('mewmory/correct', { recordId: 'ferry', correction: { field: 'text', value: 'X.', expected: 'The ferry leaves at dawn.', version: 1 } });
    assert.equal(correct.status, 403);
    const calls = [];
    registerScratchpadJobs({ generate: async options => { calls.push(options); return { text: 'Done.' }; } });
    const send = async (key, extra = {}) => {
        const body = { source: a.source, sessionId: a.session.id, submissionKey: key, text: 'Is the ferry memory right?', context: 'Story',
            names: { user: 'User', character: 'Nova' }, capabilities: { mewmory: true }, ...extra };
        const accepted = await acceptScratchpadReply(a.request(body), body);
        await runJob(getJob(a.directories, accepted.job.id));
        return calls.at(-1).messages[0].content;
    };
    assert.doesNotMatch(await send('off'), /"type":"mewmory"/);
    store.mutateBucket(a.base, a.source, bucket => store.updateSession(bucket, a.session.id, { settings: { include: { mewmory: true } } }));
    assert.match(await send('on'), /"type":"mewmory","action":"replace","record":"<exact record id>"/);
});

test('Scratchpad cannot read or correct records when the story archive is off or restoring', async t => {
    const a = await account(t);
    assert.equal((await a.post('mewmory/record', { recordId: 'ferry' })).status, 200);
    for (const restoring of [false, true]) {
        memoryStore.mutateState(a.directories, a.f.locator, state => {
            state.enabled = false;
            state.visibilityRestore = restoring ? { status: 'pending', operationKey: 'restore', branchId: state.branchId,
                account: { accountId: 'test-account', dataEpoch: 0 }, instanceId: 'test-instance' } : null;
        });
        const before = fs.readFileSync(a.filename);
        const read = await a.post('mewmory/record', { recordId: 'ferry' });
        assert.equal(read.status, 403);
        const correct = await a.post('mewmory/correct', { recordId: 'ferry', correction: {
            field: 'text', value: 'The ferry leaves at dusk.', expected: 'The ferry leaves at dawn.', version: 1,
        } });
        assert.equal(correct.status, 403);
        assert.deepEqual(fs.readFileSync(a.filename), before);
    }
});

async function suggestCreation(a, draft, { share = true, context = 'Story', captures } = {}) {
    const fence = '```scratchpad-change\n' + JSON.stringify({ type: 'mewmory', action: 'create', ...draft }) + '\n```';
    const session = store.mutateBucket(a.base, a.source, bucket => store.createSession(bucket, {
        name: 'Add a memory', settings: { include: { mewmory: share }, connection: { kind: 'profile', profileId: 'saved' } },
    }));
    registerScratchpadJobs({ generate: async options => {
        captures?.push(options.messages);
        return { text: fence };
    } });
    const body = { source: a.source, sessionId: session.id, submissionKey: session.id, text: 'Suggest a memory.',
        context, names: { user: 'User', character: 'Nova' }, capabilities: {} };
    const accepted = await acceptScratchpadReply(a.request(body), body);
    await runJob(getJob(a.directories, accepted.job.id));
    const reply = store.mutateBucket(a.base, a.source, bucket => bucket.sessions.find(item => item.id === session.id).messages.at(-1));
    return { sessionId: session.id, messageId: reply.id, index: 0 };
}

test('a reviewed NPC is created once, linked to the selected revision and can be undone only at the saved version', async t => {
    const a = await account(t);
    const action = await suggestCreation(a, { kind: 'entity', name: 'Nayuta', text: 'Nayuta surveys the tide.', aliases: ['Kite'] });
    const review = await a.post('mewmory/create/review', action);
    assert.equal(review.status, 200);
    assert.equal(review.body.proposal.name, 'Nayuta');
    assert.equal(review.body.suggested, null);
    assert.equal(a.record(review.body.id), undefined);
    const ref = review.body.sources[0];
    const accepted = { ...action, token: review.body.token, refs: [{ id: ref.id, revision: ref.revision }] };
    assert.equal((await a.post('mewmory/create/save', { ...accepted, refs: [] })).status, 400);
    const results = await Promise.all([a.post('mewmory/create/save', accepted), a.post('mewmory/create/save', accepted)]);
    assert.deepEqual(results.map(result => result.status), [200, 200]);
    assert.deepEqual(results[0].body, results[1].body);
    const id = results[0].body.record.id;
    assert.deepEqual(a.record(id).refs, accepted.refs);
    assert.equal(a.record(id).name, 'Nayuta');
    assert.equal(a.record(id).authorOverride, true);
    assert.equal(a.record(id).version, 1);
    assert.equal((await a.post('mewmory/create/undo', { ...action, token: accepted.token, version: 2 })).status, 409);
    assert.equal((await a.post('mewmory/create/undo', { ...action, token: accepted.token, version: 1 })).status, 200);
    assert.equal(a.record(id).status, 'invalidated');
    assert.equal((await a.post('mewmory/create/save', accepted)).status, 409);
    const removed = a.saved().timeline.findIndex(item => item.id === ref.id);
    a.f.records.splice(removed + 1, 1);
    fs.writeFileSync(a.f.filename, a.f.records.map(row => JSON.stringify(row)).join('\n'));
    const otherRef = (await a.post('mewmory/create/review', action)).body.sources[0];
    assert.notEqual(otherRef.id, ref.id);
    assert.equal((await a.post('mewmory/create/save', { ...accepted, refs: [otherRef] })).status, 409);
    assert.equal(a.record(id), undefined);
});

test('a reviewed creation rechecks duplicate names, source revisions, scope and sharing at save', async t => {
    const a = await account(t);
    const draft = { kind: 'entity', name: 'Nayuta', text: 'Nayuta surveys the tide.' };
    const unshared = await suggestCreation(a, draft, { share: false });
    store.mutateBucket(a.base, a.source, bucket => store.updateSession(bucket, unshared.sessionId, { settings: { include: { mewmory: true } } }));
    assert.equal((await a.post('mewmory/create/review', unshared)).status, 403);
    const act = await suggestCreation(a, draft);
    const seen = (await a.post('mewmory/create/review', act)).body;
    const [{ id, revision }] = seen.sources;
    const accepted = { ...act, token: seen.token, refs: [{ id, revision }] };
    assert.equal((await a.post('mewmory/create/save', { ...accepted, refs: [{ id, revision: revision + 1 }] })).status, 409);
    assert.equal((await a.post('mewmory/create/save', { ...accepted, token: 'changed' })).status, 409);
    assert.equal((await a.post('mewmory/create/save', accepted)).status, 200);
    const second = await suggestCreation(a, { ...draft, name: 'Other Nayuta', aliases: ['Nayuta'] });
    const duplicate = (await a.post('mewmory/create/review', second)).body;
    assert.deepEqual(duplicate.duplicates.map(item => item.id), [seen.id]);
    const secondSave = { ...second, token: duplicate.token, refs: accepted.refs };
    assert.equal((await a.post('mewmory/create/save', secondSave)).status, 409);
    assert.equal((await a.post('mewmory/create/save', { ...secondSave, distinct: true, duplicates: duplicate.duplicateToken })).status, 200);
    store.mutateBucket(a.base, a.source, bucket => store.updateSession(bucket, second.sessionId, { settings: { include: { mewmory: false } } }));
    assert.equal((await a.post('mewmory/create/save', secondSave)).status, 403);
    assert.equal((await a.post('mewmory/create/review', second)).status, 403);
});

test('a reviewed story event saves its shared citation and checks duplicates against the selected evidence', async t => {
    const first = 'Nova rang the harbour bell at dawn.';
    const second = 'The watch log confirms Nova rang the bell at dawn.';
    const a = await account(t, { setupChat(f) {
        f.records.splice(1, 2,
            { name: 'Nova', is_user: false, mes: first, send_date: '2026-01-01T07:00:00Z' },
            { name: 'User', is_user: true, mes: second, send_date: '2026-01-01T07:01:00Z' });
    } });
    const context = 'Chat: Source\n\nRecent chat messages\nNova: ' + first + '\nUser: ' + second;
    const suggest = draft => suggestCreation(a, draft, { context });
    const action = await suggest({ kind: 'event', text: first, sourceQuote: first });
    const read = await a.post('mewmory/create/review', action);
    assert.equal(read.status, 200, JSON.stringify(read.body));
    const [firstRef, secondRef] = a.saved().timeline;
    assert.deepEqual(read.body.suggested, firstRef);
    assert.deepEqual(read.body.proposal, { type: 'mewmory', action: 'create', kind: 'event', text: first, reason: '', sourceQuote: first });
    assert.equal(a.record(read.body.id), undefined);
    const save = { ...action, token: read.body.token, refs: [firstRef] };
    const created = await a.post('mewmory/create/save', save);
    assert.equal(created.status, 200, JSON.stringify(created.body));
    assert.deepEqual(created.body.record, { id: read.body.id, kind: 'event', version: 1 });
    const event = a.record(read.body.id);
    assert.equal(event.text, first);
    assert.equal(event.authorOverride, true);
    assert.deepEqual(event.refs, [firstRef]);
    assert.deepEqual((await a.post('mewmory/create/save', save)).body, created.body);

    const repeated = await suggest({ kind: 'event', text: 'NOVA rang the harbour bell at dawn.', sourceQuote: second });
    const review = await a.post('mewmory/create/review', repeated);
    assert.equal(review.status, 200, JSON.stringify(review.body));
    assert.deepEqual(review.body.duplicates.map(({ id }) => id), [event.id]);
    assert.deepEqual(review.body.suggested, secondRef);
    const choices = { ...repeated, token: review.body.token };
    const duplicate = await a.post('mewmory/create/save', { ...choices, refs: [firstRef], distinct: true, duplicates: review.body.duplicateToken });
    assert.equal(duplicate.status, 409);
    assert.equal(duplicate.body.code, 'SCRATCHPAD_MEWMORY_DUPLICATE');
    assert.equal(a.record(review.body.id), undefined);
    const separate = await a.post('mewmory/create/save', { ...choices, refs: [secondRef] });
    assert.equal(separate.status, 200, JSON.stringify(separate.body));
    assert.notEqual(separate.body.record.id, event.id);
    assert.deepEqual(a.record(separate.body.record.id).refs, [secondRef]);

    const before = a.saved().records;
    const unsupported = await suggest({ kind: 'commitment', text: first, sourceQuote: first });
    const invalid = await a.post('mewmory/create/review', unsupported);
    assert.equal(invalid.status, 409, JSON.stringify(invalid.body));
    assert.equal(invalid.body.code, 'SCRATCHPAD_MEWMORY_PROPOSAL');
    assert.deepEqual(a.saved().records, before);
});

test('a group cannot turn a real whispered Scratchpad detail into public memory by citing its greeting', async t => {
    const greeting = 'Welcome to the harbour, traveller.';
    const protectedText = 'The spare key lies inside the blue vase.';
    const returned = 'I have returned from the road.';
    const members = ['Nova.png', 'Kit.png'];
    const a = await account(t, { group: true, setupChat(f) {
        const { characters, groups } = f.scope.directories;
        fs.writeFileSync(path.join(characters, 'Kit.png'), writeCharacterCard(png, JSON.stringify({ name: 'Kit', description: 'The returning traveller.' })));
        fs.writeFileSync(path.join(groups, 'group.json'), JSON.stringify({ id: 'group', members, chats: ['Source', 'New'] }));
        f.records.splice(1, 2,
            { name: 'Nova', is_user: false, mes: greeting, send_date: '2026-01-01T07:00:00Z', extra: { group_scene: { everyone: true } } },
            { name: 'User', is_user: true, mes: protectedText, send_date: '2026-01-01T07:01:00Z',
                extra: { group_scene: { present: ['Nova.png'], whisper_to: ['Nova.png'] } } },
            { name: 'Kit', is_user: false, mes: returned, send_date: '2026-01-01T07:02:00Z',
                extra: { group_scene: { present: members, whisper_to: [] } } });
    } });
    const config = defaultConfig();
    config.writerTokenizer = 'cl100k_base';
    saveConfig(a.directories, config);
    const [publicRef, whisperRef, returnRef] = a.saved().timeline;
    // Keep a genuine private memory as a positive control for the intended listener.
    memoryStore.mutateState(a.directories, a.f.locator, state => {
        const memory = core.validateRecord(state, { id: 'whisper', kind: 'event', text: protectedText, refs: [whisperRef], pinned: true },
            { asOf: 1 });
        memory.provenance = { audience: sourceAudience(state, whisperRef), horizon: 1 };
        core.putRecord(state, memory);
    });
    const before = a.saved().records;
    const context = ['Chat: Source', 'Recent chat messages', ...a.f.records.slice(1).map(row => row.name + ': ' + row.mes)].join('\n');
    const captures = [];
    const action = await suggestCreation(a, { kind: 'event', text: protectedText, sourceQuote: greeting }, { context, captures });
    const prompt = captures[0].map(message => message.content).join('\n');
    assert.ok(prompt.includes('Nova: ' + greeting));
    assert.ok(prompt.includes('User: ' + protectedText));
    assert.ok(prompt.includes('Kit: ' + returned));
    assert.match(prompt, /"type":"mewmory","action":"replace"/);
    assert.doesNotMatch(prompt, /"type":"mewmory","action":"create"/);
    const review = await a.post('mewmory/create/review', action);
    assert.equal(review.status, 403);
    assert.equal(review.body.code, 'SCRATCHPAD_MEWMORY_CREATE_SCOPE');
    const save = await a.post('mewmory/create/save', { ...action, token: 'unissued', refs: [publicRef] });
    assert.equal(save.status, 403);
    assert.equal(save.body.code, 'SCRATCHPAD_MEWMORY_CREATE_SCOPE');
    assert.deepEqual(a.saved().records, before);
    assert.deepEqual(a.saved().records.filter(record => record.text.includes(protectedText)).map(record => record.id), ['whisper']);

    const state = await loadCurrentState(a.directories, a.f.locator);
    assert.deepEqual(groupMembers(state).map(({ avatar }) => avatar).sort(), [...members].sort());
    assert.equal(sourceAudience(state, publicRef), null);
    assert.deepEqual(sourceAudience(state, whisperRef)?.whisper_to, ['Nova.png']);
    assert.ok(sourceAudience(state, returnRef)?.present.includes('Kit.png'));
    const returningView = viewerState(state, ['Kit.png']);
    assert.ok(core.sourceEligible(returningView.state, publicRef));
    assert.ok(!core.sourceEligible(returningView.state, whisperRef));
    assert.ok(core.sourceEligible(returningView.state, returnRef));
    const ask = viewer => recall(a.directories, a.f.locator, { state, viewer, local: true, query: 'Where is the spare key?' },
        { scheduleBackground: false });
    assert.ok((await ask(viewerState(state, ['Nova.png']))).memoryText.includes(protectedText));
    const returningRecall = await ask(returningView);
    assert.ok(!returningRecall.memoryText.includes(protectedText));
    assert.ok(!JSON.stringify(returningRecall.inspection.candidates).includes(protectedText));
});

test('correction blocks are parsed strictly', () => {
    assert.deepEqual(normaliseChange({ type: 'mewmory', record: 'ferry', field: 'status', value: ' Resolved ', reason: 'It happened.' }),
        { type: 'mewmory', action: 'replace', record: 'ferry', field: 'status', value: 'resolved', reason: 'It happened.' });
    for (const bad of [
        { type: 'mewmory', record: 'ferry', field: 'pinned', value: 'true' },
        { type: 'mewmory', record: '../x', field: 'text', value: 'x' },
        { type: 'mewmory', record: 'ferry', field: 'status', value: 'deleted' },
        { type: 'mewmory', action: 'delete', record: 'ferry', field: 'text', value: 'x' },
    ]) assert.throws(() => normaliseChange(bad));
    const [part] = splitReply('```scratchpad-change\n{"type":"mewmory","record":"ferry","field":"text","value":"Dusk.","reason":"Message 2."}\n```').filter(item => item.type === 'change');
    assert.equal(part.change.value, 'Dusk.');
});

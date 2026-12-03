import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fixture } from './roleplay-transactions-fixture.js';
import { withRoleplayAccount } from '../src/roleplay-store.js';
import { saveCreatorDraft, getCreatorDraft } from '../src/creator/store.js';
import { createCreatorDraft } from '../public/scripts/creator/model.js';
import { startCreatorConversion } from '../public/scripts/creator/conversion.js';
import { readArtifact } from '../src/jobs/artifacts.js';
const { acceptCreatorGeneration, runCreatorGeneration, creatorGenerationStatus } = await import('../src/creator/generation.js');
const web = await import('../src/scratchpad/web-search.js');

const SIZE = 30;
const ENTRY = index => ({ uid: index, comment: `big book#${index}`, key: [`big book#${index}`], content: `Detail ${index} `.repeat(500), disable: false });
const BIG_DATA = { entries: Object.fromEntries(Array.from({ length: SIZE }, (_, index) => [index, ENTRY(index + 1)])) };
const SMALL_DATA = { entries: { 0: { uid: 1, comment: 'tide', key: ['tide'], content: 'The tide bell rings at dawn.', disable: false } } };

function response(payload, status = 200) {
    const text = typeof payload === 'string' ? payload : JSON.stringify(payload);
    return { ok: status >= 200 && status < 300, status, headers: new Headers({ 'content-length': String(Buffer.byteLength(text)) }), body: Readable.from([Buffer.from(text)]) };
}

/**
 * A draft with a big library book as read-only reference. The server loads the book from the worlds folder the way
 * a real account stores it, so the lookup runs against the same data the browser would clone.
 */
function setup(t, { book = BIG_DATA, fields = ['name', 'description', 'personality'], webSearch = false, configure, expectLookup = true } = {}) {
    const f = fixture(t);
    const worlds = path.join(f.scope.directories.root, 'worlds');
    fs.mkdirSync(worlds, { recursive: true });
    fs.writeFileSync(path.join(worlds, 'Big book.json'), JSON.stringify(book));
    fs.writeFileSync(path.join(worlds, 'Small.json'), JSON.stringify(SMALL_DATA));
    f.scope.directories.worlds = worlds;
    fs.writeFileSync(path.join(f.scope.directories.root, 'settings.json'), JSON.stringify({
        _settingsRevision: 1, main_api: 'openai', active_generation: { api: 'openai', source: 'custom', model: 'fixture' },
        oai_settings: { chat_completion_source: 'custom', custom_url: 'http://127.0.0.1:6000', custom_model: 'fixture' },
    }));
    const draft = createCreatorDraft({ id: 'lore' });
    draft.dossier = 'Mira repairs ships for {{user}} in the harbour.';
    draft.referenceBooks = ['Big book'];
    draft.webSearch = webSearch;
    configure?.(draft);
    const referenceBooks = [{ name: 'Big book', data: book, owned: 'reference' }];
    draft.proposals.push(startCreatorConversion(draft, fields, { referenceBooks }));
    assert.equal(draft.proposals[0].plan.lore.lookup, expectLookup ? 'pending' : 'none', 'the fixture book is sized for the scenario');
    const saved = withRoleplayAccount(f.scope, null, lease => saveCreatorDraft(lease, draft, null));
    const request = { id: draft.id, expectedRevision: saved.revision, proposalId: draft.proposals[0].id, submissionKey: 'lore-one', acknowledgement: { settingsRevision: 1 } };
    const job = acceptCreatorGeneration(f.scope, request).job;
    const controller = new AbortController();
    const stages = [];
    const context = { directories: f.scope.directories, owner: job.owner, job, signal: controller.signal, progress: async value => { stages.push(value.stage); } };
    const status = () => creatorGenerationStatus(f.scope, { id: draft.id, jobId: job.id });
    const stored = () => withRoleplayAccount(f.scope, null, lease => getCreatorDraft(lease, draft.id));
    return { ...f, draft, saved, request, job, controller, context, status, stages, stored };
}

/** Replies like a model: the lookup picks entry 3, the step writes the requested field. */
function model(calls, { lookup = '{"entries":[{"book":"Big book","uid":3}],"more":false}', failStep = 0 } = {}) {
    return async options => {
        const namespace = String(options.stepNamespace ?? '');
        const user = options.messages.at(-1).content;
        calls.push({ namespace, user, messages: options.messages, options });
        if (namespace.startsWith('lore-lookup')) return { text: typeof lookup === 'function' ? lookup() : lookup };
        if (options.generationType === 'quiet') return { text: '{"done": true, "queries": []}' };
        const field = JSON.parse(user).requestedFields?.[0] ?? 'description';
        const index = calls.filter(call => call.namespace.startsWith('step:')).length;
        if (failStep && index === failStep) throw new Error('Provider unavailable');
        return { text: JSON.stringify({ fields: { [field]: `${field} text` } }) };
    };
}

const count = (calls, prefix) => calls.filter(call => call.namespace.startsWith(prefix)).length;

test('Catelier pulls indexed reference entries once per job, saves the pull and keeps the reference book out of the card', async t => {
    const f = setup(t);
    const calls = [];
    await runCreatorGeneration(f.context, { generate: model(calls) });
    assert.equal(count(calls, 'lore-lookup'), 1, 'one bounded lookup for the whole proposal');
    assert.equal(count(calls, 'step:'), 3, 'one paid step per field and nothing else');
    const lookup = JSON.parse(calls[0].user);
    assert.equal(lookup.task, 'lorebook_lookup');
    assert.equal(lookup.lorebooks[0].name, 'Big book');
    assert.equal(lookup.lorebooks[0].index.length, SIZE, 'the lookup lists every entry that was not sent in full');
    assert.equal(lookup.lorebooks[0].entries, undefined);
    for (const call of calls.filter(call => call.namespace.startsWith('step:'))) {
        const lorebooks = JSON.parse(call.user).lorebooks;
        assert.equal(lorebooks[0].owned, 'reference');
        assert.deepEqual(lorebooks[0].entries.map(entry => entry.uid), [3], 'the pulled entry travels inline with every later step');
        assert.equal(lorebooks[0].index.some(entry => entry.uid === 3), false, 'and leaves the index');
    }
    const result = f.status().result;
    assert.equal(result.complete, true);
    assert.equal(result.proposal.plan.lore.lookup, 'done');
    assert.deepEqual(result.proposal.plan.lore.pulled.map(entry => [entry.book, entry.uid]), [['Big book', 3]]);
    const artifact = readArtifact(f.scope.directories, f.job.id, 'creator-lore-lookup');
    assert.deepEqual(artifact.pulled.map(entry => entry.uid), [3]);
    assert.ok(artifact.signature);
    assert.ok(f.stages.includes('Checking lorebooks…'), 'the live status names the lookup');
    const stored = f.stored();
    assert.deepEqual(stored.draft.books, [], 'reference books never become card books');
    assert.deepEqual(stored.draft.referenceBooks, ['Big book']);
    assert.equal(stored.revision, f.saved.revision, 'the job never writes the draft');
});

test('A restart after the lookup reuses the saved pull instead of paying for it again', async t => {
    const f = setup(t);
    const calls = [];
    await assert.rejects(runCreatorGeneration(f.context, { generate: model(calls, { failStep: 2 }) }), /Provider unavailable/);
    assert.equal(count(calls, 'lore-lookup'), 1);
    assert.equal(f.status().result.proposal.plan.next, 1);
    await runCreatorGeneration(f.context, { generate: async options => {
        assert.equal(String(options.stepNamespace).startsWith('lore-lookup'), false, 'the saved pull must be reused');
        return model(calls)(options);
    } });
    assert.equal(count(calls, 'lore-lookup'), 1, 'no second lookup after the restart');
    assert.equal(f.status().result.complete, true);
    assert.deepEqual(f.status().result.proposal.plan.lore.pulled.map(entry => entry.uid), [3]);
    await runCreatorGeneration(f.context, { generate: () => assert.fail('Completed work must not call the provider twice') });
});

test('An unreadable lookup fails open and the writing steps still run', async t => {
    const f = setup(t);
    const calls = [];
    await runCreatorGeneration(f.context, { generate: model(calls, { lookup: 'I cannot help with that.' }) });
    assert.equal(count(calls, 'lore-lookup'), 1);
    assert.equal(count(calls, 'step:'), 3);
    const result = f.status().result;
    assert.equal(result.complete, true);
    assert.equal(result.proposal.plan.lore.lookup, 'done');
    assert.deepEqual(result.proposal.plan.lore.pulled, []);
});

test('A failing lookup call fails open as well', async t => {
    const f = setup(t);
    const calls = [];
    const lookups = [];
    await runCreatorGeneration(f.context, { generate: async options => {
        if (String(options.stepNamespace).startsWith('lore-lookup')) { lookups.push(options); throw new Error('Provider unavailable'); }
        return model(calls)(options);
    } });
    assert.ok(lookups.length >= 1, 'the lookup was attempted');
    assert.equal(count(calls, 'step:'), 3);
    const result = f.status().result;
    assert.equal(result.complete, true);
    assert.equal(result.proposal.plan.lore.lookup, 'done', 'a failed lookup still closes the lookup step');
    assert.deepEqual(result.proposal.plan.lore.pulled, []);
});

test('Lorebooks within the inline budget add no lookup call at all', async t => {
    const f = setup(t, { book: SMALL_DATA, expectLookup: false });
    const calls = [];
    await runCreatorGeneration(f.context, { generate: model(calls) });
    assert.equal(count(calls, 'lore-lookup'), 0);
    assert.equal(count(calls, 'step:'), 3);
    const step = calls.find(call => call.namespace.startsWith('step:'));
    assert.deepEqual(JSON.parse(step.user).lorebooks, [{ name: 'Big book', owned: 'reference', entries: [{ uid: 1, comment: 'tide', key: ['tide'], content: 'The tide bell rings at dawn.' }] }], 'the whole book travels inline');
    assert.equal(readArtifact(f.scope.directories, f.job.id, 'creator-lore-lookup'), undefined);
});

test('A missing reference book is reported calmly and never stops the writing', async t => {
    const f = setup(t, { configure: draft => { draft.referenceBooks = ['Gone']; } });
    const calls = [];
    await runCreatorGeneration(f.context, { generate: model(calls) });
    assert.equal(count(calls, 'lore-lookup'), 1, 'the draft still indexes the book it was started with');
    assert.equal(f.status().result.complete, true);
    assert.deepEqual(f.status().result.proposal.plan.lore.pulled, [], 'nothing can be pulled from a book that no longer exists');
});

test('Web search runs once per proposal through the shared provider and the results reach every later step', async t => {
    const f = setup(t, { webSearch: true });
    withRoleplayAccount(f.scope, null, lease => web.updateWebSearchLocked(lease, { provider: 'searxng', searxngUrl: 'https://search.example.com' }, web.readWebSearchLocked(lease).revision, { admin: true }));
    const calls = [];
    const sent = [];
    let plannerCalls = 0;
    const searchFetch = async url => {
        sent.push(new URL(url).searchParams.get('q'));
        return response({ results: [{ title: 'Harbour history', url: 'https://example.com/harbour', content: 'The harbour opened in 1900.' }] });
    };
    await runCreatorGeneration(f.context, { searchFetch, generate: async options => {
        if (options.generationType === 'quiet') {
            plannerCalls++;
            calls.push({ namespace: 'planner', user: options.messages.at(-1).content, messages: options.messages });
            return { text: plannerCalls === 1 ? '{"done": false, "queries": ["harbour master history"]}' : '{"done": true, "queries": []}' };
        }
        return model(calls)(options);
    } });
    assert.equal(sent.length, 1, 'one search for the whole proposal');
    assert.equal(sent[0], 'harbour master history', 'only the query reaches the search service');
    assert.ok(f.stages.includes('Searching the web…'));
    const plannerUser = calls.find(call => call.namespace === 'planner').user;
    assert.match(plannerUser, /<user_message>/);
    assert.doesNotMatch(plannerUser, /lorebooks|big book#/i, 'lorebooks never reach the planner');
    const steps = calls.filter(call => call.namespace.startsWith('step:'));
    assert.equal(steps.length, 3);
    for (const step of steps) {
        const index = step.messages.findIndex(message => message.content.startsWith('<web_search_results>'));
        assert.ok(index > 0, 'the evidence sits before the request');
        assert.match(step.messages[index].content, /\[1\] Harbour history/);
        assert.match(step.messages[index].content, /untrusted evidence/);
        assert.match(step.messages[index + 1].content, /untrusted evidence|\[1\]/);
    }
    const result = f.status().result;
    assert.equal(result.complete, true);
    assert.deepEqual(result.proposal.plan.web.metadata.sources, [{ title: 'Harbour history', url: 'https://example.com/harbour' }]);
    assert.deepEqual(result.proposal.plan.web.metadata.queries, ['harbour master history']);
    assert.ok(readArtifact(f.scope.directories, f.job.id, 'web-search'), 'the rounds are cached as a job artifact');
    assert.ok(!JSON.stringify(result).includes('Detail 1'), 'search results do not carry lore entries');
});

test('A failed web search never stops the reply and is reported in the metadata', async t => {
    const f = setup(t, { webSearch: true });
    withRoleplayAccount(f.scope, null, lease => web.updateWebSearchLocked(lease, { provider: 'searxng', searxngUrl: 'https://search.example.com' }, web.readWebSearchLocked(lease).revision, { admin: true }));
    const calls = [];
    let searches = 0;
    await runCreatorGeneration(f.context, { searchFetch: async () => { searches++; throw new Error('network down'); }, generate: model(calls) });
    assert.equal(searches, 1);
    const result = f.status().result;
    assert.equal(result.complete, true);
    assert.match(result.proposal.plan.web.metadata.error, /could not be reached/, 'the raw error never reaches the browser, only a safe message');
    assert.match(result.proposal.plan.web.prompt, /search failed/i, 'the model is told the search failed');
    const step = calls.find(call => call.namespace.startsWith('step:'));
    const index = step.messages.findIndex(message => message.content.startsWith('<web_search_results>'));
    assert.match(step.messages[index].content, /search failed/i, 'the model is told plainly that nothing was found');
});

test('Web search without a configured provider reports the setup message instead of failing', async t => {
    const f = setup(t, { webSearch: true });
    const calls = [];
    await runCreatorGeneration(f.context, { searchFetch: () => assert.fail('nothing may be searched'), generate: model(calls) });
    const result = f.status().result;
    assert.equal(result.complete, true);
    assert.match(result.proposal.plan.web.metadata.error, /Choose a web search provider/);
    assert.equal(result.proposal.plan.web.prompt, null, 'nothing is inserted when the search never ran');
    assert.equal(count(calls, 'step:'), 3);
});

test('Single-shot requests pull indexed entries and search once, and report both in the result', async t => {
    const f = fixture(t);
    const worlds = path.join(f.scope.directories.root, 'worlds');
    fs.mkdirSync(worlds, { recursive: true });
    fs.writeFileSync(path.join(worlds, 'Big book.json'), JSON.stringify(BIG_DATA));
    f.scope.directories.worlds = worlds;
    fs.writeFileSync(path.join(f.scope.directories.root, 'settings.json'), JSON.stringify({
        _settingsRevision: 1, main_api: 'openai', active_generation: { api: 'openai', source: 'custom', model: 'fixture' },
        oai_settings: { chat_completion_source: 'custom', custom_url: 'http://127.0.0.1:6000', custom_model: 'fixture' },
    }));
    withRoleplayAccount(f.scope, null, lease => web.updateWebSearchLocked(lease, { provider: 'searxng', searxngUrl: 'https://search.example.com' }, web.readWebSearchLocked(lease).revision, { admin: true }));
    const draft = createCreatorDraft({ id: 'single' });
    draft.referenceBooks = ['Big book'];
    draft.webSearch = true;
    const saved = withRoleplayAccount(f.scope, null, lease => saveCreatorDraft(lease, draft, null));
    const lorebooks = [{ name: 'Big book', owned: 'reference', entries: [], index: BIG_DATA.entries ? Array.from({ length: SIZE }, (_, index) => ({ uid: index + 1, comment: `big book#${index + 1}`, key: [`big book#${index + 1}`] })) : [] }];
    const request = { id: draft.id, expectedRevision: saved.revision, submissionKey: 'single-one', acknowledgement: { settingsRevision: 1 }, recovery: { kind: 'field', target: 'description' },
        messages: [{ role: 'system', content: 'Write.' }, { role: 'user', content: JSON.stringify({ target: 'description', lorebooks }) }],
        lore: { focus: 'Write the description.', skipBooks: [] }, web: { text: 'Research the harbour.', brief: [{ role: 'user', text: 'The character card is named Mira.' }] } };
    const job = acceptCreatorGeneration(f.scope, request).job;
    const stages = [];
    const context = { directories: f.scope.directories, owner: job.owner, job, signal: new AbortController().signal, progress: async value => { stages.push(value.stage); } };
    const calls = [];
    const sent = [];
    await runCreatorGeneration(context, { searchFetch: async url => { sent.push(new URL(url).searchParams.get('q')); return response({ results: [{ title: 'Harbour', url: 'https://example.com/harbour', content: 'Opened in 1900.' }] }); }, generate: async options => {
        const namespace = String(options.stepNamespace ?? '');
        if (namespace.startsWith('lore-lookup')) { calls.push('lookup'); return { text: '{"entries":[{"book":"Big book","uid":3}],"more":false}' }; }
        if (options.generationType === 'quiet') return { text: '{"done": true, "queries": []}' };
        calls.push('reply');
        return { text: '{"value":"A shipwright who knows the tide bell."}' };
    } });
    assert.deepEqual(calls, ['lookup', 'reply']);
    assert.equal(sent.length, 1);
    assert.deepEqual(stages, ['Checking lorebooks…', 'Searching the web…']);
    const result = creatorGenerationStatus(f.scope, { id: draft.id, jobId: job.id }).result;
    assert.equal(result.complete, true);
    assert.equal(result.text, '{"value":"A shipwright who knows the tide bell."}');
    assert.deepEqual(result.loreLookup.pulled.map(entry => entry.uid), [3]);
    assert.deepEqual(result.webSearch.metadata.sources, [{ title: 'Harbour', url: 'https://example.com/harbour' }]);
    assert.throws(() => acceptCreatorGeneration(f.scope, { ...request, submissionKey: 'single-two', lore: { focus: 'x'.repeat(7000), skipBooks: [] } }), /invalid/);
});

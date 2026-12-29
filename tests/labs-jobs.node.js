import { authoringRenameTest, assertSavedAuthoring } from './authoring-rename-fixture.js';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import { setConfigFilePath } from '../src/util.js';
import { providerSettings, instructSettings } from './fixtures/text-generation-baseline.js';

setConfigFilePath(fileURLToPath(new URL('../default/config.yaml', import.meta.url)));
const { acceptLabJob, runLabJob, replaceDistillation } = await import('../src/labs/jobs.js');
const { admitLabJob, readLabRecord, finalizeLabSubmission, refuseLabSubmission, listLabRecords, LAB_STORE_LIMIT, LAB_RECORD_LIMIT } = await import('../src/labs/store.js');
const { retryDistillJob, reconcileDistillations, distillTransaction, fenceDistillation } = await import('../src/labs/store.js');
const { initialiseRoleplayAccount, withRoleplayAccount, roleplayStoreDirectory, roleplayHash } = await import('../src/roleplay-store.js');
const { providerStep, writeArtifact, readArtifact } = await import('../src/jobs/artifacts.js');
const { runDistill } = await import('../src/labs/distill.js');
const { runChatProfile } = await import('../src/generation/service.js');
const { getJob, updateJob, clearFinishedJobs, acceptJob, mutateJobs, jobKey, JOB_LIMIT, JOB_FAILURE_RETENTION_MS } = await import('../src/jobs/store.js');
const { worldInfoRevision } = await import('../src/world-info-history.js');
const { write: writeCard, read: readCard } = await import('../src/character-card-parser.js');
const { cancelAutoSaves } = await import('../src/endpoints/settings.js');
const { assertNativeMediaTargetIdle } = await import('../src/generation/media-jobs.js');
const { storedCases } = await import('../public/scripts/extensions/third-party/Neconyan-WorldInfo-Lab/src/test-case-core.js');
const { listWorldInfoCases } = await import('../src/labs/world-info-cases.js');
const { readPromptingDatabaseLocked, readPromptingStorage } = await import('../src/labs/prompting-storage.js');
const { mutateState, statePath } = await import('../src/mewmory/store.js');
const { defaultConfig, readConfig } = await import('../src/mewmory/models.js');
const { syncSources, putRecord, validateRecord, refKey } = await import('../src/mewmory/core.js');
const { processingVersion } = await import('../src/mewmory/processing.js');
const { readContextSourcesSync } = await import('../src/mewmory/sources.js');
const { fingerprint } = await import('../public/scripts/extensions/third-party/Neconyan-Prompting-Lab/src/presets.js');
const { EMBED_KEY } = await import('../public/scripts/extensions/third-party/Neconyan-Prompting-Lab/src/constants.js');
const { listLabRecovery, recoverLabPublication } = await import('../src/labs/recovery.js');
const { captureLabChat } = await import('../src/labs/sources.js');
const { capturePromptingContext, promptingMaterial } = await import('../src/labs/prompting-context.js');
const { capturePromptingRequests } = await import('../src/labs/prompting-requests.js');
const { capturePromptingSuite } = await import('../src/labs/prompting-suites.js');
const { analysePromptingRun } = await import('../src/labs/prompting-compute.js');
const { wrapMewmoryContext } = await import('../public/scripts/mewmory/prompt-proof.js');
const { setDirectoriesResolver, testExports } = await import('../src/jobs/runner.js');
const roots = [];
after(() => { cancelAutoSaves(); roots.forEach(root => fs.rmSync(root, { recursive: true, force: true })); });

function fixture(owner = 'tester') {
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'labs-jobs-'));
    roots.push(parent);
    const root = path.join(parent, owner);
    fs.mkdirSync(root);
    const directories = { root };
    for (const name of ['worlds', 'characters', 'groups', 'chats', 'groupChats', 'openAI_Settings']) {
        directories[name] = path.join(root, name);
        fs.mkdirSync(directories[name]);
    }
    const png = fs.readFileSync(new URL('../default/content/backgrounds/__transparent.png', import.meta.url));
    fs.writeFileSync(path.join(directories.characters, 'nova.png'), writeCard(png, JSON.stringify({ name: 'Nova', description: 'An astronaut.' })));
    fs.mkdirSync(path.join(directories.chats, 'nova'));
    const chatPath = path.join(directories.chats, 'nova', 'scene.jsonl');
    fs.writeFileSync(chatPath, [{ user_name: 'User', character_name: 'Nova', chat_metadata: {} },
        { name: 'Nova', mes: 'The moon garden grows roses.', is_user: false }].map(row => JSON.stringify(row)).join('\n'));
    const bookPath = path.join(directories.worlds, 'Garden.json');
    fs.writeFileSync(bookPath, JSON.stringify({ entries: { 3: { uid: 3, key: ['earth'], comment: 'Earth', content: 'Earth is blue.' } } }));
    fs.writeFileSync(path.join(root, 'settings.json'), JSON.stringify({ name1: 'User', main_api: 'openai', max_context: 4096,
        extension_settings: { connectionManager: { profiles: [{ id: 'saved', api: 'openai', model: 'gpt-4o' }] } },
        oai_settings: { chat_completion_source: 'openai', openai_model: 'gpt-4o' } }));
    fs.copyFileSync(new URL('./fixtures/openai-default-preset.json', import.meta.url), path.join(directories.openAI_Settings, 'Default.json'));
    const base = { owner, directories };
    initialiseRoleplayAccount(base);
    const account = withRoleplayAccount(base, null, (_lease, account) => account);
    const request = { user: { profile: { handle: owner }, directories } };
    const body = { key: 'distill-one', kind: 'distill', locator: { group: false, avatar: 'nova.png', chat: 'scene' }, book: 'Garden', profileId: 'saved' };
    const context = accepted => ({ ...base, job: accepted.job, signal: new AbortController().signal, progress: async () => {} });
    return { base, account, request, body, context, chatPath, bookPath };
}

const proposals = [{ title: 'Moon garden', keys: ['moon garden'], content: 'Roses grow on the moon.' },
    { title: 'Nova', keys: ['nova'], content: 'Nova tends the garden.' }];
const generate = async () => ({ text: JSON.stringify(proposals) });
async function ready(f) {
    const accepted = await acceptLabJob(f.request, f.body);
    await runLabJob(f.context(accepted), { generate });
    return readLabRecord(f.base, f.body.key);
}
const applyBody = (record, ids = [0], key = 'apply-one') => ({ key, kind: 'apply', proposalKey: record.key, resultHash: record.resultHash,
    selected: ids.map(id => ({ ...record.result.proposals[id], id })) });

async function savedSuite(f) {
    for (const [method, value] of [
        ['saveCase', { id: 'case', name: 'Moon test', pins: { characterAvatar: 'nova.png', connectionProfileId: 'saved' }, userMessage: 'Describe the moon.', assertions: [] }],
        ['saveSuite', { id: 'suite', name: 'Moon suite', caseIds: ['case'] }],
    ]) {
        const accepted = await acceptLabJob(f.request, { key: method, kind: 'prompting.storage', method, args: [value] });
        await runLabJob(f.context(accepted));
    }
}

test('late Stop finalises a known database write and an interrupted cancelled write recovers from its receipt', async () => {
    const f = fixture(), controller = new AbortController();
    const accepted = await acceptLabJob(f.request, { key: 'late-stop', kind: 'prompting.storage', method: 'saveSuite', args: [{ id: 'late', name: 'Saved' }] });
    await runLabJob({ ...f.context(accepted), signal: controller.signal }, { beforeStoragePublish: () => controller.abort('user-stop') });
    assert.equal(readLabRecord(f.base, 'late-stop').state, 'completed');
    const interrupted = await acceptLabJob(f.request, { key: 'lost-stop', kind: 'prompting.storage', method: 'saveSuite', args: [{ id: 'lost', name: 'Also saved' }] });
    await assert.rejects(runLabJob(f.context(interrupted), { beforeStoragePublish: () => { throw new Error('lost after saved write'); } }), /lost after/);
    updateJob(f.base.directories, interrupted.job.id, job => ({ ...job, state: 'cancelled', cancellation: { requested: true, requestedAt: Date.now(), reason: 'user-stop' } }));
    assert.deepEqual(listLabRecovery(f.base).map(record => record.key), ['lost-stop']);
    assert.equal(recoverLabPublication(f.base, 'lost-stop').state, 'completed');
    assert.equal((await readPromptingStorage(f.base, f.account, 'listSuites')).value.length, 2);
    assert.deepEqual(listLabRecovery(f.base), []);
});

test('cancelled physical publication resumes only its saved local operation and excludes provider jobs', async () => {
    const f = fixture(), draft = await presetDraft(f);
    const accepted = await acceptLabJob(f.request, { key: 'recover-preset', kind: 'prompting.publish', draftId: draft.id, version: await fingerprint(draft) });
    await assert.rejects(runLabJob(f.context(accepted), { afterPresetPublication: () => { throw new Error('lost physical acknowledgement'); } }), /lost physical/);
    updateJob(f.base.directories, accepted.job.id, job => ({ ...job, state: 'cancelled', recoverySteps: ['preserve-this-evidence'],
        cancellation: { requested: true, requestedAt: Date.now(), reason: 'user-stop' } }));
    recoverLabPublication(f.base, 'recover-preset');
    const resumed = getJob(f.base.directories, accepted.job.id);
    assert.equal(resumed.state, 'queued');
    assert.equal(resumed.cancellation.requested, false);
    assert.deepEqual(resumed.recoverySteps, ['preserve-this-evidence']);
    await runLabJob({ ...f.context(accepted), job: resumed });
    assert.equal(readLabRecord(f.base, 'recover-preset').state, 'completed');
    const paid = await acceptLabJob(f.request, f.body);
    updateJob(f.base.directories, paid.job.id, job => ({ ...job, state: 'cancelled' }));
    assert.throws(() => recoverLabPublication(f.base, f.body.key), /No interrupted local publication/);
});

test('a failed progress write retains paid comparison replies before a retry', async () => {
    const f = fixture();
    const accepted = await acceptLabJob(f.request, { key: 'progress', kind: 'prompting.requests', operation: 'experiment', profileId: 'saved', promptA: 'A', promptB: 'B' });
    let calls = 0;
    const options = { generate: async () => { calls++; return { text: 'Saved reply' }; } };
    await assert.rejects(runLabJob({ ...f.context(accepted), progress: async () => { throw new Error('progress storage unavailable'); } }, options), /progress storage unavailable/);
    await runLabJob(f.context(accepted), options);
    assert.equal(calls, 2);
    assert.equal(readLabRecord(f.base, 'progress').result.length, 2);
});

test('dry-run pinned templates retain formatting without retaining connection credentials', () => {
    const f = fixture(), filename = path.join(f.base.directories.root, 'settings.json');
    const settings = JSON.parse(fs.readFileSync(filename));
    settings._settingsRevision = 1;
    settings.active_generation = { api: 'openai', source: 'custom', model: 'gpt-4o' };
    Object.assign(settings.oai_settings, { chat_completion_source: 'custom', custom_model: 'gpt-4o', custom_url: 'http://127.0.0.1:5000/v1' });
    fs.writeFileSync(filename, JSON.stringify(settings));
    const presetFile = path.join(f.base.directories.openAI_Settings, 'Default.json');
    const preset = JSON.parse(fs.readFileSync(presetFile));
    Object.assign(preset, { proxy_password: 'DO-NOT-PERSIST', custom_include_headers: 'Authorization: DO-NOT-PERSIST' });
    fs.writeFileSync(presetFile, JSON.stringify(preset));
    const plan = capturePromptingContext(f.base, f.account, { characterAvatar: 'nova.png', presets: [{ apiId: 'openai', name: 'Default' }] });
    assert.equal(JSON.stringify(plan).includes('DO-NOT-PERSIST'), false);
    assert.deepEqual(plan.templates.sampler.prompts, preset.prompts);
});

test('group persona selection uses the owning group identifier and refuses shared chat ownership', () => {
    const f = fixture(), directories = f.base.directories;
    fs.copyFileSync(f.chatPath, path.join(directories.groupChats, 'different-chat-name.jsonl'));
    fs.writeFileSync(path.join(directories.groups, 'group-one.json'), JSON.stringify({ id: 'group-one', members: ['nova.png'], chats: ['different-chat-name'] }));
    const avatars = path.join(directories.root, 'User Avatars');
    fs.mkdirSync(avatars);
    fs.copyFileSync(new URL('../default/content/backgrounds/__transparent.png', import.meta.url), path.join(avatars, 'botanist.png'));
    const settingsPath = path.join(directories.root, 'settings.json'), settings = JSON.parse(fs.readFileSync(settingsPath));
    settings.power_user = { personas: { 'botanist.png': 'Botanist' }, persona_descriptions: {
        'botanist.png': { description: 'A lunar botanist.', connections: [{ id: 'group-one' }] },
    } };
    fs.writeFileSync(settingsPath, JSON.stringify(settings));
    const locator = { group: true, chat: 'different-chat-name' };
    assert.equal(captureLabChat(f.base, f.account, locator).persona.description, 'A lunar botanist.');
    fs.writeFileSync(path.join(directories.groups, 'group-two.json'), JSON.stringify({ id: 'group-two', members: [], chats: ['different-chat-name'] }));
    assert.throws(() => captureLabChat(f.base, f.account, locator), /More than one group/);
});

test('native text scene requests keep the compiled prompt intact while applying the saved sampler', async () => {
    const f = fixture(), directories = f.base.directories;
    directories.textGen_Settings = path.join(directories.root, 'textGen_Settings');
    fs.mkdirSync(directories.textGen_Settings);
    const controls = { ...providerSettings, banned_tokens: '', global_banned_tokens: '', logit_bias: [], send_banned_tokens: true,
        dry_sequence_breakers: '[]', negative_prompt: '', temp: 0.23, dynatemp: false };
    fs.writeFileSync(path.join(directories.textGen_Settings, 'Text fixture.json'), JSON.stringify(controls));
    fs.writeFileSync(path.join(directories.root, 'settings.json'), JSON.stringify({ max_context: 8192, main_api: 'textgenerationwebui',
        textgenerationwebui_settings: { ...controls, type: 'llamacpp', api_server: 'http://127.0.0.1:5000' },
        power_user: { instruct: { ...instructSettings, enabled: true }, custom_stopping_strings: '[]' },
        extension_settings: { connectionManager: { profiles: [{ id: 'text', mode: 'tc', api: 'llamacpp', model: 'fixture', 'api-url': 'http://127.0.0.1:5000' }] } } }));
    const accepted = await acceptLabJob(f.request, { key: 'text-scene', kind: 'prompting.scene', characterAvatar: 'nova.png',
        connectionProfileId: 'text', presets: [{ apiId: 'textgenerationwebui', name: 'Text fixture' }], turns: ['Hello'], mode: 'scripted' });
    const compiled = '<user>Already formatted</user><assistant>';
    writeArtifact(directories, accepted.job.id, 'scene:0:1:capture', { combinedPrompt: compiled, tokenTable: { total: 12 } });
    let calls = 0;
    await runLabJob(f.context(accepted), { generate: options => runChatProfile({ ...options, fetch: async (_url, request) => {
        calls++;
        const body = JSON.parse(request.body);
        assert.equal(body.prompt, compiled);
        assert.equal(body.temperature, 0.23);
        return new Response(JSON.stringify({ choices: [{ text: 'Saved text reply.' }] }));
    } }) });
    assert.equal(calls, 1);
    assert.equal(readLabRecord(f.base, 'text-scene').result.columns[0].turns[0].text, 'Saved text reply.');
});

test('missing canonical cases produce saved suite errors and cannot be omitted from card proposals', async () => {
    const f = fixture();
    const saved = await acceptLabJob(f.request, { key: 'missing-suite', kind: 'prompting.storage', method: 'saveSuite', args: [{ id: 'suite', name: 'Incomplete', caseIds: ['missing'] }] });
    await runLabJob(f.context(saved));
    const suite = await acceptLabJob(f.request, { key: 'missing-run', kind: 'prompting.suite', suiteId: 'suite' });
    await runLabJob(f.context(suite));
    const result = readLabRecord(f.base, 'missing-run').result;
    assert.equal(result.runs.length, 1);
    assert.equal(result.runs[0].caseId, 'missing');
    assert.ok(result.runs[0].error);
    await assert.rejects(acceptLabJob(f.request, { key: 'missing-embed', kind: 'prompting.embed', operation: 'preview', suiteId: 'suite', avatar: 'nova.png' }), /no longer exists/);
});

test('suite transfer freezes its source and recovers an import without duplicating regenerated identifiers', async () => {
    const f = fixture();
    await savedSuite(f);
    const exported = await acceptLabJob(f.request, { key: 'export', kind: 'prompting.transfer', operation: 'export', suiteId: 'suite' });
    const edit = await acceptLabJob(f.request, { key: 'edit', kind: 'prompting.storage', method: 'saveSuite', args: [{ id: 'suite', name: 'Later suite', caseIds: ['case'] }] });
    await runLabJob(f.context(edit));
    await runLabJob(f.context(exported));
    const text = readLabRecord(f.base, 'export').result.text;
    assert.equal(JSON.parse(text).suite.name, 'Moon suite');
    // Valid JSON whitespace keeps the original 10 MB import allowance meaningful beyond the ordinary 8 MB plan limit.
    const largeText = text + ' '.repeat(8 * 1024 * 1024);
    const imported = await acceptLabJob(f.request, { key: 'import', kind: 'prompting.transfer', operation: 'import', text: largeText });
    await assert.rejects(runLabJob(f.context(imported), { beforeStoragePublish: () => { throw new Error('lost import acknowledgement'); } }), /lost import acknowledgement/);
    const before = (await readPromptingStorage(f.base, f.account, 'listSuites')).value;
    assert.equal(before.length, 2);
    await runLabJob(f.context(imported));
    const afterImport = (await readPromptingStorage(f.base, f.account, 'listSuites')).value;
    assert.deepEqual(afterImport, before);
    const result = readLabRecord(f.base, 'import').result;
    assert.notEqual(result.suite.id, 'suite');
    assert.equal(result.cases.length, 1);
    assert.equal(result.suite.caseIds[0], result.cases[0].id);
});

test('embedded character proposals preserve the card until reviewed and recover without restoring a later deletion', async () => {
    const f = fixture();
    await savedSuite(f);
    const filename = path.join(f.base.directories.characters, 'nova.png');
    const before = fs.readFileSync(filename);
    const preview = await acceptLabJob(f.request, { key: 'embed', kind: 'prompting.embed', operation: 'preview', suiteId: 'suite', avatar: 'nova.png' });
    await runLabJob(f.context(preview));
    assert.deepEqual(fs.readFileSync(filename), before);
    const record = readLabRecord(f.base, 'embed');
    assert.equal(record.result.payload.cases[0].pins.connectionProfileId, '');
    const applied = await acceptLabJob(f.request, { key: 'embed-apply', kind: 'prompting.embed-apply', proposalKey: record.key, resultHash: record.resultHash });
    await assert.rejects(runLabJob(f.context(applied), { afterCardPublication: () => { throw new Error('lost card acknowledgement'); } }), /lost card acknowledgement/);
    const card = JSON.parse(readCard(fs.readFileSync(filename)));
    assert.equal(card.data.description, 'An astronaut.');
    assert.equal(card.data.extensions[EMBED_KEY].cases.length, 1);
    fs.unlinkSync(filename);
    await runLabJob(f.context(applied));
    assert.equal(fs.existsSync(filename), false);
    assert.equal(readLabRecord(f.base, 'embed-apply').state, 'completed');
    const duplicate = await acceptLabJob(f.request, { key: 'another-apply', kind: 'prompting.embed-apply', proposalKey: record.key, resultHash: record.resultHash });
    await runLabJob(f.context(duplicate));
    assert.equal(fs.existsSync(filename), false);
});

test('embedded test adoption saves cases and suite membership together and does not duplicate on recovery', async () => {
    const f = fixture();
    await savedSuite(f);
    const preview = await acceptLabJob(f.request, { key: 'embed', kind: 'prompting.embed', operation: 'preview', suiteId: 'suite', avatar: 'nova.png' });
    await runLabJob(f.context(preview));
    const record = readLabRecord(f.base, 'embed');
    const applied = await acceptLabJob(f.request, { key: 'apply', kind: 'prompting.embed-apply', proposalKey: record.key, resultHash: record.resultHash });
    await runLabJob(f.context(applied));
    const adopted = await acceptLabJob(f.request, { key: 'adopt', kind: 'prompting.embed', operation: 'adopt', suiteId: 'suite', avatar: 'nova.png' });
    await assert.rejects(runLabJob(f.context(adopted), { beforeStoragePublish: () => { throw new Error('lost adoption acknowledgement'); } }), /lost adoption acknowledgement/);
    await runLabJob(f.context(adopted));
    const suite = (await readPromptingStorage(f.base, f.account, 'getSuite', ['suite'])).value;
    assert.equal(suite.caseIds.length, 2);
    assert.equal(new Set(suite.caseIds).size, 2);
    assert.equal((await readPromptingStorage(f.base, f.account, 'getCase', [suite.caseIds[1]])).value.pins.characterAvatar, 'nova.png');
    await runLabJob(f.context(adopted));
    assert.deepEqual((await readPromptingStorage(f.base, f.account, 'getSuite', ['suite'])).value, suite);
});

test('permanent rejection prevents a delayed copy of the same submission from being admitted', () => {
    const f = fixture();
    const body = { key: 'rejected', kind: 'distill', book: 'Missing' };
    assert.equal(refuseLabSubmission(f.base, f.account, body, 'Missing book'), true);
    const admitted = admitLabJob(f.base, f.account, { key: body.key, kind: body.kind, input: { book: body.book }, plan: { capturedLater: true }, label: 'Delayed' });
    assert.equal(admitted.created, false);
    assert.equal(admitted.job, null);
    assert.equal(admitted.record.state, 'refused');
    assert.equal(refuseLabSubmission(f.base, f.account, body, 'A later refusal'), false);
    assert.equal(readLabRecord(f.base, body.key).error, 'Missing book');
});

test('record listings reuse unchanged records and still refuse a damaged one', t => {
    const f = fixture();
    for (const key of ['first', 'second']) assert.equal(refuseLabSubmission(f.base, f.account, { key, kind: 'distill', book: key }, 'Missing book'), true);
    assert.deepEqual(listLabRecords(f.base).map(record => record.key).sort(), ['first', 'second']);

    const directory = path.join(roleplayStoreDirectory(f.base), 'labs');
    const opens = t.mock.method(fs, 'openSync');
    assert.deepEqual(listLabRecords(f.base, 'distill').map(record => record.key).sort(), ['first', 'second']);
    assert.deepEqual(opens.mock.calls.filter(call => path.dirname(String(call.arguments[0])) === directory), []);

    const [damaged] = fs.readdirSync(directory).filter(name => name.endsWith('.json'));
    fs.writeFileSync(path.join(directory, damaged), JSON.stringify({ version: 1 }));
    assert.throws(() => listLabRecords(f.base), /damaged/);
});

async function presetDraft(f, name = 'Moon preset') {
    const job = await acceptLabJob(f.request, { key: 'draft', kind: 'prompting.storage', method: 'saveDraft',
        args: [{ id: 'draft', apiId: 'openai', name, payload: { temperature: 0.7 } }] });
    await runLabJob(f.context(job));
    return (await readPromptingStorage(f.base, f.account, 'getDraft', ['draft'])).value;
}

authoringRenameTest('preset publication recovers its own physical write and does not restore a later deletion', async () => {
    const f = fixture(), draft = await presetDraft(f);
    const job = await acceptLabJob(f.request, { key: 'publish', kind: 'prompting.publish', draftId: draft.id, version: await fingerprint(draft) });
    const filename = path.join(f.base.directories.openAI_Settings, 'Moon preset.json');
    assert.equal(fs.existsSync(filename), false);
    await assert.rejects(runLabJob(f.context(job), { afterPresetPublication: () => { throw new Error('process lost after rename'); } }), /process lost/);
    assert.equal(JSON.parse(fs.readFileSync(filename)).temperature, 0.7);
    assert.equal(readLabRecord(f.base, 'publish').state, 'accepted');
    assertSavedAuthoring(f.base.directories.root, readLabRecord(f.base, 'publish').effects);
    assert.throws(() => withRoleplayAccount(f.base, f.account, lease => assertNativeMediaTargetIdle(lease,
        { kind: 'preset', id: path.relative(f.base.directories.root, filename) })), /unfinished reviewed Labs change/);
    await runLabJob(f.context(job));
    assert.equal((await readPromptingStorage(f.base, f.account, 'getDraft', ['draft'])).value.publishedAs, 'Moon preset');
    fs.unlinkSync(filename);
    await runLabJob(f.context(job));
    assert.equal(fs.existsSync(filename), false);
});

test('preset publication refuses competing names and keeps edits made to the draft after acceptance', async () => {
    const f = fixture(), draft = await presetDraft(f);
    const input = { kind: 'prompting.publish', draftId: draft.id, version: await fingerprint(draft) };
    const job = await acceptLabJob(f.request, { ...input, key: 'publish' });
    const edit = await acceptLabJob(f.request, { key: 'edit-draft', kind: 'prompting.storage', method: 'saveDraft', args: [{ ...draft, name: 'Later draft', payload: { temperature: 1.2 } }] });
    await runLabJob(f.context(edit));
    await runLabJob(f.context(job));
    assert.equal((await readPromptingStorage(f.base, f.account, 'getDraft', ['draft'])).value.name, 'Later draft');
    assert.equal(readLabRecord(f.base, 'publish').result.draftChanged, true);
    const g = fixture(), other = await presetDraft(g);
    const competing = await acceptLabJob(g.request, { ...input, key: 'publish', version: await fingerprint(other) });
    const filename = path.join(g.base.directories.openAI_Settings, 'MOON PRESET.json');
    fs.writeFileSync(filename, '{"keep":true}');
    await assert.rejects(runLabJob(g.context(competing)), /name is already in use/);
    assert.equal(readLabRecord(g.base, 'publish').state, 'refused');
    assert.equal(fs.readFileSync(filename, 'utf8'), '{"keep":true}');
});

test('native scene prompts resolve saved lore and retain tool exchanges without expanding tool results', async () => {
    const f = fixture(), directories = f.base.directories;
    const png = fs.readFileSync(new URL('../default/content/backgrounds/__transparent.png', import.meta.url));
    fs.writeFileSync(path.join(directories.characters, 'nova.png'), writeCard(png,
        JSON.stringify({ name: 'Nova', description: 'Home: {{lore::Earth}}', chat: 'scene' })));
    const settingsPath = path.join(directories.root, 'settings.json');
    const settings = JSON.parse(fs.readFileSync(settingsPath));
    settings.world_info = { globalSelect: ['Garden'] };
    settings.power_user = { ...settings.power_user, experimental_macro_engine: true };
    fs.writeFileSync(settingsPath, JSON.stringify(settings));
    const presetPath = path.join(directories.openAI_Settings, 'Default.json');
    const preset = JSON.parse(fs.readFileSync(presetPath));
    preset.function_calling = true;
    fs.writeFileSync(presetPath, JSON.stringify(preset));
    const records = fs.readFileSync(f.chatPath, 'utf8').split('\n').map(line => JSON.parse(line));
    records.push({ name: 'Nova', is_system: true, is_user: false, mes: 'A saved tool exchange', extra: {
        api: 'openai', model: 'gpt-4o', tool_invocations: [{ id: 'call-garden', name: 'read_garden', parameters: '{}', result: 'Literal {{char}} result' }],
    } });
    fs.writeFileSync(f.chatPath, records.map(record => JSON.stringify(record)).join('\n'));
    const accepted = await acceptLabJob(f.request, { key: 'tools-and-lore', kind: 'prompting.scene', characterAvatar: 'nova.png',
        connectionProfileId: 'saved', presets: [{ apiId: 'openai', name: 'Default' }], turns: ['Describe home.'] });
    fs.unlinkSync(f.bookPath);
    await runLabJob(f.context(accepted), { generate: async ({ messages }) => {
        assert.match(JSON.stringify(messages), /Home: Earth is blue/);
        assert.equal(messages.find(message => message.role === 'tool')?.content, 'Literal {{char}} result');
        assert.equal(messages.find(message => message.tool_calls)?.tool_calls[0].id, 'call-garden');
        return { text: 'The saved exchange was retained.' };
    } });
    assert.equal(readLabRecord(f.base, 'tools-and-lore').result.columns[0].turns[0].text, 'The saved exchange was retained.');
});

test('damaged permanent Prompting completion evidence refuses reads and new writes without erasing data', async () => {
    const f = fixture();
    const saved = await acceptLabJob(f.request, { key: 'saved', kind: 'prompting.storage', method: 'saveSuite', args: [{ id: 'suite', name: 'Keep me' }] });
    await runLabJob(f.context(saved));
    const directory = roleplayStoreDirectory(f.base);
    const filename = path.join(directory, fs.readdirSync(directory).find(name => name.startsWith('prompting-')));
    const data = JSON.parse(fs.readFileSync(filename));
    data.applied.saved.hash = 'damaged';
    fs.writeFileSync(filename, JSON.stringify(data));
    const damaged = fs.readFileSync(filename, 'utf8');
    await assert.rejects(readPromptingStorage(f.base, f.account, 'listSuites'), /completion record needs recovery/);
    await assert.rejects(acceptLabJob(f.request, { key: 'new', kind: 'prompting.storage', method: 'clearAll', args: [] }), /completion record needs recovery/);
    assert.equal(fs.readFileSync(filename, 'utf8'), damaged);
});

test('scene prompts freeze Mewmory and preserve its live archive while omitting checkpointed old history', async () => {
    const f = fixture(), directories = f.base.directories;
    const png = fs.readFileSync(new URL('../default/content/backgrounds/__transparent.png', import.meta.url));
    fs.writeFileSync(path.join(directories.characters, 'nova.png'), writeCard(png, JSON.stringify({ name: 'Nova', description: 'An astronaut.', chat: 'scene' })));
    const records = JSON.parse('[' + fs.readFileSync(f.chatPath, 'utf8').split('\n').join(',') + ']');
    records.push({ name: 'User', mes: 'OLD PASSAGE: roses grow on the moon.', is_user: true });
    fs.writeFileSync(f.chatPath, records.map(record => JSON.stringify(record)).join('\n'));
    const config = defaultConfig();
    Object.assign(config, { autoUpdate: false, excludeHistory: true, historyWindow: 1, writerTokenizer: 'o200k_base' });
    fs.mkdirSync(path.join(directories.root, 'mewmory'), { recursive: true });
    fs.writeFileSync(path.join(directories.root, 'mewmory', 'config.json'), JSON.stringify(config));
    mutateState(directories, f.body.locator, state => {
        syncSources(state, records.slice(1), readContextSourcesSync(directories, f.body.locator, state,
            { metadata: records[0].chat_metadata, messages: records.slice(1) }));
        state.enabled = true;
        putRecord(state, validateRecord(state, { id: 'event:roses', kind: 'event', text: 'SAVED MEMORY: Nova planted lunar roses.',
            refs: [state.timeline[0]], subjectIds: [] }, { asOf: 0 }));
        for (const ref of state.timeline) state.checkpoints[refKey(ref)] = processingVersion(readConfig(directories));
    });
    const accepted = await acceptLabJob(f.request, { key: 'memory-scene', kind: 'prompting.scene', characterAvatar: 'nova.png',
        connectionProfileId: 'saved', presets: [{ apiId: 'openai', name: 'Default' }], turns: ['Tell me about lunar roses.'] });
    mutateState(directories, f.body.locator, state => { state.enabled = false; state.records[0].text = 'Later edited memory'; });
    const archive = fs.readFileSync(statePath(directories, f.body.locator), 'utf8');
    await runLabJob(f.context(accepted), { generate: async ({ messages }) => {
        assert.match(JSON.stringify(messages), /SAVED MEMORY: Nova planted lunar roses/);
        assert.doesNotMatch(JSON.stringify(messages), /Mewmory context [^\]]+ (?:begin|end)|event:roses|as of message|Sources:/);
        assert.doesNotMatch(JSON.stringify(messages), /Later edited memory/);
        assert.equal(messages.some(message => message.role === 'user' && message.content.startsWith('OLD PASSAGE')), false);
        return { text: 'A saved memory was used.' };
    } });
    assert.equal(fs.readFileSync(statePath(directories, f.body.locator), 'utf8'), archive);
    assert.equal(readLabRecord(f.base, 'memory-scene').result.columns[0].turns[0].text, 'A saved memory was used.');
});

test('one native scene retains every paid turn and builds later turns from the saved reply', async () => {
    const f = fixture();
    const accepted = await acceptLabJob(f.request, { key: 'scene', kind: 'prompting.scene', characterAvatar: 'nova.png',
        connectionProfileId: 'saved', presets: [{ apiId: 'openai', name: 'Default' }], turns: ['Describe Earth.', 'What grows there?'] });
    fs.unlinkSync(path.join(f.base.directories.characters, 'nova.png'));
    let calls = 0;
    const generate = async options => {
        calls++;
        assert.equal(options.context.owner, f.base.owner);
        assert.match(JSON.stringify(options.messages), /An astronaut/);
        if (calls === 2) assert.match(JSON.stringify(options.messages), /Blue oceans/);
        return { text: calls === 1 ? 'Blue oceans.' : 'Roses.' };
    };
    await runLabJob(f.context(accepted), { generate });
    const saved = readLabRecord(f.base, 'scene');
    assert.deepEqual(saved.result.columns[0].turns.map(turn => turn.text), ['Blue oceans.', 'Roses.']);
    assert.equal(saved.partial.completedRequests, 2);
    await runLabJob(f.context(accepted), { generate });
    assert.equal(calls, 2);
});

test('an unknown scene turn preserves earlier replies and never sends that turn automatically again', async () => {
    const f = fixture();
    const accepted = await acceptLabJob(f.request, { key: 'unknown-scene', kind: 'prompting.scene', characterAvatar: 'nova.png',
        connectionProfileId: 'saved', presets: [{ apiId: 'openai', name: 'Default' }], turns: ['First.', 'Second.', 'Third.'] });
    let calls = 0;
    const generate = options => providerStep(options.jobContext, options.stepNamespace, async () => {
        calls++;
        if (calls === 2) throw new Error('Connection lost after dispatch');
        return { text: 'Saved first reply.' };
    });
    await assert.rejects(runLabJob(f.context(accepted), { generate }), /Connection lost/);
    assert.equal(readLabRecord(f.base, 'unknown-scene').partial.columns[0].turns[0].text, 'Saved first reply.');
    await assert.rejects(runLabJob(f.context(accepted), { generate }), /unknown|interrupted/i);
    assert.equal(calls, 2);
});

test('frozen Labs exports use the same clean primary or fallback text for sections and totals', async () => {
    const f = fixture();
    const settingsPath = path.join(f.base.directories.root, 'settings.json');
    const settings = JSON.parse(fs.readFileSync(settingsPath));
    settings.oai_settings = { ...JSON.parse(fs.readFileSync(new URL('./fixtures/openai-default-preset.json', import.meta.url))), ...settings.oai_settings };
    fs.writeFileSync(settingsPath, JSON.stringify(settings));
    const png = fs.readFileSync(new URL('../default/content/backgrounds/__transparent.png', import.meta.url));
    fs.writeFileSync(path.join(f.base.directories.characters, 'nova.png'), writeCard(png, JSON.stringify({ name: 'Nova', description: 'An astronaut.', chat: 'scene' })));
    await savedSuite(f);
    const captured = await capturePromptingSuite(f.base, f.account, { suiteId: 'suite' });
    const item = captured.cases[0];
    assert.equal(item.error, undefined);
    item.context.memory = { enabled: true };
    const material = promptingMaterial(f.base.directories, item.context);
    const marker = { open: '[memory frozen begin]', close: '[memory frozen end]' };
    const primary = wrapMewmoryContext('PRIMARY reference', marker);
    const fallback = wrapMewmoryContext('FALLBACK reference', marker);
    const tokenCount = async value => typeof value === 'string' ? value.length : JSON.stringify(value).length;
    for (const [choice, passage] of [['primary', 'The moon garden grows roses.'], ['fallback', 'absent passage']]) {
        const memory = { enabled: true, npcText: '', memoryText: primary, excludedIndices: [], suppression: {
            marker, fallbackMemoryText: fallback, proof: [{ passageText: passage }], proposedPassagesSkipped: 1,
        } };
        let calls = 0;
        const run = await analysePromptingRun({ ...item, material, userMessage: item.testCase.userMessage }, tokenCount, async () => { calls++; return structuredClone(memory); });
        assert.equal(calls, 2, 'both frozen compilations use the same snapshot');
        const capture = run.capture;
        const exported = JSON.stringify({ messages: capture.messages, combinedPrompt: capture.combinedPrompt, sections: capture.sections, sourceTexts: capture.sourceTexts });
        assert.doesNotMatch(exported, /memory frozen (?:begin|end)/);
        assert.match(exported, choice === 'primary' ? /PRIMARY reference/ : /FALLBACK reference/);
        assert.doesNotMatch(exported, choice === 'primary' ? /FALLBACK reference/ : /PRIMARY reference/);
        assert.equal(capture.tokenTable.total, await tokenCount(capture.messages ?? capture.combinedPrompt));
        for (const section of capture.sections) assert.equal(section.tokens, section.content ? await tokenCount(section.content) : 0);
        assert.ok(capture.sections.some(section => section.content.includes(choice === 'primary' ? 'PRIMARY reference' : 'FALLBACK reference')));
    }
});

test('native prompt suites compile frozen sources, save checked runs, and do not resurrect a deleted run', async () => {
    const f = fixture();
    const settingsPath = path.join(f.base.directories.root, 'settings.json');
    const settings = JSON.parse(fs.readFileSync(settingsPath));
    settings.oai_settings = { ...JSON.parse(fs.readFileSync(new URL('./fixtures/openai-default-preset.json', import.meta.url))), ...settings.oai_settings };
    fs.writeFileSync(settingsPath, JSON.stringify(settings));
    for (const [method, value] of [['saveCase', { id: 'case', name: 'Nova prompt', pins: { characterAvatar: 'nova.png', connectionProfileId: 'saved' },
        userMessage: 'Describe the garden.', assertions: [] }], ['saveSuite', { id: 'suite', name: 'Native tests', caseIds: ['case'] }]]) {
        const accepted = await acceptLabJob(f.request, { key: method, kind: 'prompting.storage', method, args: [value] });
        await runLabJob(f.context(accepted));
    }
    const suite = await acceptLabJob(f.request, { key: 'suite-run', kind: 'prompting.suite', suiteId: 'suite' });
    fs.unlinkSync(path.join(f.base.directories.characters, 'nova.png'));
    await runLabJob(f.context(suite));
    const result = readLabRecord(f.base, 'suite-run').result;
    assert.equal(result.runs.length, 1);
    assert.equal(result.runs[0].error, null, JSON.stringify(result.runs[0].error));
    assert.match(JSON.stringify(result.runs[0].capture.messages), /An astronaut/);
    assert.match(JSON.stringify(result.runs[0].capture.messages), /Describe the garden/);
    assert.ok(result.runs[0].capture.tokenTable.total > 0);
    assert.match(JSON.stringify(result.runs[0].capture.messages), /<character_description>/);
    assert.equal(result.runs[0].environment.characterName, 'Nova');
    assert.equal(result.runs[0].environment.model, 'gpt-4o');
    assert.equal((await readPromptingStorage(f.base, f.account, 'getRun', [result.runs[0].id])).value.id, result.runs[0].id);
    const remove = await acceptLabJob(f.request, { key: 'delete-run', kind: 'prompting.storage', method: 'deleteRun', args: ['case', result.runs[0].id] });
    await runLabJob(f.context(remove));
    await runLabJob(f.context(suite));
    assert.equal((await readPromptingStorage(f.base, f.account, 'getRun', [result.runs[0].id])).value, null);
});

test('a Prompting Lab capture keeps a page-only bundled macro literal instead of refusing the saved preset', async () => {
    const f = fixture();
    const settingsPath = path.join(f.base.directories.root, 'settings.json');
    const settings = JSON.parse(fs.readFileSync(settingsPath));
    settings.oai_settings = { ...JSON.parse(fs.readFileSync(new URL('./fixtures/openai-default-preset.json', import.meta.url))), ...settings.oai_settings };
    settings.oai_settings.prompts = settings.oai_settings.prompts.map(prompt => prompt.identifier === 'main'
        ? { ...prompt, content: 'LAB-MARK {{dialoguecolors}} LAB-MARK' } : prompt);
    fs.writeFileSync(settingsPath, JSON.stringify(settings));
    for (const [method, value] of [['saveCase', { id: 'case', name: 'Colour prompt', pins: { characterAvatar: 'nova.png', connectionProfileId: 'saved' },
        userMessage: 'Describe the garden.', assertions: [] }], ['saveSuite', { id: 'suite', name: 'Colour tests', caseIds: ['case'] }]]) {
        const accepted = await acceptLabJob(f.request, { key: method, kind: 'prompting.storage', method, args: [value] });
        await runLabJob(f.context(accepted));
    }
    const suite = await acceptLabJob(f.request, { key: 'colour-run', kind: 'prompting.suite', suiteId: 'suite' });
    await runLabJob(f.context(suite));
    const [run] = readLabRecord(f.base, 'colour-run').result.runs;
    assert.equal(run.error, null, JSON.stringify(run.error));
    assert.match(JSON.stringify(run.capture.messages), /LAB-MARK \{\{dialoguecolors\}\} LAB-MARK/);
});

test('prompt comparisons capture server characters and retain both paid results for replay', async () => {
    const f = fixture();
    const accepted = await acceptLabJob(f.request, { key: 'experiment', kind: 'prompting.requests', operation: 'experiment',
        profileId: 'saved', characterAvatar: 'nova.png', promptA: 'Be precise.', promptB: 'Be brief.', scenario: 'Describe Earth.' });
    fs.unlinkSync(path.join(f.base.directories.characters, 'nova.png'));
    let calls = 0;
    const generate = async options => {
        calls++;
        assert.match(options.messages[1].content, /An astronaut/);
        return { text: options.messages[0].content };
    };
    await runLabJob(f.context(accepted), { generate });
    assert.deepEqual(readLabRecord(f.base, 'experiment').result.map(reply => reply.text), ['Be precise.', 'Be brief.']);
    await runLabJob(f.context(accepted), { generate });
    assert.equal(calls, 2);
});

test('Prompting Lab storage publishes once after a lost acknowledgement and never restores deleted records', async () => {
    const f = fixture();
    const save = await acceptLabJob(f.request, { key: 'save-suite', kind: 'prompting.storage', method: 'saveSuite', args: [{ id: 'suite', name: 'Moon tests' }] });
    await assert.rejects(runLabJob(f.context(save), { beforeStoragePublish: () => { throw new Error('lost after publication'); } }), /lost after publication/);
    assert.equal((await readPromptingStorage(f.base, f.account, 'getSuite', ['suite'])).value.name, 'Moon tests');
    await runLabJob(f.context(save));
    const remove = await acceptLabJob(f.request, { key: 'delete-suite', kind: 'prompting.storage', method: 'deleteSuite', args: ['suite'] });
    await runLabJob(f.context(remove));
    await runLabJob(f.context(save));
    assert.equal((await readPromptingStorage(f.base, f.account, 'getSuite', ['suite'])).value, null);
});

test('Prompting Lab storage refuses concurrent stale writes and retains legacy input on conflict', async () => {
    const f = fixture();
    const input = { kind: 'prompting.storage', method: 'saveSuite', args: [{ id: 'suite', name: 'First' }] };
    const first = await acceptLabJob(f.request, { ...input, key: 'first' });
    const stale = await acceptLabJob(f.request, { ...input, key: 'stale', args: [{ id: 'suite', name: 'Stale' }] });
    await runLabJob(f.context(first));
    await assert.rejects(runLabJob(f.context(stale)), /changed after/);
    assert.equal(readLabRecord(f.base, 'stale').state, 'refused');
    const legacy = await acceptLabJob(f.request, { key: 'legacy', kind: 'prompting.storage', method: 'importLegacy',
        args: [[['suite:suite', { id: 'suite', name: 'Legacy' }]]] });
    await assert.rejects(runLabJob(f.context(legacy)), /browser copy was retained/);
    assert.equal((await readPromptingStorage(f.base, f.account, 'getSuite', ['suite'])).value.name, 'First');
});

test('Prompting Lab side rail can read its saved counts', async () => {
    const f = fixture();
    await savedSuite(f);
    const inventory = (await readPromptingStorage(f.base, f.account, 'getInventory', [])).value;
    assert.equal(inventory.cases, 1);
    assert.equal(inventory.suites, 1);
    assert.equal(inventory.runs, 0);
    assert.equal((await readPromptingStorage(f.base, f.account, 'countRuns', [])).value, 0);
});

test('Prompting Lab keeps prompts recorded while the Token log was the Token ledger', async () => {
    const f = fixture();
    const entry = (id, total) => ({ id, at: '2026-12-01T10:00:00.000Z', kind: 'normal', apiType: 'cc', characterName: 'Miso', total, sections: [{ id: 'main', label: 'Main', tokens: total }] });
    const write = async (key, method, args) => runLabJob(f.context(await acceptLabJob(f.request, { key, kind: 'prompting.storage', method, args })));
    const read = async (method, args = []) => (await readPromptingStorage(f.base, f.account, method, args)).value;
    const database = () => withRoleplayAccount(f.base, f.account, readPromptingDatabaseLocked);

    await write('first', 'saveLogEntry', [entry('one', 10)]);
    const { filename, value } = database();
    const data = Object.fromEntries(Object.entries(value.data).map(([key, item]) => [key === 'index:log' ? 'index:ledger' : key.replace(/^log:/, 'ledger:'), item]));
    assert.deepEqual(Object.keys(data).filter(key => key.includes('ledger')).sort(), ['index:ledger', 'ledger:one']);
    fs.writeFileSync(filename, JSON.stringify({ ...value, data }));

    assert.deepEqual((await read('listLog')).map(item => [item.id, item.total]), [['one', 10]]);
    assert.equal(await read('countLedger'), 1, 'a tab opened before the update still reads its recordings');

    await write('second', 'saveLedgerEntry', [entry('two', 20)]);
    assert.deepEqual((await read('listLedger')).map(item => item.id).sort(), ['one', 'two']);
    assert.deepEqual(Object.keys(database().value.data).filter(key => key.includes('ledger')), [], 'the next write saves the current names');

    await write('browser-copy', 'importLegacy', [[['index:ledger', ['zero', 'one']], ['ledger:zero', entry('zero', 5)]]]);
    assert.equal(await read('countLog'), 3);
    assert.equal((await read('listLog')).length, 3);
    assert.deepEqual(Object.keys(database().value.data).filter(key => key.includes('ledger')), []);

    await write('prune', 'pruneLedger', [1]);
    assert.equal(await read('countLog'), 1);
    await write('clear', 'clearLedger', []);
    assert.equal(await read('countLog'), 0);
});

test('saved scan tests use retained server evidence, reviewed metadata writes and frozen native replay batches', async () => {
    const f = fixture();
    const scan = await acceptLabJob(f.request, { key: 'scan', kind: 'world-info.scan', book: 'Garden', mode: 'text', text: 'Earth' });
    await runLabJob(f.context(scan));
    const record = readLabRecord(f.base, 'scan');
    const input = { key: 'save-test', kind: 'world-info.case', operation: 'save', book: 'Garden', name: 'Earth test',
        scanKey: record.key, scanHash: record.resultHash, confirmReplayStorage: true };
    await assert.rejects(acceptLabJob(f.request, { ...input, key: 'forged', scanHash: 'forged' }), /missing or changed/);
    const proposal = await acceptLabJob(f.request, input);
    await runLabJob(f.context(proposal));
    const proposed = readLabRecord(f.base, 'save-test');
    assert.equal(storedCases(JSON.parse(fs.readFileSync(f.bookPath))).length, 0);
    const apply = await acceptLabJob(f.request, { key: 'save-test-apply', kind: 'apply', proposalKey: proposed.key, resultHash: proposed.resultHash });
    await runLabJob(f.context(apply));
    const listed = listWorldInfoCases(f.base, f.account);
    assert.equal(listed.cases.length, 1);
    const reference = { id: listed.cases[0].id, book: 'Garden' };
    const replay = await acceptLabJob(f.request, { key: 'replay', kind: 'world-info.tests', cases: [reference] });
    const changed = JSON.parse(fs.readFileSync(f.bookPath));
    changed.entries[3].content = 'Edited after test acceptance';
    fs.writeFileSync(f.bookPath, JSON.stringify(changed));
    await runLabJob(f.context(replay));
    assert.equal(readLabRecord(f.base, 'replay').result.passed, true);
    const fresh = await acceptLabJob(f.request, { key: 'changed-replay', kind: 'world-info.tests', cases: [reference] });
    await runLabJob(f.context(fresh));
    assert.equal(readLabRecord(f.base, 'changed-replay').result.passed, false);
    const deletion = await acceptLabJob(f.request, { key: 'delete-test', kind: 'world-info.case', operation: 'delete', ...reference });
    await runLabJob(f.context(deletion));
    assert.equal(listWorldInfoCases(f.base, f.account).cases.length, 1);
    const deletionRecord = readLabRecord(f.base, 'delete-test');
    const deleteApply = await acceptLabJob(f.request, { key: 'delete-apply', kind: 'apply', proposalKey: deletionRecord.key, resultHash: deletionRecord.resultHash });
    await runLabJob(f.context(deleteApply));
    assert.equal(listWorldInfoCases(f.base, f.account).cases.length, 0);
    await assert.rejects(acceptLabJob(f.request, { key: 'repeat-delete', kind: 'apply', proposalKey: deletionRecord.key, resultHash: deletionRecord.resultHash }), /already been applied/);
});

test('distillation freezes saved chat, retains proposals after pruning, and never edits the book', async () => {
    const f = fixture();
    const before = fs.readFileSync(f.bookPath, 'utf8');
    const accepted = await acceptLabJob(f.request, f.body);
    fs.writeFileSync(f.chatPath, 'later chat edits');
    let calls = 0;
    await runLabJob(f.context(accepted), { generate: async options => {
        calls++;
        assert.match(options.messages[0].content, /moon garden grows roses/);
        return generate();
    } });
    assert.equal(fs.readFileSync(f.bookPath, 'utf8'), before);
    const result = readLabRecord(f.base, f.body.key);
    assert.equal(result.result.proposals.length, 2);
    fs.rmSync(path.join(f.base.directories.root, 'jobs'), { recursive: true, force: true });
    const duplicate = await acceptLabJob(f.request, f.body);
    assert.equal(duplicate.created, false);
    assert.equal(duplicate.job, null);
    assert.deepEqual(duplicate.record.result, result.result);
    assert.equal(calls, 1);
});

test('reviewed subsets append once and allow the remaining subset without discarding old entries', async () => {
    const f = fixture();
    const record = await ready(f);
    const first = await acceptLabJob(f.request, applyBody(record));
    await runLabJob(f.context(first));
    await runLabJob(f.context(first));
    const second = await acceptLabJob(f.request, applyBody(record, [1], 'apply-two'));
    await runLabJob(f.context(second));
    const book = JSON.parse(fs.readFileSync(f.bookPath));
    assert.equal(Object.keys(book.entries).length, 3);
    assert.equal(book.entries[3].content, 'Earth is blue.');
    assert.deepEqual(readLabRecord(f.base, record.key).review.usedIds, [0, 1]);
    await assert.rejects(acceptLabJob(f.request, applyBody(record, [0], 'apply-again')), /already been added/);
});

test('a concurrent lorebook edit refuses reviewed apply and keeps both old and proposed content', async () => {
    const f = fixture();
    const record = await ready(f);
    const accepted = await acceptLabJob(f.request, applyBody(record));
    fs.writeFileSync(f.bookPath, JSON.stringify({ entries: { 3: { uid: 3, content: 'A newer edit.' } } }));
    await assert.rejects(runLabJob(f.context(accepted)), /changed while.*reviewed/);
    assert.equal(JSON.parse(fs.readFileSync(f.bookPath)).entries[3].content, 'A newer edit.');
    assert.equal(readLabRecord(f.base, 'apply-one').state, 'refused');
    assert.equal(readLabRecord(f.base, record.key).result.proposals.length, 2);
});

authoringRenameTest('a crash after book publication reconciles the physical write and does not append twice', async () => {
    const f = fixture();
    const record = await ready(f);
    const accepted = await acceptLabJob(f.request, applyBody(record));
    await assert.rejects(runLabJob(f.context(accepted), { afterPublication: name => { if (name === 'book') throw new Error('process died'); } }), /process died/);
    assertSavedAuthoring(f.base.directories.root, readLabRecord(f.base, 'apply-one').effects);
    assert.equal(Object.keys(JSON.parse(fs.readFileSync(f.bookPath)).entries).length, 2);
    assert.throws(() => withRoleplayAccount(f.base, f.account, lease => assertNativeMediaTargetIdle(lease, { kind: 'world-info', id: 'Garden' })), /unfinished reviewed/);
    await runLabJob(f.context(accepted));
    assert.equal(Object.keys(JSON.parse(fs.readFileSync(f.bookPath)).entries).length, 2);
    withRoleplayAccount(f.base, f.account, lease => assertNativeMediaTargetIdle(lease, { kind: 'world-info', id: 'Garden' }));
    fs.unlinkSync(f.bookPath);
    await runLabJob(f.context(accepted));
    assert.equal(fs.existsSync(f.bookPath), false, 'completed work must not resurrect a deleted book');
});

test('an unknown paid result is not dispatched again by recovery', async () => {
    const f = fixture();
    const accepted = await acceptLabJob(f.request, f.body);
    const context = f.context(accepted);
    let calls = 0;
    const unknown = () => providerStep(context, 'test-provider', async () => { calls++; throw new Error('connection lost'); });
    await assert.rejects(runLabJob(context, { generate: unknown }), /connection lost/);
    await assert.rejects(runLabJob(context, { generate: unknown }), /unknown/);
    assert.equal(calls, 1);
});

const replacementBody = (f, key = 'replacement', extra = {}) => ({ ...f.body, key, previousKey: f.body.key,
    previousRevision: readLabRecord(f.base, f.body.key)?.lifecycle?.revision ?? 0, ...extra });

test('failed distillation retires its slot and replacement captures the current chat, book and connection', async () => {
    const f = fixture(), old = await acceptLabJob(f.request, f.body);
    updateJob(f.base.directories, old.job.id, { state: 'failed', error: { message: 'Bad Request', status: 400, code: 'UPSTREAM_400' } });
    assert.equal(readLabRecord(f.base, f.body.key).lifecycle.uncertain, false);
    fs.copyFileSync(f.chatPath, path.join(path.dirname(f.chatPath), 'changed.jsonl'));
    fs.copyFileSync(f.bookPath, path.join(path.dirname(f.bookPath), 'Changed.json'));
    const settingsFile = path.join(f.base.directories.root, 'settings.json');
    const settings = JSON.parse(fs.readFileSync(settingsFile));
    settings.extension_settings.connectionManager.profiles.push({ id: 'other', api: 'openai', model: 'gpt-4o' });
    fs.writeFileSync(settingsFile, JSON.stringify(settings));
    const next = await replaceDistillation(f.request, replacementBody(f, 'current', { book: 'Changed', profileId: 'other', locator: { ...f.body.locator, chat: 'changed' } }));
    assert.notEqual(next.job.id, old.job.id);
    const saved = readLabRecord(f.base, 'current');
    assert.equal(saved.requestInput.book, 'Changed');
    assert.equal(saved.requestInput.profileId, 'other');
    assert.equal(saved.requestInput.locator.chat, 'changed');
    assert.equal((await acceptLabJob(f.request, f.body)).created, false);
    assert.equal(getJob(f.base.directories, old.job.id).state, 'failed');
    assert.throws(() => retryDistillJob(f.base, old.job), /no longer active/);
    await assert.rejects(runLabJob(f.context(old), { generate }), /retired/);
});

test('generic Jobs retry reconciles failure before the first Labs read and preserves saved completion guidance', async () => {
    for (const completed of [false, true]) {
        const f = fixture(), accepted = await acceptLabJob(f.request, f.body);
        if (completed) writeArtifact(f.base.directories, accepted.job.id, 'result', { target: accepted.record.plan.target,
            proposals: proposals.map((proposal, id) => ({ ...proposal, id })), chunks: 1 });
        updateJob(f.base.directories, accepted.job.id, { state: 'failed', error: { message: 'Bad Request', status: 400 } });
        assert.throws(() => retryDistillJob(f.base, getJob(f.base.directories, accepted.job.id)),
            error => error.code === (completed ? 'DISTILL_COMPLETED' : 'DISTILL_RETIRED'));
        assert.equal(getJob(f.base.directories, accepted.job.id).state, 'failed');
        const record = readLabRecord(f.base, f.body.key);
        assert.equal(completed ? record.state === 'completed' : record.lifecycle.retired, true);
    }
});

test('uncertain distillation requires consent before one durable replacement, including competing tabs and lost acknowledgement', async () => {
    const f = fixture(), old = await acceptLabJob(f.request, f.body);
    let calls = 0;
    await assert.rejects(runLabJob(f.context(old), { generate: () => providerStep(f.context(old), 'uncertain', async () => {
        calls++; throw new Error('lost provider reply');
    }) }), /lost provider/);
    updateJob(f.base.directories, old.job.id, { state: 'interrupted' });
    const body = replacementBody(f);
    await assert.rejects(replaceDistillation(f.request, body), /may still be processing/);
    assert.equal(readLabRecord(f.base, f.body.key).lifecycle.replacement, undefined);
    const [first, second] = await Promise.all([
        replaceDistillation(f.request, { ...body, consent: true }),
        replaceDistillation(f.request, { ...body, key: 'competing', consent: true }),
    ]);
    assert.equal(first.job.id, second.job.id);
    const replay = await replaceDistillation(f.request, { ...body, consent: true });
    assert.equal(replay.job.id, first.job.id);
    assert.equal(calls, 1);
    await runLabJob(f.context(first), { generate: async () => { calls++; return generate(); } });
    assert.equal(calls, 2);
    assert.equal(readLabRecord(f.base, f.body.key).lifecycle.uncertain, true);
    assert.equal(readLabRecord(f.base, first.record.key).state, 'completed');
});

test('an uncertain replacement failure needs its own explicit retry decision', async () => {
    const f = fixture(), old = await acceptLabJob(f.request, f.body);
    updateJob(f.base.directories, old.job.id, { state: 'failed' });
    const next = await replaceDistillation(f.request, replacementBody(f));
    await assert.rejects(providerStep(f.context(next), 'second-unknown', async () => { throw new Error('second lost reply'); }), /second lost/);
    updateJob(f.base.directories, next.job.id, { state: 'interrupted' });
    const previous = readLabRecord(f.base, next.record.key);
    await assert.rejects(replaceDistillation(f.request, { ...f.body, key: 'third', previousKey: previous.key,
        previousRevision: previous.lifecycle.revision }), /may still be processing/);
    assert.equal(readLabRecord(f.base, 'third'), null);
});

test('history cleanup saves uncertain outcome before deleting provider evidence and preserves completed proposals', async () => {
    const f = fixture(), old = await acceptLabJob(f.request, f.body);
    await assert.rejects(providerStep(f.context(old), 'lost', async () => { throw new Error('lost'); }), /lost/);
    updateJob(f.base.directories, old.job.id, { state: 'failed', finishedAt: Date.now() - 1000 });
    clearFinishedJobs(f.base.directories, { owner: f.base.owner });
    assert.equal(getJob(f.base.directories, old.job.id), null);
    const missing = readLabRecord(f.base, f.body.key);
    assert.equal(missing.lifecycle.reason, 'cleared');
    assert.equal(missing.lifecycle.uncertain, true);
    assert.equal(missing.lifecycle.removed, true);
    await assert.rejects(replaceDistillation(f.request, replacementBody(f)), /may still be processing/);
    const next = await replaceDistillation(f.request, replacementBody(f, 'after-cleanup', { consent: true }));
    await runLabJob(f.context(next), { generate });
    updateJob(f.base.directories, next.job.id, { state: 'completed', finishedAt: Date.now() - 20 * 60 * 1000 });
    clearFinishedJobs(f.base.directories, { owner: f.base.owner });
    assert.equal(readLabRecord(f.base, next.record.key).result.proposals.length, 2);
});

test('cleanup retains a saved provider reply before proposal parsing and reconciles the final-result crash gap', async () => {
    for (const finalResult of [false, true]) {
        const f = fixture(), old = await acceptLabJob(f.request, f.body);
        await providerStep(f.context(old), 'saved-before-parsing', generate);
        if (finalResult) writeArtifact(f.base.directories, old.job.id, 'result', { target: old.record.plan.target, proposals, chunks: 1 });
        updateJob(f.base.directories, old.job.id, { state: 'failed', finishedAt: Date.now() - 1000 });
        clearFinishedJobs(f.base.directories, { owner: f.base.owner });
        const retained = readLabRecord(f.base, old.record.key);
        assert.equal(getJob(f.base.directories, old.job.id), null);
        assert.equal((finalResult ? retained.result : retained.partial).proposals.length, 2);
        assert.equal(retained.state, finalResult ? 'completed' : 'accepted');
        if (finalResult) assert.equal(retained.partial, undefined);
        else assert.equal(retained.lifecycle.uncertain, false);
    }
});

test('restart replay cannot shrink retained proposals or misidentify the latest saved provider checkpoint before cleanup', async () => {
    for (const savedCount of [2, 3]) {
        const f = fixture(), old = await acceptLabJob(f.request, f.body), context = f.context(old);
        const saved = Array.from({ length: 3 }, (_, index) => ({ title: `Saved concept ${index}`, keys: [`saved-${index}`], content: `Saved reply ${index}.` }));
        let calls = 0;
        for (let index = 0; index < 3; index++) await providerStep(context, `chunk-${index}`, async () => {
            calls++;
            return { text: JSON.stringify([saved[index]]) };
        });
        writeArtifact(f.base.directories, old.job.id, 'distill-chunks', ['one', 'two', 'three']);
        distillTransaction(f.base, f.account, (_lease, tx) => {
            const value = tx.read(old.record.key);
            value.partial = { target: value.plan.target, proposals: saved.slice(0, savedCount).map((proposal, id) => ({ ...proposal, id })),
                lastProviderStep: `provider:chunk-${savedCount - 1}`, chunks: 3, failedChunks: 0, dropped: 0, incomplete: true };
            tx.write(value);
        });
        await assert.rejects(runDistill({ ...context, progress: async progress => {
            if (progress.completed === 1) throw new Error('stopped during cached replay');
        } }, { generate: async options => readArtifact(f.base.directories, old.job.id,
            `provider:chunk-${Number(options.stepNamespace.split(':')[1])}`) }), /cached replay/);
        updateJob(f.base.directories, old.job.id, { state: 'cancelled', finishedAt: Date.now() });
        clearFinishedJobs(f.base.directories, { owner: f.base.owner });
        const retained = readLabRecord(f.base, old.record.key);
        assert.equal(retained.partial.proposals.length, 3);
        assert.equal(retained.partial.lastProviderStep, 'provider:chunk-2');
        assert.equal(calls, 3);
        assert.equal(getJob(f.base.directories, old.job.id), null);
    }
});

test('legacy absence remains uncertain and a replacement fences a delayed initial submission', async () => {
    const f = fixture();
    const next = await replaceDistillation(f.request, { ...replacementBody(f), consent: true, previousBody: f.body });
    const delayed = await acceptLabJob(f.request, f.body);
    assert.equal(delayed.job, null);
    assert.equal(delayed.record.lifecycle.reason, 'superseded');
    assert.equal(delayed.record.lifecycle.uncertain, true);
    await runLabJob(f.context(next), { generate });
    assert.equal(readLabRecord(f.base, next.record.key).state, 'completed');
});

test('invalid replacement controls do not fence the previous operation and corrected controls can try again', async () => {
    const f = fixture(), old = await acceptLabJob(f.request, f.body);
    updateJob(f.base.directories, old.job.id, { state: 'failed' });
    const invalid = replacementBody(f, 'invalid', { book: 'Missing' });
    await assert.rejects(replaceDistillation(f.request, invalid), /Missing|found|exist/);
    assert.equal(refuseLabSubmission(f.base, f.account,
        { ...f.body, key: 'invalid', book: 'Missing' }, 'Missing book'), true);
    assert.equal(readLabRecord(f.base, f.body.key).lifecycle.replacement, undefined);
    const corrected = await replaceDistillation(f.request, replacementBody(f, 'corrected'));
    assert.equal(corrected.created, true);
    assert.equal(readLabRecord(f.base, 'invalid').state, 'refused');
});

test('definite job-store refusal after fencing closes only that replacement and permits corrected later attempts', async () => {
    const f = fixture(), old = await acceptLabJob(f.request, f.body);
    updateJob(f.base.directories, old.job.id, { state: 'failed' });
    const seed = acceptJob(f.base.directories, { owner: f.base.owner, type: 'fixture.test', submissionKey: 'seed', intent: {} }).job;
    mutateJobs(f.base.directories, store => {
        store.jobs = Object.fromEntries(Array.from({ length: JOB_LIMIT }, (_, index) => {
            const job = { ...seed, id: `busy-${index}`, state: 'waiting' };
            return [jobKey(job.id), job];
        }));
        return { changed: true };
    });
    await assert.rejects(replaceDistillation(f.request, replacementBody(f, 'rejected-after-fence')), error => error.code === 'JOB_STORE_FULL' && error.notAccepted === true);
    assert.equal(readLabRecord(f.base, 'rejected-after-fence').state, 'refused');
    assert.equal(readLabRecord(f.base, f.body.key).lifecycle.replacement.key, 'rejected-after-fence');
    assert.equal(refuseLabSubmission(f.base, f.account, { ...f.body, key: 'rejected-after-fence' }, 'full'), false);
    updateJob(f.base.directories, 'busy-0', { state: 'completed' });
    const next = await replaceDistillation(f.request, replacementBody(f, 'corrected-after-fence'));
    assert.equal(next.created, true);
    assert.equal(next.record.key, 'corrected-after-fence');
    assert.equal(readLabRecord(f.base, f.body.key).lifecycle.replacement.key, 'corrected-after-fence');
});

test('completion discovered before replacement keeps the result and requires another deliberate action', async () => {
    const f = fixture(), old = await acceptLabJob(f.request, f.body);
    const body = { ...replacementBody(f), consent: true };
    await runLabJob(f.context(old), { generate });
    await assert.rejects(replaceDistillation(f.request, body), /finished.*saved proposals/);
    assert.equal(readLabRecord(f.base, 'replacement'), null);
    assert.equal(readLabRecord(f.base, f.body.key).result.proposals.length, 2);
});

test('count pruning and expiry preserve distillation outcome classification before history disappears', async (t) => {
    const now = Date.now();
    t.mock.method(Date, 'now', () => now);
    for (const expiry of [false, true]) {
        const f = fixture(), old = await acceptLabJob(f.request, f.body);
        updateJob(f.base.directories, old.job.id, { state: 'failed', dismissed: !expiry, finishedAt: Date.now() - (expiry ? JOB_FAILURE_RETENTION_MS + 1000 : 1000) });
        const seed = acceptJob(f.base.directories, { owner: f.base.owner, type: 'fixture.test', submissionKey: 'seed', intent: {} }).job;
        mutateJobs(f.base.directories, store => {
            // Count pruning orders by updatedAt, not finishedAt. Keep the old job
            // strictly older even when every fixture write shares a millisecond.
            store.jobs[jobKey(old.job.id)].updatedAt = now - 1000;
            for (let index = 0; index < JOB_LIMIT + 2; index++) {
                const job = { ...seed, id: `fixture-${index}`, state: 'completed', updatedAt: Date.now(), finishedAt: Date.now() };
                store.jobs[jobKey(job.id)] = job;
            }
            return { changed: true };
        });
        assert.equal(getJob(f.base.directories, old.job.id), null);
        const record = readLabRecord(f.base, f.body.key);
        assert.equal(record.lifecycle.reason, 'missing');
        assert.equal(record.lifecycle.uncertain, false);
    }
});

test('abandoned Distiller reservations are released at the job log threshold without deleting records or unrelated reservations', async () => {
    const f = fixture();
    for (let index = 0; index < LAB_STORE_LIMIT / LAB_RECORD_LIMIT; index++) {
        const accepted = admitLabJob(f.base, f.account, { key: `abandoned-${index}`, kind: index === 0 ? 'prompting.requests' : 'distill', input: {}, plan: { frozen: true }, label: 'Test' });
        updateJob(f.base.directories, accepted.job.id, { state: 'failed' });
    }
    reconcileDistillations(f.base, f.account);
    const admitted = await acceptLabJob(f.request, f.body);
    assert.equal(admitted.created, true);
    assert.equal(listLabRecords(f.base).length, 33);
    assert.equal(readLabRecord(f.base, 'abandoned-0').lifecycle, undefined);
    assert.equal(readLabRecord(f.base, 'abandoned-1').lifecycle.retired, true);
    await runLabJob(f.context(admitted), { generate });
    assert.equal(readLabRecord(f.base, admitted.record.key).result.proposals.length, 2);
});

test('late old provider reply remains saved under its original operation after a live replacement', async () => {
    const f = fixture(), old = await acceptLabJob(f.request, f.body);
    const { registerHandler, setDirectoriesResolver, testExports } = await import('../src/jobs/runner.js');
    let release, started;
    const waiting = new Promise(resolve => { started = resolve; });
    registerHandler('labs.distill', context => runLabJob(context, { generate: () => providerStep(context, 'late-provider', async () => {
        started();
        return new Promise(resolve => { release = () => resolve({ text: JSON.stringify(proposals) }); });
    }) }));
    setDirectoriesResolver(() => f.base.directories);
    const running = testExports.runJob(old.job);
    await waiting;
    const next = await replaceDistillation(f.request, replacementBody(f, 'live-replacement', { consent: true }));
    release();
    await running;
    const late = readLabRecord(f.base, old.record.key);
    assert.equal(late.state, 'completed');
    assert.equal(late.result.proposals.length, 2);
    assert.equal(late.result.incomplete, true);
    assert.equal(readLabRecord(f.base, next.record.key).state, 'accepted');
    assert.equal(getJob(f.base.directories, old.job.id).state, 'cancelled');
    assert.equal(JSON.parse(fs.readFileSync(f.bookPath)).entries[3].content, 'Earth is blue.');
});

test('preparing replacement survives a crash after its fence and is resumed from server-captured controls', async () => {
    const f = fixture(), old = await acceptLabJob(f.request, f.body);
    updateJob(f.base.directories, old.job.id, { state: 'failed' });
    const previous = readLabRecord(f.base, f.body.key);
    const input = { ...f.body };
    const kind = input.kind;
    delete input.key; delete input.kind;
    const successor = { ...previous, key: 'crash-successor', state: 'preparing', jobId: null, requestInput: input,
        requestHash: roleplayHash({ kind, input }), lifecycle: undefined };
    delete successor.lifecycle;
    distillTransaction(f.base, f.account, (lease, tx) => {
        tx.write(successor);
        fenceDistillation(lease, { previousKey: previous.key, previousRevision: previous.lifecycle.revision, key: successor.key, consent: false }, successor);
    });
    const recovered = await replaceDistillation(f.request, replacementBody(f, 'other-device-key', { book: 'Different ignored controls' }));
    assert.equal(recovered.record.key, successor.key);
    assert.equal(recovered.record.requestInput.book, 'Garden');
    assert.ok(recovered.job);
    assert.equal((await replaceDistillation(f.request, replacementBody(f, 'later-tab'))).job.id, recovered.job.id);
});

test('a retired preparing original cannot admit a delayed job after replacement', async () => {
    const f = fixture(), old = await acceptLabJob(f.request, f.body);
    mutateJobs(f.base.directories, store => { delete store.jobs[jobKey(old.job.id)]; return { changed: true }; });
    distillTransaction(f.base, f.account, (_lease, tx) => {
        const value = tx.read(f.body.key);
        value.state = 'preparing'; value.jobId = null; delete value.lifecycle;
        tx.write(value);
    });
    const next = await replaceDistillation(f.request, replacementBody(f, 'replace-preparing', { consent: true }));
    const delayed = await acceptLabJob(f.request, f.body);
    assert.equal(delayed.job, null);
    assert.equal(delayed.created, false);
    assert.equal(delayed.record.lifecycle.reason, 'superseded');
    assert.ok(next.job);
});

test('live replacement at the reservation boundary preserves bounded room for a late old result', async () => {
    const f = fixture(), old = await acceptLabJob(f.request, f.body);
    for (let index = 0; index < 31; index++) admitLabJob(f.base, f.account, { key: `live-quota-${index}`, kind: 'distill', input: {}, plan: { frozen: true }, label: 'Quota fixture' });
    const { registerHandler, setDirectoriesResolver, testExports } = await import('../src/jobs/runner.js');
    let release, started;
    const waiting = new Promise(resolve => { started = resolve; });
    registerHandler('labs.distill', context => runLabJob(context, { generate: () => providerStep(context, 'quota-late', async () => {
        started();
        return new Promise(resolve => { release = () => resolve({ text: JSON.stringify(proposals) }); });
    }) }));
    setDirectoriesResolver(() => f.base.directories);
    const running = testExports.runJob(old.job);
    await waiting;
    await assert.rejects(replaceDistillation(f.request, replacementBody(f, 'no-room', { consent: true })), /no room/);
    assert.equal(readLabRecord(f.base, f.body.key).lifecycle?.replacement, undefined);
    // Retained receipt bytes still count: freeing one exact reservation is not enough headroom.
    for (const key of ['live-quota-0', 'live-quota-1']) {
        const released = readLabRecord(f.base, key);
        updateJob(f.base.directories, released.jobId, { state: 'failed' });
    }
    const next = await replaceDistillation(f.request, replacementBody(f, 'bounded-replacement', { consent: true }));
    release();
    await running;
    assert.equal(readLabRecord(f.base, old.record.key).result.proposals.length, 2);
    assert.equal(readLabRecord(f.base, next.record.key).state, 'accepted');
    assert.equal(listLabRecords(f.base).length, 33);
});

for (const source of ['nanogpt', 'koboldcpp']) test(`${source} Distiller recovery prepares its real backend request once per admitted attempt`, async () => {
    const f = fixture(), directories = f.base.directories;
    const settingsFile = path.join(directories.root, 'settings.json');
    const settings = JSON.parse(fs.readFileSync(settingsFile));
    settings.max_context = 8192;
    if (source === 'nanogpt') {
        fs.writeFileSync(path.join(directories.root, 'secrets.json'), JSON.stringify({ api_key_nanogpt: [{ id: 'fake-nano', value: 'fake-fixture-key-only', active: true }] }));
        settings.extension_settings.connectionManager.profiles = [{ id: 'saved', api: 'nanogpt', model: 'gpt-4o', 'secret-id': 'fake-nano' }];
    } else {
        settings.extension_settings.connectionManager.profiles = [{ id: 'saved', mode: 'tc', api: 'kcpp', model: 'gpt-4o', tokenizer: 2, 'api-url': 'http://127.0.0.1:18000' }];
        settings.textgenerationwebui_settings = { ...providerSettings, type: 'koboldcpp', api_server: 'http://127.0.0.1:18000',
            banned_tokens: '', global_banned_tokens: '', logit_bias: [], dry_sequence_breakers: '[]', negative_prompt: '' };
        settings.power_user = { tokenizer: 2, custom_stopping_strings: '[]', instruct: { ...instructSettings, enabled: false } };
    }
    fs.writeFileSync(settingsFile, JSON.stringify(settings));
    let calls = 0;
    const run = refused => ({ generate: options => runChatProfile({ ...options, fetch: async (url, request) => {
        calls++;
        const body = JSON.parse(request.body);
        assert.equal(url, source === 'nanogpt' ? 'https://nano-gpt.com/api/v1/chat/completions' : 'http://127.0.0.1:18000/v1/completions');
        assert.equal(body.max_tokens, 1500);
        assert.match(source === 'nanogpt' ? body.messages[0].content : body.prompt, /moon garden grows roses/);
        if (refused) return new Response(JSON.stringify({ error: { message: 'Fixture Bad Request' } }), { status: 400, statusText: 'Bad Request' });
        return new Response(JSON.stringify(source === 'nanogpt'
            ? { choices: [{ message: { role: 'assistant', content: JSON.stringify(proposals) } }] }
            : { choices: [{ text: JSON.stringify(proposals) }] }));
    } }) });
    const old = await acceptLabJob(f.request, f.body);
    await assert.rejects(runLabJob(f.context(old), run(true)), /Bad Request|400|Fixture/);
    updateJob(directories, old.job.id, { state: 'failed', error: { status: 400, code: 'FIXTURE_REFUSAL', message: 'Fixture Bad Request' } });
    assert.equal(readLabRecord(f.base, f.body.key).lifecycle.uncertain, false);
    const next = await replaceDistillation(f.request, replacementBody(f, `${source}-recovery`));
    await runLabJob(f.context(next), run(false));
    assert.equal(calls, 2);
    assert.equal(readLabRecord(f.base, next.record.key).result.proposals.length, 2);
    assert.equal(JSON.stringify(readLabRecord(f.base, next.record.key)).includes('fake-fixture-key-only'), false);
});

test('paused acceptance recovers its preparing record without reconstructing source data', async () => {
    const f = fixture();
    const accepted = admitLabJob(f.base, f.account, { key: 'prepare', kind: 'distill', input: {}, plan: { frozen: true }, label: 'Test' });
    const directory = path.join(roleplayStoreDirectory(f.base), 'labs');
    const filename = path.join(directory, fs.readdirSync(directory)[0]);
    const record = JSON.parse(fs.readFileSync(filename));
    record.state = 'preparing'; record.jobId = null;
    fs.writeFileSync(filename, JSON.stringify(record));
    finalizeLabSubmission({ ...f.base, job: accepted.job });
    assert.equal(readLabRecord(f.base, 'prepare').jobId, accepted.job.id);
    assert.equal(getJob(f.base.directories, accepted.job.id).state, 'queued');
});

test('account ownership and changed submission keys are enforced', async () => {
    const alice = fixture('alice');
    const bob = fixture('bob');
    const a = await ready(alice);
    const b = await ready(bob);
    assert.notEqual(a.jobId, b.jobId);
    await assert.rejects(acceptLabJob({ ...alice.request, get: () => 'bob' }, alice.body), /account changed/);
    await assert.rejects(acceptLabJob(alice.request, { ...alice.body, book: 'Other' }), /already used for different work/);
});

test('capacity refuses the next operation and retains every existing receipt', () => {
    const f = fixture();
    for (let index = 0; index < LAB_STORE_LIMIT / LAB_RECORD_LIMIT; index++) {
        admitLabJob(f.base, f.account, { key: `capacity-${index}`, kind: 'distill', input: {}, plan: { frozen: true }, label: 'Test' });
    }
    assert.throws(() => admitLabJob(f.base, f.account, { key: 'full', kind: 'distill', input: {}, plan: { frozen: true }, label: 'Test' }), /no room/);
    assert.ok(readLabRecord(f.base, 'capacity-0'));
});

test('LoreStitch computes a retained preview on the server without changing the source', async () => {
    const f = fixture();
    const book = JSON.parse(fs.readFileSync(f.bookPath));
    const accepted = await acceptLabJob(f.request, { key: 'replace', kind: 'lorestitch', book: 'Garden', revision: worldInfoRevision(book),
        operation: 'replace', options: { search: 'blue', replacement: 'green', fields: ['content'] } });
    await runLabJob(f.context(accepted));
    const record = readLabRecord(f.base, 'replace');
    assert.equal(record.result.book.entries[3].content, 'Earth is green.');
    assert.equal(JSON.parse(fs.readFileSync(f.bookPath)).entries[3].content, 'Earth is blue.');
    const apply = await acceptLabJob(f.request, { key: 'apply-replace', kind: 'apply', proposalKey: record.key, resultHash: record.resultHash });
    await runLabJob(f.context(apply));
    assert.equal(JSON.parse(fs.readFileSync(f.bookPath)).entries[3].content, 'Earth is green.');
});

test('native lorebook scan and health checks retain server-derived results without a browser', async () => {
    const f = fixture();
    const settings = JSON.parse(fs.readFileSync(path.join(f.base.directories.root, 'settings.json')));
    settings.world_info = { globalSelect: [] };
    settings.world_info_settings = { world_info: { globalSelect: ['Garden'] } };
    fs.writeFileSync(path.join(f.base.directories.root, 'settings.json'), JSON.stringify(settings));
    for (const kind of ['scan', 'health']) {
        const accepted = await acceptLabJob(f.request, { key: kind, kind: `world-info.${kind}`, mode: 'text', text: 'Earth' });
        await runLabJob(f.context(accepted));
    }
    const scan = readLabRecord(f.base, 'scan').result;
    assert.equal(scan.activated.length, 1);
    assert.equal(scan.activated[0].world, 'Garden');
    assert.ok(scan.budget.used > 0);
    assert.equal(readLabRecord(f.base, 'health').result.entryCount, 1);
    assert.equal(JSON.parse(fs.readFileSync(f.bookPath)).entries[3].content, 'Earth is blue.');
});

test('native batch previews reject stale inputs and apply only their retained proposal', async () => {
    const f = fixture();
    await assert.rejects(acceptLabJob(f.request, { key: 'stale', kind: 'world-info.batch', book: 'Garden', expectedBook: { entries: {} } }), /changed/);
    const accepted = await acceptLabJob(f.request, { key: 'batch', kind: 'world-info.batch', book: 'Garden', operation: 'set-field', field: 'probability', value: 42 });
    await runLabJob(f.context(accepted));
    const record = readLabRecord(f.base, 'batch');
    assert.equal(record.result.changes.length, 1);
    assert.equal(record.result.book.entries[3].probability, 42);
    assert.equal(JSON.parse(fs.readFileSync(f.bookPath)).entries[3].probability, undefined);
    const apply = await acceptLabJob(f.request, { key: 'apply-batch', kind: 'apply', proposalKey: record.key, resultHash: record.resultHash });
    await runLabJob(f.context(apply));
    assert.equal(JSON.parse(fs.readFileSync(f.bookPath)).entries[3].probability, 42);
});

test('a long saved chat with many swipes still scans its lorebooks in the World Info Lab', async () => {
    const f = fixture();
    const filler = 'x'.repeat(2048), swipe = 'y'.repeat(3072);
    const messages = Array.from({ length: 1600 }, (_, index) => ({ name: index % 2 ? 'Nova' : 'User', is_user: index % 2 === 0,
        mes: `${index === 1599 ? 'We can see the earth. ' : ''}${filler}`, swipes: [swipe, swipe], swipe_id: 0 }));
    fs.writeFileSync(f.chatPath, [{ user_name: 'User', character_name: 'Nova', chat_metadata: {} }, ...messages]
        .map(row => JSON.stringify(row)).join('\n'));
    assert.ok(fs.statSync(f.chatPath).size > 8 * 1024 * 1024);
    const locator = { group: false, avatar: 'nova.png', chat: 'scene' };
    const scan = await acceptLabJob(f.request, { key: 'long-scan', kind: 'world-info.scan', book: 'Garden', mode: 'chat', locator });
    await runLabJob(f.context(scan));
    const record = readLabRecord(f.base, 'long-scan');
    assert.deepEqual(record.result.activated.map(entry => entry.uid), [3]);
    const health = await acceptLabJob(f.request, { key: 'long-health', kind: 'world-info.health', book: 'Garden', mode: 'chat', locator });
    await runLabJob(f.context(health));
    assert.equal(readLabRecord(f.base, 'long-health').result.chatMessageCount, 1600);
});

test('native scene maps explicit image descriptions after hidden rows without sending broken gallery bytes', async () => {
    const f = fixture(), directories = f.base.directories;
    const png = fs.readFileSync(new URL('../default/content/backgrounds/__transparent.png', import.meta.url));
    fs.writeFileSync(path.join(directories.characters, 'nova.png'), writeCard(png, JSON.stringify({ name: 'Nova', description: 'An astronaut.', chat: 'scene' })));
    const records = fs.readFileSync(f.chatPath, 'utf8').split('\n').map(JSON.parse);
    const { attachmentIdentity } = await import('../public/scripts/prompt-media-policy.js');
    const { roleplayHash } = await import('../src/roleplay-store.js');
    const item = { type: 'image', url: 'data:image/png;base64,BROKEN', title: 'PRIVATE_SELECTED_TITLE', append_title: true };
    item.neconyan_prompt = { version: 1, mode: 'caption', attachment_hash: roleplayHash(attachmentIdentity(item)), caption: { source: 'custom', text: 'Reviewed gallery description' } };
    records.push({ name: 'Nova', is_system: true, mes: '', extra: { media: [{ type: 'image', url: 'data:image/png;base64,BROKEN', title: 'PRIVATE_HIDDEN_TITLE' }] } });
    records.push({ name: 'User', is_user: true, mes: 'Authored image message', extra: { media_display: 'gallery', media_index: 1,
        media: [{ type: 'image', url: '/user/images/missing.png', title: 'PRIVATE_UNSELECTED_TITLE', append_title: true }, item] } });
    fs.writeFileSync(f.chatPath, records.map(JSON.stringify).join('\n'));
    const accepted = await acceptLabJob(f.request, { key: 'image-policy-scene', kind: 'prompting.scene', characterAvatar: 'nova.png',
        connectionProfileId: 'saved', presets: [{ apiId: 'openai', name: 'Default' }], turns: ['Continue.'] });
    await runLabJob(f.context(accepted), { generate: async ({ messages }) => {
        const text = JSON.stringify(messages);
        assert.match(text, /Authored image message/);
        assert.equal((text.match(/Reviewed gallery description/g) ?? []).length, 1);
        assert.doesNotMatch(text, /PRIVATE_|BROKEN|image_url/);
        return { text: 'Scene continues' };
    } });
});

test('World Info Lab direct lorebook attachment scans without active bindings and leaves settings and books untouched', async () => {
    const f = fixture();
    const settingsPath = path.join(f.base.directories.root, 'settings.json');
    const settingsBefore = fs.readFileSync(settingsPath, 'utf8');
    const bookBefore = fs.readFileSync(f.bookPath, 'utf8');
    const accepted = await acceptLabJob(f.request, {
        key: 'wi-direct-only',
        kind: 'world-info.scan',
        mode: 'text',
        text: 'Earth',
        books: ['Garden'],
    });
    await runLabJob(f.context(accepted));
    const result = readLabRecord(f.base, 'wi-direct-only').result;
    assert.deepEqual(result.replay.sourcePlan.all, ['Garden']);
    assert.deepEqual(result.activated.map(entry => ({ world: entry.world, uid: entry.uid })), [{ world: 'Garden', uid: 3 }]);
    assert.equal(fs.readFileSync(settingsPath, 'utf8'), settingsBefore);
    assert.equal(fs.readFileSync(f.bookPath, 'utf8'), bookBefore);
});

test('World Info Lab attached books override active bindings by default and combine cleanly when includeActiveBooks is true', async () => {
    const f = fixture();
    fs.writeFileSync(path.join(f.base.directories.worlds, 'Second.json'), JSON.stringify({
        entries: { 7: { uid: 7, key: ['mars'], comment: 'Mars', content: 'Mars is red.' } },
    }));
    fs.writeFileSync(path.join(f.base.directories.worlds, 'ChatBook.json'), JSON.stringify({
        entries: { 9: { uid: 9, key: ['venus'], comment: 'Venus', content: 'Venus is bright.' } },
    }));
    const chatRecords = fs.readFileSync(f.chatPath, 'utf8').split('\n').map(JSON.parse);
    chatRecords[0].chat_metadata = { world_info: 'ChatBook' };
    fs.writeFileSync(f.chatPath, chatRecords.map(row => JSON.stringify(row)).join('\n'));
    const settingsPath = path.join(f.base.directories.root, 'settings.json');
    const settings = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
    settings.world_info = { globalSelect: ['Garden'] };
    settings.world_info_settings = { world_info: { globalSelect: ['Garden'] } };
    fs.writeFileSync(settingsPath, JSON.stringify(settings));

    const overrideOmitted = await acceptLabJob(f.request, {
        key: 'wi-override-omitted',
        kind: 'world-info.scan',
        mode: 'text',
        text: 'Earth and Mars',
        books: ['Second'],
    });
    await runLabJob(f.context(overrideOmitted));
    const omittedResult = readLabRecord(f.base, 'wi-override-omitted').result;
    assert.deepEqual(omittedResult.replay.sourcePlan.all, ['Second']);
    assert.deepEqual(omittedResult.activated.map(entry => entry.world), ['Second']);

    const overrideFalse = await acceptLabJob(f.request, {
        key: 'wi-override-false',
        kind: 'world-info.scan',
        mode: 'text',
        text: 'Earth and Mars',
        books: ['Second'],
        includeActiveBooks: false,
    });
    await runLabJob(f.context(overrideFalse));
    assert.deepEqual(readLabRecord(f.base, 'wi-override-false').result.replay.sourcePlan.all, ['Second']);

    const combined = await acceptLabJob(f.request, {
        key: 'wi-combined',
        kind: 'world-info.scan',
        mode: 'text',
        text: 'Earth, Mars, and Venus',
        locator: { group: false, avatar: 'nova.png', chat: 'scene' },
        books: ['Second', 'Garden', 'Second'],
        includeActiveBooks: true,
    });
    await runLabJob(f.context(combined));
    const combinedResult = readLabRecord(f.base, 'wi-combined').result;
    assert.deepEqual(combinedResult.replay.sourcePlan, {
        chat: ['ChatBook'],
        persona: [],
        character: [],
        global: ['Garden', 'Second'],
        all: ['ChatBook', 'Garden', 'Second'],
    });
    assert.deepEqual(new Set(combinedResult.activated.map(entry => entry.world)), new Set(['ChatBook', 'Garden', 'Second']));
});

test('World Info Lab text scan with attached books skips group capture unless includeActiveBooks is true', async () => {
    const f = fixture();
    const directories = f.base.directories;
    fs.copyFileSync(f.chatPath, path.join(directories.groupChats, 'group-scene.jsonl'));
    fs.writeFileSync(path.join(directories.groups, 'group-one.json'), JSON.stringify({ id: 'group-one', members: ['nova.png'], chats: ['group-scene'] }));
    const locator = { group: true, chat: 'group-scene' };

    const accepted = await acceptLabJob(f.request, {
        key: 'wi-group-override',
        kind: 'world-info.scan',
        mode: 'text',
        text: 'Earth',
        books: ['Garden'],
        locator,
    });
    await runLabJob(f.context(accepted));
    assert.deepEqual(readLabRecord(f.base, 'wi-group-override').result.activated.map(entry => entry.world), ['Garden']);

    const skippedMissingGroup = await acceptLabJob(f.request, {
        key: 'wi-group-missing-skipped',
        kind: 'world-info.scan',
        mode: 'text',
        text: 'Earth',
        books: ['Garden'],
        locator: { group: true, chat: 'nonexistent-group-chat' },
    });
    await runLabJob(f.context(skippedMissingGroup));
    assert.deepEqual(readLabRecord(f.base, 'wi-group-missing-skipped').result.activated.map(entry => entry.world), ['Garden']);

    await assert.rejects(
        acceptLabJob(f.request, {
            key: 'wi-group-additive',
            kind: 'world-info.scan',
            mode: 'text',
            text: 'Earth',
            books: ['Garden'],
            includeActiveBooks: true,
            locator,
        }),
        error => error.status === 400 && /character chat/i.test(error.message),
    );
});

test('World Info Lab validates attached books and includeActiveBooks and preserves exact lorebook names', async () => {
    const f = fixture();
    const badInputs = [
        { books: 'Garden' },
        { books: [''] },
        { books: ['   '] },
        { books: [123] },
        { books: Array.from({ length: 101 }, (_, index) => `Book ${index}`) },
        { books: ['Garden'], includeActiveBooks: 'true' },
        { books: ['Garden'], includeActiveBooks: 1 },
    ];
    for (const [index, extra] of badInputs.entries()) {
        await assert.rejects(
            acceptLabJob(f.request, { key: `wi-bad-${index}`, kind: 'world-info.scan', mode: 'text', text: 'Earth', ...extra }),
            error => error.status === 400,
        );
    }
    await assert.rejects(
        acceptLabJob(f.request, { key: 'wi-missing', kind: 'world-info.scan', mode: 'text', text: 'Earth', books: ['MissingBook'] }),
        /no longer exists/i,
    );
    await assert.rejects(
        acceptLabJob(f.request, { key: 'wi-padded', kind: 'world-info.scan', mode: 'text', text: 'Earth', books: [' Garden '] }),
        /no longer exists|valid saved lorebook/i,
    );
});

test('World Info Lab saved test replay passes from a Lab-attached scan with no active global bindings', async () => {
    const f = fixture();
    const scan = await acceptLabJob(f.request, {
        key: 'wi-test-scan',
        kind: 'world-info.scan',
        mode: 'text',
        text: 'Earth',
        books: ['Garden'],
    });
    await runLabJob(f.context(scan));
    const scanRecord = readLabRecord(f.base, 'wi-test-scan');

    const preview = await acceptLabJob(f.request, {
        key: 'wi-test-case',
        kind: 'world-info.case',
        operation: 'save',
        book: 'Garden',
        name: 'Direct scan expectation',
        scanKey: scanRecord.key,
        scanHash: scanRecord.resultHash,
        confirmReplayStorage: true,
    });
    await runLabJob(f.context(preview));
    const caseRecord = readLabRecord(f.base, 'wi-test-case');

    const apply = await acceptLabJob(f.request, {
        key: 'wi-test-apply',
        kind: 'apply',
        proposalKey: caseRecord.key,
        resultHash: caseRecord.resultHash,
    });
    await runLabJob(f.context(apply));

    const replay = await acceptLabJob(f.request, {
        key: 'wi-test-replay',
        kind: 'world-info.tests',
        cases: [{ id: caseRecord.result.item.id, book: 'Garden' }],
    });
    await runLabJob(f.context(replay));
    const replayRecord = readLabRecord(f.base, 'wi-test-replay');
    assert.equal(replayRecord.result.passed, true);
    assert.equal(replayRecord.result.tests[0].passed, true);
});

test('missing implicit active lorebooks are skipped with a warning while explicit Lab books still fail', async () => {
    const f = fixture();
    const { capturePromptingContext } = await import('../src/labs/prompting-context.js');
    const settingsPath = path.join(f.base.directories.root, 'settings.json');
    const settings = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
    settings.power_user = {
        ...(settings.power_user ?? {}),
        persona_description_lorebook: 'Missing active persona lorebook',
    };
    fs.writeFileSync(settingsPath, JSON.stringify(settings));

    const captured = capturePromptingContext(f.base, f.account, {
        characterAvatar: 'nova.png',
        chat: 'scene',
        connectionProfileId: 'saved',
        savedChat: true,
    });
    assert.deepEqual(captured.scan.sourcePlan.all, []);
    assert.deepEqual(captured.scan.books, {});
    assert.ok(captured.scan.warnings.some(line => line.includes('Missing active persona lorebook')));

    const combined = await acceptLabJob(f.request, {
        key: 'wi-missing-implicit-with-attached',
        kind: 'world-info.scan',
        mode: 'text',
        text: 'Earth',
        locator: { group: false, avatar: 'nova.png', chat: 'scene' },
        books: ['Garden'],
        includeActiveBooks: true,
    });
    await runLabJob(f.context(combined));
    const combinedResult = readLabRecord(f.base, 'wi-missing-implicit-with-attached').result;
    assert.deepEqual(combinedResult.replay.sourcePlan.all, ['Garden']);
    assert.deepEqual(combinedResult.activated.map(entry => entry.world), ['Garden']);

    await assert.rejects(
        acceptLabJob(f.request, {
            key: 'wi-missing-explicit-book',
            kind: 'world-info.scan',
            mode: 'text',
            text: 'Earth',
            book: 'Missing active persona lorebook',
        }),
        /no longer exists/i,
    );
    await assert.rejects(
        acceptLabJob(f.request, {
            key: 'wi-missing-explicit-books',
            kind: 'world-info.scan',
            mode: 'text',
            text: 'Earth',
            books: ['Missing active persona lorebook'],
        }),
        /no longer exists/i,
    );
});

test('prompting.requests without a locator uses Character name (nickname) with fallbacks', async () => {
    const f = fixture();
    const png = fs.readFileSync(new URL('../default/content/backgrounds/__transparent.png', import.meta.url));
    const saveCard = (avatar, payload) => {
        fs.writeFileSync(path.join(f.base.directories.characters, avatar), writeCard(png, JSON.stringify(payload)));
    };

    saveCard('nova-nick.png', {
        spec: 'chara_card_v3',
        spec_version: '3.0',
        data: {
            name: 'Nova | Lunar Botanist',
            nickname: '  Nova  ',
            description: 'Tends {{char}}\'s roses.',
            personality: 'Calm.',
            first_mes: 'Hello from {{char}}.',
        },
    });
    saveCard('nova-ws.png', {
        spec: 'chara_card_v3',
        spec_version: '3.0',
        data: {
            name: 'Nova | Lunar Botanist',
            nickname: '   ',
            description: 'Tends roses.',
            personality: 'Calm.',
            first_mes: 'Hello.',
        },
    });
    saveCard('nova-empty.png', {
        spec: 'chara_card_v3',
        spec_version: '3.0',
        data: {
            name: '',
            description: 'Tends roses.',
            personality: 'Calm.',
            first_mes: 'Hello.',
        },
    });
    saveCard('nova-legacy.png', {
        name: 'Nova | Lunar Botanist',
        nickname: 'LegacyNova',
        data: {
            name: 'Nova | Lunar Botanist',
            description: 'Tends roses.',
            personality: 'Calm.',
            first_mes: 'Hello.',
        },
    });

    const requestInput = {
        operation: 'experiment',
        profileId: 'saved',
        characterAvatar: 'nova-nick.png',
        promptA: 'Write as {{char}}.',
        promptB: 'Stay brief.',
    };
    const plan = await capturePromptingRequests(f.base, f.account, requestInput);
    assert.equal(plan.character.name, 'Nova');
    assert.equal(plan.macros.names.char, 'Nova');
    assert.equal(plan.display.characterName, 'Nova');
    const serializedMessages = JSON.stringify(plan.requests[0].messages);
    assert.ok(serializedMessages.includes('Character description of Nova:'));
    assert.ok(serializedMessages.includes('Personality of Nova:'));
    assert.equal(serializedMessages.includes('Lunar Botanist'), false);

    const accepted = await acceptLabJob(f.request, {
        key: 'exp-nick',
        kind: 'prompting.requests',
        ...requestInput,
    });
    let calls = 0;
    await runLabJob(f.context(accepted), {
        generate: async options => {
            calls++;
            assert.equal(options.characterName, 'Nova');
            assert.equal(options.macroEnvironment.evaluate('{{char}}'), 'Nova');
            assert.equal(options.macroEnvironment.evaluate('{{char}}', { legacy: true }), 'Nova');
            return { text: 'Reply.' };
        },
    });
    assert.equal(calls, 2);

    const wsPlan = await capturePromptingRequests(f.base, f.account, { ...requestInput, characterAvatar: 'nova-ws.png' });
    assert.equal(wsPlan.character.name, 'Nova | Lunar Botanist');
    assert.equal(wsPlan.macros.names.char, 'Nova | Lunar Botanist');

    const emptyPlan = await capturePromptingRequests(f.base, f.account, { ...requestInput, characterAvatar: 'nova-empty.png' });
    assert.equal(emptyPlan.character.name, 'nova-empty.png');
    assert.equal(emptyPlan.macros.names.char, 'nova-empty.png');

    const legacyPlan = await capturePromptingRequests(f.base, f.account, { ...requestInput, characterAvatar: 'nova-legacy.png' });
    assert.equal(legacyPlan.character.name, 'LegacyNova');
    assert.equal(legacyPlan.macros.names.char, 'LegacyNova');
});

test('capturePromptingContext and prompting.suite use Character name (nickname) without a chat, with fallbacks and saved chat', async () => {
    const f = fixture();
    const settingsPath = path.join(f.base.directories.root, 'settings.json');
    const settings = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
    const defaultPreset = JSON.parse(fs.readFileSync(new URL('./fixtures/openai-default-preset.json', import.meta.url), 'utf8'));
    settings.oai_settings = {
        ...defaultPreset,
        ...settings.oai_settings,
        names_behavior: 2,
        prompts: defaultPreset.prompts.map(prompt => (
            prompt.identifier === 'main' ? { ...prompt, content: 'Speak as {{char}}.' } : prompt
        )),
    };
    fs.writeFileSync(settingsPath, JSON.stringify(settings));

    const png = fs.readFileSync(new URL('../default/content/backgrounds/__transparent.png', import.meta.url));
    const saveCard = (avatar, payload) => {
        fs.writeFileSync(path.join(f.base.directories.characters, avatar), writeCard(png, JSON.stringify(payload)));
    };

    saveCard('nova-nick.png', {
        spec: 'chara_card_v3',
        spec_version: '3.0',
        data: {
            name: 'Nova | Lunar Botanist',
            nickname: '  Nova  ',
            first_mes: 'Greetings, I am {{char}}.',
        },
    });
    saveCard('nova-ws.png', {
        spec: 'chara_card_v3',
        spec_version: '3.0',
        data: {
            name: 'Nova | Lunar Botanist',
            nickname: '   ',
            first_mes: 'Greetings from whitespace fallback.',
        },
    });
    saveCard('nova-empty.png', {
        spec: 'chara_card_v3',
        spec_version: '3.0',
        data: {
            name: '',
            first_mes: 'Greetings from empty name fallback.',
        },
    });
    saveCard('nova-legacy.png', {
        name: 'Nova | Lunar Botanist',
        nickname: 'LegacyNova',
        data: {
            name: 'Nova | Lunar Botanist',
            first_mes: 'Greetings from legacy fallback.',
        },
    });

    const ctx = capturePromptingContext(f.base, f.account, { characterAvatar: 'nova-nick.png', connectionProfileId: 'saved' });
    assert.equal(ctx.records[0].character_name, 'Nova');
    assert.equal(ctx.records[1].name, 'Nova');
    assert.equal(ctx.macros.names.char, 'Nova');
    assert.equal(ctx.snapshot.speakerNames.character, 'Nova');
    assert.equal(ctx.environment.characterName, 'Nova');

    for (const [method, value] of [
        ['saveCase', {
            id: 'case-nick',
            name: 'Nickname test',
            pins: { characterAvatar: 'nova-nick.png', connectionProfileId: 'saved' },
            userMessage: 'Tell {{char}} hello.',
            assertions: [],
        }],
        ['saveSuite', { id: 'suite-nick', name: 'Nickname suite', caseIds: ['case-nick'] }],
    ]) {
        const accepted = await acceptLabJob(f.request, { key: method, kind: 'prompting.storage', method, args: [value] });
        await runLabJob(f.context(accepted));
    }

    const suiteJob = await acceptLabJob(f.request, { key: 'suite-nick-run', kind: 'prompting.suite', suiteId: 'suite-nick' });
    await runLabJob(f.context(suiteJob), { generate: async () => ({ text: 'Reply.' }) });
    const run = readLabRecord(f.base, 'suite-nick-run').result.runs[0];
    assert.equal(run.error, null);
    assert.equal(run.environment.characterName, 'Nova');
    const capturedMessages = JSON.stringify(run.capture.messages);
    assert.ok(capturedMessages.includes('Speak as Nova.'));
    assert.ok(capturedMessages.includes('Nova: Greetings, I am Nova.'));
    assert.ok(capturedMessages.includes('Tell Nova hello.'));
    assert.doesNotMatch(capturedMessages, /Lunar Botanist/);

    const assertFiveFields = (captured, expected) => {
        assert.equal(captured.records[0].character_name, expected);
        assert.equal(captured.records[1].name, expected);
        assert.equal(captured.macros.names.char, expected);
        assert.equal(captured.snapshot.speakerNames.character, expected);
        assert.equal(captured.environment.characterName, expected);
    };

    assertFiveFields(
        capturePromptingContext(f.base, f.account, { characterAvatar: 'nova-ws.png', connectionProfileId: 'saved' }),
        'Nova | Lunar Botanist',
    );
    assertFiveFields(
        capturePromptingContext(f.base, f.account, { characterAvatar: 'nova-empty.png', connectionProfileId: 'saved' }),
        'nova-empty',
    );
    assertFiveFields(
        capturePromptingContext(f.base, f.account, { characterAvatar: 'nova-legacy.png', connectionProfileId: 'saved' }),
        'LegacyNova',
    );

    const savedChatDir = path.join(f.base.directories.chats, 'nova-nick');
    fs.mkdirSync(savedChatDir, { recursive: true });
    fs.writeFileSync(
        path.join(savedChatDir, 'scene.jsonl'),
        [
            { user_name: 'User', character_name: 'SavedSpeaker', chat_metadata: {} },
            { name: 'SavedSpeaker', mes: 'Saved line.', is_user: false },
        ].map(row => JSON.stringify(row)).join('\n'),
    );
    const locator = { group: false, avatar: 'nova-nick.png', chat: 'scene' };
    const withSavedChat = capturePromptingContext(
        f.base,
        f.account,
        { characterAvatar: 'nova-nick.png', connectionProfileId: 'saved' },
        { locator },
    );
    assert.equal(withSavedChat.macros.names.char, 'Nova');
    assert.equal(withSavedChat.snapshot.speakerNames.character, 'Nova');
    assert.equal(withSavedChat.environment.characterName, 'Nova');
    assert.equal(withSavedChat.records[0].character_name, 'SavedSpeaker');
    assert.equal(withSavedChat.records[1].name, 'SavedSpeaker');
});

async function importFile(f, key, text) {
    const accepted = await acceptLabJob(f.request, { key, kind: 'prompting.transfer', operation: 'import', text });
    await testExports.runJob(getJob(f.base.directories, accepted.job.id));
    return getJob(f.base.directories, accepted.job.id);
}

async function exportedSuite(f) {
    setDirectoriesResolver(() => f.base.directories);
    await savedSuite(f);
    const accepted = await acceptLabJob(f.request, { key: 'good-export', kind: 'prompting.transfer', operation: 'export', suiteId: 'suite' });
    await runLabJob(f.context(accepted));
    return readLabRecord(f.base, 'good-export').result.text;
}

const suiteCount = async f => (await readPromptingStorage(f.base, f.account, 'listSuites')).value.length;

test('damaged suite files do not use up Labs storage, and a good one still imports', async () => {
    const f = fixture();
    const text = await exportedSuite(f);
    for (let index = 0; index < 10; index++) assert.equal((await importFile(f, `damaged-${index}`, '{ damaged')).state, 'failed');
    assert.equal((await importFile(f, 'good', text)).state, 'completed');
    assert.equal(await suiteCount(f), 2);
    // The failed records are kept as they were; only their spare room is given back.
    const kept = readLabRecord(f.base, 'damaged-0');
    assert.equal(kept.state, 'accepted');
    assert.equal(kept.plan.text, '{ damaged');
});

test('suite transfers that can still run keep their room, and an ended one gives it back', async () => {
    const f = fixture();
    await savedSuite(f);
    const submit = key => acceptLabJob(f.request, { key, kind: 'prompting.transfer', operation: 'import', text: '{}' });
    const live = [];
    for (let index = 0; index < 7; index++) live.push(await submit(`live-${index}`));
    await assert.rejects(submit('one-too-many'), /Labs storage/);
    updateJob(f.base.directories, live[0].job.id, job => ({ ...job, state: 'cancelled' }));
    assert.equal((await submit('after-cancel')).created, true);
});

test('a half-finished import can still be recovered when retries have filled the store', async () => {
    const f = fixture();
    const text = await exportedSuite(f);
    const submit = (key, body = '{}') => acceptLabJob(f.request, { key, kind: 'prompting.transfer', operation: 'import', text: body });
    const setState = (accepted, state) => updateJob(f.base.directories, accepted.job.id, job => ({ ...job, state }));
    const half = await submit('half', text);
    await assert.rejects(runLabJob(f.context(half), { beforeStoragePublish: () => { throw new Error('lost import acknowledgement'); } }), /lost import acknowledgement/);
    setState(half, 'failed');
    const retried = await submit('retried');
    setState(retried, 'failed');
    for (let index = 0; index < 7; index++) await submit(`live-${index}`);
    // Retry from job history reserves again without a room check, so the store is now over its limit.
    setState(retried, 'queued');
    await assert.rejects(submit('one-too-many'), /Labs storage/);
    assert.deepEqual(listLabRecovery(f.base).map(record => record.key), ['half']);
    assert.equal(recoverLabPublication(f.base, 'half').state, 'completed');
    assert.equal(await suiteCount(f), 2);
});

const jobListPath = f => path.join(f.base.directories.root, 'jobs', 'index.json');
const transferRequest = key => ({ key, kind: 'prompting.transfer', operation: 'import', text: `{ "unsaved": "${key}"` });
function labRecord(f, key) {
    const filename = path.join(roleplayStoreDirectory(f.base), 'labs', `${roleplayHash([f.account.accountId, key])}.json`);
    return { filename, value: JSON.parse(fs.readFileSync(filename)) };
}

test('imports whose job could not be saved do not use up Labs storage', async () => {
    const f = fixture();
    const text = await exportedSuite(f);
    fs.writeFileSync(jobListPath(f), '{ damaged');
    for (let index = 0; index < 7; index++) {
        await assert.rejects(acceptLabJob(f.request, transferRequest(`unsaved-${index}`)), { code: 'JOB_STORE_RECOVERABLE' });
    }
    fs.rmSync(jobListPath(f));
    assert.equal((await importFile(f, 'good', text)).state, 'completed');
    assert.equal(await suiteCount(f), 2);
    // The records are kept as they were; only their spare room is given back.
    assert.equal(labRecord(f, 'unsaved-0').value.state, 'preparing');
});

test('a suite transfer whose job was saved but not linked keeps its room while that job can still run', async () => {
    const f = fixture();
    await savedSuite(f);
    const submit = key => acceptLabJob(f.request, transferRequest(key));
    const unlinked = await submit('unlinked');
    const { filename, value } = labRecord(f, 'unlinked');
    fs.writeFileSync(filename, JSON.stringify({ ...value, state: 'preparing', jobId: null }));
    for (let index = 0; index < 6; index++) await submit(`live-${index}`);
    await assert.rejects(submit('one-too-many'), /Labs storage/);
    updateJob(f.base.directories, unlinked.job.id, job => ({ ...job, state: 'cancelled' }));
    assert.equal((await submit('after-cancel')).created, true);
});

test('a damaged job list does not stop other Labs records being read or saved', async () => {
    const f = fixture();
    await savedSuite(f);
    await acceptLabJob(f.request, transferRequest('linked'));
    await assert.rejects(async () => {
        fs.writeFileSync(jobListPath(f), '{ damaged');
        await acceptLabJob(f.request, transferRequest('unsaved'));
    }, { code: 'JOB_STORE_RECOVERABLE' });
    assert.equal(readLabRecord(f.base, 'linked').state, 'accepted');
    assert.equal(readLabRecord(f.base, 'unsaved').state, 'preparing');
    assert.equal(refuseLabSubmission(f.base, f.account, { key: 'refused', kind: 'distill' }, 'Refused.'), true);
});

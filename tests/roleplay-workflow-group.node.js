import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fixture, png } from './roleplay-transactions-fixture.js';

const { write: writeCard } = await import('../src/character-card-parser.js');
const { captureChatProfile } = await import('../src/generation/profiles.js');
const { captureRoleplaySource, captureRoleplayStorageSource, captureRoleplayStorageSourceLocked } = await import('../src/generation/roleplay-source.js');
const { commitSingleChatWriteLocked } = await import('../src/roleplay-lifecycle.js');
const { roleplayNativeHost } = await import('../src/endpoints/chats.js');
const { runRoleplayReplyJob } = await import('../src/generation/roleplay-execution.js');
const { runChatProfile } = await import('../src/generation/service.js');
const { runPathfinderToolJob } = await import('../src/generation/pathfinder-tool-jobs.js');
const { captureRoleplayWorkflowRequest, admitRoleplayWorkflowJob, runRoleplayWorkflowJob,
    recoverWaitingRoleplayWorkflow } = await import('../src/generation/roleplay-workflow.js');
const { getJob, recoverJobs, releaseJob, requestCancellation, setJobState, updateJob } = await import('../src/jobs/store.js');
const { readArtifact, providerStep, writeArtifact } = await import('../src/jobs/artifacts.js');
const { roleplayHash, withRoleplayAccount } = await import('../src/roleplay-store.js');
const { markRoleplayAgentsFailed, markRoleplayAgentsRefused, requestRoleplayAgentStop } = await import('../src/generation/roleplay-agent-stop.js');
const { enableMewmoryHiding, rememberSavedChat } = await import('./mewmory-hiding-fixture.js');
const { putRecord, validateRecord } = await import('../src/mewmory/core.js');
const { mutateState } = await import('../src/mewmory/store.js');
const { buildNarratorReminder } = await import('../public/scripts/group-chat-roles.js');

const controls = { prompts: [{ identifier: 'main', role: 'system', content: '', system_prompt: true },
    { identifier: 'chatHistory', marker: true, system_prompt: true }],
prompt_order: [{ character_id: 100001, order: [{ identifier: 'main', enabled: true }, { identifier: 'chatHistory', enabled: true }] }] };

function prepared(t, { text = 'Everyone, please answer.', forcedAvatars, disabled = [], strategy = 1,
    autoSwipe = false, autoContinue = false, pathfinder = false, bundledMacros = null, browserMacros = null,
    description = null, history = 0, scene = null, generationMode = 0, promptControls = controls, agents = [], groupSettings = {},
    novaCard = null, otherCard = null, directorReason, profiles = [], settings = {}, chatProfile = 'main', beforeCapture } = {}) {
    const f = fixture(t, true);
    const dirs = f.scope.directories;
    if (description !== null) {
        fs.writeFileSync(path.join(dirs.characters, 'Nova.png'), writeCard(png, JSON.stringify({ name: 'Nova', description })));
    }
    if (novaCard) fs.writeFileSync(path.join(dirs.characters, 'Nova.png'), writeCard(png, JSON.stringify(novaCard)));
    f.records[1].extra = {};
    if (history) {
        f.records.splice(1, 0, ...Array.from({ length: history }, (_, index) => ({
            name: index % 2 === 0 ? 'User' : 'Nova', is_user: index % 2 === 0,
            mes: 'history ' + index + ' ' + 'lorem ipsum dolor sit amet '.repeat(20), extra: {},
        })));
    }
    f.records.push({ name: 'User', is_user: true, mes: text, extra: {} });
    scene?.(f.records);
    fs.writeFileSync(f.filename, f.records.map(record => JSON.stringify(record)).join('\n'));
    fs.writeFileSync(path.join(dirs.characters, 'Other.png'), writeCard(png, JSON.stringify(otherCard
        ?? { name: 'Other', description: 'Second member', data: { name: 'Other', description: 'Second member' } })));
    fs.writeFileSync(path.join(dirs.groups, 'group.json'), JSON.stringify({ id: 'group', members: ['Nova.png', 'Other.png'],
        disabled_members: disabled, chats: ['Source', 'New'], activation_strategy: strategy, generation_mode: generationMode,
        member_models: { 'Other.png': 'fixture-override' }, ...groupSettings }));
    if (pathfinder) {
        dirs.worlds = path.join(dirs.root, 'worlds');
        dirs.inChatAgents = path.join(dirs.root, 'InChatAgents');
        fs.mkdirSync(dirs.worlds);
        fs.mkdirSync(dirs.inChatAgents);
        fs.writeFileSync(path.join(dirs.worlds, 'Manual.json'), JSON.stringify({ entries: {
            12: { uid: 12, key: ['telescope'], comment: 'Observatory', content: 'A broken telescope.' },
        } }));
        fs.writeFileSync(path.join(dirs.inChatAgents, 'pathfinder.json'), JSON.stringify({ id: 'pathfinder',
            name: 'Pathfinder', category: 'tool', enabled: true, sourceTemplateId: 'tpl-pathfinder',
            settings: { sidecarEnabled: true, pipelineEnabled: false, enabledLorebooks: ['Manual'], includeContextualLorebooks: false } }));
    }
    if (agents.length) {
        dirs.inChatAgents = path.join(dirs.root, 'InChatAgents');
        fs.mkdirSync(dirs.inChatAgents, { recursive: true });
        for (const agent of agents) fs.writeFileSync(path.join(dirs.inChatAgents, `${agent.id}.json`), JSON.stringify({
            name: agent.id, enabled: true, category: 'custom', ...agent,
        }));
    }
    dirs.openAI_Settings = path.join(dirs.root, 'openai-presets');
    fs.mkdirSync(dirs.openAI_Settings);
    fs.writeFileSync(path.join(dirs.openAI_Settings, 'Main.json'), JSON.stringify({ openai_max_context: 4096 }));
    fs.writeFileSync(path.join(dirs.root, 'settings.json'), JSON.stringify({
        world_info_settings: { world_info: { globalSelect: [] } },
        ...(autoSwipe || autoContinue ? { power_user: { ...(autoSwipe ? { auto_swipe: true,
            auto_swipe_minimum_length: 15 } : {}), ...(autoContinue ? { auto_continue: {
            enabled: true, allow_chat_completions: true, target_length: 30 } } : {}) } } : {}),
        oai_settings: { chat_completion_source: 'custom', custom_url: 'http://127.0.0.1:18000/v1', function_calling: true },
        extension_settings: { connectionManager: { profiles: [{ id: 'main', api: 'custom', model: 'fixture', preset: 'Main',
            'api-url': 'http://127.0.0.1:18000/v1' }, ...profiles] },
        ...(pathfinder || agents.length ? { inChatAgents: { globalSettings: { enabled: true, ...(pathfinder ? { pathfinderEnabled: true } : {}) } } } : {}) },
        ...settings,
    }));
    beforeCapture?.(dirs);
    const account = { accountId: f.scope.accountId, dataEpoch: f.scope.dataEpoch };
    const source = captureRoleplaySource(f.scope, { locator: f.locator, groupId: 'group' });
    const request = captureRoleplayWorkflowRequest(f.scope, account, source, { binding: { kind: 'profile',
        ...captureChatProfile(dirs, chatProfile) }, maxTokens: 32, effect: 'append', forcedAvatars, generationId: 47,
    bundledMacros, browserMacros, directorReason });
    const { jobId } = admitRoleplayWorkflowJob(f.scope, account, { operationKey: 'group-workflow', source, request });
    releaseJob(dirs, jobId);
    const context = () => ({ owner: f.scope.owner, directories: dirs, job: getJob(dirs, jobId), signal: new AbortController().signal });
    return { f, dirs, source, account, request, jobId, context,
        records: () => fs.readFileSync(f.filename, 'utf8').trim().split('\n').map(line => JSON.parse(line)),
        async completeCandidate(turn, expected, count) {
            const pointer = readArtifact(dirs, jobId, turn ? `roleplay-workflow-child:${turn}` : 'roleplay-workflow-child');
            const child = getJob(dirs, pointer.jobId);
            assert.equal(child.intent.request.worldInfo.avatar, expected.avatar);
            setJobState(dirs, child.id, 'running');
            // A saved prompt builds from the chat's real connection; otherwise a fixed chat prompt stands in.
            const promptStubs = expected.savedPrompt ? {} : { contextLimit: () => 4096,
                promptBackend: () => ({ backend: 'chat', active: { ...promptControls, function_calling: true },
                    profile: { model: 'fixture' }, source: 'custom' }) };
            await runRoleplayReplyJob({ owner: f.scope.owner, directories: dirs, job: getJob(dirs, child.id),
                signal: new AbortController().signal }, { ...promptStubs,
                ...(pathfinder ? { generatePathfinder: async options => {
                    const step = roleplayHash(['group-sidecar', child.id]);
                    options.onProviderStep(`provider:${step}`);
                    return providerStep(options.jobContext, step, async () => { options.beforeDispatch(); return { text: '' }; });
                } } : {}),
                ...(expected.generateAgent ? { generateAgent: async options => {
                    const step = roleplayHash(['group-agent', child.id, options.stepNamespace ?? '', options.messages]);
                    options.onProviderStep?.(`provider:${step}`);
                    return providerStep(options.jobContext, step, async () => {
                        await options.beforeDispatch?.();
                        return { text: await expected.generateAgent(options) };
                    });
                } } : {}),
                generate: async options => {
                    count.value++;
                    assert.equal(options.modelOverride ?? '', expected.modelOverride);
                    assert.equal(Boolean(options.preparedText?.includes(`write only as ${expected.name}`))
                        || options.messages.some(message => String(message.content).includes(`write only as ${expected.name}`)),
                    !expected.narrator);
                    expected.check?.(options);
                    // The real provider request, so a test can read exactly where it went.
                    if (expected.fetch) return runChatProfile({ ...options, fetch: expected.fetch });
                    const step = roleplayHash(['group-workflow', child.id]);
                    options.onProviderStep(`provider:${step}`);
                    return providerStep(options.jobContext, step, async () => { options.beforeDispatch();
                        return expected.response ? { text: expected.reply, response: expected.response } : { text: expected.reply };
                    });
                } });
            setJobState(dirs, child.id, 'completed');
            recoverWaitingRoleplayWorkflow({ directories: dirs, owner: f.scope.owner, job: getJob(dirs, jobId) });
            assert.equal(getJob(dirs, jobId).state, 'queued');
            setJobState(dirs, jobId, 'running');
        },
    };
}

test('saved whole-group turn completes speakers in order and retains each protected write across a restart', async t => {
    const f = prepared(t);
    assert.deepEqual(f.request.group.speakers.map(speaker => speaker.avatar), ['Nova.png', 'Other.png']);
    assert.equal(f.request.capacity.companionTurns, 2);
    assert.equal(f.request.capacity.maxTurns, 16);
    updateJob(f.dirs, f.jobId, { state: 'running' });
    assert.equal((await runRoleplayWorkflowJob(f.context())).waiting, true);
    const count = { value: 0 };
    await f.completeCandidate(0, { avatar: 'Nova.png', name: 'Nova', modelOverride: '', reply: 'Nova replies.' }, count);
    assert.equal(f.records().length, 4);
    const waiting = await runRoleplayWorkflowJob(f.context());
    assert.equal(waiting.waiting, true);
    assert.equal(f.records().at(-1).mes, 'Nova replies.');
    assert.equal(f.records().at(-1).original_avatar, 'Nova.png');
    assert.equal(f.records().at(-1).extra.gen_id, 47);
    assert.equal(readArtifact(f.dirs, f.jobId, 'roleplay-workflow-speaker:0').result.rawHash,
        readArtifact(f.dirs, f.jobId, 'roleplay-workflow-group-lineage:1').source.rawHash);
    await f.completeCandidate(1, { avatar: 'Other.png', name: 'Other', modelOverride: 'fixture-override', reply: 'Other replies.' }, count);
    const completed = await runRoleplayWorkflowJob(f.context());
    assert.equal(completed.result.status, 'completed');
    assert.deepEqual(f.records().slice(4).map(record => [record.name, record.mes, record.original_avatar, record.extra.gen_id]), [
        ['Nova', 'Nova replies.', 'Nova.png', 47], ['Other', 'Other replies.', 'Other.png', 47],
    ]);
    assert.equal(f.records()[2].mes, 'Answer');
    assert.equal(count.value, 2);
    assert.deepEqual(await runRoleplayWorkflowJob(f.context()), completed);
});

const memberProfile = { id: 'member', name: 'Member line', api: 'custom', model: 'member-model',
    'api-url': 'http://127.0.0.1:19000/v1' };
const recordingWire = sent => async (url, init) => {
    const body = JSON.parse(init.body);
    sent.push({ url, model: body.model, prompt: JSON.stringify(body.messages) });
    return new Response(JSON.stringify({ choices: [{ message: { content: `Reply from ${body.model}.` } }] }));
};

test('a member with a saved connection profile sends their server turns through it while the prompt follows the chat', async t => {
    const f = prepared(t, { profiles: [memberProfile], groupSettings: { member_profiles: { 'Other.png': 'member' } } });
    const [nova, other] = f.request.group.speakers;
    assert.equal(nova.connection, undefined);
    assert.equal(other.connection.kind, 'profile');
    assert.equal(other.connection.profileId, 'member');
    // The profile replaces the old typed model for this member.
    assert.equal(other.modelOverride, '');
    updateJob(f.dirs, f.jobId, { state: 'running' });
    assert.equal((await runRoleplayWorkflowJob(f.context())).waiting, true);
    const count = { value: 0 };
    const sent = [];
    await f.completeCandidate(0, { avatar: 'Nova.png', name: 'Nova', modelOverride: '', fetch: recordingWire(sent) }, count);
    assert.equal((await runRoleplayWorkflowJob(f.context())).waiting, true);
    await f.completeCandidate(1, { avatar: 'Other.png', name: 'Other', modelOverride: '', fetch: recordingWire(sent) }, count);
    assert.equal((await runRoleplayWorkflowJob(f.context())).result.status, 'completed');
    assert.deepEqual(sent.map(({ url, model }) => [url, model]), [
        ['http://127.0.0.1:18000/v1/chat/completions', 'fixture'],
        ['http://127.0.0.1:19000/v1/chat/completions', 'member-model'],
    ]);
    assert.match(sent[1].prompt, /write only as Other/);
    assert.deepEqual(f.records().slice(4).map(record => [record.name, record.mes]), [
        ['Nova', 'Reply from fixture.'], ['Other', 'Reply from member-model.'],
    ]);
});

const textSettings = { max_context: 4096, textgenerationwebui_settings: { type: 'llamacpp' },
    power_user: { tokenizer: 1, custom_stopping_strings: '[]', instruct: { enabled: false },
        context: { story_string: '{{description}}\n{{#if anchorAfter}}{{anchorAfter}}\n{{/if}}', story_string_position: 0 } } };

test('a member profile that cannot send stops the server turn before any request instead of using the chat connection', async t => {
    assert.throws(() => prepared(t, { groupSettings: { member_profiles: { 'Other.png': 'deleted' } } }),
        { code: 'ROLEPLAY_WORKFLOW_INVALID', message: /Other's connection profile is unavailable: The saved connection profile no longer exists\./ });
    const textProfile = { id: 'kobold', mode: 'tc', api: 'koboldcpp', 'api-url': 'http://127.0.0.1:5001' };
    // The prompt is built in the chat's format, so a member's profile has to be the same kind.
    assert.throws(() => prepared(t, { profiles: [textProfile], settings: textSettings,
        groupSettings: { member_profiles: { 'Other.png': 'kobold' } } }),
    { code: 'ROLEPLAY_WORKFLOW_INVALID', message: /Other's connection profile uses Text Completion, but the chat uses Chat Completion\./ });
    assert.throws(() => prepared(t, { profiles: [textProfile, memberProfile], settings: textSettings, chatProfile: 'kobold',
        groupSettings: { member_profiles: { 'Other.png': 'member' } } }),
    { code: 'ROLEPLAY_WORKFLOW_INVALID', message: /Other's connection profile uses Chat Completion, but the chat uses Text Completion\./ });
});

test('a Text Completion member sends their server turns to their own server while the chat builds the text prompt', async t => {
    const chatText = { id: 'llama', mode: 'tc', api: 'llamacpp', 'api-url': 'http://127.0.0.1:6000' };
    const memberText = { id: 'kobold', mode: 'tc', api: 'koboldcpp', 'api-url': 'http://127.0.0.1:5001', 'secret-id': 'kobold-key' };
    const f = prepared(t, { profiles: [chatText, memberText], settings: textSettings, chatProfile: 'llama',
        groupSettings: { member_profiles: { 'Other.png': 'kobold' } }, beforeCapture: dirs => fs.writeFileSync(path.join(dirs.root, 'secrets.json'),
            JSON.stringify({ api_key_koboldcpp: [{ id: 'kobold-key', value: 'kobold-fixture-not-a-real-key', active: true }] })) });
    assert.equal(f.request.group.speakers[1].connection.backend, 'text');
    updateJob(f.dirs, f.jobId, { state: 'running' });
    assert.equal((await runRoleplayWorkflowJob(f.context())).waiting, true);
    const count = { value: 0 };
    const sent = [];
    const wire = async (url, init) => {
        const body = JSON.parse(init.body);
        sent.push({ url, type: body.api_type, server: body.api_server, secret: body.secret_id, prompt: body.prompt });
        return new Response(JSON.stringify({ content: `Reply from ${body.api_type}.` }));
    };
    await f.completeCandidate(0, { avatar: 'Nova.png', name: 'Nova', modelOverride: '', savedPrompt: true, fetch: wire }, count);
    assert.equal((await runRoleplayWorkflowJob(f.context())).waiting, true);
    await f.completeCandidate(1, { avatar: 'Other.png', name: 'Other', modelOverride: '', savedPrompt: true, fetch: wire }, count);
    assert.equal((await runRoleplayWorkflowJob(f.context())).result.status, 'completed');
    assert.deepEqual(sent.map(({ type, server, secret }) => [type, server, secret]), [
        ['llamacpp', 'http://127.0.0.1:6000', null], ['koboldcpp', 'http://127.0.0.1:5001', 'kobold-key'],
    ]);
    assert.match(sent[1].prompt, /write only as Other/);
    assert.deepEqual(f.records().slice(4).map(record => [record.name, record.mes]), [
        ['Nova', 'Reply from llamacpp.'], ['Other', 'Reply from koboldcpp.'],
    ]);
});

test('server group replies leave out lines a speaker did not hear and record who heard each reply', async t => {
    const f = prepared(t, { scene: records => {
        records[0].chat_metadata = { group_scene: { away: [], location: '', whisper_to: [] } };
        records[1].mes = 'Only Nova heard the marigold code.';
        records[1].extra = { group_scene: { present: ['Nova.png'], whisper_to: [] } };
    } });
    assert.deepEqual(f.request.group.speakers.map(speaker => speaker.audience), [
        { present: ['Nova.png', 'Other.png'], whisper_to: [] },
        { present: ['Nova.png', 'Other.png'], whisper_to: [] },
    ]);
    const promptOf = options => options.messages.map(message => String(message.content)).join('\n');
    updateJob(f.dirs, f.jobId, { state: 'running' });
    assert.equal((await runRoleplayWorkflowJob(f.context())).waiting, true);
    const count = { value: 0 };
    await f.completeCandidate(0, { avatar: 'Nova.png', name: 'Nova', modelOverride: '', reply: 'Nova replies.',
        check: options => assert.match(promptOf(options), /marigold/) }, count);
    assert.equal((await runRoleplayWorkflowJob(f.context())).waiting, true);
    await f.completeCandidate(1, { avatar: 'Other.png', name: 'Other', modelOverride: 'fixture-override', reply: 'Other replies.',
        check: options => {
            const prompt = promptOf(options);
            assert.doesNotMatch(prompt, /marigold/);
            assert.match(prompt, /Nova replies\./);
        } }, count);
    const completed = await runRoleplayWorkflowJob(f.context());
    assert.equal(completed.result.status, 'completed');
    const saved = f.records();
    assert.equal(saved[1].mes, 'Only Nova heard the marigold code.');
    assert.deepEqual(saved.slice(4).map(record => record.extra.group_scene), [
        { present: ['Nova.png', 'Other.png'], whisper_to: [] },
        { present: ['Nova.png', 'Other.png'], whisper_to: [] },
    ]);
});

function sceneMemories(t, options = {}) {
    const f = prepared(t, { ...options, scene: records => {
        records[0].chat_metadata = { group_scene: { away: [], location: 'The archive', whisper_to: [] } };
        records[1].extra = { group_scene: { present: ['Nova.png'], whisper_to: [] } };
    } });
    enableMewmoryHiding(f.dirs, f.f.locator, { autoHide: false });
    const remember = (state, id, ref, text, present) => {
        const record = validateRecord(state, { id, kind: 'event', text, refs: [ref], subjectIds: ['archive'], evidenceStatus: 'established' },
            { asOf: state.timeline.indexOf(ref), origin: 'objective_extractor' });
        record.provenance = { policy: 'test', jobId: 'job', audience: { present, whisper_to: [] } };
        putRecord(state, record, { automatic: true });
    };
    mutateState(f.dirs, f.f.locator, state => {
        remember(state, 'event:secret', state.timeline[0], 'Nova overheard the secret plan.', ['Nova.png']);
        remember(state, 'event:archive', state.timeline[1], 'Everyone gathered in the archive.', ['Nova.png', 'Other.png']);
    });
    return f;
}

const promptOf = options => options.messages.map(message => String(message.content)).join('\n');
const childOf = (f, turn) => readArtifact(f.dirs, f.jobId, turn ? `roleplay-workflow-child:${turn}` : 'roleplay-workflow-child').jobId;

test('server group replies carry the scene line and recall only the memories each speaker heard', async t => {
    const f = sceneMemories(t);
    const line = '[Scene: Location: The archive. Present: Nova, Other.]';
    assert.ok(f.request.group.speakers.every(speaker => speaker.contextPrompt.endsWith(`\n${line}`)));
    const memoryOf = turn => readArtifact(f.dirs, childOf(f, turn), 'roleplay-mewmory');
    updateJob(f.dirs, f.jobId, { state: 'running' });
    assert.equal((await runRoleplayWorkflowJob(f.context())).waiting, true);
    const count = { value: 0 };
    let novaPrompt = '';
    await f.completeCandidate(0, { avatar: 'Nova.png', name: 'Nova', modelOverride: '', reply: 'Nova replies.',
        check: options => { novaPrompt = promptOf(options); } }, count);
    assert.ok(novaPrompt.includes(line));
    assert.ok(novaPrompt.includes('Nova overheard the secret plan.'));
    assert.ok(novaPrompt.includes('Everyone gathered in the archive.'));
    assert.equal(memoryOf(0).viewers, undefined);
    assert.equal((await runRoleplayWorkflowJob(f.context())).waiting, true);
    let otherPrompt = '';
    await f.completeCandidate(1, { avatar: 'Other.png', name: 'Other', modelOverride: 'fixture-override', reply: 'Other replies.',
        check: options => { otherPrompt = promptOf(options); } }, count);
    assert.ok(otherPrompt.includes(line));
    assert.ok(otherPrompt.includes('Everyone gathered in the archive.'), 'Other should recall the memory of a line they heard');
    assert.ok(!otherPrompt.includes('Nova overheard the secret plan.'), 'Other should not recall a line they missed');
    assert.ok(!otherPrompt.includes('Original'), 'the line Other missed should stay out of their history');
    assert.equal(memoryOf(1).enabled, true);
    assert.deepEqual(memoryOf(1).viewers, ['Other.png']);
    assert.equal((await runRoleplayWorkflowJob(f.context())).result.status, 'completed');
});

test('a server group reply prepared before speakers had their own recall still finishes without memories', async t => {
    const f = sceneMemories(t);
    updateJob(f.dirs, f.jobId, { state: 'running' });
    assert.equal((await runRoleplayWorkflowJob(f.context())).waiting, true);
    const count = { value: 0 };
    await f.completeCandidate(0, { avatar: 'Nova.png', name: 'Nova', modelOverride: '', reply: 'Nova replies.' }, count);
    assert.equal((await runRoleplayWorkflowJob(f.context())).waiting, true);
    writeArtifact(f.dirs, childOf(f, 1), 'roleplay-mewmory', { enabled: false, restricted: true, npcText: '', memoryText: '',
        interviewText: '', factsText: '', excludedIndices: [], presentationVersion: 1 });
    let otherPrompt = '';
    await f.completeCandidate(1, { avatar: 'Other.png', name: 'Other', modelOverride: 'fixture-override', reply: 'Other replies.',
        check: options => { otherPrompt = promptOf(options); } }, count);
    assert.ok(!otherPrompt.includes('Everyone gathered in the archive.'));
    assert.equal((await runRoleplayWorkflowJob(f.context())).result.status, 'completed');
    assert.deepEqual(f.records().slice(4).map(record => record.mes), ['Nova replies.', 'Other replies.']);
});

test('a server group Agent reads the memories its speaker heard', async t => {
    const f = sceneMemories(t, { agents: [{ id: 'reader', phase: 'pre', prompt: 'READ {{full-mewmory}}',
        preProcess: { mode: 'intercept', applyMode: 'wrap', wrapPosition: 'before', wrapPrefix: '<agent>', wrapSuffix: '</agent>', maxTokens: 64 } }] });
    updateJob(f.dirs, f.jobId, { state: 'running' });
    assert.equal((await runRoleplayWorkflowJob(f.context())).waiting, true);
    const count = { value: 0 };
    const read = {};
    const reader = name => options => {
        read[name] = String(options.messages[0].content);
        return `${name} notes`;
    };
    await f.completeCandidate(0, { avatar: 'Nova.png', name: 'Nova', modelOverride: '', reply: 'Nova replies.', generateAgent: reader('Nova') }, count);
    assert.ok(read.Nova.includes('Nova overheard the secret plan.'));
    assert.ok(read.Nova.includes('Everyone gathered in the archive.'));
    assert.equal((await runRoleplayWorkflowJob(f.context())).waiting, true);
    await f.completeCandidate(1, { avatar: 'Other.png', name: 'Other', modelOverride: 'fixture-override', reply: 'Other replies.',
        generateAgent: reader('Other') }, count);
    assert.ok(read.Other.includes('Everyone gathered in the archive.'), 'the Agent should read what Other heard');
    assert.ok(!read.Other.includes('Nova overheard the secret plan.'), 'the Agent should not read what Other missed');
    assert.equal((await runRoleplayWorkflowJob(f.context())).result.status, 'completed');
});

test('a server group Proofreader reads only the current speaker\'s species from that speaker\'s card', async t => {
    const template = JSON.parse(fs.readFileSync(new URL('../public/scripts/extensions/in-chat-agents/templates/proofreader.json', import.meta.url)));
    const f = prepared(t, { agents: [{ ...template, enabled: true, sourceTemplateId: template.id }],
        novaCard: { name: 'Nova', description: 'Species: Cat-girl\nTail: long and black', data: { name: 'Nova', description: 'Species: Cat-girl\nTail: long and black' } },
        otherCard: { name: 'Other', description: '{{char}} is a bunny-girl with a short white cottontail.', data: { name: 'Other', description: '{{char}} is a bunny-girl with a short white cottontail.' } } });
    updateJob(f.dirs, f.jobId, { state: 'running' });
    assert.equal((await runRoleplayWorkflowJob(f.context())).waiting, true);
    const count = { value: 0 };
    const read = {};
    const reader = name => options => {
        read[name] = String(options.messages[1].content).match(/<character_context>\n([\s\S]*?)\n<\/character_context>/)?.[1];
        return `${name} proofread.`;
    };
    await f.completeCandidate(0, { avatar: 'Nova.png', name: 'Nova', modelOverride: '', reply: 'Nova replies.', generateAgent: reader('Nova') }, count);
    assert.equal((await runRoleplayWorkflowJob(f.context())).waiting, true);
    await f.completeCandidate(1, { avatar: 'Other.png', name: 'Other', modelOverride: 'fixture-override', reply: 'Other replies.',
        generateAgent: reader('Other') }, count);
    assert.equal(read.Nova, 'Nova (speaker):\n- Species: Cat-girl\n- Tail: long and black');
    assert.equal(read.Other, 'Other (speaker):\n- Other is a bunny-girl with a short white cottontail.');
    assert.equal((await runRoleplayWorkflowJob(f.context())).result.status, 'completed');
});

test('server group replies leave out every line before the chat\'s memory starting point, and what was remembered from them', async t => {
    const f = prepared(t, { scene: records => {
        records[0].chat_metadata = { group_scene: { away: [], location: '', whisper_to: [], heard_from: 2 } };
    } });
    enableMewmoryHiding(f.dirs, f.f.locator, { autoHide: false });
    mutateState(f.dirs, f.f.locator, state => {
        const record = validateRecord(state, { id: 'event:archive', kind: 'event', text: 'Everyone gathered in the archive.', refs: [state.timeline[1]],
            subjectIds: ['archive'], evidenceStatus: 'established' }, { asOf: 1, origin: 'objective_extractor' });
        record.provenance = { policy: 'test', jobId: 'job', audience: { present: ['Nova.png', 'Other.png'], whisper_to: [] } };
        putRecord(state, record, { automatic: true });
    });
    const memoryOf = turn => readArtifact(f.dirs, childOf(f, turn), 'roleplay-mewmory');
    updateJob(f.dirs, f.jobId, { state: 'running' });
    assert.equal((await runRoleplayWorkflowJob(f.context())).waiting, true);
    const count = { value: 0 };
    const prompts = [];
    for (const [turn, avatar, name, modelOverride] of [[0, 'Nova.png', 'Nova', ''], [1, 'Other.png', 'Other', 'fixture-override']]) {
        await f.completeCandidate(turn, { avatar, name, modelOverride, reply: `${name} replies.`,
            check: options => { prompts.push(promptOf(options)); } }, count);
        assert.deepEqual(memoryOf(turn).viewers, [avatar]);
        await runRoleplayWorkflowJob(f.context());
    }
    for (const prompt of prompts) {
        assert.match(prompt, /Everyone, please answer\./);
        assert.doesNotMatch(prompt, /Original|\bAnswer\b/, 'lines before the starting point stay out of the history');
        assert.ok(!prompt.includes('Everyone gathered in the archive.'), 'and so do memories of them');
    }
    assert.match(prompts[1], /Nova replies\./);
    assert.deepEqual(f.records().slice(1, 3).map(record => record.mes), ['Original', 'Answer']);
});

test('a server speaker who remembers only with the group leaves out lines nobody now in the scene heard with them', async t => {
    const f = prepared(t, { scene: records => {
        records[0].chat_metadata = { group_scene: { away: ['Nova.png'], location: '', whisper_to: [], with_group: ['Other.png'] } };
        records[1].mes = 'They both heard the marigold code.';
        records[1].extra = { group_scene: { present: ['Nova.png', 'Other.png'], whisper_to: [] } };
    } });
    assert.deepEqual(f.request.group.speakers.map(speaker => speaker.avatar), ['Other.png']);
    updateJob(f.dirs, f.jobId, { state: 'running' });
    assert.equal((await runRoleplayWorkflowJob(f.context())).waiting, true);
    await f.completeCandidate(0, { avatar: 'Other.png', name: 'Other', modelOverride: 'fixture-override', reply: 'Other replies.',
        check: options => {
            const prompt = promptOf(options);
            assert.doesNotMatch(prompt, /marigold/, 'Nova heard it with them, but Nova is away');
            assert.match(prompt, /Everyone, please answer\./);
        } }, { value: 0 });
    assert.equal((await runRoleplayWorkflowJob(f.context())).result.status, 'completed');
    assert.equal(f.records()[1].mes, 'They both heard the marigold code.');
});

test('members marked away in the saved scene are not picked for a server group reply', async t => {
    const away = records => {
        records[0].chat_metadata = { group_scene: { away: ['Other.png'], location: '', whisper_to: [] } };
    };
    const f = prepared(t, { scene: away });
    assert.deepEqual(f.request.group.speakers.map(speaker => speaker.avatar), ['Nova.png']);
    assert.deepEqual(f.request.group.speakers[0].audience, { present: ['Nova.png'], whisper_to: [] });
    assert.throws(() => prepared(t, { scene: away, forcedAvatars: ['Nova.png', 'Other.png'] }),
        /not distinct enabled members/);
});

test('a bare \'all\' does not call the whole group, but \'all of you\' calls every present member', async t => {
    const speakers = options => prepared(t, options).request.group.speakers.map(speaker => speaker.avatar);
    assert.deepEqual(speakers({ text: 'all good, thanks' }), ['Nova.png']);
    assert.deepEqual(speakers({ text: 'What do all of you think?' }), ['Nova.png', 'Other.png']);
    assert.deepEqual(speakers({ text: 'What do all of you think?', scene: records => {
        records[0].chat_metadata = { group_scene: { away: ['Other.png'], location: '', whisper_to: [] } };
    } }), ['Nova.png']);
});

test('server group replies keep each speaker to their own lines with the instruction and Chat Completion stops', async t => {
    const f = prepared(t);
    assert.deepEqual(f.request.group.speakers.map(speaker => [speaker.name, speaker.ownLines, speaker.stops]), [
        ['Nova', ['Other'], ['\nOther:']], ['Other', ['Nova'], ['\nNova:']],
    ]);
    updateJob(f.dirs, f.jobId, { state: 'running' });
    assert.equal((await runRoleplayWorkflowJob(f.context())).waiting, true);
    assert.deepEqual(getJob(f.dirs, childOf(f, 0)).intent.request.ephemeralStops, ['\nOther:']);
    const count = { value: 0 };
    await f.completeCandidate(0, { avatar: 'Nova.png', name: 'Nova', modelOverride: '', reply: 'Nova replies.', check: options => {
        assert.match(promptOf(options), /write only as Nova\. [^\]]* Never write dialogue, actions or thoughts for Other, User; end the reply when it is someone else's turn\.\]/);
        assert.deepEqual(options.ephemeralStops, ['\nOther:']);
    } }, count);
    assert.equal((await runRoleplayWorkflowJob(f.context())).waiting, true);
    await f.completeCandidate(1, { avatar: 'Other.png', name: 'Other', modelOverride: 'fixture-override', reply: 'Other replies.', check: options => {
        assert.match(promptOf(options), /Never write dialogue, actions or thoughts for Nova, User;/);
        assert.deepEqual(options.ephemeralStops, ['\nNova:']);
    } }, count);
    assert.equal((await runRoleplayWorkflowJob(f.context())).result.status, 'completed');

    const off = prepared(t, { groupSettings: { keep_own_lines: false } });
    assert.ok(off.request.group.speakers.every(speaker => !speaker.ownLines && !speaker.stops));
    updateJob(off.dirs, off.jobId, { state: 'running' });
    assert.equal((await runRoleplayWorkflowJob(off.context())).waiting, true);
    assert.equal(getJob(off.dirs, childOf(off, 0)).intent.request.ephemeralStops, undefined);
    await off.completeCandidate(0, { avatar: 'Nova.png', name: 'Nova', modelOverride: '', reply: 'Nova replies.', check: options => {
        assert.doesNotMatch(promptOf(options), /Never write dialogue/);
        assert.deepEqual(options.ephemeralStops, []);
    } }, { value: 0 });
});

test('a whispered server group turn is answered by the members it is for, privately', async t => {
    const f = prepared(t, { text: 'Psst, a word in private.', scene: records => {
        records[0].chat_metadata = { group_scene: { away: [], location: '', whisper_to: ['Nova.png'] } };
        records.at(-1).extra = { group_scene: { present: ['Nova.png', 'Other.png'], whisper_to: ['Nova.png'] } };
    } });
    assert.deepEqual(f.request.group.speakers.map(speaker => [speaker.avatar, speaker.whisper]), [['Nova.png', ['Nova']]]);
    updateJob(f.dirs, f.jobId, { state: 'running' });
    assert.equal((await runRoleplayWorkflowJob(f.context())).waiting, true);
    let prompt = '';
    await f.completeCandidate(0, { avatar: 'Nova.png', name: 'Nova', modelOverride: '', reply: 'Nova whispers back.',
        check: options => { prompt = promptOf(options); } }, { value: 0 });
    assert.match(prompt, /\[Private whisper between User and Nova\. Other members cannot hear or react to it\. Keep the reply private\.\]/);
    assert.equal((await runRoleplayWorkflowJob(f.context())).result.status, 'completed');
    const reply = f.records().at(-1);
    assert.equal(reply.mes, 'Nova whispers back.');
    assert.deepEqual(reply.extra.group_scene, { present: ['Nova.png', 'Other.png'], whisper_to: ['Nova.png'] });
});

for (const hearReplyTarget of [true, false]) test(`a first server speaker who missed the line they answer ${hearReplyTarget ? 'hears it' : 'stays out of it when the group says so'}`, async t => {
    const f = prepared(t, { forcedAvatars: ['Other.png', 'Nova.png'], groupSettings: hearReplyTarget ? {} : { hear_reply_target: false },
        scene: records => {
            records[0].chat_metadata = { group_scene: { away: [], location: '', whisper_to: [] } };
            records.at(-1).extra = { group_scene: { present: ['Nova.png'], whisper_to: [] } };
        } });
    assert.deepEqual(f.request.group.speakers.map(speaker => speaker.hears ?? null), [hearReplyTarget ? 2 : null, null]);
    updateJob(f.dirs, f.jobId, { state: 'running' });
    assert.equal((await runRoleplayWorkflowJob(f.context())).waiting, true);
    const count = { value: 0 };
    let otherPrompt = '';
    await f.completeCandidate(0, { avatar: 'Other.png', name: 'Other', modelOverride: 'fixture-override', reply: 'Other replies.',
        check: options => { otherPrompt = promptOf(options); } }, count);
    assert.equal(otherPrompt.includes('Everyone, please answer.'), hearReplyTarget);
    assert.equal((await runRoleplayWorkflowJob(f.context())).waiting, true);
    assert.equal(f.records().at(-1).mes, 'Other replies.');
    assert.deepEqual(f.records()[3].extra.group_scene.present, hearReplyTarget ? ['Nova.png', 'Other.png'] : ['Nova.png']);
    await f.completeCandidate(1, { avatar: 'Nova.png', name: 'Nova', modelOverride: '', reply: 'Nova replies.',
        check: options => assert.match(promptOf(options), /Other replies\./) }, count);
    assert.equal((await runRoleplayWorkflowJob(f.context())).result.status, 'completed');
    const saved = f.records();
    assert.deepEqual(saved.slice(4).map(record => record.mes), ['Other replies.', 'Nova replies.']);
    assert.deepEqual(saved[3].extra.group_scene.present, hearReplyTarget ? ['Nova.png', 'Other.png'] : ['Nova.png']);
});

for (const generationMode of [1, 2]) test(`joined-cards mode ${generationMode} leaves an away member's card out of a server group reply`, async t => {
    const cards = { prompts: [...controls.prompts, { identifier: 'charDescription', marker: true, system_prompt: true }],
        prompt_order: [{ character_id: 100001, order: [...controls.prompt_order[0].order, { identifier: 'charDescription', enabled: true }] }] };
    const promptOf = options => options.messages.map(message => String(message.content)).join('\n');
    const replyPrompt = async away => {
        const f = prepared(t, { generationMode, promptControls: cards, description: 'Nova card', disabled: generationMode === 2 ? ['Other.png'] : [],
            forcedAvatars: ['Nova.png'], scene: records => {
                records[0].chat_metadata = { group_scene: { away, location: '', whisper_to: [] } };
            } });
        updateJob(f.dirs, f.jobId, { state: 'running' });
        assert.equal((await runRoleplayWorkflowJob(f.context())).waiting, true);
        let prompt = '';
        await f.completeCandidate(0, { avatar: 'Nova.png', name: 'Nova', modelOverride: '', reply: 'Nova replies.',
            check: options => { prompt = promptOf(options); } }, { value: 0 });
        return prompt;
    };
    const together = await replyPrompt([]);
    assert.ok(together.includes('Nova card'));
    assert.ok(together.includes('Second member'), 'the joined card should be present while Other is in the scene');
    const apart = await replyPrompt(['Other.png']);
    assert.ok(apart.includes('Nova card'));
    assert.ok(!apart.includes('Second member'), 'an away member\'s card should stay out of the joined prompt');
});

for (const generationMode of [0, 1]) test(`a server group reply in mode ${generationMode} uses the chat's scenario, then the group's, then the card's`, async t => {
    const cards = { prompts: [...controls.prompts, { identifier: 'scenario', marker: true, system_prompt: true }],
        prompt_order: [{ character_id: 100001, order: [...controls.prompt_order[0].order, { identifier: 'scenario', enabled: true }] }] };
    const promptOf = options => options.messages.map(message => String(message.content)).join('\n');
    const replyPrompt = async (groupSettings, chatScenario = '') => {
        const f = prepared(t, { generationMode, promptControls: cards, forcedAvatars: ['Nova.png'], groupSettings,
            novaCard: { name: 'Nova', scenario: 'Nova card scenario', data: { name: 'Nova', scenario: 'Nova card scenario' } },
            otherCard: { name: 'Other', scenario: 'Other card scenario', data: { name: 'Other', scenario: 'Other card scenario' } },
            scene: records => { if (chatScenario) records[0].chat_metadata = { scenario: chatScenario }; } });
        updateJob(f.dirs, f.jobId, { state: 'running' });
        assert.equal((await runRoleplayWorkflowJob(f.context())).waiting, true);
        let prompt = '';
        await f.completeCandidate(0, { avatar: 'Nova.png', name: 'Nova', modelOverride: '', reply: 'Nova replies.',
            check: options => { prompt = promptOf(options); } }, { value: 0 });
        return prompt;
    };
    const card = await replyPrompt({});
    assert.ok(card.includes('Nova card scenario'));
    assert.equal(card.includes('Other card scenario'), generationMode === 1, 'joined cards still join scenarios without a group scenario');
    const group = await replyPrompt({ scenario: 'A harbour tavern in late autumn.' });
    assert.ok(group.includes('A harbour tavern in late autumn.'));
    assert.ok(!group.includes('card scenario'), 'the group scenario replaces the cards');
    const chat = await replyPrompt({ scenario: 'A harbour tavern in late autumn.' }, 'This chat moves to the lighthouse.');
    assert.ok(chat.includes('This chat moves to the lighthouse.'));
    assert.ok(!chat.includes('harbour tavern') && !chat.includes('card scenario'), 'the chat scenario wins over the group and the cards');
});

for (const generationMode of [0, 1]) test(`a dual card in a server group reply mode ${generationMode} fills the cast macros from each speaker card`, async t => {
    const cards = { prompts: [...controls.prompts, { identifier: 'charDescription', marker: true, system_prompt: true }],
        prompt_order: [{ character_id: 100001, order: [...controls.prompt_order[0].order, { identifier: 'charDescription', enabled: true }] }] };
    const duoText = 'Nova plays {{cast}} ({{castCount}}): {{char1}} then {{char2}}{{char3}}.';
    const soloText = 'Other plays {{cast}} ({{castCount}}): {{char1}}{{char2}}.';
    const f = prepared(t, { generationMode, promptControls: cards,
        novaCard: { name: 'Nova', description: duoText, data: { name: 'Nova', description: duoText,
            extensions: { neconyan_cast: { version: 1, members: [{ name: 'Kaveh' }, { name: 'Alhaitham' }] } } } },
        otherCard: { name: 'Other', description: soloText, data: { name: 'Other', description: soloText } } });
    const [nova, other] = f.request.group.speakers;
    assert.deepEqual(nova.worldInfo.speakerNames.cast, ['Kaveh', 'Alhaitham']);
    assert.equal(other.worldInfo.speakerNames.cast, undefined);
    assert.deepEqual(f.request.worldInfo.groupMembers.map(member => member.cast), [['Kaveh', 'Alhaitham'], undefined]);
    const duo = 'Nova plays Kaveh and Alhaitham (2): Kaveh then Alhaitham.';
    const solo = 'Other plays Other (0): Other.';
    const promptOf = options => options.messages.map(message => String(message.content)).join('\n');
    const prompts = [];
    updateJob(f.dirs, f.jobId, { state: 'running' });
    assert.equal((await runRoleplayWorkflowJob(f.context())).waiting, true);
    const count = { value: 0 };
    await f.completeCandidate(0, { avatar: 'Nova.png', name: 'Nova', modelOverride: '', reply: 'Nova replies.',
        check: options => prompts.push(promptOf(options)) }, count);
    assert.equal((await runRoleplayWorkflowJob(f.context())).waiting, true);
    await f.completeCandidate(1, { avatar: 'Other.png', name: 'Other', modelOverride: 'fixture-override', reply: 'Other replies.',
        check: options => prompts.push(promptOf(options)) }, count);
    assert.equal((await runRoleplayWorkflowJob(f.context())).result.status, 'completed');
    assert.ok(prompts[0].includes(duo), prompts[0]);
    assert.ok(prompts[1].includes(solo), prompts[1]);
    if (generationMode === 1) {
        assert.ok(prompts[0].includes(solo), 'the joined prompt fills the other card from its own empty cast');
        assert.ok(prompts[1].includes(duo), 'the joined prompt fills the dual card from its own cast');
    } else {
        assert.ok(!prompts[1].includes('Kaveh'), 'the next speaker does not inherit the dual card cast');
    }
    for (const prompt of prompts) assert.ok(!/\{\{(?:cast|castCount|char\d)\}\}/.test(prompt), prompt);
});

test('group speakers keep their owned identities while clearing older history between speakers', async t => {
    const f = prepared(t, { history: 20 });
    enableMewmoryHiding(f.dirs, f.f.locator, { autoHideTokens: 1024 });
    updateJob(f.dirs, f.jobId, { state: 'running' });
    assert.equal((await runRoleplayWorkflowJob(f.context())).waiting, true);
    const count = { value: 0 };
    const firstReply = 'First speaker ' + 'long detail '.repeat(600);
    await f.completeCandidate(0, { avatar: 'Nova.png', name: 'Nova', modelOverride: '', reply: firstReply }, count);
    assert.equal((await runRoleplayWorkflowJob(f.context())).waiting, true);
    const firstWrite = readArtifact(f.dirs, f.jobId, 'roleplay-workflow-speaker:0');
    const nextLineage = readArtifact(f.dirs, f.jobId, 'roleplay-workflow-group-lineage:1');
    assert.equal(firstWrite.result.rawHash, nextLineage.source.rawHash);
    // Mewmory reads the first speaker's reply before the second one lands.
    rememberSavedChat(f.dirs, f.f.locator);
    await f.completeCandidate(1, { avatar: 'Other.png', name: 'Other', modelOverride: 'fixture-override',
        reply: 'Second speaker reply' }, count);
    const completed = await runRoleplayWorkflowJob(f.context());
    assert.equal(completed.result.status, 'completed');
    const saved = f.records();
    const first = saved.find(record => record.mes === firstReply);
    assert.ok(first?.is_system, 'the first speaker should be hidden once the second reply no longer fits');
    assert.equal(first.extra?.mewmoryKeepHidden, true);
    assert.equal(saved.at(-1).mes, 'Second speaker reply');
    assert.ok(!saved.at(-1).is_system);
    assert.deepEqual(await runRoleplayWorkflowJob(f.context()), completed);
    assert.deepEqual(f.records(), saved);
    assert.equal(count.value, 2);
});

test('a captured page instruction and browser-local names reach every initial group speaker and its next lineage', async t => {
    const f = prepared(t, { bundledMacros: { dialoguecolors: 'Colour the group dialogue.' },
        browserMacros: ['PrivateGreeting', 'me-PrivateGreeting'] });
    const browserMacros = ['privategreeting', 'me-privategreeting'];
    assert.deepEqual(f.request.worldInfo.bundledMacros, { dialoguecolors: 'Colour the group dialogue.' });
    assert.deepEqual(f.request.worldInfo.browserMacros, browserMacros);
    assert.deepEqual(f.request.group.speakers.map(speaker => speaker.worldInfo.bundledMacros),
        Array.from({ length: 2 }, () => ({ dialoguecolors: 'Colour the group dialogue.' })));
    assert.deepEqual(f.request.group.speakers.map(speaker => speaker.worldInfo.browserMacros),
        Array.from({ length: 2 }, () => browserMacros));
    updateJob(f.dirs, f.jobId, { state: 'running' });
    await runRoleplayWorkflowJob(f.context());
    const count = { value: 0 };
    await f.completeCandidate(0, { avatar: 'Nova.png', name: 'Nova', modelOverride: '', reply: 'Nova replies.' }, count);
    await runRoleplayWorkflowJob(f.context());
    const lineage = readArtifact(f.dirs, f.jobId, 'roleplay-workflow-group-lineage:1');
    assert.deepEqual(lineage.worldInfo.bundledMacros, { dialoguecolors: 'Colour the group dialogue.' });
    assert.deepEqual(lineage.worldInfo.browserMacros, browserMacros);
    const next = getJob(f.dirs, readArtifact(f.dirs, f.jobId, 'roleplay-workflow-child:1').jobId);
    assert.deepEqual(next.intent.request.worldInfo.bundledMacros, { dialoguecolors: 'Colour the group dialogue.' });
    assert.deepEqual(next.intent.request.worldInfo.browserMacros, browserMacros);
});

test('a group speaker refuses a browser-local custom macro before dispatch', async t => {
    const f = prepared(t, { browserMacros: ['PrivateGreeting', 'me-PrivateGreeting'],
        description: 'Nova speaks {{me-PrivateGreeting}}.' });
    assert.deepEqual(f.request.worldInfo.browserMacros, ['privategreeting', 'me-privategreeting']);
    assert.deepEqual(f.request.group.speakers.map(speaker => speaker.worldInfo.browserMacros),
        [['privategreeting', 'me-privategreeting'], ['privategreeting', 'me-privategreeting']]);
    updateJob(f.dirs, f.jobId, { state: 'running' });
    await runRoleplayWorkflowJob(f.context());
    const count = { value: 0 };
    await assert.rejects(f.completeCandidate(0, { avatar: 'Nova.png', name: 'Nova', modelOverride: '',
        reply: 'This must never be generated.' }, count), { code: 'MACRO_BROWSER_ONLY', status: 409 });
    assert.equal(count.value, 0);
});

for (const reason of ['owner', 'failed', 'refused']) test(`a group Agent ${reason} stop saves the current speaker and its warning after recovery`, async t => {
    const f = prepared(t, { pathfinder: true });
    updateJob(f.dirs, f.jobId, { state: 'running' });
    await runRoleplayWorkflowJob(f.context());
    const count = { value: 0 };
    await f.completeCandidate(0, { avatar: 'Nova.png', name: 'Nova', modelOverride: '', reply: 'Keep this completed reply.' }, count);
    if (reason === 'owner') assert.equal(requestRoleplayAgentStop(f.context()), true);
    else {
        const child = getJob(f.dirs, getJob(f.dirs, f.jobId).children[0]);
        const mark = reason === 'failed' ? markRoleplayAgentsFailed : markRoleplayAgentsRefused;
        assert.equal(mark({ ...f.context(), job: child }), true);
    }
    await assert.rejects(runRoleplayWorkflowJob(f.context(), { beforePublication: () => {
        throw new Error('Lost acknowledgement after saving');
    } }), /Lost acknowledgement/);
    assert.equal(f.records().at(-1).mes, 'Keep this completed reply.');
    const completed = await runRoleplayWorkflowJob(f.context());
    assert.equal(completed.result.status, 'completed');
    assert.equal(completed.result.agentsFailed, reason === 'failed' ? true : undefined);
    assert.equal(getJob(f.dirs, f.jobId).children.length, 1);
    assert.equal(f.records().length, 5);
    assert.equal(count.value, 1);
    assert.deepEqual(await runRoleplayWorkflowJob(f.context()), completed);
});

test('saved group selection refuses disabled and forged speaker identities before paying', t => {
    const disabled = prepared(t, { disabled: ['Other.png'], forcedAvatars: ['Nova.png'] });
    assert.deepEqual(disabled.request.group.speakers.map(speaker => speaker.avatar), ['Nova.png']);
    assert.equal(disabled.request.capacity.companionTurns, 1);
    const forgedCapacity = { ...disabled.request.capacity, companionTurns: 2 };
    delete forgedCapacity.hash;
    assert.throws(() => admitRoleplayWorkflowJob(disabled.f.scope, disabled.account, { operationKey: 'forged-capacity',
        source: disabled.source, request: { ...disabled.request, capacity: { ...forgedCapacity, hash: roleplayHash(forgedCapacity) } } }),
    { code: 'ROLEPLAY_WORKFLOW_INVALID' });
    const changed = prepared(t, { disabled: ['Other.png'], forcedAvatars: ['Nova.png'] });
    changed.request.group.speakers[0].name = 'Other';
    assert.throws(() => admitRoleplayWorkflowJob(changed.f.scope, changed.account, { operationKey: 'forged-group',
        source: changed.source, request: changed.request }), { code: 'ROLEPLAY_WORKFLOW_INVALID' });
    assert.throws(() => captureRoleplayWorkflowRequest(disabled.f.scope, disabled.account, disabled.source, {
        binding: disabled.request.binding, effect: 'append', avatar: 'Other.png', maxTokens: 32,
        forcedAvatars: ['Other.png'] }), { code: 'ROLEPLAY_WORKFLOW_INVALID' });
});

test('each server group speaker carries its place in the turn and admission refuses a forged one', t => {
    const f = prepared(t, { forcedAvatars: ['Nova.png', 'Other.png'] });
    assert.deepEqual(f.request.group.speakers.map(speaker => speaker.worldInfo.groupTurn),
        [{ speakers: ['Nova', 'Other'], index: 0, whisperTargets: [] }, { speakers: ['Nova', 'Other'], index: 1, whisperTargets: [] }]);
    const forged = structuredClone(f.request);
    forged.group.speakers[0].worldInfo.groupTurn.index = 1;
    assert.throws(() => admitRoleplayWorkflowJob(f.f.scope, f.account, { operationKey: 'forged-turn', source: f.source, request: forged }),
        { code: 'ROLEPLAY_WORKFLOW_INVALID' });
});

test('a Scene Director turn keeps the Director\'s note for every chosen speaker and refuses a forged one', async t => {
    const f = prepared(t, { forcedAvatars: ['Other.png', 'Nova.png'], directorReason: '  Other knows the vault code.  ',
        agents: [{ id: 'turn-reader', phase: 'pre', prompt: 'TURN {{speakers}} / NEXT {{nextSpeaker}} / LAST {{isLastSpeaker}} / WHY {{directorReason}}',
            preProcess: { mode: 'intercept', applyMode: 'wrap', wrapPosition: 'before', wrapPrefix: '<agent>', wrapSuffix: '</agent>', maxTokens: 64 } }] });
    assert.equal(f.request.group.directorReason, 'Other knows the vault code.');
    assert.deepEqual(f.request.group.speakers.map(speaker => speaker.worldInfo.groupTurn), [
        { speakers: ['Other', 'Nova'], index: 0, whisperTargets: [], directorReason: 'Other knows the vault code.' },
        { speakers: ['Other', 'Nova'], index: 1, whisperTargets: [], directorReason: 'Other knows the vault code.' },
    ]);
    for (const forge of [
        request => { request.group.directorReason = 'Nova knows it instead.'; },
        request => { request.group.speakers[1].worldInfo.groupTurn.directorReason = 'Nova knows it instead.'; },
        request => { delete request.group.speakers[0].worldInfo.groupTurn.directorReason; },
    ]) {
        const forged = structuredClone(f.request);
        forge(forged);
        assert.throws(() => admitRoleplayWorkflowJob(f.f.scope, f.account, { operationKey: 'forged-director', source: f.source, request: forged }),
            { code: 'ROLEPLAY_WORKFLOW_INVALID' });
    }
    updateJob(f.dirs, f.jobId, { state: 'running' });
    assert.equal((await runRoleplayWorkflowJob(f.context())).waiting, true);
    const count = { value: 0 };
    const read = {};
    const reader = name => options => { read[name] = String(options.messages[0].content); return `${name} notes`; };
    await f.completeCandidate(0, { avatar: 'Other.png', name: 'Other', modelOverride: 'fixture-override', reply: 'Other answers first.',
        generateAgent: reader('Other') }, count);
    assert.equal((await runRoleplayWorkflowJob(f.context())).waiting, true);
    await f.completeCandidate(1, { avatar: 'Nova.png', name: 'Nova', modelOverride: '', reply: 'Nova follows.',
        generateAgent: reader('Nova') }, count);
    assert.equal((await runRoleplayWorkflowJob(f.context())).result.status, 'completed');
    assert.ok(read.Other.includes('TURN Other, Nova / NEXT Nova / LAST false / WHY Other knows the vault code.'), read.Other);
    assert.ok(read.Nova.includes('TURN Other, Nova / NEXT  / LAST true / WHY Other knows the vault code.'), read.Nova);
    assert.deepEqual(f.records().slice(4).map(record => [record.original_avatar, record.mes]), [
        ['Other.png', 'Other answers first.'], ['Nova.png', 'Nova follows.'],
    ]);
});

test('a Scene Director note needs the speakers the Director chose', t => {
    const f = prepared(t, { forcedAvatars: ['Nova.png'] });
    assert.equal(Object.hasOwn(f.request.group, 'directorReason'), false);
    assert.deepEqual(f.request.group.speakers[0].worldInfo.groupTurn, { speakers: ['Nova'], index: 0, whisperTargets: [] });
    const capture = options => captureRoleplayWorkflowRequest(f.f.scope, f.account, f.source, { binding: f.request.binding,
        maxTokens: 32, effect: 'append', generationId: 47, ...options });
    assert.throws(() => capture({ directorReason: 'Nova is closest.' }), { code: 'ROLEPLAY_WORKFLOW_INVALID' });
    assert.throws(() => capture({ forcedAvatars: ['Nova.png'], directorReason: 'x'.repeat(1001) }), { code: 'ROLEPLAY_WORKFLOW_INVALID' });
    assert.throws(() => capture({ forcedAvatars: ['Nova.png'], directorReason: 7 }), { code: 'ROLEPLAY_WORKFLOW_INVALID' });
    assert.equal(capture({ forcedAvatars: ['Nova.png'], directorReason: '   ' }).group.directorReason, undefined);
});

test('a server Narrator turn writes as the Narrator and every speaker after it still knows the turn', async t => {
    const f = prepared(t, { forcedAvatars: ['Other.png', 'Nova.png'], groupSettings: { member_roles: { 'Other.png': 'narrator' } } });
    assert.deepEqual(f.request.group.speakers.map(speaker => speaker.worldInfo.groupTurn), [
        { speakers: ['Other', 'Nova'], index: 0, whisperTargets: [], narrator: true },
        { speakers: ['Other', 'Nova'], index: 1, whisperTargets: [] },
    ]);
    const promptOf = options => options.messages.map(message => String(message.content)).join('\n');
    updateJob(f.dirs, f.jobId, { state: 'running' });
    assert.equal((await runRoleplayWorkflowJob(f.context())).waiting, true);
    const count = { value: 0 };
    let narratorPrompt = '';
    let novaPrompt = '';
    await f.completeCandidate(0, { avatar: 'Other.png', name: 'Other', narrator: true, modelOverride: 'fixture-override',
        reply: 'Rain drums on the observatory dome.', check: options => { narratorPrompt = promptOf(options); } }, count);
    assert.equal((await runRoleplayWorkflowJob(f.context())).waiting, true);
    await f.completeCandidate(1, { avatar: 'Nova.png', name: 'Nova', modelOverride: '', reply: 'Nova shakes off the rain.',
        check: options => { novaPrompt = promptOf(options); } }, count);
    assert.equal((await runRoleplayWorkflowJob(f.context())).result.status, 'completed');
    const pageReminder = buildNarratorReminder('User');
    assert.ok(pageReminder.startsWith('[Narrator / GM: describe the setting, consequences and supporting characters.'), pageReminder);
    assert.equal(narratorPrompt.split(pageReminder).length - 1, 1, narratorPrompt);
    assert.ok(!novaPrompt.includes('[Narrator / GM:'), novaPrompt);
    assert.deepEqual(f.records().slice(4).map(record => [record.original_avatar, record.mes]), [
        ['Other.png', 'Rain drums on the observatory dome.'], ['Nova.png', 'Nova shakes off the rain.'],
    ]);
});

test('a group speaker completes bound tools before the next speaker receives the protected source', async t => {
    const f = prepared(t, { pathfinder: true });
    assert.equal(f.request.capacity.maxTurns, 16);
    assert.equal(f.request.capacity.companionTurns, 2);
    updateJob(f.dirs, f.jobId, { state: 'running' });
    assert.equal((await runRoleplayWorkflowJob(f.context())).waiting, true);
    const count = { value: 0 };
    await f.completeCandidate(0, { avatar: 'Nova.png', name: 'Nova', modelOverride: '', reply: '',
        response: { choices: [{ message: { tool_calls: [{ id: 'group-summary', type: 'function', function: {
            name: 'Pathfinder_Summarize', arguments: JSON.stringify({ title: 'Safe hall', content: 'The hall is clear.', book: 'Manual' }),
        } }] } }] } }, count);
    const waiting = await runRoleplayWorkflowJob(f.context());
    assert.equal(waiting.waiting, true);
    const toolId = waiting.childJobId;
    setJobState(f.dirs, toolId, 'running');
    await runPathfinderToolJob({ owner: f.f.scope.owner, directories: f.dirs, job: getJob(f.dirs, toolId),
        signal: new AbortController().signal });
    setJobState(f.dirs, toolId, 'completed');
    recoverWaitingRoleplayWorkflow({ directories: f.dirs, owner: f.f.scope.owner, job: getJob(f.dirs, f.jobId) });
    setJobState(f.dirs, f.jobId, 'running');
    assert.equal((await runRoleplayWorkflowJob(f.context())).waiting, true);
    assert.equal(f.records().length, 4);
    await f.completeCandidate(1, { avatar: 'Nova.png', name: 'Nova', modelOverride: '', reply: 'The hall is safe.',
        check: options => assert.ok(options.messages.some(message => message.role === 'tool'
            && message.tool_call_id === 'group-summary')) }, count);
    assert.equal((await runRoleplayWorkflowJob(f.context())).waiting, true);
    assert.equal(f.records().at(-1).mes, 'The hall is safe.');
    await f.completeCandidate(2, { avatar: 'Other.png', name: 'Other', modelOverride: 'fixture-override',
        reply: 'I see it too.' }, count);
    assert.equal((await runRoleplayWorkflowJob(f.context())).result.status, 'completed');
    assert.deepEqual(f.records().slice(4).map(record => [record.original_avatar, record.mes]), [
        ['Nova.png', 'The hall is safe.'], ['Other.png', 'I see it too.'],
    ]);
    assert.equal(count.value, 3);
});

test('automatic group alternatives and continuations remain with their saved speaker', async t => {
    const f = prepared(t, { autoSwipe: true, autoContinue: true });
    assert.equal(f.request.capacity.companionTurns, 16);
    updateJob(f.dirs, f.jobId, { state: 'running' });
    await runRoleplayWorkflowJob(f.context());
    const count = { value: 0 };
    await f.completeCandidate(0, { avatar: 'Nova.png', name: 'Nova', modelOverride: '', reply: 'Short' }, count);
    assert.equal((await runRoleplayWorkflowJob(f.context())).waiting, true);
    assert.equal(f.records().length, 4);
    await f.completeCandidate(1, { avatar: 'Nova.png', name: 'Nova', modelOverride: '',
        reply: 'The first complete sentence is saved.' }, count);
    assert.equal((await runRoleplayWorkflowJob(f.context())).waiting, true);
    assert.equal(readArtifact(f.dirs, f.jobId, 'roleplay-workflow-decision:1').decision.kind, 'continue');
    assert.equal(f.records().length, 4);
    await f.completeCandidate(2, { avatar: 'Nova.png', name: 'Nova', modelOverride: '',
        reply: ' A longer continuation completes this group answer with enough detail for everyone.'.repeat(5) }, count);
    assert.equal((await runRoleplayWorkflowJob(f.context())).waiting, true);
    assert.ok(f.records().at(-1).mes.startsWith('The first complete sentence is saved. A longer continuation'),
        JSON.stringify(f.records().at(-1).mes));
    assert.deepEqual(f.records().at(-1).swipes[0], 'Short');
    assert.equal(f.records().at(-1).swipe_id, 1);
    await f.completeCandidate(3, { avatar: 'Other.png', name: 'Other', modelOverride: 'fixture-override',
        reply: 'I have already seen the protected first answer and I will answer with enough detail for the saved turn.'
            .repeat(5) }, count);
    assert.equal((await runRoleplayWorkflowJob(f.context())).result.status, 'completed');
    assert.equal(f.records().at(-1).original_avatar, 'Other.png');
    assert.equal(count.value, 4);
});

test('an interrupted group delivery reuses its protected first speaker write after restart', async t => {
    const f = prepared(t);
    updateJob(f.dirs, f.jobId, { state: 'running' });
    await runRoleplayWorkflowJob(f.context());
    const count = { value: 0 };
    await f.completeCandidate(0, { avatar: 'Nova.png', name: 'Nova', modelOverride: '', reply: 'Saved first speaker.' }, count);
    await assert.rejects(runRoleplayWorkflowJob(f.context(), { beforePublication: index => {
        if (index === 0) throw new Error('Lost group parent acknowledgement');
    } }), /Lost group parent acknowledgement/);
    const saved = f.records();
    assert.equal(saved.length, 5);
    assert.equal(saved.at(-1).mes, 'Saved first speaker.');
    const next = await runRoleplayWorkflowJob(f.context());
    assert.equal(next.waiting, true);
    assert.deepEqual(f.records(), saved);
    await f.completeCandidate(1, { avatar: 'Other.png', name: 'Other', modelOverride: 'fixture-override',
        reply: 'Saved second speaker.' }, count);
    const done = await runRoleplayWorkflowJob(f.context());
    assert.equal(done.result.status, 'completed');
    assert.deepEqual(f.records().slice(4).map(record => record.mes), ['Saved first speaker.', 'Saved second speaker.']);
    assert.equal(count.value, 2);
});

/** Dialogue Colors fixing the colour of Nova's earlier reply and saving the chat through the browser save path. */
function recolourEarlierReply(f) {
    withRoleplayAccount(f.f.scope, f.account, lease => {
        const captured = captureRoleplayStorageSourceLocked(lease, f.f.locator);
        const records = structuredClone(captured.saved.records);
        records[2].mes = `<font color="#528bda">${records[2].mes}</font>\n[COLORS:Nova=#528bda]`;
        records[2].swipes[records[2].swipe_id ?? 0] = records[2].mes;
        records[0].chat_metadata = { ...records[0].chat_metadata, dialogue_colors_overrides: { 2: '#528bda' } };
        commitSingleChatWriteLocked(lease, { operationKey: 'group-recolour-' + roleplayHash(captured.source.rawHash), mode: 'update',
            sourceKind: 'storage', source: captured.source, records, backup: { deferBackup: true } }, roleplayNativeHost);
    });
}

for (const when of ['between its saved plan and its write', 'after a restart that saved only the plan']) test(`a first group speaker publishes over a Dialogue Colors save ${when}`, async t => {
    const f = prepared(t);
    updateJob(f.dirs, f.jobId, { state: 'running' });
    assert.equal((await runRoleplayWorkflowJob(f.context())).waiting, true);
    const count = { value: 0 };
    await f.completeCandidate(0, { avatar: 'Nova.png', name: 'Nova', modelOverride: '', reply: 'Nova replies.' }, count);
    const between = when === 'between its saved plan and its write';
    const beforeCommit = index => {
        if (index === 0 && between) recolourEarlierReply(f);
    };
    if (!between) {
        await assert.rejects(runRoleplayWorkflowJob(f.context(), { beforeCommit: () => { throw Object.assign(
            new Error('Lost between the plan and its write.'), { code: 'ROLEPLAY_WORKFLOW_RECOVERY' }); } }), /Lost between the plan/);
        assert.notEqual(readArtifact(f.dirs, f.jobId, 'roleplay-workflow-final:0'), undefined, 'the plan is saved without its write');
        recolourEarlierReply(f);
    }
    const waiting = await runRoleplayWorkflowJob(f.context(), { beforeCommit });
    assert.equal(waiting.waiting, true);
    assert.equal(f.records().at(-1).mes, 'Nova replies.');
    assert.equal(f.records()[2].mes, '<font color="#528bda">Answer</font>\n[COLORS:Nova=#528bda]', 'the recolour is kept');
    assert.deepEqual(f.records()[0].chat_metadata.dialogue_colors_overrides, { 2: '#528bda' });
    await f.completeCandidate(1, { avatar: 'Other.png', name: 'Other', modelOverride: 'fixture-override', reply: 'Other replies.' }, count);
    const completed = await runRoleplayWorkflowJob(f.context());
    assert.equal(completed.result.status, 'completed');
    assert.deepEqual(f.records().slice(4).map(record => record.mes), ['Nova replies.', 'Other replies.']);
    assert.equal(f.records()[2].mes, '<font color="#528bda">Answer</font>\n[COLORS:Nova=#528bda]');
    assert.equal(count.value, 2);
});

/** A browser save that rewrites one saved message: a recolour, or an edit of its words. */
function rewriteMessage(f, index, wrap) {
    withRoleplayAccount(f.f.scope, f.account, lease => {
        const captured = captureRoleplayStorageSourceLocked(lease, f.f.locator);
        const records = structuredClone(captured.saved.records);
        records[index].mes = wrap(records[index].mes);
        if (Array.isArray(records[index].swipes)) records[index].swipes[records[index].swipe_id ?? 0] = records[index].mes;
        records[0].chat_metadata = { ...records[0].chat_metadata, dialogue_colors_overrides: { [index]: '#528bda' } };
        commitSingleChatWriteLocked(lease, { operationKey: 'group-rewrite-' + roleplayHash([index, captured.source.rawHash]), mode: 'update',
            sourceKind: 'storage', source: captured.source, records, backup: { deferBackup: true } }, roleplayNativeHost);
    });
}

/** Dialogue Colors recolouring the reply at `index` and saving the chat through the browser save path. */
const recolourReply = (f, index) => rewriteMessage(f, index, text => `<font color="#528bda">${text}</font>\n[COLORS:Nova=#528bda]`);
const editReply = (f, index) => rewriteMessage(f, index, () => 'Externally edited words.');

const rewriter = { id: 'rewrite', phase: 'post', prompt: 'REWRITE', postProcess: { enabled: true, promptTransformEnabled: true, promptTransformMaxTokens: 64 } };

for (const when of ['between the speakers', 'after the last speaker']) test(`a group turn keeps a Dialogue Colors recolour of a speaker's new reply saved ${when}`, async t => {
    const f = prepared(t, { agents: [rewriter] });
    updateJob(f.dirs, f.jobId, { state: 'running' });
    assert.equal((await runRoleplayWorkflowJob(f.context())).waiting, true);
    const count = { value: 0 };
    const options = { beforePublication: index => {
        if (index !== (when === 'between the speakers' ? 0 : 1)) return;
        recolourReply(f, 4);
        throw new Error('Lost parent acknowledgement');
    } };
    await f.completeCandidate(0, { avatar: 'Nova.png', name: 'Nova', modelOverride: '', reply: 'Nova replies.',
        generateAgent: () => 'Nova rewrites.' }, count);
    if (when === 'between the speakers') await assert.rejects(runRoleplayWorkflowJob(f.context(), options), /Lost parent acknowledgement/);
    assert.equal((await runRoleplayWorkflowJob(f.context(), when === 'after the last speaker' ? options : undefined)).waiting, true,
        'the next speaker follows the recoloured chat');
    await f.completeCandidate(1, { avatar: 'Other.png', name: 'Other', modelOverride: 'fixture-override', reply: 'Other replies.',
        generateAgent: () => 'Other rewrites.' }, count);
    if (when === 'after the last speaker') {
        await assert.rejects(runRoleplayWorkflowJob(f.context(), options), /Lost parent acknowledgement/);
    }
    const completed = await runRoleplayWorkflowJob(f.context());
    assert.equal(completed.result.status, 'completed');
    assert.equal(completed.result.agentsFailed, undefined);
    assert.equal(f.records()[4].mes, '<font color="#528bda">Nova rewrites.</font>\n[COLORS:Nova=#528bda]');
    assert.deepEqual(f.records().slice(4).map(record => record.mes),
        ['<font color="#528bda">Nova rewrites.</font>\n[COLORS:Nova=#528bda]', 'Other rewrites.']);
    assert.deepEqual(f.records()[0].chat_metadata.dialogue_colors_overrides, { 4: '#528bda' });
    assert.equal(completed.result.revision, captureRoleplayStorageSource(f.f.scope, f.f.locator).revision, 'the result reports the chat as saved now');
    assert.deepEqual(await runRoleplayWorkflowJob(f.context()), completed);
    assert.equal(count.value, 2);
});

for (const when of ['between the speakers', 'after the last speaker']) test(`an edited reply saved ${when} is still refused`, async t => {
    const f = prepared(t);
    updateJob(f.dirs, f.jobId, { state: 'running' });
    assert.equal((await runRoleplayWorkflowJob(f.context())).waiting, true);
    const count = { value: 0 };
    await f.completeCandidate(0, { avatar: 'Nova.png', name: 'Nova', modelOverride: '', reply: 'Nova replies.' }, count);
    if (when === 'after the last speaker') {
        assert.equal((await runRoleplayWorkflowJob(f.context())).waiting, true);
        await f.completeCandidate(1, { avatar: 'Other.png', name: 'Other', modelOverride: 'fixture-override', reply: 'Other replies.' }, count);
    }
    await assert.rejects(runRoleplayWorkflowJob(f.context(), { beforePublication: index => {
        if (index === (when === 'between the speakers' ? 0 : 1)) editReply(f, 4);
    } }), when === 'between the speakers' ? /does not match its owned previous speaker/ : /no longer matches its last owned speaker write/);
    assert.equal(getJob(f.dirs, f.jobId).children.length, when === 'between the speakers' ? 1 : 2);
    assert.equal(f.records()[4].mes, 'Externally edited words.');
    assert.equal(count.value, when === 'between the speakers' ? 1 : 2);
});

test('an unrelated edit after the last group speaker cannot close the parent as a successful turn', async t => {
    const f = prepared(t);
    updateJob(f.dirs, f.jobId, { state: 'running' });
    await runRoleplayWorkflowJob(f.context());
    const count = { value: 0 };
    await f.completeCandidate(0, { avatar: 'Nova.png', name: 'Nova', modelOverride: '', reply: 'First saved.' }, count);
    await runRoleplayWorkflowJob(f.context());
    await f.completeCandidate(1, { avatar: 'Other.png', name: 'Other', modelOverride: 'fixture-override',
        reply: 'Second saved.' }, count);
    await assert.rejects(runRoleplayWorkflowJob(f.context(), { beforePublication: index => {
        if (index !== 1) return;
        const changed = f.records();
        changed[1].mes = 'Unrelated changed user.';
        fs.writeFileSync(f.f.filename, changed.map(record => JSON.stringify(record)).join('\n'));
    } }), { code: 'ROLEPLAY_SOURCE_CHANGED' });
    assert.equal(f.records()[1].mes, 'Unrelated changed user.');
    await assert.rejects(runRoleplayWorkflowJob(f.context()), { code: 'ROLEPLAY_SOURCE_CHANGED' });
    assert.equal(count.value, 2);
});

test('a lost group provider result interrupts the family without paying again or replacing old messages', async t => {
    const f = prepared(t);
    updateJob(f.dirs, f.jobId, { state: 'running' });
    await runRoleplayWorkflowJob(f.context());
    const pointer = readArtifact(f.dirs, f.jobId, 'roleplay-workflow-child');
    const child = getJob(f.dirs, pointer.jobId);
    setJobState(f.dirs, child.id, 'running');
    let calls = 0;
    const fake = { owner: f.f.scope.owner, directories: f.dirs, job: getJob(f.dirs, child.id),
        signal: new AbortController().signal };
    await assert.rejects(runRoleplayReplyJob(fake, { contextLimit: () => 4096,
        promptBackend: () => ({ backend: 'chat', active: { ...controls, function_calling: true },
            profile: { model: 'fixture' }, source: 'custom' }),
        generate: async options => {
            calls++;
            const step = roleplayHash(['group-unknown', child.id]);
            options.onProviderStep(`provider:${step}`);
            return providerStep(options.jobContext, step, async () => { options.beforeDispatch(); throw new Error('Lost provider result'); });
        } }), /Lost provider result/);
    recoverJobs(f.dirs);
    assert.equal(getJob(f.dirs, child.id).state, 'interrupted');
    recoverWaitingRoleplayWorkflow({ directories: f.dirs, owner: f.f.scope.owner, job: getJob(f.dirs, f.jobId) });
    assert.equal(getJob(f.dirs, f.jobId).state, 'interrupted');
    assert.equal(f.records().length, 4);
    assert.equal(f.records()[2].mes, 'Answer');
    await assert.rejects(runRoleplayReplyJob({ ...fake, job: getJob(f.dirs, child.id) }, { contextLimit: () => 4096,
        promptBackend: () => ({ backend: 'chat', active: { ...controls, function_calling: true },
            profile: { model: 'fixture' }, source: 'custom' }),
        generate: () => { calls++; throw new Error('The provider was called twice'); } }), { code: 'ROLEPLAY_JOB_REJECTED' });
    assert.equal(calls, 1);
});

test('cancelling a waiting group parent stops every queued speaker before paying', async t => {
    const f = prepared(t);
    updateJob(f.dirs, f.jobId, { state: 'running' });
    await runRoleplayWorkflowJob(f.context());
    const childId = getJob(f.dirs, f.jobId).children[0];
    requestCancellation(f.dirs, f.jobId);
    assert.equal(getJob(f.dirs, f.jobId).state, 'cancelled');
    assert.equal(getJob(f.dirs, childId).state, 'cancelled');
    await assert.rejects(runRoleplayWorkflowJob(f.context()), { code: 'ROLEPLAY_WORKFLOW_RECOVERY' });
    assert.equal(f.records().length, 4);
});

test('cancelling after a completed speaker retains that owned reply and stops the next speaker', async t => {
    const f = prepared(t);
    updateJob(f.dirs, f.jobId, { state: 'running' });
    await runRoleplayWorkflowJob(f.context());
    const calls = { value: 0 };
    await f.completeCandidate(0, { avatar: 'Nova.png', name: 'Nova', modelOverride: '', reply: 'First was saved.' }, calls);
    assert.equal((await runRoleplayWorkflowJob(f.context())).waiting, true);
    assert.equal(f.records().at(-1).mes, 'First was saved.');
    const nextChild = getJob(f.dirs, f.jobId).children.at(-1);
    requestCancellation(f.dirs, f.jobId);
    assert.equal(getJob(f.dirs, f.jobId).state, 'cancelled');
    assert.equal(getJob(f.dirs, nextChild).state, 'cancelled');
    await assert.rejects(runRoleplayWorkflowJob(f.context()), { code: 'ROLEPLAY_WORKFLOW_RECOVERY' });
    assert.equal(f.records().length, 5);
    assert.equal(f.records().at(-1).mes, 'First was saved.');
    assert.equal(calls.value, 1);
});

test('an unowned chat change between group speakers cannot become the next accepted source', async t => {
    const f = prepared(t);
    updateJob(f.dirs, f.jobId, { state: 'running' });
    await runRoleplayWorkflowJob(f.context());
    await f.completeCandidate(0, { avatar: 'Nova.png', name: 'Nova', modelOverride: '', reply: 'Saved first speaker.' }, { value: 0 });
    assert.equal((await runRoleplayWorkflowJob(f.context())).waiting, true);
    const old = f.records();
    old[1].mes = 'Externally changed';
    fs.writeFileSync(f.f.filename, old.map(record => JSON.stringify(record)).join('\n'));
    let paid = 0;
    const child = getJob(f.dirs, getJob(f.dirs, f.jobId).children.at(-1));
    setJobState(f.dirs, child.id, 'running');
    await assert.rejects(runRoleplayReplyJob({ owner: f.f.scope.owner, directories: f.dirs,
        job: getJob(f.dirs, child.id), signal: new AbortController().signal }, {
        generate: () => { paid++; return { text: 'Unsafe next speaker' }; },
    }), { code: 'ROLEPLAY_SOURCE_CHANGED' });
    assert.equal(paid, 0);
    assert.equal(getJob(f.dirs, f.jobId).children.length, 2);
});

test('a filtered group candidate is delivered immediately without the next speaker or automatic continuation', async t => {
    const f = prepared(t, { autoContinue: true });
    updateJob(f.dirs, f.jobId, { state: 'running' });
    await runRoleplayWorkflowJob(f.context());
    const count = { value: 0 };
    await f.completeCandidate(0, { avatar: 'Nova.png', name: 'Nova', modelOverride: '', reply: 'An unfinished sentence',
        response: { choices: [{ message: { content: 'An unfinished sentence' }, finish_reason: 'content_filter' }] } }, count);
    const first = await runRoleplayWorkflowJob(f.context(), { decideCandidate: async () => { throw new Error('A blocked group candidate must not be judged'); } });
    assert.equal(first.result.status, 'completed');
    assert.equal(first.result.speakers.length, 1);
    assert.equal(f.records().at(-1).mes, 'An unfinished sentence');
    assert.equal(f.records().at(-1).extra.generation_outcome.status, 'blocked');
    assert.equal(f.records().at(-1).original_avatar, 'Nova.png');
    assert.equal(count.value, 1);
    assert.deepEqual(await runRoleplayWorkflowJob(f.context()), first);
});

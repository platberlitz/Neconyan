import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fixture, png } from './roleplay-transactions-fixture.js';

const {
    QIG_FUNCTION_TOOL_NAME, QIG_FUNCTION_TOOL_PARAMETERS, QIG_FUNCTION_TOOL_CANCELLED, isQigFunctionToolEnabled,
    readQigFunctionToolPrompt, qigFunctionToolResult, qigFunctionToolFailure, qigFunctionToolResultText,
} = await import('../public/scripts/extensions/quick-image-gen/lib/function-tool.js');
const { IMAGE_TOOL_NAMES, nativeToolDefinitions } = await import('../src/generation/native-tool-definitions.js');
const { captureRoleplayWorldInfo } = await import('../src/generation/world-info.js');
const { captureChatProfile } = await import('../src/generation/profiles.js');
const { runRoleplayReplyJob } = await import('../src/generation/roleplay-execution.js');
const { admitRoleplayJob } = await import('../src/roleplay-jobs.js');
const { acceptJob, getJob, releaseJob, updateJob } = await import('../src/jobs/store.js');
const { providerStep, readArtifact, writeArtifact } = await import('../src/jobs/artifacts.js');
const { roleplayHash } = await import('../src/roleplay-store.js');
const { stageBoundModelToolCalls, admitBoundModelToolCall, readBoundModelToolResult,
    releaseBoundModelToolCall } = await import('../src/generation/roleplay-tool-dispatch.js');
const { runQuickImageToolJob } = await import('../src/generation/quick-image-gen-workflow.js');
const { attachQigToolImages, qigToolResultImages } = await import('../src/generation/quick-image-gen-tool-media.js');
const { validFunctionTools } = await import('../public/scripts/chat-input-capabilities.js');
const { generateConversationImageToolReply } = await import('../src/generation/conversation-image-tool.js');
const { createConversationImageGenerator } = await import('../src/generation/conversation-images.js');
const { buildConversationParticipantSnapshot } = await import('../src/generation/conversation-participants.js');
const { captureConversationTarget, readConversationTarget } = await import('../src/generation/conversation-effects.js');
const { cancelAutoSaves } = await import('../src/endpoints/settings.js');

const json = value => new Response(JSON.stringify(value), { headers: { 'Content-Type': 'application/json' } });
const image = () => json({ data: [{ b64_json: png.toString('base64') }] });
const toolCall = (args, id = 'call-1') => ({ text: '', response: { choices: [{ message: { tool_calls: [{ id, type: 'function',
    function: { name: QIG_FUNCTION_TOOL_NAME, arguments: JSON.stringify(args) } }] } }] } });
const QIG = { provider: 'together', togetherKey: 'tool-image-secret', togetherModel: 'image-model', seed: 7, style: 'none',
    appendQuality: false, useSTStyle: false, batchCount: 1, prompt: '{{char}} in the current scene' };

test('the shared tool helpers read prompts defensively and answer the model in plain words', () => {
    assert.equal(QIG_FUNCTION_TOOL_NAME, 'generate_image');
    assert.deepEqual(QIG_FUNCTION_TOOL_PARAMETERS.required, ['prompt']);
    assert.equal(isQigFunctionToolEnabled({ functionTool: true }), true);
    for (const settings of [undefined, null, {}, { functionTool: 'true' }, { functionTool: false }]) {
        assert.equal(isQigFunctionToolEnabled(settings), false);
    }
    assert.equal(readQigFunctionToolPrompt({ prompt: '  a cat\n on a   roof ' }), 'a cat on a roof');
    assert.equal(readQigFunctionToolPrompt('{"prompt":"rainy window"}'), 'rainy window');
    assert.equal(readQigFunctionToolPrompt('a lighthouse at dusk'), 'a lighthouse at dusk');
    assert.equal(readQigFunctionToolPrompt({ prompt: 'x'.repeat(5000) }).length, 2000);
    for (const args of [{}, { prompt: '   ' }, '', '{"prompt":""}', null]) {
        assert.throws(() => readQigFunctionToolPrompt(args), /needs a prompt/);
    }
    assert.match(qigFunctionToolResult({ prompt: 'a cat', count: 1 }), /picture is now shown.*Image prompt used: a cat/s);
    assert.match(qigFunctionToolResult({ prompt: 'a cat', count: 2 }), /^2 pictures/);
    assert.match(qigFunctionToolFailure('Provider said no'), /could not be generated \(Provider said no\)/);
    assert.equal(qigFunctionToolResultText({ status: 'cancelled' }), QIG_FUNCTION_TOOL_CANCELLED);
    assert.match(qigFunctionToolResultText({ status: 'success', prompt: 'p', images: [{ url: '/user/images/a.png' }] }), /picture is now shown/);
    assert.match(qigFunctionToolResultText({ status: 'failed', message: 'quota' }), /\(quota\)/);
    assert.match(qigFunctionToolResultText(undefined), /could not be generated/);
});

test('generate_image is a valid native function definition', () => {
    assert.deepEqual(IMAGE_TOOL_NAMES, ['generate_image']);
    const definitions = nativeToolDefinitions(IMAGE_TOOL_NAMES);
    assert.equal(definitions[0].function.name, 'generate_image');
    assert.equal(validFunctionTools(definitions), true);
    definitions[0].function.parameters.required.push('mutated');
    assert.deepEqual(nativeToolDefinitions(IMAGE_TOOL_NAMES)[0].function.parameters.required, ['prompt']);
});

test('tool images become prompt-aware media on the final reply without duplicates', () => {
    const answer = { tool: 'generate_image', callId: 'c', result: { status: 'success', prompt: 'a cat', chatImageInput: 'caption',
        images: [{ url: '/user/images/a.png', seed: 1 }, { url: 'https://elsewhere.example/b.png' }] } };
    const images = qigToolResultImages(answer);
    assert.deepEqual(images, [{ url: '/user/images/a.png', title: 'a cat', mode: 'caption' }]);
    assert.deepEqual(qigToolResultImages({ result: { status: 'failed', message: 'no' } }), []);
    const output = attachQigToolImages({ message: { mes: 'Here.', extra: { media: [{ url: '/user/images/old.png', type: 'image' }] } } },
        [...images, ...images]);
    const extra = output.message.extra;
    assert.equal(extra.media.length, 2);
    assert.equal(extra.media[1].url, '/user/images/a.png');
    assert.equal(extra.media[1].source, 'generated');
    assert.equal(extra.media[1].neconyan_prompt.mode, 'caption');
    assert.equal(extra.media[1].neconyan_prompt.attachment_hash, roleplayHash(['image', '/user/images/a.png']));
    assert.equal(extra.inline_image, true);
    const swipe = attachQigToolImages({ text: 'Swipe.', extra: {} }, images);
    assert.equal(swipe.extra.media_display, 'gallery');
    assert.equal(swipe.extra.media_index, 0);
});

function roleplayPrepared(t, { qig = {}, disabled = false, functionCalling = true } = {}) {
    const f = fixture(t);
    const dirs = f.scope.directories;
    f.records[1].extra = {};
    fs.writeFileSync(f.filename, f.records.map(record => JSON.stringify(record)).join('\n'));
    Object.assign(dirs, { worlds: path.join(dirs.root, 'worlds'), inChatAgents: path.join(dirs.root, 'InChatAgents'),
        userImages: path.join(dirs.root, 'user/images') });
    for (const directory of [dirs.worlds, dirs.inChatAgents, dirs.userImages]) fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(path.join(dirs.root, 'settings.json'), JSON.stringify({ world_info_settings: { world_info: { globalSelect: [] } },
        oai_settings: { chat_completion_source: 'custom', custom_url: 'http://127.0.0.1:18000/v1', function_calling: functionCalling },
        extension_settings: { ...(disabled ? { disabledExtensions: ['quick-image-gen'] } : {}),
            connectionManager: { profiles: [{ id: 'main', api: 'custom', model: 'fixture', 'api-url': 'http://127.0.0.1:18000/v1' }] },
            'quick-image-gen': { ...QIG, ...qig } } }));
    const account = { accountId: f.scope.accountId, dataEpoch: f.scope.dataEpoch };
    const source = f.source();
    const snapshot = captureRoleplayWorldInfo(f.scope, account, source, { avatar: 'Nova.png', maxContext: 4000, serverPrompt: true });
    return { f, dirs, account, source, snapshot };
}

const promptBackend = functionCalling => () => ({ backend: 'chat', active: { prompts: [{ identifier: 'main', role: 'system', content: 'Hi' },
    { identifier: 'chatHistory', marker: true, system_prompt: true }], prompt_order: [{ character_id: 100001,
    order: [{ identifier: 'main', enabled: true }, { identifier: 'chatHistory', enabled: true }] }], function_calling: functionCalling },
profile: { model: 'fixture' }, source: 'custom' });

test('server Roleplay offers generate_image only when the Quick Image Gen setting is on and the extension is enabled', t => {
    assert.equal(roleplayPrepared(t).snapshot.tools, undefined);
    assert.equal(roleplayPrepared(t, { qig: { functionTool: true }, disabled: true }).snapshot.tools, undefined);
    const { snapshot } = roleplayPrepared(t, { qig: { functionTool: true } });
    assert.deepEqual(snapshot.tools.image, { avatar: 'Nova.png' });
    assert.deepEqual(snapshot.tools.definitions.map(tool => tool.function.name), ['generate_image']);
    assert.equal(validFunctionTools(snapshot.tools.definitions), true);
});

function admitReply(prepared, operationKey) {
    const request = { binding: { kind: 'profile', ...captureChatProfile(prepared.dirs, 'main') }, worldInfo: prepared.snapshot,
        serverPrompt: true, characterName: 'Nova', maxTokens: 32, messages: [] };
    const { jobId } = admitRoleplayJob(prepared.f.scope, prepared.snapshot.account, { operationKey, effect: 'append',
        source: prepared.source, request });
    releaseJob(prepared.dirs, jobId);
    return () => ({ owner: prepared.f.scope.owner, directories: prepared.dirs, job: getJob(prepared.dirs, jobId),
        signal: new AbortController().signal });
}

test('a connection without function calling still replies on the server, just without the picture tool', async t => {
    const prepared = roleplayPrepared(t, { qig: { functionTool: true }, functionCalling: false });
    const context = admitReply(prepared, 'image-tool-unsupported');
    let offered;
    await runRoleplayReplyJob(context(), { contextLimit: () => 8192, promptBackend: promptBackend(false),
        generate: async options => { offered = options.functionTools; options.beforeDispatch(); return { text: 'Plain reply.' }; } });
    assert.deepEqual(offered ?? [], []);
    assert.equal(fs.readFileSync(prepared.f.filename, 'utf8').trim().split('\n').map(line => JSON.parse(line)).at(-1).mes, 'Plain reply.');
});

let stagedCount = 0;
async function stagedImageCall(t, { qig = {}, args = { prompt: 'Nova waving from a rooftop garden' } } = {}) {
    const prepared = roleplayPrepared(t, { qig: { functionTool: true, ...qig } });
    const context = admitReply(prepared, `image-tool-${++stagedCount}`);
    const mainStep = roleplayHash(['image-tool-main', context().job.id]);
    await assert.rejects(runRoleplayReplyJob(context(), { contextLimit: () => 8192, promptBackend: promptBackend(true),
        generate: async options => {
            assert.deepEqual(options.functionTools.map(tool => tool.function.name), ['generate_image']);
            options.onProviderStep(`provider:${mainStep}`);
            return providerStep(options.jobContext, mainStep, async () => { options.beforeDispatch(); return toolCall(args); });
        } }), { code: 'ROLEPLAY_TOOLS_PENDING' });
    assert.equal(stageBoundModelToolCalls(context()).calls[0].name, 'generate_image');
    const admitted = admitBoundModelToolCall(context(), 0);
    assert.equal(admitted.created, true);
    assert.equal(getJob(prepared.dirs, admitted.childJobId).type, 'media.image-tool');
    releaseBoundModelToolCall(context(), 0);
    const child = () => ({ owner: prepared.f.scope.owner, directories: prepared.dirs, job: getJob(prepared.dirs, admitted.childJobId),
        signal: new AbortController().signal });
    return { ...prepared, context, child };
}

test('a server Roleplay generate_image call renders through Quick Image Gen and returns a durable picture', async t => {
    const f = await stagedImageCall(t);
    const before = fs.readFileSync(f.f.filename);
    const bodies = [];
    const fetchImpl = async (_url, init) => { bodies.push(JSON.parse(init.body)); return image(); };
    const done = await runQuickImageToolJob(f.child(), { fetchImpl });
    assert.equal(done.result.tool, 'generate_image');
    assert.equal(done.result.callId, 'call-1');
    assert.equal(done.result.result.status, 'success');
    assert.match(done.result.result.prompt, /Nova waving from a rooftop garden/);
    assert.equal(done.result.result.images.length, 1);
    const url = done.result.result.images[0].url;
    assert.ok(url.startsWith('/user/images/qig-'));
    assert.deepEqual(fs.readFileSync(path.join(f.dirs.root, url)), png);
    assert.equal(bodies.length, 1);
    assert.match(bodies[0].prompt, /rooftop garden/);
    // The picture is a media file, not a chat edit: the reply's source stays as it was.
    assert.deepEqual(fs.readFileSync(f.f.filename), before);
    assert.deepEqual(await runQuickImageToolJob(f.child(), { fetchImpl: () => assert.fail('a finished picture is paid for once') }), done);
    updateJob(f.dirs, f.child().job.id, { state: 'completed', result: done });
    const read = readBoundModelToolResult(f.context(), 0);
    assert.equal(read.completed, true);
    assert.deepEqual(qigToolResultImages(read.result).map(entry => entry.url), [url]);
    assert.match(qigFunctionToolResultText(read.result.result), /picture is now shown/);
    assert.equal(JSON.stringify(read.result).includes('tool-image-secret'), false);
});

test('a provider failure finishes the tool child with a reason the model can read', async t => {
    const f = await stagedImageCall(t);
    const done = await runQuickImageToolJob(f.child(), { fetchImpl: async () => new Response('quota exceeded', { status: 429 }) });
    assert.equal(done.result.result.status, 'failed');
    assert.ok(done.result.result.message.length > 0);
    assert.match(qigFunctionToolResultText(done.result.result), /could not be generated/);
    assert.deepEqual(fs.readdirSync(f.dirs.userImages).filter(name => name.startsWith('qig-')), []);
});

test('an empty tool prompt is answered as a failure instead of stopping the reply', async t => {
    const f = await stagedImageCall(t, { args: { prompt: '   ' } });
    const done = await runQuickImageToolJob(f.child(), { fetchImpl: () => assert.fail('an empty prompt never reaches the provider') });
    assert.equal(done.result.result.status, 'failed');
    assert.match(done.result.result.message, /needs a prompt/);
});

test('Review before generating cannot hold up a server tool call, which renders the model prompt directly', async t => {
    const f = await stagedImageCall(t, { qig: { reviewBeforeGenerate: true, confirmBeforeGenerate: true } });
    const done = await runQuickImageToolJob(f.child(), { fetchImpl: async () => image() });
    assert.equal(done.result.result.status, 'success');
});

let conversationCount = 0;
async function conversationPrepared(t, { functionTool = true, imageGen = false, cooldown = 0 } = {}) {
    const f = fixture(t);
    t.after(cancelAutoSaves);
    const directories = f.scope.directories;
    directories.userImages = path.join(directories.root, 'user/images');
    fs.mkdirSync(directories.userImages, { recursive: true });
    const thread = 'Nova.png';
    const branch = { id: 'main', name: 'Main', createdAt: 1, updatedAt: 1,
        messages: [{ id: 'message-1', role: 'user', name: 'User', mes: 'Show me the garden?', timestamp: 1 }] };
    const settings = { _version: 0, name1: 'User', power_user: {},
        oai_settings: { chat_completion_source: 'custom', custom_url: 'http://127.0.0.1:5000/v1' },
        extension_settings: { connectionManager: { profiles: [{ id: 'main', api: 'custom', model: 'fixture', 'api-url': 'http://127.0.0.1:5000/v1' }] },
            'quick-image-gen': { ...QIG, functionTool },
            neconyan_conversation: { version: 1, settings: { connection_profile: 'main', image_gen_enabled: imageGen, image_gen_cooldown: cooldown },
                groups: [], reminders: [], characters: { [thread]: { settings: {}, activeBranchId: 'main', branches: { main: branch } } } } } };
    const filename = path.join(directories.root, 'settings.json');
    fs.writeFileSync(filename, JSON.stringify(settings));
    const request = { user: { directories, profile: { handle: f.scope.owner } } };
    const target = captureConversationTarget(request, { avatar: 'Nova.png', groupId: '', personaId: '', branchId: 'main' });
    const current = readConversationTarget(request, target);
    const binding = { kind: 'profile', ...captureChatProfile(directories, 'main') };
    const snapshot = await buildConversationParticipantSnapshot(request, current, target, { avatar: 'Nova.png' },
        { binding, directive: '', timeZone: 'UTC' });
    const { job } = acceptJob(directories, { owner: f.scope.owner, type: 'conversation.reply',
        submissionKey: `image-tool-${++conversationCount}`, intent: { target } });
    writeArtifact(directories, job.id, 'request', snapshot);
    return { ...f, directories, filename, thread, snapshot, job,
        messages: () => readConversationTarget({ user: { directories } }, target).branch.messages,
        context: () => ({ owner: f.scope.owner, directories, job: getJob(directories, job.id), signal: new AbortController().signal }) };
}

test('Conversation snapshots carry the image tool only when the Quick Image Gen setting is on', async t => {
    const on = await conversationPrepared(t);
    assert.equal(on.snapshot.imageTool, true);
    assert.ok(on.snapshot.quickImageGenAccount);
    const off = await conversationPrepared(t, { functionTool: false });
    assert.equal(off.snapshot.imageTool, undefined);
});

test('the Conversation tool loop renders the first picture, answers the model and returns its final words', async t => {
    const f = await conversationPrepared(t);
    const seen = [];
    const rendered = [];
    const replies = [toolCall({ prompt: 'the garden at dawn' }), { text: 'Here it is, all dewy!' }];
    const generate = async options => { seen.push(options); return replies.shift(); };
    const result = await generateConversationImageToolReply(f.context(), f.snapshot, { messages: [{ role: 'user', content: 'Hi' }] }, {
        generate, toolsFor: (_context, _binding, tools) => tools,
        renderImage: async (prompt, index) => { rendered.push([prompt, index]); return { url: '/user/images/x.png', prompt: `styled ${prompt}` }; },
    });
    assert.deepEqual(rendered, [['the garden at dawn', 0]]);
    assert.equal(result.response.text, 'Here it is, all dewy!');
    assert.deepEqual(result.images, [{ url: '/user/images/x.png', prompt: 'styled the garden at dawn', index: 0 }]);
    assert.deepEqual(seen[0].functionTools.map(tool => tool.function.name), ['generate_image']);
    assert.equal(seen[0].generationType, 'normal');
    const history = seen[1].messages.slice(-2);
    assert.equal(history[0].tool_calls[0].function.name, 'generate_image');
    assert.equal(history[1].role, 'tool');
    assert.match(history[1].content, /picture is now shown/);
    // Replays reuse the saved render instead of paying again.
    const again = [toolCall({ prompt: 'the garden at dawn' }), { text: 'Here it is, all dewy!' }];
    const replay = await generateConversationImageToolReply(f.context(), f.snapshot, { messages: [] }, {
        generate: async () => again.shift(), toolsFor: (_context, _binding, tools) => tools,
        renderImage: () => assert.fail('a saved render is reused'),
    });
    assert.deepEqual(replay.images, result.images);
});

test('the Conversation tool loop answers failures and skips tools on connections without function calling', async t => {
    const f = await conversationPrepared(t);
    const replies = [toolCall({ prompt: 'a storm' }), { text: 'Never mind the picture.' }];
    const seen = [];
    const failed = await generateConversationImageToolReply(f.context(), f.snapshot, { messages: [] }, {
        generate: async options => { seen.push(options); return replies.shift(); }, toolsFor: (_context, _binding, tools) => tools,
        renderImage: async () => ({ failure: 'quota exceeded' }),
    });
    assert.deepEqual(failed.images, []);
    assert.match(seen[1].messages.at(-1).content, /could not be generated \(quota exceeded\)/);
    let plain;
    const unsupported = await generateConversationImageToolReply(f.context(), f.snapshot, { messages: [], stepNamespace: 'x' }, {
        generate: async options => { plain = options; return { text: 'Just words.' }; }, toolsFor: () => [],
        renderImage: () => assert.fail('no tools, no pictures'),
    });
    assert.equal(unsupported.response.text, 'Just words.');
    assert.equal(plain.functionTools, undefined);
});

test('a Conversation reply job posts the tool picture after its words, ignoring the chatroom image switch and cooldown', async t => {
    const f = await conversationPrepared(t, { imageGen: false, cooldown: 60 });
    const { registerConversationReplyJob } = await import('../src/generation/conversation-jobs.js');
    const { testExports: { runJob }, setDirectoriesResolver } = await import('../src/jobs/runner.js');
    let paid = 0;
    const replies = [toolCall({ prompt: 'the garden at dawn' }), { text: 'Here it is, all dewy!' }];
    registerConversationReplyJob({
        generate: async () => replies.shift() ?? assert.fail('the reply is generated once'),
        imageToolsFor: (_context, _binding, tools) => tools,
        generateImage: createConversationImageGenerator({ fetchImpl: async () => { paid++; return image(); } }),
        narrate: async () => null,
    });
    setDirectoriesResolver(() => f.directories);
    for (let replay = 0; replay < 2; replay++) {
        updateJob(f.directories, f.job.id, { state: 'queued' });
        await runJob(getJob(f.directories, f.job.id));
    }
    const messages = f.messages();
    assert.equal(paid, 1);
    assert.equal(messages.length, 3);
    assert.equal(messages[1].mes, 'Here it is, all dewy!');
    assert.equal(messages[2].extra.conversation_mode_image, true);
    assert.ok(messages[2].extra.image_url.startsWith('/user/images/'));
    assert.match(messages[2].extra.image_prompt, /garden at dawn/);
    assert.deepEqual(readArtifact(f.directories, f.job.id, 'reply:images').map(entry => entry.url), [messages[2].extra.image_url]);
});

/* eslint playwright/expect-expect: off -- Node assertions exercise 'Let AI choose' on the server. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { once } from 'node:events';
import test, { after } from 'node:test';
import express from 'express';
import { fixture } from './roleplay-transactions-fixture.js';

const { router } = await import('../src/endpoints/worldinfo.js');
const { chooseNaturalLoreForJob, isValidNaturalChooserRequest, NATURAL_CHOICE_ARTIFACT, requestNaturalChoice, resolveNaturalModel, updateNaturalDecisionKey } = await import('../src/generation/world-info-natural.js');
const { buildNaturalChooserRequest } = await import('../public/scripts/world-info-natural-chooser.js');
const { JEV_DECISION_PRESETS } = await import('../public/scripts/mewmory/jev-presets.js');
const { collectNaturalPool, normalizeNaturalSettings, NATURAL_REPLY_EXTRA_KEY } = await import('../public/scripts/world-info-natural.js');
const { captureRoleplayWorldInfo } = await import('../src/generation/world-info.js');
const { captureRoleplaySource, readRoleplayChat } = await import('../src/generation/roleplay-source.js');
const { admitRoleplayJob } = await import('../src/roleplay-jobs.js');
const { getJob, releaseJob } = await import('../src/jobs/store.js');
const { readArtifact, writeArtifact } = await import('../src/jobs/artifacts.js');
const { runRoleplayReplyJob } = await import('../src/generation/roleplay-execution.js');
const { readSecret, SECRET_KEYS, writeSecret } = await import('../src/endpoints/secrets.js');
const { cancelAutoSaves } = await import('../src/endpoints/settings.js');

const defaultChatPreset = JSON.parse(fs.readFileSync(new URL('./fixtures/openai-default-preset.json', import.meta.url), 'utf8'));
const closers = [];
after(async () => {
    cancelAutoSaves();
    for (const close of closers) await close();
});

/** A tiny OpenAI-compatible provider: chat completions and a System One decision route. */
async function provider(handler) {
    const calls = [];
    const server = http.createServer(async (request, response) => {
        let body = '';
        for await (const chunk of request) body += chunk;
        const call = { url: request.url, body: body ? JSON.parse(body) : null };
        calls.push(call);
        const { status = 200, data, delayMs = 0 } = await handler(call);
        if (delayMs) await new Promise(resolve => setTimeout(resolve, delayMs));
        if (response.destroyed) return;
        response.writeHead(status, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify(data));
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const close = () => new Promise(resolve => { server.closeAllConnections?.(); server.close(() => resolve()); });
    closers.push(close);
    return { url: `http://127.0.0.1:${server.address().port}/v1`, calls };
}

const chatReply = content => ({ data: { id: 'x', object: 'chat.completion', choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content } }] } });

function account(t, settings) {
    const f = fixture(t);
    fs.writeFileSync(path.join(f.scope.directories.root, 'settings.json'), JSON.stringify(settings));
    return f;
}

function chooserRequest(settings) {
    const entries = [
        { world: 'Sumeru', uid: 1, comment: 'The Bazaar', key: ['bazaar'], content: 'Stalls and dancers.' },
        { world: 'Sumeru', uid: 2, comment: 'Akademiya', key: ['akademiya'], content: 'Scholars argue all day.' },
        { world: 'Sumeru', uid: 3, comment: 'Desert', key: ['desert'], content: 'Sand and ruins.' },
    ];
    return buildNaturalChooserRequest({ pool: collectNaturalPool(entries), scanChat: ['Kaveh: The bazaar is loud tonight.'], settings });
}

async function app(f) {
    const server = express();
    server.use(express.json({ limit: '2mb' }));
    server.use((request, _response, next) => {
        request.user = { profile: { handle: f.scope.owner }, directories: f.scope.directories };
        next();
    });
    server.use('/api/worldinfo', router);
    const listener = server.listen(0, '127.0.0.1');
    await once(listener, 'listening');
    closers.push(() => new Promise(resolve => { listener.closeAllConnections?.(); listener.close(() => resolve()); }));
    const base = `http://127.0.0.1:${listener.address().port}`;
    return async (body, route = 'natural-select') => {
        const response = await fetch(`${base}/api/worldinfo/${route}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
        return { status: response.status, data: await response.json() };
    };
}

const profileSettings = normalizeNaturalSettings({ mode: 'ai', maxEntries: 1, modelSource: 'profile', profileId: 'chooser' });

test('natural-select calls the chosen profile once with a bounded prompt and returns the chosen entry', async t => {
    const model = await provider(() => chatReply('["c1"]'));
    const f = account(t, { extension_settings: { connectionManager: { profiles: [
        { id: 'chooser', name: 'Chooser', api: 'custom', model: 'small-model', 'api-url': model.url },
    ] } } });
    const post = await app(f);
    const request = chooserRequest(profileSettings);
    const { status, data } = await post({ settings: profileSettings, request });
    assert.equal(status, 200);
    assert.deepEqual(data, { ok: true, keys: ['["Sumeru","1"]'] });
    assert.equal(model.calls.length, 1);
    const sent = model.calls[0].body;
    assert.equal(sent.model, 'small-model');
    assert.equal(sent.max_tokens, 128);
    assert.equal(sent.stream, false);
    const prompt = sent.messages.map(message => message.content).join('\n');
    assert.match(prompt, /\[c1\] The Bazaar/);
    assert.match(prompt, /JSON array of candidate IDs/);
    assert.equal(prompt.includes('["Sumeru"'), false, 'real identities stay on this side');
});

test('a malformed answer is refused once, never retried', async t => {
    const model = await provider(() => chatReply('I would pick the bazaar, c1.'));
    const f = account(t, { extension_settings: { connectionManager: { profiles: [
        { id: 'chooser', name: 'Chooser', api: 'custom', model: 'small-model', 'api-url': model.url },
    ] } } });
    const post = await app(f);
    assert.deepEqual((await post({ settings: profileSettings, request: chooserRequest(profileSettings) })).data,
        { ok: false, reason: 'invalid_reply', message: 'not_json' });
    const failing = await provider(() => ({ status: 500, data: { error: 'boom' } }));
    const g = account(t, { extension_settings: { connectionManager: { profiles: [
        { id: 'chooser', name: 'Chooser', api: 'custom', model: 'small-model', 'api-url': failing.url },
    ] } } });
    const postAgain = await app(g);
    assert.equal((await postAgain({ settings: profileSettings, request: chooserRequest(profileSettings) })).data.reason, 'request_failed');
    assert.equal(model.calls.length, 1);
    assert.equal(failing.calls.length, 1);
});

test('a slow model times out after the limit', async t => {
    const model = await provider(() => ({ ...chatReply('["c1"]'), delayMs: 2000 }));
    const f = account(t, { extension_settings: { connectionManager: { profiles: [
        { id: 'chooser', name: 'Chooser', api: 'custom', model: 'small-model', 'api-url': model.url },
    ] } } });
    const resolved = resolveNaturalModel(f.scope.directories, profileSettings);
    const started = Date.now();
    assert.deepEqual(await requestNaturalChoice(f.scope.directories, resolved, chooserRequest(profileSettings), { timeoutMs: 150 }), { ok: false, reason: 'timeout' });
    assert.ok(Date.now() - started < 1500);
    const controller = new AbortController();
    const cancelled = requestNaturalChoice(f.scope.directories, resolved, chooserRequest(profileSettings), { signal: controller.signal });
    setTimeout(() => controller.abort(), 50);
    assert.deepEqual(await cancelled, { ok: false, reason: 'cancelled' });
});

test('decision models score each candidate and the best one above the threshold wins', async t => {
    const model = await provider(call => {
        assert.match(call.url, /\/v1\/systemone$/);
        return { data: { answers: { q_0: 0.2, q_1: 0.81, q_2: 0.7 } } };
    });
    const f = account(t, { extension_settings: { connectionManager: { profiles: [
        { id: 'chooser', name: 'Decider', api: 'custom', model: 'typesafe/jev-1.14', 'api-url': model.url },
    ] } } });
    const post = await app(f);
    const { data } = await post({ settings: profileSettings, request: chooserRequest(profileSettings) });
    assert.deepEqual(data, { ok: true, keys: ['["Sumeru","2"]'] });
    assert.deepEqual(Object.keys(model.calls[0].body.questions), ['q_0', 'q_1', 'q_2']);
});

test('a Text Completion profile and the main Text Completion model are called on the server', async t => {
    const model = await provider(() => ({ data: { choices: [{ index: 0, text: '["c1"]' }] } }));
    const f = account(t, { extension_settings: { connectionManager: { profiles: [
        { id: 'text', name: 'Text chooser', api: 'ooba', mode: 'tc', model: 'text-model', 'api-url': model.url },
    ] } } });
    const post = await app(f);
    const text = normalizeNaturalSettings({ ...profileSettings, profileId: 'text' });
    assert.deepEqual((await post({ settings: text, request: chooserRequest(text) })).data, { ok: true, keys: ['["Sumeru","1"]'] });
    assert.equal(model.calls.length, 1);
    assert.equal(model.calls[0].body.api_type, 'ooba');
    assert.equal(model.calls[0].body.model, 'text-model');
    assert.equal(model.calls[0].body.max_tokens, 128);
    assert.equal(model.calls[0].body.max_new_tokens, 128);
    assert.match(model.calls[0].body.prompt, /\[c1\] The Bazaar/);

    const g = account(t, { main_api: 'textgenerationwebui',
        textgenerationwebui_settings: { type: 'ooba', api_server: model.url },
        active_generation: { api: 'textgenerationwebui', source: 'ooba', model: 'main-text-model' } });
    const postMain = await app(g);
    const main = normalizeNaturalSettings({ ...profileSettings, modelSource: 'main' });
    assert.deepEqual((await postMain({ settings: main, request: chooserRequest(main) })).data, { ok: true, keys: ['["Sumeru","1"]'] });
    assert.equal(model.calls.length, 2);
    assert.equal(model.calls[1].body.model, 'main-text-model');
    assert.equal(model.calls[1].body.prompt.includes('You pick background lore'), true);
});

test('the browser keeps connections the server cannot call, and missing choices are reported', async t => {
    const f = account(t, { main_api: 'koboldhorde', extension_settings: { connectionManager: { profiles: [
        { id: 'local', name: 'Local', api: 'webllm', model: 'local' },
    ] } } });
    const post = await app(f);
    const profile = normalizeNaturalSettings({ ...profileSettings, profileId: 'local' });
    assert.deepEqual((await post({ settings: profile, request: chooserRequest(profile) })).data, { useExistingConnection: true });
    const main = normalizeNaturalSettings({ ...profileSettings, modelSource: 'main' });
    assert.deepEqual((await post({ settings: main, request: chooserRequest(main) })).data, { useExistingConnection: true });
    const missing = normalizeNaturalSettings({ ...profileSettings, profileId: 'gone' });
    const answer = (await post({ settings: missing, request: chooserRequest(missing) })).data;
    assert.equal(answer.ok, false);
    assert.equal(answer.reason, 'unavailable');
    assert.match(answer.message, /no longer exists/);
    const preset = normalizeNaturalSettings({ ...profileSettings, modelSource: 'decision', decisionPreset: '' });
    assert.equal((await post({ settings: preset, request: chooserRequest(preset) })).data.reason, 'unavailable');
});

test('main Chat Completion sources outside the old simple set resolve for the server', async t => {
    const f = account(t, { main_api: 'openai',
        oai_settings: { chat_completion_source: 'openai_responses', reverse_proxy: 'https://proxy.example.test', proxy_password: 'secret' },
        active_generation: { api: 'openai', source: 'openai_responses', model: 'main-chat-model' } });
    const resolved = resolveNaturalModel(f.scope.directories, normalizeNaturalSettings({ ...profileSettings, modelSource: 'main' }));
    assert.equal(resolved.protocol, 'chat');
    assert.equal(resolved.payload.chat_completion_source, 'openai_responses');
    assert.equal(resolved.payload.reverse_proxy, 'https://proxy.example.test');
    assert.equal(resolved.payload.proxy_password, 'secret');
});

test('each decision preset can use a key saved in Natural activation, without touching the main connection key', async t => {
    const f = account(t, {});
    const { directories } = f.scope;
    const post = await app(f);
    const key = body => post(body, 'natural-key');
    const settings = decisionPreset => normalizeNaturalSettings({ ...profileSettings, modelSource: 'decision', decisionPreset });

    for (const [preset, host] of [['jev-latest', 'api.typesafe.ai'], ['jev-1.14', 'openrouter.ai'], ['nanogpt-jev-1.14', 'api.nano-gpt.com']]) {
        assert.deepEqual((await key({ preset })).data, { host, needed: true, source: '' });
        assert.throws(() => resolveNaturalModel(directories, settings(preset)), new RegExp(`Save an API key for ${host}`));
        const saved = await key({ preset, key: `  key-for-${host} ` });
        assert.deepEqual(saved.data, { host, needed: true, source: 'own' }, 'the key is never sent back');
        const model = resolveNaturalModel(directories, settings(preset));
        assert.equal(model.key, `key-for-${host}`);
        assert.equal(new URL(model.url).hostname, host);
    }
    assert.equal(readSecret(directories, SECRET_KEYS.OPENROUTER), '');

    writeSecret(directories, SECRET_KEYS.OPENROUTER, 'main-key');
    assert.equal(resolveNaturalModel(directories, settings('jev-1.14')).key, 'key-for-openrouter.ai');
    assert.equal((await key({ preset: 'jev-1.14', key: '' })).data.source, 'account');
    assert.equal(resolveNaturalModel(directories, settings('jev-1.14')).key, 'main-key');
    assert.equal(readSecret(directories, SECRET_KEYS.OPENROUTER), 'main-key');

    const local = JEV_DECISION_PRESETS.find(item => item.endpoint.startsWith('http://127.0.0.1'));
    assert.equal(updateNaturalDecisionKey(directories, local.id).needed, false);
    assert.equal(resolveNaturalModel(directories, settings(local.id)).key, '');
    assert.equal((await key({ preset: 'nope', key: 'x' })).status, 400);
    for (const bad of [5, null, 'a\nb', 'x'.repeat(5000)]) assert.equal((await key({ preset: 'jev-latest', key: bad })).status, 400);
    assert.equal((await key({ preset: 'jev-latest' })).data.source, 'own');
});

test('requests that break the bounds are refused before anything is paid for', async t => {
    const model = await provider(() => chatReply('[]'));
    const f = account(t, { extension_settings: { connectionManager: { profiles: [
        { id: 'chooser', name: 'Chooser', api: 'custom', model: 'small-model', 'api-url': model.url },
    ] } } });
    const post = await app(f);
    const valid = chooserRequest(profileSettings);
    assert.equal(isValidNaturalChooserRequest(valid), true);
    const broken = [
        { ...valid, extra: 1 },
        { ...valid, messages: Array(7).fill('x') },
        { ...valid, messages: ['x'.repeat(6000)] },
        { ...valid, candidates: [] },
        { ...valid, candidates: valid.candidates.map((item, index) => index ? item : { ...item, id: 'c9' }) },
        { ...valid, candidates: valid.candidates.map(item => ({ ...item, preview: 'y'.repeat(500) })) },
        { ...valid, maxEntries: 4 },
        { ...valid, fingerprint: 'nope' },
    ];
    for (const request of broken) {
        assert.equal(isValidNaturalChooserRequest(request), false);
        assert.equal((await post({ settings: profileSettings, request })).status, 400);
    }
    assert.equal(model.calls.length, 0);
});

const TOWN = {
    1: { uid: 1, comment: 'Harbour', key: ['harbour'], content: 'Harbour lore.' },
    2: { uid: 2, comment: 'Bazaar', key: ['Original'], content: 'Bazaar lore.' },
    3: { uid: 3, comment: 'Secret', key: [], content: 'Secret lore.' },
};

function replyWorld(t, naturalSettings, extra = {}) {
    const f = fixture(t);
    f.records[1].extra = {};
    fs.writeFileSync(f.filename, f.records.map(record => JSON.stringify(record)).join('\n'));
    f.scope.directories.worlds = path.join(f.scope.directories.root, 'worlds');
    fs.mkdirSync(f.scope.directories.worlds);
    fs.writeFileSync(path.join(f.scope.directories.worlds, 'Town.json'), JSON.stringify({ entries: TOWN }));
    fs.writeFileSync(path.join(f.scope.directories.root, 'settings.json'), JSON.stringify({
        world_info_settings: { world_info: { globalSelect: ['Town'], cardEntryExclusions: { version: 1,
            cards: [{ avatar: 'Nova.png', entries: [{ book: 'Town', uid: '3', title: 'Secret' }] }] } },
        world_info_budget: 100, world_info_natural: naturalSettings },
        ...extra,
    }));
    const account = { accountId: f.scope.accountId, dataEpoch: f.scope.dataEpoch };
    const source = captureRoleplaySource(f.scope, { locator: f.locator });
    const worldInfo = captureRoleplayWorldInfo(f.scope, account, source, { avatar: 'Nova.png', maxContext: 2000 });
    const { jobId } = admitRoleplayJob(f.scope, account, { operationKey: `natural-${Math.random()}`, effect: 'append', source,
        request: { binding: { profileId: 'saved', fingerprint: 'bound' }, serverPrompt: true, messages: [], maxTokens: 20, characterName: 'Nova', worldInfo } });
    releaseJob(f.scope.directories, jobId);
    const context = () => ({ job: getJob(f.scope.directories, jobId), directories: f.scope.directories, owner: f.scope.owner, signal: new AbortController().signal });
    const prompts = [];
    const run = (worldInfoHooks = {}) => runRoleplayReplyJob(context(), {
        contextLimit: () => 4096, promptBackend: () => ({ backend: 'chat', preset: defaultChatPreset }), worldInfoHooks,
        generate: async ({ messages, beforeDispatch }) => {
            beforeDispatch();
            prompts.push(messages.map(message => message.content).join('\n'));
            return { text: 'Bound answer' };
        },
    });
    return { f, jobId, context, run, prompts, worldInfo };
}

const aiReplace = normalizeNaturalSettings({ mode: 'ai', keywordMode: 'replace', maxEntries: 1, modelSource: 'profile', profileId: 'chooser' });

test('a server reply recovered after its choice reuses the recorded choice and never calls again', async t => {
    const world = replyWorld(t, aiReplace);
    let calls = 0;
    let offered = [];
    const naturalChoice = {
        resolve: () => ({ protocol: 'chat', model: 'fake' }),
        choose: async (_directories, _model, request) => {
            calls++;
            offered = request.candidates.map(item => item.title);
            return { ok: true, keys: ['["Town","1"]'] };
        },
    };
    let crash = true;
    const onScan = async () => {
        if (crash) {
            crash = false;
            throw new Error('server stopped');
        }
    };
    await assert.rejects(world.run({ naturalChoice, onScan }), /server stopped/);
    assert.equal(calls, 1);
    assert.deepEqual(offered.sort(), ['Bazaar', 'Harbour'], 'the card-excluded entry is never offered');
    const recorded = readArtifact(world.f.scope.directories, world.jobId, NATURAL_CHOICE_ARTIFACT);
    assert.equal(recorded.status, 'chosen');
    assert.deepEqual(recorded.keys, ['["Town","1"]']);

    await world.run({ naturalChoice, onScan });
    assert.equal(calls, 1, 'the recovered job reuses the saved choice');
    const prompt = world.prompts.at(-1);
    assert.match(prompt, /Harbour lore\./);
    assert.equal(prompt.includes('Bazaar lore.'), false, 'replaced keywords stay replaced after a successful choice');
    assert.equal(prompt.includes('Secret lore.'), false);
    const reply = readRoleplayChat(world.f.scope, world.f.locator).records.at(-1);
    assert.equal(reply.mes, 'Bound answer');
    assert.deepEqual(reply.extra[NATURAL_REPLY_EXTRA_KEY], { version: 1, entries: [['Town', '1']],
        choice: { fingerprint: recorded.fingerprint, keys: ['["Town","1"]'] } });
});

test('a failed or unknown choice lets the server reply go ahead with its keywords, without a second call', async t => {
    const world = replyWorld(t, aiReplace);
    let calls = 0;
    const naturalChoice = { resolve: () => ({ protocol: 'chat', model: 'fake' }), choose: async () => { calls++; return { ok: false, reason: 'timeout' }; } };
    await world.run({ naturalChoice });
    assert.equal(calls, 1);
    const prompt = world.prompts.at(-1);
    assert.match(prompt, /Bazaar lore\./, 'the replaced keyword entry is restored for this reply');
    assert.equal(prompt.includes('Harbour lore.'), false);
    const reply = readRoleplayChat(world.f.scope, world.f.locator).records.at(-1);
    assert.deepEqual(reply.extra[NATURAL_REPLY_EXTRA_KEY], { version: 1, entries: [] });
    assert.equal(readArtifact(world.f.scope.directories, world.jobId, 'roleplay-world-info').natural.failure, 'timeout');

    // A call that was sent but never recorded counts as unknown, and is never sent again.
    const pending = replyWorld(t, aiReplace);
    const request = chooserRequest(aiReplace);
    const ctx = pending.context();
    writeArtifact(ctx.directories, pending.jobId, NATURAL_CHOICE_ARTIFACT, { version: 1, fingerprint: request.fingerprint, status: 'pending' });
    let pendingCalls = 0;
    const fake = { resolve: () => ({ protocol: 'chat' }), choose: async () => { pendingCalls++; return { ok: true, keys: [] }; } };
    assert.deepEqual(await chooseNaturalLoreForJob(ctx, aiReplace, request, fake), { ok: false, reason: 'unknown_outcome' });
    assert.equal(readArtifact(ctx.directories, pending.jobId, NATURAL_CHOICE_ARTIFACT).status, 'failed');
    assert.deepEqual(await chooseNaturalLoreForJob(ctx, aiReplace, request, fake), { ok: false, reason: 'unknown_outcome' });
    assert.deepEqual(await chooseNaturalLoreForJob(ctx, aiReplace, { ...request, fingerprint: '00000000000000' }, fake), { ok: false, reason: 'unknown_outcome' });
    assert.equal(pendingCalls, 0);

    // A connection the server cannot call is a failure, recorded so a recovery does not try again.
    const unavailable = replyWorld(t, aiReplace);
    const uctx = unavailable.context();
    assert.deepEqual(await chooseNaturalLoreForJob(uctx, aiReplace, request, { resolve: () => ({ useExistingConnection: true }), choose: fake.choose }),
        { ok: false, reason: 'unavailable' });
    assert.equal(readArtifact(uctx.directories, unavailable.jobId, NATURAL_CHOICE_ARTIFACT).reason, 'unavailable');
    assert.equal(pendingCalls, 0);
});

test('a server reply lets a Text Completion profile or the main Text Completion model pick lore', async t => {
    const model = await provider(() => ({ data: { choices: [{ index: 0, text: '["c1"]' }] } }));
    const profileWorld = replyWorld(t, aiReplace, { extension_settings: { connectionManager: { profiles: [
        { id: 'chooser', name: 'Text chooser', api: 'ooba', mode: 'tc', model: 'text-model', 'api-url': model.url },
    ] } } });
    await profileWorld.run();
    assert.equal(model.calls.length, 1);
    assert.equal(model.calls[0].body.model, 'text-model');
    assert.equal(model.calls[0].body.api_type, 'ooba');
    assert.match(profileWorld.prompts.at(-1), /Harbour lore\./);
    assert.equal(profileWorld.prompts.at(-1).includes('Bazaar lore.'), false);
    const profileReply = readRoleplayChat(profileWorld.f.scope, profileWorld.f.locator).records.at(-1);
    assert.deepEqual(profileReply.extra[NATURAL_REPLY_EXTRA_KEY].entries, [['Town', '1']]);

    const mainWorld = replyWorld(t, { ...aiReplace, modelSource: 'main' }, {
        main_api: 'textgenerationwebui',
        textgenerationwebui_settings: { type: 'ooba', api_server: model.url },
        active_generation: { api: 'textgenerationwebui', source: 'ooba', model: 'main-text-model' },
    });
    await mainWorld.run();
    assert.equal(model.calls.length, 2);
    assert.equal(model.calls[1].body.model, 'main-text-model');
    assert.match(mainWorld.prompts.at(-1), /Harbour lore\./);
    const mainReply = readRoleplayChat(mainWorld.f.scope, mainWorld.f.locator).records.at(-1);
    assert.deepEqual(mainReply.extra[NATURAL_REPLY_EXTRA_KEY].entries, [['Town', '1']]);
});

test('a server reply lets the main Kobold connection pick lore', async t => {
    const model = await provider(() => ({ data: { results: [{ text: '["c1"]' }] } }));
    const world = replyWorld(t, { ...aiReplace, modelSource: 'main' }, {
        main_api: 'kobold', max_context: 2048,
        active_generation: { api: 'kobold', model: 'kobold-model' },
        kai_settings: { api_server: model.url, preset_settings: 'gui' },
    });
    await world.run();
    assert.equal(model.calls.length, 1);
    assert.match(model.calls[0].url, /\/v1\/generate$/);
    assert.match(world.prompts.at(-1), /Harbour lore\./);
    const reply = readRoleplayChat(world.f.scope, world.f.locator).records.at(-1);
    assert.deepEqual(reply.extra[NATURAL_REPLY_EXTRA_KEY].entries, [['Town', '1']]);
});

test('a server swipe reuses the recorded choice only while its inputs match', async t => {
    const world = replyWorld(t, aiReplace);
    const naturalChoice = { resolve: () => ({ protocol: 'chat' }), choose: async () => ({ ok: true, keys: ['["Town","1"]'] }) };
    await world.run({ naturalChoice });
    const choice = readRoleplayChat(world.f.scope, world.f.locator).records.at(-1).extra[NATURAL_REPLY_EXTRA_KEY].choice;
    const account = { accountId: world.f.scope.accountId, dataEpoch: world.f.scope.dataEpoch };
    const swipe = captureRoleplayWorldInfo(world.f.scope, account, captureRoleplaySource(world.f.scope, { locator: world.f.locator }),
        { avatar: 'Nova.png', maxContext: 2000, trigger: 'swipe' });
    assert.deepEqual(swipe.worldInfoPolicy.natural.reuseChoice, choice);
    assert.equal(swipe.worldInfoPolicy.natural.reuseKeys, null);
});

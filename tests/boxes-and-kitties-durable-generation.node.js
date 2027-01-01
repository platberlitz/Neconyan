// Long Boxes & Kitties commands are accepted once as a durable ticket in the
// host job store. A tab that was frozen, closed or reloaded asks the ticket
// what happened instead of sending the request again.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';

import { router } from '../src/endpoints/boxes-and-kitties.js';
import { beforeAccountImport, rememberDirectories, testing } from '../src/boxes-and-kitties/service.js';
import { stopGeneration } from '../src/boxes-and-kitties/generation-jobs.js';
import { getJob, listJobs } from '../src/jobs/store.js';
import { featureRoot, campaignDir } from '../src/boxes-and-kitties/store/paths.js';
import { eventsPath } from '../src/boxes-and-kitties/store/state.js';
import { readLog } from '../src/boxes-and-kitties/store/events.js';
import { liveChoiceText } from './boxes-and-kitties-live-choices-mock.js';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64');
const PROSE = ' Thistle crowns rattle along the hedge-wall while Sir Hesketh Marr watches the court beside you. The steward lowers his lantern and every eye in the garden settles on what you do next.';
const BEGIN = {
    scenarioId: 'crown-of-thistles',
    tier: 'alley-cat',
    length: 'short',
    character: { name: 'Pip', archetype: 'scout' },
    accept: true,
};

function deferred() {
    let resolve;
    const promise = new Promise(done => { resolve = done; });
    return { promise, resolve };
}

// A connection that holds every story call while a gate is set, so a test can
// stop, reload or replay in the middle of one.
function connection() {
    const state = { calls: [], gate: null, started: deferred() };
    const runChatProfile = async request => {
        const live = liveChoiceText(request);
        if (live !== null) return { outcome: 'ok', text: live, model: 'mock', usage: { inputTokens: 20, outputTokens: 20 } };
        state.calls.push(String(request.stepNamespace));
        if (String(request.stepNamespace).startsWith('bk-pc-card:')) return { text: '{}', model: 'mock' };
        const gate = state.gate;
        if (gate) {
            state.started.resolve();
            await gate.promise;
        }
        return { text: PROSE, model: 'mock' };
    };
    state.hold = () => {
        state.gate = deferred();
        state.started = deferred();
        return state.gate;
    };
    state.release = () => {
        const gate = state.gate;
        state.gate = null;
        gate?.resolve();
    };
    state.modules = {
        profiles: {
            captureGenerationBinding: () => ({ kind: 'active', backend: 'chat', fingerprint: 'fp' }),
            resolveGenerationProfile: () => ({ backend: 'chat', profile: { id: 'active', api: 'openai', model: 'mock' }, active: { openai_max_tokens: 300 }, secretId: null }),
            getChatProfileContextLimit: () => 200000,
        },
        service: { runChatProfile },
        version: { getSettingsRevision: () => 7 },
    };
    return state;
}

async function startServer(t) {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'neconyan-bk-durable-'));
    const accountRoot = path.join(base, 'default-user');
    const avatars = path.join(accountRoot, 'User Avatars');
    fs.mkdirSync(avatars, { recursive: true });
    fs.writeFileSync(path.join(avatars, 'pip.png'), PNG);
    fs.writeFileSync(path.join(accountRoot, 'settings.json'), JSON.stringify({
        main_api: 'openai',
        active_generation: { api: 'openai', source: 'openai', model: 'mock' },
        power_user: {
            personas: { 'pip.png': 'Pip' },
            persona_descriptions: { 'pip.png': { description: 'Pip is a quick scout who climbs hedges and reads footprints in the dew.' } },
        },
    }));
    const directories = { root: accountRoot, avatars };
    rememberDirectories(accountRoot, directories);
    const model = connection();
    testing.setGenerationModules(model.modules);
    const app = express();
    app.use(express.json({ limit: '256kb' }));
    app.use((request, _response, next) => {
        request.user = { profile: { handle: request.get('X-Test-Handle') ?? 'default-user' }, directories };
        next();
    });
    app.use('/api/boxes-and-kitties', router);
    const server = await new Promise(resolve => {
        const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
    });
    const url = `http://127.0.0.1:${server.address().port}/api/boxes-and-kitties`;
    t.after(async () => {
        model.release();
        server.closeAllConnections?.();
        await new Promise(resolve => server.close(resolve));
        await testing.idle();
        testing.setGenerationModules(null);
        testing.restart();
        fs.rmSync(base, { recursive: true, force: true });
    });
    return { accountRoot, directories, url, model };
}

async function call(server, method, pathname, body, headers = {}) {
    const response = await fetch(server.url + pathname, {
        method,
        headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
    });
    const type = response.headers.get('content-type') || '';
    const data = type.includes('json') ? await response.json() : await response.text();
    return { status: response.status, data };
}

async function ticket(server, id, headers = {}) {
    const read = await call(server, 'GET', `/generations/${id}`, undefined, headers);
    return read.status === 200 ? read.data.generation : read;
}

async function settled(server, id) {
    for (let index = 0; index < 400; index += 1) {
        const current = await ticket(server, id);
        if (!['queued', 'running', 'waiting'].includes(current.status)) return current;
        await new Promise(resolve => setTimeout(resolve, 10));
    }
    throw new Error('the generation never settled');
}

function modelOpenings(accountRoot, id) {
    const dir = campaignDir(featureRoot(accountRoot), id);
    return readLog(eventsPath(dir), id).events.filter(event => event.type === 'opening.narrated' && event.data?.source !== 'template').length;
}

function campaignCount(accountRoot) {
    const dir = path.join(featureRoot(accountRoot), 'campaigns');
    return fs.existsSync(dir) ? fs.readdirSync(dir).length : 0;
}

async function beginHeld(server, key = 'begin-key-0001') {
    const gate = server.model.hold();
    const begun = await call(server, 'POST', '/begin', BEGIN, { 'X-BK-Submission': key });
    assert.equal(begun.status, 201, JSON.stringify(begun.data));
    await server.model.started.promise;
    return { gate, begun: begun.data };
}

test('a begin is one ticket: a replay returns it and starts nothing', async t => {
    const server = await startServer(t);
    const { begun } = await beginHeld(server);
    const generation = begun.generation;
    assert.equal(generation.kind, 'begin');
    assert.equal(generation.campaignId, begun.campaignId);
    assert.equal(generation.status, 'running');
    assert.ok(generation.jobId, 'the opening job is bound to the ticket');

    const replay = await call(server, 'POST', '/begin', BEGIN, { 'X-BK-Submission': 'begin-key-0001' });
    assert.equal(replay.status, 202);
    assert.equal(replay.data.replay, true);
    assert.equal(replay.data.generation.operationId, generation.operationId);
    assert.equal(campaignCount(server.accountRoot), 1, 'a replay never begins a second campaign');

    const changed = await call(server, 'POST', '/begin', { ...BEGIN, length: 'standard' }, { 'X-BK-Submission': 'begin-key-0001' });
    assert.equal(changed.status, 409);
    assert.equal(changed.data.error, 'submission_conflict');

    const listed = await call(server, 'GET', `/generations?campaignId=${begun.campaignId}&live=1`);
    assert.deepEqual(listed.data.generations.map(item => item.operationId), [generation.operationId]);

    server.model.release();
    const done = await settled(server, generation.operationId);
    assert.equal(done.status, 'completed');
    assert.ok(done.statusVersion > generation.statusVersion);
    assert.equal(modelOpenings(server.accountRoot, begun.campaignId), 1);
    const openingCalls = server.model.calls.filter(name => name.replace(/:repair$/, '').endsWith(':opening'));
    assert.equal(openingCalls.length, 1, 'one opening request reached the provider');
});

test('a ticket is private to its owner, also through the host Jobs list', async t => {
    const server = await startServer(t);
    const { begun } = await beginHeld(server, 'owner-key-0001');
    const id = begun.generation.operationId;
    const other = await ticket(server, id, { 'X-Test-Handle': 'someone-else' });
    assert.equal(other.status, 404);
    const listed = await call(server, 'GET', '/generations', undefined, { 'X-Test-Handle': 'someone-else' });
    assert.deepEqual(listed.data.generations, []);
    await assert.rejects(stopGeneration({ root: server.accountRoot, directories: server.directories, owner: 'someone-else', id }), { status: 404 });
    const record = getJob(server.directories, id);
    assert.equal(record.type, 'bk.generate');
    assert.equal(record.owner, 'default-user');
    assert.notEqual(record.state, 'queued', 'the host runner never dispatches a B&K ticket');
    server.model.release();
    await settled(server, id);
});

test('Stop during the opening keeps the template, and Retry writes it once', async t => {
    const server = await startServer(t);
    const { gate, begun } = await beginHeld(server, 'stop-key-0001');
    const id = begun.generation.operationId;

    const stopped = await call(server, 'POST', `/generations/${id}/stop`);
    assert.equal(stopped.status, 200, JSON.stringify(stopped.data));
    assert.equal(stopped.data.generation.status, 'cancelled');
    assert.equal(stopped.data.generation.retryable, true);
    gate.resolve();
    await testing.idle();
    const view = await call(server, 'GET', `/campaigns/${begun.campaignId}`);
    assert.equal(view.data.state.opening.source, 'template', 'a late reply never lands after Stop');
    assert.equal(view.data.storyteller?.notice?.reason, 'stopped');
    assert.equal(modelOpenings(server.accountRoot, begun.campaignId), 0);

    const retried = await call(server, 'POST', `/generations/${id}/retry`);
    assert.equal(retried.status, 202, JSON.stringify(retried.data));
    assert.equal(retried.data.generation.attempt, 2);
    const done = await settled(server, id);
    assert.equal(done.status, 'completed');
    assert.equal(done.attempt, 2);
    assert.equal(modelOpenings(server.accountRoot, begun.campaignId), 1);
});

test('a turn survives a dropped tab: the ticket reports it, Stop pauses it and Retry resumes it', async t => {
    const server = await startServer(t);
    const begun = await call(server, 'POST', '/begin', BEGIN);
    await settled(server, begun.data.generation.operationId);
    const campaign = await call(server, 'GET', `/campaigns/${begun.data.campaignId}`);
    const choiceId = campaign.data.state.choices.offered[0].id;

    server.model.hold();
    const chosen = await call(server, 'POST', `/campaigns/${begun.data.campaignId}/choose`, { seq: campaign.data.state.seq, choiceId }, { 'X-BK-Submission': 'turn-key-0001' });
    assert.ok([200, 202].includes(chosen.status), JSON.stringify(chosen.data));
    await server.model.started.promise;
    const id = chosen.data.generation.operationId;
    assert.equal(chosen.data.generation.kind, 'turn');
    assert.equal((await ticket(server, id)).status, 'running');

    const replay = await call(server, 'POST', `/campaigns/${begun.data.campaignId}/choose`, { seq: campaign.data.state.seq, choiceId }, { 'X-BK-Submission': 'turn-key-0001' });
    assert.equal(replay.status, 202);
    assert.equal(replay.data.generation.operationId, id);

    const stopped = await call(server, 'POST', `/generations/${id}/stop`);
    assert.equal(stopped.data.generation.status, 'cancelled');
    assert.equal(stopped.data.generation.retryable, true);
    server.model.release();
    await testing.idle();
    const paused = await call(server, 'GET', `/campaigns/${begun.data.campaignId}`);
    assert.equal(paused.data.state.phase, 'paused-error');
    const turnsBefore = paused.data.state.turns?.length ?? 0;

    const retried = await call(server, 'POST', `/generations/${id}/retry`);
    assert.equal(retried.status, 202, JSON.stringify(retried.data));
    const done = await settled(server, id);
    assert.equal(done.status, 'completed');
    const after = await call(server, 'GET', `/campaigns/${begun.data.campaignId}`);
    assert.notEqual(after.data.state.phase, 'paused-error');
    assert.ok((after.data.state.turns?.length ?? 0) >= turnsBefore);
});

test('a quick suggestion runs as a ticket the tab can collect later', async t => {
    const server = await startServer(t);
    const accepted = await call(server, 'POST', '/personas/suggest', { personaId: 'pip.png' }, { 'X-BK-Async': '1', 'X-BK-Submission': 'suggest-key-0001' });
    assert.equal(accepted.status, 202, JSON.stringify(accepted.data));
    const done = await settled(server, accepted.data.generation.operationId);
    assert.equal(done.status, 'completed');
    assert.ok(done.result?.archetype, 'the suggestion is kept on the ticket');
    const legacy = await call(server, 'POST', '/personas/suggest', { personaId: 'pip.png' });
    assert.equal(legacy.status, 200);
    assert.ok(legacy.data.archetype);
});

test('a field suggestion the provider refused keeps the provider\'s words on its ticket', async t => {
    const server = await startServer(t);
    server.model.modules.service.runChatProfile = async () => {
        throw Object.assign(new Error('Incorrect API key provided (fixture-401)'), { status: 401 });
    };
    const body = { field: 'threat', active: { account: 'default-user', settingsRevision: 7 }, values: {} };
    const accepted = await call(server, 'POST', '/setup/generate-field', body, { 'X-BK-Async': '1', 'X-BK-Submission': 'field-key-0001' });
    assert.equal(accepted.status, 202, JSON.stringify(accepted.data));
    const done = await settled(server, accepted.data.generation.operationId);
    assert.equal(done.status, 'failed');
    assert.match(done.message ?? '', /^The provider returned an error: .*Incorrect API key provided \(fixture-401\)/);
});

test('an account import interrupts live tickets and holds new requests until it ends', async t => {
    const server = await startServer(t);
    const { gate, begun } = await beginHeld(server, 'import-key-0001');
    const draining = beforeAccountImport(server.accountRoot, server.directories);
    const refused = await call(server, 'POST', '/begin', BEGIN);
    assert.equal(refused.status, 409);
    assert.equal(refused.data.error, 'account_busy');
    gate.resolve();
    const release = await draining;
    const interrupted = await ticket(server, begun.generation.operationId);
    assert.equal(interrupted.status, 'interrupted');
    assert.equal(interrupted.reason, 'account_replaced');
    release();
    const admitted = await call(server, 'POST', '/begin', BEGIN);
    assert.equal(admitted.status, 201, JSON.stringify(admitted.data));
    await settled(server, admitted.data.generation.operationId);
    const live = listJobs(server.directories, { owner: 'default-user' }).filter(job => job.type === 'bk.generate' && ['queued', 'running', 'waiting'].includes(job.state));
    assert.deepEqual(live, []);
});

test('a ticket the host job store interrupted on restart reads as interrupted and retryable', async () => {
    const { generationTicket } = await import('../src/boxes-and-kitties/generation-records.js');
    const record = { id: 'job_1', type: 'bk.generate', owner: 'default-user', state: 'interrupted', bk: { schema: 'bk.gen/1', kind: 'turn', stage: 'running', statusVersion: 3, attempt: 1 } };
    const current = generationTicket(record);
    assert.equal(current.status, 'interrupted');
    assert.equal(current.reason, 'server_restarted');
    assert.equal(current.retryable, true);
    assert.equal(current.statusVersion, 4);
    const surprise = generationTicket({ ...record, bk: { ...record.bk, kind: 'surprise' } });
    assert.equal(surprise.retryable, false, 'stock content covers a lost Surprise; nothing paid is repeated');
    // A campaign build carries on from the parts already on disk, so it is retryable too.
    const build = generationTicket({ ...record, bk: { ...record.bk, kind: 'build', buildId: 'abcdefghijklmnopqrst', buildRun: { action: 'write', parts: null } } });
    assert.equal(build.retryable, true);
    assert.equal(build.buildId, 'abcdefghijklmnopqrst');
    assert.deepEqual(build.run, { action: 'write', parts: null });
    assert.equal(generationTicket(record).buildId, undefined, 'other tickets carry no build fields');
    // A failed build keeps its report (which part failed and why); other failed tickets carry no result.
    const failed = { ...record, state: 'failed', bk: { ...record.bk, stage: 'failed', reason: 'timeout', retryable: true, result: { failed: [{ part: 'core', reason: 'timeout' }] } } };
    assert.equal(generationTicket(failed).result, undefined);
    assert.deepEqual(generationTicket({ ...failed, bk: { ...failed.bk, kind: 'build', buildId: 'abcdefghijklmnopqrst' } }).result, { failed: [{ part: 'core', reason: 'timeout' }] });
});

test('BK01: account import and reset fence art revisions, audio jobs and workshop queues without touching other accounts', async t => {
    const { invalidateAccountRevisions, markWritten, revisionTick, slotKey, writtenSince } = await import('../src/boxes-and-kitties/art/revisions.js');
    const { cancelAccountAudioJobs, listAudioJobs, startAudioJob } = await import('../src/boxes-and-kitties/audio/jobs.js');
    const { setAudioProviderTestHooks } = await import('../src/boxes-and-kitties/audio/providers.js');
    const http = await import('node:http');

    const rootA = fs.mkdtempSync(path.join(os.tmpdir(), 'bk01-a-'));
    const rootB = fs.mkdtempSync(path.join(os.tmpdir(), 'bk01-b-'));
    const srv = http.createServer((req, res) => {
        req.resume();
        req.on('end', () => {
            res.writeHead(req.url.includes('fail') ? 500 : 200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify(req.url.includes('fail') ? { error: 'boom' } : { ok: true }));
        });
    });
    await new Promise(resolve => srv.listen(0, '127.0.0.1', resolve));
    const baseUrl = `http://127.0.0.1:${srv.address().port}`;
    setAudioProviderTestHooks({ allowPrivate: true });
    t.after(async () => {
        await cancelAccountAudioJobs(rootA);
        await cancelAccountAudioJobs(rootB);
        setAudioProviderTestHooks({});
        srv.closeAllConnections?.();
        await new Promise(resolve => srv.close(resolve));
        fs.rmSync(rootA, { recursive: true, force: true });
        fs.rmSync(rootB, { recursive: true, force: true });
    });

    const keyA = slotKey(rootA, 'camp-1', 'gm:neutral');
    const keyB = slotKey(rootB, 'camp-1', 'gm:neutral');
    markWritten(keyA);
    markWritten(keyB);
    const tickBefore = revisionTick();
    invalidateAccountRevisions(rootA);
    assert.equal(writtenSince(keyA, tickBefore), true, 'account A pre-import tick invalidated');
    assert.equal(writtenSince(keyB, tickBefore), false, 'account B unaffected');

    const failJob = await startAudioJob(rootA, {
        provider: 'generic-http',
        kind: 'sfx',
        description: 'Failing sound',
        key: 'k',
        options: { url: `${baseUrl}/fail`, allowPrivate: true },
    });
    assert.ok(failJob?.id);
    await new Promise(resolve => setTimeout(resolve, 150));
    assert.ok(listAudioJobs(rootA).length >= 1, 'failed job exists before reset');
    const otherJob = await startAudioJob(rootB, {
        provider: 'generic-http',
        kind: 'sfx',
        description: 'Other account sound',
        key: 'k',
        options: { url: `${baseUrl}/fail`, allowPrivate: true },
    });
    assert.ok(otherJob?.id);
    await cancelAccountAudioJobs(rootA);
    assert.equal(listAudioJobs(rootA).length, 0, 'account A failed audio job cleared');
    assert.equal(listAudioJobs(rootB).length, 1, 'account B audio job untouched');
    const { isAccountFenced } = await import('../src/boxes-and-kitties/generation-jobs.js');
    assert.equal(typeof isAccountFenced, 'function');
    const release = await beforeAccountImport(rootA, { root: rootA, avatars: rootA });
    try {
        assert.equal(isAccountFenced(rootA), true, 'account-wide fence covers every campaign');
        assert.equal(isAccountFenced(rootB), false, 'second account stays unfenced');
    } finally {
        release();
    }
});

test('BK07: forced finale rejects typed freeAction with 409 finale_required before calling any model', async t => {
    const server = await startServer(t);
    const begun = await call(server, 'POST', '/begin', BEGIN);
    await settled(server, begun.data.generation.operationId);
    const campaign = await call(server, 'GET', `/campaigns/${begun.data.campaignId}`);
    const beforeCalls = server.model.calls.length;
    const { saveVolatileState, loadCampaign } = await import('../src/boxes-and-kitties/store/campaign-store.js');
    const doc = loadCampaign(featureRoot(server.accountRoot), begun.data.campaignId);
    doc.state.turn = 31;
    doc.state.choices = { ...doc.state.choices, finale: true };
    saveVolatileState(featureRoot(server.accountRoot), begun.data.campaignId, doc.state);
    const refused = await call(server, 'POST', `/campaigns/${begun.data.campaignId}/choose`, {
        seq: campaign.data.state.seq,
        freeAction: 'I nod.',
    });
    assert.equal(refused.status, 409);
    assert.equal(refused.data.error, 'finale_required');
    assert.equal(server.model.calls.length, beforeCalls, 'no model call made');
});

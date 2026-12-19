import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';

import { router } from '../src/endpoints/boxes-and-kitties.js';
import { beginDraft, createDraft, testing } from '../src/boxes-and-kitties/service.js';
import { rollFor } from '../src/boxes-and-kitties/rules/dice.js';
import { armCrash, crashPoint, disarmCrashes } from '../src/boxes-and-kitties/store/crash-points.js';
import { loadCampaign } from '../src/boxes-and-kitties/store/campaign-store.js';
import { readLog, verifyChain } from '../src/boxes-and-kitties/store/events.js';
import { campaignDir, featureRoot } from '../src/boxes-and-kitties/store/paths.js';
import { readRegister } from '../src/boxes-and-kitties/store/register.js';
import { campaignSeed } from '../src/boxes-and-kitties/store/secret.js';
import { comparableState, eventsPath, rebuildState } from '../src/boxes-and-kitties/store/state.js';

export const CRASH_POINTS = Object.freeze([
    'append:before',
    'append:torn',
    'append:after',
    'state:before',
    'state:after',
    'register:before',
    'register:after',
    'job:before-accept',
    'job:after-accept',
    'job:start',
    'job:before-commit',
    'job:after-commit',
]);

test.afterEach(() => disarmCrashes());

async function startServer(t) {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'neconyan-bk-idem-'));
    const accountRoot = path.join(base, 'default-user');
    fs.mkdirSync(accountRoot, { recursive: true });
    const app = express();
    app.use(express.json({ limit: '256kb' }));
    app.use((request, _response, next) => {
        request.user = { profile: { handle: 'default-user' }, directories: { root: accountRoot } };
        next();
    });
    app.use('/api/boxes-and-kitties', router);
    const server = await new Promise(resolve => {
        const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
    });
    const url = `http://127.0.0.1:${server.address().port}/api/boxes-and-kitties`;
    const errors = console.error;
    console.error = () => {};
    t.after(async () => {
        console.error = errors;
        server.closeAllConnections?.();
        await new Promise(resolve => server.close(resolve));
        await testing.idle();
        testing.restart();
        fs.rmSync(base, { recursive: true, force: true });
    });
    return { url, accountRoot, root: featureRoot(accountRoot) };
}

async function call(url, method, pathname, body) {
    const response = await fetch(url + pathname, {
        method,
        headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, data: await response.json() };
}

async function begin(server) {
    const result = await call(server.url, 'POST', '/begin', {
        scenarioId: 'the-lantern-below',
        tier: 'alley-cat',
        length: 'standard',
        character: { name: 'Pip', archetype: 'scout' },
        accept: true,
    });
    assert.equal(result.status, 201, JSON.stringify(result.data));
    return result.data;
}

async function settle(server, id) {
    await testing.idle();
    const result = await call(server.url, 'GET', `/campaigns/${id}`);
    assert.equal(result.status, 200, JSON.stringify(result.data));
    await testing.idle();
    return (await call(server.url, 'GET', `/campaigns/${id}`)).data;
}

function assertConsistent(server, id, { turn, choiceId }) {
    const dir = campaignDir(server.root, id);
    const log = readLog(eventsPath(dir), id);
    assert.equal(log.tampered, null);
    assert.equal(log.tornBytes, 0);
    assert.equal(verifyChain(log.events, id).ok, true);
    const ofTurn = type => log.events.filter(record => record.type === type && record.data?.turn === turn);
    const locked = ofTurn('choice.locked');
    assert.equal(locked.length, 1, 'exactly one choice locked for the turn');
    assert.equal(locked[0].data.choiceId, choiceId);
    const rolled = ofTurn('roll.resolved');
    assert.equal(rolled.length, 1, 'exactly one roll for the turn');
    assert.equal(rolled[0].data.roll, rollFor(campaignSeed(dir), id, turn, 'check'));
    assert.equal(ofTurn('turn.narrated').length, 1, 'the turn is narrated once');
    const loaded = loadCampaign(server.root, id, { repair: false });
    assert.equal(loaded.rebuilt, false, 'state.json matches the log');
    assert.deepEqual(comparableState(loaded.state), comparableState(rebuildState(log.events)));
    assert.equal(loaded.state.phase, 'awaiting-choice');
    assert.equal(loaded.state.turn, turn + 1);
    const row = readRegister(server.root).campaigns[id];
    assert.equal(row.seq, loaded.state.seq);
    assert.equal(row.headHash, loaded.state.headHash);
    return { roll: rolled[0].data.roll, state: loaded.state };
}

test('a repeated choice returns the saved ruling and a different one is refused', async t => {
    const server = await startServer(t);
    const created = await begin(server);
    const id = created.campaignId;
    const seq = created.state.seq;
    const [first, second] = created.state.choices.offered.map(choice => choice.id);
    testing.failJobs('turn', 3, 'provider_down');
    const chosen = await call(server.url, 'POST', `/campaigns/${id}/choose`, { seq, choiceId: first, say: 'Hello there.' });
    assert.equal(chosen.status, 202);
    await testing.idle();
    const paused = (await call(server.url, 'GET', `/campaigns/${id}`)).data;
    assert.equal(paused.state.phase, 'paused-error');

    const repeat = await call(server.url, 'POST', `/campaigns/${id}/choose`, { seq, choiceId: first, say: 'Something else.' });
    assert.equal(repeat.status, 202);
    assert.equal(repeat.data.duplicate, true);
    assert.deepEqual(repeat.data.ruling, chosen.data.ruling);
    const other = await call(server.url, 'POST', `/campaigns/${id}/choose`, { seq, choiceId: second });
    assert.equal(other.status, 409);
    assert.equal(other.data.error, 'choice_locked');

    const stale = await call(server.url, 'POST', `/campaigns/${id}/resume`, { seq });
    assert.equal(stale.status, 409);
    assert.equal(stale.data.error, 'stale_seq');
    assert.equal(stale.data.state.seq, paused.state.seq);
    testing.clearFaults();
    const resumed = await call(server.url, 'POST', `/campaigns/${id}/resume`, { seq: paused.state.seq });
    assert.equal(resumed.status, 202, JSON.stringify(resumed.data));
    const again = await call(server.url, 'POST', `/campaigns/${id}/resume`, { seq: paused.state.seq });
    assert.equal(again.status, 409);
    await settle(server, id);
    const { state } = assertConsistent(server, id, { turn: 1, choiceId: first });
    assert.equal(state.turns.at(-1).spoken, 'Hello there.');
    const failures = readLog(eventsPath(campaignDir(server.root, id)), id).events.filter(record => record.type === 'job.failed');
    assert.equal(failures.length, 3, 'technical failures are logged but never change the ruling');
});

for (const point of CRASH_POINTS) {
    test(`a crash at ${point} recovers to one consistent turn with the same roll`, async t => {
        const server = await startServer(t);
        const created = await begin(server);
        const id = created.campaignId;
        const seq = created.state.seq;
        const choiceId = created.state.choices.offered[0].id;
        const body = { seq, choiceId };

        armCrash(point);
        const first = await call(server.url, 'POST', `/campaigns/${id}/choose`, body);
        await testing.idle();
        assert.equal(crashPoint.isArmed(point), false, `${point} fired`);
        assert.ok([202, 500].includes(first.status), `${point}: ${first.status} ${JSON.stringify(first.data)}`);
        if (first.status === 500) {
            assert.equal(first.data.message, 'Something went wrong. Your campaign is safe; try again.');
        }

        testing.restart();
        const retry = await call(server.url, 'POST', `/campaigns/${id}/choose`, body);
        const retryOk = retry.status === 202 || (retry.status === 409 && retry.data.error === 'stale_seq');
        assert.ok(retryOk, `${point} retry: ${retry.status} ${JSON.stringify(retry.data)}`);
        if (retry.status === 202 && first.status === 202) {
            assert.deepEqual(retry.data.ruling, first.data.ruling);
        }
        await settle(server, id);
        const result = assertConsistent(server, id, { turn: 1, choiceId });
        if (first.status === 202) assert.equal(first.data.ruling.roll, result.roll);
        if (retry.status === 202) assert.equal(retry.data.ruling.roll, result.roll);
    });
}

test('two Begin requests for the same draft revision start one adventure and consume the draft once', async t => {
    const server = await startServer(t);
    const made = await createDraft(server.accountRoot, { scenarioId: 'the-lantern-below' });
    const draft = made.body.draft;
    const body = { tier: 'alley-cat', length: 'standard', character: { name: 'Pip', archetype: 'scout' }, accept: true, revision: draft.revision };
    const results = await Promise.allSettled([1, 2].map(() => beginDraft(server.accountRoot, draft.id, body)));
    const started = results.filter(result => result.status === 'fulfilled');
    assert.equal(started.length, 1, JSON.stringify(results.map(result => result.reason?.code ?? result.value?.status)));
    const refused = results.find(result => result.status === 'rejected').reason;
    assert.ok(['begin_in_progress', 'unknown_draft'].includes(refused.code), refused.code);
    await testing.idle();
    const overview = await call(server.url, 'GET', '/overview');
    assert.equal(overview.data.active.length, 1, 'one adventure started');
    const gone = await call(server.url, 'GET', `/drafts/${draft.id}`);
    assert.equal(gone.status, 404, 'the draft was consumed');
});

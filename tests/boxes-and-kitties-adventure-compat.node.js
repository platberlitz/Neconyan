import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';

import { router } from '../src/endpoints/boxes-and-kitties.js';
import { testing } from '../src/boxes-and-kitties/service.js';
import { adventureTerms } from '../src/boxes-and-kitties/rules/version.js';
import { commitEvents, loadCampaign } from '../src/boxes-and-kitties/store/campaign-store.js';
import { buildBatch, genesisHash } from '../src/boxes-and-kitties/store/events.js';
import { campaignDir, campaignFile, featureRoot } from '../src/boxes-and-kitties/store/paths.js';

async function startServer(t) {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'neconyan-bk-adventure-'));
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
    t.after(async () => {
        server.closeAllConnections?.();
        await new Promise(resolve => server.close(resolve));
        await testing.idle();
        testing.restart();
        fs.rmSync(base, { recursive: true, force: true });
    });
    return { base, accountRoot, root: featureRoot(accountRoot), url };
}

async function call(url, method, pathname, body) {
    const response = await fetch(url + pathname, {
        method,
        headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
    });
    const type = response.headers.get('content-type') || '';
    const data = type.includes('json') ? await response.json() : await response.text();
    return { status: response.status, data };
}

async function begin(srv) {
    const res = await call(srv.url, 'POST', '/begin', {
        scenarioId: 'the-lantern-below',
        tier: 'alley-cat',
        length: 'short',
        character: { name: 'Pip', archetype: 'scout' },
        accept: true,
    });
    assert.equal(res.status, 201, JSON.stringify(res.data));
    await testing.idle();
    return res.data.campaignId;
}

async function getView(srv, id) {
    await testing.idle();
    const res = await call(srv.url, 'GET', `/campaigns/${id}`);
    assert.equal(res.status, 200, JSON.stringify(res.data));
    return res.data;
}

function records(root, id) {
    return fs.readFileSync(campaignFile(campaignDir(root, id), 'events.jsonl'), 'utf8')
        .split('\n').filter(Boolean).map(line => JSON.parse(line));
}

/**
 * Rewrites a fresh campaign's log as a build before the adventure rules wrote
 * it: the same batches, chained again without adventure.enabled, and no
 * cached state.
 */
function asOlderBuild(root, id) {
    const dir = campaignDir(root, id);
    const batches = new Map();
    for (const record of records(root, id)) {
        if (record.type === 'batch.end' || record.type === 'adventure.enabled') continue;
        if (!batches.has(record.seq)) batches.set(record.seq, []);
        batches.get(record.seq).push(record);
    }
    let head = { seq: 0, hash: genesisHash(id) };
    const lines = [];
    for (const group of batches.values()) {
        const batch = buildBatch({ head, events: group.map(({ type, turn, data }) => ({ type, turn, data })), at: group[0].at });
        lines.push(...batch.records.map(record => JSON.stringify(record)));
        head = { seq: batch.seq, hash: batch.hash };
    }
    fs.writeFileSync(campaignFile(dir, 'events.jsonl'), lines.join('\n') + '\n');
    fs.rmSync(campaignFile(dir, 'state.json'), { force: true });
}

const adventureEvents = (root, id) => records(root, id).filter(record => record.type === 'adventure.enabled');

test('a new campaign turns the adventure rules on straight after it begins, and a continuation keeps them', async t => {
    const srv = await startServer(t);
    const id = await begin(srv);
    const log = records(srv.root, id).filter(record => record.type !== 'batch.end');
    assert.equal(log[0].type, 'campaign.begun');
    assert.equal(log[1].type, 'adventure.enabled', 'the rules come on in the batch right after the campaign begins');
    assert.deepEqual(log[1].data, { ...adventureTerms(), source: 'begin' });
    assert.equal(adventureEvents(srv.root, id).length, 1);

    const view = await getView(srv, id);
    assert.equal(view.state.adventure.version, 'bk-adventure/1');
    assert.deepEqual(view.state.adventure.quick, { left: 1, max: 1 });

    const saved = await call(srv.url, 'POST', `/campaigns/${id}/save`, { seq: view.state.seq, revision: view.save.revision, requestId: 'adventure-save', confirm: true });
    assert.equal(saved.status, 201, JSON.stringify(saved.data));
    const afterSave = await getView(srv, id);
    const loaded = await call(srv.url, 'POST', `/campaigns/${id}/load`, {
        revision: afterSave.save.revision,
        currentId: afterSave.save.currentId,
        currentSeq: afterSave.save.currentSeq,
        requestId: 'adventure-load',
        confirm: true,
    });
    assert.equal(loaded.status, 201, JSON.stringify(loaded.data));
    const continued = loadCampaign(srv.root, loaded.data.id).state;
    assert.equal(continued.adventure?.version, 'bk-adventure/1', 'the continuation carries the adventure rules');
    assert.equal(continued.adventure.hash, adventureTerms().hash);
});

test('a campaign from before the adventure rules reads with them off, and the opt-in is one way and safe to retry', async t => {
    const srv = await startServer(t);
    const id = await begin(srv);
    asOlderBuild(srv.root, id);
    assert.equal(adventureEvents(srv.root, id).length, 0);

    const old = loadCampaign(srv.root, id);
    assert.equal(old.rebuilt, true);
    assert.equal(old.state.adventure, null);
    const before = await getView(srv, id);
    assert.equal('adventure' in before.state, false, 'no adventure field reaches a campaign without the rules');

    const stateFile = campaignFile(campaignDir(srv.root, id), 'state.json');
    const cached = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    delete cached.adventure;
    fs.writeFileSync(stateFile, JSON.stringify(cached));
    const fromCache = loadCampaign(srv.root, id);
    assert.equal(fromCache.rebuilt, false, 'a cached state.json written before the rules is read as it is');
    assert.equal('adventure' in fromCache.state, false);
    assert.equal('adventure' in (await getView(srv, id)).state, false);

    const meta = campaignFile(campaignDir(srv.root, id), 'campaign.json');
    const metaBytes = fs.readFileSync(meta, 'utf8');
    const seq = before.state.seq;

    const stale = await call(srv.url, 'POST', `/campaigns/${id}/adventure`, { seq: seq - 1, requestId: 'opt-in-1' });
    assert.equal(stale.status, 409, JSON.stringify(stale.data));
    assert.equal(stale.data.code ?? stale.data.error, 'stale_seq');
    const extra = await call(srv.url, 'POST', `/campaigns/${id}/adventure`, { seq, requestId: 'opt-in-1', source: 'begin' });
    assert.equal(extra.status, 400, JSON.stringify(extra.data));
    assert.equal(adventureEvents(srv.root, id).length, 0);

    const enabled = await call(srv.url, 'POST', `/campaigns/${id}/adventure`, { seq, requestId: 'opt-in-1' });
    assert.equal(enabled.status, 200, JSON.stringify(enabled.data));
    assert.equal(enabled.data.enabled, true);
    assert.equal(enabled.data.duplicate, false);
    assert.equal(enabled.data.seq, seq + 1);
    assert.equal(enabled.data.state.adventure.version, 'bk-adventure/1');
    const written = adventureEvents(srv.root, id);
    assert.equal(written.length, 1);
    assert.deepEqual(written[0].data, { ...adventureTerms(), source: 'opt-in', requestId: 'opt-in-1' });
    assert.equal(loadCampaign(srv.root, id).state.adventure.source, 'opt-in');

    for (const body of [{ seq, requestId: 'opt-in-1' }, { seq: seq + 1, requestId: 'opt-in-2' }]) {
        const again = await call(srv.url, 'POST', `/campaigns/${id}/adventure`, body);
        assert.equal(again.status, 200, JSON.stringify(again.data));
        assert.equal(again.data.duplicate, true);
        assert.equal(again.data.seq, seq + 1, 'turning the rules on again writes nothing');
    }
    assert.equal(adventureEvents(srv.root, id).length, 1);
    assert.equal(fs.readFileSync(meta, 'utf8'), metaBytes, 'campaign.json is never rewritten');
});

test('the opt-in waits while the GM writes', async t => {
    const srv = await startServer(t);
    const id = await begin(srv);
    asOlderBuild(srv.root, id);
    const loaded = loadCampaign(srv.root, id);
    const offered = loaded.state.choices.offered[0];
    assert.ok(offered, 'the opening offers cards');
    const locked = commitEvents(srv.root, id, loaded.state, [{
        type: 'choice.locked',
        turn: loaded.state.turn,
        data: { turn: loaded.state.turn, set: loaded.state.choices.set, choiceId: offered.id, origin: 'offered' },
    }], { campaign: loaded.campaign });
    assert.equal(locked.phase, 'narrating');

    const refused = await call(srv.url, 'POST', `/campaigns/${id}/adventure`, { seq: locked.seq, requestId: 'opt-in-busy' });
    assert.equal(refused.status, 409, JSON.stringify(refused.data));
    assert.equal(refused.data.code ?? refused.data.error, 'not_settled');
    assert.equal(adventureEvents(srv.root, id).length, 0);
});

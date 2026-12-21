import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';

import { router } from '../src/endpoints/boxes-and-kitties.js';
import { testing } from '../src/boxes-and-kitties/service.js';
import { loadCampaign, commitEvents, frozenHash } from '../src/boxes-and-kitties/store/campaign-store.js';
import { readLog } from '../src/boxes-and-kitties/store/events.js';
import { eventsPath } from '../src/boxes-and-kitties/store/state.js';
import { campaignDir, archiveDir } from '../src/boxes-and-kitties/store/paths.js';
import { verifyArchive } from '../src/boxes-and-kitties/store/seal.js';
import { inspectSaveSlot } from '../src/boxes-and-kitties/store/saves.js';
import { RULES_HASH } from '../src/boxes-and-kitties/rules/version.js';

async function startServer(t) {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'neconyan-bk-length-'));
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
    const storeRoot = path.join(accountRoot, 'boxes-and-kitties');
    return { base, accountRoot, storeRoot, url };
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

async function begin(server, { tier = 'alley-cat', length = 'standard' } = {}) {
    const res = await call(server.url, 'POST', '/begin', {
        scenarioId: 'the-lantern-below',
        tier,
        length,
        character: { name: 'Pip', archetype: 'scout' },
        accept: true,
    });
    assert.equal(res.status, 201, JSON.stringify(res.data));
    await testing.idle();
    const got = await call(server.url, 'GET', `/campaigns/${res.data.campaignId}`);
    assert.equal(got.status, 200, JSON.stringify(got.data));
    return got.data;
}

test('mid-campaign length override updates play, register, saves, continuation, and sealed chronicle without altering frozen hashes', async (t) => {
    const server = await startServer(t);
    const view = await begin(server, { tier: 'alley-cat', length: 'standard' });
    const id = view.id ?? view.campaignId;

    assert.equal(view.frozen.length, 'standard');
    assert.equal(view.state.length, 'standard');
    assert.equal(view.state.lengthOverridden, false);
    assert.equal(view.state.canEditLength, true);

    const beforeDisk = loadCampaign(server.storeRoot, id);
    const beforeLog = readLog(eventsPath(campaignDir(server.storeRoot, id)), id);
    const beforeFrozenHash = beforeLog.events[0].data.frozenHash;
    assert.equal(beforeFrozenHash, frozenHash(beforeDisk.campaign.frozen));

    // Edit campaign length to long between turns
    const updated = await call(server.url, 'PUT', `/campaigns/${id}/table`, {
        seq: view.state.seq,
        length: 'long',
    });
    assert.equal(updated.status, 200, JSON.stringify(updated.data));
    assert.equal(updated.data.campaign.frozen.length, 'standard');
    assert.equal(updated.data.campaign.frozen.limits.turnCap, 30);
    assert.equal(updated.data.state.length, 'long');
    assert.equal(updated.data.state.lengthLabel, 'Long');
    assert.equal(updated.data.state.lengthOverridden, true);
    assert.equal(updated.data.state.limits.turnCap, 48);
    assert.equal(updated.data.state.pastTurnCap, false);

    // Register reflects the live override
    const registerPath = path.join(server.storeRoot, 'register.json');
    const register = JSON.parse(fs.readFileSync(registerPath, 'utf8'));
    const row = register.campaigns[id];
    assert.equal(row?.length, 'long');

    // One-time save manifest and loaded continuation preserve override while keeping frozen length
    const saved = await call(server.url, 'POST', `/campaigns/${id}/save`, {
        seq: updated.data.state.seq,
        requestId: 'save-req-1',
        confirm: true,
    });
    assert.equal(saved.status, 201, JSON.stringify(saved.data));
    const slot = inspectSaveSlot(server.storeRoot, id);
    assert.equal(slot.manifest?.length, 'long');

    // Forfeit (seal) original campaign and verify archive integrity + chronicle fields
    const afterSave = await call(server.url, 'GET', `/campaigns/${id}`);
    const forfeitRes = await call(server.url, 'POST', `/campaigns/${id}/forfeit`, {
        seq: afterSave.data.state.seq,
        confirm: 'forfeit',
    });
    assert.equal(forfeitRes.status, 202, JSON.stringify(forfeitRes.data));
    await testing.idle();

    const archiveCheck = verifyArchive(server.storeRoot, id);
    assert.equal(archiveCheck.verified, true, JSON.stringify(archiveCheck));

    const archDir = archiveDir(server.storeRoot, id);
    const archivedCampaign = JSON.parse(fs.readFileSync(path.join(archDir, 'campaign.json'), 'utf8'));
    const afterLog = readLog(eventsPath(archDir), id);
    assert.equal(afterLog.events[0].data.frozenHash, beforeFrozenHash);
    assert.equal(frozenHash(archivedCampaign.frozen), beforeFrozenHash);
    assert.equal(archivedCampaign.frozen.length, 'standard');
    const seal = JSON.parse(fs.readFileSync(path.join(archDir, 'seal.json'), 'utf8'));
    assert.equal(seal.rulesHash, RULES_HASH);

    const chronicle = JSON.parse(fs.readFileSync(path.join(archDir, 'chronicle.json'), 'utf8'));
    assert.equal(chronicle.length, 'long');
    assert.equal(chronicle.startingLength, 'standard');

    // Sealed campaign rejects further length edits
    const rejected = await call(server.url, 'PUT', `/campaigns/${id}/table`, {
        seq: forfeitRes.data.state.seq,
        length: 'short',
    });
    assert.equal(rejected.status, 409);
    assert.equal(rejected.data.error, 'campaign_sealed');

    // Loading from the one-time save preserves the live length override while keeping frozen length
    const loaded = await call(server.url, 'POST', `/campaigns/${id}/load`, {
        requestId: 'load-req-1',
        confirm: true,
    });
    assert.equal(loaded.status, 201, JSON.stringify(loaded.data));
    const resumed = loaded.data.campaign ?? loaded.data;
    assert.equal(resumed.frozen.length, 'standard');
    assert.equal(resumed.state.length, 'long');
    assert.equal(resumed.state.lengthOverridden, true);
    assert.equal(resumed.state.limits.turnCap, 48);
});

test('shrinking length never causes instant Doom loss or act completion, warns past turn cap, and locks mid-turn', async (t) => {
    const server = await startServer(t);
    const view = await begin(server, { tier: 'alley-cat', length: 'epic' });
    const id = view.id ?? view.campaignId;

    // Advance turn, doom, and objective past short caps (turnCap 16, doomMax 6, objectiveSegments 3)
    const disk = loadCampaign(server.storeRoot, id);
    commitEvents(server.storeRoot, id, disk.state, [
        {
            type: 'effects.applied',
            turn: disk.state.turn,
            data: {
                effects: [
                    { type: 'doom', value: 6 },
                    { type: 'objective', value: 4 },
                ],
            },
        },
        {
            type: 'choices.offered',
            turn: 18,
            data: {
                turn: 18,
                set: 0,
                sceneId: disk.state.sceneId,
                choices: disk.state.choices.offered,
            },
        },
    ]);

    const before = await call(server.url, 'GET', `/campaigns/${id}`);
    assert.equal(before.data.state.turn, 18);
    assert.equal(before.data.state.clocks.doom.now, 6);
    assert.equal(before.data.state.clocks.objective.now, 4);
    assert.equal(before.data.state.pastTurnCap, false);

    // Shrink epic -> short
    const shrunk = await call(server.url, 'PUT', `/campaigns/${id}/table`, {
        seq: before.data.state.seq,
        length: 'short',
    });
    assert.equal(shrunk.status, 200, JSON.stringify(shrunk.data));
    assert.equal(shrunk.data.state.status, 'active');
    assert.equal(shrunk.data.state.phase, 'awaiting-choice');
    assert.equal(shrunk.data.state.clocks.doom.now, 6);
    assert.equal(shrunk.data.state.clocks.doom.max, 7);
    assert.equal(shrunk.data.state.clocks.objective.now, 4);
    assert.equal(shrunk.data.state.clocks.objective.max, 5);
    assert.equal(shrunk.data.state.pastTurnCap, true);

    // Simulate an open conversation (mid-turn non-settled state) and confirm length edit is blocked with 409 length_locked
    const mid = loadCampaign(server.storeRoot, id);
    commitEvents(server.storeRoot, id, mid.state, [
        { type: 'dialogue.started', turn: mid.state.turn, data: { npc: 'tam', patience: 3, open: ['lamp'] } },
    ]);

    const midView = await call(server.url, 'GET', `/campaigns/${id}`);
    assert.equal(midView.data.state.mode, 'dialogue');
    assert.equal(midView.data.state.canEditLength, false);

    const locked = await call(server.url, 'PUT', `/campaigns/${id}/table`, {
        seq: midView.data.state.seq,
        length: 'long',
    });
    assert.equal(locked.status, 409);
    assert.equal(locked.data.error, 'length_locked');
});

test('feral rerolls never refill when switching campaign length back and forth', async (t) => {
    const server = await startServer(t);
    const view = await begin(server, { tier: 'feral', length: 'standard' });
    const id = view.id ?? view.campaignId;

    // Feral standard starts with 6 campaign rerolls
    assert.equal(view.state.choices.rerollsLeft, 6);

    // Record 2 spent rerolls via event log (cleanly avoiding LLM turn generation)
    const disk = loadCampaign(server.storeRoot, id);
    commitEvents(server.storeRoot, id, disk.state, [
        { type: 'choices.reroll-spent', turn: disk.state.turn, data: { set: 0 } },
        {
            type: 'choices.offered',
            turn: disk.state.turn,
            data: { turn: disk.state.turn, set: 1, sceneId: disk.state.sceneId, choices: disk.state.choices.offered },
        },
        { type: 'choices.reroll-spent', turn: disk.state.turn, data: { set: 1 } },
        {
            type: 'choices.offered',
            turn: disk.state.turn,
            data: { turn: disk.state.turn, set: 2, sceneId: disk.state.sceneId, choices: disk.state.choices.offered },
        },
    ]);

    const afterSpend = await call(server.url, 'GET', `/campaigns/${id}`);
    assert.equal(afterSpend.data.state.choices.rerollsLeft, 4);

    // Shrink to short (cap 3) -> 3 - 2 = 1 left
    const toShort = await call(server.url, 'PUT', `/campaigns/${id}/table`, {
        seq: afterSpend.data.state.seq,
        length: 'short',
    });
    assert.equal(toShort.status, 200);
    assert.equal(toShort.data.state.choices.rerollsLeft, 1);

    // Spend 1 more (3 total used) -> 0 left on short
    const disk2 = loadCampaign(server.storeRoot, id);
    commitEvents(server.storeRoot, id, disk2.state, [
        { type: 'choices.reroll-spent', turn: disk2.state.turn, data: { set: 2 } },
        {
            type: 'choices.offered',
            turn: disk2.state.turn,
            data: { turn: disk2.state.turn, set: 3, sceneId: disk2.state.sceneId, choices: disk2.state.choices.offered },
        },
    ]);

    const zeroShort = await call(server.url, 'GET', `/campaigns/${id}`);
    assert.equal(zeroShort.data.state.choices.rerollsLeft, 0);

    // Switch up to epic (cap 15 -> 15 - 3 = 12 left), then back to short -> still 0 left (no refill!)
    const toEpic = await call(server.url, 'PUT', `/campaigns/${id}/table`, {
        seq: zeroShort.data.state.seq,
        length: 'epic',
    });
    assert.equal(toEpic.status, 200);
    assert.equal(toEpic.data.state.choices.rerollsLeft, 12);

    const backShort = await call(server.url, 'PUT', `/campaigns/${id}/table`, {
        seq: toEpic.data.state.seq,
        length: 'short',
    });
    assert.equal(backShort.status, 200);
    assert.equal(backShort.data.state.choices.rerollsLeft, 0);

    // Back to standard (cap 6 -> 6 - 3 = 3 left)
    const backStandard = await call(server.url, 'PUT', `/campaigns/${id}/table`, {
        seq: backShort.data.state.seq,
        length: 'standard',
    });
    assert.equal(backStandard.status, 200);
    assert.equal(backStandard.data.state.choices.rerollsLeft, 3);
});

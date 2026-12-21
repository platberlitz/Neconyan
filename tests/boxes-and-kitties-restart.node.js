import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';

import { router } from '../src/endpoints/boxes-and-kitties.js';
import { testing } from '../src/boxes-and-kitties/service.js';
import { verifyArchive } from '../src/boxes-and-kitties/store/seal.js';
import { appearanceDir, archiveDir, campaignDir, familyRecordPath, familySlotDir } from '../src/boxes-and-kitties/store/paths.js';
import { commitEvents, loadCampaign } from '../src/boxes-and-kitties/store/campaign-store.js';
import { readRegister } from '../src/boxes-and-kitties/store/register.js';
import { restartArchivedCampaign } from '../src/boxes-and-kitties/store/restart.js';
import { MAX_ACTIVE_CAMPAIGNS } from '../src/boxes-and-kitties/rules/constants.js';

async function startServer(t) {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'neconyan-bk-restart-'));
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
    return { base, accountRoot, url, bkRoot: path.join(accountRoot, 'boxes-and-kitties') };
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

async function begin(srv, { tier = 'alley-cat', name = 'Pip' } = {}) {
    const res = await call(srv.url, 'POST', '/begin', {
        scenarioId: 'the-lantern-below',
        tier,
        length: 'short',
        character: { name, archetype: 'scout' },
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

async function playTurn(srv, id) {
    const view = await getView(srv, id);
    const res = await call(srv.url, 'POST', `/campaigns/${id}/choose`, {
        seq: view.state.seq,
        choiceId: view.state.choices.offered[0].id,
    });
    assert.equal(res.status, 202, JSON.stringify(res.data));
    await testing.idle();
}

async function saveNow(srv, id, requestId) {
    const view = await getView(srv, id);
    const res = await call(srv.url, 'POST', `/campaigns/${id}/save`, {
        seq: view.state.seq,
        revision: view.save.revision,
        requestId,
        confirm: true,
    });
    assert.equal(res.status, 201, JSON.stringify(res.data));
}

async function forfeit(srv, id) {
    const view = await getView(srv, id);
    const res = await call(srv.url, 'POST', `/campaigns/${id}/forfeit`, { seq: view.state.seq, confirm: 'forfeit' });
    assert.equal(res.status, 202, JSON.stringify(res.data));
    await testing.idle();
}

function sha256(filePath) {
    return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

// Every byte under a folder, so a test can prove nothing in it was rewritten.
function fingerprint(dir) {
    if (!fs.existsSync(dir)) return null;
    const out = {};
    const walk = (current, prefix) => {
        for (const entry of fs.readdirSync(current, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
            const full = path.join(current, entry.name);
            const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
            if (entry.isDirectory()) walk(full, rel);
            else out[rel] = sha256(full);
        }
    };
    walk(dir, '');
    return out;
}

function restart(srv, id, body) {
    return call(srv.url, 'POST', `/archive/${id}/restart`, body);
}

test('a lost adventure restarts from the beginning as an independent copy and its archive stays sealed', async t => {
    const srv = await startServer(t);
    const originalId = await begin(srv);
    const opening = await getView(srv, originalId);
    await playTurn(srv, originalId);
    await forfeit(srv, originalId);

    const archive = await call(srv.url, 'GET', `/archive/${originalId}`);
    assert.equal(archive.status, 200, JSON.stringify(archive.data));
    assert.equal(archive.data.verified, true);
    assert.deepEqual(archive.data.restart, { fromBeginning: true, fromSave: false, savedTurn: null, savedAct: null });
    const endingBefore = archive.data.chronicle.ending;
    const listed = await call(srv.url, 'GET', '/archive');
    assert.deepEqual(listed.data.items.find(item => item.id === originalId)?.restart, { fromBeginning: true, fromSave: false, savedTurn: null, savedAct: null });

    const archiveBytes = fingerprint(archiveDir(srv.bkRoot, originalId));
    const rowBefore = structuredClone(readRegister(srv.bkRoot).campaigns[originalId]);

    // Nothing starts without an explicit confirmation.
    const unconfirmed = await restart(srv, originalId, { from: 'beginning', requestId: 'restart-1' });
    assert.equal(unconfirmed.status, 400, JSON.stringify(unconfirmed.data));
    const notConfirmed = await restart(srv, originalId, { from: 'beginning', requestId: 'restart-1', confirm: false });
    assert.equal(notConfirmed.status, 400, JSON.stringify(notConfirmed.data));
    assert.equal(notConfirmed.data.error, 'confirm_required');

    // With no checkpoint, the saved point is refused and nothing is created.
    const noSave = await restart(srv, originalId, { from: 'save', requestId: 'restart-save', confirm: true });
    assert.equal(noSave.status, 409, JSON.stringify(noSave.data));
    assert.equal(noSave.data.error, 'no_save');
    assert.match(noSave.data.message, /play it again from the beginning/);

    const started = await restart(srv, originalId, { from: 'beginning', requestId: 'restart-1', confirm: true });
    assert.equal(started.status, 201, JSON.stringify(started.data));
    const copyId = started.data.id;
    assert.notEqual(copyId, originalId);
    assert.equal(started.data.sourceId, originalId);
    assert.equal(started.data.point, 'beginning');
    assert.equal(started.data.idempotent, false);

    // The copy is a fresh, playable adventure at the original opening.
    const copy = await getView(srv, copyId);
    assert.equal(copy.state.status, 'active');
    assert.equal(copy.state.turns.length, 0);
    assert.equal(copy.state.act, opening.state.act);
    assert.deepEqual(copy.state.choices.offered.map(choice => choice.id), opening.state.choices.offered.map(choice => choice.id));
    assert.equal(copy.frozen.restartedFrom.campaignId, originalId);
    assert.equal(copy.frozen.restartedFrom.point, 'beginning');
    assert.equal(copy.frozen.origin, undefined);
    assert.equal(copy.save.used, false, 'the copy has its own unspent save');
    assert.ok(copy.state.choices.offered.length > 0);

    // Its own family and dice: no link back into the original family.
    const copyRow = readRegister(srv.bkRoot).campaigns[copyId];
    assert.equal(copyRow.familyId ?? copyId, copyId);
    assert.equal(copyRow.restartedFrom.campaignId, originalId);
    assert.equal(copyRow.restartedFrom.point, 'beginning');
    const originalCampaign = JSON.parse(fs.readFileSync(path.join(archiveDir(srv.bkRoot, originalId), 'campaign.json'), 'utf8'));
    const copyCampaign = JSON.parse(fs.readFileSync(path.join(campaignDir(srv.bkRoot, copyId), 'campaign.json'), 'utf8'));
    assert.notEqual(copyCampaign.frozen.seedCommit, originalCampaign.frozen.seedCommit);

    // The copy plays on its own.
    await playTurn(srv, copyId);
    assert.equal((await getView(srv, copyId)).state.turns.length, 1);

    // The original record, ending and seal are byte for byte what they were.
    assert.deepEqual(fingerprint(archiveDir(srv.bkRoot, originalId)), archiveBytes);
    assert.equal(verifyArchive(srv.bkRoot, originalId).verified, true);
    assert.deepEqual(readRegister(srv.bkRoot).campaigns[originalId], rowBefore);
    const after = await call(srv.url, 'GET', `/archive/${originalId}`);
    assert.deepEqual(after.data.chronicle.ending, endingBefore);

    // Asking again with the same request returns the same copy, never a second one.
    const again = await restart(srv, originalId, { from: 'beginning', requestId: 'restart-1', confirm: true });
    assert.equal(again.status, 200, JSON.stringify(again.data));
    assert.equal(again.data.id, copyId);
    assert.equal(again.data.idempotent, true);
    const copies = Object.values(readRegister(srv.bkRoot).campaigns).filter(row => row.restartedFrom?.campaignId === originalId);
    assert.equal(copies.length, 1);

    // A different request is a deliberate second copy, also independent.
    const second = await restart(srv, originalId, { from: 'beginning', requestId: 'restart-2', confirm: true });
    assert.equal(second.status, 201, JSON.stringify(second.data));
    assert.notEqual(second.data.id, copyId);
    assert.deepEqual(fingerprint(archiveDir(srv.bkRoot, originalId)), archiveBytes);
});

test('a restart from the saved checkpoint copies the save without spending or changing it', async t => {
    const srv = await startServer(t);
    const originalId = await begin(srv, { name: 'Miso' });
    await playTurn(srv, originalId);
    await saveNow(srv, originalId, 'save-1');
    const saved = await getView(srv, originalId);
    const savedTurns = saved.state.turns.length;
    await playTurn(srv, originalId);
    await forfeit(srv, originalId);

    const familyBytes = sha256(familyRecordPath(srv.bkRoot, originalId));
    const slotBytes = fingerprint(familySlotDir(srv.bkRoot, originalId));
    const archiveBytes = fingerprint(archiveDir(srv.bkRoot, originalId));
    fs.mkdirSync(appearanceDir(srv.bkRoot, originalId), { recursive: true });
    fs.writeFileSync(path.join(appearanceDir(srv.bkRoot, originalId), 'colours.json'), '{"schema":"test"}\n');

    const archive = await call(srv.url, 'GET', `/archive/${originalId}`);
    assert.equal(archive.data.restart.fromSave, true);
    assert.equal(archive.data.restart.savedTurn, saved.state.turn);
    assert.equal(archive.data.restart.savedAct, saved.state.act);

    const started = await restart(srv, originalId, { from: 'save', requestId: 'restart-save', confirm: true });
    assert.equal(started.status, 201, JSON.stringify(started.data));
    const copyId = started.data.id;
    assert.equal(started.data.point, 'save');

    const copy = await getView(srv, copyId);
    assert.equal(copy.state.status, 'active');
    assert.equal(copy.state.turns.length, savedTurns, 'the copy opens at the saved checkpoint');
    assert.equal(copy.frozen.restartedFrom.point, 'save');
    assert.equal(copy.save.used, false, 'the copy is a new family with its own save');

    // The original family keeps its one save, unchanged, and can still load it.
    assert.equal(sha256(familyRecordPath(srv.bkRoot, originalId)), familyBytes);
    assert.deepEqual(fingerprint(familySlotDir(srv.bkRoot, originalId)), slotBytes);
    assert.deepEqual(fingerprint(archiveDir(srv.bkRoot, originalId)), archiveBytes);
    const afterArchive = await call(srv.url, 'GET', `/archive/${originalId}`);
    assert.equal(afterArchive.data.save.canLoad, true);

    // Personal appearance choices travel with the copy.
    assert.equal(fs.readFileSync(path.join(appearanceDir(srv.bkRoot, copyId), 'colours.json'), 'utf8'), '{"schema":"test"}\n');

    // Losing the copy seals it separately; the original archive is still untouched.
    await forfeit(srv, copyId);
    assert.equal(verifyArchive(srv.bkRoot, copyId).verified, true);
    assert.deepEqual(fingerprint(archiveDir(srv.bkRoot, originalId)), archiveBytes);

    // A copy of a copy still finds the true opening scene.
    const fromCopy = await restart(srv, copyId, { from: 'beginning', requestId: 'restart-copy', confirm: true });
    assert.equal(fromCopy.status, 201, JSON.stringify(fromCopy.data));
    assert.equal((await getView(srv, fromCopy.data.id)).state.turns.length, 0);
});

test('a Feral adventure lost to a full Doom clock keeps its defeat while a copy starts over', async t => {
    const srv = await startServer(t);
    const lostId = await begin(srv, { tier: 'feral', name: 'Ash' });
    await saveNow(srv, lostId, 'save-feral');
    const before = loadCampaign(srv.bkRoot, lostId);
    const doom = before.state.clocks.doom;
    commitEvents(srv.bkRoot, lostId, before.state, [
        { type: 'effects.applied', turn: before.state.turn, data: { stage: 'outcome', effects: [{ type: 'doom', value: doom.max - doom.now - 1 }] } },
    ], { campaign: before.campaign });
    for (let step = 0; step < 24; step += 1) {
        await testing.idle();
        const live = await call(srv.url, 'GET', `/campaigns/${lostId}`);
        if (live.status !== 200 || live.data.state.status !== 'active') break;
        const { phase, seq, advance } = live.data.state;
        if (phase === 'awaiting-advance') {
            // An act can close before Doom fills, so take the first advance and keep playing.
            const advanced = await call(srv.url, 'POST', `/campaigns/${lostId}/advance`, { seq, advanceId: advance.offers[0].id });
            assert.equal(advanced.status, 200, JSON.stringify(advanced.data));
        } else if (phase === 'awaiting-choice') {
            await playTurn(srv, lostId);
        } else {
            break;
        }
    }
    await testing.idle();
    const archive = await call(srv.url, 'GET', `/archive/${lostId}`);
    assert.equal(archive.status, 200, JSON.stringify(archive.data));
    const ending = archive.data.chronicle.ending;
    assert.ok(['defeat', 'death', 'broken'].includes(ending.class), JSON.stringify(ending));
    const archiveBytes = fingerprint(archiveDir(srv.bkRoot, lostId));
    const rowBefore = structuredClone(readRegister(srv.bkRoot).campaigns[lostId]);

    for (const from of ['beginning', 'save']) {
        const started = await restart(srv, lostId, { from, requestId: `feral-${from}`, confirm: true });
        assert.equal(started.status, 201, JSON.stringify(started.data));
        const copy = await getView(srv, started.data.id);
        assert.equal(copy.state.status, 'active');
        assert.equal(copy.frozen.tier, 'feral');
        assert.ok(copy.state.clocks.doom.now < copy.state.clocks.doom.max, 'the copy is not born lost');
    }
    assert.deepEqual(fingerprint(archiveDir(srv.bkRoot, lostId)), archiveBytes);
    assert.deepEqual((await call(srv.url, 'GET', `/archive/${lostId}`)).data.chronicle.ending, ending);
    assert.deepEqual(readRegister(srv.bkRoot).campaigns[lostId], rowBefore);
});

test('only sealed records restart, a damaged record is refused, and a full Hall asks which adventure waits', async t => {
    const srv = await startServer(t);
    const liveId = await begin(srv, { name: 'Live' });
    const notArchived = await restart(srv, liveId, { from: 'beginning', requestId: 'live', confirm: true });
    assert.equal(notArchived.status, 409, JSON.stringify(notArchived.data));
    assert.equal(notArchived.data.error, 'not_archived');

    const badPoint = await restart(srv, liveId, { from: 'middle', requestId: 'bad', confirm: true });
    assert.equal(badPoint.status, 400, JSON.stringify(badPoint.data));

    const lostId = await begin(srv, { name: 'Lost' });
    await forfeit(srv, lostId);
    for (let index = 1; index < MAX_ACTIVE_CAMPAIGNS; index += 1) await begin(srv, { name: `Filler ${index}` });

    const full = await restart(srv, lostId, { from: 'beginning', requestId: 'full', confirm: true });
    assert.equal(full.status, 409, JSON.stringify(full.data));
    assert.equal(full.data.error, 'choose_park');
    assert.ok(full.data.active.some(entry => entry.id === liveId));

    const wrongPark = await restart(srv, lostId, { from: 'beginning', requestId: 'full', confirm: true, park: lostId });
    assert.equal(wrongPark.status, 409, JSON.stringify(wrongPark.data));
    assert.equal(wrongPark.data.error, 'cannot_park');

    const parked = await restart(srv, lostId, { from: 'beginning', requestId: 'full', confirm: true, park: liveId });
    assert.equal(parked.status, 201, JSON.stringify(parked.data));
    assert.equal(parked.data.parkedId, liveId);
    assert.equal((await getView(srv, liveId)).state.parked, true);

    // A record whose bytes were altered after sealing never restarts.
    const chronicle = path.join(archiveDir(srv.bkRoot, lostId), 'chronicle.json');
    fs.appendFileSync(chronicle, ' ');
    const damaged = await restartArchivedCampaign(srv.bkRoot, { campaignId: lostId, from: 'beginning', requestId: 'damaged' })
        .then(() => null, error => error);
    assert.equal(damaged?.code, 'archive_damaged');
});

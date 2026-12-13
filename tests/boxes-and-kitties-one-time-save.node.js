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
import { archiveDir, familySlotManifestPath } from '../src/boxes-and-kitties/store/paths.js';

async function startServer(t) {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'neconyan-bk-save-'));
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
    return { base, accountRoot, url };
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

async function begin(srv, { tier = 'alley-cat', name = 'Pip', scenarioId = 'the-lantern-below' } = {}) {
    const res = await call(srv.url, 'POST', '/begin', {
        scenarioId,
        tier,
        length: 'short',
        character: { name, archetype: 'scout' },
        accept: true,
    });
    assert.equal(res.status, 201, JSON.stringify(res.data));
    await testing.idle();
    return { ...res.data, id: res.data.campaignId };
}

async function getView(srv, id) {
    await testing.idle();
    const res = await call(srv.url, 'GET', `/campaigns/${id}`);
    assert.equal(res.status, 200, JSON.stringify(res.data));
    return res.data;
}

function sha256(filePath) {
    return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

test('one-time save enforces single permanent slot, idempotency, and parallel double-save race protection', async t => {
    const srv = await startServer(t);
    const begun = await begin(srv);
    const id = begun.id;
    const view = await getView(srv, id);

    assert.equal(view.save.used, false);
    assert.equal(view.save.canSave, true);
    assert.equal(view.save.canLoad, false);

    // Parallel burst of 5 distinct save requests: exactly ONE succeeds, 4 get 409 save_used.
    const burst = await Promise.all([1, 2, 3, 4, 5].map(n => call(srv.url, 'POST', `/campaigns/${id}/save`, {
        seq: view.state.seq,
        revision: view.save.revision,
        requestId: `burst-${n}`,
        confirm: true,
    })));
    const successes = burst.filter(r => r.status === 201);
    const conflicts = burst.filter(r => r.status === 409);
    assert.equal(successes.length, 1, `expected 1 success, got ${JSON.stringify(burst.map(r => r.status))}`);
    assert.equal(conflicts.length, 4);
    for (const conflict of conflicts) {
        assert.ok(['save_used', 'stale_state'].includes(conflict.data.error), JSON.stringify(conflict.data));
    }

    const winnerReqId = `burst-${burst.findIndex(r => r.status === 201) + 1}`;
    // Exact replay of winning requestId is idempotent.
    const replay = await call(srv.url, 'POST', `/campaigns/${id}/save`, {
        seq: view.state.seq,
        revision: view.save.revision,
        requestId: winnerReqId,
        confirm: true,
    });
    assert.ok([200, 201].includes(replay.status), `expected 200 or 201, got ${replay.status}`);

    // Fresh requestId is permanently refused.
    const afterView = await getView(srv, id);
    assert.equal(afterView.save.used, true);
    assert.equal(afterView.save.canSave, false);
    assert.equal(afterView.save.canLoad, true);
    const second = await call(srv.url, 'POST', `/campaigns/${id}/save`, {
        seq: afterView.state.seq,
        revision: afterView.save.revision,
        requestId: 'second-attempt',
        confirm: true,
    });
    assert.equal(second.status, 409);
    assert.equal(second.data.error, 'save_used');
});

test('loading from live or archived run never mutates sealed archive, preserves committed dice draws, and keeps save permanently spent', async t => {
    const srv = await startServer(t);
    const begun = await begin(srv);
    const originalId = begun.id;
    const beforeSave = await getView(srv, originalId);

    const saved = await call(srv.url, 'POST', `/campaigns/${originalId}/save`, {
        seq: beforeSave.state.seq,
        revision: beforeSave.save.revision,
        requestId: 'save-1',
        confirm: true,
    });
    assert.equal(saved.status, 201, JSON.stringify(saved.data));

    // Play a turn after saving so we commit a family dice draw on turn 1.
    const choiceId = beforeSave.state.choices.offered[0].id;
    const played = await call(srv.url, 'POST', `/campaigns/${originalId}/choose`, {
        seq: beforeSave.state.seq,
        choiceId,
    });
    assert.equal(played.status, 202, JSON.stringify(played.data));
    await testing.idle();
    const afterTurn1 = await getView(srv, originalId);
    const originalRoll = afterTurn1.state.turns.at(-1)?.roll;

    // Forfeit so original run is archived & sealed.
    const forfeited = await call(srv.url, 'POST', `/campaigns/${originalId}/forfeit`, {
        seq: afterTurn1.state.seq,
        confirm: 'forfeit',
    });
    assert.equal(forfeited.status, 202, JSON.stringify(forfeited.data));
    await testing.idle();

    const bkRoot = path.join(srv.accountRoot, 'boxes-and-kitties');
    const origArchiveDir = archiveDir(bkRoot, originalId);
    const sealHashBefore = sha256(path.join(origArchiveDir, 'seal.json'));
    const chronicleHashBefore = sha256(path.join(origArchiveDir, 'chronicle.json'));
    const eventsHashBefore = sha256(path.join(origArchiveDir, 'events.jsonl'));

    // Archive exposes loadable save outside signed Chronicle.
    const archiveGet = await call(srv.url, 'GET', `/archive/${originalId}`);
    assert.equal(archiveGet.status, 200);
    assert.equal(archiveGet.data.save.used, true);
    assert.equal(archiveGet.data.save.canLoad, true);

    // Load from the archived run!
    const loaded = await call(srv.url, 'POST', `/campaigns/${originalId}/load`, {
        revision: archiveGet.data.save.revision,
        currentId: archiveGet.data.save.currentId,
        currentSeq: archiveGet.data.save.currentSeq,
        requestId: 'load-from-archive-1',
        confirm: true,
    });
    assert.equal(loaded.status, 201, JSON.stringify(loaded.data));
    const contId = loaded.data.id;
    assert.notEqual(contId, originalId);
    assert.equal(loaded.data.loadCount, 1);

    // Sealed original archive bytes are untouched & still verify cleanly!
    assert.equal(sha256(path.join(origArchiveDir, 'seal.json')), sealHashBefore);
    assert.equal(sha256(path.join(origArchiveDir, 'chronicle.json')), chronicleHashBefore);
    assert.equal(sha256(path.join(origArchiveDir, 'events.jsonl')), eventsHashBefore);
    const verifiedOrig = verifyArchive(bkRoot, originalId);
    assert.equal(verifiedOrig.verified, true, JSON.stringify(verifiedOrig));

    // Continuation run cannot save again (save stays permanently spent).
    const contView = await getView(srv, contId);
    assert.equal(contView.save.used, true);
    assert.equal(contView.save.canSave, false);
    assert.equal(contView.save.canLoad, true);
    const saveAgain = await call(srv.url, 'POST', `/campaigns/${contId}/save`, {
        seq: contView.state.seq,
        revision: contView.save.revision,
        requestId: 'save-again-on-cont',
        confirm: true,
    });
    assert.equal(saveAgain.status, 409);
    assert.equal(saveAgain.data.error, 'save_used');

    // Taking the same turn choice on the continuation uses the same committed family roll!
    const contPlay = await call(srv.url, 'POST', `/campaigns/${contId}/choose`, {
        seq: contView.state.seq,
        choiceId,
    });
    assert.equal(contPlay.status, 202, JSON.stringify(contPlay.data));
    const contAfterTurn1 = await getView(srv, contId);
    const contRoll = contAfterTurn1.state.turns.at(-1)?.roll;
    if (originalRoll !== undefined && originalRoll !== null) {
        assert.equal(contRoll, originalRoll, 'reloading must not allow fishing for a different dice roll');
    }

    // Loading a SECOND time while continuation is live closes it as continued-from-save and creates a 3rd run!
    const loaded2 = await call(srv.url, 'POST', `/campaigns/${contId}/load`, {
        revision: contAfterTurn1.save.revision,
        currentId: contAfterTurn1.save.currentId,
        currentSeq: contAfterTurn1.save.currentSeq,
        requestId: 'load-live-2',
        confirm: true,
    });
    assert.equal(loaded2.status, 201, JSON.stringify(loaded2.data));
    assert.equal(loaded2.data.loadCount, 2);
    const verifiedCont = verifyArchive(bkRoot, contId);
    assert.equal(verifiedCont.verified, true, JSON.stringify(verifiedCont));
    const contArch = await call(srv.url, 'GET', `/archive/${contId}`);
    assert.equal(contArch.status, 200);
    assert.equal(contArch.data.chronicle.closure, 'continued-from-save');
});

test('Ironcat save & load displays "Ironcat · Continued from save" and preserves Ironcat reroll ban', async t => {
    const srv = await startServer(t);
    const begun = await begin(srv, { tier: 'ironcat', name: 'Miso' });
    const view = await getView(srv, begun.id);

    const saved = await call(srv.url, 'POST', `/campaigns/${begun.id}/save`, {
        seq: view.state.seq,
        revision: view.save.revision,
        requestId: 'ironcat-save',
        confirm: true,
    });
    assert.equal(saved.status, 201, JSON.stringify(saved.data));
    const afterSave = await getView(srv, begun.id);

    const loaded = await call(srv.url, 'POST', `/campaigns/${begun.id}/load`, {
        revision: afterSave.save.revision,
        currentId: afterSave.save.currentId,
        currentSeq: afterSave.save.currentSeq,
        requestId: 'ironcat-load',
        confirm: true,
    });
    assert.equal(loaded.status, 201, JSON.stringify(loaded.data));

    const contView = await getView(srv, loaded.data.id);
    assert.equal(contView.frozen.tier, 'ironcat');
    assert.equal(contView.frozen.origin.continuedFromSave, true);
    assert.equal(contView.frozen.tierDisplayLabel, 'Ironcat · Continued from save');
    assert.equal(contView.save.tierDisplayLabel, 'Ironcat · Continued from save');

    // Rerolls stay blocked in Ironcat.
    const reroll = await call(srv.url, 'POST', `/campaigns/${loaded.data.id}/reroll`, {
        seq: contView.state.seq,
    });
    assert.ok(reroll.status >= 400 && reroll.status < 500, JSON.stringify(reroll.data));
});

test('full-Hall load enforces "Choose one active adventure to park" and Waiting/Resume flow', async t => {
    const srv = await startServer(t);
    // Create campaign A, save it, then forfeit it so it is archived with a loadable save.
    const campA = await begin(srv, { name: 'Alpha' });
    const viewA = await getView(srv, campA.id);
    const saveA = await call(srv.url, 'POST', `/campaigns/${campA.id}/save`, {
        seq: viewA.state.seq,
        revision: viewA.save.revision,
        requestId: 'save-a',
        confirm: true,
    });
    assert.equal(saveA.status, 201);
    const viewA2 = await getView(srv, campA.id);
    const forfeitA = await call(srv.url, 'POST', `/campaigns/${campA.id}/forfeit`, { seq: viewA2.state.seq, confirm: 'forfeit' });
    assert.equal(forfeitA.status, 202, JSON.stringify(forfeitA.data));
    await testing.idle();

    // Fill all 3 active Hall slots with B, C, D.
    const campB = await begin(srv, { name: 'Bravo' });
    const campC = await begin(srv, { name: 'Charlie' });
    const campD = await begin(srv, { name: 'Delta' });

    const archA = await call(srv.url, 'GET', `/archive/${campA.id}`);
    assert.equal(archA.status, 200);

    // Loading A without choosing a campaign to park returns 409 choose_park with the 3 active runs.
    const needPark = await call(srv.url, 'POST', `/campaigns/${campA.id}/load`, {
        revision: archA.data.save.revision,
        currentId: archA.data.save.currentId,
        currentSeq: archA.data.save.currentSeq,
        requestId: 'load-a-full',
        confirm: true,
    });
    assert.equal(needPark.status, 409, JSON.stringify(needPark.data));
    assert.equal(needPark.data.error, 'choose_park');
    assert.equal(needPark.data.active.length, 3);

    // Load A while choosing campB to park!
    const loadedA = await call(srv.url, 'POST', `/campaigns/${campA.id}/load`, {
        revision: archA.data.save.revision,
        currentId: archA.data.save.currentId,
        currentSeq: archA.data.save.currentSeq,
        requestId: 'load-a-park-b',
        confirm: true,
        park: campB.id,
    });
    assert.equal(loadedA.status, 201, JSON.stringify(loadedA.data));

    const ov = await call(srv.url, 'GET', '/overview');
    assert.equal(ov.status, 200);
    assert.equal(ov.data.active.length, 3);
    assert.equal(ov.data.parked.length, 1);
    assert.equal(ov.data.parked[0].id, campB.id);
    assert.ok(ov.data.active.some(row => row.id === loadedA.data.id));
    assert.ok(ov.data.active.some(row => row.id === campC.id));
    assert.ok(ov.data.active.some(row => row.id === campD.id));

    // Parked campaign B is readable, but rejects writes until activated.
    const viewB = await getView(srv, campB.id);
    assert.equal(viewB.state.parked, true);
    const blockedMove = await call(srv.url, 'POST', `/campaigns/${campB.id}/choose`, {
        seq: viewB.state.seq,
        choiceId: viewB.state.choices.offered[0].id,
    });
    assert.equal(blockedMove.status, 409);
    assert.equal(blockedMove.data.error, 'campaign_parked');

    // Activating B while Hall is full asks which adventure should wait, then succeeds when parking C!
    const actNeedPark = await call(srv.url, 'POST', `/campaigns/${campB.id}/activate`, {
        seq: viewB.state.seq,
        revision: viewB.save.revision,
        requestId: 'act-b-1',
    });
    assert.equal(actNeedPark.status, 409);
    assert.equal(actNeedPark.data.error, 'choose_park');

    const activated = await call(srv.url, 'POST', `/campaigns/${campB.id}/activate`, {
        seq: viewB.state.seq,
        revision: viewB.save.revision,
        requestId: 'act-b-2',
        park: campC.id,
    });
    assert.equal(activated.status, 200, JSON.stringify(activated.data));

    const ovAfter = await call(srv.url, 'GET', '/overview');
    assert.equal(ovAfter.data.active.length, 3);
    assert.equal(ovAfter.data.parked.length, 1);
    assert.equal(ovAfter.data.parked[0].id, campC.id);
});

test('tampered save stays permanently spent, and typed-title deletion removes the whole family and save', async t => {
    const srv = await startServer(t);
    const begun = await begin(srv, { name: 'Clover' });
    const view = await getView(srv, begun.id);

    const saved = await call(srv.url, 'POST', `/campaigns/${begun.id}/save`, {
        seq: view.state.seq,
        revision: view.save.revision,
        requestId: 'save-tamper',
        confirm: true,
    });
    assert.equal(saved.status, 201);

    // Tamper with the signed save manifest on disk.
    const manifestPath = familySlotManifestPath(path.join(srv.accountRoot, 'boxes-and-kitties'), begun.id);
    fs.writeFileSync(manifestPath, '{"schema":"tampered"}\n');

    const damagedView = await getView(srv, begun.id);
    assert.equal(damagedView.save.used, true);
    assert.equal(damagedView.save.damaged, true);
    assert.equal(damagedView.save.canSave, false);
    assert.equal(damagedView.save.canLoad, false);

    // Neither save nor load can bypass the damaged receipt.
    const trySave = await call(srv.url, 'POST', `/campaigns/${begun.id}/save`, {
        seq: damagedView.state.seq,
        revision: damagedView.save.revision,
        requestId: 'try-resave',
        confirm: true,
    });
    assert.equal(trySave.status, 409);
    assert.equal(trySave.data.error, 'save_used');

    const tryLoad = await call(srv.url, 'POST', `/campaigns/${begun.id}/load`, {
        revision: damagedView.save.revision,
        currentId: damagedView.save.currentId,
        currentSeq: damagedView.save.currentSeq,
        requestId: 'try-load-damaged',
        confirm: true,
    });
    assert.equal(tryLoad.status, 409);
    assert.equal(tryLoad.data.error, 'save_damaged');

    // Typed-title deletion removes the campaign and its family save completely.
    const removed = await call(srv.url, 'DELETE', `/campaigns/${begun.id}`, {
        confirm: damagedView.title,
    });
    assert.equal(removed.status, 200, JSON.stringify(removed.data));
    assert.equal(fs.existsSync(manifestPath), false);
});

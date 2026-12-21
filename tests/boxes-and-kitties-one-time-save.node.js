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
import { archiveDir, campaignDir, campaignsDir, familyDrawsPath, familySlotManifestPath, loadIntentPath } from '../src/boxes-and-kitties/store/paths.js';
import { armCrash, disarmCrashes } from '../src/boxes-and-kitties/store/crash-points.js';
import { commitEvents, loadCampaign } from '../src/boxes-and-kitties/store/campaign-store.js';
import { canSaveState, readFamily, withFamilyLock } from '../src/boxes-and-kitties/store/saves.js';
import { campaignLockKey, isLocked } from '../src/boxes-and-kitties/store/lock.js';
import { campaignAssetUrl } from '../src/boxes-and-kitties/art/store.js';
import { battleRoll } from '../src/boxes-and-kitties/rules/battle-math.js';
import { rollFor } from '../src/boxes-and-kitties/rules/dice.js';
import { MAX_ACTIVE_CAMPAIGNS } from '../src/boxes-and-kitties/rules/constants.js';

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

    // Fill every active Hall slot: B, C, then as many more as the Hall holds.
    assert.equal(MAX_ACTIVE_CAMPAIGNS, 12, 'the Hall holds twelve open campaigns, not the old three');
    const campB = await begin(srv, { name: 'Bravo' });
    const campC = await begin(srv, { name: 'Charlie' });
    const campD = await begin(srv, { name: 'Delta' });
    const fillers = [];
    for (let index = 3; index < MAX_ACTIVE_CAMPAIGNS; index += 1) fillers.push(await begin(srv, { name: `Filler ${index}` }));
    const extra = await call(srv.url, 'POST', '/begin', {
        scenarioId: 'the-lantern-below', tier: 'alley-cat', length: 'short', character: { name: 'Echo', archetype: 'scout' }, accept: true,
    });
    assert.equal(extra.status, 409, JSON.stringify(extra.data));
    assert.equal(extra.data.error, 'too_many_active');
    assert.match(extra.data.message, /12 can be open at once/);

    const archA = await call(srv.url, 'GET', `/archive/${campA.id}`);
    assert.equal(archA.status, 200);

    // Loading A without choosing a campaign to park returns 409 choose_park with every active run.
    const needPark = await call(srv.url, 'POST', `/campaigns/${campA.id}/load`, {
        revision: archA.data.save.revision,
        currentId: archA.data.save.currentId,
        currentSeq: archA.data.save.currentSeq,
        requestId: 'load-a-full',
        confirm: true,
    });
    assert.equal(needPark.status, 409, JSON.stringify(needPark.data));
    assert.equal(needPark.data.error, 'choose_park');
    assert.equal(needPark.data.active.length, MAX_ACTIVE_CAMPAIGNS);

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
    assert.equal(ov.data.active.length, MAX_ACTIVE_CAMPAIGNS);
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
    assert.equal(ovAfter.data.active.length, MAX_ACTIVE_CAMPAIGNS);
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

function liveIds(srv) {
    const dir = campaignsDir(path.join(srv.accountRoot, 'boxes-and-kitties'));
    return fs.existsSync(dir) ? fs.readdirSync(dir).filter(name => /^[a-z2-7]{20}$/.test(name)) : [];
}

async function saveNow(srv, id, requestId = 'save-1') {
    const view = await getView(srv, id);
    const saved = await call(srv.url, 'POST', `/campaigns/${id}/save`, { seq: view.state.seq, revision: view.save.revision, requestId, confirm: true });
    assert.equal(saved.status, 201, JSON.stringify(saved.data));
    return getView(srv, id);
}

for (const point of ['load:after-rename', 'load:after-close', 'load:after-seal', 'load:after-family']) {
    test(`a load cut at ${point} finishes on restart with one live run, one load and the same id on retry`, async t => {
        t.after(() => disarmCrashes());
        const srv = await startServer(t);
        const begun = await begin(srv);
        const view = await saveNow(srv, begun.id);
        const body = { revision: view.save.revision, currentId: view.save.currentId, currentSeq: view.save.currentSeq, requestId: 'load-cut', confirm: true };

        armCrash(point);
        const cut = await call(srv.url, 'POST', `/campaigns/${begun.id}/load`, body);
        assert.equal(cut.status, 500, JSON.stringify(cut.data));
        disarmCrashes();
        testing.restart();

        const overview = await call(srv.url, 'GET', '/overview');
        assert.equal(overview.status, 200, JSON.stringify(overview.data));
        const bkRoot = path.join(srv.accountRoot, 'boxes-and-kitties');
        const live = liveIds(srv);
        assert.equal(live.length, 1, `one playable run, got ${live.join(', ')}`);
        assert.notEqual(live[0], begun.id);
        assert.ok(fs.existsSync(archiveDir(bkRoot, begun.id)), 'the predecessor is sealed');
        assert.equal(fs.existsSync(loadIntentPath(bkRoot, begun.id)), false);
        const family = readFamily(bkRoot, begun.id);
        assert.equal(family.loadCount, 1);
        assert.equal(family.currentId, live[0]);
        assert.equal(family.revision, view.save.revision + 1);

        const retry = await call(srv.url, 'POST', `/campaigns/${begun.id}/load`, body);
        assert.equal(retry.status, 200, JSON.stringify(retry.data));
        assert.equal(retry.data.id, live[0]);
        assert.equal(retry.data.idempotent, true);
        assert.equal(readFamily(bkRoot, begun.id).loadCount, 1);
        assert.deepEqual(liveIds(srv), live);
    });
}

test('loading through an archived record checks the live continuation it will close', async t => {
    const srv = await startServer(t);
    const a = await begin(srv);
    const afterSave = await saveNow(srv, a.id);
    const first = await call(srv.url, 'POST', `/campaigns/${a.id}/load`, {
        revision: afterSave.save.revision, currentId: afterSave.save.currentId, currentSeq: afterSave.save.currentSeq, requestId: 'load-b', confirm: true,
    });
    assert.equal(first.status, 201, JSON.stringify(first.data));
    const b = first.data.id;

    // The archived row and its save summary name the live continuation.
    const fromArchive = await call(srv.url, 'GET', `/campaigns/${a.id}/save`);
    assert.equal(fromArchive.status, 200);
    assert.equal(fromArchive.data.liveId, b);
    assert.equal(fromArchive.data.currentId, b);
    const bView = await getView(srv, b);
    assert.equal(fromArchive.data.currentSeq, bView.state.seq);
    const archived = await call(srv.url, 'GET', '/archive');
    assert.equal(archived.data.items.find(item => item.id === a.id).save.liveSeq, bView.state.seq);

    // B moves on while the prompt is open: the old confirmation is refused.
    const played = await call(srv.url, 'POST', `/campaigns/${b}/choose`, { seq: bView.state.seq, choiceId: bView.state.choices.offered[0].id });
    assert.equal(played.status, 202, JSON.stringify(played.data));
    const stale = await call(srv.url, 'POST', `/campaigns/${a.id}/load`, {
        revision: fromArchive.data.revision, currentId: b, currentSeq: fromArchive.data.currentSeq, requestId: 'load-stale', confirm: true,
    });
    assert.equal(stale.status, 409, JSON.stringify(stale.data));
    assert.equal(stale.data.error, 'stale_state');
    const noSeq = await call(srv.url, 'POST', `/campaigns/${a.id}/load`, {
        revision: fromArchive.data.revision, currentId: b, currentSeq: null, requestId: 'load-no-seq', confirm: true,
    });
    assert.equal(noSeq.status, 409, JSON.stringify(noSeq.data));
    assert.deepEqual(liveIds(srv), [b], 'B is still the playable run');
    assert.equal((await getView(srv, b)).state.status, 'active');

    const fresh = await call(srv.url, 'GET', `/campaigns/${a.id}/save`);
    const loaded = await call(srv.url, 'POST', `/campaigns/${a.id}/load`, {
        revision: fresh.data.revision, currentId: fresh.data.currentId, currentSeq: fresh.data.currentSeq, requestId: 'load-c', confirm: true,
    });
    assert.equal(loaded.status, 201, JSON.stringify(loaded.data));
    assert.deepEqual(liveIds(srv), [loaded.data.id]);
    assert.ok(fs.existsSync(archiveDir(path.join(srv.accountRoot, 'boxes-and-kitties'), b)));
});

test('a roll committed just before its family draw was recorded still binds the next continuation', async t => {
    const srv = await startServer(t);
    const a = await begin(srv);
    const view = await saveNow(srv, a.id);
    const choiceId = view.state.choices.offered.find(choice => Number.isInteger(choice.target))?.id ?? view.state.choices.offered[0].id;
    const played = await call(srv.url, 'POST', `/campaigns/${a.id}/choose`, { seq: view.state.seq, choiceId });
    assert.equal(played.status, 202, JSON.stringify(played.data));
    const afterTurn = await getView(srv, a.id);
    const roll = afterTurn.state.turns.at(-1)?.roll;
    assert.ok(Number.isInteger(roll), 'the turn rolled');

    // As if the process stopped between commitEvents and recordFamilyDraws.
    const bkRoot = path.join(srv.accountRoot, 'boxes-and-kitties');
    fs.rmSync(familyDrawsPath(bkRoot, a.id), { force: true });

    const loaded = await call(srv.url, 'POST', `/campaigns/${a.id}/load`, {
        revision: afterTurn.save.revision, currentId: afterTurn.save.currentId, currentSeq: afterTurn.save.currentSeq, requestId: 'load-after-cut', confirm: true,
    });
    assert.equal(loaded.status, 201, JSON.stringify(loaded.data));
    const draws = JSON.parse(fs.readFileSync(familyDrawsPath(bkRoot, a.id), 'utf8')).draws;
    assert.ok(Object.values(draws).some(entry => entry.roll === roll && entry.sourceRunId === a.id), 'the draw was rebuilt from the log');
    const cont = await getView(srv, loaded.data.id);
    const replayed = await call(srv.url, 'POST', `/campaigns/${loaded.data.id}/choose`, { seq: cont.state.seq, choiceId });
    assert.equal(replayed.status, 202, JSON.stringify(replayed.data));
    assert.equal((await getView(srv, loaded.data.id)).state.turns.at(-1)?.roll, roll);
});

test('battle draws reuse the family draw for the same turn and slot and record every new one', () => {
    const committed = { '4:battle:2:check:pc': { roll: 17, sourceRunId: 'aaaaaaaaaaaaaaaaaaaa' } };
    const ctxA = { seed: 'a'.repeat(64), campaignId: 'bbbbbbbbbbbbbbbbbbbb', turn: 4, committedDraws: committed, draws: {} };
    const ctxB = { seed: 'c'.repeat(64), campaignId: 'dddddddddddddddddddd', turn: 4, committedDraws: committed, draws: {} };
    assert.equal(battleRoll(ctxA, 2, 'check', 'pc'), 17);
    assert.equal(battleRoll(ctxB, 2, 'check', 'pc'), 17, 'a different seed and run still get the committed draw');
    assert.deepEqual(ctxA.draws, {}, 'a reused draw is not recorded again');
    const fresh = battleRoll(ctxA, 3, 'enemy', 'foe-1');
    assert.equal(fresh, rollFor(ctxA.seed, ctxA.campaignId, 4, 'battle:3:enemy:foe-1'));
    assert.deepEqual(ctxA.draws, { '4:battle:3:enemy:foe-1': fresh });
    assert.equal(battleRoll({ seed: ctxA.seed, campaignId: ctxA.campaignId, turn: 4 }, 3, 'enemy', 'foe-1'), fresh, 'plain rolls are unchanged');
});

test('the one save waits while the hero is talking with someone, as it does in a battle', () => {
    const settled = { status: 'active', mode: 'exploration', phase: 'awaiting-choice', opening: { turn: 1 }, adventure: null };
    assert.deepEqual(canSaveState(settled), { ok: true, reason: null });
    assert.deepEqual(canSaveState({ ...settled, mode: 'battle' }), { ok: false, reason: 'in_battle' });
    assert.deepEqual(canSaveState({ ...settled, mode: 'dialogue' }), { ok: false, reason: 'in_dialogue' });
    assert.deepEqual(canSaveState({ ...settled, adventure: { talk: { npc: 'ada', patience: 3 } } }), { ok: false, reason: 'in_dialogue' });
    assert.deepEqual(canSaveState({ ...settled, adventure: { talk: null } }), { ok: true, reason: null });
});

test('a continuation points every campaign artwork slot at its own copy', async t => {
    const srv = await startServer(t);
    const a = await begin(srv);
    const bkRoot = path.join(srv.accountRoot, 'boxes-and-kitties');
    const assetId = 'portrait-01';
    const assetFile = path.join(campaignDir(bkRoot, a.id), 'assets', `${assetId}.png`);
    fs.mkdirSync(path.dirname(assetFile), { recursive: true });
    fs.writeFileSync(assetFile, Buffer.from('png-bytes'));
    const loadedA = loadCampaign(bkRoot, a.id);
    commitEvents(bkRoot, a.id, loadedA.state, [{
        type: 'asset.assigned',
        data: { slot: 'scene', asset: { assetId, url: campaignAssetUrl(a.id, assetId), kind: 'background', source: 'upload' } },
    }], { campaign: loadedA.campaign });
    const view = await saveNow(srv, a.id);
    // The original is unassigned and removed from the live run after saving.
    fs.rmSync(assetFile);

    const loaded = await call(srv.url, 'POST', `/campaigns/${a.id}/load`, {
        revision: view.save.revision, currentId: view.save.currentId, currentSeq: view.save.currentSeq, requestId: 'load-art', confirm: true,
    });
    assert.equal(loaded.status, 201, JSON.stringify(loaded.data));
    const b = loaded.data.id;
    const expected = campaignAssetUrl(b, assetId);
    assert.equal(loadCampaign(bkRoot, b).state.assets.scene.url, expected, 'the first event records the new run');
    assert.ok(fs.existsSync(path.join(campaignDir(bkRoot, b), 'assets', `${assetId}.png`)));
    assert.equal((await getView(srv, b)).art.sceneBg, expected);

    // An older continuation that still names the previous run is projected onto its own copy.
    const loadedB = loadCampaign(bkRoot, b);
    commitEvents(bkRoot, b, loadedB.state, [{
        type: 'asset.assigned',
        data: { slot: 'scene', asset: { assetId, url: campaignAssetUrl(a.id, assetId), kind: 'background', source: 'upload' } },
    }], { campaign: loadedB.campaign });
    testing.restart();
    assert.equal((await getView(srv, b)).art.sceneBg, expected);
});

test('a save waiting for its family lock copies the state it checked, not one a turn moved past', async t => {
    const srv = await startServer(t);
    const a = await begin(srv);
    const view = await getView(srv, a.id);
    const bkRoot = path.join(srv.accountRoot, 'boxes-and-kitties');
    let release;
    const held = withFamilyLock(bkRoot, a.id, () => new Promise(resolve => { release = resolve; }));
    const saving = call(srv.url, 'POST', `/campaigns/${a.id}/save`, { seq: view.state.seq, revision: view.save.revision, requestId: 'save-held', confirm: true });
    for (let i = 0; i < 200 && !isLocked(campaignLockKey(bkRoot, a.id)); i++) await new Promise(resolve => setTimeout(resolve, 5));
    assert.ok(isLocked(campaignLockKey(bkRoot, a.id)), 'the save holds the run while it waits');
    const playing = call(srv.url, 'POST', `/campaigns/${a.id}/choose`, { seq: view.state.seq, choiceId: view.state.choices.offered[0].id });
    await new Promise(resolve => setTimeout(resolve, 50));
    release();
    await held;
    const saved = await saving;
    assert.equal(saved.status, 201, JSON.stringify(saved.data));
    const played = await playing;
    assert.equal(played.status, 202, JSON.stringify(played.data));

    const slot = path.dirname(familySlotManifestPath(bkRoot, a.id));
    const manifest = JSON.parse(fs.readFileSync(path.join(slot, 'manifest.json'), 'utf8'));
    const slotState = JSON.parse(fs.readFileSync(path.join(slot, 'state.json'), 'utf8'));
    const slotTurns = JSON.parse(fs.readFileSync(path.join(slot, 'turns.json'), 'utf8'));
    assert.equal(manifest.seq, view.state.seq);
    assert.equal(slotState.seq, view.state.seq);
    assert.equal(slotTurns.resolvedTurns, 0, 'the turn committed after the save is not in its history');
});

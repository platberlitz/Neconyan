import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import express from 'express';

import {
    beginCampaign,
    choose,
    forfeit,
    getCampaignSave,
    loadCampaignFromSave,
    saveCampaignOnce,
    setTable,
    generateCampaignArtAsset,
    getArchive,
    getCampaign,
    listCampaignArtAssets,
    overview,
    removeArchive,
    removeCampaign,
    subscribeCampaignStream,
    testing,
} from '../src/boxes-and-kitties/service.js';
import { router } from '../src/endpoints/boxes-and-kitties.js';
import {
    appearanceDir,
    archiveDir,
    campaignDir,
    familyRecordPath,
    checkpointPath,
    deletionIntentPath,
    deletionQuarantineDir,
    featureRoot,
} from '../src/boxes-and-kitties/store/paths.js';
import { loadCampaign } from '../src/boxes-and-kitties/store/campaign-store.js';
import { readRegister, writeRegister } from '../src/boxes-and-kitties/store/register.js';
import { recoverAccount } from '../src/boxes-and-kitties/store/recover.js';
import { writeCheckpoint } from '../src/boxes-and-kitties/store/checkpoints.js';
import { listDeleteIntents, readDeleteIntent, writeDeleteIntent } from '../src/boxes-and-kitties/store/delete.js';
import { saveCampaignAsset } from '../src/boxes-and-kitties/art/store.js';

const TINY_PNG = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC',
    'base64',
);

const QIG_READY_SETTINGS = {
    enabled: true,
    provider: 'gptimage',
    gptImageApiKey: 'test-key',
    model: 'gpt-image-1',
};

function makeAccount(t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bk-delete-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    return dir;
}

async function createLiveCampaign(root, name = 'Tamsin') {
    const res = await beginCampaign(root, {
        scenarioId: 'crown-of-thistles',
        tier: 'alley-cat',
        length: 'short',
        character: { name, archetype: 'scout' },
        accept: true,
    });
    await testing.idle();
    const camp = res.body.campaign;
    return {
        ...camp,
        title: camp.title || camp.frozen?.title || res.body.state?.title || '',
    };
}

async function startServer(t, accountRoot) {
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
        req.user = { directories: { root: accountRoot } };
        next();
    });
    app.use('/api/boxes-and-kitties', router);
    const server = http.createServer(app);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    t.after(() => new Promise(resolve => server.close(resolve)));
    return `http://127.0.0.1:${port}/api/boxes-and-kitties`;
}

async function apiCall(baseUrl, method, route, body = null) {
    const res = await fetch(`${baseUrl}${route}`, {
        method,
        headers: body ? { 'Content-Type': 'application/json' } : {},
        body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    return { status: res.status, data: text ? JSON.parse(text) : null };
}

test('deleting an active campaign requires exact title confirmation and removes all files + checkpoints + assets', async t => {
    const root = makeAccount(t);
    const bkRoot = featureRoot(root);
    const campaign = await createLiveCampaign(root, 'Pip');
    const title = campaign.title;
    assert.ok(title.length > 0, 'campaign title should be non-empty');

    // Seed campaign-owned artwork and a checkpoint file to prove both are cleaned up.
    saveCampaignAsset(bkRoot, campaign.id, {
        kind: 'background',
        source: 'upload',
        bytes: Buffer.from('fake-webp-bytes'),
        width: 16,
        height: 16,
        sha256: 'deadbeef',
        label: 'Test art',
    });
    writeCheckpoint(bkRoot, campaign.id, {
        jobId: 'bkjob_del_test',
        kind: 'turn',
        baseSeq: 1,
        parts: { narration: { text: 'draft' } },
    });
    assert.ok(fs.existsSync(campaignDir(bkRoot, campaign.id)));
    assert.ok(fs.existsSync(checkpointPath(bkRoot, campaign.id)));

    // Wrong title confirmation is rejected cleanly.
    await assert.rejects(
        () => removeCampaign(root, campaign.id, { confirm: 'Wrong Title' }),
        err => err.status === 400 && err.code === 'confirm_mismatch',
    );
    assert.ok(fs.existsSync(campaignDir(bkRoot, campaign.id)));

    // Subscribe to SSE bus before deleting to confirm 'removed' frame fires.
    const events = [];
    const unsub = subscribeCampaignStream(root, campaign.id, frame => events.push(frame));
    t.after(unsub);

    // Exact title confirmation succeeds.
    const removed = await removeCampaign(root, campaign.id, { confirm: title });
    assert.equal(removed.removed, true);
    assert.equal(removed.id, campaign.id);
    assert.equal(removed.status, 'active');

    assert.equal(fs.existsSync(campaignDir(bkRoot, campaign.id)), false);
    assert.equal(fs.existsSync(checkpointPath(bkRoot, campaign.id)), false);
    assert.equal(fs.existsSync(deletionIntentPath(bkRoot, campaign.id)), false);
    assert.equal(fs.existsSync(deletionQuarantineDir(bkRoot, campaign.id)), false);

    // Register holds a tombstone; overview excludes it; subsequent reads return 410 campaign_removed.
    const register = readRegister(bkRoot);
    assert.equal(register.campaigns[campaign.id].status, 'removed');
    assert.equal(register.campaigns[campaign.id].removedFromDevice, true);

    const hall = await overview(root);
    assert.equal(hall.active.some(c => c.id === campaign.id), false);
    assert.equal((hall.archived ?? []).some(c => c.id === campaign.id), false);

    await assert.rejects(
        () => getCampaign(root, campaign.id),
        err => err.status === 410 && err.code === 'campaign_removed',
    );
    await assert.rejects(
        () => listCampaignArtAssets(root, campaign.id),
        err => err.status === 410 && err.code === 'campaign_removed',
    );
    assert.ok(events.some(e => e.event === 'removed' || e.type === 'removed'));
});

test('deleting an active campaign cancels in-flight background QIG work before purging', async t => {
    const root = makeAccount(t);
    const bkRoot = featureRoot(root);
    const campaign = await createLiveCampaign(root, 'Mallow');

    let qigAborted = false;
    let qigStarted;
    const startedPromise = new Promise(resolve => { qigStarted = resolve; });

    await generateCampaignArtAsset(root, campaign.id, {
        kind: 'background',
        slot: 'scene',
        backgroundJob: true,
    }, {
        settingsOverride: QIG_READY_SETTINGS,
        qigRunner: async ({ signal }) => {
            qigStarted();
            await new Promise((resolve, reject) => {
                signal?.addEventListener('abort', () => {
                    qigAborted = true;
                    const err = new Error('aborted');
                    err.code = 'aborted';
                    reject(err);
                }, { once: true });
                setTimeout(() => resolve({ bytes: TINY_PNG }), 5000);
            });
            return { bytes: TINY_PNG };
        },
    });
    await startedPromise;

    const result = await removeCampaign(root, campaign.id, { confirm: campaign.title });
    assert.equal(result.removed, true);
    assert.equal(qigAborted, true);
    assert.equal(fs.existsSync(campaignDir(bkRoot, campaign.id)), false);
});

test('deleting an archived campaign requires exact title confirmation and tombstones it cleanly', async t => {
    const root = makeAccount(t);
    const bkRoot = featureRoot(root);
    const campaign = await createLiveCampaign(root, 'Clover');
    const loaded = loadCampaign(bkRoot, campaign.id);

    await forfeit(root, campaign.id, { seq: loaded.state.seq, confirm: 'forfeit' });
    await testing.idle();
    assert.ok(fs.existsSync(archiveDir(bkRoot, campaign.id)));

    // Wrong confirmation on archive fails.
    await assert.rejects(
        () => removeArchive(root, campaign.id, { confirm: 'not the title' }),
        err => err.status === 400 && err.code === 'confirm_mismatch',
    );
    assert.ok(fs.existsSync(archiveDir(bkRoot, campaign.id)));

    // Exact title via removeCampaign works for archived campaigns too.
    const removed = await removeCampaign(root, campaign.id, {
        confirm: campaign.title,
        status: 'archived',
    });
    assert.equal(removed.removed, true);
    assert.equal(removed.status, 'archived');
    assert.equal(fs.existsSync(archiveDir(bkRoot, campaign.id)), false);

    await assert.rejects(
        () => getArchive(root, campaign.id),
        err => err.status === 410 && err.code === 'campaign_removed',
    );
});

test('crash recovery rolls forward an unfinished delete intent before pending-job scans or register rebuild', async t => {
    const root = makeAccount(t);
    const bkRoot = featureRoot(root);
    const campaign = await createLiveCampaign(root, 'Sorrel');

    // Seed a checkpoint and an unfinished delete intent as if the server crashed
    // right after writing the durable intent file before moving/deleting the campaign.
    writeCheckpoint(bkRoot, campaign.id, {
        jobId: 'bkjob_crash',
        kind: 'turn',
        baseSeq: 1,
        parts: { narration: { text: 'partial' } },
    });
    writeDeleteIntent(bkRoot, campaign.id, {
        title: campaign.title,
        status: 'active',
        createdAt: new Date().toISOString(),
    });
    assert.ok(fs.existsSync(campaignDir(bkRoot, campaign.id)));
    assert.ok(fs.existsSync(deletionIntentPath(bkRoot, campaign.id)));

    const report = recoverAccount(bkRoot);
    assert.ok(report.actions.some(a => a.id === campaign.id && a.action === 'completed-deletion'));
    assert.equal(fs.existsSync(campaignDir(bkRoot, campaign.id)), false);
    assert.equal(fs.existsSync(checkpointPath(bkRoot, campaign.id)), false);
    assert.equal(fs.existsSync(deletionIntentPath(bkRoot, campaign.id)), false);

    const register = readRegister(bkRoot);
    assert.equal(register.campaigns[campaign.id].status, 'removed');
});

test('HTTP DELETE /campaigns/:id and POST /campaigns/:id/remove enforce confirmation and status guards', async t => {
    const root = makeAccount(t);
    const baseUrl = await startServer(t, root);
    const liveA = await createLiveCampaign(root, 'Bramble');
    const liveB = await createLiveCampaign(root, 'Thistle');

    // Wrong title -> 400 confirm_mismatch
    const badConfirm = await apiCall(baseUrl, 'DELETE', `/campaigns/${liveA.id}`, { confirm: 'Nope' });
    assert.equal(badConfirm.status, 400);
    assert.equal(badConfirm.data.error, 'confirm_mismatch');

    // Wrong status guard -> 409 campaign_status_changed
    const badStatus = await apiCall(baseUrl, 'DELETE', `/campaigns/${liveA.id}`, {
        confirm: liveA.title,
        status: 'archived',
    });
    assert.equal(badStatus.status, 409);
    assert.equal(badStatus.data.error, 'campaign_status_changed');

    // Valid DELETE /campaigns/:id -> 200
    const okDelete = await apiCall(baseUrl, 'DELETE', `/campaigns/${liveA.id}`, {
        confirm: liveA.title,
        status: 'active',
    });
    assert.equal(okDelete.status, 200);
    assert.equal(okDelete.data.removed, true);

    // Subsequent GET returns 410 campaign_removed
    const afterGet = await apiCall(baseUrl, 'GET', `/campaigns/${liveA.id}`);
    assert.equal(afterGet.status, 410);
    assert.equal(afterGet.data.error, 'campaign_removed');

    // Valid POST /campaigns/:id/remove -> 200
    const okPost = await apiCall(baseUrl, 'POST', `/campaigns/${liveB.id}/remove`, {
        confirm: liveB.title,
    });
    assert.equal(okPost.status, 200);
    assert.equal(okPost.data.removed, true);
});

async function saveAndLoad(root, id, requestId) {
    const save = await getCampaignSave(root, id);
    const loaded = await loadCampaignFromSave(root, id, {
        confirm: true, revision: save.revision, currentId: save.currentId, currentSeq: save.currentSeq, requestId,
    });
    await testing.idle();
    return loaded.body.id;
}

async function familyOfTwo(root, name) {
    const a = await createLiveCampaign(root, name);
    const state = loadCampaign(featureRoot(root), a.id).state;
    await saveCampaignOnce(root, a.id, { confirm: true, seq: state.seq, requestId: `save-${name}` });
    const b = await saveAndLoad(root, a.id, `load-${name}`);
    return { a, b };
}

test('deleting an archived Chronicle names and checks the live continuation it also removes', async t => {
    const root = makeAccount(t);
    const bkRoot = featureRoot(root);
    const { a, b } = await familyOfTwo(root, 'Juniper');
    const scope = await getCampaignSave(root, a.id);
    assert.equal(scope.liveId, b);
    assert.equal(scope.chronicles, 1);
    assert.equal(scope.used, true);

    // A confirmation that does not name the live run is refused before anything is cancelled.
    await assert.rejects(() => removeArchive(root, a.id, { confirm: a.title }), err => err.status === 409 && err.code === 'stale_family');
    // B moves on while the prompt is open.
    const bView = await getCampaign(root, b);
    await setTable(root, b, { seq: bView.state.seq, writeForPlayer: true });
    await assert.rejects(
        () => removeArchive(root, a.id, { confirm: a.title, revision: scope.revision, liveId: scope.liveId, liveSeq: scope.liveSeq }),
        err => err.code === 'stale_family',
    );
    assert.ok(fs.existsSync(archiveDir(bkRoot, a.id)), 'the Chronicle is still readable');
    const bAfter = await getCampaign(root, b);
    await choose(root, b, { seq: bAfter.state.seq, choiceId: bAfter.state.choices.offered[0].id });
    await testing.idle();
    assert.ok((await getCampaign(root, b)).state.seq > bAfter.state.seq, 'B is still playable');

    // A third run loaded in another tab changes the family revision and live run.
    const before = await getCampaignSave(root, a.id);
    const c = await saveAndLoad(root, a.id, 'load-c');
    await assert.rejects(
        () => removeArchive(root, a.id, { confirm: a.title, revision: before.revision, liveId: before.liveId, liveSeq: before.liveSeq }),
        err => err.code === 'stale_family',
    );
    assert.ok(fs.existsSync(campaignDir(bkRoot, c)));

    const fresh = await getCampaignSave(root, a.id);
    assert.equal(fresh.liveId, c);
    assert.equal(fresh.chronicles, 2);
    const removed = await removeArchive(root, a.id, { confirm: a.title, revision: fresh.revision, liveId: fresh.liveId, liveSeq: fresh.liveSeq });
    assert.deepEqual(removed.removedIds, [a.id, b, c].sort());
    for (const id of [a.id, b, c]) {
        assert.equal(fs.existsSync(campaignDir(bkRoot, id)), false);
        assert.equal(fs.existsSync(archiveDir(bkRoot, id)), false);
    }
});

test('delete recovery reads earlier intents and finds family runs listed only in the register', async t => {
    const root = makeAccount(t);
    const bkRoot = featureRoot(root);
    const { a, b } = await familyOfTwo(root, 'Hazel');
    // Only the register rows still link B to the family.
    fs.rmSync(familyRecordPath(bkRoot, a.id));
    const register = readRegister(bkRoot);
    delete register.families;
    delete register.campaigns[b].continuedFromSave;
    delete register.campaigns[b].saveUsed;
    writeRegister(bkRoot, register);
    assert.equal(register.campaigns[b].familyId, a.id);

    fs.mkdirSync(path.dirname(deletionIntentPath(bkRoot, a.id)), { recursive: true });
    fs.writeFileSync(deletionIntentPath(bkRoot, a.id), JSON.stringify({
        schema: 'bk.delete-intent.v1', id: a.id, familyId: a.id, kind: 'archived', title: a.title, requestedAt: '2026-12-01T10:00:00.000Z', seq: null, status: 'archived',
    }));
    const intent = readDeleteIntent(bkRoot, a.id);
    assert.equal(intent.familyId, a.id);
    assert.equal(intent.kind, 'archived');
    assert.equal(intent.requestedAt, '2026-12-01T10:00:00.000Z');
    assert.equal(listDeleteIntents(bkRoot)[0].kind, 'archived');

    testing.restart();
    const report = recoverAccount(bkRoot);
    assert.ok(report.actions.some(action => action.id === a.id && action.action === 'completed-deletion'));
    assert.equal(fs.existsSync(campaignDir(bkRoot, b)), false, 'the live continuation was found from its register row');
    assert.equal(readRegister(bkRoot).campaigns[b].status, 'removed');
    assert.equal(fs.existsSync(deletionIntentPath(bkRoot, a.id)), false);
});

test('deleting a family removes its saved look and colours but keeps another family\'s', async t => {
    const root = makeAccount(t);
    const bkRoot = featureRoot(root);
    const { a } = await familyOfTwo(root, 'Fennel');
    const other = await createLiveCampaign(root, 'Bryony');
    for (const id of [a.id, other.id]) {
        fs.mkdirSync(appearanceDir(bkRoot, id), { recursive: true });
        fs.writeFileSync(path.join(appearanceDir(bkRoot, id), 'look.json'), '{}');
        fs.writeFileSync(path.join(appearanceDir(bkRoot, id), 'colours.json'), '{}');
    }
    const scope = await getCampaignSave(root, a.id);
    await removeArchive(root, a.id, { confirm: a.title, revision: scope.revision, liveId: scope.liveId, liveSeq: scope.liveSeq });
    assert.equal(fs.existsSync(appearanceDir(bkRoot, a.id)), false);
    assert.ok(fs.existsSync(path.join(appearanceDir(bkRoot, other.id), 'look.json')));
    assert.ok(fs.existsSync(path.join(appearanceDir(bkRoot, other.id), 'colours.json')));
});

test('a campaign marked for removal refuses choices, table settings and saves until released', async t => {
    const root = makeAccount(t);
    const bkRoot = featureRoot(root);
    const campaign = await createLiveCampaign(root, 'Wren');
    const view = await getCampaign(root, campaign.id);
    const seq = view.state.seq;
    testing.fenceCampaignWork(root, campaign.id, 'campaign_removed');
    try {
        const fenced = err => err.status === 409 && err.code === 'campaign_fenced';
        await assert.rejects(() => choose(root, campaign.id, { seq, choiceId: view.state.choices.offered[0].id }), fenced);
        await assert.rejects(() => setTable(root, campaign.id, { seq, writeForPlayer: true }), fenced);
        await assert.rejects(() => saveCampaignOnce(root, campaign.id, { confirm: true, seq, requestId: 'fenced-save' }), fenced);
        const state = loadCampaign(bkRoot, campaign.id).state;
        assert.equal(state.seq, seq);
        assert.equal(state.pending, null);
    } finally {
        testing.unfenceCampaignWork(root, campaign.id);
    }
    await choose(root, campaign.id, { seq, choiceId: view.state.choices.offered[0].id });
    await testing.idle();
    assert.ok(loadCampaign(bkRoot, campaign.id).state.seq > seq);
});

test('an open stream receives removed after earlier frames and then closes', async t => {
    const root = makeAccount(t);
    const baseUrl = await startServer(t, root);
    const campaign = await createLiveCampaign(root, 'Sage');
    let text = '';
    const ended = new Promise((resolve, reject) => {
        const request = http.get(`${baseUrl}/campaigns/${campaign.id}/stream`, response => {
            response.setEncoding('utf8');
            response.on('data', chunk => { text += chunk; });
            response.on('end', resolve);
        });
        request.on('error', reject);
        t.after(() => request.destroy());
    });
    const waitFor = async needle => {
        for (let i = 0; i < 200 && !text.includes(needle); i++) await new Promise(resolve => setTimeout(resolve, 10));
        assert.ok(text.includes(needle), `stream saw ${needle}`);
    };
    await waitFor('event: state');
    let seq = (await getCampaign(root, campaign.id)).state.seq;
    for (let i = 0; i < 2; i++) {
        await setTable(root, campaign.id, { seq, writeForPlayer: i === 0 });
        seq += 1;
    }
    await waitFor('id: 2');
    await removeCampaign(root, campaign.id, { confirm: campaign.title });
    await Promise.race([ended, new Promise((_resolve, reject) => setTimeout(() => reject(new Error('the stream stayed open')), 5000).unref())]);
    assert.match(text, /event: removed/);
});

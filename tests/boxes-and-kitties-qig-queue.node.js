import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
    BK_AUTO_ART_MAX,
    normaliseAutoArtSettings,
    prepareCampaignQigRequest,
} from '../src/boxes-and-kitties/art/qig.js';
import { createCampaignArtQueue } from '../src/boxes-and-kitties/art/queue.js';
import {
    assignCampaignAssetSlot,
    listCampaignAssets,
    saveCampaignAsset,
} from '../src/boxes-and-kitties/art/store.js';
import {
    beginCampaign,
    cancelCampaignArtJob,
    cancelCampaignWork,
    generateCampaignArtAsset,
    getCampaign,
    listCampaignArtJobs,
    testing,
    unfenceCampaignWork,
} from '../src/boxes-and-kitties/service.js';
import { loadCampaign } from '../src/boxes-and-kitties/store/campaign-store.js';
import { writeJsonAtomic } from '../src/boxes-and-kitties/store/files.js';
import { campaignFile, featureRoot } from '../src/boxes-and-kitties/store/paths.js';
import { router } from '../src/endpoints/boxes-and-kitties.js';

function makeAccount(t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bk-qig-queue-'));
    t.after(() => {
        fs.rmSync(dir, { recursive: true, force: true });
    });
    return dir;
}

async function begin(root, body) {
    const res = await beginCampaign(root, body);
    return res.body.campaign;
}

function tinyPngBuffer() {
    // Valid 1x1 magenta PNG (68 bytes).
    return Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==',
        'base64',
    );
}

const QIG_READY_SETTINGS = Object.freeze({
    enabled: true,
    provider: 'gptimage',
    gptImageKey: 'test-key',
    gptImageModel: 'gpt-image-1',
    size: '1024x1024',
});

function routeHarness(accountRoot) {
    return async function call(method, url, body = null) {
        let status = 200;
        let payload = null;
        const headers = {};
        const req = {
            method,
            url,
            path: url.split('?')[0],
            query: {},
            headers: {},
            body: body ?? {},
            user: {
                directories: { root: accountRoot },
                profile: { handle: 'tester' },
            },
            on() {},
        };
        const res = {
            status(code) { status = code; return res; },
            setHeader(k, v) { headers[k.toLowerCase()] = v; },
            getHeader(k) { return headers[k.toLowerCase()]; },
            json(data) { payload = data; return res; },
            send(data) { payload = data; return res; },
            end() { return res; },
        };
        await new Promise((resolve, reject) => {
            router.handle(req, res, err => (err ? reject(err) : resolve()));
            setImmediate(resolve);
        });
        return { status, body: payload, headers };
    };
}

test('normaliseAutoArtSettings enforces the owner-locked cap of 4 auto images per campaign', () => {
    assert.equal(BK_AUTO_ART_MAX, 4);
    assert.deepEqual(normaliseAutoArtSettings(), {
        backgrounds: false,
        sprites: false,
        limit: 4,
    });
    assert.deepEqual(normaliseAutoArtSettings({ backgrounds: true, sprites: true, limit: 99 }), {
        backgrounds: true,
        sprites: true,
        limit: 4,
    });
    assert.deepEqual(normaliseAutoArtSettings({ backgrounds: true, limit: 2 }), {
        backgrounds: true,
        sprites: false,
        limit: 2,
    });
    assert.deepEqual(normaliseAutoArtSettings({ backgrounds: true, limit: 0 }), {
        backgrounds: true,
        sprites: false,
        limit: 1,
    });
});

test('prepareCampaignQigRequest resolves slot actor & location prompt context and exact aspect size targets', async t => {
    const root = makeAccount(t);
    const created = await begin(root, {
        scenarioId: 'crown-of-thistles',
        tier: 'alley-cat',
        length: 'short',
        character: { name: 'Pip', archetype: 'scout' },
        accept: true,
    });
    await testing.idle();
    const bkRoot = featureRoot(root);

    const bgReq = prepareCampaignQigRequest({
        root: bkRoot,
        campaignId: created.id,
        kind: 'background',
        slot: 'scene',
        settingsOverride: QIG_READY_SETTINGS,
    });
    assert.equal(bgReq.kind, 'background');
    assert.equal(bgReq.settings.width, 1344);
    assert.equal(bgReq.settings.height, 768);
    assert.equal(bgReq.settings.aspectRatio, '16:9');
    assert.ok(bgReq.promptSpec.prompt.length > 20);

    const spriteReq = prepareCampaignQigRequest({
        root: bkRoot,
        campaignId: created.id,
        kind: 'sprite',
        slot: 'gm:neutral',
        settingsOverride: QIG_READY_SETTINGS,
    });
    assert.equal(spriteReq.kind, 'sprite');
    assert.equal(spriteReq.settings.width, 768);
    assert.equal(spriteReq.settings.height, 1152);
    assert.equal(spriteReq.settings.aspectRatio, '2:3');
    assert.match(spriteReq.promptSpec.prompt, /Beau|Bella|Narrator|Game Master/i);
});

test('background QIG queue runs non-blocking without blocking campaign reads or turns', async t => {
    const root = makeAccount(t);
    const png = tinyPngBuffer();
    const created = await begin(root, {
        scenarioId: 'crown-of-thistles',
        tier: 'alley-cat',
        length: 'short',
        character: { name: 'Mina', archetype: 'scout' },
        accept: true,
    });
    await testing.idle();

    let releaseImage = null;
    const gate = new Promise(resolve => { releaseImage = resolve; });
    const receivedSizes = [];

    const queued = await generateCampaignArtAsset(root, created.id, {
        kind: 'background',
        slot: 'scene',
        backgroundJob: true,
    }, {
        settingsOverride: QIG_READY_SETTINGS,
        qigRunner: async ({ settings }) => {
            receivedSizes.push(`${settings.width}x${settings.height}`);
            await gate;
            return { bytes: png };
        },
    });

    assert.equal(queued.background, true);
    assert.equal(queued.queued, true);
    assert.ok(queued.jobId);

    // Campaign reads succeed immediately while QIG is still blocked in the provider.
    const liveView = await getCampaign(root, created.id);
    assert.equal(liveView.state.status, 'active');
    assert.ok(liveView.artJobs.activeCount >= 1);
    const midJobs = await listCampaignArtJobs(root, created.id);
    assert.ok(midJobs.activeCount >= 1);

    releaseImage();
    const deadline = Date.now() + 4000;
    while (Date.now() < deadline) {
        const status = await listCampaignArtJobs(root, created.id);
        if (status.activeCount === 0) break;
        await new Promise(r => setTimeout(r, 20));
    }

    const afterJobs = await listCampaignArtJobs(root, created.id);
    assert.equal(afterJobs.activeCount, 0);
    assert.deepEqual(receivedSizes, ['1344x768']);
    const listed = listCampaignAssets(featureRoot(root), created.id);
    assert.equal(listed.assets.length, 1);
    assert.equal(listed.assets[0].kind, 'background');
});

test('auto-QIG fills missing matches only and strictly stops at cap of 4 per campaign', async t => {
    const root = makeAccount(t);
    const png = tinyPngBuffer();
    const created = await begin(root, {
        scenarioId: 'crown-of-thistles',
        tier: 'alley-cat',
        length: 'short',
        character: { name: 'Tamsin', archetype: 'scout' },
        accept: true,
        autoArt: { backgrounds: true, sprites: false, limit: 4 },
    });
    await testing.idle();
    const bkRoot = featureRoot(root);

    let runnerCalls = 0;
    const queue = createCampaignArtQueue({
        withCampaignLock: (_r, _id, fn) => fn(),
        getQigSettingsOverride: () => QIG_READY_SETTINGS,
        getQigRunner: () => async () => {
            runnerCalls += 1;
            return { bytes: png };
        },
    });

    // Enqueue 4 distinct auto-generated slots (hits cap of 4).
    const slots = [
        { kind: 'background', slot: 'scene' },
        { kind: 'sprite', slot: 'gm:neutral' },
        { kind: 'sprite', slot: 'gm:pleased' },
        { kind: 'sprite', slot: 'gm:worried' },
    ];
    for (const s of slots) {
        const r = await queue.enqueue({
            root: bkRoot,
            campaignId: created.id,
            payload: { kind: s.kind, slot: s.slot },
            auto: true,
            autoLimit: 4,
        });
        assert.equal(r.queued, true, `slot ${s.slot} should be queued`);
    }

    // 5th auto request must be refused with budget_exhausted even while earlier ones run.
    const fifth = await queue.enqueue({
        root: bkRoot,
        campaignId: created.id,
        payload: { kind: 'sprite', slot: 'gm:grim' },
        auto: true,
        autoLimit: 4,
    });
    assert.equal(fifth.queued, false);
    assert.equal(fifth.skipped, 'budget_exhausted');

    await queue.idle();
    assert.equal(runnerCalls, 4);

    // After finishing, further auto-QIG calls still see autoCount === 4 and queue 0 jobs.
    const extra = await queue.maybeQueueMissingAutoArt({
        root: bkRoot,
        campaignId: created.id,
        dataRoot: null,
    });
    assert.equal(extra.length, 0);

    // Verify missing-only rule on a fresh campaign that already has an assigned scene backdrop:
    const fresh = await begin(root, {
        scenarioId: 'crown-of-thistles',
        tier: 'alley-cat',
        length: 'short',
        character: { name: 'Orrin', archetype: 'scout' },
        accept: true,
        autoArt: { backgrounds: true, sprites: false, limit: 4 },
    });
    await testing.idle();
    const savedBg = saveCampaignAsset(bkRoot, fresh.id, {
        prefix: 'upload',
        kind: 'background',
        source: 'upload',
        bytes: png,
        width: 32,
        height: 32,
        sha256: 'existing-bg',
        label: 'Existing',
        auto: false,
    });
    assignCampaignAssetSlot(bkRoot, fresh.id, { slot: 'scene', assetId: savedBg.id });
    const skipped = await queue.maybeQueueMissingAutoArt({
        root: bkRoot,
        campaignId: fresh.id,
        dataRoot: null,
    });
    assert.equal(skipped.length, 0);
});

test('deferred assignment avoids mutating state.seq while a turn is pending and flushes cleanly after', async t => {
    const root = makeAccount(t);
    const png = tinyPngBuffer();
    const created = await begin(root, {
        scenarioId: 'crown-of-thistles',
        tier: 'alley-cat',
        length: 'short',
        character: { name: 'Lark', archetype: 'scout' },
        accept: true,
    });
    await testing.idle();
    const bkRoot = featureRoot(root);

    // Simulate an active pending turn on disk.
    const loaded = loadCampaign(bkRoot, created.id);
    const seqBefore = loaded.state.seq;
    writeJsonAtomic(campaignFile(loaded.dir, 'state.json'), { ...loaded.state, pending: { jobId: 'bkjob_fake', kind: 'turn', seq: seqBefore } });

    const queue = createCampaignArtQueue({
        withCampaignLock: (_r, _id, fn) => fn(),
        getQigSettingsOverride: () => QIG_READY_SETTINGS,
        getQigRunner: () => async () => ({ bytes: png }),
    });

    const queued = await queue.enqueue({
        root: bkRoot,
        campaignId: created.id,
        payload: { kind: 'background', slot: 'scene' },
        auto: false,
    });
    assert.equal(queued.queued, true);
    await queue.idle();

    // Asset file saved, but state.seq was NOT bumped while turn was pending!
    const mid = loadCampaign(bkRoot, created.id);
    assert.equal(mid.state.seq, seqBefore);
    assert.equal(listCampaignAssets(bkRoot, created.id).assets.length, 1);

    // Clear pending (turn finished) and flush deferred assignments.
    writeJsonAtomic(campaignFile(mid.dir, 'state.json'), { ...mid.state, pending: null });
    const flushedCount = queue.flushDeferredAssignmentsSync(bkRoot, created.id);
    assert.equal(flushedCount, 1);
    const after = loadCampaign(bkRoot, created.id);
    assert.ok(after.state.assets?.scene?.assetId);
    assert.ok(after.state.seq > seqBefore);
});

test('cancelling a QIG job or fencing campaign work stops in-flight QIG cleanly', async t => {
    const root = makeAccount(t);
    const png = tinyPngBuffer();
    const created = await begin(root, {
        scenarioId: 'crown-of-thistles',
        tier: 'alley-cat',
        length: 'short',
        character: { name: 'Bramble', archetype: 'scout' },
        accept: true,
    });
    await testing.idle();

    let abortedCount = 0;
    let started = false;
    const queued = await generateCampaignArtAsset(root, created.id, {
        kind: 'background',
        slot: 'scene',
        backgroundJob: true,
    }, {
        settingsOverride: QIG_READY_SETTINGS,
        qigRunner: async ({ signal }) => {
            started = true;
            return await new Promise((resolve, reject) => {
                if (signal?.aborted) {
                    abortedCount += 1;
                    return reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
                }
                signal?.addEventListener('abort', () => {
                    abortedCount += 1;
                    reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
                }, { once: true });
                setTimeout(() => resolve({ bytes: png }), 5000);
            });
        },
    });
    assert.equal(queued.queued, true);

    const waitStart = Date.now() + 2000;
    while (!started && Date.now() < waitStart) await new Promise(r => setTimeout(r, 10));
    assert.equal(started, true);

    const cancelRes = await cancelCampaignArtJob(root, created.id, queued.jobId);
    assert.equal(cancelRes.cancelled, true);

    const waitDone = Date.now() + 2000;
    while (Date.now() < waitDone) {
        const jobs = await listCampaignArtJobs(root, created.id);
        if (jobs.activeCount === 0) break;
        await new Promise(r => setTimeout(r, 15));
    }
    assert.equal(abortedCount, 1);
    assert.equal(listCampaignAssets(featureRoot(root), created.id).assets.length, 0);

    // Also test cancelCampaignWork with fence cancels queued QIG.
    let fenceAborted = false;
    let fenceStarted = false;
    await generateCampaignArtAsset(root, created.id, {
        kind: 'sprite',
        slot: 'gm:neutral',
        backgroundJob: true,
    }, {
        settingsOverride: QIG_READY_SETTINGS,
        qigRunner: async ({ signal }) => {
            fenceStarted = true;
            return await new Promise((resolve, reject) => {
                signal?.addEventListener('abort', () => {
                    fenceAborted = true;
                    reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
                }, { once: true });
                setTimeout(() => resolve({ bytes: png }), 5000);
            });
        },
    });
    const waitFence = Date.now() + 2000;
    while (!fenceStarted && Date.now() < waitFence) await new Promise(r => setTimeout(r, 10));
    await cancelCampaignWork(root, created.id, { fence: true, reason: 'delete_test' });
    unfenceCampaignWork(root, created.id);
    assert.equal(fenceAborted, true);
});

test('HTTP routes expose GET /campaigns/:id/assets/jobs before :assetId and cancel endpoint', async t => {
    const root = makeAccount(t);
    const created = await begin(root, {
        scenarioId: 'crown-of-thistles',
        tier: 'alley-cat',
        length: 'short',
        character: { name: 'Sable', archetype: 'scout' },
        accept: true,
    });
    await testing.idle();

    const call = routeHarness(root);
    const jobsRes = await call('GET', `/campaigns/${created.id}/assets/jobs`);
    assert.equal(jobsRes.status, 200);
    assert.equal(jobsRes.body.campaignId, created.id);
    assert.equal(jobsRes.body.activeCount, 0);
    assert.equal(jobsRes.body.autoLimit, 4);

    const cancelRes = await call('POST', `/campaigns/${created.id}/assets/jobs/bkart_missing/cancel`, {});
    assert.equal(cancelRes.status, 200);
    assert.equal(cancelRes.body.cancelled, false);
});

async function queueCampaign(t, name) {
    const root = makeAccount(t);
    const created = await begin(root, {
        scenarioId: 'crown-of-thistles',
        tier: 'alley-cat',
        length: 'short',
        character: { name, archetype: 'scout' },
        accept: true,
    });
    await testing.idle();
    return { bkRoot: featureRoot(root), id: created.id };
}

async function within(promise, label) {
    let timer;
    try {
        return await Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${label} did not finish`)), 4000); })]);
    } finally {
        clearTimeout(timer);
    }
}

test('P1-53: resuming an empty, paused or cancelled batch never stops later drawings', async t => {
    const { bkRoot, id } = await queueCampaign(t, 'Wren');
    const png = tinyPngBuffer();
    let release = () => {};
    let gate = Promise.resolve();
    const queue = createCampaignArtQueue({
        withCampaignLock: (_r, _id, fn) => fn(),
        getQigSettingsOverride: () => QIG_READY_SETTINGS,
        getQigRunner: () => async () => {
            await gate;
            return { bytes: png };
        },
    });

    assert.deepEqual(await queue.controlGroup(bkRoot, id, 'bkgrp_000000000000', 'resume'), { groupId: 'bkgrp_000000000000', paused: false, jobs: [] });
    gate = new Promise(resolve => { release = resolve; });
    const pack = await queue.enqueueExpressionPack({ root: bkRoot, campaignId: id, payload: { kind: 'sprite', slot: 'gm:neutral' }, expressions: ['neutral', 'pleased'] });
    await queue.controlGroup(bkRoot, id, pack.groupId, 'pause');
    await queue.controlGroup(bkRoot, id, pack.groupId, 'cancel');
    await queue.controlGroup(bkRoot, id, pack.groupId, 'resume');
    release();
    await within(queue.idle(), 'the cancelled batch');

    const next = await queue.enqueue({ root: bkRoot, campaignId: id, payload: { kind: 'background', slot: 'scene' } });
    await within(queue.idle(), 'the next drawing');
    const job = queue.listJobs(bkRoot, id).jobs.find(item => item.jobId === next.jobId);
    assert.equal(job.status, 'done');
    assert.equal(queue.retained().draining, 0);
});

test('P2-15: finished batches release their preparation inputs; failed ones only until retried', async t => {
    const { bkRoot, id } = await queueCampaign(t, 'Finch');
    const png = tinyPngBuffer();
    let fail = false;
    const queue = createCampaignArtQueue({
        withCampaignLock: (_r, _id, fn) => fn(),
        getQigSettingsOverride: () => QIG_READY_SETTINGS,
        getQigRunner: () => async () => {
            if (fail) throw new Error('Provider said no.');
            return { bytes: png };
        },
    });
    for (let index = 0; index < 3; index++) {
        await queue.enqueueExpressionPack({ root: bkRoot, campaignId: id, payload: { kind: 'sprite', slot: 'gm:neutral' }, expressions: ['pleased'] });
        await queue.idle();
    }
    assert.equal(queue.retained().groups, 0, 'completed batches are forgotten');

    fail = true;
    const failed = await queue.enqueueExpressionPack({ root: bkRoot, campaignId: id, payload: { kind: 'sprite', slot: 'gm:neutral' }, expressions: ['grim'] });
    await queue.idle();
    assert.equal(queue.retained().groups, 1, 'a failed batch stays retryable');
    fail = false;
    await queue.controlGroup(bkRoot, id, failed.groupId, 'retry');
    await queue.idle();
    assert.equal(queue.retained().groups, 0);

    await assert.rejects(queue.enqueueExpressionPack({ root: bkRoot, campaignId: id, payload: { kind: 'sprite', slot: 'gm:neutral' }, expressions: ['grim'], settingsOverride: { enabled: false } }));
    assert.equal(queue.retained().groups, 0, 'a batch that fails planning is never registered');
});

test('P0-04: a deferred drawing never overwrites a slot assigned after the request', async t => {
    const { bkRoot, id } = await queueCampaign(t, 'Sedge');
    const png = tinyPngBuffer();
    const loaded = loadCampaign(bkRoot, id);
    writeJsonAtomic(campaignFile(loaded.dir, 'state.json'), { ...loaded.state, pending: { jobId: 'bkjob_fake', kind: 'turn', seq: loaded.state.seq } });
    const queue = createCampaignArtQueue({
        withCampaignLock: (_r, _id, fn) => fn(),
        getQigSettingsOverride: () => QIG_READY_SETTINGS,
        getQigRunner: () => async () => ({ bytes: png }),
    });
    await queue.enqueue({ root: bkRoot, campaignId: id, payload: { kind: 'background', slot: 'scene' } });
    await queue.idle();

    const mid = loadCampaign(bkRoot, id);
    writeJsonAtomic(campaignFile(mid.dir, 'state.json'), { ...mid.state, pending: null });
    const manual = saveCampaignAsset(bkRoot, id, { kind: 'background', bytes: png, label: 'Mine' });
    assignCampaignAssetSlot(bkRoot, id, { slot: 'scene', assetId: manual.id });
    assert.equal(queue.flushDeferredAssignmentsSync(bkRoot, id), 0);
    assert.equal(loadCampaign(bkRoot, id).state.assets.scene.assetId, manual.id);
});

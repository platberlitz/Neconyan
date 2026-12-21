/* global globalThis */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { ART_MANIFEST } from '../src/boxes-and-kitties/art/manifest.js';
import {
    artPacksRoot,
    artTesting,
    campaignArt,
    chapterDir,
    PACK_RECEIPT_FILE,
    resolveArtDataRoot,
} from '../src/boxes-and-kitties/art/packs.js';
import { hasRealActorArt, isArtPlaceholder, matchCampaignArt } from '../src/boxes-and-kitties/art/match.js';
import { createCampaignArtQueue } from '../src/boxes-and-kitties/art/queue.js';
import { applyCampaignAssetOverrides, listCampaignAssets } from '../src/boxes-and-kitties/art/store.js';
import {
    beginCampaign,
    generateCampaignArtAsset,
    getCampaign,
    listCampaignArtJobs,
    rememberDirectories,
    setTable,
    testing,
    uploadCampaignArtAsset,
} from '../src/boxes-and-kitties/service.js';
import { commitEvents, loadCampaign, readWorld } from '../src/boxes-and-kitties/store/campaign-store.js';
import { featureRoot } from '../src/boxes-and-kitties/store/paths.js';

const TINY_PNG = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==',
    'base64',
);

const QIG_READY = Object.freeze({
    enabled: true,
    provider: 'gptimage',
    gptImageKey: 'test-key',
    gptImageModel: 'gpt-image-1',
    size: '1024x1024',
});

function makeTempDataRoot(t, prefix = 'bk-dl-art-') {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    t.after(() => fs.rmSync(base, { recursive: true, force: true }));
    const dataRoot = path.join(base, 'data');
    fs.mkdirSync(dataRoot, { recursive: true });
    return dataRoot;
}

function makeAccount(dataRoot, handle = 'test-user') {
    const accountRoot = path.join(dataRoot, handle);
    const avatars = path.join(accountRoot, 'User Avatars');
    const userImages = path.join(accountRoot, 'user', 'images');
    fs.mkdirSync(avatars, { recursive: true });
    fs.mkdirSync(userImages, { recursive: true });
    fs.writeFileSync(path.join(accountRoot, 'settings.json'), JSON.stringify({
        power_user: { personas: {}, persona_descriptions: {} },
    }));
    rememberDirectories(accountRoot, { root: accountRoot, avatars, userImages });
    return accountRoot;
}

function installMockChapters(dataRoot, chapterIds) {
    const rootDir = artPacksRoot(dataRoot);
    fs.mkdirSync(rootDir, { recursive: true });
    for (const chapterId of chapterIds) {
        const chapter = ART_MANIFEST.chapters.find(c => c.id === chapterId);
        assert.ok(chapter, `unknown chapter ${chapterId}`);
        const dir = chapterDir(chapterId, dataRoot);
        fs.mkdirSync(dir, { recursive: true });
        for (const file of chapter.files) {
            const full = path.join(dir, file.file);
            fs.mkdirSync(path.dirname(full), { recursive: true });
            const buf = Buffer.alloc(file.bytes, 0);
            TINY_PNG.copy(buf, 0, 0, Math.min(TINY_PNG.length, file.bytes));
            fs.writeFileSync(full, buf);
        }
        fs.writeFileSync(path.join(dir, PACK_RECEIPT_FILE), JSON.stringify({
            schema: 'bk.art-pack-receipt/1',
            version: ART_MANIFEST.artVersion,
            chapter: chapterId,
            installedAt: '2026-12-19T00:00:00.000Z',
            bytes: chapter.bytes,
            fileCount: chapter.fileCount,
        }, null, 2));
    }
    artTesting.reset();
}

async function waitFor(pred, timeoutMs = 5000) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
        if (await pred()) return true;
        await new Promise(resolve => setTimeout(resolve, 10));
    }
    return false;
}

async function settleArt(accountRoot, campaignId) {
    const settled = await waitFor(
        async () => (await listCampaignArtJobs(accountRoot, campaignId)).pendingCount === 0,
        8000,
    );
    assert.equal(settled, true, 'art queue did not settle');
}

test('resolveArtDataRoot finds the server data root from both account and feature paths without global DATA_ROOT', () => {
    const prev = globalThis.DATA_ROOT;
    try {
        delete globalThis.DATA_ROOT;
        const dataRoot = path.resolve('/srv/fake-data');
        const accountRoot = path.join(dataRoot, 'default-user');
        const bkRoot = featureRoot(accountRoot);
        assert.equal(resolveArtDataRoot(accountRoot), dataRoot);
        assert.equal(resolveArtDataRoot(bkRoot), dataRoot);
        globalThis.DATA_ROOT = '/srv/global-data';
        assert.equal(resolveArtDataRoot(bkRoot), '/srv/global-data');
    } finally {
        if (prev === undefined) delete globalThis.DATA_ROOT;
        else globalThis.DATA_ROOT = prev;
    }
});

test('first bundled scenario matches downloaded cover, background and cast sprites despite bk-art/ placeholders', async t => {
    const prev = globalThis.DATA_ROOT;
    t.after(() => {
        if (prev === undefined) delete globalThis.DATA_ROOT;
        else globalThis.DATA_ROOT = prev;
    });
    delete globalThis.DATA_ROOT;

    const dataRoot = makeTempDataRoot(t);
    installMockChapters(dataRoot, ['genre-cosmic-horror', 'covers', 'gm']);
    const accountRoot = makeAccount(dataRoot);

    assert.equal(isArtPlaceholder('bk-art/npc-martin-crane'), true);
    assert.equal(isArtPlaceholder('/img/boxes-and-kitties/core/gm-beau-neutral.webp'), false);
    assert.equal(hasRealActorArt({ sprite: 'bk-art/npc-martin-crane' }), false);
    assert.equal(hasRealActorArt({ sprite: '/img/boxes-and-kitties/core/gm-beau-neutral.webp' }), true);

    const begun = await beginCampaign(accountRoot, {
        scenarioId: 'the-lantern-below',
        tier: 'alley-cat',
        length: 'short',
        character: { name: 'Rowan', archetype: 'scout' },
        accept: true,
        useArtPacks: true,
    });
    await testing.idle();
    const id = begun.body.campaign.id;

    // Works even with globalThis.DATA_ROOT unset because resolveArtDataRoot steps out of boxes-and-kitties.
    const view = await getCampaign(accountRoot, id);
    assert.ok(String(view.art.coverUrl).includes('cover-lantern-below'), view.art.coverUrl);
    assert.ok(String(view.art.sceneBg).includes('bg-ch-harbour'), view.art.sceneBg);
    assert.equal(view.art.sceneBgSource, 'pack');
    assert.equal(view.art.sceneBgInstalled, true);

    const bkRoot = featureRoot(accountRoot);
    const loaded = loadCampaign(bkRoot, id);
    const world = readWorld(loaded.dir);
    const stateWithCast = { ...loaded.state, met: ['martin', 'ada'] };
    const matched = campaignArt(loaded.campaign, stateWithCast, { dataRoot, useArtPacks: true, world });
    assert.equal(matched.actorSprites['cast:martin'], 'api/boxes-and-kitties/art/asset/sc-the-lantern-below-martin');

    // A cast member with real bundled art keeps it and is not replaced by a pack sprite.
    const worldWithBundledPortrait = {
        ...world,
        sealed: {
            ...world.sealed,
            cast: world.sealed.cast.map(entry => (
                entry.id === 'martin'
                    ? { ...entry, sprite: '/img/boxes-and-kitties/core/martin-shipped.webp' }
                    : entry
            )),
        },
    };
    const preserved = matchCampaignArt({
        campaign: loaded.campaign,
        state: stateWithCast,
        world: worldWithBundledPortrait,
        installedChapters: new Set(['genre-cosmic-horror', 'covers', 'gm']),
        useArtPacks: true,
    });
    assert.equal(preserved.actorSprites['cast:martin'], undefined);
});

test('opening art and auto-art do not queue or overwrite a matched downloaded background when useArtPacks is on', async t => {
    const prev = globalThis.DATA_ROOT;
    t.after(() => {
        testing.setQig(null);
        if (prev === undefined) delete globalThis.DATA_ROOT;
        else globalThis.DATA_ROOT = prev;
    });
    delete globalThis.DATA_ROOT;

    const dataRoot = makeTempDataRoot(t);
    installMockChapters(dataRoot, ['genre-cosmic-horror', 'covers', 'gm']);
    const accountRoot = makeAccount(dataRoot);

    const calls = [];
    testing.setQig({
        settings: QIG_READY,
        runner: async req => {
            calls.push({ kind: req.kind, slot: req.slot, auto: req.auto });
            return { bytes: TINY_PNG };
        },
    });

    const begun = await beginCampaign(accountRoot, {
        scenarioId: 'the-lantern-below',
        tier: 'alley-cat',
        length: 'short',
        character: { name: 'Rowan', archetype: 'scout' },
        accept: true,
        useArtPacks: true,
        autoArt: { backgrounds: true, sprites: false, limit: 4 },
        openingArt: { background: true, gm: true },
    });
    await testing.idle();
    const id = begun.body.campaign.id;
    await settleArt(accountRoot, id);

    assert.equal(calls.length, 0, 'no automatic QIG calls should run for a pack-covered first scene');
    const view = await getCampaign(accountRoot, id);
    assert.ok(String(view.art.sceneBg).includes('bg-ch-harbour'), view.art.sceneBg);
    assert.equal(view.art.sceneBgSource, 'pack');
    assert.equal(listCampaignAssets(featureRoot(accountRoot), id).assets.length, 0);
});

test('speaking pack-matched or bundled-sprite characters do not queue automatic sprite or expression drawings', async t => {
    const dataRoot = makeTempDataRoot(t);
    installMockChapters(dataRoot, ['genre-cosmic-horror', 'covers', 'gm']);
    const accountRoot = makeAccount(dataRoot);

    const begun = await beginCampaign(accountRoot, {
        scenarioId: 'the-lantern-below',
        tier: 'alley-cat',
        length: 'short',
        character: { name: 'Rowan', archetype: 'scout' },
        accept: true,
        useArtPacks: true,
        autoArt: { backgrounds: false, sprites: true, limit: 4 },
    });
    await testing.idle();
    const id = begun.body.campaign.id;
    const bkRoot = featureRoot(accountRoot);
    const loaded = loadCampaign(bkRoot, id);
    const nextState = {
        ...loaded.state,
        met: [...new Set([...(loaded.state.met ?? []), 'martin'])],
        scene: {
            ...loaded.state.scene,
            npcsPresent: ['martin'],
        },
        recentTurns: [
            ...(loaded.state.recentTurns ?? []),
            {
                turn: 1,
                lines: [
                    { tag: 'narrate', expression: 'worried', text: 'Salt mist rolls up the harbour steps.' },
                    { tag: 'say', speaker: 'martin', expression: 'worried', text: 'The beacon log is missing three pages.' },
                    { tag: 'say', speaker: 'martin', expression: 'neutral', text: 'Do not light the lamp yet.' },
                ],
            },
        ],
    };
    commitEvents(bkRoot, id, nextState, [{ type: 'turn.narrated', turn: 1 }]);

    const calls = [];
    const queue = createCampaignArtQueue({
        withCampaignLock: (_r, _id, fn) => fn(),
        getQigSettingsOverride: () => QIG_READY,
        getQigRunner: () => async req => {
            calls.push({ kind: req.kind, slot: req.slot });
            return { bytes: TINY_PNG };
        },
    });

    const results = await queue.maybeQueueMissingAutoArt({
        root: bkRoot,
        campaignId: id,
        dataRoot,
    });
    await queue.idle();

    const martinCalls = calls.filter(c => c.slot && c.slot.startsWith('cast:martin'));
    assert.deepEqual(martinCalls, [], 'pack-covered speaker must not queue neutral or expression auto sprites');
    const gmCalls = calls.filter(c => c.slot && c.slot.startsWith('gm:'));
    assert.deepEqual(gmCalls, [], 'bundled House GM must not queue auto sprites');
    assert.equal(results.some(r => r.slot?.startsWith('cast:martin')), false);

    // Even if an older save carries an auto-generated sprite/backdrop override, pack art stays on top when useArtPacks is on.
    const overridden = applyCampaignAssetOverrides({
        state: {
            scene: { location: loaded.state.scene.location },
            assets: {
                [`location:${loaded.state.scene.location}`]: { assetId: 'auto-bg-1', url: '/api/auto-bg', auto: true },
                'cast:martin': { assetId: 'auto-sp-1', url: '/api/auto-martin', auto: true },
                'cast:martin:worried': { assetId: 'auto-sp-2', url: '/api/auto-martin-worried', auto: true },
            },
        },
        art: {
            useArtPacks: true,
            sceneBg: 'api/boxes-and-kitties/art/asset/bg-ch-harbour',
            sceneBgSource: 'pack',
            sceneBgInstalled: true,
            actorSprites: { 'cast:martin': 'api/boxes-and-kitties/art/asset/ally-ch-archivist' },
        },
        gmSprites: {},
        gm: loaded.campaign.frozen.gm,
    });
    assert.equal(overridden.art.sceneBg, 'api/boxes-and-kitties/art/asset/bg-ch-harbour');
    assert.equal(overridden.art.sceneBgSource, 'pack');
    assert.equal(overridden.art.actorSprites['cast:martin'], 'api/boxes-and-kitties/art/asset/ally-ch-archivist');
    assert.equal(overridden.art.actorSprites['cast:martin:worried'], undefined);
});

test('switching useArtPacks from off to on supersedes an in-flight automatic drawing while manual uploads and manual drawings still win', async t => {
    const prev = globalThis.DATA_ROOT;
    t.after(() => {
        testing.setQig(null);
        if (prev === undefined) delete globalThis.DATA_ROOT;
        else globalThis.DATA_ROOT = prev;
    });
    globalThis.DATA_ROOT = makeTempDataRoot(t);
    const dataRoot = globalThis.DATA_ROOT;
    installMockChapters(dataRoot, ['genre-cosmic-horror', 'covers', 'gm']);
    const accountRoot = makeAccount(dataRoot);

    let releaseAuto;
    let autoStarted;
    let holdNextCall = true;
    const autoStartedPromise = new Promise(resolve => { autoStarted = resolve; });
    const autoGate = new Promise(resolve => { releaseAuto = resolve; });

    testing.setQig({
        settings: QIG_READY,
        runner: async () => {
            if (holdNextCall) {
                holdNextCall = false;
                autoStarted();
                await autoGate;
            }
            return { bytes: TINY_PNG };
        },
    });

    const begun = await beginCampaign(accountRoot, {
        scenarioId: 'the-lantern-below',
        tier: 'alley-cat',
        length: 'short',
        character: { name: 'Rowan', archetype: 'scout' },
        accept: true,
        useArtPacks: false,
        autoArt: { backgrounds: true, sprites: false, limit: 4 },
        openingArt: { background: true, gm: false },
    });
    await testing.idle();
    const id = begun.body.campaign.id;

    // Wait until the automatic opening background job is actually in flight.
    await autoStartedPromise;

    // Flip 'Use downloaded art' ON while the automatic drawing is mid-flight.
    const beforeToggle = await getCampaign(accountRoot, id);
    await setTable(accountRoot, id, { seq: beforeToggle.state.seq, useArtPacks: true });

    // Release the provider even if it ignored abort; commit guard must also prevent overwrite.
    releaseAuto();
    await settleArt(accountRoot, id);

    const afterToggle = await getCampaign(accountRoot, id);
    assert.ok(String(afterToggle.art.sceneBg).includes('bg-ch-harbour'), afterToggle.art.sceneBg);
    assert.equal(afterToggle.art.sceneBgSource, 'pack');
    assert.equal(listCampaignAssets(featureRoot(accountRoot), id).assets.length, 0);

    // A manual drawing started by the player still wins and replaces the pack background.
    const locSlot = `location:${afterToggle.state.scene.location}`;
    await generateCampaignArtAsset(accountRoot, id, {
        kind: 'background',
        slot: locSlot,
        label: 'Player manual harbour',
        autoAssign: true,
    });
    await settleArt(accountRoot, id);

    const afterManualGen = await getCampaign(accountRoot, id);
    assert.equal(afterManualGen.art.sceneBgSource, 'qig');
    assert.match(afterManualGen.art.sceneBg, /^\/?api\/boxes-and-kitties\/campaigns\//);
    const manualAssetId = afterManualGen.art.assignedSlots[locSlot]?.assetId;
    assert.ok(manualAssetId);

    // Toggling useArtPacks off and back on never deletes or replaces the player's manual drawing.
    await setTable(accountRoot, id, { seq: afterManualGen.state.seq, useArtPacks: false });
    const afterOff = await getCampaign(accountRoot, id);
    await setTable(accountRoot, id, { seq: afterOff.state.seq, useArtPacks: true });
    const afterReToggle = await getCampaign(accountRoot, id);
    assert.equal(afterReToggle.art.sceneBgSource, 'qig');
    assert.equal(afterReToggle.art.assignedSlots[locSlot]?.assetId, manualAssetId);

    // A manual upload also wins over downloaded pack art and survives toggles.
    const uploaded = await uploadCampaignArtAsset(accountRoot, id, {
        kind: 'background',
        slot: locSlot,
        label: 'Player upload',
        data: `data:image/png;base64,${TINY_PNG.toString('base64')}`,
    });
    assert.ok(uploaded.asset?.id);
    const afterUploadBeforeToggle = await getCampaign(accountRoot, id);
    await setTable(accountRoot, id, { seq: afterUploadBeforeToggle.state.seq, useArtPacks: true });
    const afterUpload = await getCampaign(accountRoot, id);
    assert.equal(afterUpload.art.sceneBgSource, 'upload');
    assert.equal(afterUpload.art.assignedSlots[locSlot]?.assetId, uploaded.asset.id);
    assert.equal(listCampaignAssets(featureRoot(accountRoot), id).assets.length, 2, 'manual assets are never deleted');
});

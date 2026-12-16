import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { applyCampaignAssetOverrides, saveCampaignAsset } from '../src/boxes-and-kitties/art/store.js';
import { assignCampaignSlot } from '../src/boxes-and-kitties/art/uploads.js';
import { beginCampaign, testing } from '../src/boxes-and-kitties/service.js';
import { loadCampaign } from '../src/boxes-and-kitties/store/campaign-store.js';
import { featureRoot } from '../src/boxes-and-kitties/store/paths.js';

const PNG = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==',
    'base64',
);

async function campaign(t) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bk-face-frame-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const res = await beginCampaign(root, {
        scenarioId: 'crown-of-thistles',
        tier: 'alley-cat',
        length: 'short',
        character: { name: 'Wren', archetype: 'scout' },
        accept: true,
    });
    await testing.idle();
    const bkRoot = featureRoot(root);
    const asset = saveCampaignAsset(bkRoot, res.body.campaign.id, {
        prefix: 'upload',
        kind: 'sprite',
        source: 'upload',
        bytes: PNG,
        width: 32,
        height: 32,
        sha256: 'face-frame',
        label: 'Wren',
        auto: false,
    });
    return { bkRoot, id: res.body.campaign.id, asset };
}

test('Frame the face keeps the face box through assignment into the stage focus', async t => {
    const { bkRoot, id, asset } = await campaign(t);
    assignCampaignSlot(bkRoot, id, {
        slot: 'pc:neutral',
        assetId: asset.id,
        focal: { x: 40, y: 30, headTop: 12, headH: 22 },
    });
    const state = loadCampaign(bkRoot, id).state;
    const ref = state.assets['pc:neutral'];
    assert.equal(ref.headTop, 12);
    assert.equal(ref.headH, 22);
    const { art } = applyCampaignAssetOverrides({ state, art: {}, gmSprites: {} });
    assert.deepEqual(art.actorFocus['pc:neutral'], { x: 40, y: 30, framing: 'custom', headTop: 12, headH: 22 });
    assert.equal(art.actorSprites['pc:neutral'], ref.url);
});

test('framing without a face box leaves the stage to estimate the face', async t => {
    const { bkRoot, id, asset } = await campaign(t);
    assignCampaignSlot(bkRoot, id, { slot: 'pc:neutral', assetId: asset.id, focal: { x: 50, y: 25 } });
    const state = loadCampaign(bkRoot, id).state;
    const { art } = applyCampaignAssetOverrides({ state, art: {}, gmSprites: {} });
    assert.deepEqual(art.actorFocus['pc:neutral'], { x: 50, y: 25, framing: 'custom' });
});

test('Frame the face for the Game Master reaches the stage focus', async t => {
    const { bkRoot, id, asset } = await campaign(t);
    assignCampaignSlot(bkRoot, id, {
        slot: 'gm:neutral',
        assetId: asset.id,
        focal: { x: 45, y: 20, headTop: 8, headH: 18 },
    });
    const state = loadCampaign(bkRoot, id).state;
    const ref = state.assets['gm:neutral'];
    const { art, gmSprites } = applyCampaignAssetOverrides({ state, art: {}, gmSprites: {} });
    assert.equal(gmSprites.neutral, ref.url);
    assert.equal(art.actorSprites['gm:neutral'], ref.url);
    assert.deepEqual(art.actorFocus['gm:neutral'], { x: 45, y: 20, framing: 'custom', headTop: 8, headH: 18 });
});

test('a face height of 0 keeps the saved face box on the slot and the asset', async t => {
    const { bkRoot, id, asset } = await campaign(t);
    assignCampaignSlot(bkRoot, id, { slot: 'pc:neutral', assetId: asset.id, focal: { x: 40, y: 30, headTop: 12, headH: 22 } });
    assignCampaignSlot(bkRoot, id, { slot: 'pc:neutral', assetId: asset.id, focal: { x: 40, y: 30, headTop: 5, headH: 0 } });
    const ref = loadCampaign(bkRoot, id).state.assets['pc:neutral'];
    assert.equal(ref.headH, 22);
    assert.equal(ref.headTop, 12);
});

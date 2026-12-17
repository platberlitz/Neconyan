import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { isCustomWorld, lookKeyFor, ownLook, rulesFor, styleFor } from '../src/boxes-and-kitties/genres.js';
import { campaignDir, campaignFile, featureRoot } from '../src/boxes-and-kitties/store/paths.js';
import { artTesting, chapterDir, ART_MANIFEST, PACK_RECEIPT_FILE, invalidateChapterCache } from '../src/boxes-and-kitties/art/packs.js';
import {
    beginCampaign,
    getCampaign,
    rememberDirectories,
    setTable,
    testing,
} from '../src/boxes-and-kitties/service.js';

function installFakeChapter(dataRoot, chapterId) {
    const chapter = ART_MANIFEST.chapters.find(entry => entry.id === chapterId);
    const dir = chapterDir(chapterId, dataRoot);
    fs.mkdirSync(dir, { recursive: true });
    for (const file of chapter.files) fs.writeFileSync(path.join(dir, file.file), Buffer.alloc(file.bytes, 0x41));
    fs.writeFileSync(path.join(dir, PACK_RECEIPT_FILE), JSON.stringify({
        version: ART_MANIFEST.artVersion,
        chapterId,
        installedAt: new Date().toISOString(),
    }));
    invalidateChapterCache(dataRoot, chapterId);
}

test('a campaign saved before world modes reads as a pack campaign, untouched', () => {
    const legacy = { genre: 'noir-detective', wardrobeGenre: 'noir-detective', scenario: { id: 'x' } };
    assert.equal(isCustomWorld(legacy), false);
    assert.equal(rulesFor(legacy).id, 'noir-detective');
    assert.equal(styleFor(legacy).id, 'noir-detective');
    assert.equal(lookKeyFor(legacy, null), 'noir-detective');
    assert.equal(ownLook(legacy, { ownLook: true }), true);
    assert.equal(lookKeyFor(legacy, { ownLook: true }), 'custom');
});

test('the look switch gives a saved campaign the classic GM and a neutral stage without rewriting it', async t => {
    const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'bk-compat-'));
    const accountRoot = path.join(dataRoot, 'default-user');
    fs.mkdirSync(accountRoot, { recursive: true });
    const previous = global.DATA_ROOT;
    global.DATA_ROOT = dataRoot;
    rememberDirectories(accountRoot, { root: accountRoot });
    installFakeChapter(dataRoot, 'gm');
    installFakeChapter(dataRoot, 'genre-high-fantasy');
    t.after(async () => {
        await testing.idle();
        global.DATA_ROOT = previous;
        artTesting.reset();
        fs.rmSync(dataRoot, { recursive: true, force: true });
    });

    const begun = await beginCampaign(accountRoot, {
        scenarioId: 'crown-of-thistles',
        tier: 'housecat',
        length: 'short',
        companion: 'beau',
        character: { name: 'Pip', archetype: 'scout' },
        accept: true,
        useArtPacks: true,
    });
    assert.equal(begun.status, 201, JSON.stringify(begun.body));
    await testing.idle();
    const id = begun.body.campaign.id;
    assert.equal(begun.body.campaign.frozen.worldMode, 'pack');
    assert.equal(begun.body.campaign.frozen.stylePack, 'high-fantasy');

    const before = await getCampaign(accountRoot, id);
    assert.equal(before.art.sceneBgSource, 'pack');
    assert.match(before.frozen.gm.sprites.neutral, /gm-beau-high-fantasy-neutral$/);

    const file = campaignFile(campaignDir(featureRoot(accountRoot), id), 'campaign.json');
    const saved = fs.readFileSync(file, 'utf8');

    const switched = await setTable(accountRoot, id, { seq: before.state.seq, ownLook: true });
    assert.equal(switched.status, 200, JSON.stringify(switched.body));
    assert.equal(switched.body.state.table.ownLook, true);
    assert.equal(switched.body.campaign.art.sceneBg, null);
    assert.equal(switched.body.campaign.art.sceneBgSource, 'none');
    assert.match(switched.body.campaign.frozen.gm.sprites.neutral, /gm-beau-neutral$/);
    assert.equal(fs.readFileSync(file, 'utf8'), saved, 'the saved campaign file is never rewritten');

    const back = await setTable(accountRoot, id, { seq: switched.body.state.seq, ownLook: false });
    assert.equal(back.status, 200, JSON.stringify(back.body));
    assert.equal(back.body.campaign.art.sceneBgSource, 'pack');
});

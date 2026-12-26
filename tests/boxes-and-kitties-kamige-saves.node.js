// Groundwork for kamige saves (Kamige Maker plan 3.10, milestone V0). A visual
// novel loads often, so these tests hold what its loads rest on: a slot carries
// everything it needs, one slot loads more than once, a load swaps one run for
// another in a full Hall, and a run set aside by a load can go without harm.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { campaignAssetUrl } from '../src/boxes-and-kitties/art/store.js';
import { MAX_ACTIVE_CAMPAIGNS } from '../src/boxes-and-kitties/rules/constants.js';
import { commitEvents, loadCampaign } from '../src/boxes-and-kitties/store/campaign-store.js';
import { loadFromOneTimeSave } from '../src/boxes-and-kitties/store/continuations.js';
import { archiveDir, campaignDir, campaignsDir, familySlotDir } from '../src/boxes-and-kitties/store/paths.js';
import { recoverAccount, resetRecoveryMemo } from '../src/boxes-and-kitties/store/recover.js';
import { countActive, readRegister, reconcileRegister } from '../src/boxes-and-kitties/store/register.js';
import { createOneTimeSave, inspectSaveSlot, readFamily, readFamilyDraws } from '../src/boxes-and-kitties/store/saves.js';
import { sealCampaign, verifyArchive } from '../src/boxes-and-kitties/store/seal.js';
import { AT, makeAccount, newCampaign, playTurn } from './boxes-and-kitties-store-fixture.js';

const PICTURE = 'scene-harbour';
const PICTURE_BYTES = Buffer.from('a picture of the harbour at dusk');

/** Every file under a folder with its digest, so a comparison catches any added, changed or missing file. */
function fingerprint(dir) {
    const files = {};
    for (const entry of fs.readdirSync(dir, { recursive: true, withFileTypes: true })) {
        if (!entry.isFile()) continue;
        const file = path.join(entry.parentPath, entry.name);
        files[path.relative(dir, file)] = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
    }
    return files;
}

const pictureOf = dir => path.join(dir, 'assets', `${PICTURE}.png`);

/** A run with its opening told and a picture of its own on the stage. */
function openedRun({ root, shadowDir }, title = 'The Test Campaign') {
    const { id, campaign, state } = newCampaign(root, { shadowDir, title });
    const file = pictureOf(campaignDir(root, id));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, PICTURE_BYTES);
    const opened = commitEvents(root, id, state, [
        { type: 'opening.narrated', turn: state.turn, data: { narration: 'The bell rings once.', source: 'template' } },
        {
            type: 'asset.assigned',
            turn: state.turn,
            data: { slot: 'scene', asset: { assetId: PICTURE, url: campaignAssetUrl(id, PICTURE), kind: 'background', source: 'upload' } },
        },
    ], { at: AT, shadowDir, campaign });
    return { id, campaign, state: opened };
}

async function save({ root, shadowDir }, id) {
    const { campaign, state, world } = loadCampaign(root, id);
    return createOneTimeSave(root, {
        campaign,
        world,
        state,
        campaignDir: campaignDir(root, id),
        requestId: `save-${id}`,
        expectedSeq: state.seq,
        at: AT,
        shadowDir,
    });
}

const load = ({ root, shadowDir }, campaignId, requestId, more = {}) =>
    loadFromOneTimeSave(root, { campaignId, requestId, at: AT, shadowDir, ...more });

function play({ root, shadowDir }, id) {
    return playTurn(root, id, loadCampaign(root, id).state, { shadowDir });
}

/** Ends a run as walking away does, then seals it. */
function endRun({ root, shadowDir }, id) {
    const { state } = loadCampaign(root, id);
    commitEvents(root, id, state, [{
        type: 'ending.triggered',
        turn: state.turn,
        data: { class: 'forfeit', id: 'forfeit', title: 'Walked away', cause: `Forfeited on turn ${state.turn}`, turn: state.turn, at: AT },
    }], { at: AT, shadowDir });
    sealCampaign(root, id, { at: AT, shadowDir });
}

function fillHall(account, already) {
    for (let count = already; count < MAX_ACTIVE_CAMPAIGNS; count++) {
        newCampaign(account.root, { shadowDir: account.shadowDir, title: `Another game ${count}` });
    }
    assert.equal(countActive(readRegister(account.root)), MAX_ACTIVE_CAMPAIGNS);
}

/** Checks that a loaded run is whole: the saved turn, and a picture that is its own file at its own address. */
function assertWhole({ root }, loaded, savedTurn) {
    const { state } = loadCampaign(root, loaded.id);
    assert.equal(state.turn, savedTurn);
    assert.equal(state.assets.scene.url, campaignAssetUrl(loaded.id, PICTURE));
    assert.deepEqual(fs.readFileSync(pictureOf(campaignDir(root, loaded.id))), PICTURE_BYTES);
}

test('one slot loads again and again, and a full Hall never refuses the swap', async t => {
    const account = makeAccount(t, 'neconyan-bk-kamige-saves-');
    const { root } = account;
    const first = openedRun(account);
    play(account, first.id);
    const savedTurn = loadCampaign(root, first.id).state.turn;
    await save(account, first.id);
    fillHall(account, 1);
    const slot = fingerprint(familySlotDir(root, first.id));

    let current = first.id;
    const seen = new Set([current]);
    for (let round = 1; round <= 4; round++) {
        play(account, current);
        const loaded = await load(account, current, `load-${round}`);
        assert.equal(loaded.idempotent ?? false, false);
        assert.equal(loaded.predecessorId, current);
        assert.equal(loaded.parkedId ?? null, null, 'no other game has to wait');
        assert.equal(loaded.loadCount, round);
        assert.equal(seen.has(loaded.id), false);
        assertWhole(account, loaded, savedTurn);
        assert.equal(countActive(readRegister(root)), MAX_ACTIVE_CAMPAIGNS);
        assert.deepEqual(fingerprint(familySlotDir(root, first.id)), slot, 'loading leaves the slot as it was');
        seen.add(loaded.id);
        current = loaded.id;
    }
});

for (const variant of ['the run that made the save', 'a later run']) {
    test(`${variant} can be removed once a load has set it aside`, async t => {
        const account = makeAccount(t, 'neconyan-bk-kamige-saves-');
        const { root, shadowDir } = account;
        const first = openedRun(account);
        play(account, first.id);
        const savedTurn = loadCampaign(root, first.id).state.turn;
        await save(account, first.id);
        const { saveDigest } = readFamily(root, first.id, { shadowDir });

        // One more run of the same game reached an ending. It is sealed for good.
        const ended = (await load(account, first.id, 'load-ended')).id;
        play(account, ended);
        endRun(account, ended);
        let aside = first.id;
        if (variant === 'a later run') {
            aside = (await load(account, ended, 'load-aside')).id;
            play(account, aside);
        }
        const current = (await load(account, ended, 'load-current')).id;
        play(account, current);

        assert.equal(fs.existsSync(campaignDir(root, aside)), false);
        const asideDir = archiveDir(root, aside);
        assert.ok(fs.existsSync(pictureOf(asideDir)), 'today a run set aside is kept in the archive');
        const before = {
            slot: fingerprint(familySlotDir(root, first.id)),
            ended: fingerprint(archiveDir(root, ended)),
            current: fingerprint(campaignDir(root, current)),
            draws: readFamilyDraws(root, first.id),
        };
        assert.ok(Object.keys(before.slot).some(file => file.endsWith(`${PICTURE}.png`)), 'the slot has its own picture');

        fs.rmSync(asideDir, { recursive: true });
        resetRecoveryMemo(root);
        recoverAccount(root, { at: AT, shadowDir });
        reconcileRegister(root, { shadowDir });

        assert.deepEqual(fingerprint(familySlotDir(root, first.id)), before.slot);
        assert.deepEqual(fingerprint(archiveDir(root, ended)), before.ended);
        assert.deepEqual(fingerprint(campaignDir(root, current)), before.current);
        assert.deepEqual(readFamilyDraws(root, first.id), before.draws, 'the dice stay with the game');
        assert.equal(inspectSaveSlot(root, first.id, { expectedDigest: saveDigest }).ok, true);
        assert.equal(verifyArchive(root, ended).verified, true);
        assert.equal(readRegister(root).campaigns[aside].removedFromDevice, true);

        const again = await load(account, current, 'load-again');
        assertWhole(account, again, savedTurn);
        assert.equal(verifyArchive(root, ended).verified, true);
    });
}

// Today's rule for a campaign, which milestone V7 has to change for a kamige: with the run
// already ended there is nothing to swap, so a full Hall asks which game should wait.
test('after an ending, a full Hall still asks which game should wait', async t => {
    const account = makeAccount(t, 'neconyan-bk-kamige-saves-');
    const { root } = account;
    const first = openedRun(account);
    play(account, first.id);
    await save(account, first.id);
    endRun(account, first.id);
    fillHall(account, 0);
    const slot = fingerprint(familySlotDir(root, first.id));

    await assert.rejects(load(account, first.id, 'load-full'), error => error.code === 'choose_park' && error.status === 409);
    assert.deepEqual(fingerprint(familySlotDir(root, first.id)), slot);
    assert.equal(fs.readdirSync(campaignsDir(root)).length, MAX_ACTIVE_CAMPAIGNS, 'nothing half made is left behind');
});

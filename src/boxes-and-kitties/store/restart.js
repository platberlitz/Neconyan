import fs from 'node:fs';
import path from 'node:path';

import { readAssetManifest, rebaseAssetSlots, writeAssetManifest } from '../art/store.js';
import { clone } from '../rules/canonical.js';
import { MAX_ACTIVE_CAMPAIGNS } from '../rules/constants.js';
import { seedCommitFor } from '../rules/dice.js';
import { frozenHash, listLiveCampaignIds, syncRegisterRow } from './campaign-store.js';
import { copySlotAssets, listParkableActive, parkCampaignNow, resolveFamilyId } from './continuations.js';
import { appendBatch, buildBatch, genesisHash, readLog } from './events.js';
import { exists, fsyncDirectory, readJson, removePath, writeFileAtomic, writeJsonAtomic } from './files.js';
import {
    StoreError,
    appearanceDir,
    archiveDir,
    assertCampaignId,
    campaignDir,
    campaignFile,
    campaignsDir,
    isCampaignId,
    newId,
    restartReceiptPath,
    restartReceiptsDir,
    kamigeBeginningDir,
    kamigeHeldDir,
} from './paths.js';
import { reduce } from './reducer.js';
import { countActive, readRegister } from './register.js';
import { inspectSaveSlot, readFamily, withFamilyLock } from './saves.js';
import { CAMPAIGN_SCHEMA, CAST_SCHEMA, PERSONA_SCHEMA, POWERS_SCHEMA, WORLD_SCHEMA } from './schemas.js';
import { CHATROOM_FILE, readRoom, roomAtTurn } from './chatroom.js';
import { crashPoint } from './crash-points.js';
import { verifyArchive } from './seal.js';
import { createSecret } from './secret.js';
import { eventsPath, writeState } from './state.js';

export const RESTART_POINTS = Object.freeze(['beginning', 'save']);
export const RESTART_SCHEMA = 'bk.restart/1';

// Any batch holding one of these means play had moved past the opening scene.
const PLAY_EVENTS = new Set([
    'choice.locked',
    'choices.reroll-spent',
    'roll.resolved',
    'turn.narrated',
    'gm.callout',
    'calamity.drawn',
    'act.completed',
    'advance.chosen',
    'battle.started',
    'ending.triggered',
    'epilogue.narrated',
    'campaign.sealed',
    'campaign.continued',
    'campaign.parked',
    'campaign.activated',
    'job.failed',
]);

function jsonText(value) {
    return `${JSON.stringify(value, null, 2)}\n`;
}

function atOpening(state) {
    return state?.status === 'active'
        && state.parked !== true
        && !state.pending
        && !state.ending
        && !(state.turns?.length);
}

/**
 * Replays an archived log up to the last whole batch before the first turn,
 * so a restart opens on the same scene the original adventure did.
 */
export function openingStateOf(records) {
    let state = null;
    let batch = [];
    for (const record of records) {
        batch.push(record);
        if (record.type !== 'batch.end') continue;
        if (state && batch.some(item => PLAY_EVENTS.has(item.type))) break;
        let next = state;
        for (const item of batch) next = reduce(next, item);
        if (state && !atOpening(next)) break;
        state = next;
        batch = [];
    }
    return state;
}

function assertVerified(root, id) {
    if (verifyArchive(root, id).verified !== true) {
        throw new StoreError(409, 'archive_damaged', 'This chronicle failed its seal check, so it cannot be played again.');
    }
}

function readBundle(dir) {
    return {
        campaign: readJson(campaignFile(dir, 'campaign.json'), CAMPAIGN_SCHEMA),
        world: readJson(campaignFile(dir, 'world.json'), WORLD_SCHEMA),
        persona: readJson(campaignFile(dir, 'persona.json'), PERSONA_SCHEMA, { optional: true }),
        powers: readJson(campaignFile(dir, 'powers.json'), POWERS_SCHEMA, { optional: true }),
        cast: readJson(campaignFile(dir, 'cast.json'), CAST_SCHEMA, { optional: true }),
    };
}

/**
 * Finds the sealed run that holds a family's true beginning. A family's first
 * run is archived under the family id; a copy restarted from a save points
 * back at the family it was copied from.
 */
function beginningOf(root, familyId, seen = new Set()) {
    if (!isCampaignId(familyId) || seen.has(familyId) || seen.size >= 32) return null;
    seen.add(familyId);
    const sealed = archiveDir(root, familyId);
    // A kamige's first run is no longer a game of its own once a save was loaded; its beginning is kept apart.
    const dir = [sealed, kamigeBeginningDir(root, familyId), path.join(kamigeHeldDir(root, familyId), familyId)].find(exists);
    if (!dir) return null;
    if (dir === sealed) assertVerified(root, familyId);
    const bundle = readBundle(dir);
    const { events } = readLog(eventsPath(dir), familyId);
    const begun = events[0]?.data ?? {};
    const midway = Boolean(begun.origin) || Boolean(begun.prefixTurns?.length) || Boolean(begun.state?.turns?.length);
    if (midway) {
        return beginningOf(root, bundle.campaign.frozen?.restartedFrom?.familyId, seen);
    }
    const state = openingStateOf(events);
    if (!state) return null;
    return { dir, sourceId: familyId, ...bundle, state, turns: [], resolvedTurns: 0, savedTurn: null, savedAct: null };
}

function saveOf(root, familyId) {
    const family = readFamily(root, familyId);
    if (!family.saveUsed) {
        throw new StoreError(409, 'no_save', 'This campaign has no saved checkpoint. You can still play it again from the beginning.');
    }
    const inspected = inspectSaveSlot(root, familyId, { expectedDigest: family.saveDigest });
    if (!inspected.ok) {
        throw new StoreError(409, 'save_damaged', 'Save unavailable. Restore the original backup.');
    }
    const { slotDir: dir, manifest } = inspected;
    const turns = readJson(path.join(dir, 'turns.json'));
    return {
        dir,
        sourceId: manifest.sourceId,
        campaign: readJson(path.join(dir, 'campaign.json'), CAMPAIGN_SCHEMA),
        world: readJson(path.join(dir, 'world.json'), WORLD_SCHEMA),
        persona: readJson(path.join(dir, 'persona.json'), PERSONA_SCHEMA, { optional: true }),
        powers: readJson(path.join(dir, 'powers.json'), POWERS_SCHEMA, { optional: true }),
        cast: readJson(path.join(dir, 'cast.json'), CAST_SCHEMA, { optional: true }),
        state: readJson(path.join(dir, 'state.json')),
        turns: Array.isArray(turns?.turns) ? turns.turns : [],
        resolvedTurns: Number.isInteger(turns?.resolvedTurns) ? turns.resolvedTurns : 0,
        savedTurn: manifest.turn,
        savedAct: manifest.act,
    };
}

/**
 * A campaign's beginning, only read (for 'Keep as a build', plan 2.7): its
 * campaign record, its world and its opening scene, never its progress or its
 * save. An ended campaign is read from its sealed archive, back to its
 * family's true beginning; a running one from its own folder. Nothing is
 * written, the Campaign Register included.
 * @returns {{campaign: object, world: object, opening: string|null, ended: boolean}}
 */
export function readBeginning(root, campaignId) {
    assertCampaignId(campaignId);
    if (exists(archiveDir(root, campaignId))) {
        const found = beginningOf(root, resolveFamilyId(root, campaignId));
        if (!found) throw new StoreError(409, 'beginning_unavailable', 'The opening of this adventure is no longer on this device, so it cannot be kept as a build.');
        return { campaign: found.campaign, world: found.world, opening: found.state?.opening?.text ?? null, ended: true };
    }
    const dir = campaignDir(root, campaignId);
    if (!exists(dir)) throw new StoreError(404, 'unknown_campaign', 'No campaign has that id.');
    const bundle = readBundle(dir);
    const { events } = readLog(eventsPath(dir), campaignId);
    return { campaign: bundle.campaign, world: bundle.world, opening: openingStateOf(events)?.opening?.text ?? null, ended: false };
}

function readReceipt(root, requestId) {
    const receipt = readJson(restartReceiptPath(root, requestId), RESTART_SCHEMA, { optional: true });
    if (receipt?.requestId !== requestId || !isCampaignId(receipt.id)) return null;
    return exists(campaignDir(root, receipt.id)) || exists(archiveDir(root, receipt.id)) ? receipt : null;
}

// A copy renamed into place just before a crash still answers its request.
function findCopyByRequest(root, requestId) {
    for (const id of listLiveCampaignIds(root)) {
        let campaign = null;
        try {
            campaign = readJson(campaignFile(campaignDir(root, id), 'campaign.json'), CAMPAIGN_SCHEMA, { optional: true });
        } catch {
            continue;
        }
        const marker = campaign?.frozen?.restartedFrom;
        if (marker?.requestId === requestId) {
            return { id, point: marker.point, savedTurn: marker.savedTurn ?? null, parkedId: null };
        }
    }
    return null;
}

function copyAppearance(root, fromFamily, toFamily) {
    const from = appearanceDir(root, fromFamily);
    if (!exists(from)) return;
    const names = fs.readdirSync(from, { withFileTypes: true })
        .filter(entry => entry.isFile() && entry.name.endsWith('.json'))
        .map(entry => entry.name);
    if (!names.length) return;
    const to = appearanceDir(root, toFamily);
    fs.mkdirSync(to, { recursive: true });
    for (const name of names) {
        writeFileAtomic(path.join(to, name), fs.readFileSync(path.join(from, name)));
    }
}

/** A new telling finds its own special moments, so the finished one's stay behind. */
function leaveMoments(dir, state) {
    const manifest = readAssetManifest(dir);
    const moments = Object.entries(manifest.items).filter(([, item]) => item.moment);
    if (!moments.length) return;
    const used = JSON.stringify(state.assets ?? {});
    for (const [id, item] of moments) {
        if (used.includes(id)) {
            delete item.moment;
            continue;
        }
        delete manifest.items[id];
        fs.rmSync(path.join(dir, 'assets', `${id}.webp`), { force: true });
    }
    writeAssetManifest(dir, manifest);
}

function resetForPlay(state, id) {
    const next = clone(state);
    next.status = 'active';
    next.parked = false;
    next.parkedAt = null;
    next.pending = null;
    next.ending = null;
    next.epilogue = null;
    next.sealedAt = null;
    next.closure = null;
    next.continuedTo = null;
    next.assets = rebaseAssetSlots(next.assets, id);
    return next;
}

/**
 * Starts an independent, playable copy of an archived adventure, either from
 * its opening scene or from its one-time save. The copy is a new family with
 * its own dice: the sealed archive, its register row, the family record and
 * the save slot are only ever read.
 */
export async function restartArchivedCampaign(root, {
    campaignId,
    from,
    requestId,
    parkId = null,
    isJobActive = null,
    at = new Date().toISOString(),
    shadowDir,
    reopen = null,
}) {
    assertCampaignId(campaignId);
    if (!RESTART_POINTS.includes(from)) {
        throw new StoreError(400, 'bad_restart_point', 'Choose to play again from the beginning or from the saved checkpoint.');
    }
    if (typeof requestId !== 'string' || !requestId) {
        throw new StoreError(400, 'bad_request_id', 'That request id is not valid.');
    }
    if (!exists(archiveDir(root, campaignId))) {
        throw new StoreError(409, 'not_archived', 'Only adventures in the Hall of Records can be played again.');
    }
    const familyId = resolveFamilyId(root, campaignId);
    return withFamilyLock(root, familyId, () => {
        const known = readReceipt(root, requestId) ?? findCopyByRequest(root, requestId);
        if (known) {
            return {
                idempotent: true,
                id: known.id,
                sourceId: campaignId,
                familyId: known.id,
                point: known.point,
                savedTurn: known.savedTurn ?? null,
                parkedId: known.parkedId ?? null,
            };
        }
        const row = readRegister(root)?.campaigns?.[campaignId];
        if (row?.status === 'removed' || row?.removedFromDevice === true || readFamily(root, familyId).removed) {
            throw new StoreError(410, 'campaign_removed', 'This campaign has been removed.');
        }
        assertVerified(root, campaignId);

        const source = from === 'save' ? saveOf(root, familyId) : beginningOf(root, familyId);
        if (!source) {
            throw new StoreError(409, 'beginning_unavailable', 'The opening of this adventure is no longer on this device, so it cannot start again from the beginning.');
        }

        const needsHallSlot = countActive(readRegister(root)) >= MAX_ACTIVE_CAMPAIGNS;
        if (needsHallSlot) {
            const parkable = listParkableActive(root, { isJobActive });
            if (!parkId) {
                throw new StoreError(409, 'choose_park', 'Your Hall is full. Choose one active adventure to wait while this copy starts.', { active: parkable });
            }
            if (!parkable.some(entry => entry.id === parkId)) {
                throw new StoreError(409, 'cannot_park', 'Choose one of your currently active adventures to wait.', { active: parkable });
            }
        }

        const id = newId();
        const staging = path.join(campaignsDir(root), `.creating-${id}`);
        fs.mkdirSync(staging, { recursive: true });
        try {
            const secret = createSecret(staging);
            const seedCommit = seedCommitFor(secret.seed);
            const restartedFrom = {
                campaignId,
                familyId,
                title: source.campaign.title ?? null,
                point: from,
                savedTurn: source.savedTurn,
                savedAct: source.savedAct,
                requestId,
                restartedAt: at,
            };
            const frozen = { ...clone(source.campaign.frozen ?? {}), seedCommit, restartedFrom };
            delete frozen.origin;
            const campaign = { ...clone(source.campaign), schema: CAMPAIGN_SCHEMA, id, createdAt: at, frozen };
            delete campaign.familyId;
            delete campaign.continuedAt;

            writeFileAtomic(campaignFile(staging, 'campaign.json'), jsonText(campaign));
            writeFileAtomic(campaignFile(staging, 'world.json'), jsonText(source.world));
            if (source.persona) writeFileAtomic(campaignFile(staging, 'persona.json'), jsonText(source.persona));
            if (source.powers) writeFileAtomic(campaignFile(staging, 'powers.json'), jsonText(source.powers));
            if (source.cast) writeFileAtomic(campaignFile(staging, 'cast.json'), jsonText(source.cast));
            copySlotAssets(source.dir, staging);
            if (source.state.kamige) leaveMoments(staging, source.state);
            // From the save the room comes along as it stood; from the beginning the story is new, and so is the room.
            const room = from === 'save' ? roomAtTurn(readRoom(source.dir), source.savedTurn) : null;
            if (room) writeFileAtomic(campaignFile(staging, CHATROOM_FILE), jsonText(room));

            const opened = resetForPlay(source.state, id);
            const initialState = reopen ? reopen({ dir: staging, campaign, world: source.world, seed: secret.seed, state: opened }) : opened;
            const batch = buildBatch({
                head: { seq: 0, hash: genesisHash(id) },
                at,
                events: [{
                    type: 'campaign.begun',
                    turn: initialState.turn ?? 0,
                    data: {
                        frozenHash: frozenHash(frozen),
                        seedCommit,
                        state: initialState,
                        ...(source.turns.length ? { prefixTurns: source.turns, prefixResolvedTurns: source.resolvedTurns } : {}),
                    },
                }],
            });
            let state = null;
            for (const record of batch.records) state = reduce(state, record);
            appendBatch(eventsPath(staging), batch);
            writeState(staging, state);

            if (needsHallSlot) {
                parkCampaignNow(root, parkId, { at, reason: 'full-hall-restart', shadowDir, isJobActive });
            }
            fs.renameSync(staging, campaignDir(root, id));
            fsyncDirectory(campaignsDir(root));
            syncRegisterRow(root, id, state, campaign, { shadowDir });
            crashPoint('restart:after-rename');
            copyAppearance(root, familyId, id);

            const receipt = {
                schema: RESTART_SCHEMA,
                requestId,
                id,
                sourceId: campaignId,
                point: from,
                savedTurn: source.savedTurn,
                parkedId: needsHallSlot ? parkId : null,
                at,
            };
            fs.mkdirSync(restartReceiptsDir(root), { recursive: true });
            writeJsonAtomic(restartReceiptPath(root, requestId), receipt);

            return { idempotent: false, id, sourceId: campaignId, familyId: id, point: from, savedTurn: source.savedTurn, parkedId: receipt.parkedId };
        } catch (err) {
            removePath(staging);
            throw err;
        }
    });
}

import fs from 'node:fs';
import path from 'node:path';

import { rebaseAssetSlots } from '../art/store.js';
import { clone } from '../rules/canonical.js';
import { MAX_ACTIVE_CAMPAIGNS } from '../rules/constants.js';
import { seedCommitFor } from '../rules/dice.js';
import { commitEvents, frozenHash, listLiveCampaignIds, loadCampaign, syncRegisterRow } from './campaign-store.js';
import { appendBatch, buildBatch, genesisHash } from './events.js';
import { exists, fsyncDirectory, readJson, removePath, writeFileAtomic, writeJsonAtomic } from './files.js';
import {
    StoreError,
    archiveDir,
    assertCampaignId,
    campaignDir,
    campaignFile,
    campaignsDir,
    isCampaignId,
    loadIntentPath,
    loadIntentsDir,
    newId,
} from './paths.js';
import { reduce } from './reducer.js';
import { countActive, readRegister } from './register.js';
import {
    familyIdOf,
    inspectSaveSlot,
    readFamily,
    reconcileFamilyDraws,
    withFamilyLock,
    writeFamily,
} from './saves.js';
import {
    CAMPAIGN_SCHEMA,
    CAST_SCHEMA,
    ORIGIN_SCHEMA,
    PERSONA_SCHEMA,
    POWERS_SCHEMA,
    WORLD_SCHEMA,
} from './schemas.js';
import { CHATROOM_FILE, readRoom, roomAtTurn } from './chatroom.js';
import { crashPoint } from './crash-points.js';
import { sealCampaign } from './seal.js';
import { createSecret } from './secret.js';
import { eventsPath, writeState } from './state.js';
import { refreshLevelCap } from '../rules/levels.js';

function jsonText(value) {
    return `${JSON.stringify(value, null, 2)}\n`;
}

/**
 * Resolves the familyId for any campaign id (live, archived, or registered).
 */
export function resolveFamilyId(root, campaignId) {
    assertCampaignId(campaignId);
    const liveDir = campaignDir(root, campaignId);
    if (exists(liveDir)) {
        const campaign = readJson(campaignFile(liveDir, 'campaign.json'), CAMPAIGN_SCHEMA, { optional: true });
        if (campaign) return familyIdOf(campaign) || campaignId;
    }
    const archDir = archiveDir(root, campaignId);
    if (exists(archDir)) {
        const campaign = readJson(campaignFile(archDir, 'campaign.json'), CAMPAIGN_SCHEMA, { optional: true });
        if (campaign) return familyIdOf(campaign) || campaignId;
    }
    const reg = readRegister(root);
    const row = reg?.campaigns?.[campaignId];
    if (row?.familyId && isCampaignId(row.familyId)) {
        return row.familyId;
    }
    return campaignId;
}

function findLiveFamilyRun(root, familyId) {
    for (const id of listLiveCampaignIds(root)) {
        try {
            const loaded = loadCampaign(root, id);
            if (familyIdOf(loaded.campaign) === familyId) {
                return { ...loaded, id };
            }
        } catch {
            // Skip unreadable folders during lookup; recovery handles them.
        }
    }
    return null;
}

export function listParkableActive(root, { excludeId = null, isJobActive = null } = {}) {
    const out = [];
    for (const id of listLiveCampaignIds(root)) {
        if (id === excludeId) continue;
        try {
            const { campaign, state } = loadCampaign(root, id);
            if (state.status !== 'active' || state.parked === true) continue;
            if (state.pending?.jobId || isJobActive?.(id)) continue;
            out.push({
                id,
                title: campaign.title,
                tier: campaign.frozen?.tier ?? state.tierId ?? null,
                turn: state.turn,
                act: state.act,
                seq: state.seq,
                characterName: state.sheet?.name ?? '',
            });
        } catch {
            // Ignore unreadable campaign folders.
        }
    }
    return out;
}

export function copySlotAssets(slotDir, destDir) {
    const srcAssets = path.join(slotDir, 'assets');
    if (!exists(srcAssets)) return;
    const entries = fs.readdirSync(srcAssets, { withFileTypes: true })
        .filter(entry => entry.isFile())
        .map(entry => entry.name)
        .sort();
    if (!entries.length) return;
    const dstAssets = path.join(destDir, 'assets');
    fs.mkdirSync(dstAssets, { recursive: true });
    for (const name of entries) {
        writeFileAtomic(path.join(dstAssets, name), fs.readFileSync(path.join(srcAssets, name)));
    }
}

export function parkCampaignNow(root, parkId, { at, reason = 'full-hall-load', shadowDir, isJobActive = null } = {}) {
    assertCampaignId(parkId);
    const loaded = loadCampaign(root, parkId);
    if (loaded.state.status !== 'active' || loaded.state.parked === true) {
        throw new StoreError(409, 'cannot_park', 'That adventure is not currently active in the Hall.');
    }
    if (loaded.state.pending?.jobId || isJobActive?.(parkId)) {
        throw new StoreError(409, 'campaign_busy', 'Wait for that adventure to finish its current turn before parking it.');
    }
    const nextState = commitEvents(
        root,
        parkId,
        loaded.state,
        [{ type: 'campaign.parked', turn: loaded.state.turn, data: { at, reason } }],
        { at, campaign: loaded.campaign, shadowDir },
    );
    return nextState;
}

/**
 * Loads a campaign family's one-time save into a fresh continuation run.
 * Works whether the family currently has a live run, a parked run, or is
 * archived (permadeath, victory, broken mystery, or previous continuation).
 * Never mutates historical sealed archives and never resets saveUsed.
 */
export async function loadFromOneTimeSave(root, {
    campaignId,
    requestId = null,
    expectedRevision = null,
    expectedCurrentId = undefined,
    expectedCurrentSeq = undefined,
    parkId = null,
    heldIds = null,
    isJobActive = null,
    at = new Date().toISOString(),
    shadowDir,
}) {
    const familyId = resolveFamilyId(root, campaignId);
    return withFamilyLock(root, familyId, () => {
        const family = readFamily(root, familyId, { shadowDir });
        if (family.removed) {
            throw new StoreError(410, 'campaign_removed', 'This campaign has been removed.');
        }
        if (requestId && family.requestReceipts?.[`load:${requestId}`]) {
            const receipt = family.requestReceipts[`load:${requestId}`];
            return {
                idempotent: true,
                id: receipt.id,
                familyId,
                revision: family.revision,
                loadedTurn: receipt.loadedTurn,
                loadedAct: receipt.loadedAct,
                loadCount: receipt.loadCount,
                parkedId: receipt.parkedId ?? null,
                predecessorId: receipt.predecessorId ?? null,
            };
        }
        if (!family.saveUsed) {
            throw new StoreError(409, 'no_save', 'This campaign does not have a save to load.');
        }
        const inspected = inspectSaveSlot(root, familyId, { expectedDigest: family.saveDigest });
        if (!inspected.ok) {
            throw new StoreError(409, 'save_damaged', 'Save unavailable. Restore the original backup.');
        }
        if (expectedRevision !== null && expectedRevision !== undefined && family.revision !== expectedRevision) {
            throw new StoreError(409, 'stale_state', 'The save state changed. Refresh and try again.');
        }

        const livePredecessor = findLiveFamilyRun(root, familyId);
        if (livePredecessor && heldIds && !heldIds.has(livePredecessor.id)) {
            throw new StoreError(409, 'stale_state', 'Another run is now active for this campaign. Refresh and try again.');
        }
        if (expectedCurrentId !== undefined && expectedCurrentId !== null) {
            const actualCurrent = livePredecessor?.id ?? family.currentId ?? null;
            if (actualCurrent !== expectedCurrentId) {
                throw new StoreError(409, 'stale_state', 'Another run is now active for this campaign. Refresh and try again.');
            }
        }
        // A confirmation that names the family's runs must name the live one exactly.
        const confirmedLive = expectedCurrentId !== undefined || expectedCurrentSeq !== undefined;
        if (livePredecessor && confirmedLive
            && (expectedCurrentId !== livePredecessor.id || expectedCurrentSeq !== livePredecessor.state.seq)) {
            throw new StoreError(409, 'stale_state', 'This adventure moved on before loading. Refresh and try again.');
        }
        if (livePredecessor && (livePredecessor.state.pending?.jobId || isJobActive?.(livePredecessor.id))) {
            throw new StoreError(409, 'campaign_busy', 'Wait for the current turn to finish before loading the save.');
        }

        // Replacing an already-active (unparked) live predecessor keeps active Hall slots flat.
        const predecessorHoldsActiveSlot = Boolean(
            livePredecessor && (livePredecessor.state.status === 'active' || livePredecessor.state.status === 'ending') && !livePredecessor.state.parked,
        );
        const reg = readRegister(root);
        const activeSlotsUsed = countActive(reg);
        const needsHallSlot = !predecessorHoldsActiveSlot && activeSlotsUsed >= MAX_ACTIVE_CAMPAIGNS;

        if (needsHallSlot) {
            const parkable = listParkableActive(root, { excludeId: livePredecessor?.id ?? null, isJobActive });
            if (!parkId) {
                throw new StoreError(
                    409,
                    'choose_park',
                    'Your Hall is full. Choose one active adventure to wait while this save loads.',
                    { active: parkable },
                );
            }
            if (!parkable.some(entry => entry.id === parkId)) {
                throw new StoreError(
                    409,
                    'cannot_park',
                    'Choose one of your currently active adventures to wait.',
                    { active: parkable },
                );
            }
        }

        const { slotDir, manifest, digest } = inspected;
        const slotCampaign = readJson(path.join(slotDir, 'campaign.json'), CAMPAIGN_SCHEMA);
        const slotWorld = readJson(path.join(slotDir, 'world.json'), WORLD_SCHEMA);
        const slotState = readJson(path.join(slotDir, 'state.json'));
        const slotTurns = readJson(path.join(slotDir, 'turns.json'));
        const slotPersona = readJson(path.join(slotDir, 'persona.json'), PERSONA_SCHEMA, { optional: true });
        const slotPowers = readJson(path.join(slotDir, 'powers.json'), POWERS_SCHEMA, { optional: true });
        const slotCast = readJson(path.join(slotDir, 'cast.json'), CAST_SCHEMA, { optional: true });

        const continuationId = newId();
        const nextLoadCount = (family.loadCount ?? 0) + 1;
        const staging = path.join(campaignsDir(root), `.creating-${continuationId}`);
        const finalDir = campaignDir(root, continuationId);
        fs.mkdirSync(staging, { recursive: true });

        try {
            const secret = createSecret(staging);
            const seedCommit = seedCommitFor(secret.seed);
            const origin = {
                schema: ORIGIN_SCHEMA,
                familyId,
                sourceId: manifest.sourceId,
                saveDigest: digest,
                savedTurn: manifest.turn,
                savedAct: manifest.act,
                savedSeq: manifest.seq,
                loadCount: nextLoadCount,
                loadedAt: at,
                continuedFromSave: true,
            };

            const nextCampaign = {
                ...clone(slotCampaign),
                schema: CAMPAIGN_SCHEMA,
                id: continuationId,
                familyId,
                createdAt: slotCampaign.createdAt ?? at,
                continuedAt: at,
                frozen: {
                    ...clone(slotCampaign.frozen ?? {}),
                    seedCommit,
                    origin,
                },
            };

            writeFileAtomic(campaignFile(staging, 'campaign.json'), jsonText(nextCampaign));
            writeFileAtomic(campaignFile(staging, 'world.json'), jsonText(slotWorld));
            if (slotPersona) writeFileAtomic(campaignFile(staging, 'persona.json'), jsonText(slotPersona));
            if (slotPowers) writeFileAtomic(campaignFile(staging, 'powers.json'), jsonText(slotPowers));
            if (slotCast) writeFileAtomic(campaignFile(staging, 'cast.json'), jsonText(slotCast));
            copySlotAssets(slotDir, staging);
            const slotRoom = roomAtTurn(readRoom(slotDir), manifest.turn);
            if (slotRoom) writeFileAtomic(campaignFile(staging, CHATROOM_FILE), jsonText(slotRoom));

            const initialState = clone(slotState);
            initialState.status = 'active';
            initialState.parked = false;
            initialState.parkedAt = null;
            initialState.pending = null;
            initialState.ending = null;
            initialState.epilogue = null;
            initialState.sealedAt = null;
            initialState.closure = null;
            initialState.continuedTo = null;
            initialState.assets = rebaseAssetSlots(initialState.assets, continuationId);
            // Levelling carries on (plan 9.9): the level and the sheet stay, the marks start again.
            if (initialState.levels) {
                initialState.levels.marks = 0;
                initialState.levels.reasons = [];
                refreshLevelCap(initialState);
            }

            const batch = buildBatch({
                head: { seq: 0, hash: genesisHash(continuationId) },
                at,
                events: [{
                    type: 'campaign.begun',
                    turn: initialState.turn ?? 0,
                    data: {
                        frozenHash: frozenHash(nextCampaign.frozen),
                        seedCommit,
                        origin,
                        state: initialState,
                        prefixTurns: Array.isArray(slotTurns?.turns) ? slotTurns.turns : [],
                        prefixResolvedTurns: Number.isInteger(slotTurns?.resolvedTurns) ? slotTurns.resolvedTurns : 0,
                    },
                }],
            });
            let state = null;
            for (const record of batch.records) {
                state = reduce(state, record);
            }
            appendBatch(eventsPath(staging), batch);
            writeState(staging, state);

            // Every draw the family already committed binds the new run, even one
            // whose family record write was cut short.
            reconcileFamilyDraws(root, familyId, familyRunDirs(root, [...family.runIds, ...(livePredecessor ? [livePredecessor.id] : [])]), { at });

            // Durable load intent before mutating Hall / predecessor. It carries
            // everything finalisation publishes, so recovery finishes the same load.
            const intent = {
                familyId,
                continuationId,
                predecessorId: livePredecessor?.id ?? null,
                parkId: needsHallSlot ? parkId : null,
                requestId: requestId ?? null,
                revision: family.revision + 1,
                loadCount: nextLoadCount,
                loadedTurn: manifest.turn,
                loadedAct: manifest.act,
                startedAt: at,
            };
            fs.mkdirSync(loadIntentsDir(root), { recursive: true });
            writeJsonAtomic(loadIntentPath(root, familyId), intent);

            if (needsHallSlot && parkId) {
                parkCampaignNow(root, parkId, { at, reason: 'full-hall-load', shadowDir, isJobActive });
            }

            fs.renameSync(staging, finalDir);
            fsyncDirectory(campaignsDir(root));
            syncRegisterRow(root, continuationId, state, nextCampaign, { shadowDir });
            crashPoint('load:after-rename');

            const nextFamily = finaliseLoad(root, intent, { shadowDir });

            return {
                idempotent: false,
                id: continuationId,
                familyId,
                revision: nextFamily.revision,
                loadedTurn: manifest.turn,
                loadedAct: manifest.act,
                loadCount: nextLoadCount,
                parkedId: needsHallSlot ? parkId : null,
                predecessorId: livePredecessor?.id ?? null,
            };
        } catch (err) {
            removePath(staging);
            throw err;
        }
    });
}

/**
 * Resumes a parked active adventure back into the Hall. If the Hall already
 * holds MAX_ACTIVE_CAMPAIGNS active runs, requires the player to pick one
 * active adventure to park (`choose_park`).
 */
export async function activateParkedCampaign(root, {
    campaignId,
    expectedSeq = null,
    seq = null,
    parkId = null,
    park = null,
    isJobActive = null,
    isBusy = null,
    at = new Date().toISOString(),
    shadowDir,
}) {
    const resolvedExpectedSeq = expectedSeq ?? seq ?? null;
    const resolvedParkId = parkId ?? park ?? null;
    const resolvedBusy = isJobActive ?? isBusy ?? null;
    const familyId = resolveFamilyId(root, campaignId);
    return withFamilyLock(root, familyId, () => {
        const loaded = loadCampaign(root, campaignId);
        if (loaded.state.status !== 'active') {
            throw new StoreError(409, 'not_active', 'That adventure is no longer active.');
        }
        if (loaded.state.parked !== true) {
            return { id: campaignId, seq: loaded.state.seq, parkedId: null, alreadyActive: true };
        }
        if (resolvedExpectedSeq !== null && resolvedExpectedSeq !== undefined && loaded.state.seq !== resolvedExpectedSeq) {
            throw new StoreError(409, 'stale_state', 'This adventure changed. Refresh and try again.');
        }
        const reg = readRegister(root);
        const activeSlotsUsed = countActive(reg);
        if (activeSlotsUsed >= MAX_ACTIVE_CAMPAIGNS) {
            const parkable = listParkableActive(root, { excludeId: campaignId, isJobActive: resolvedBusy });
            if (!resolvedParkId) {
                throw new StoreError(
                    409,
                    'choose_park',
                    'Your Hall is full. Choose one active adventure to wait while this one resumes.',
                    { active: parkable },
                );
            }
            if (!parkable.some(entry => entry.id === resolvedParkId)) {
                throw new StoreError(
                    409,
                    'cannot_park',
                    'Choose one of your currently active adventures to wait.',
                    { active: parkable },
                );
            }
            parkCampaignNow(root, resolvedParkId, { at, reason: 'activate-parked', shadowDir, isJobActive: resolvedBusy });
        }

        const nextState = commitEvents(
            root,
            campaignId,
            loaded.state,
            [{ type: 'campaign.activated', turn: loaded.state.turn, data: { at } }],
            { at, campaign: loaded.campaign, shadowDir },
        );
        return {
            id: campaignId,
            seq: nextState.seq,
            parkedId: activeSlotsUsed >= MAX_ACTIVE_CAMPAIGNS ? resolvedParkId : null,
            alreadyActive: false,
        };
    });
}

function familyRunDirs(root, runIds) {
    const out = [];
    for (const id of new Set(runIds)) {
        if (!isCampaignId(id)) continue;
        const live = campaignDir(root, id);
        const sealed = archiveDir(root, id);
        if (exists(live)) out.push({ id, dir: live });
        else if (exists(sealed)) out.push({ id, dir: sealed });
    }
    return out;
}

/**
 * Finishes a load once its continuation folder is in place. Safe to repeat
 * after a crash at any step: the predecessor is closed and sealed once, the
 * family record and the request receipt are published once, and the intent
 * is removed only after both.
 */
function finaliseLoad(root, intent, { shadowDir } = {}) {
    const at = intent.startedAt ?? new Date().toISOString();
    const predecessorId = isCampaignId(intent.predecessorId) ? intent.predecessorId : null;
    if (predecessorId && exists(campaignDir(root, predecessorId))) {
        const pred = loadCampaign(root, predecessorId);
        if (pred.state.status !== 'archived' && pred.state.continuedTo !== intent.continuationId) {
            commitEvents(
                root,
                predecessorId,
                pred.state,
                [{ type: 'campaign.continued', turn: pred.state.turn, data: { toId: intent.continuationId, at } }],
                { at, campaign: pred.campaign, shadowDir },
            );
        }
        crashPoint('load:after-close');
        sealCampaign(root, predecessorId, { at, shadowDir });
    }
    crashPoint('load:after-seal');

    const family = readFamily(root, intent.familyId, { shadowDir });
    const receiptKey = intent.requestId ? `load:${intent.requestId}` : null;
    const published = family.currentId === intent.continuationId
        && family.runIds.includes(intent.continuationId)
        && (!receiptKey || family.requestReceipts?.[receiptKey]?.id === intent.continuationId);
    const next = published ? family : writeFamily(root, {
        ...family,
        revision: Math.max(family.revision + 1, Number.isInteger(intent.revision) ? intent.revision : 0),
        currentId: intent.continuationId,
        loadCount: Math.max(family.loadCount ?? 0, Number.isInteger(intent.loadCount) ? intent.loadCount : 0),
        runIds: [...family.runIds, intent.continuationId, ...(predecessorId ? [predecessorId] : [])],
        requestReceipts: {
            ...family.requestReceipts,
            ...(receiptKey ? {
                [receiptKey]: {
                    id: intent.continuationId,
                    loadedTurn: intent.loadedTurn ?? null,
                    loadedAct: intent.loadedAct ?? null,
                    loadCount: intent.loadCount ?? family.loadCount,
                    parkedId: intent.parkId ?? null,
                    predecessorId,
                    at,
                },
            } : {}),
        },
    }, { shadowDir });
    crashPoint('load:after-family');
    removePath(loadIntentPath(root, intent.familyId));
    return next;
}

/**
 * Cleans up any interrupted load intent during account recovery. If the
 * continuation run already landed in campaigns/, finishes the same load;
 * otherwise drops the intent. An intent whose finalisation fails is kept for
 * the next recovery.
 */
export function reconcilePendingLoads(root, { shadowDir } = {}) {
    const dir = loadIntentsDir(root);
    if (!exists(dir)) return [];
    const actions = [];
    for (const name of fs.readdirSync(dir).sort()) {
        if (!name.endsWith('.json')) continue;
        const familyId = name.slice(0, -5);
        if (!isCampaignId(familyId)) continue;
        const intentPath = path.join(dir, name);
        let intent = null;
        try {
            intent = readJson(intentPath, null, { optional: true });
        } catch {
            intent = null;
        }
        if (intent?.continuationId && isCampaignId(intent.continuationId) && exists(campaignDir(root, intent.continuationId))) {
            try {
                finaliseLoad(root, { ...intent, familyId }, { shadowDir });
                actions.push({ familyId, action: 'load-intent-finalised' });
            } catch (error) {
                actions.push({ familyId, action: 'load-intent-deferred', code: error?.code ?? 'error' });
            }
            continue;
        }
        removePath(intentPath);
        actions.push({ familyId, action: 'load-intent-cleaned' });
    }
    return actions;
}

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { clone, sha256Hex } from '../rules/canonical.js';
import { CHATROOM_FILE, readRoom, roomAtTurn } from './chatroom.js';
import { readLog } from './events.js';
import { exists, fsyncDirectory, readJson, removePath, writeFileAtomic, writeJsonAtomic } from './files.js';
import {
    StoreError,
    assertCampaignId,
    campaignFile,
    familyDir,
    familyDrawsPath,
    familyRecordPath,
    familySlotDir,
    familySlotManifestPath,
    isCampaignId,
    saveIntentPath,
    saveIntentsDir,
} from './paths.js';
import { publicTurn } from './public.js';
import { reduce } from './reducer.js';
import { readFamilyReceipt, readRegister, syncFamilyReceipt } from './register.js';
import {
    CAST_SCHEMA,
    DRAWS_SCHEMA,
    FAMILY_SCHEMA,
    PERSONA_SCHEMA,
    POWERS_SCHEMA,
    SAVE_SCHEMA,
    WORLD_SCHEMA,
} from './schemas.js';
import { eventsPath } from './state.js';

const SAVE_PHASES = new Set(['awaiting-choice', 'awaiting-advance']);
const MAX_RECEIPTS = 40;
const FAMILY_LOCKS = new Map();

function jsonText(value) {
    return `${JSON.stringify(value, null, 2)}\n`;
}

function hmacHex(keyHex, payload) {
    return crypto.createHmac('sha256', Buffer.from(keyHex, 'hex')).update(payload).digest('hex');
}

function timingSafeHexEqual(a, b) {
    if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
    try {
        return crypto.timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
    } catch {
        return false;
    }
}

export function familyIdOf(campaignOrRow) {
    const candidate = campaignOrRow?.frozen?.origin?.familyId
        ?? campaignOrRow?.origin?.familyId
        ?? campaignOrRow?.familyId
        ?? campaignOrRow?.id
        ?? campaignOrRow?.campaignId
        ?? null;
    return isCampaignId(candidate) ? candidate : null;
}

export const familyIdFor = familyIdOf;

export function tierDisplayLabelFor(tier, origin) {
    if (tier === 'ironcat' && origin?.continuedFromSave === true) {
        return 'Ironcat · Continued from save';
    }
    return null;
}

/**
 * Serialises save/load operations for the same campaign family within this
 * process so parallel double-save or double-load requests never race.
 */
export function withFamilyLock(root, familyId, fn) {
    assertCampaignId(familyId);
    const key = `${path.resolve(root)}::${familyId}`;
    const prev = FAMILY_LOCKS.get(key) ?? Promise.resolve();
    let release;
    const gate = new Promise(resolve => {
        release = resolve;
    });
    const tail = prev.then(() => gate);
    FAMILY_LOCKS.set(key, tail);
    return prev.then(async () => {
        try {
            return await fn();
        } finally {
            release();
            if (FAMILY_LOCKS.get(key) === tail) {
                FAMILY_LOCKS.delete(key);
            }
        }
    });
}

function defaultFamily(familyId) {
    return {
        schema: FAMILY_SCHEMA,
        familyId,
        revision: 0,
        saveUsed: false,
        saveDigest: null,
        savedAt: null,
        savedTurn: null,
        savedAct: null,
        savedSeq: null,
        sourceId: familyId,
        currentId: familyId,
        loadCount: 0,
        runIds: [familyId],
        removed: false,
        requestReceipts: {},
    };
}

function trimReceipts(receipts = {}) {
    const entries = Object.entries(receipts);
    if (entries.length <= MAX_RECEIPTS) return receipts;
    const kept = entries.slice(entries.length - MAX_RECEIPTS);
    return Object.fromEntries(kept);
}

/**
 * Reads the durable family record merged monotonically with primary/shadow
 * register receipts and on-disk save slot/intent markers.
 */
export function readFamily(root, familyId, { campaign = null, shadowDir } = {}) {
    assertCampaignId(familyId);
    const disk = readJson(familyRecordPath(root, familyId), FAMILY_SCHEMA, { optional: true });
    const reg = readFamilyReceipt(root, familyId, { shadowDir });
    const hasIntent = exists(saveIntentPath(root, familyId));
    const hasSlot = exists(familySlotDir(root, familyId)) || exists(familySlotManifestPath(root, familyId));
    const originUsed = campaign?.frozen?.origin?.continuedFromSave === true || campaign?.origin?.continuedFromSave === true;

    const base = defaultFamily(familyId);
    const merged = {
        ...base,
        ...(disk ?? {}),
        familyId,
        revision: Math.max(Number(disk?.revision ?? 0), 0),
        saveUsed: Boolean(disk?.saveUsed || reg?.saveUsed || hasIntent || hasSlot || originUsed),
        saveDigest: disk?.saveDigest || reg?.saveDigest || null,
        savedAt: disk?.savedAt || reg?.savedAt || null,
        savedTurn: Number.isInteger(disk?.savedTurn) ? disk.savedTurn : null,
        savedAct: Number.isInteger(disk?.savedAct) ? disk.savedAct : null,
        savedSeq: Number.isInteger(disk?.savedSeq) ? disk.savedSeq : null,
        sourceId: disk?.sourceId || reg?.sourceId || familyId,
        currentId: disk?.currentId || reg?.currentId || campaign?.id || familyId,
        loadCount: Math.max(Number(disk?.loadCount ?? 0), Number(reg?.loadCount ?? 0)),
        runIds: [...new Set([
            familyId,
            ...(Array.isArray(disk?.runIds) ? disk.runIds : []),
            ...(Array.isArray(reg?.runIds) ? reg.runIds : []),
            ...(isCampaignId(campaign?.id) ? [campaign.id] : []),
        ])].filter(isCampaignId).sort(),
        removed: Boolean(disk?.removed || reg?.removed),
        requestReceipts: disk?.requestReceipts && typeof disk.requestReceipts === 'object' ? clone(disk.requestReceipts) : {},
    };
    return merged;
}

export function writeFamily(root, family, { shadowDir } = {}) {
    assertCampaignId(family.familyId);
    const next = {
        ...defaultFamily(family.familyId),
        ...family,
        schema: FAMILY_SCHEMA,
        runIds: [...new Set([family.familyId, ...(family.runIds ?? [])])].filter(isCampaignId).sort(),
        requestReceipts: trimReceipts(family.requestReceipts ?? {}),
    };
    fs.mkdirSync(familyDir(root, next.familyId), { recursive: true });
    writeJsonAtomic(familyRecordPath(root, next.familyId), next);
    syncFamilyReceipt(root, {
        familyId: next.familyId,
        saveUsed: next.saveUsed,
        saveDigest: next.saveDigest,
        savedAt: next.savedAt,
        sourceId: next.sourceId,
        currentId: next.currentId,
        loadCount: next.loadCount,
        runIds: next.runIds,
        removed: next.removed,
    }, { shadowDir });
    return next;
}

function readRawFile(filePath) {
    try {
        return fs.readFileSync(filePath);
    } catch {
        return null;
    }
}

/**
 * Verifies the write-once save slot bytes, HMAC signature, file digests and
 * pinned manifest digest against the family receipt.
 */
export function inspectSaveSlot(root, familyId, { expectedDigest = null } = {}) {
    assertCampaignId(familyId);
    return inspectSnapshot(familySlotDir(root, familyId), familyId, { expectedDigest });
}

/** Checks a signed snapshot folder: its manifest, its signature and every file in it. */
export function inspectSnapshot(slotDir, familyId, { expectedDigest = null } = {}) {
    const manifestPath = path.join(slotDir, 'manifest.json');
    if (!exists(slotDir) || !exists(manifestPath)) {
        return { ok: false, exists: false, damaged: Boolean(expectedDigest), reason: 'save_missing', manifest: null, digest: null };
    }
    const manifestRaw = readRawFile(manifestPath);
    if (!manifestRaw) {
        return { ok: false, exists: true, damaged: true, reason: 'save_damaged', manifest: null, digest: null };
    }
    const digest = sha256Hex(manifestRaw);
    if (expectedDigest && digest !== expectedDigest) {
        return { ok: false, exists: true, damaged: true, reason: 'save_digest_mismatch', manifest: null, digest };
    }
    let manifest;
    try {
        manifest = JSON.parse(manifestRaw.toString('utf8'));
    } catch {
        return { ok: false, exists: true, damaged: true, reason: 'save_damaged', manifest: null, digest };
    }
    if (!manifest || manifest.schema !== SAVE_SCHEMA || manifest.familyId !== familyId) {
        return { ok: false, exists: true, damaged: true, reason: 'save_damaged', manifest: null, digest };
    }
    if (jsonText(manifest) !== manifestRaw.toString('utf8')) {
        return { ok: false, exists: true, damaged: true, reason: 'save_damaged', manifest: null, digest };
    }
    const keyRecord = readJson(path.join(slotDir, 'slot-secret.json'), null, { optional: true });
    const signKey = keyRecord?.signKey;
    if (typeof signKey !== 'string' || !/^[0-9a-f]{64}$/.test(signKey)) {
        return { ok: false, exists: true, damaged: true, reason: 'save_damaged', manifest: null, digest };
    }
    const unsigned = { ...manifest };
    const sig = unsigned.signature;
    delete unsigned.signature;
    const expectedSig = hmacHex(signKey, jsonText(unsigned));
    if (!timingSafeHexEqual(sig, expectedSig)) {
        return { ok: false, exists: true, damaged: true, reason: 'save_signature', manifest: null, digest };
    }
    const files = manifest.files ?? {};
    for (const rel of Object.keys(files).sort()) {
        if (rel.includes('..') || path.isAbsolute(rel)) {
            return { ok: false, exists: true, damaged: true, reason: 'save_damaged', manifest: null, digest };
        }
        const bytes = readRawFile(path.join(slotDir, rel));
        if (!bytes || sha256Hex(bytes) !== files[rel]) {
            return { ok: false, exists: true, damaged: true, reason: `save_file:${rel}`, manifest: null, digest };
        }
    }
    return { ok: true, exists: true, damaged: false, reason: null, manifest, digest, slotDir };
}

function collectFullTurns(dir, campaign) {
    const log = readLog(eventsPath(dir), campaign.id);
    let state = null;
    const turns = [];
    let resolvedTurns = 0;
    for (const record of log.events) {
        if (record.type === 'campaign.begun') {
            if (Array.isArray(record.data?.prefixTurns)) {
                const begun = record.data.state;
                turns.push(...(begun?.kamige ? record.data.prefixTurns.map(turn => publicTurn(turn, begun)) : clone(record.data.prefixTurns)));
            }
            if (Number.isInteger(record.data?.prefixResolvedTurns)) {
                resolvedTurns = record.data.prefixResolvedTurns;
            }
        }
        state = reduce(state, record);
        if (record.type === 'roll.resolved') {
            resolvedTurns += 1;
        }
        if (record.type === 'turn.narrated' && state.turns?.length) {
            turns.push(publicTurn(state.turns[state.turns.length - 1], state));
        }
    }
    return { turns, resolvedTurns, headSeq: log.head.seq, headHash: log.head.hash };
}

function copyAssetsInto(sourceDir, destAssetsDir, filesMap) {
    const srcAssets = path.join(sourceDir, 'assets');
    if (!exists(srcAssets)) return;
    const entries = fs.readdirSync(srcAssets, { withFileTypes: true })
        .filter(entry => entry.isFile())
        .map(entry => entry.name)
        .sort();
    if (!entries.length) return;
    fs.mkdirSync(destAssetsDir, { recursive: true });
    for (const name of entries) {
        const bytes = fs.readFileSync(path.join(srcAssets, name));
        writeFileAtomic(path.join(destAssetsDir, name), bytes);
        filesMap[`assets/${name}`] = sha256Hex(bytes);
    }
}

export function canSaveState(state, { busy = false } = {}) {
    if (!state) return { ok: false, reason: 'not_active' };
    if (state.status !== 'active') return { ok: false, reason: 'not_active' };
    if (state.parked === true) return { ok: false, reason: 'parked' };
    if (busy || state.pending?.jobId) return { ok: false, reason: 'busy' };
    if (state.ending) return { ok: false, reason: 'ending' };
    if (state.mode === 'battle') return { ok: false, reason: 'in_battle' };
    if (state.mode === 'dialogue' || state.adventure?.talk) return { ok: false, reason: 'in_dialogue' };
    if (!state.opening) return { ok: false, reason: 'before_opening' };
    if (!SAVE_PHASES.has(state.phase)) return { ok: false, reason: 'not_settled' };
    return { ok: true, reason: null };
}

/**
 * The family's playable (active, ending or parked) run and its readable
 * Chronicles, from the Campaign Register that every committed batch updates.
 */
export function familyScope(register, familyId) {
    let live = null;
    let chronicles = 0;
    for (const [runId, row] of Object.entries(register?.campaigns ?? {})) {
        if ((row?.familyId ?? runId) !== familyId || row.removedFromDevice || row.status === 'removed') continue;
        if (row.status === 'archived') chronicles += 1;
        else if (!live || row.seq > live.seq) live = { id: runId, seq: row.seq, turn: row.turn, parked: row.parked === true };
    }
    return {
        liveId: live?.id ?? null,
        liveSeq: live?.seq ?? null,
        liveTurn: live?.turn ?? null,
        liveParked: live?.parked ?? false,
        chronicles,
    };
}

/**
 * Summarises save availability for any run in a family (live, parked, ending,
 * or archived). Safe to expose to the browser outside the sealed Chronicle.
 */
export function summarizeSave(root, { campaign = null, id = null, campaignId = null, registerRow = null, state = null, busy = false, shadowDir } = {}) {
    const resolvedId = id ?? campaignId ?? campaign?.id ?? null;
    const register = readRegister(root, shadowDir);
    const regRow = registerRow ?? (resolvedId ? register?.campaigns?.[resolvedId] ?? null : null);
    const familyId = familyIdOf(campaign) || regRow?.familyId || (isCampaignId(resolvedId) ? resolvedId : null);
    if (!familyId) {
        return {
            familyId: null,
            used: false,
            available: false,
            damaged: false,
            canSave: false,
            canLoad: false,
            reason: 'bad_id',
            turn: null,
            act: null,
            savedAt: null,
            revision: 0,
            sourceId: null,
            currentId: null,
            currentSeq: state?.seq ?? null,
            loadCount: 0,
            continuedFromSave: false,
            tierDisplayLabel: null,
        };
    }
    const family = readFamily(root, familyId, { campaign, shadowDir });
    const inspected = family.saveUsed
        ? inspectSaveSlot(root, familyId, { expectedDigest: family.saveDigest })
        : { ok: false, exists: false, damaged: false, reason: null, manifest: null };

    const used = family.saveUsed;
    const damaged = used && !inspected.ok;
    const available = used && inspected.ok && !family.removed;
    const eligibility = canSaveState(state, { busy });
    const canSave = !used && !family.removed && eligibility.ok;
    const canLoad = available && !busy;

    let reason = null;
    if (family.removed) reason = 'campaign_removed';
    else if (damaged) reason = 'save_damaged';
    else if (used) reason = 'save_used';
    else if (!eligibility.ok) reason = eligibility.reason;

    const origin = campaign?.frozen?.origin ?? null;
    const tier = campaign?.frozen?.tier ?? state?.tierId ?? null;
    const scope = familyScope(register, familyId);
    if (state && resolvedId && scope.liveId === resolvedId) scope.liveSeq = state.seq;

    return {
        ...scope,
        familyId,
        used,
        available,
        damaged,
        canSave,
        canLoad,
        reason,
        turn: inspected.manifest?.turn ?? family.savedTurn ?? null,
        act: inspected.manifest?.act ?? family.savedAct ?? null,
        savedAt: inspected.manifest?.savedAt ?? family.savedAt ?? null,
        revision: family.revision,
        sourceId: family.sourceId,
        currentId: scope.liveId ?? family.currentId,
        currentSeq: scope.liveSeq ?? state?.seq ?? null,
        loadCount: family.loadCount,
        continuedFromSave: origin?.continuedFromSave === true,
        tierDisplayLabel: tierDisplayLabelFor(tier, origin),
    };
}

/**
 * Writes a run as it stands into `dir`, signed and complete, so it can be opened without the run that made it.
 * @returns {{digest: string, manifest: object}}
 */
export function writeSnapshot(dir, { familyId, campaign, world, state, sourceDir, at, more = {} }) {
    const filesMap = {};
    const writePinned = (name, value) => {
        const text = jsonText(value);
        writeFileAtomic(path.join(dir, name), text);
        filesMap[name] = sha256Hex(text);
    };

    const full = collectFullTurns(sourceDir, campaign);
    const cleanState = clone(state);
    cleanState.pending = null;
    cleanState.parked = false;
    const worldDoc = world ?? readJson(campaignFile(sourceDir, 'world.json'), WORLD_SCHEMA);

    writePinned('campaign.json', campaign);
    writePinned('world.json', worldDoc);
    writePinned('state.json', cleanState);
    writePinned('turns.json', {
        turns: full.turns,
        resolvedTurns: full.resolvedTurns,
    });

    const optionalFiles = [
        ['persona.json', PERSONA_SCHEMA],
        ['powers.json', POWERS_SCHEMA],
        ['cast.json', CAST_SCHEMA],
    ];
    for (const [name, schema] of optionalFiles) {
        const opt = readJson(campaignFile(sourceDir, name), schema, { optional: true });
        if (opt) writePinned(name, opt);
    }
    // The Chatroom's feeds travel with the save; a campaign that never had it saves exactly as before.
    const room = roomAtTurn(readRoom(sourceDir), state.turn);
    if (room) writePinned(CHATROOM_FILE, room);
    copyAssetsInto(sourceDir, path.join(dir, 'assets'), filesMap);

    const signKey = crypto.randomBytes(32).toString('hex');
    writeFileAtomic(path.join(dir, 'slot-secret.json'), jsonText({ signKey }), { mode: 0o600 });

    const manifestBody = {
        schema: SAVE_SCHEMA,
        familyId,
        sourceId: campaign.id,
        title: campaign.title,
        tier: campaign.frozen?.tier ?? state.tierId ?? null,
        length: state.lengthOverride ?? state.lengthId ?? campaign.frozen?.length ?? null,
        turn: state.turn,
        act: state.act,
        seq: state.seq,
        headHash: state.headHash ?? full.headHash,
        savedAt: at,
        ...more,
        files: filesMap,
    };
    const signature = hmacHex(signKey, jsonText(manifestBody));
    const manifest = { ...manifestBody, signature };
    const manifestText = jsonText(manifest);
    writeFileAtomic(path.join(dir, 'manifest.json'), manifestText);
    return { digest: sha256Hex(manifestText), manifest };
}

/**
 * Permanently spends this campaign family's single manual save slot.
 * Write-once, idempotent on identical requestId, and serialised per family.
 */
export async function createOneTimeSave(root, {
    campaign,
    world,
    state,
    campaignDir: sourceDir,
    requestId,
    expectedSeq,
    expectedRevision = null,
    busy = false,
    at = new Date().toISOString(),
    shadowDir,
}) {
    const familyId = familyIdOf(campaign);
    if (!familyId) {
        throw new StoreError(400, 'bad_id', 'That campaign id is not valid.');
    }
    return withFamilyLock(root, familyId, () => {
        const family = readFamily(root, familyId, { campaign, shadowDir });
        if (family.removed) {
            throw new StoreError(410, 'campaign_removed', 'This campaign has been removed.');
        }
        if (requestId && family.requestReceipts?.[`save:${requestId}`]) {
            const summary = summarizeSave(root, { campaign, state, busy: false, shadowDir });
            return { idempotent: true, save: summary };
        }
        if (family.saveUsed) {
            throw new StoreError(409, 'save_used', 'This campaign has already used its only save.');
        }
        if (expectedSeq !== undefined && expectedSeq !== null && state.seq !== expectedSeq) {
            throw new StoreError(409, 'stale_state', 'The campaign moved on before saving. Refresh and try again.');
        }
        if (expectedRevision !== undefined && expectedRevision !== null && family.revision !== expectedRevision) {
            throw new StoreError(409, 'stale_state', 'The save state changed. Refresh and try again.');
        }
        const eligibility = canSaveState(state, { busy });
        if (!eligibility.ok) {
            throw new StoreError(409, 'save_not_ready', 'Finish the current turn before using your one-time save.', { reason: eligibility.reason });
        }

        // 1. Durable commit intent BEFORE writing the slot so crashes never reset save-used.
        fs.mkdirSync(saveIntentsDir(root), { recursive: true });
        writeJsonAtomic(saveIntentPath(root, familyId), {
            familyId,
            sourceId: campaign.id,
            requestId: requestId ?? null,
            turn: state.turn,
            act: state.act,
            seq: state.seq,
            startedAt: at,
        });

        const slotFinalDir = familySlotDir(root, familyId);
        if (exists(slotFinalDir)) {
            throw new StoreError(409, 'save_used', 'This campaign has already used its only save.');
        }

        const stagingDir = path.join(familyDir(root, familyId), `.slot-${crypto.randomBytes(6).toString('hex')}`);
        fs.mkdirSync(stagingDir, { recursive: true });

        try {
            const { digest: saveDigest } = writeSnapshot(stagingDir, { familyId, campaign, world, state, sourceDir, at });

            fs.renameSync(stagingDir, slotFinalDir);
            fsyncDirectory(familyDir(root, familyId));

            const nextFamily = writeFamily(root, {
                ...family,
                revision: family.revision + 1,
                saveUsed: true,
                saveDigest,
                savedAt: at,
                savedTurn: state.turn,
                savedAct: state.act,
                savedSeq: state.seq,
                sourceId: campaign.id,
                currentId: campaign.id,
                runIds: [...family.runIds, campaign.id],
                requestReceipts: {
                    ...family.requestReceipts,
                    ...(requestId ? { [`save:${requestId}`]: { at, saveDigest, turn: state.turn } } : {}),
                },
            }, { shadowDir });

            removePath(saveIntentPath(root, familyId));

            return {
                idempotent: false,
                save: summarizeSave(root, { campaign, state, busy: false, shadowDir }),
                family: nextFamily,
            };
        } catch (err) {
            removePath(stagingDir);
            throw err;
        }
    });
}

/**
 * Loads the persisted first-committed draws for a family so reloading a save
 * cannot fish for different dice on an already-resolved (turn, slot).
 */
export function readFamilyDraws(root, familyId) {
    if (!isCampaignId(familyId)) return {};
    const record = readJson(familyDrawsPath(root, familyId), DRAWS_SCHEMA, { optional: true });
    if (!record || typeof record.draws !== 'object' || !record.draws) return {};
    return record.draws;
}

function drawEntriesOf(events, runId) {
    const out = [];
    for (const ev of events) {
        if (ev?.type === 'roll.resolved' && Number.isInteger(ev?.data?.roll)) {
            const turn = ev.data?.turn ?? ev.turn;
            const slot = ev.data?.slot ?? 'check';
            if (!Number.isInteger(turn) || typeof slot !== 'string' || !slot) continue;
            const sourceRunId = ev.data.sourceRunId || runId;
            const pair = ev.data.pair;
            if (Array.isArray(pair?.slots) && Array.isArray(pair?.rolls) && pair.slots.length === 2 && pair.rolls.every(Number.isInteger)) {
                pair.slots.forEach((drawSlot, index) => out.push({ key: `${turn}:${drawSlot}`, roll: pair.rolls[index], sourceRunId }));
                continue;
            }
            out.push({ key: `${turn}:${slot}`, roll: ev.data.roll, sourceRunId });
        }
        const draws = ev?.data?.draws;
        if (draws && typeof draws === 'object' && !Array.isArray(draws)) {
            for (const [key, roll] of Object.entries(draws)) {
                if (Number.isInteger(roll) && /^\d+:./.test(key)) out.push({ key, roll, sourceRunId: runId });
            }
        }
    }
    return out;
}

function mergeFamilyDraws(root, familyId, entries, at) {
    if (!entries.length) return 0;
    const draws = { ...readFamilyDraws(root, familyId) };
    let added = 0;
    for (const entry of entries) {
        if (draws[entry.key]) continue;
        draws[entry.key] = { roll: entry.roll, sourceRunId: entry.sourceRunId, recordedAt: at };
        added += 1;
    }
    if (!added) return 0;
    fs.mkdirSync(familyDir(root, familyId), { recursive: true });
    writeJsonAtomic(familyDrawsPath(root, familyId), {
        schema: DRAWS_SCHEMA,
        familyId,
        draws,
    });
    return added;
}

export function recordFamilyDraws(root, familyId, runId, events = [], { at = new Date().toISOString() } = {}) {
    if (!isCampaignId(familyId) || !isCampaignId(runId) || !Array.isArray(events) || !events.length) {
        return;
    }
    mergeFamilyDraws(root, familyId, drawEntriesOf(events, runId), at);
}

/**
 * Rebuilds missing draw entries from every committed run of a family, oldest
 * run first, so a draw committed just before a crash still binds the next
 * continuation. Existing entries always win.
 */
export function reconcileFamilyDraws(root, familyId, runs, { at = new Date().toISOString() } = {}) {
    if (!isCampaignId(familyId)) return 0;
    const logs = [];
    for (const { id, dir } of runs) {
        if (!isCampaignId(id) || !dir || !exists(dir)) continue;
        try {
            const log = readLog(eventsPath(dir), id);
            if (log.events.length) logs.push({ id, at: String(log.events[0].at ?? ''), events: log.events });
        } catch {
            // An unreadable run is reported by recovery; its draws cannot be trusted.
        }
    }
    logs.sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id));
    return mergeFamilyDraws(root, familyId, logs.flatMap(log => drawEntriesOf(log.events, log.id)), at);
}

export function lookupFamilyDraw(committedDraws, turn, slot) {
    if (!committedDraws || typeof committedDraws !== 'object') return null;
    const entry = committedDraws[`${turn}:${slot}`];
    if (!entry || !Number.isInteger(entry.roll)) return null;
    return entry;
}

/**
 * Reconciles any interrupted save intent during account recovery.
 * If the slot finished moving into place, finalises family.json; otherwise
 * locks saveUsed in family/register so an interrupted attempt cannot be retried
 * into a second save, and removes temporary staging folders.
 */
export function reconcilePendingSaves(root, { shadowDir } = {}) {
    const dir = saveIntentsDir(root);
    if (!exists(dir)) return [];
    const actions = [];
    for (const name of fs.readdirSync(dir).sort()) {
        if (!name.endsWith('.json')) continue;
        const familyId = name.slice(0, -5);
        if (!isCampaignId(familyId)) continue;
        const intentPath = path.join(dir, name);
        const intent = readJson(intentPath, null, { optional: true });
        const fDir = familyDir(root, familyId);
        if (exists(fDir)) {
            for (const entry of fs.readdirSync(fDir)) {
                if (entry.startsWith('.slot-')) {
                    removePath(path.join(fDir, entry));
                }
            }
        }
        const inspected = inspectSaveSlot(root, familyId);
        const family = readFamily(root, familyId, { shadowDir });
        writeFamily(root, {
            ...family,
            revision: family.revision + 1,
            saveUsed: true,
            saveDigest: inspected.ok ? inspected.digest : family.saveDigest,
            savedAt: inspected.manifest?.savedAt ?? intent?.startedAt ?? family.savedAt,
            savedTurn: inspected.manifest?.turn ?? intent?.turn ?? family.savedTurn,
            savedAct: inspected.manifest?.act ?? intent?.act ?? family.savedAct,
            savedSeq: inspected.manifest?.seq ?? intent?.seq ?? family.savedSeq,
        }, { shadowDir });
        removePath(intentPath);
        actions.push({ familyId, action: inspected.ok ? 'save-intent-finalised' : 'save-intent-locked' });
    }
    return actions;
}

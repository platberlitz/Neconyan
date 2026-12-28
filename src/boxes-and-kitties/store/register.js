import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { clone, sha256Hex } from '../rules/canonical.js';
import { readLog } from './events.js';
import { reduceAll } from './reducer.js';
import { exists, listDirectories, readJson, writeJsonAtomic } from './files.js';
import {
    archiveDir,
    archiveRoot,
    campaignDir,
    campaignFile,
    campaignsDir,
    divergedDir,
    isCampaignId,
    registerPath,
    sharedCacheDir,
    StoreError,
} from './paths.js';
import { CAMPAIGN_SCHEMA, REGISTER_SCHEMA } from './schemas.js';

export { REGISTER_SCHEMA };

export const REGISTER_STATUSES = Object.freeze(['active', 'ending', 'archived', 'removed']);
export const STATUS_RANK = Object.freeze({ active: 0, ending: 1, archived: 2, removed: 3 });

const ROW_FIELDS = [
    'status',
    'seq',
    'turn',
    'headHash',
    'title',
    'tier',
    'length',
    'startedAt',
    'endedAt',
    'ending',
    'removedFromDevice',
    'removedAt',
    'diverged',
    'familyId',
    'saveUsed',
    'saveDigest',
    'parked',
    'continuedFromSave',
    'restartedFrom',
    'closure',
    'kind',
];

function normaliseFamilyReceipt(receipt = {}) {
    const out = {
        familyId: typeof receipt.familyId === 'string' ? receipt.familyId : null,
        saveUsed: receipt.saveUsed === true,
        saveDigest: typeof receipt.saveDigest === 'string' && receipt.saveDigest ? receipt.saveDigest : null,
        savedAt: typeof receipt.savedAt === 'string' ? receipt.savedAt : null,
        sourceId: typeof receipt.sourceId === 'string' ? receipt.sourceId : null,
        currentId: typeof receipt.currentId === 'string' ? receipt.currentId : null,
        loadCount: Number.isInteger(receipt.loadCount) && receipt.loadCount >= 0 ? receipt.loadCount : 0,
        runIds: Array.isArray(receipt.runIds) ? [...new Set(receipt.runIds.filter(isCampaignId))].sort() : [],
        removed: receipt.removed === true,
    };
    return out;
}

export function mergeFamilyReceipts(local, imported) {
    if (!local) return normaliseFamilyReceipt(imported);
    if (!imported) return normaliseFamilyReceipt(local);
    const a = normaliseFamilyReceipt(local);
    const b = normaliseFamilyReceipt(imported);
    return {
        familyId: a.familyId || b.familyId,
        saveUsed: a.saveUsed || b.saveUsed,
        saveDigest: a.saveDigest || b.saveDigest,
        savedAt: a.savedAt || b.savedAt,
        sourceId: a.sourceId || b.sourceId,
        currentId: a.loadCount >= b.loadCount ? (a.currentId || b.currentId) : (b.currentId || a.currentId),
        loadCount: Math.max(a.loadCount, b.loadCount),
        runIds: [...new Set([...a.runIds, ...b.runIds])].sort(),
        removed: a.removed || b.removed,
    };
}

function randomToken() {
    return crypto.randomBytes(12).toString('hex');
}

function rank(status) {
    return STATUS_RANK[status] ?? -1;
}

export function emptyRegister() {
    return { schema: REGISTER_SCHEMA, revision: 0, installId: randomToken(), writeId: null, campaigns: {} };
}

export function normaliseRow(row = {}) {
    const out = {};
    for (const field of ROW_FIELDS) {
        if (row[field] !== undefined) {
            out[field] = clone(row[field]);
        }
    }
    if (!REGISTER_STATUSES.includes(out.status)) {
        out.status = 'active';
    }
    out.seq = Number.isInteger(out.seq) && out.seq >= 0 ? out.seq : 0;
    out.turn = Number.isInteger(out.turn) && out.turn >= 0 ? out.turn : 0;
    out.headHash = typeof out.headHash === 'string' ? out.headHash : null;
    out.removedFromDevice = out.removedFromDevice === true;
    if (out.parked !== true) {
        delete out.parked;
    }
    if (out.kind !== 'kamige') {
        delete out.kind;
    }
    return out;
}

/**
 * Picks the row to keep when the same campaign appears on two copies of the
 * register: the further lifecycle step wins, then the later revision. A tie
 * on revision with a different chain head keeps the local row and reports a
 * divergence so the imported copy can be filed as read-only.
 */
export function mergeRows(local, imported) {
    if (!local) {
        return { row: normaliseRow(imported), winner: 'imported', diverged: false };
    }
    if (!imported) {
        return { row: normaliseRow(local), winner: 'local', diverged: false };
    }
    const a = normaliseRow(local);
    const b = normaliseRow(imported);
    if (rank(a.status) !== rank(b.status)) {
        return rank(a.status) > rank(b.status)
            ? { row: a, winner: 'local', diverged: false }
            : { row: b, winner: 'imported', diverged: false };
    }
    if (a.seq !== b.seq) {
        return a.seq > b.seq
            ? { row: a, winner: 'local', diverged: false }
            : { row: b, winner: 'imported', diverged: false };
    }
    if (a.headHash && b.headHash && a.headHash !== b.headHash) {
        return { row: { ...a, diverged: true }, winner: 'local', diverged: true };
    }
    return { row: a, winner: 'local', diverged: false };
}

export function mergeRegisters(local, imported) {
    const merged = {
        schema: REGISTER_SCHEMA,
        revision: Math.max(local?.revision ?? 0, imported?.revision ?? 0),
        installId: local?.installId ?? imported?.installId ?? randomToken(),
        writeId: local?.writeId ?? null,
        campaigns: {},
    };
    const decisions = {};
    const ids = new Set([...Object.keys(local?.campaigns ?? {}), ...Object.keys(imported?.campaigns ?? {})]);
    for (const id of [...ids].sort()) {
        if (!isCampaignId(id)) {
            continue;
        }
        const result = mergeRows(local?.campaigns?.[id], imported?.campaigns?.[id]);
        merged.campaigns[id] = result.row;
        decisions[id] = { winner: result.winner, diverged: result.diverged };
    }
    const familyIds = new Set([...Object.keys(local?.families ?? {}), ...Object.keys(imported?.families ?? {})]);
    if (familyIds.size > 0) {
        merged.families = {};
        for (const familyId of [...familyIds].sort()) {
            if (!isCampaignId(familyId)) continue;
            merged.families[familyId] = mergeFamilyReceipts(local?.families?.[familyId], imported?.families?.[familyId]);
        }
    }
    return { register: merged, decisions };
}

/**
 * Updates a row without ever moving it back to an earlier lifecycle step.
 */
export function updateRow(register, id, patch) {
    if (!isCampaignId(id)) {
        throw new StoreError(400, 'bad_id', 'That id is not valid.');
    }
    const current = register.campaigns[id] ? normaliseRow(register.campaigns[id]) : null;
    const next = normaliseRow({ ...(current ?? {}), ...patch });
    if (current && rank(next.status) < rank(current.status)) {
        next.status = current.status;
    }
    if (current?.status === 'removed') {
        return current;
    }
    register.campaigns[id] = next;
    return next;
}

export function tombstone(register, id, { at = new Date().toISOString() } = {}) {
    const current = normaliseRow(register.campaigns[id] ?? {});
    const row = {
        status: 'removed',
        seq: current.seq,
        turn: current.turn,
        headHash: current.headHash,
        endedAt: current.endedAt ?? null,
        ending: current.ending?.class ? { class: current.ending.class } : null,
        removedFromDevice: true,
        removedAt: at,
    };
    register.campaigns[id] = row;
    return row;
}

export function countActive(register) {
    return Object.values(register?.campaigns ?? {})
        .filter(row => (row.status === 'active' || row.status === 'ending') && !row.removedFromDevice && row.parked !== true)
        .length;
}

function defaultShadowDir() {
    try {
        return sharedCacheDir();
    } catch {
        return null;
    }
}

export function shadowPath(root, shadowDir) {
    if (!shadowDir) {
        return null;
    }
    return path.join(shadowDir, 'registers', `${sha256Hex(path.resolve(root))}.json`);
}

export function readRegister(root) {
    return readJson(registerPath(root), REGISTER_SCHEMA, { optional: true });
}

export function writeRegister(root, register, { shadowDir = defaultShadowDir() } = {}) {
    const next = {
        ...register,
        schema: REGISTER_SCHEMA,
        revision: (register.revision ?? 0) + 1,
        writeId: randomToken(),
    };
    writeJsonAtomic(registerPath(root), next);
    const shadow = shadowPath(root, shadowDir);
    if (shadow) {
        writeJsonAtomic(shadow, next);
    }
    Object.assign(register, next);
    return register;
}

export function readFamilyReceipt(root, familyId, { shadowDir = defaultShadowDir() } = {}) {
    if (!isCampaignId(familyId)) return null;
    const primary = readRegister(root);
    const shadowFile = shadowPath(root, shadowDir);
    let shadow = null;
    if (shadowFile) {
        try {
            shadow = readJson(shadowFile, REGISTER_SCHEMA, { optional: true });
        } catch {
            shadow = null;
        }
    }
    const a = primary?.families?.[familyId] ?? null;
    const b = shadow?.families?.[familyId] ?? null;
    let merged = (a || b) ? mergeFamilyReceipts(a, b) : null;
    for (const reg of [primary, shadow]) {
        for (const [id, row] of Object.entries(reg?.campaigns ?? {})) {
            if (id === familyId || row?.familyId === familyId) {
                if (row?.saveUsed || row?.continuedFromSave) {
                    merged = mergeFamilyReceipts(merged, {
                        familyId,
                        saveUsed: true,
                        saveDigest: row.saveDigest ?? null,
                        runIds: [id],
                    });
                }
            }
        }
    }
    return merged;
}

export function syncFamilyReceipt(root, receipt, { shadowDir = defaultShadowDir() } = {}) {
    const familyId = receipt?.familyId;
    if (!isCampaignId(familyId)) {
        throw new StoreError(400, 'bad_id', 'That family id is not valid.');
    }
    const register = readRegister(root) ?? emptyRegister();
    register.families ??= {};
    const existing = readFamilyReceipt(root, familyId, { shadowDir });
    const next = mergeFamilyReceipts(existing, receipt);
    register.families[familyId] = next;
    writeRegister(root, register, { shadowDir });
    return next;
}

/**
 * Reads what a campaign folder says about itself, trusting only a log whose
 * hash chain verifies.
 */
export function registerRowFor(state, campaign) {
    const familyId = campaign?.frozen?.origin?.familyId ?? campaign?.familyId ?? null;
    const marker = campaign?.frozen?.restartedFrom;
    const restartedFrom = marker && typeof marker === 'object'
        ? { campaignId: marker.campaignId ?? null, title: marker.title ?? null, point: marker.point === 'save' ? 'save' : 'beginning', savedTurn: Number.isInteger(marker.savedTurn) ? marker.savedTurn : null }
        : null;
    return {
        status: state.status === 'archived' ? 'archived' : state.status === 'ending' ? 'ending' : 'active',
        seq: state.seq,
        turn: state.turn,
        headHash: state.headHash,
        title: campaign?.title ?? null,
        tier: campaign?.frozen?.tier ?? state.tierId ?? null,
        length: state.lengthOverride ?? state.lengthId ?? campaign?.frozen?.length ?? null,
        startedAt: campaign?.createdAt ?? null,
        endedAt: state.sealedAt ?? state.ending?.at ?? null,
        ending: state.ending ? {
            class: state.ending.class,
            id: state.ending.id ?? null,
            ...(campaign?.frozen?.storyGenders ? { quiet: true, title: state.ending.title } : {}),
        } : null,
        ...(familyId ? { familyId } : {}),
        parked: state.parked === true,
        ...(campaign?.frozen?.origin?.continuedFromSave === true ? { continuedFromSave: true } : {}),
        ...(restartedFrom ? { restartedFrom } : {}),
        ...(state.closure ? { closure: state.closure } : {}),
        ...(state.kamige ? { kind: 'kamige' } : {}),
    };
}

/**
 * Reads what a campaign folder says about itself, trusting only a log whose
 * hash chain verifies. The row is built by replaying the log, so it matches
 * the row live play writes for the same state.
 */
export function rowFromFolder(dir, id, { archived = false } = {}) {
    let campaign = null;
    try {
        campaign = readJson(campaignFile(dir, 'campaign.json'), CAMPAIGN_SCHEMA, { optional: true });
    } catch {
        campaign = null;
    }
    let log;
    let state;
    try {
        log = readLog(campaignFile(dir, 'events.jsonl'), id, { tolerateTamper: true });
        if (!log.eventCount || log.tampered) {
            return { verified: false };
        }
        state = reduceAll(log.events);
    } catch {
        return { verified: false };
    }
    const row = registerRowFor(state, campaign);
    if (row.status === 'archived' && !archived) {
        row.status = 'ending';
    }
    return { verified: true, row: normaliseRow({ ...row, removedFromDevice: false }) };
}

function moveToDiverged(root, id, from, label, actions) {
    let suffix = label;
    for (let n = 2; exists(divergedDir(root, id, suffix)); n++) {
        suffix = `${label}-${n}`;
    }
    const target = divergedDir(root, id, suffix);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.renameSync(from, target);
    actions.push({ id, action: 'diverged', label: suffix });
    return target;
}

function rowsEqual(a, b) {
    return JSON.stringify(normaliseRow(a)) === JSON.stringify(normaliseRow(b));
}

/**
 * Brings register.json in line with the folders on disk. Runs on the first
 * Boxes & Kitties request after start-up, which also covers the first open
 * after an account import: the importer replaces register.json and campaign
 * folders file by file, so the last register this install wrote (kept in the
 * shared cache, outside the account) is merged back with the imported one.
 */
export function reconcileRegister(root, { shadowDir = defaultShadowDir() } = {}) {
    const actions = [];
    const file = readRegister(root);
    const shadowFile = shadowPath(root, shadowDir);
    let shadow = null;
    if (file && shadowFile) {
        try {
            shadow = readJson(shadowFile, REGISTER_SCHEMA, { optional: true });
        } catch {
            shadow = null;
        }
    }
    let register;
    let changed = false;
    if (!file) {
        register = emptyRegister();
        changed = true;
    } else if (shadow && shadow.writeId && shadow.writeId !== file.writeId) {
        const merged = mergeRegisters(shadow, file);
        register = merged.register;
        for (const [id, decision] of Object.entries(merged.decisions)) {
            if (decision.diverged) {
                actions.push({ id, action: 'tie-kept-local' });
            }
        }
        actions.push({ action: 'imported-register-merged' });
        changed = true;
    } else {
        register = clone(file);
    }
    register.campaigns ??= {};

    const activeIds = listDirectories(campaignsDir(root)).filter(isCampaignId);
    const archivedIds = listDirectories(archiveRoot(root)).filter(isCampaignId);
    const onDisk = new Set();
    for (const id of [...new Set([...activeIds, ...archivedIds])].sort()) {
        let inCampaigns = activeIds.includes(id);
        const inArchive = archivedIds.includes(id);
        if (inCampaigns && inArchive) {
            moveToDiverged(root, id, campaignDir(root, id), 'unsealed-copy', actions);
            inCampaigns = false;
        }
        const folder = inArchive ? archiveDir(root, id) : campaignDir(root, id);
        const current = register.campaigns[id] ? normaliseRow(register.campaigns[id]) : null;
        if (current?.status === 'removed') {
            moveToDiverged(root, id, folder, 'removed-copy', actions);
            continue;
        }
        const disk = rowFromFolder(folder, id, { archived: inArchive });
        if (!disk.verified) {
            moveToDiverged(root, id, folder, 'unverified', actions);
            if (current && !current.removedFromDevice) {
                register.campaigns[id] = { ...current, removedFromDevice: true };
                changed = true;
            }
            continue;
        }
        if (!current) {
            register.campaigns[id] = disk.row;
            actions.push({ id, action: 'registered-from-disk' });
            changed = true;
            onDisk.add(id);
            continue;
        }
        if (rank(current.status) > rank(disk.row.status)) {
            moveToDiverged(root, id, folder, 'stale-copy', actions);
            if (!current.removedFromDevice) {
                register.campaigns[id] = { ...current, removedFromDevice: true };
                changed = true;
            }
            continue;
        }
        // The files on disk are the campaign; the row only describes them. An
        // import can replace the folder behind a row that the merge kept, so
        // every field the folder can answer comes from the folder.
        const replaced = current.headHash !== disk.row.headHash;
        const next = normaliseRow({
            ...current,
            status: disk.row.status,
            seq: disk.row.seq,
            turn: disk.row.turn,
            headHash: disk.row.headHash,
            title: disk.row.title ?? current.title,
            tier: disk.row.tier ?? current.tier,
            length: disk.row.length ?? current.length,
            startedAt: disk.row.startedAt ?? current.startedAt,
            endedAt: disk.row.endedAt ?? (replaced ? null : current.endedAt ?? null),
            ending: disk.row.ending ?? (replaced ? null : current.ending ?? null),
            parked: disk.row.parked === true,
            removedFromDevice: false,
        });
        if (replaced) {
            delete next.diverged;
        }
        if (!rowsEqual(current, next)) {
            register.campaigns[id] = next;
            actions.push({ id, action: current.diverged && replaced ? 'tie-took-disk' : 'corrected-from-log' });
            changed = true;
        }
        onDisk.add(id);
    }
    for (const [id, row] of Object.entries(register.campaigns)) {
        if (!onDisk.has(id) && row.status !== 'removed' && !row.removedFromDevice) {
            register.campaigns[id] = { ...normaliseRow(row), removedFromDevice: true };
            actions.push({ id, action: 'missing-folder' });
            changed = true;
        }
    }
    if (changed || (shadowFile && shadow?.writeId !== register.writeId)) {
        writeRegister(root, register, { shadowDir });
    }
    return { register, actions };
}

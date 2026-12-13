import fs from 'node:fs';
import path from 'node:path';

import { readJson, writeJsonAtomic } from './files.js';
import { CREATING_PREFIX } from './campaign-store.js';
import { clearCheckpoint } from './checkpoints.js';
import {
    archiveDir,
    assertCampaignId,
    campaignDir,
    campaignFile,
    campaignsDir,
    deletionIntentPath,
    deletionQuarantineDir,
    deletionsDir,
    familyDir,
    familyRecordPath,
    isCampaignId,
    loadIntentPath,
    saveIntentPath,
} from './paths.js';
import { emptyRegister, readFamilyReceipt, readRegister, syncFamilyReceipt, tombstone, writeRegister } from './register.js';
import { CAMPAIGN_SCHEMA, FAMILY_SCHEMA } from './schemas.js';

export const DELETE_INTENT_SCHEMA = 'bk.delete-intent.v1';

function moveToQuarantine(src, quarantine) {
    if (!fs.existsSync(src)) return false;
    fs.mkdirSync(path.dirname(quarantine), { recursive: true });
    if (fs.existsSync(quarantine)) {
        fs.rmSync(quarantine, { recursive: true, force: true });
    }
    try {
        fs.renameSync(src, quarantine);
    } catch {
        fs.rmSync(src, { recursive: true, force: true });
    }
    return true;
}

/**
 * Atomically records a durable delete intent under `runtime/deletions/<id>.json`
 * (outside both `campaigns/` and `archive/`) so a crash mid-deletion rolls
 * forward cleanly on the next boot instead of resurrecting partial data.
 */
export function writeDeleteIntent(root, id, { kind = 'live', title = '', requestedAt = new Date().toISOString(), seq = null, status = null, familyId = null } = {}) {
    assertCampaignId(id);
    const intent = {
        schema: DELETE_INTENT_SCHEMA,
        id,
        familyId: isCampaignId(familyId) ? familyId : null,
        kind: kind === 'archived' ? 'archived' : 'live',
        title: String(title || '').slice(0, 200),
        requestedAt,
        seq: Number.isInteger(seq) ? seq : null,
        status: typeof status === 'string' ? status : null,
    };
    writeJsonAtomic(deletionIntentPath(root, id), intent);
    return intent;
}

export function readDeleteIntent(root, id) {
    assertCampaignId(id);
    return readJson(deletionIntentPath(root, id), DELETE_INTENT_SCHEMA, { optional: true });
}

export function listDeleteIntents(root) {
    const dir = deletionsDir(root);
    let entries = [];
    try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
        return [];
    }
    const found = new Map();
    for (const entry of entries) {
        if (entry.isFile() && entry.name.endsWith('.json')) {
            const id = entry.name.slice(0, -5);
            if (!isCampaignId(id)) continue;
            let intent = null;
            try {
                intent = readJson(deletionIntentPath(root, id), DELETE_INTENT_SCHEMA, { optional: true });
            } catch {
                // Corrupt intent file: still roll forward deletion by campaign id.
                intent = { schema: DELETE_INTENT_SCHEMA, id, kind: 'live', requestedAt: new Date().toISOString() };
            }
            if (intent) found.set(id, intent);
        } else if (entry.isDirectory() && entry.name.endsWith('.quarantine')) {
            const id = entry.name.slice(0, -'.quarantine'.length);
            if (!isCampaignId(id) || found.has(id)) continue;
            found.set(id, { schema: DELETE_INTENT_SCHEMA, id, kind: 'quarantine', requestedAt: new Date().toISOString() });
        }
    }
    return [...found.values()];
}

function resolveFamilyIdForDelete(root, id, intent, register) {
    if (isCampaignId(intent?.familyId)) return intent.familyId;
    const row = register?.campaigns?.[id];
    if (isCampaignId(row?.familyId)) return row.familyId;
    for (const dir of [campaignDir(root, id), archiveDir(root, id)]) {
        try {
            const c = readJson(campaignFile(dir, 'campaign.json'), CAMPAIGN_SCHEMA, { optional: true });
            if (isCampaignId(c?.origin?.familyId)) return c.origin.familyId;
        } catch {
            // Best-effort during deletion.
        }
    }
    return id;
}

/**
 * Idempotent roll-forward deletion for a campaign and its whole family
 * (including its one-time save slot, family draws, and all linked runs):
 * 1. Quarantines live/archived run folders and the family save folder out of
 *    discoverable roots so scans never see half-deleted files.
 * 2. Writes durable tombstones and family removal into primary and shadow
 *    Campaign Registers.
 * 3. Purges quarantined files, staging folders, and pending checkpoints.
 * 4. Removes the delete intent file LAST.
 */
export function executeDeleteRollForward(root, id, { at, shadowDir, intent = null } = {}) {
    assertCampaignId(id);
    const when = at || intent?.requestedAt || new Date().toISOString();
    const registerOpts = shadowDir !== undefined ? { shadowDir } : {};
    const register = readRegister(root, registerOpts) ?? emptyRegister();
    const familyId = resolveFamilyIdForDelete(root, id, intent, register);

    const familyRecord = (() => {
        try {
            return readJson(familyRecordPath(root, familyId), FAMILY_SCHEMA, { optional: true });
        } catch {
            return null;
        }
    })();
    const familyReceipt = readFamilyReceipt(root, familyId, registerOpts);

    const runIds = new Set([id]);
    if (isCampaignId(familyId) && (familyRecord || familyReceipt || register.campaigns[familyId])) {
        runIds.add(familyId);
    }
    for (const runId of familyRecord?.runIds ?? []) {
        if (isCampaignId(runId)) runIds.add(runId);
    }
    for (const runId of familyReceipt?.runIds ?? []) {
        if (isCampaignId(runId)) runIds.add(runId);
    }
    for (const row of Object.values(register.campaigns)) {
        if (row?.familyId === familyId && isCampaignId(row.id)) {
            runIds.add(row.id);
        }
    }

    const quarantinedDirs = [];
    // 1. Move live/archived run trees and family save folder out of discoverable roots.
    for (const runId of runIds) {
        const live = campaignDir(root, runId);
        const archived = archiveDir(root, runId);
        const quarantine = deletionQuarantineDir(root, runId);
        const quarantineArchive = `${quarantine}.archive`;
        moveToQuarantine(live, quarantine);
        moveToQuarantine(archived, quarantineArchive);
        quarantinedDirs.push(quarantine, quarantineArchive, live, archived);
        const staging = path.join(campaignsDir(root), `${CREATING_PREFIX}${runId}`);
        fs.rmSync(staging, { recursive: true, force: true });
    }
    const famFolder = familyDir(root, familyId);
    const famQuarantine = `${deletionQuarantineDir(root, familyId)}.family`;
    moveToQuarantine(famFolder, famQuarantine);
    quarantinedDirs.push(famQuarantine, famFolder);

    // 2. Durable tombstones and family removal in primary + shadow Campaign Register.
    let primaryRow = null;
    for (const runId of runIds) {
        const existingRow = register.campaigns[runId];
        const row = existingRow?.status === 'removed' && existingRow?.removedFromDevice === true
            ? existingRow
            : tombstone(register, runId, { at: when });
        if (runId === id) primaryRow = row;
    }
    writeRegister(root, register, registerOpts);
    if (familyRecord || familyReceipt || runIds.size > 1) {
        syncFamilyReceipt(root, {
            familyId,
            saveUsed: Boolean(familyRecord?.saveUsed || familyReceipt?.saveUsed),
            saveDigest: familyRecord?.saveDigest ?? familyReceipt?.saveDigest ?? null,
            savedAt: familyRecord?.savedAt ?? familyReceipt?.savedAt ?? null,
            sourceId: familyRecord?.sourceId ?? familyReceipt?.sourceId ?? null,
            currentId: null,
            loadCount: Math.max(familyRecord?.loadCount ?? 0, familyReceipt?.loadCount ?? 0),
            runIds: [...runIds],
            removed: true,
            removedAt: when,
        }, registerOpts);
    }

    // 3. Purge quarantined folders (including campaign assets/), save intents, and checkpoints.
    for (const target of quarantinedDirs) {
        fs.rmSync(target, { recursive: true, force: true });
    }
    for (const runId of runIds) {
        clearCheckpoint(root, runId);
    }
    fs.rmSync(saveIntentPath(root, familyId), { force: true });
    fs.rmSync(loadIntentPath(root, familyId), { force: true });

    // 4. Clear intent LAST so any crash before this line replays cleanly.
    fs.rmSync(deletionIntentPath(root, id), { force: true });

    return { id, familyId, removedRunIds: [...runIds], tombstone: primaryRow, purged: true };
}

/**
 * Replays every outstanding deletion intent and orphan quarantine folder during
 * account recovery, before live campaign scanning or register reconciliation.
 */
export function replayPendingDeletions(root, { at, shadowDir } = {}) {
    const actions = [];
    const pending = listDeleteIntents(root);
    for (const intent of pending) {
        executeDeleteRollForward(root, intent.id, { at: at ?? intent.requestedAt, shadowDir, intent });
        actions.push({ id: intent.id, action: 'completed-deletion' });
    }
    // Also clean up any stray `.quarantine.archive` folders if a crash happened mid-purge.
    const dir = deletionsDir(root);
    let entries = [];
    try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
        return actions;
    }
    for (const entry of entries) {
        if (entry.isDirectory() && (entry.name.endsWith('.quarantine.archive') || entry.name.endsWith('.quarantine.family'))) {
            fs.rmSync(path.join(dir, entry.name), { recursive: true, force: true });
        }
    }
    return actions;
}

import fs from 'node:fs';
import path from 'node:path';

import { readJson, writeJsonAtomic } from './files.js';
import { CREATING_PREFIX } from './campaign-store.js';
import { clearCheckpoint } from './checkpoints.js';
import {
    archiveDir,
    assertCampaignId,
    campaignDir,
    campaignsDir,
    deletionIntentPath,
    deletionQuarantineDir,
    deletionsDir,
    isCampaignId,
} from './paths.js';
import { emptyRegister, readRegister, tombstone, writeRegister } from './register.js';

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
export function writeDeleteIntent(root, id, { kind = 'live', title = '', requestedAt = new Date().toISOString(), seq = null, status = null } = {}) {
    assertCampaignId(id);
    const intent = {
        schema: DELETE_INTENT_SCHEMA,
        id,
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

/**
 * Idempotent roll-forward deletion for a single campaign id:
 * 1. Quarantines live and/or archived campaign folders (incl. assets) out of
 *    `campaigns/` and `archive/` so scans never see half-deleted files.
 * 2. Writes a durable tombstone into primary and shadow Campaign Registers.
 * 3. Purges quarantined files, any staging folder, and any pending checkpoint.
 * 4. Removes the delete intent file LAST.
 */
export function executeDeleteRollForward(root, id, { at, shadowDir, intent = null } = {}) {
    assertCampaignId(id);
    const when = at || intent?.requestedAt || new Date().toISOString();
    const live = campaignDir(root, id);
    const archived = archiveDir(root, id);
    const quarantine = deletionQuarantineDir(root, id);
    const quarantineArchive = `${quarantine}.archive`;

    // 1. Move live/archived trees out of discoverable roots immediately.
    moveToQuarantine(live, quarantine);
    moveToQuarantine(archived, quarantineArchive);

    // Also remove any leftover staging folder for this id.
    const staging = path.join(campaignsDir(root), `${CREATING_PREFIX}${id}`);
    fs.rmSync(staging, { recursive: true, force: true });

    // 2. Durable tombstone in primary + shadow Campaign Register.
    const register = readRegister(root) ?? emptyRegister();
    const existingRow = register.campaigns[id];
    const row = existingRow?.status === 'removed' && existingRow?.removedFromDevice === true
        ? existingRow
        : tombstone(register, id, { at: when });
    writeRegister(root, register, shadowDir !== undefined ? { shadowDir } : {});

    // 3. Purge quarantined folders (including campaign assets/) and checkpoints.
    fs.rmSync(quarantine, { recursive: true, force: true });
    fs.rmSync(quarantineArchive, { recursive: true, force: true });
    fs.rmSync(live, { recursive: true, force: true });
    fs.rmSync(archived, { recursive: true, force: true });
    clearCheckpoint(root, id);

    // 4. Clear intent LAST so any crash before this line replays cleanly.
    fs.rmSync(deletionIntentPath(root, id), { force: true });

    return { id, tombstone: row, purged: true };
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
        if (entry.isDirectory() && entry.name.endsWith('.quarantine.archive')) {
            fs.rmSync(path.join(dir, entry.name), { recursive: true, force: true });
        }
    }
    return actions;
}

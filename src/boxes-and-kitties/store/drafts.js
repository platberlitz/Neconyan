// Setup drafts: what the player is choosing before Begin, plus the world a
// worldgen job built for it. A draft lives in drafts/<id>/ until Begin or
// removal; nothing here is part of a campaign yet.

import fs from 'node:fs';
import path from 'node:path';

import { deleteCastSelection, preserveSetupCast } from './cast.js';
import { listDirectories, readJson, writeJsonAtomic } from './files.js';
import { StoreError, draftDir, isCampaignId } from './paths.js';
import { POWERS_SCHEMA } from './schemas.js';
import { readDraftSheet } from './sheet-drafts.js';

export const DRAFT_SCHEMA = 'bk.draft/1';
// Setups open at once (was 5). Only untouched quick-start shells left idle for
// DRAFT_IDLE_MS make room; user-authored, edited and legacy setups are never
// silently removed.
export const MAX_DRAFTS = 24;
export const DRAFT_IDLE_MS = 6 * 60 * 60 * 1000;

/**
 * True only for a freshly opened, untouched quick-start shell from a catalog
 * scenarioId. Custom setups, Surprise Me draws, edited setups, drafts with
 * generated worlds or compiled powers, and legacy drafts without the explicit
 * disposable marker return false and are never auto-deleted.
 */
export function isDisposableDraft(root, draft) {
    if (!draft || draft.disposable !== true) return false;
    if ((draft.revision ?? 1) !== 1) return false;
    if (draft.surprise || draft.worldJobId || draft.worldInputHash) return false;
    if (readDraftPowers(root, draft.id) || readDraftWorld(root, draft.id) || readDraftSheet(root, draft.id)) return false;
    return true;
}

function draftsRoot(root) {
    return path.join(root, 'drafts');
}

export function listDraftIds(root) {
    return listDirectories(draftsRoot(root)).filter(isCampaignId);
}

export function readDraft(root, id) {
    return readJson(path.join(draftDir(root, id), 'draft.json'), DRAFT_SCHEMA, { optional: true });
}

export function requireDraft(root, id) {
    const draft = readDraft(root, id);
    if (!draft) throw new StoreError(404, 'unknown_draft', 'That setup has expired. Start again from the Hall.');
    return draft;
}

export function writeDraft(root, draft) {
    const dir = draftDir(root, draft.id);
    fs.mkdirSync(dir, { recursive: true });
    writeJsonAtomic(path.join(dir, 'draft.json'), { ...draft, schema: DRAFT_SCHEMA });
    return draft;
}

export function readDraftWorld(root, id) {
    return readJson(path.join(draftDir(root, id), 'world.json'), 'bk.world/1', { optional: true });
}

export function writeDraftWorld(root, id, world) {
    const dir = draftDir(root, id);
    fs.mkdirSync(dir, { recursive: true });
    writeJsonAtomic(path.join(dir, 'world.json'), world);
}

export function dropDraftWorld(root, id) {
    fs.rmSync(path.join(draftDir(root, id), 'world.json'), { force: true });
}

export function readDraftPowers(root, id) {
    return readJson(path.join(draftDir(root, id), 'powers.json'), POWERS_SCHEMA, { optional: true });
}

export function writeDraftPowers(root, id, powers) {
    const dir = draftDir(root, id);
    fs.mkdirSync(dir, { recursive: true });
    const saved = { ...powers, schema: POWERS_SCHEMA };
    writeJsonAtomic(path.join(dir, 'powers.json'), saved);
    return saved;
}

/**
 * The copy of a build's invited characters that 'Play' made for this setup
 * (builder/begin.js). Never a selection the player made.
 */
export function dropPlayCast(root, draft, keepForSetup = false) {
    const id = draft?.build?.cast?.id;
    if (typeof id !== 'string' || !isCampaignId(id)) return;
    if (keepForSetup) preserveSetupCast(root, id, draft.build.castFrom ?? []);
    else deleteCastSelection(root, id);
}

export function removeDraft(root, id, { keepForSetup = false } = {}) {
    // Finishing or deleting the setup takes its cast with it. Automatic
    // replacements leave the cast for open tabs and the usual cast sweep.
    let draft = null;
    try {
        draft = readDraft(root, id);
    } catch {
        // A damaged draft is still removed; it can name no copy to remove with it.
    }
    dropPlayCast(root, draft, keepForSetup);
    fs.rmSync(draftDir(root, id), { recursive: true, force: true });
}

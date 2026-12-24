import fs from 'node:fs';
import path from 'node:path';

import { clearCheckpoint, listCheckpointIds, reconcileCheckpoint } from './checkpoints.js';
import { CREATING_PREFIX, listLiveCampaignIds, loadCampaign } from './campaign-store.js';
import { replayPendingDeletions } from './delete.js';
import { reconcileKamigeLoads } from './save-slots.js';
import { reconcilePendingLoads } from './continuations.js';
import { accountLockKey, withLock } from './lock.js';
import { campaignsDir } from './paths.js';
import { reconcileRegister } from './register.js';
import { reconcilePendingSaves } from './saves.js';
import { defaultEpilogue, sealCampaign } from './seal.js';

const JOB_PHASES = new Set(['narrating', 'rerolling']);

function removeStaging(root, actions) {
    const dir = campaignsDir(root);
    let entries = [];
    try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
        return;
    }
    for (const entry of entries) {
        if (entry.isDirectory() && entry.name.startsWith(CREATING_PREFIX)) {
            fs.rmSync(path.join(dir, entry.name), { recursive: true, force: true });
            actions.push({ id: entry.name.slice(CREATING_PREFIX.length), action: 'removed-staging' });
        }
    }
}

/**
 * Brings one account's Boxes & Kitties folder back to a consistent state
 * after a crash or an import: drops half-built campaigns, truncates torn
 * batches, rebuilds stale state, finishes interrupted seals and only then
 * reconciles the Campaign Register, so a sealed log is never mistaken for a
 * stale copy. Campaigns that were waiting on a job are listed in needsJob for
 * the caller to accept a fresh one.
 */
export function recoverAccount(root, { at, shadowDir, epilogueFor = defaultEpilogue, isJobLive = () => false } = {}) {
    const actions = [];
    const needsJob = [];
    actions.push(...replayPendingDeletions(root, { at, shadowDir }));
    actions.push(...reconcilePendingSaves(root, { shadowDir }));
    actions.push(...reconcilePendingLoads(root, { shadowDir }));
    actions.push(...reconcileKamigeLoads(root, { shadowDir }));
    removeStaging(root, actions);

    const liveIds = new Set(listLiveCampaignIds(root));
    for (const id of liveIds) {
        let loaded;
        try {
            loaded = loadCampaign(root, id, { repair: true });
        } catch (error) {
            actions.push({ id, action: 'unreadable', code: error?.code ?? 'error' });
            continue;
        }
        if (loaded.truncated) {
            actions.push({ id, action: 'truncated-torn-batch' });
        }
        if (loaded.rebuilt) {
            actions.push({ id, action: 'rebuilt-state' });
        }
        const { state } = loaded;
        if (state.status === 'archived' || state.status === 'ending') {
            try {
                sealCampaign(root, id, { at: at ?? new Date().toISOString(), shadowDir, epilogueFor });
                clearCheckpoint(root, id);
                actions.push({ id, action: 'sealed' });
            } catch (error) {
                actions.push({ id, action: 'seal-deferred', code: error?.code ?? 'error' });
            }
            continue;
        }
        if (state.status === 'active' && state.seq === 1 && !state.opening && fs.existsSync(path.join(loaded.dir, 'powers.json'))) {
            // Published by an older build before its party and opening were written.
            needsJob.push({ id, kind: 'begin', phase: state.phase, seq: state.seq });
        }
        const checkpointRec = reconcileCheckpoint(root, id, state);
        if (checkpointRec.action?.startsWith('discarded')) {
            actions.push({ id, action: 'discarded-checkpoint', reason: checkpointRec.action });
        }
        if (JOB_PHASES.has(state.phase) && !(state.pending?.jobId && isJobLive(state.pending.jobId))) {
            needsJob.push({
                id,
                kind: state.pending?.kind ?? (state.phase === 'rerolling' ? 'reroll' : 'turn'),
                phase: state.phase,
                seq: state.seq,
                ...(checkpointRec.action === 'resumable' ? { checkpoint: checkpointRec.checkpoint } : {}),
            });
        } else if (checkpointRec.action === 'resumable' && checkpointRec.checkpoint.operation === 'opening') {
            // reconcileCheckpoint keeps an opening checkpoint only while the
            // template opening is still the first thing on the table.
            needsJob.push({ id, kind: 'opening', phase: state.phase, seq: state.seq, checkpoint: checkpointRec.checkpoint });
        }
    }

    for (const checkpointId of listCheckpointIds(root)) {
        if (!liveIds.has(checkpointId)) {
            clearCheckpoint(root, checkpointId);
            actions.push({ id: checkpointId, action: 'discarded-orphan-checkpoint' });
        }
    }

    const reconciled = reconcileRegister(root, { shadowDir });
    actions.push(...reconciled.actions);
    return { actions, needsJob, register: reconciled.register };
}

const recovered = new Map();

/**
 * Runs recoverAccount once per feature folder per process, under the account
 * lock, on the first Boxes & Kitties request for that account.
 */
export function ensureRecovered(root, options = {}) {
    const key = path.resolve(root);
    if (!recovered.has(key)) {
        const run = withLock(accountLockKey(key), () => recoverAccount(root, options));
        recovered.set(key, run);
        run.catch(() => recovered.delete(key));
    }
    return recovered.get(key);
}

/** Forgets which accounts were recovered; used by tests and after an import. */
export function resetRecoveryMemo(root) {
    if (root === undefined) {
        recovered.clear();
        return;
    }
    recovered.delete(path.resolve(root));
}

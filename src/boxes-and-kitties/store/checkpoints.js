import crypto from 'node:crypto';
import fs from 'node:fs';

import { canonicalJson } from '../rules/canonical.js';
import { describeChangesSince } from './events.js';
import { readJson, writeJsonAtomic } from './files.js';
import { campaignDir, checkpointPath, checkpointsDir, isCampaignId } from './paths.js';
import { eventsPath } from './state.js';

export const CHECKPOINT_SCHEMA = 'bk.checkpoint/1';
const JOB_PHASES = new Set(['narrating', 'rerolling']);
const MAX_ACCEPTED_PARTS = 24;
const MAX_ROUTE_NOTICES = 12;

function isPlainObject(value) {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Deterministic SHA-256 digest over canonical JSON for a pending campaign run.
 */
export function checkpointInputHash(input) {
    return crypto.createHash('sha256').update(canonicalJson(input ?? {})).digest('hex');
}

function sanitiseProgress(progress) {
    if (!isPlainObject(progress)) return null;
    return {
        kind: typeof progress.kind === 'string' ? progress.kind.slice(0, 40) : 'turn',
        step: typeof progress.step === 'string' ? progress.step.slice(0, 64) : 'working',
        phase: typeof progress.phase === 'string' ? progress.phase.slice(0, 40) : 'working',
        label: typeof progress.label === 'string' ? progress.label.slice(0, 120) : '',
        attempt: Number.isInteger(progress.attempt) && progress.attempt > 0 ? progress.attempt : 1,
        updatedAt: Number.isFinite(progress.updatedAt) ? progress.updatedAt : Date.now(),
    };
}

function sanitiseRouteNotice(notice) {
    if (!isPlainObject(notice)) return null;
    return {
        role: typeof notice.role === 'string' ? notice.role.slice(0, 32) : 'story',
        step: typeof notice.step === 'string' ? notice.step.slice(0, 64) : '',
        attempt: Number.isInteger(notice.attempt) && notice.attempt > 0 ? notice.attempt : 1,
        totalAttempts: Number.isInteger(notice.totalAttempts) && notice.totalAttempts > 0 ? notice.totalAttempts : 1,
        reason: typeof notice.reason === 'string' ? notice.reason.slice(0, 64) : '',
        usedFallback: Boolean(notice.usedFallback),
        elapsedMs: Number.isFinite(notice.elapsedMs) ? Math.max(0, Math.round(notice.elapsedMs)) : 0,
        label: typeof notice.label === 'string' ? notice.label.slice(0, 80) : '',
        profileId: typeof notice.profileId === 'string' && notice.profileId ? notice.profileId.slice(0, 128) : null,
    };
}

function sanitiseProviderRefs(refs) {
    if (!isPlainObject(refs)) return { scopeId: null, stepNamespaces: [] };
    const namespaces = Array.isArray(refs.stepNamespaces)
        ? [...new Set(refs.stepNamespaces.filter(item => typeof item === 'string' && item).map(item => item.slice(0, 120)))].slice(0, 32)
        : [];
    return {
        scopeId: typeof refs.scopeId === 'string' && refs.scopeId ? refs.scopeId.slice(0, 120) : null,
        stepNamespaces: namespaces,
    };
}

function sanitiseAcceptedParts(parts) {
    if (!isPlainObject(parts)) return {};
    const out = {};
    let count = 0;
    for (const [key, value] of Object.entries(parts)) {
        if (count >= MAX_ACCEPTED_PARTS) break;
        if (typeof key !== 'string' || !key || key.length > 120) continue;
        if (value === undefined) continue;
        out[key] = value;
        count += 1;
    }
    return out;
}

/**
 * Reads a campaign's durable pending-run checkpoint. Returns null if absent
 * or damaged (removing any unreadable torn file so recovery stays clean).
 */
export function readCheckpoint(root, id) {
    if (!root || !isCampaignId(id)) return null;
    const file = checkpointPath(root, id);
    try {
        return readJson(file, CHECKPOINT_SCHEMA, { optional: true });
    } catch {
        try {
            fs.rmSync(file, { force: true });
        } catch {
            // Best-effort cleanup of corrupt checkpoint file.
        }
        return null;
    }
}

/**
 * Atomically writes a durable pending-run checkpoint for one campaign outside
 * canonical events and archive seals.
 */
export function writeCheckpoint(root, id, data = {}) {
    const file = checkpointPath(root, id);
    const nowIso = new Date().toISOString();
    const record = {
        schema: CHECKPOINT_SCHEMA,
        campaignId: id,
        jobId: typeof data.jobId === 'string' && data.jobId ? data.jobId.slice(0, 80) : null,
        operation: typeof data.operation === 'string' && data.operation ? data.operation.slice(0, 40) : 'turn',
        baseSeq: Number.isInteger(data.baseSeq) && data.baseSeq >= 0 ? data.baseSeq : 0,
        inputHash: typeof data.inputHash === 'string' ? data.inputHash.slice(0, 64) : '',
        status: ['running', 'completed', 'cancelled', 'failed'].includes(data.status) ? data.status : 'running',
        stepKeys: Array.isArray(data.stepKeys)
            ? [...new Set(data.stepKeys.filter(k => typeof k === 'string' && k).map(k => k.slice(0, 80)))].slice(0, 32)
            : [],
        acceptedParts: sanitiseAcceptedParts(data.acceptedParts),
        progress: sanitiseProgress(data.progress),
        providerRefs: sanitiseProviderRefs(data.providerRefs),
        routeNotices: Array.isArray(data.routeNotices)
            ? data.routeNotices.map(sanitiseRouteNotice).filter(Boolean).slice(-MAX_ROUTE_NOTICES)
            : [],
        createdAt: typeof data.createdAt === 'string' && data.createdAt ? data.createdAt : nowIso,
        updatedAt: nowIso,
    };
    writeJsonAtomic(file, record);
    return record;
}

/**
 * Atomically merges a step/progress update into an existing campaign checkpoint.
 */
export function patchCheckpoint(root, id, patch = {}) {
    const existing = readCheckpoint(root, id);
    if (!existing) return null;
    const mergedStepKeys = patch.stepKeys
        ? [...new Set([...(existing.stepKeys ?? []), ...patch.stepKeys])]
        : existing.stepKeys;
    const mergedParts = patch.acceptedParts
        ? { ...(existing.acceptedParts ?? {}), ...patch.acceptedParts }
        : existing.acceptedParts;
    const mergedRefs = patch.providerRefs
        ? {
            scopeId: patch.providerRefs.scopeId ?? existing.providerRefs?.scopeId ?? null,
            stepNamespaces: [
                ...(existing.providerRefs?.stepNamespaces ?? []),
                ...(patch.providerRefs.stepNamespaces ?? []),
            ],
        }
        : existing.providerRefs;
    const mergedNotices = patch.routeNotice
        ? [...(existing.routeNotices ?? []), patch.routeNotice]
        : (patch.routeNotices ?? existing.routeNotices);
    return writeCheckpoint(root, id, {
        ...existing,
        ...patch,
        stepKeys: mergedStepKeys,
        acceptedParts: mergedParts,
        providerRefs: mergedRefs,
        routeNotices: mergedNotices,
        progress: patch.progress !== undefined ? patch.progress : existing.progress,
        createdAt: existing.createdAt,
    });
}

/**
 * Removes a campaign's durable checkpoint safely.
 */
export function clearCheckpoint(root, id) {
    if (!root || !isCampaignId(id)) return false;
    const file = checkpointPath(root, id);
    if (!fs.existsSync(file)) return false;
    try {
        fs.rmSync(file, { force: true });
        return true;
    } catch {
        return false;
    }
}

/**
 * Lists campaign IDs that currently have a durable checkpoint file on disk.
 */
export function listCheckpointIds(root) {
    const dir = checkpointsDir(root);
    let entries = [];
    try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
        return [];
    }
    const ids = [];
    for (const entry of entries) {
        if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
        const id = entry.name.slice(0, -5);
        if (isCampaignId(id)) ids.push(id);
    }
    return ids.sort();
}

/**
 * Reconciles a durable pending-run checkpoint against the canonical committed
 * campaign state. Guarantees no already-committed turn is replayed or
 * double-committed, and drops stale/cancelled/sealed checkpoints cleanly.
 */
export function reconcileCheckpoint(root, id, loadedState = null) {
    const checkpoint = readCheckpoint(root, id);
    if (!checkpoint) return { action: 'none', checkpoint: null };

    if (!loadedState || loadedState.status === 'archived') {
        clearCheckpoint(root, id);
        return { action: 'discarded-sealed', checkpoint: null };
    }

    if (checkpoint.status === 'cancelled' || checkpoint.status === 'completed') {
        clearCheckpoint(root, id);
        return { action: 'discarded-terminal', checkpoint: null };
    }

    // Canonical state already advanced past the checkpoint's baseSeq: never double-commit,
    // unless every intervening batch was a table preference or a visual artwork assignment.
    let seqValid = loadedState.seq === checkpoint.baseSeq;
    if (Number.isInteger(loadedState.seq) && loadedState.seq > checkpoint.baseSeq) {
        const since = describeChangesSince(eventsPath(campaignDir(root, id)), id, { fromSeq: checkpoint.baseSeq, toSeq: loadedState.seq });
        if (!since.compatible) {
            clearCheckpoint(root, id);
            return { action: 'discarded-committed', checkpoint: null };
        }
        seqValid = true;
    }

    const stillWaiting = loadedState.status === 'ending'
        || (loadedState.status === 'active' && JOB_PHASES.has(loadedState.phase))
        || (checkpoint.operation === 'opening'
            && loadedState.status === 'active'
            && (!loadedState.turns || loadedState.turns.length === 0)
            && loadedState.opening?.source === 'template');

    if (!stillWaiting || !seqValid) {
        clearCheckpoint(root, id);
        return { action: 'discarded-stale', checkpoint: null };
    }

    return { action: 'resumable', checkpoint };
}

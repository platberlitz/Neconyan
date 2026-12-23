import crypto from 'node:crypto';

import { TERMINAL_STATES, getJob, selectJobs, updateJob } from '../jobs/store.js';

// Boxes & Kitties keeps one host job store record per long command. The host
// runner never dispatches these records: the in-process story runner does the
// work and mirrors its state here, so a closed tab, a dropped response or a
// restart can still find out what happened to the request.
export const GENERATION_JOB_TYPE = 'bk.generate';
export const GENERATION_SCHEMA = 'bk.gen/1';
export const LIVE_GENERATION_STATES = Object.freeze(['queued', 'running', 'waiting']);
export const GENERATION_RESULT_MAX_BYTES = 256 * 1024;

// A record written by another server process can no longer be running here.
export const PROCESS_ID = crypto.randomBytes(6).toString('hex');

const incarnations = new Map();

/** The account's current incarnation; an import or reset starts a new one. */
export function incarnationFor(root) {
    if (!incarnations.has(root)) incarnations.set(root, crypto.randomBytes(6).toString('hex'));
    return incarnations.get(root);
}

export function renewIncarnation(root) {
    incarnations.set(root, crypto.randomBytes(6).toString('hex'));
    return incarnations.get(root);
}

function isLiveState(state) {
    return LIVE_GENERATION_STATES.includes(state);
}

/** Work this process cannot be running any more reads as interrupted. */
function staleReason(record, root) {
    if (!isLiveState(record.state)) return null;
    if (record.bk?.process !== PROCESS_ID) return 'server_restarted';
    if (root && record.bk?.incarnation !== incarnationFor(root)) return 'account_replaced';
    return null;
}

export function isGenerationRecord(record, owner) {
    return Boolean(record && record.type === GENERATION_JOB_TYPE && record.owner === owner && record.bk?.schema === GENERATION_SCHEMA);
}

export function readGenerationRecord(directories, owner, id, root = null) {
    if (typeof id !== 'string' || !id || id.length > 128) return null;
    let record;
    try {
        record = getJob(directories, id);
    } catch {
        return null;
    }
    if (!isGenerationRecord(record, owner)) return null;
    const stale = staleReason(record, root);
    return stale ? settleStale(directories, record, stale) : record;
}

export function listGenerationRecords(directories, owner, { campaignId = null, draftId = null, buildId = null, live = false, root = null } = {}) {
    let records;
    try {
        records = selectJobs(directories, job => isGenerationRecord(job, owner)
            && (!campaignId || job.bk.campaignId === campaignId)
            && (!draftId || job.bk.draftId === draftId)
            && (!buildId || job.bk.buildId === buildId));
    } catch {
        return [];
    }
    return records
        .map(record => {
            const stale = staleReason(record, root);
            return stale ? settleStale(directories, record, stale) : record;
        })
        .filter(record => !live || isLiveState(record.state));
}

function settleStale(directories, record, reason) {
    const patch = current => isLiveState(current.state) ? terminalPatch(current, 'interrupted', { reason, retryable: retryableKind(current.bk?.kind) }) : {};
    try {
        return updateJob(directories, record.id, patch).job;
    } catch {
        return { ...record, ...patch(record) };
    }
}

// A campaign build carries on from the parts already on disk, so retry never pays twice.
const RETRYABLE_KINDS = new Set(['opening', 'begin', 'turn', 'build']);

export function retryableKind(kind) {
    return RETRYABLE_KINDS.has(kind);
}

function bump(current, patch) {
    return {
        ...current.bk,
        ...patch,
        statusVersion: (current.bk?.statusVersion ?? 0) + 1,
        updatedAt: Date.now(),
    };
}

export function terminalPatch(current, state, { reason = null, retryable = false, result, error = null, message = null } = {}) {
    const bk = bump(current, { reason, retryable: Boolean(retryable), stage: state, message: message ? String(message).slice(0, 300) : null });
    if (result !== undefined) bk.result = boundedResult(result);
    return {
        state,
        stage: null,
        finishedAt: Date.now(),
        error: error ?? (state === 'completed' ? null : { code: reason ?? state, message: reason ?? state }),
        bk,
    };
}

export function progressPatch(current, { stage, runnerJobId, attempt } = {}) {
    return {
        state: 'running',
        stage: null,
        finishedAt: null,
        error: null,
        startedAt: current.startedAt ?? Date.now(),
        bk: bump(current, {
            stage: stage ?? current.bk?.stage ?? 'running',
            reason: null,
            retryable: false,
            message: null,
            ...(runnerJobId ? { runnerJobId } : {}),
            ...(attempt ? { attempt } : {}),
            ...(current.bk?.result !== undefined && attempt ? { result: undefined } : {}),
        }),
    };
}

function boundedResult(value) {
    if (value === undefined || value === null) return null;
    try {
        const text = JSON.stringify(value);
        return Buffer.byteLength(text) <= GENERATION_RESULT_MAX_BYTES ? JSON.parse(text) : null;
    } catch {
        return null;
    }
}

export function writeGenerationRecord(directories, id, patch) {
    return updateJob(directories, id, current => {
        if (current.type !== GENERATION_JOB_TYPE) return {};
        return typeof patch === 'function' ? patch(current) : patch;
    }).job;
}

export function isTerminalRecord(record) {
    return TERMINAL_STATES.includes(record?.state);
}

/** The owner-safe view a browser may see: no intent, no inputs, no provider text. */
export function generationTicket(record) {
    if (!record?.bk) return null;
    const bk = record.bk;
    // The host job store interrupts records still running when the server restarts,
    // without B&K's own fields.
    const hostSettled = isTerminalRecord(record) && bk.stage !== record.state;
    return {
        operationId: record.id,
        jobId: bk.runnerJobId ?? null,
        kind: bk.kind,
        status: record.state,
        stage: hostSettled ? record.state : bk.stage ?? null,
        statusVersion: (bk.statusVersion ?? 0) + (hostSettled ? 1 : 0),
        attempt: bk.attempt ?? 1,
        reason: bk.reason ?? (hostSettled && record.state === 'interrupted' ? 'server_restarted' : null),
        ...(bk.message ? { message: bk.message } : {}),
        retryable: (hostSettled ? retryableKind(bk.kind) : Boolean(bk.retryable)) && ['failed', 'interrupted', 'cancelled'].includes(record.state),
        campaignId: bk.campaignId ?? null,
        draftId: bk.draftId ?? null,
        gmId: bk.gmId ?? null,
        ...(bk.buildId ? { buildId: bk.buildId, run: bk.buildRun ?? null } : {}),
        createdAt: record.createdAt ?? null,
        updatedAt: bk.updatedAt ?? record.updatedAt ?? null,
        // A build's report names each part that failed and why, so a failed build keeps it too.
        ...((record.state === 'completed' || (bk.buildId && record.state === 'failed')) && bk.result != null ? { result: bk.result } : {}),
    };
}

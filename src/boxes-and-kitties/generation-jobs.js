import crypto from 'node:crypto';
import path from 'node:path';
import { AsyncLocalStorage } from 'node:async_hooks';

import { acceptJob, canonicalSha256, selectJobs } from '../jobs/store.js';
import {
    GENERATION_JOB_TYPE,
    GENERATION_SCHEMA,
    LIVE_GENERATION_STATES,
    PROCESS_ID,
    generationTicket,
    incarnationFor,
    isTerminalRecord,
    listGenerationRecords,
    progressPatch,
    readGenerationRecord,
    renewIncarnation,
    retryableKind,
    terminalPatch,
    writeGenerationRecord,
} from './generation-records.js';
import { failureDetail } from './llm-dispatch.js';

// Durable generation tickets for Boxes & Kitties. A long command is accepted
// once into the host job store, then the in-process story runner does the
// work. Whatever runner job the command starts is bound to that ticket and its
// state is mirrored there, so a tab that was frozen, closed or reloaded can ask
// what happened instead of sending the request again.

const scopes = new AsyncLocalStorage();
const bindings = new Map(); // runner job id -> Set<link>
const fencedRoots = new Map(); // account root -> open fence count
const hooks = {
    findLiveJob: null,
    stop: null,
    mayRetry: null,
    retry: null,
    abortAccount: null,
};

const LIVE_RUNNER_STATES = new Set(['queued', 'running']);
const STOP_REASONS = new Set(['stopped', 'skipped', 'cancelled', 'deleted', 'fenced', 'loaded', 'sealed', 'superseded']);
const ACCOUNT_REASONS = new Set(['account_import', 'account_reset', 'reset']);

export class GenerationError extends Error {
    constructor(status, code, message) {
        super(message);
        this.name = 'GenerationError';
        this.status = status;
        this.code = code;
    }
}

/** The play service registers how to find, stop and retry its own work. */
export function configureGenerationJobs(next = {}) {
    for (const key of Object.keys(hooks)) {
        if (typeof next[key] === 'function') hooks[key] = next[key];
    }
}

export function generationOwner(root, handle = null) {
    return typeof handle === 'string' && handle ? handle : path.basename(root);
}

export function isAccountFenced(root) {
    return (fencedRoots.get(root) ?? 0) > 0;
}

/** The current ticket while a command or its runner job is running, if any. */
export function currentGeneration() {
    return scopes.getStore() ?? null;
}

function newSubmissionKey(submission) {
    if (typeof submission === 'string' && /^[A-Za-z0-9._:-]{8,200}$/.test(submission)) return `bk:${submission}`;
    return `bk:auto:${crypto.randomBytes(12).toString('hex')}`;
}

function linkFor(scope) {
    return { directories: scope.directories, recordId: scope.recordId, attempt: scope.attempt, root: scope.root, scope };
}

function write(link, patch) {
    try {
        return writeGenerationRecord(link.directories, link.recordId, patch);
    } catch {
        // A pruned or retired job store leaves nothing to mirror into.
        return null;
    }
}

function sameAttemptTerminal(current, attempt) {
    return isTerminalRecord(current) && (current.bk?.attempt ?? 1) >= attempt;
}

// Which runner jobs a ticket of each kind may take over. A ticket aimed at a
// campaign or draft only ever binds work for that same campaign or draft.
const RUNNER_KINDS = Object.freeze({
    world: ['worldgen', 'scenario-surprise'],
    surprise: ['scenario-surprise', 'worldgen'],
    powers: ['power-compile'],
    gm: ['gm-adapt'],
    opening: ['opening'],
    begin: ['opening'],
    aux: ['aux'],
    build: ['build'],
});

function matches(scope, job) {
    // Card refinement and the Chatroom follow a request; no ticket ever waits for them.
    if (['pc-card', 'chatroom', 'chatroom-reply'].includes(job.kind)) return false;
    const kinds = RUNNER_KINDS[scope.kind];
    if (kinds && !kinds.includes(job.kind)) return false;
    if (scope.target.campaignId && job.campaignId !== scope.target.campaignId) return false;
    if (scope.target.draftId && job.draftId !== scope.target.draftId) return false;
    if (scope.target.buildId && job.buildId !== scope.target.buildId) return false;
    return true;
}

function unbind(scope) {
    if (!scope.boundJob) return;
    const links = bindings.get(scope.boundJob.id);
    if (links) {
        for (const link of links) if (link.scope === scope) links.delete(link);
        if (!links.size) bindings.delete(scope.boundJob.id);
    }
}

function bind(scope, job) {
    unbind(scope);
    scope.bound = job.id;
    scope.boundJob = job;
    const link = linkFor(scope);
    if (!bindings.has(job.id)) bindings.set(job.id, new Set());
    bindings.get(job.id).add(link);
    write(link, current => sameAttemptTerminal(current, link.attempt) ? {} : progressPatch(current, {
        stage: job.status === 'running' ? 'running' : 'queued',
        runnerJobId: job.id,
    }));
    if (!LIVE_RUNNER_STATES.has(job.status)) mirror(link, job);
}

function outcomeOf(job, kind) {
    if (job.status === 'done') {
        const outcome = job.generationOutcome ?? { state: 'completed' };
        return { ...outcome, result: outcome.result ?? job.generationResult };
    }
    if (job.status === 'crashed') return { state: 'interrupted', reason: 'server_restarted', retryable: retryableKind(kind) };
    if (job.status === 'aborted') {
        const reason = job.abortReason ?? 'cancelled';
        if (ACCOUNT_REASONS.has(reason)) return { state: 'interrupted', reason: 'account_replaced', retryable: false };
        if (job.generationOutcome) return job.generationOutcome;
        return { state: 'cancelled', reason: STOP_REASONS.has(reason) ? reason : 'cancelled', retryable: false };
    }
    if (job.generationOutcome) return job.generationOutcome;
    return {
        state: 'failed',
        reason: job.timedOut ? 'provider_timeout' : (typeof job.error?.code === 'string' ? job.error.code.slice(0, 64) : 'model_error'),
        retryable: retryableKind(kind),
        message: peopleMessage(job.error),
    };
}

// Only the feature's own refusals carry copy meant for people. A provider that failed
// upstream keeps its own words, sanitised, as the waiting route says them.
function peopleMessage(error) {
    const status = error?.status;
    if (status >= 400 && status < 500) return error.message;
    const upstream = status >= 502 && status <= 504 && error?.name === 'StoreError' ? failureDetail(error.message) : '';
    return upstream ? `The provider returned an error: ${upstream}` : null;
}

function mirror(link, job) {
    if (job.status === 'running') {
        if (link.running) return;
        link.running = true;
        write(link, current => sameAttemptTerminal(current, link.attempt) ? {} : progressPatch(current, { stage: 'running' }));
        return;
    }
    if (LIVE_RUNNER_STATES.has(job.status)) return;
    const outcome = outcomeOf(job, link.scope.kind);
    link.scope.terminal = true;
    write(link, current => sameAttemptTerminal(current, link.attempt) ? {} : terminalPatch(current, outcome.state, {
        reason: outcome.reason ?? null,
        retryable: outcome.retryable,
        result: outcome.result,
        message: outcome.message,
    }));
}

/** Runner observer: binds new runner jobs to the ticket in scope and mirrors their state. */
export function observeRunnerJob(job) {
    if (!job || typeof job !== 'object') return;
    if (!job._generationSeen) {
        job._generationSeen = true;
        const scope = scopes.getStore();
        // An automatic retry started while the bound job fails takes over its ticket.
        const handOff = scope?.boundJob && scope.boundJob.key === job.key && !LIVE_RUNNER_STATES.has(scope.boundJob.status);
        if (scope && !scope.terminal && (!scope.bound || handOff) && matches(scope, job)) bind(scope, job);
        if (job.status === 'queued') return;
    }
    const links = bindings.get(job.id);
    if (!links) return;
    for (const link of links) mirror(link, job);
    if (!LIVE_RUNNER_STATES.has(job.status)) bindings.delete(job.id);
}

/** Lets a runner job name how its run should read on the ticket. */
export function setGenerationOutcome(job, outcome) {
    if (job && outcome && typeof outcome.state === 'string') job.generationOutcome = { ...outcome };
}

function idsFromBody(body) {
    const campaignId = body?.campaignId ?? body?.campaign?.id ?? null;
    const draftId = body?.draftId ?? body?.draft?.id ?? null;
    const gmId = body?.gm?.id ?? body?.gmId ?? null;
    return {
        campaignId: typeof campaignId === 'string' ? campaignId : null,
        draftId: typeof draftId === 'string' ? draftId : null,
        gmId: typeof gmId === 'string' ? gmId : null,
    };
}

function settleScope(scope, outcome, body) {
    const ids = idsFromBody(body);
    const link = linkFor(scope);
    if (!scope.bound) {
        const live = hooks.findLiveJob?.(scope.root, {
            kind: scope.kind,
            campaignId: ids.campaignId ?? scope.target.campaignId ?? null,
            draftId: ids.draftId ?? scope.target.draftId ?? null,
            buildId: scope.target.buildId ?? null,
        });
        if (live && LIVE_RUNNER_STATES.has(live.status) && matches(scope, live)) bind(scope, live);
    }
    write(link, current => {
        const bk = { ...current.bk };
        if (!bk.campaignId && ids.campaignId) bk.campaignId = ids.campaignId;
        if (!bk.draftId && ids.draftId) bk.draftId = ids.draftId;
        if (!bk.gmId && ids.gmId) bk.gmId = ids.gmId;
        if (scope.bound || sameAttemptTerminal(current, link.attempt)) return { bk };
        scope.terminal = true;
        return terminalPatch({ ...current, bk }, outcome.state, outcome);
    });
}

function startScope({ root, directories, owner, kind, target, recordId, attempt }) {
    return { root, directories, owner, kind, target, recordId, attempt, bound: null, boundJob: null, terminal: false };
}

async function runInScope(scope, command) {
    let result;
    try {
        result = await scopes.run(scope, command);
    } catch (error) {
        settleScope(scope, {
            state: 'failed',
            reason: typeof error?.code === 'string' ? error.code.slice(0, 64) : 'rejected',
            retryable: false,
        }, null);
        error.generation = ticketFor(scope);
        throw error;
    }
    const body = result?.body ?? result;
    settleScope(scope, { state: 'completed', reason: null, retryable: false, result: scope.keepResult ? body : undefined }, body);
    return result;
}

function ticketFor(scope) {
    const record = readGenerationRecord(scope.directories, scope.owner, scope.recordId, scope.root);
    return generationTicket(record);
}

/**
 * Accept a long command once and run it with its ticket in scope.
 * Returns `{ replay, ticket, result }`; a repeated submission returns the
 * existing ticket without running the command again.
 */
export async function runGeneration({ root, directories, owner, kind, submission = null, request = null, target = {}, label = null, keepResult = false, buildRun = null }, command) {
    if (isAccountFenced(root)) throw new GenerationError(409, 'account_busy', 'This account is being replaced. Try again in a moment.');
    const cleanTarget = {
        campaignId: typeof target.campaignId === 'string' ? target.campaignId : null,
        draftId: typeof target.draftId === 'string' ? target.draftId : null,
        ...(typeof target.buildId === 'string' ? { buildId: target.buildId } : {}),
    };
    let accepted;
    try {
        accepted = acceptJob(directories, {
            owner,
            type: GENERATION_JOB_TYPE,
            submissionKey: newSubmissionKey(submission),
            intent: { schema: GENERATION_SCHEMA, kind, target: cleanTarget, inputHash: canonicalSha256(request ?? null) },
            label: label ?? `Boxes & Kitties: ${kind}`,
            paused: true,
            mutating: true,
        });
    } catch (error) {
        if (error?.code === 'JOB_SUBMISSION_CONFLICT') {
            throw new GenerationError(409, 'submission_conflict', 'This request was already sent with different details. Start it again as a new request.');
        }
        throw error;
    }
    if (!accepted.created) {
        const record = readGenerationRecord(directories, owner, accepted.job.id, root);
        return { replay: true, ticket: generationTicket(record), result: null };
    }
    const now = Date.now();
    writeGenerationRecord(directories, accepted.job.id, current => ({
        state: 'running',
        stage: null,
        startedAt: now,
        attempt: 1,
        bk: {
            schema: GENERATION_SCHEMA,
            operationId: current.id,
            kind,
            campaignId: cleanTarget.campaignId,
            draftId: cleanTarget.draftId,
            // A build's ticket keeps what it was asked to write, so Retry can carry on from disk.
            ...(cleanTarget.buildId ? { buildId: cleanTarget.buildId, buildRun } : {}),
            incarnation: incarnationFor(root),
            process: PROCESS_ID,
            attempt: 1,
            statusVersion: 1,
            stage: 'accepted',
            runnerJobId: null,
            reason: null,
            retryable: false,
            updatedAt: now,
        },
    }));
    const scope = startScope({ root, directories, owner, kind, target: cleanTarget, recordId: accepted.job.id, attempt: 1 });
    scope.keepResult = keepResult;
    const result = await runInScope(scope, command);
    return { replay: false, ticket: ticketFor(scope), result };
}

export function readGeneration({ root, directories, owner, id }) {
    const record = readGenerationRecord(directories, owner, id, root);
    if (!record) throw new GenerationError(404, 'unknown_generation', 'That request is no longer known here.');
    return generationTicket(record);
}

export function listGenerations({ root, directories, owner, campaignId = null, draftId = null, buildId = null, live = false }) {
    return listGenerationRecords(directories, owner, { campaignId, draftId, buildId, live, root })
        .slice(0, 50)
        .map(generationTicket);
}

/** Stop records the request first, then asks the play service to wind the work down. */
export async function stopGeneration({ root, directories, owner, id }) {
    const record = readGenerationRecord(directories, owner, id, root);
    if (!record) throw new GenerationError(404, 'unknown_generation', 'That request is no longer known here.');
    if (isTerminalRecord(record)) return generationTicket(record);
    writeGenerationRecord(directories, id, { cancellation: { requested: true, requestedAt: Date.now(), reason: 'stopped' } });
    const outcome = await hooks.stop?.(root, generationTicket(record)) ?? null;
    const after = readGenerationRecord(directories, owner, id, root);
    if (after && !isTerminalRecord(after)) {
        for (const links of bindings.values()) {
            for (const link of links) if (link.recordId === id) link.scope.terminal = true;
        }
        writeGenerationRecord(directories, id, current => terminalPatch(current, outcome?.state ?? 'cancelled', {
            reason: outcome?.reason ?? 'stopped',
            retryable: outcome?.retryable ?? false,
        }));
    }
    return generationTicket(readGenerationRecord(directories, owner, id, root));
}

/** Stop a generation identified by its client submission key (if accepted). */
export async function stopGenerationBySubmission({ root, directories, owner, submission }) {
    if (typeof submission !== 'string' || !/^[A-Za-z0-9._:-]{8,200}$/.test(submission)) {
        throw new GenerationError(400, 'bad_submission', 'That submission key is not valid.');
    }
    const key = newSubmissionKey(submission);
    const matched = selectJobs(directories, job => job.owner === owner
        && job.type === GENERATION_JOB_TYPE
        && job.submissionKey === key)[0] ?? null;
    if (!matched) return null;
    return stopGeneration({ root, directories, owner, id: matched.id });
}

/** Retry runs the same ticket again as a new attempt, never a second ticket. */
export async function retryGeneration({ root, directories, owner, id }) {
    const retryable = () => {
        if (isAccountFenced(root)) throw new GenerationError(409, 'account_busy', 'This account is being replaced. Try again in a moment.');
        const record = readGenerationRecord(directories, owner, id, root);
        if (!record) throw new GenerationError(404, 'unknown_generation', 'That request is no longer known here.');
        const ticket = generationTicket(record);
        if (!ticket.retryable || typeof hooks.retry !== 'function') {
            throw new GenerationError(409, 'not_retryable', 'This request cannot be tried again from here.');
        }
        return { record, ticket };
    };
    // Refused before anything is written, the request can still be tried again; another retry may have come first meanwhile.
    await hooks.mayRetry?.(root, retryable().ticket, directories);
    const { record, ticket } = retryable();
    const attempt = (record.bk.attempt ?? 1) + 1;
    writeGenerationRecord(directories, id, current => ({
        ...progressPatch(current, { stage: 'accepted', attempt }),
        cancellation: { requested: false, requestedAt: null, reason: null },
        bk: { ...progressPatch(current, { stage: 'accepted', attempt }).bk, runnerJobId: null, incarnation: incarnationFor(root), process: PROCESS_ID },
    }));
    const target = { campaignId: ticket.campaignId, draftId: ticket.draftId, ...(ticket.buildId ? { buildId: ticket.buildId } : {}) };
    const scope = startScope({ root, directories, owner, kind: ticket.kind, target, recordId: id, attempt });
    const result = await runInScope(scope, () => hooks.retry(root, ticket));
    return { ticket: ticketFor(scope), result };
}

/** Admission fence while an import replaces the account's files. */
export function fenceAccount(root) {
    fencedRoots.set(root, (fencedRoots.get(root) ?? 0) + 1);
    let released = false;
    return () => {
        if (released) return;
        released = true;
        const count = (fencedRoots.get(root) ?? 1) - 1;
        if (count > 0) fencedRoots.set(root, count);
        else fencedRoots.delete(root);
    };
}

/**
 * Interrupt every live ticket of an account before its data is replaced and
 * start a new incarnation, so nothing from the old data can land on the new.
 * Synchronous: the account reset calls it inside its own operation.
 */
export function interruptAccountGenerations(root, directories = null, reason = 'account_replaced') {
    if (!root) return 0;
    for (const [jobId, links] of bindings) {
        for (const link of links) {
            if (link.root === root) {
                link.scope.terminal = true;
                links.delete(link);
            }
        }
        if (!links.size) bindings.delete(jobId);
    }
    try {
        hooks.abortAccount?.(root, reason);
    } catch {
        // The job store below still records the interruption.
    }
    let count = 0;
    if (directories?.root) {
        try {
            const live = selectJobs(directories, job => job.type === GENERATION_JOB_TYPE && LIVE_GENERATION_STATES.includes(job.state));
            for (const record of live) {
                writeGenerationRecord(directories, record.id, current => LIVE_GENERATION_STATES.includes(current.state)
                    ? terminalPatch(current, 'interrupted', { reason: 'account_replaced', retryable: false })
                    : {});
                count += 1;
            }
        } catch {
            // A missing job store has nothing to interrupt.
        }
    }
    renewIncarnation(root);
    return count;
}

export const testing = Object.freeze({
    bindingCount: () => [...bindings.values()].reduce((sum, links) => sum + links.size, 0),
    reset() {
        bindings.clear();
        fencedRoots.clear();
    },
});

import crypto from 'node:crypto';

import { SimulatedCrash } from './store/crash-points.js';

// Phase 1 narrates with templates, so B&K jobs run in this process. A job id is
// recorded in state.pending; after a restart no job is live and recovery accepts
// a fresh one for the same turn. The shared jobs runner takes over once model
// narration arrives.
// Default model stall timeout: 300 s (modern reasoning models can take several minutes).
export const DEFAULT_JOB_STALL_TIMEOUT_MS = 300_000;

export function createJobRunner({ execute, onFailure = null, stallTimeoutMs = DEFAULT_JOB_STALL_TIMEOUT_MS } = {}) {
    if (typeof execute !== 'function') throw new TypeError('A job runner needs an execute function.');
    const jobs = new Map();
    const byKey = new Map();
    const running = new Set();
    let activeStallTimeoutMs = Number.isFinite(stallTimeoutMs) && stallTimeoutMs > 0 ? stallTimeoutMs : DEFAULT_JOB_STALL_TIMEOUT_MS;

    function clearTimer(job) {
        if (job._stallTimer) {
            clearTimeout(job._stallTimer);
            job._stallTimer = null;
        }
    }

    function settle(job, status, error = null) {
        clearTimer(job);
        job.status = status;
        job.error = error;
        if (byKey.get(job.key) === job.id && status !== 'queued' && status !== 'running') byKey.delete(job.key);
    }

    function run(job) {
        if (job.status !== 'queued' || job.abandoned) return;
        job.status = 'running';
        job.startedAt = Date.now();
        if (activeStallTimeoutMs > 0) {
            job._stallTimer = setTimeout(() => {
                if (job.status !== 'running' || job.abandoned) return;
                job.timedOut = true;
                job.abortReason = 'timeout';
                const err = new Error('The Game Master took too long to answer.');
                err.name = 'AbortError';
                err.code = 'timeout';
                job.controller.abort(err);
            }, activeStallTimeoutMs);
            job._stallTimer.unref?.();
        }
        const task = Promise.resolve()
            .then(() => execute(job))
            .then(() => settle(job, job.abandoned ? 'aborted' : 'done'))
            .catch(async error => {
                if (error instanceof SimulatedCrash) {
                    // A simulated crash stands for the process dying: the job is gone.
                    settle(job, 'crashed', error);
                    return;
                }
                if (job.abandoned && !job.timedOut) {
                    settle(job, 'aborted', error);
                    return;
                }
                settle(job, 'failed', error);
                if (onFailure && !job.abandoned) {
                    try {
                        await onFailure(job, error);
                    } catch (failure) {
                        job.failureError = failure;
                    }
                }
            })
            .finally(() => {
                clearTimer(job);
                running.delete(task);
            });
        running.add(task);
    }

    return {
        accept({ key, kind, ...meta }) {
            const controller = new AbortController();
            const job = {
                id: `bkjob_${crypto.randomBytes(8).toString('hex')}`,
                key,
                kind,
                ...meta,
                status: 'queued',
                error: null,
                abandoned: false,
                timedOut: false,
                abortReason: null,
                startedAt: Date.now(),
                controller,
                signal: controller.signal,
                _stallTimer: null,
            };
            jobs.set(job.id, job);
            byKey.set(key, job.id);
            setImmediate(() => run(job));
            return job;
        },
        abort(key, reason = 'cancelled') {
            const id = byKey.get(key);
            const job = id ? jobs.get(id) : null;
            if (!job || job.abandoned || (job.status !== 'queued' && job.status !== 'running')) return null;
            job.abandoned = true;
            job.abortReason = reason;
            clearTimer(job);
            const err = new Error(String(reason));
            err.name = 'AbortError';
            err.code = String(reason);
            job.controller.abort(err);
            if (byKey.get(key) === job.id) byKey.delete(key);
            return job;
        },
        setStallTimeoutMs(ms) {
            activeStallTimeoutMs = Number.isFinite(ms) && ms > 0 ? ms : DEFAULT_JOB_STALL_TIMEOUT_MS;
        },
        getStallTimeoutMs() {
            return activeStallTimeoutMs;
        },
        get(id) {
            return jobs.get(id) ?? null;
        },
        isLive(id) {
            const job = jobs.get(id);
            return Boolean(job && !job.abandoned && (job.status === 'queued' || job.status === 'running'));
        },
        liveFor(key) {
            const id = byKey.get(key);
            return id && this.isLive(id) ? jobs.get(id) : null;
        },
        async idle() {
            for (let round = 0; round < 1000; round++) {
                const queued = [...jobs.values()].some(job => job.status === 'queued' && !job.abandoned);
                if (!running.size && !queued) return;
                if (running.size) await Promise.allSettled([...running]);
                else await new Promise(resolve => setImmediate(resolve));
            }
            throw new Error('B&K jobs did not settle.');
        },
        // Forget every job, as a restarted process would.
        reset() {
            for (const job of jobs.values()) {
                job.abandoned = true;
                clearTimer(job);
                if (!job.controller.signal.aborted) {
                    const err = new Error('reset');
                    err.name = 'AbortError';
                    job.controller.abort(err);
                }
                if (job.status === 'queued' || job.status === 'running') job.status = 'crashed';
            }
            jobs.clear();
            byKey.clear();
        },
    };
}

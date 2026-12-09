import crypto from 'node:crypto';

import { SimulatedCrash } from './store/crash-points.js';

// Phase 1 narrates with templates, so B&K jobs run in this process. A job id is
// recorded in state.pending; after a restart no job is live and recovery accepts
// a fresh one for the same turn. The shared jobs runner takes over once model
// narration arrives.
export function createJobRunner({ execute, onFailure = null } = {}) {
    if (typeof execute !== 'function') throw new TypeError('A job runner needs an execute function.');
    const jobs = new Map();
    const byKey = new Map();
    const running = new Set();

    function settle(job, status, error = null) {
        job.status = status;
        job.error = error;
        if (byKey.get(job.key) === job.id && status !== 'queued' && status !== 'running') byKey.delete(job.key);
    }

    function run(job) {
        if (job.status !== 'queued') return;
        job.status = 'running';
        const task = Promise.resolve()
            .then(() => execute(job))
            .then(() => settle(job, 'done'))
            .catch(async error => {
                if (error instanceof SimulatedCrash) {
                    // A simulated crash stands for the process dying: the job is gone.
                    settle(job, 'crashed', error);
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
            .finally(() => running.delete(task));
        running.add(task);
    }

    return {
        accept({ key, kind, ...meta }) {
            const job = {
                id: `bkjob_${crypto.randomBytes(8).toString('hex')}`,
                key,
                kind,
                ...meta,
                status: 'queued',
                error: null,
                abandoned: false,
            };
            jobs.set(job.id, job);
            byKey.set(key, job.id);
            setImmediate(() => run(job));
            return job;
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
                if (job.status === 'queued' || job.status === 'running') job.status = 'crashed';
            }
            jobs.clear();
            byKey.clear();
        },
    };
}

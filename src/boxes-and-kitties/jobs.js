import crypto from 'node:crypto';

import { SimulatedCrash } from './store/crash-points.js';

// Default total operation deadline & stall timeout: 300 s (modern reasoning
// models can take several minutes). Per-attempt timeouts are bounded separately.
export const DEFAULT_JOB_STALL_TIMEOUT_MS = 300_000;
export const DEFAULT_ATTEMPT_TIMEOUT_MS = 120_000;
export const DEFAULT_OPERATION_DEADLINE_MS = 300_000;

function makeAbortError(reason, code = null) {
    const err = new Error(String(reason || 'cancelled'));
    err.name = 'AbortError';
    if (code) err.code = String(code);
    return err;
}

function makeFenceError(reason = 'fenced') {
    const err = new Error(String(reason || 'Campaign work is fenced.'));
    err.name = 'AbortError';
    err.code = 'CAMPAIGN_FENCED';
    return err;
}

function campaignIdOf(meta) {
    const id = meta?.campaignId ?? meta?.id;
    return typeof id === 'string' && id ? id : null;
}

function deriveCampaignKey(meta) {
    if (typeof meta?.campaignKey === 'string' && meta.campaignKey) return meta.campaignKey;
    const campaignId = campaignIdOf(meta);
    if (typeof meta?.root === 'string' && meta.root && campaignId) {
        return `${meta.root}:${campaignId}`;
    }
    return null;
}

// Finished jobs stay readable for status polling, but only the newest few.
const MAX_SETTLED_JOBS = 200;

export function createJobRunner({
    execute,
    onFailure = null,
    observe = null,
    stallTimeoutMs = DEFAULT_JOB_STALL_TIMEOUT_MS,
    attemptTimeoutMs = DEFAULT_ATTEMPT_TIMEOUT_MS,
} = {}) {
    if (typeof execute !== 'function') throw new TypeError('A job runner needs an execute function.');
    // Observers mirror job state into durable records; they never steer the job.
    const notify = job => {
        if (typeof observe !== 'function') return;
        try {
            observe(job);
        } catch {
            // A broken observer must not stop the story.
        }
    };
    const jobs = new Map();
    const byKey = new Map();
    const byCampaign = new Map(); // campaignKey -> Set<jobId>
    const abortables = new Map(); // campaignKey -> Set<{ controller, promise }>
    const fenced = new Map(); // campaignKey -> string (reason)
    const running = new Set();
    const settled = [];
    let activeStallTimeoutMs = Number.isFinite(stallTimeoutMs) && stallTimeoutMs > 0 ? stallTimeoutMs : DEFAULT_JOB_STALL_TIMEOUT_MS;
    let activeAttemptTimeoutMs = Number.isFinite(attemptTimeoutMs) && attemptTimeoutMs > 0 ? attemptTimeoutMs : DEFAULT_ATTEMPT_TIMEOUT_MS;

    function clearTimers(job) {
        if (job._stallTimer) {
            clearTimeout(job._stallTimer);
            job._stallTimer = null;
        }
        if (job._deadlineTimer) {
            clearTimeout(job._deadlineTimer);
            job._deadlineTimer = null;
        }
    }

    function detachCampaignIndex(job) {
        if (!job.campaignKey) return;
        const set = byCampaign.get(job.campaignKey);
        if (!set) return;
        set.delete(job.id);
        if (set.size === 0) byCampaign.delete(job.campaignKey);
    }

    function settle(job, status, error = null, { quiet = false } = {}) {
        clearTimers(job);
        job.status = status;
        job.error = error;
        if (byKey.get(job.key) === job.id && status !== 'queued' && status !== 'running') {
            byKey.delete(job.key);
        }
        if (status !== 'queued' && status !== 'running') {
            detachCampaignIndex(job);
            settled.push(job.id);
            pruneSettled();
        }
        if (!quiet) notify(job);
        job._resolveSettled?.();
        job._resolveSettled = null;
    }

    function pruneSettled() {
        while (settled.length > MAX_SETTLED_JOBS) {
            const old = jobs.get(settled[0]);
            if (old && (old.status === 'queued' || old.status === 'running' || old._task)) break;
            settled.shift();
            if (old) jobs.delete(old.id);
        }
    }

    function triggerTimeout(job, reason = 'timeout') {
        if (job.status !== 'running' || job.abandoned) return;
        job.timedOut = true;
        job.abortReason = reason;
        clearTimers(job);
        job.controller.abort(makeAbortError('The Game Master took too long to answer.', 'timeout'));
    }

    // A job may bring its own stall timer (a Campaign Builder job with a
    // thinking step); every other job uses the runner's.
    function stallFor(job) {
        return Number.isFinite(job.stallTimeoutMs) && job.stallTimeoutMs > 0 ? job.stallTimeoutMs : activeStallTimeoutMs;
    }

    function armIdleTimer(job) {
        if (job._stallTimer) {
            clearTimeout(job._stallTimer);
            job._stallTimer = null;
        }
        const stall = stallFor(job);
        if (job.status !== 'running' || job.abandoned || stall <= 0) return;
        const remaining = job.deadlineAt ? (job.deadlineAt - Date.now()) : Infinity;
        if (remaining <= stall) return;
        job._stallTimer = setTimeout(() => triggerTimeout(job, 'timeout'), stall);
        job._stallTimer.unref?.();
    }

    function armDeadlineTimer(job) {
        if (job._deadlineTimer) {
            clearTimeout(job._deadlineTimer);
            job._deadlineTimer = null;
        }
        if (!job.deadlineAt || job.status !== 'running' || job.abandoned) return;
        const remaining = Math.max(1, job.deadlineAt - Date.now());
        job._deadlineTimer = setTimeout(() => triggerTimeout(job, 'deadline'), remaining);
        job._deadlineTimer.unref?.();
    }

    function run(job) {
        if (job.status !== 'queued' || job.abandoned) {
            if (job.abandoned && job.status === 'queued') settle(job, 'aborted');
            return;
        }
        if (job.campaignKey && fenced.has(job.campaignKey)) {
            job.abandoned = true;
            job.abortReason = fenced.get(job.campaignKey);
            if (!job.controller.signal.aborted) job.controller.abort(makeFenceError(job.abortReason));
            settle(job, 'aborted', makeFenceError(job.abortReason));
            return;
        }
        job.status = 'running';
        job.startedAt = Date.now();
        job.lastActivityAt = job.startedAt;
        if (stallFor(job) > 0) {
            job.deadlineAt = job.startedAt + Math.max(stallFor(job), job.operationDeadlineMs ?? 0);
        }
        armIdleTimer(job);
        armDeadlineTimer(job);
        notify(job);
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
                // Observers hear of the failure once the failure handler has
                // run, so an automatic retry it starts can take over the job.
                settle(job, 'failed', error, { quiet: true });
                if (onFailure && !job.abandoned && !(job.campaignKey && fenced.has(job.campaignKey))) {
                    try {
                        await onFailure(job, error);
                    } catch (failure) {
                        job.failureError = failure;
                    }
                }
                notify(job);
            })
            .finally(() => {
                clearTimers(job);
                running.delete(task);
                job._task = null;
                pruneSettled();
                job._resolveSettled?.();
                job._resolveSettled = null;
            });
        job._task = task;
        running.add(task);
    }

    function abortJobInstance(job, reason = 'cancelled', { isFence = false } = {}) {
        if (!job || job.abandoned || (job.status !== 'queued' && job.status !== 'running')) return false;
        job.abandoned = true;
        job.abortReason = reason;
        clearTimers(job);
        const err = isFence ? makeFenceError(reason) : makeAbortError(reason, reason);
        if (!job.controller.signal.aborted) {
            job.controller.abort(err);
        }
        if (job.status === 'queued') {
            settle(job, 'aborted', err);
        }
        return true;
    }

    return {
        accept({ key, kind, ...meta }) {
            const campaignKey = deriveCampaignKey(meta);
            if (campaignKey && fenced.has(campaignKey)) {
                if (meta.throwIfFenced) throw makeFenceError(fenced.get(campaignKey));
                return null;
            }
            const controller = new AbortController();
            let resolveSettled;
            const settled = new Promise(resolve => {
                resolveSettled = resolve;
            });
            const job = {
                key,
                kind,
                campaignKey,
                ...meta,
                // The runner owns the job id; a campaign id never stands in for it.
                id: `bkjob_${crypto.randomBytes(8).toString('hex')}`,
                campaignId: campaignIdOf(meta),
                status: 'queued',
                error: null,
                abandoned: false,
                timedOut: false,
                abortReason: null,
                startedAt: Date.now(),
                lastActivityAt: Date.now(),
                deadlineAt: null,
                attemptTimeoutMs: Number.isFinite(meta.attemptTimeoutMs) && meta.attemptTimeoutMs > 0
                    ? meta.attemptTimeoutMs
                    : Math.min(activeAttemptTimeoutMs, activeStallTimeoutMs),
                controller,
                signal: controller.signal,
                _stallTimer: null,
                _deadlineTimer: null,
                _task: null,
                _settled: settled,
                _resolveSettled: resolveSettled,
            };
            jobs.set(job.id, job);
            byKey.set(key, job.id);
            if (campaignKey) {
                if (!byCampaign.has(campaignKey)) byCampaign.set(campaignKey, new Set());
                byCampaign.get(campaignKey).add(job.id);
            }
            notify(job);
            setImmediate(() => run(job));
            return job;
        },
        /**
         * Refreshes a running job's idle timer on live progress while preserving
         * its finite total operation deadline.
         */
        touch(jobId) {
            const job = jobs.get(jobId);
            if (!job || job.status !== 'running' || job.abandoned) return false;
            job.lastActivityAt = Date.now();
            armIdleTimer(job);
            return true;
        },
        /**
         * Registers a non-runner campaign task (e.g. tactic prefetch or free-action
         * adjudication) so cancelCampaign aborts and joins it alongside runner jobs.
         */
        registerAbortable(campaignKey, controller, promise = null) {
            if (!campaignKey || !controller) return () => {};
            if (fenced.has(campaignKey)) {
                if (!controller.signal.aborted) controller.abort(makeFenceError(fenced.get(campaignKey)));
                return () => {};
            }
            if (!abortables.has(campaignKey)) abortables.set(campaignKey, new Set());
            const entry = { controller, promise: promise ? Promise.resolve(promise).catch(() => undefined) : null };
            const set = abortables.get(campaignKey);
            set.add(entry);
            const cleanup = () => {
                set.delete(entry);
                if (set.size === 0) abortables.delete(campaignKey);
            };
            if (entry.promise) entry.promise.finally(cleanup);
            return cleanup;
        },
        abort(key, reason = 'cancelled') {
            const id = byKey.get(key);
            const job = id ? jobs.get(id) : null;
            if (!abortJobInstance(job, reason)) return null;
            return job;
        },
        abortRoot(root, reason = 'cancelled') {
            let count = 0;
            for (const job of jobs.values()) {
                if (job.root === root && abortJobInstance(job, reason)) count += 1;
            }
            return count;
        },
        fenceCampaign(campaignKey, reason = 'fenced') {
            if (!campaignKey) return;
            fenced.set(campaignKey, String(reason || 'fenced'));
        },
        unfenceCampaign(campaignKey) {
            if (!campaignKey) return;
            fenced.delete(campaignKey);
        },
        isCampaignFenced(campaignKey) {
            return Boolean(campaignKey && fenced.has(campaignKey));
        },
        liveForCampaign(campaignKey) {
            const ids = byCampaign.get(campaignKey);
            if (!ids || ids.size === 0) return [];
            const out = [];
            for (const id of ids) {
                const job = jobs.get(id);
                if (job && !job.abandoned && (job.status === 'queued' || job.status === 'running')) {
                    out.push(job);
                }
            }
            return out;
        },
        /**
         * Cancels every live job and registered abortable task for one campaign
         * without touching unrelated campaigns. Optionally sets a fence before
         * aborting and awaits all in-flight work to settle cleanly.
         */
        async cancelCampaign(campaignKey, { reason = 'cancelled', fence = false, join = true, timeoutMs = 15_000 } = {}) {
            if (!campaignKey) return { abortedCount: 0, settled: true, timedOut: false, jobIds: [] };
            if (fence) fenced.set(campaignKey, String(reason || 'fenced'));

            const waitPromises = [];
            const jobIds = [];
            let abortedCount = 0;

            const ids = [...(byCampaign.get(campaignKey) ?? [])];
            for (const id of ids) {
                const job = jobs.get(id);
                if (!job) continue;
                const didAbort = abortJobInstance(job, reason, { isFence: fence });
                if (didAbort) {
                    abortedCount += 1;
                    jobIds.push(job.id);
                }
                if (job._task) waitPromises.push(job._task.catch(() => undefined));
                else if (job._settled) waitPromises.push(job._settled);
            }

            const extras = [...(abortables.get(campaignKey) ?? [])];
            for (const entry of extras) {
                if (!entry.controller.signal.aborted) {
                    entry.controller.abort(fence ? makeFenceError(reason) : makeAbortError(reason, reason));
                    abortedCount += 1;
                }
                if (entry.promise) waitPromises.push(entry.promise);
            }

            if (!join || waitPromises.length === 0) {
                return { abortedCount, settled: waitPromises.length === 0, timedOut: false, jobIds };
            }

            let timedOut = false;
            let timer = null;
            try {
                const all = Promise.allSettled(waitPromises);
                if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
                    const guard = new Promise(resolve => {
                        timer = setTimeout(() => {
                            timedOut = true;
                            resolve();
                        }, timeoutMs);
                        timer.unref?.();
                    });
                    await Promise.race([all, guard]);
                } else {
                    await all;
                }
            } finally {
                if (timer) clearTimeout(timer);
            }
            return { abortedCount, settled: !timedOut, timedOut, jobIds };
        },
        setStallTimeoutMs(ms) {
            activeStallTimeoutMs = Number.isFinite(ms) && ms > 0 ? ms : DEFAULT_JOB_STALL_TIMEOUT_MS;
        },
        getStallTimeoutMs() {
            return activeStallTimeoutMs;
        },
        setAttemptTimeoutMs(ms) {
            activeAttemptTimeoutMs = Number.isFinite(ms) && ms > 0 ? ms : DEFAULT_ATTEMPT_TIMEOUT_MS;
        },
        getAttemptTimeoutMs() {
            return activeAttemptTimeoutMs;
        },
        get(id) {
            return jobs.get(id) ?? null;
        },
        isLive(id) {
            const job = jobs.get(id);
            return Boolean(job && !job.abandoned && (job.status === 'queued' || job.status === 'running'));
        },
        size() {
            return jobs.size;
        },
        liveFor(key) {
            const id = byKey.get(key);
            return id && this.isLive(id) ? jobs.get(id) : null;
        },
        liveForRoot(root) {
            return [...jobs.values()].filter(job => job.root === root && (job.status === 'queued' || job.status === 'running'));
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
                clearTimers(job);
                if (!job.controller.signal.aborted) {
                    job.controller.abort(makeAbortError('reset', 'reset'));
                }
                if (job.status === 'queued' || job.status === 'running') {
                    job.status = 'crashed';
                    notify(job);
                }
                job._resolveSettled?.();
                job._resolveSettled = null;
            }
            for (const set of abortables.values()) {
                for (const entry of set) {
                    if (!entry.controller.signal.aborted) {
                        entry.controller.abort(makeAbortError('reset', 'reset'));
                    }
                }
            }
            jobs.clear();
            settled.length = 0;
            byKey.clear();
            byCampaign.clear();
            abortables.clear();
            fenced.clear();
        },
    };
}

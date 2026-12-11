import { createProviderScope } from '../jobs/artifacts.js';

export const CONCURRENCY_PROFILES = Object.freeze(['parallel', 'single-slot']);
export const DEFAULT_CONCURRENCY_PROFILE = 'parallel';
export const PARALLEL_TURN_LIMIT = 3;
export const PARALLEL_WORLDGEN_LIMIT = 4;

/**
 * Normalise a concurrency profile setting.
 *
 * @param {unknown} value
 * @returns {'parallel'|'single-slot'}
 */
export function normaliseConcurrency(value) {
    if (value === 'single-slot' || value === 'serial' || value === 1) return 'single-slot';
    return DEFAULT_CONCURRENCY_PROFILE;
}

/**
 * Resolve a concurrency setting (profile string or numeric slot count) to a
 * concrete slot limit for a turn or worldgen fan-out.
 *
 * @param {unknown} setting
 * @param {{ scope?: 'turn'|'worldgen', maxParallel?: number }} [options]
 * @returns {{ profile: 'parallel'|'single-slot', limit: number, parallel: boolean }}
 */
export function resolveConcurrency(setting, { scope = 'turn', maxParallel } = {}) {
    const defaultCap = scope === 'worldgen' ? PARALLEL_WORLDGEN_LIMIT : PARALLEL_TURN_LIMIT;
    const cap = Number.isInteger(maxParallel) && maxParallel > 0 ? maxParallel : defaultCap;

    if (typeof setting === 'number' && Number.isFinite(setting)) {
        const clamped = Math.max(1, Math.min(cap, Math.floor(setting)));
        return {
            profile: clamped === 1 ? 'single-slot' : 'parallel',
            limit: clamped,
            parallel: clamped > 1,
        };
    }

    const profile = normaliseConcurrency(setting);
    if (profile === 'single-slot') {
        return { profile: 'single-slot', limit: 1, parallel: false };
    }
    return { profile: 'parallel', limit: Math.max(1, cap), parallel: cap > 1 };
}

function abortError(reason, message = 'Step aborted.') {
    if (reason instanceof Error) return reason;
    const err = new Error(typeof reason === 'string' && reason ? reason : message);
    err.name = 'AbortError';
    return err;
}

function timeoutError(ms, key) {
    const err = new Error(`Step "${key}" timed out after ${ms} ms.`);
    err.name = 'TimeoutError';
    err.code = 'BK_STEP_TIMEOUT';
    return err;
}

/**
 * FIFO async slot limiter. Strictly caps the number of active tasks in flight
 * to `limit` (1 enforces strict single-slot serial execution).
 *
 * @param {number} [limit]
 */
export function createSlotLimiter(limit = 1) {
    const maxSlots = Math.max(1, Math.floor(Number(limit) || 1));
    let active = 0;
    let peak = 0;
    /** @type {Array<() => void>} */
    const queue = [];

    function pump() {
        while (active < maxSlots && queue.length > 0) {
            const next = queue.shift();
            if (next) next();
        }
    }

    function acquire(signal) {
        if (signal?.aborted) {
            return Promise.reject(abortError(signal.reason));
        }
        if (active < maxSlots) {
            active += 1;
            if (active > peak) peak = active;
            return Promise.resolve();
        }
        return new Promise((resolve, reject) => {
            let settled = false;
            const onAbort = () => {
                if (settled) return;
                settled = true;
                const idx = queue.indexOf(grant);
                if (idx >= 0) queue.splice(idx, 1);
                reject(abortError(signal.reason));
            };
            const grant = () => {
                if (settled) return;
                settled = true;
                signal?.removeEventListener('abort', onAbort);
                active += 1;
                if (active > peak) peak = active;
                resolve();
            };
            signal?.addEventListener('abort', onAbort, { once: true });
            queue.push(grant);
        });
    }

    function release() {
        active = Math.max(0, active - 1);
        pump();
    }

    return {
        get limit() { return maxSlots; },
        get inFlight() { return active; },
        get maxObserved() { return peak; },
        async run(fn, { signal } = {}) {
            await acquire(signal);
            try {
                if (signal?.aborted) {
                    throw abortError(signal.reason);
                }
                return await fn();
            } finally {
                release();
            }
        },
    };
}

/**
 * Attach or reuse a durable job providerScope (from src/jobs/artifacts.js) on
 * a B&K step context when a durable job is attached. Leaves plain in-memory
 * step contexts unchanged so standalone calls do not synthesize a fake job.
 *
 * @param {object} jobContext
 * @returns {object}
 */
export function withProviderScope(jobContext) {
    if (!jobContext || typeof jobContext !== 'object') return jobContext;
    const durable = jobContext.durableJob
        ?? (jobContext.job?.id && jobContext.directories
            ? { directories: jobContext.directories, job: jobContext.job, signal: jobContext.signal }
            : null);

    if (!durable?.directories || !durable?.job?.id) {
        return jobContext;
    }

    const providerScope = jobContext.providerScope
        ?? createProviderScope({ directories: durable.directories, job: durable.job });

    return {
        ...jobContext,
        durableJob: durable,
        providerScope,
    };
}

/**
 * Verify every parallel task carries a unique non-empty stepNamespace so
 * parallel durable artifact writes cannot collide (P3-01).
 *
 * @param {Array<{ key?: string, stepNamespace?: string }>} tasks
 * @returns {string[]}
 */
export function assertDistinctNamespaces(tasks) {
    const seen = new Set();
    const namespaces = [];
    for (let i = 0; i < tasks.length; i += 1) {
        const task = tasks[i];
        const ns = String(task?.stepNamespace ?? '').trim();
        if (!ns) {
            throw new Error(`Parallel step at index ${i} is missing a stepNamespace.`);
        }
        if (seen.has(ns)) {
            throw new Error(`Duplicate stepNamespace in parallel batch: ${ns}`);
        }
        seen.add(ns);
        namespaces.push(ns);
    }
    return namespaces;
}

function linkAbortSignals(signals, targetController) {
    const cleanups = [];
    for (const sig of signals) {
        if (!sig) continue;
        if (sig.aborted) {
            targetController.abort(sig.reason);
            return () => {};
        }
        const onAbort = () => targetController.abort(sig.reason);
        sig.addEventListener('abort', onAbort, { once: true });
        cleanups.push(() => sig.removeEventListener('abort', onAbort));
    }
    return () => {
        for (const fn of cleanups) fn();
    };
}

/**
 * Execute a set of independent B&K steps with bounded concurrency, durable
 * providerScope sharing, distinct stepNamespace enforcement, and clean sibling
 * cancellation/failure isolation (P3-01, P3-02).
 *
 * When resolved concurrency is 1 (single-slot mode), tasks run strictly one at
 * a time in array order with zero overlap.
 *
 * @param {object} jobContext
 * @param {Array<{
 *   key: string,
 *   stepNamespace: string,
 *   timeoutMs?: number|null,
 *   run: (stepCtx: object) => Promise<any>,
 * }>} tasks
 * @param {{
 *   concurrency?: unknown,
 *   scope?: 'turn'|'worldgen',
 *   maxParallel?: number,
 *   abortSiblingsOnError?: boolean,
 *   timeoutMs?: number|null,
 *   limiter?: ReturnType<typeof createSlotLimiter>,
 * }} [options]
 * @returns {Promise<{
 *   mode: 'parallel'|'single-slot',
 *   limit: number,
 *   providerScope: object|null,
 *   results: Array<{
 *     key: string,
 *     stepNamespace: string,
 *     ok: boolean,
 *     value: any,
 *     error: Error|null,
 *     timedOut: boolean,
 *     aborted: boolean,
 *   }>,
 *   byKey: Record<string, {
 *     key: string,
 *     stepNamespace: string,
 *     ok: boolean,
 *     value: any,
 *     error: Error|null,
 *     timedOut: boolean,
 *     aborted: boolean,
 *   }>,
 * }>}
 */
export async function runParallelSteps(jobContext, tasks, options = {}) {
    const list = Array.isArray(tasks) ? tasks : [];
    const resolved = resolveConcurrency(
        options.concurrency ?? jobContext?.concurrency ?? DEFAULT_CONCURRENCY_PROFILE,
        { scope: options.scope ?? 'turn', maxParallel: options.maxParallel },
    );

    const scopedContext = withProviderScope(jobContext ?? {});
    const providerScope = scopedContext?.providerScope ?? null;

    if (list.length === 0) {
        return {
            mode: resolved.profile,
            limit: resolved.limit,
            providerScope,
            results: [],
            byKey: {},
        };
    }

    assertDistinctNamespaces(list);

    const parentSignal = scopedContext?.signal ?? null;
    const abortSiblingsOnError = options.abortSiblingsOnError === true;
    const groupController = new AbortController();
    const unlinkParent = linkAbortSignals([parentSignal], groupController);

    const batchLimiter = options.limiter ?? createSlotLimiter(resolved.limit);

    async function executeOne(task) {
        const key = String(task.key ?? task.stepNamespace);
        const stepNamespace = String(task.stepNamespace);
        const stepTimeoutMs = task.timeoutMs ?? options.timeoutMs ?? null;
        const childController = new AbortController();
        const unlinkGroup = linkAbortSignals([groupController.signal], childController);

        let timedOut = false;
        let timer = null;
        // Avoid re-entrant deadlock if a caller passed the context's own limiter into options.limiter.
        const inheritedLimiter = scopedContext?.limiter && scopedContext.limiter !== batchLimiter
            ? scopedContext.limiter
            : null;
        const taskContext = {
            ...scopedContext,
            signal: childController.signal,
            stepNamespace,
            providerScope,
            limiter: inheritedLimiter,
        };

        const runBody = async () => {
            if (childController.signal.aborted) {
                throw abortError(childController.signal.reason);
            }
            const workPromise = Promise.resolve().then(() => task.run(taskContext));
            if (!(Number.isFinite(stepTimeoutMs) && stepTimeoutMs > 0)) {
                return await workPromise;
            }
            let rejectTimeout;
            const timeoutPromise = new Promise((_, reject) => {
                rejectTimeout = reject;
            });
            timer = setTimeout(() => {
                timedOut = true;
                const err = timeoutError(stepTimeoutMs, key);
                childController.abort(err);
                rejectTimeout(err);
            }, stepTimeoutMs);
            if (typeof timer.unref === 'function') timer.unref();
            try {
                return await Promise.race([workPromise, timeoutPromise]);
            } finally {
                if (timer) clearTimeout(timer);
                // Prevent unhandled rejection if work rejects after timeout wins the race.
                workPromise.catch(() => {});
            }
        };

        try {
            const value = await batchLimiter.run(runBody, { signal: childController.signal });
            return {
                key,
                stepNamespace,
                ok: true,
                value,
                error: null,
                timedOut: false,
                aborted: false,
            };
        } catch (err) {
            const error = err instanceof Error ? err : new Error(String(err));
            const isTimeout = timedOut || error.code === 'BK_STEP_TIMEOUT' || error.name === 'TimeoutError';
            const isAbort = !isTimeout && (childController.signal.aborted || error.name === 'AbortError');
            if (abortSiblingsOnError && !groupController.signal.aborted) {
                groupController.abort(error);
            }
            return {
                key,
                stepNamespace,
                ok: false,
                value: null,
                error,
                timedOut: isTimeout,
                aborted: isAbort,
            };
        } finally {
            if (timer) clearTimeout(timer);
            unlinkGroup();
        }
    }

    try {
        let results;
        if (resolved.limit === 1) {
            results = [];
            for (const task of list) {
                results.push(await executeOne(task));
            }
        } else {
            results = await Promise.all(list.map(task => executeOne(task)));
        }

        /** @type {Record<string, any>} */
        const byKey = {};
        for (const item of results) {
            byKey[item.key] = item;
        }
        return {
            mode: resolved.profile,
            limit: resolved.limit,
            providerScope,
            results,
            byKey,
        };
    } finally {
        unlinkParent();
    }
}

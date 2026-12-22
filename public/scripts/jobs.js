/**
 * Browser observer for server-owned jobs. It never runs generation, schedules
 * work or performs workflow effects: it submits an intent, then reads the
 * authoritative saved snapshot. A shared stream announces saved changes;
 * polling remains the fallback when streaming is unavailable.
 */
import { getRequestHeaders } from '../script.js';
import { getCurrentUserHandle } from './user.js';
import { withAbortSignal } from './abort.js';
import { noticeReasoningStepDowns } from './reasoning-step-down-notice.js';

const DEFAULT_INTERVAL_MS = 1500;
const MAX_INTERVAL_MS = 15000;
const changeStreams = new Map();

function subscribeJobChanges(base, account, listener) {
    const key = JSON.stringify([base, account]);
    let stream = changeStreams.get(key);
    if (!stream) {
        const controller = new AbortController();
        stream = { controller, listeners: new Set(), connected: false, droppedAt: 0 };
        changeStreams.set(key, stream);
        const notify = value => {
            for (const callback of stream.listeners) callback(value);
        };
        void (async () => {
            let reader;
            let watchdog;
            const noteActivity = () => {
                clearTimeout(watchdog);
                watchdog = setTimeout(() => controller.abort(), 35000);
                watchdog?.unref?.();
            };
            try {
                checkAccount(account);
                noteActivity();
                const response = await withAbortSignal(fetch(endpoint(base, '/events'), {
                    credentials: 'same-origin', signal: controller.signal,
                    headers: { ...getRequestHeaders(), 'X-Neconyan-Account': account, Accept: 'text/event-stream' },
                }), controller.signal);
                checkAccount(account);
                if (!response.ok || !response.headers?.get('content-type')?.includes('text/event-stream') || !response.body?.getReader) {
                    void response.body?.cancel?.().catch(() => {});
                    return;
                }
                stream.connected = true;
                reader = response.body.getReader();
                const decoder = new TextDecoder();
                let buffer = '';
                while (!controller.signal.aborted) {
                    const { value, done } = await withAbortSignal(reader.read(), controller.signal);
                    if (done) break;
                    noteActivity();
                    checkAccount(account);
                    buffer += decoder.decode(value, { stream: true });
                    let boundary;
                    while ((boundary = buffer.indexOf('\n\n')) >= 0) {
                        const frame = buffer.slice(0, boundary);
                        buffer = buffer.slice(boundary + 2);
                        if (frame.startsWith('data:')) notify(JSON.parse(frame.slice(5)));
                    }
                    if (buffer.length > 4096) throw new Error('Invalid job change stream.');
                }
            } catch { /* Polling reads back saved state after a disconnect or unsupported stream. */ } finally {
                clearTimeout(watchdog);
                const shouldRefresh = stream.connected && stream.listeners.size > 0;
                stream.connected = false;
                // A stream that worked and then dropped is replaced by the next
                // subscriber; one that never opened stays, so polling carries on alone.
                if (shouldRefresh) {
                    stream.droppedAt = Date.now();
                    if (changeStreams.get(key) === stream) changeStreams.delete(key);
                }
                controller.abort();
                if (reader) {
                    void reader.cancel().catch(() => {});
                    reader.releaseLock();
                }
                if (shouldRefresh) notify();
            }
        })();
    }
    stream.listeners.add(listener);
    return {
        connected: () => stream.connected,
        droppedAt: () => stream.droppedAt,
        stop: () => {
            stream.listeners.delete(listener);
            if (!stream.listeners.size) {
                stream.controller.abort();
                if (changeStreams.get(key) === stream) changeStreams.delete(key);
            }
        },
    };
}

function endpoint(base, suffix) {
    return `${base}/api/jobs${suffix}`;
}

async function requestJson(url, options = {}) {
    const { headers: extra, account = getCurrentUserHandle(), ...rest } = options;
    checkAccount(account);
    const headers = { ...getRequestHeaders(), ...(extra ?? {}), 'X-Neconyan-Account': account };
    const response = await fetch(url, { credentials: 'same-origin', headers, ...rest });
    const text = await response.text();
    checkAccount(account);
    let body = null;
    try { body = text ? JSON.parse(text) : null; } catch { body = null; }
    if (!response.ok) {
        const error = new Error(body?.error ?? `Job request failed with ${response.status}.`);
        error.status = response.status;
        error.body = body;
        throw error;
    }
    return body;
}

function checkAccount(account) {
    if (account !== getCurrentUserHandle()) throw new Error('account_changed');
}

export async function submitJob({ type, intent, submissionKey, target = null, label = null, mutating = true, automatic = false, base = '', account = getCurrentUserHandle() }) {
    if (!type || intent === undefined || !submissionKey) throw new Error('A job needs a type, an intent and a submission key.');
    return requestJson(endpoint(base, '/submit'), {
        method: 'POST',
        account,
        body: JSON.stringify({ type, intent, submissionKey, target, label, mutating, automatic }),
    });
}

export async function listJobs({ base = '', includeDismissed = false, account = getCurrentUserHandle(), signal } = {}) {
    const body = await requestJson(endpoint(base, `/list?includeDismissed=${includeDismissed}`), { account, signal });
    return body?.jobs ?? [];
}

export async function getJob(id, { base = '', account = getCurrentUserHandle() } = {}) {
    return requestJson(endpoint(base, `/${encodeURIComponent(id)}`), { account });
}

export async function cancelJob(id, { base = '', reason = null, account = getCurrentUserHandle() } = {}) {
    return requestJson(endpoint(base, `/${encodeURIComponent(id)}/cancel`), { account, method: 'POST', body: JSON.stringify({ reason }) });
}

export async function stopJobCompanion(id, agentId, { base = '', account = getCurrentUserHandle() } = {}) {
    return requestJson(endpoint(base, `/${encodeURIComponent(id)}/companions/stop`), { account, method: 'POST', body: JSON.stringify({ agentId }) });
}

export async function dismissJob(id, { base = '', account = getCurrentUserHandle() } = {}) {
    return requestJson(endpoint(base, `/${encodeURIComponent(id)}/dismiss`), { account, method: 'POST', body: JSON.stringify({}) });
}

export async function clearJobHistory({ base = '', account = getCurrentUserHandle() } = {}) {
    return requestJson(endpoint(base, '/clear-history'), { account, method: 'POST', body: '{}' });
}

export async function retryJob(id, { base = '', account = getCurrentUserHandle() } = {}) {
    return requestJson(endpoint(base, `/${encodeURIComponent(id)}/retry`), { account, method: 'POST', body: '{}' });
}

export function getJobApproval(id, approvalId, { base = '', account = getCurrentUserHandle() } = {}) {
    return requestJson(endpoint(base, `/${encodeURIComponent(id)}/approval/${encodeURIComponent(approvalId)}`), { account });
}

export function decideJobApproval(id, approval, { base = '', account = getCurrentUserHandle() } = {}) {
    return requestJson(endpoint(base, `/${encodeURIComponent(id)}/approval/${encodeURIComponent(approval.id)}`), {
        account, method: 'POST', body: JSON.stringify({ proposalHash: approval.proposalHash, decision: approval.decision }),
    });
}

export const TERMINAL = new Set(['completed', 'cancelled', 'failed', 'interrupted', 'conflict']);

/**
 * Observe a job until it reaches a terminal state. onUpdate receives the
 * authoritative job snapshot on every change; onSnapshot receives it on every
 * successful poll, because individual native effects do not necessarily change
 * the root job. Stop observing with the returned function; that is not
 * cancellation.
 */
export function observeJob(id, { onUpdate, onSnapshot, onDone, onStop, base = '', account = getCurrentUserHandle(), intervalMs = DEFAULT_INTERVAL_MS, signal } = {}) {
    let stopped = false;
    let timer = null;
    let delay = intervalMs;
    let previous = null;
    let changes = null;
    let reading = false;
    let dirty = false;
    const diagnosticHandle = {};
    let readFailed = false;
    const diagnostic = value => { try { globalThis.NeconyanCrashDiagnostics?.observeJobActivity?.(id, diagnosticHandle, value); } catch { /* Optional observation. */ } };

    // stop(reason) tells the caller why polling ended; 'missing' means the job
    // record was pruned before a terminal snapshot could be read back.
    const stop = (reason = 'stopped') => {
        if (stopped) return;
        stopped = true;
        diagnostic(null);
        if (timer) clearTimeout(timer);
        changes?.stop();
        signal?.removeEventListener('abort', onAbort);
        globalThis.document?.removeEventListener('visibilitychange', wake);
        globalThis.window?.removeEventListener('pageshow', wake);
        globalThis.window?.removeEventListener('online', wake);
        onStop?.(reason);
    };

    const onAbort = () => stop('aborted');

    const schedule = () => {
        if (!stopped && !signal?.aborted) {
            if (dirty) void tickOnce();
            else timer = setTimeout(tickOnce, delay);
        }
    };
    const changed = value => {
        if (value?.diagnostics) {
            const root = previous?.intent?.request?.workflowCandidate?.parentJobId || previous?.parentId || id;
            if (value.diagnostics.id === root) {
                try { checkAccount(account); diagnostic(value.diagnostics.activity); } catch { stop('account_changed'); }
            }
            return;
        }
        dirty = true;
        if (stopped || reading) return;
        if (timer) clearTimeout(timer);
        schedule();
    };
    const wake = () => { if (globalThis.document?.visibilityState !== 'hidden') changed(); };
    // Neconyan: a caller's handler that throws is the caller's bug, not a lost server. It is logged
    // under the handler's name and never counts as a failed read or a server recovery.
    const runHandler = async (name, handler, job, again = true) => {
        try {
            await handler?.(job);
            return true;
        } catch (error) {
            console.warn(`Job ${id}: ${name} failed${again ? ' and runs again after the next read' : ''}.`, error);
            return false;
        }
    };

    const tickOnce = async () => {
        if (stopped || signal?.aborted) return;
        if (reading) { dirty = true; return; }
        reading = true;
        dirty = false;
        try {
            const body = await getJob(id, { base, account });
            if (stopped || signal?.aborted) return;
            if (readFailed) { readFailed = false; try { globalThis.NeconyanCrashDiagnostics?.serverRecovered?.(); } catch { /* Optional diagnostics. */ } }
            const job = body?.job ?? null;
            if (job) {
                let handlerFailed = false;
                diagnostic(body?.diagnostics || null);
                noticeReasoningStepDowns(job.reasoningStepDowns);
                if (JSON.stringify(job) !== JSON.stringify(previous)) {
                    // Remembered only once applied, so a failed update is offered again.
                    handlerFailed = !await runHandler('onUpdate', onUpdate, job);
                    if (!handlerFailed) previous = job;
                }
                checkAccount(account);
                if (stopped || signal?.aborted) return;
                if (!handlerFailed) handlerFailed = !await runHandler('onSnapshot', onSnapshot, job);
                checkAccount(account);
                if (stopped || signal?.aborted) return;
                if (handlerFailed) {
                    // A failing handler backs off like a failed read, so it is not run in a tight loop.
                    delay = Math.min(MAX_INTERVAL_MS, Math.round(delay * 1.5));
                    return;
                }
                // A terminal job stops the job poll, but a failed readback must
                // still be retried, so only stop once the snapshot succeeded.
                if (TERMINAL.has(job.state)) { stop('done'); await runHandler('onDone', onDone, job, false); return; }
                // Reopen a dropped stream on a later poll, at most once per interval.
                if (changes?.droppedAt() && Date.now() - changes.droppedAt() >= intervalMs) {
                    changes.stop();
                    changes = null;
                }
                changes ??= subscribeJobChanges(base, account, changed);
            }
            delay = changes?.connected() ? MAX_INTERVAL_MS : intervalMs;
        } catch (error) {
            readFailed = true;
            if (error.message === 'account_changed') { stop('account_changed'); return; }
            // A job record that no longer exists can never complete, so retrying
            // it forever only leaks an observer and blocks callers that wait on it.
            if (error.status === 404) { stop('missing'); return; }
            delay = Math.min(MAX_INTERVAL_MS, Math.round(delay * 1.5));
        } finally {
            reading = false;
            schedule();
        }
    };

    if (signal?.aborted) return stop;
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    globalThis.document?.addEventListener('visibilitychange', wake);
    globalThis.window?.addEventListener('pageshow', wake);
    globalThis.window?.addEventListener('online', wake);
    void tickOnce();
    return stop;
}

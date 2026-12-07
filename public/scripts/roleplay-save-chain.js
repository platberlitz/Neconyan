import { chatPatchBaseFor, composeFullBody, composePatchBody, markChatPatchUnsupported, planChatPatch, refuseChatPatchBase, rememberChatPatchBase, savedMessageFingerprints, savedMessagesOf } from './chat-patch-save.js';
import { isNativeAppBackgrounded, onNativeAppLifecycle } from './native-app-lifecycle.js';

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const HASH = /^[a-f0-9]{64}$/;
const records = new WeakMap();
let binding;

const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const sameAccount = (a, b) => a?.accountId === b?.accountId && a?.dataEpoch === b?.dataEpoch;
const failure = (code, message) => Object.assign(new Error(message), { code });
const changedAccount = () => failure('ROLEPLAY_ACCOUNT_CHANGED', 'The account changed. Reload before saving.');
const missingRead = () => failure('ROLEPLAY_READ_REQUIRED', 'Reload the chat before saving; its saved version is unavailable.');
// reason says why: 'unreachable' (no reply from Neconyan's server), 'server' (it replied with an error), 'verifying' (an earlier save is unconfirmed)
// or 'changed' (the saved copy changed elsewhere while a save was unconfirmed, so this chain stays stopped).
const uncertainSave = (reason = 'verifying') => Object.assign(failure('ROLEPLAY_SAVE_UNCERTAIN', 'The save could not be confirmed. Keep a copy of your edits before reloading.'), { reason });
// Waits between resends of one unconfirmed save, long enough to ride out a server restart or a dropped connection.
const DEFAULT_RETRY_DELAYS = Object.freeze([250, 500, 1000, 2000, 3000, 5000]);
// Generous per-attempt timeout so multi-megabyte chat saves and disk flushes are never cut short,
// while a socket wedged by a mobile OS freeze still settles and retries instead of blocking forever.
const DEFAULT_ATTEMPT_TIMEOUT_MS = 45000;
const MAX_BACKGROUND_RETRY_ATTEMPTS = 64;
let retryDelays = DEFAULT_RETRY_DELAYS;
let attemptTimeoutMs = DEFAULT_ATTEMPT_TIMEOUT_MS;
const foregroundWaiters = new Set();

function wakeForegroundWaiters() {
    for (const wake of [...foregroundWaiters]) wake();
}

function onNativeAppResume(callback) {
    return onNativeAppLifecycle(({ state }) => {
        if (state === 'resumed') callback();
    });
}

function createAttemptAbortError(reason) {
    const error = new Error(reason === 'resume'
        ? 'Chat save request was interrupted while the app was in the background.'
        : reason === 'binding'
            ? 'Chat save request was interrupted because the account changed.'
            : 'Chat save request timed out before the server replied.');
    error.name = 'AbortError';
    error.code = 'ROLEPLAY_SAVE_ABORTED';
    error.reason = reason;
    error.roleplayAbortReason = reason;
    return error;
}

async function runAttemptWithSignal(task, { timeoutMs = attemptTimeoutMs, onBackground = null } = {}) {
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    let sawBackground = isNativeAppBackgrounded();
    if (sawBackground) onBackground?.();
    let abortError = null;
    let settled = false;
    let timer = null;
    let rejectAbort = null;

    const triggerAbort = reason => {
        if (settled || abortError) return;
        abortError = createAttemptAbortError(reason);
        try {
            controller?.abort(abortError);
        } catch {
            // Ignore AbortController implementations without reason support.
        }
        rejectAbort?.(abortError);
    };

    const onBindingReset = () => triggerAbort('binding');
    foregroundWaiters.add(onBindingReset);

    const stopLifecycle = onNativeAppLifecycle(({ state }) => {
        if (state === 'stopped') {
            sawBackground = true;
            onBackground?.();
            if (timer !== null) {
                clearTimeout(timer);
                timer = null;
            }
            return;
        }
        if (state === 'resumed' && sawBackground) {
            // A fetch opened before the app was frozen can stay hung on a dead loopback socket after resume.
            // Retrying with the same operationKey is idempotent on the server.
            triggerAbort('resume');
        }
    });

    if (Number.isFinite(timeoutMs) && timeoutMs > 0 && !sawBackground) {
        timer = setTimeout(() => triggerAbort('timeout'), timeoutMs);
    }

    const abortPromise = new Promise((_, reject) => {
        rejectAbort = reject;
    });
    abortPromise.catch(() => {});

    try {
        const taskPromise = Promise.resolve().then(() => task(controller?.signal));
        taskPromise.catch(() => {});
        return await Promise.race([
            taskPromise,
            abortPromise,
        ]);
    } catch (error) {
        const failureError = abortError || error;
        const wrapped = failureError instanceof Error ? failureError : new Error(String(failureError));
        wrapped.sawBackground = sawBackground;
        throw wrapped;
    } finally {
        settled = true;
        if (timer !== null) {
            clearTimeout(timer);
            timer = null;
        }
        stopLifecycle();
        foregroundWaiters.delete(onBindingReset);
    }
}

function waitUntilForeground() {
    if (!isNativeAppBackgrounded()) return Promise.resolve();
    return new Promise(resolve => {
        let settled = false;
        const finish = () => {
            if (settled) return;
            settled = true;
            stop();
            foregroundWaiters.delete(finish);
            resolve();
        };
        const stop = onNativeAppResume(finish);
        foregroundWaiters.add(finish);
        if (!isNativeAppBackgrounded()) finish();
    });
}

function wait(delay) {
    return new Promise(resolve => {
        let settled = false;
        const finish = () => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            stop();
            foregroundWaiters.delete(finish);
            resolve();
        };
        const stop = onNativeAppResume(finish);
        foregroundWaiters.add(finish);
        const timer = setTimeout(finish, delay);
    });
}

function validAccount(value) {
    return object(value) && typeof value.accountId === 'string' && UUID.test(value.accountId)
        && Number.isSafeInteger(value.dataEpoch) && value.dataEpoch > 0;
}

function locatorKey(locator) {
    if (object(locator) && locator.kind === 'group' && typeof locator.groupId === 'string' && locator.groupId) {
        return JSON.stringify(['group', locator.groupId]);
    }
    if (!object(locator) || typeof locator.group !== 'boolean' || typeof locator.chat !== 'string' || !locator.chat
        || locator.chat.length > 256 || (!locator.group && (typeof locator.avatar !== 'string' || !locator.avatar))) throw missingRead();
    return JSON.stringify([locator.group, locator.group ? '' : locator.avatar, locator.chat]);
}

function readEvidence(value, account) {
    if (!object(value) || !validAccount(value.account) || !sameAccount(value.account, account)
        || Object.hasOwn(value, 'source') === Object.hasOwn(value, 'vacancy')) throw missingRead();
    if (Object.hasOwn(value, 'source')) {
        const source = value.source;
        if (!object(source) || typeof source.instanceId !== 'string' || !UUID.test(source.instanceId)
            || !Number.isSafeInteger(source.revision) || source.revision < 1 || typeof source.rawHash !== 'string' || !HASH.test(source.rawHash)) throw missingRead();
        return { account: { ...account }, source: { instanceId: source.instanceId, revision: source.revision, rawHash: source.rawHash } };
    }
    if (!Number.isSafeInteger(value.vacancy) || value.vacancy < 0) throw missingRead();
    return { account: { ...account }, vacancy: value.vacancy };
}

/** Bind once per profile. A changed incarnation of the same profile requires a page reload. */
export function bindRoleplayAccount(owner, account) {
    if (typeof owner !== 'string' || !owner) throw changedAccount();
    if (binding?.stamp.owner === owner) {
        if (!sameAccount(binding.stamp.account, account)) {
            binding.available = false;
            wakeForegroundWaiters();
        }
        return binding.available;
    }
    const valid = validAccount(account);
    binding = { stamp: Object.freeze({ owner, account: Object.freeze(valid ? { ...account } : {}) }), available: valid, chains: new Map() };
    wakeForegroundWaiters();
    // Neconyan Stage 9: a bound account is what makes saved Roleplay work readable,
    // so discovery of accepted workflows and receipts may start now.
    if (valid) globalThis.dispatchEvent?.(new CustomEvent('sb:roleplay-account-bound', { detail: { owner } }));
    return valid;
}

export function roleplayAccountStamp() {
    if (!binding?.available) throw changedAccount();
    return binding.stamp;
}

function assertCurrent(record) {
    if (!binding?.available || record.binding !== binding) throw changedAccount();
}

/** Parse only evidence for the exact requested file and the account captured before the read. */
export function parseRoleplayRead(response, locator, stamp = roleplayAccountStamp()) {
    if (stamp !== roleplayAccountStamp()) throw changedAccount();
    let value;
    try { value = JSON.parse(response.headers.get('X-Neconyan-Roleplay')); } catch { throw missingRead(); }
    if (!response.ok || locatorKey(value?.locator) !== locatorKey(locator)) throw missingRead();
    return readEvidence(value, stamp.account);
}

function chainFor(locator) {
    roleplayAccountStamp();
    const key = locatorKey(locator);
    if (!binding.chains.has(key)) binding.chains.set(key, { head: null, tail: null, editorTail: null, lineage: null, blocked: false, unsettled: [], recovering: null, recoveryFailure: null });
    return binding.chains.get(key);
}

/** False means the caller must not apply this late read to its editable chat either. */
export function rememberRoleplayRead(locator, evidence, { resetBlocked = false } = {}) {
    const entry = chainFor(locator);
    const checked = readEvidence(evidence, binding.stamp.account);
    if ((entry.tail && !entry.tail.complete) || entry.recovering) return false;
    if (entry.blocked) {
        if (!resetBlocked) return false;
        // A deliberate fresh open replaces the view with the server's copy; drop stale unconfirmed payloads so they cannot replay later.
        for (const record of entry.unsettled) {
            if (record.status === 'unknown') {
                record.status = 'refused';
                record.source = checked;
            }
            record.attempt = record.attemptKind = record.attemptSaved = record.attemptWhole = record.conflict = null;
        }
        entry.unsettled = [];
        entry.blocked = false;
        entry.recoveryFailure = null;
    }
    entry.head = checked;
    entry.editorTail = null;
    entry.lineage = {};
    return true;
}

/** Return the identity already applied to this editor; never read or enrol a file. */
export function getRoleplaySourceId(locator) {
    if (!binding?.available) return null;
    const entry = binding.chains.get(locatorKey(locator));
    return entry && !entry.blocked ? entry.head?.source?.instanceId || null : null;
}

/** Read-only receipt for guarded work on the chat already loaded by the editor. */
export function confirmedRoleplayChat(locator) {
    if (!binding?.available) return null;
    const entry = binding.chains.get(locatorKey(locator));
    if (!entry?.head?.source || entry.blocked || entry.recovering || (entry.tail && !entry.tail.complete)) return null;
    return { ...entry.head.source };
}

/** Existing solo/group queues schedule these tokens; they are not a second task queue. */
export function beginRoleplaySave(locator, { operationKey, owner = roleplayAccountStamp().owner, create = false, evidence = null, after = null } = {}) {
    const stamp = roleplayAccountStamp();
    if (owner !== stamp.owner) throw changedAccount();
    if (typeof operationKey !== 'string' || !operationKey || operationKey.length > 256) throw missingRead();
    const entry = chainFor(locator);
    const token = Object.freeze({ owner, locator: Object.freeze({ ...locator }) });
    let resolve;
    const explicit = evidence ? readEvidence(evidence, stamp.account) : null;
    const authorityPredecessor = after && records.get(after);
    if (after && (locator.kind !== 'group' || create || explicit || !authorityPredecessor
        || authorityPredecessor.binding !== binding || authorityPredecessor.entry !== entry)) throw missingRead();
    const background = Boolean(explicit || authorityPredecessor);
    const record = { binding, entry, key: operationKey, locator: token.locator, create,
        explicit, initial: entry.head, predecessor: entry.tail?.complete ? null : entry.tail,
        editorPredecessor: background ? null : entry.editorTail, authorityPredecessor, background, lineage: entry.lineage,
        source: null, result: null, conflict: null,
        attempt: null, forced: false, status: 'ready', complete: false,
        done: new Promise(settle => { resolve = settle; }), resolve: null };
    record.resolve = resolve;
    records.set(token, record);
    entry.tail = record;
    if (!background && !create && entry.lineage) entry.editorTail = record;
    return token;
}

async function sourceFor(record) {
    if (record.predecessor) {
        const previous = await record.predecessor.done;
        if (previous.status === 'unknown') throw uncertainSave();
    }
    if (record.explicit) return record.explicit;
    if (record.authorityPredecessor) {
        const previous = await record.authorityPredecessor.done;
        if (previous.status === 'unknown') throw uncertainSave();
        if (previous.status !== 'ok') throw missingRead();
        return previous.source;
    }
    if (record.editorPredecessor) {
        const previous = await record.editorPredecessor.done;
        if (previous.status === 'unknown') throw uncertainSave();
        return previous.source;
    }
    if (record.initial) return record.initial;
    if (!record.background && !record.create && record.lineage === record.entry.lineage && record.entry.head) {
        return record.entry.head;
    }
    return null;
}

function acceptResult(record, data) {
    const result = data?.roleplay;
    const isGroup = record.locator.kind === 'group';
    if (data?.ok !== true || (!isGroup && typeof data.integrity !== 'string') || result?.operationKey !== record.key
        || typeof result.changed !== 'boolean') throw uncertainSave();
    const evidence = readEvidence(result, record.binding.stamp.account);
    if (!evidence.source) throw uncertainSave();
    const before = record.source.source;
    const rawChanged = isGroup ? result.rawChanged : result.changed;
    if (typeof rawChanged !== 'boolean' || (isGroup && result.changed && !rawChanged)) throw uncertainSave();
    if (before ? evidence.source.instanceId !== before.instanceId || evidence.source.revision !== before.revision + Number(result.changed)
        || (rawChanged ? evidence.source.rawHash === before.rawHash : evidence.source.rawHash !== before.rawHash)
        : !result.changed || evidence.source.revision !== 1) throw uncertainSave();
    record.source = evidence;
    record.status = 'ok';
}

function refuse(record, status, data) {
    record.status = 'refused';
    record.conflict = null;
    if (data?.error === 'integrity' && data.roleplay) {
        try { record.conflict = readEvidence(data.roleplay, record.binding.stamp.account); } catch { /* No valid overwrite authority was supplied. */ }
    }
    record.result = { ok: false, status, data };
    return record.result;
}

/**
 * Chooses how this save travels. A chat serialised message by message (`snapshotChatMessages`) that still
 * matches what the server confirmed for this exact file version travels as a patch; everything else is a whole save.
 * Returns the whole-save body too, so a refused patch can be sent as it always was.
 */
function composeAttempt(record, payload) {
    const roleplay = { ...record.source, operationKey: record.key };
    const saved = payload.chat ? savedMessagesOf(payload.chat) : null;
    if (!saved) {
        return { body: JSON.stringify({ ...payload, ...(record.forced ? { force: true } : {}), roleplay }), kind: 'save', saved: null };
    }
    const { chat, ...rest } = payload;
    const whole = () => composeFullBody({ ...rest, ...(record.forced ? { force: true } : {}), roleplay }, chat[0], saved);
    // The server rewrites the messages of a save that hides some, so what it holds is no longer what was sent.
    const holds = payload.mewmoryHidePolicy ? null : saved;
    // Hiding messages, and overwriting after a conflict, are whole saves.
    const base = !record.forced && !payload.force && !payload.mewmoryHidePolicy && record.source.source && !record.create ? chatPatchBaseFor(record.source.source) : null;
    const plan = base ? planChatPatch(saved, base) : null;
    if (!plan) return { body: whole(), kind: 'save', saved: holds };
    return { body: composePatchBody({ ...rest, roleplay }, chat[0], saved, plan, base.count), kind: 'patch', saved: holds, whole };
}

function patchRefused(response, data) {
    return response.status === 404 || response.status === 405 || (response.status === 409 && data?.error === 'patch_base_mismatch');
}

function definitiveRefusal(response, data) {
    if (response.status >= 400 && response.status < 500 && ![408, 429].includes(response.status)) {
        return true;
    }
    return response.status === 507 && object(data) && data.error === 'roleplay_store_full';
}

/** Why one attempt went unconfirmed. A proxy's 502/503/504 page carries no JSON error, so Neconyan's server never answered. */
function unconfirmedReason(response, data, error) {
    if (error?.code === 'ROLEPLAY_SAVE_UNCERTAIN') return 'verifying';
    if (!response) return 'unreachable';
    if ([502, 503, 504].includes(response.status) && !(object(data) && typeof data.error === 'string')) return 'unreachable';
    return 'server';
}

/** Sets the waits between resends of one save, for tests. Returns the previous waits. */
export function setRoleplaySaveRetryDelays(delays = DEFAULT_RETRY_DELAYS) {
    if (!Array.isArray(delays) || delays.some(delay => !Number.isFinite(delay) || delay < 0)) throw new TypeError('Retry delays must be non-negative numbers.');
    const previous = retryDelays;
    retryDelays = Object.freeze([...delays]);
    return previous;
}

/** Sets the per-attempt request timeout, for tests. Returns the previous timeout in milliseconds. */
export function setRoleplaySaveAttemptTimeoutMs(ms = DEFAULT_ATTEMPT_TIMEOUT_MS) {
    if (!Number.isFinite(ms) || ms <= 0) throw new TypeError('Attempt timeout must be a positive number.');
    const previous = attemptTimeoutMs;
    attemptTimeoutMs = Number(ms);
    return previous;
}

/**
 * Sends the record's one serialised attempt, then resends exactly the same body and key after each wait.
 * True means acknowledged, an object is a definitive refusal, and null means the outcome is still unknown.
 */
async function deliver(record, send, delays) {
    let foregroundAttempt = 0;
    let backgroundAttempts = 0;
    while (foregroundAttempt <= delays.length) {
        if (isNativeAppBackgrounded() && backgroundAttempts < MAX_BACKGROUND_RETRY_ATTEMPTS) {
            await waitUntilForeground();
        }
        assertCurrent(record);
        const startedInBackground = isNativeAppBackgrounded();
        let sawBackground = startedInBackground;
        let response = null;
        let data;
        try {
            const outcome = await runAttemptWithSignal(async signal => {
                const reply = await send(record.attempt, record.binding.stamp, record.attemptKind, signal);
                if (record.attemptKind === 'patch' && (reply.status === 404 || reply.status === 405)) {
                    return { response: reply, data: undefined, patchUnsupported: true };
                }
                let parsed;
                if (reply.ok) {
                    parsed = await reply.json();
                } else {
                    try {
                        parsed = await reply.json();
                    } catch (parseError) {
                        if (signal?.aborted) throw parseError;
                        parsed = null;
                    }
                }
                return { response: reply, data: parsed, patchUnsupported: false };
            }, { onBackground: () => { sawBackground = true; } });
            response = outcome.response;
            data = outcome.data;
            assertCurrent(record);
            if (outcome.patchUnsupported) {
                // An older server has no patch route. Nothing was written: send the whole chat, as before.
                markChatPatchUnsupported();
                record.attempt = record.attemptWhole();
                record.attemptKind = 'save';
                record.attemptWhole = null;
                foregroundAttempt = 0;
                continue;
            }
            if (data?.error === 'account_changed' || data?.code === 'ROLEPLAY_ACCOUNT_CHANGED') {
                binding.available = false;
                throw changedAccount();
            }
            if (record.attemptKind === 'patch' && patchRefused(response, data)) {
                // The server compared its own file with this patch's base and nothing was written.
                refuseChatPatchBase(record.source.source);
                record.attempt = record.attemptWhole();
                record.attemptKind = 'save';
                record.attemptWhole = null;
                foregroundAttempt = 0;
                continue;
            }
            if (response.ok) {
                acceptResult(record, data);
                // The file now holds exactly these messages unless the server judged the save a no-op and kept its own bytes.
                if (record.attemptSaved && record.source.source && data.roleplay?.changed === true) {
                    rememberChatPatchBase(record.source.source, savedMessageFingerprints(record.attemptSaved));
                }
                record.attemptSaved = record.attemptWhole = null;
                record.result = { ok: true, status: response.status, data };
                return true;
            }
            if (definitiveRefusal(response, data)) return { status: response.status, data };
            record.failure = unconfirmedReason(response, data);
        } catch (error) {
            if (error?.code === 'ROLEPLAY_ACCOUNT_CHANGED' || error?.roleplayAbortReason === 'binding') {
                throw error?.code === 'ROLEPLAY_ACCOUNT_CHANGED' ? error : changedAccount();
            }
            record.failure = unconfirmedReason(response, data, error);
            if (error?.roleplayAbortReason === 'resume' && backgroundAttempts < MAX_BACKGROUND_RETRY_ATTEMPTS) {
                backgroundAttempts++;
                continue;
            }
        }
        // While the native Android/iOS app is off screen, WebView or the local server may be frozen;
        // wait for the app to resume instead of exhausting the foreground retry budget.
        if ((startedInBackground || sawBackground || isNativeAppBackgrounded()) && backgroundAttempts < MAX_BACKGROUND_RETRY_ATTEMPTS) {
            backgroundAttempts++;
            if (isNativeAppBackgrounded()) {
                await waitUntilForeground();
            } else if (delays.length > 0) {
                await wait(delays[Math.min(foregroundAttempt, delays.length - 1)]);
            }
            continue;
        }
        if (foregroundAttempt < delays.length) await wait(delays[foregroundAttempt]);
        foregroundAttempt++;
    }
    return null;
}

function sameEvidence(a, b) {
    if (!a || !b) return false;
    if (a.source || b.source) {
        return Boolean(a.source && b.source) && a.source.instanceId === b.source.instanceId
            && a.source.revision === b.source.revision && a.source.rawHash === b.source.rawHash;
    }
    return a.vacancy === b.vacancy;
}

/** Reads a chat head/vacancy while respecting app background pause/resume and abort signals. */
async function loadRoleplayVacancyRead(record, loadVacancy) {
    let backgroundAttempts = 0;
    while (true) {
        if (isNativeAppBackgrounded() && backgroundAttempts < MAX_BACKGROUND_RETRY_ATTEMPTS) {
            await waitUntilForeground();
        }
        assertCurrent(record);
        const startedInBackground = isNativeAppBackgrounded();
        let sawBackground = false;
        try {
            const response = await runAttemptWithSignal(
                signal => loadVacancy(record.locator, record.binding.stamp, signal),
                { onBackground: () => { sawBackground = true; } },
            );
            assertCurrent(record);
            return response;
        } catch (error) {
            if (error?.roleplayAbortReason === 'binding') throw changedAccount();
            if ((startedInBackground || sawBackground || isNativeAppBackgrounded() || error?.roleplayAbortReason === 'resume')
                && backgroundAttempts < MAX_BACKGROUND_RETRY_ATTEMPTS) {
                backgroundAttempts++;
                if (isNativeAppBackgrounded()) await waitUntilForeground();
                continue;
            }
            throw error;
        }
    }
}

/** True only when the server still holds exactly the version this chain last knew. */
async function serverStillHolds(record, expected, loadVacancy) {
    if (!expected || typeof loadVacancy !== 'function') return false;
    const response = await loadRoleplayVacancyRead(record, loadVacancy);
    return sameEvidence(parseRoleplayRead(response, record.locator, record.binding.stamp), expected);
}

function settleRecovered(record, status, source) {
    record.status = status;
    record.source = source;
    record.attempt = record.attemptKind = record.attemptSaved = record.attemptWhole = record.conflict = null;
    if (!record.background && !record.create && record.lineage === record.entry.lineage && source) {
        record.entry.head = source;
    } else if (record.create && status === 'ok' && !record.entry.head && source) {
        record.entry.head = source;
    }
}

/**
 * A blocked chain unblocks only on proof: the server acknowledges the unconfirmed save's own key,
 * or it refuses that key and still holds exactly the version the save was based on. Anything else stays blocked,
 * so a later save never lands on a version this editor has not seen.
 */
async function recoverChain(caller, send, loadVacancy) {
    const entry = caller.entry;
    const unsettled = entry.unsettled;
    const pending = unsettled.filter(record => record.attempt);
    let verified = null;
    if (!pending.length) {
        if (!await serverStillHolds(caller, entry.head, loadVacancy)) {
            // The read worked (a failed one throws), so the saved copy moved on without this chain.
            if (entry.head && typeof loadVacancy === 'function') entry.recoveryFailure = 'changed';
            return false;
        }
        verified = entry.head;
    }
    for (const record of pending) {
        const outcome = await deliver(record, send, []);
        if (outcome === true) {
            settleRecovered(record, 'ok', record.source);
        } else if (outcome && await serverStillHolds(record, record.source, loadVacancy)) {
            settleRecovered(record, 'refused', record.source);
        } else {
            if (!outcome) entry.recoveryFailure = record.failure ?? null;
            else if (record.source && typeof loadVacancy === 'function') entry.recoveryFailure = 'changed';
            return false;
        }
        verified = record.source;
    }
    for (const record of unsettled) {
        if (record.status !== 'unknown') continue;
        record.status = 'refused';
        record.source = verified;
    }
    entry.unsettled = [];
    entry.blocked = false;
    return true;
}

async function recoverRoleplayChain(record, send, loadVacancy) {
    const entry = record.entry;
    if (!entry.recovering) {
        entry.recoveryFailure = null;
        entry.recovering = recoverChain(record, send, loadVacancy).catch(error => {
            if (error.code === 'ROLEPLAY_ACCOUNT_CHANGED') throw error;
            // A read that never reached the server fails with a bare network error or timeout/abort, not a chain refusal.
            if (!error.code || error.code === 'ROLEPLAY_SAVE_ABORTED') entry.recoveryFailure = 'unreachable';
            return false;
        }).finally(() => { entry.recovering = null; });
    }
    return entry.recovering;
}

/** Each attempt serialises once. Retry transport may refresh CSRF/compression, never the JSON or key. */
export async function sendRoleplaySave(token, payload, send, loadVacancy) {
    const record = records.get(token);
    if (!record || record.complete) throw uncertainSave();
    assertCurrent(record);
    if (record.status === 'ok') return record.result;
    if (record.entry.blocked && !await recoverRoleplayChain(record, send, loadVacancy)) {
        throw uncertainSave(record.entry.recoveryFailure ?? 'verifying');
    }
    assertCurrent(record);
    if (!record.attempt) {
        try {
            record.source = record.source || await sourceFor(record);
            assertCurrent(record);
            if (!record.source && record.create && typeof loadVacancy === 'function') {
                const response = await loadRoleplayVacancyRead(record, loadVacancy);
                record.source = parseRoleplayRead(response, record.locator, record.binding.stamp);
            }
            if (!record.source) throw missingRead();
            if (record.create && record.source.source && !record.forced) return refuse(record, 400, { error: 'integrity', roleplay: record.source });
            const matchingTarget = record.locator.kind === 'group' ? String(payload.id) === record.locator.groupId
                : record.locator.group ? String(payload.id) === record.locator.chat
                    : payload.file_name === record.locator.chat && payload.avatar_url === record.locator.avatar;
            if (!matchingTarget) throw missingRead();
            const composed = composeAttempt(record, payload);
            record.attempt = composed.body;
            record.attemptKind = composed.kind;
            record.attemptSaved = composed.saved;
            record.attemptWhole = composed.whole ?? null;
        } catch (error) {
            record.status = error.code === 'ROLEPLAY_SAVE_UNCERTAIN' ? 'unknown' : 'refused';
            throw error;
        }
    }
    const outcome = await deliver(record, send, retryDelays);
    if (outcome === true) return record.result;
    if (outcome) return refuse(record, outcome.status, outcome.data);
    record.status = 'unknown';
    throw uncertainSave(record.failure);
}

/** Called only after the existing explicit overwrite confirmation. Successors still await this token. */
export function confirmRoleplayOverwrite(token, operationKey) {
    const record = records.get(token);
    if (!record || record.complete || record.status !== 'refused' || !record.conflict
        || typeof operationKey !== 'string' || !operationKey || operationKey.length > 256 || operationKey === record.key) throw missingRead();
    assertCurrent(record);
    record.key = operationKey;
    record.source = record.conflict;
    record.forced = true;
    record.attempt = record.attemptKind = record.attemptSaved = record.attemptWhole = record.result = record.conflict = null;
    record.status = 'ready';
}

/** Settle only when the caller has finished any overwrite prompt and all attempts. */
export async function finishRoleplaySave(token) {
    const record = records.get(token);
    if (!record || record.complete) return;
    if (record.status === 'ready') {
        try { record.source = await sourceFor(record); record.status = 'refused'; } catch (error) {
            record.status = error.code === 'ROLEPLAY_SAVE_UNCERTAIN' ? 'unknown' : 'refused';
        }
    }
    record.complete = true;
    if (record.status === 'unknown') {
        record.entry.blocked = true;
        record.entry.unsettled.push(record);
    } else if (!record.background && !record.create && record.lineage === record.entry.lineage && record.source) record.entry.head = record.source;
    record.predecessor = record.editorPredecessor = record.authorityPredecessor = record.initial = record.explicit = record.conflict = null;
    if (record.status !== 'unknown') record.attempt = record.attemptSaved = record.attemptWhole = null;
    record.resolve(record);
}

/**
 * Deletes and renames carry one stable key, so a lost response retries the same recorded intent
 * and a completed one replays its receipt instead of acting twice.
 * @param {string} url
 * @param {object} body
 * @param {string} operationKey
 * @param {(body: string, signal?: AbortSignal) => Promise<Response>} send
 */
export async function sendRoleplayLifecycle(url, body, operationKey, send) {
    const expectedBinding = binding;
    const payload = JSON.stringify({ ...body, roleplay: { account: roleplayAccountStamp().account, operationKey } });
    let foregroundAttempt = 0;
    let backgroundAttempts = 0;
    while (foregroundAttempt < 3) {
        if (isNativeAppBackgrounded() && backgroundAttempts < MAX_BACKGROUND_RETRY_ATTEMPTS) {
            await waitUntilForeground();
        }
        if (binding !== expectedBinding || !binding.available) throw changedAccount();
        const startedInBackground = isNativeAppBackgrounded();
        let sawBackground = false;
        try {
            const response = await runAttemptWithSignal(
                signal => send(payload, signal),
                { onBackground: () => { sawBackground = true; } },
            );
            if (binding !== expectedBinding || !binding.available) throw changedAccount();
            if (response.status < 500 || response.status === 507 || (foregroundAttempt === 2 && !startedInBackground && !sawBackground && !isNativeAppBackgrounded())) {
                return response;
            }
        } catch (error) {
            if (error?.code === 'ROLEPLAY_ACCOUNT_CHANGED' || error?.roleplayAbortReason === 'binding') {
                throw error?.code === 'ROLEPLAY_ACCOUNT_CHANGED' ? error : changedAccount();
            }
            if (error?.roleplayAbortReason === 'resume' && backgroundAttempts < MAX_BACKGROUND_RETRY_ATTEMPTS) {
                backgroundAttempts++;
                continue;
            }
            if (foregroundAttempt === 2 && !startedInBackground && !sawBackground && !isNativeAppBackgrounded()) throw error;
        }
        if ((startedInBackground || sawBackground || isNativeAppBackgrounded()) && backgroundAttempts < MAX_BACKGROUND_RETRY_ATTEMPTS) {
            backgroundAttempts++;
            if (isNativeAppBackgrounded()) {
                await waitUntilForeground();
            } else {
                await wait(250 * (foregroundAttempt + 1));
            }
            continue;
        }
        await wait(250 * (foregroundAttempt + 1));
        foregroundAttempt++;
    }
    throw uncertainSave('unreachable');
}

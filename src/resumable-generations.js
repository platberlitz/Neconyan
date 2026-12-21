import { Buffer } from 'node:buffer';
import express from 'express';
import { beginServerWork } from './android-wake.js';
import { isEventStreamContentType, startSseKeepAlive } from './sse-keep-alive.js';

/**
 * Neconyan: generation replies that outlive the client connection.
 *
 * A generation request tagged with the X-Generation-Id header is registered here. Everything the
 * handler writes to the Express response is also kept in memory, and the disconnect handling in
 * util.js / request-cancellation.js stops treating a vanished client as a reason to abort the
 * upstream request. The page can pick the reply back up from any byte offset (POST /resume) or
 * cancel it for real (POST /cancel). Phones that freeze background tabs are why this exists.
 */

export const RESUMABLE_GENERATION_HEADER = 'x-generation-id';
/**
 * Optional base64(JSON) describing which chat and message slot the reply belongs to. Jobs that
 * carry one are listed by POST /list so a page that was killed mid-reply can find and apply it.
 */
export const RESUMABLE_GENERATION_CONTEXT_HEADER = 'x-generation-context';
const GENERATION_ID_PATTERN = /^[A-Za-z0-9_-]{8,128}$/;
const MAX_CONTEXT_BYTES = 8 * 1024;
/** A finished reply waits this long for the page to come back for it. */
const FINISHED_RETENTION_MS = 15 * 60 * 1000;
/** A finished reply that knows which chat it belongs to waits this long instead. */
const CONTEXT_RETENTION_MS = 24 * 60 * 60 * 1000;
/** A reply still running after this long is cancelled, attached client or not. */
const MAX_LIFETIME_MS = 60 * 60 * 1000;
const MAX_GENERATIONS = 200;
/** One profile cannot hold more than this many replies, live or finished. */
const MAX_GENERATIONS_PER_PROFILE = 20;
const MAX_BUFFER_BYTES = 32 * 1024 * 1024;
/** Every buffered reply together stays under this; finished replies hand their bytes back first. */
const MAX_TOTAL_BUFFER_BYTES = 256 * 1024 * 1024;
/** A reply serves at most this many concurrent resume readers, queued or attached. */
const MAX_RESUME_CLIENTS = 8;
/** A resume reader that falls behind by more than this gets dropped instead of buffered into. */
const MAX_RESUME_BACKLOG_BYTES = 8 * 1024 * 1024;
const SWEEP_INTERVAL_MS = 60 * 1000;

/** @type {Map<string, ResumableGeneration>} */
const generations = new Map();
/** @type {ReturnType<typeof setInterval>|null} */
let sweepTimer = null;
/** Every byte currently mirrored into the registry, across all profiles. */
let totalBufferedBytes = 0;
/** Neconyan: a resume waits at most this long for the reply to start answering; the client then asks again. */
const RESUME_HEADER_WAIT_MS = 60 * 1000;
let resumeHeaderWaitMs = RESUME_HEADER_WAIT_MS;

/**
 * @param {unknown} chunk Anything a handler may pass to response.write()
 * @param {unknown} encoding Optional string encoding
 * @returns {Buffer|null}
 */
function toBuffer(chunk, encoding) {
    if (chunk === undefined || chunk === null) {
        return null;
    }
    if (Buffer.isBuffer(chunk)) {
        return chunk;
    }
    if (typeof chunk === 'string') {
        return Buffer.from(chunk, typeof encoding === 'string' ? /** @type {BufferEncoding} */ (encoding) : 'utf8');
    }
    if (ArrayBuffer.isView(chunk)) {
        return Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
    }
    return null;
}

/**
 * @param {() => void | Promise<void>} hook Cancel hook
 */
function runCancelHook(hook) {
    try {
        const result = hook();
        if (result && typeof result.catch === 'function') {
            result.catch(error => console.warn('Error cancelling resumable generation:', error));
        }
    } catch (error) {
        console.warn('Error cancelling resumable generation:', error);
    }
}

/**
 * @typedef {object} ResumableSubscriber
 * @property {(chunk: Buffer) => void} onChunk Called for every byte range, replayed or live
 * @property {() => void} onEnd Called once the reply is complete
 * @property {() => void} [onFail] Called if the reply can no longer be served
 */

export class ResumableGeneration {
    /**
     * @param {string} key Registry key
     */
    constructor(key) {
        this.key = key;
        this.createdAt = Date.now();
        // A reply that outlives its connection still has to finish with the screen off.
        this.endWork = beginServerWork();
        /** @type {number|null} */
        this.finishedAt = null;
        /** @type {number|null} */
        this.statusCode = null;
        this.statusMessage = '';
        /** @type {string|null} */
        this.contentType = null;
        this.cancelled = false;
        this.overflowed = false;
        /** @type {Record<string, unknown>|null} Chat/message slot the reply belongs to, if the client said */
        this.context = null;
        /** Whether the original request's response is still open */
        this.attached = false;
        /** @type {Buffer[]} */
        this.chunks = [];
        this.size = 0;
        /** @type {Set<() => void | Promise<void>>} */
        this.cancelHooks = new Set();
        /** @type {Set<ResumableSubscriber>} */
        this.subscribers = new Set();
        /** @type {{ resolve: () => void }[]} */
        this.headerWaiters = [];
        /** @type {ReturnType<typeof startSseKeepAlive>|null} */
        this.keepAlive = null;
        /** @type {{ response: import('express').Response, write: (comment: string) => void }|null} */
        this.commentTarget = null;
    }

    get done() {
        return this.finishedAt !== null;
    }

    get headersReady() {
        return this.statusCode !== null;
    }

    /**
     * Remembers the status and content type from the first write so a replay can reproduce them.
     * @param {import('express').Response} response Express response being written
     */
    captureHeaders(response) {
        if (this.headersReady) {
            return;
        }
        this.statusCode = Number(response?.statusCode) || 200;
        this.statusMessage = String(response?.statusMessage ?? '');
        const contentType = response?.getHeader?.('content-type');
        this.contentType = contentType ? String(contentType) : null;
        this.releaseHeaderWaiters();
    }

    releaseHeaderWaiters() {
        for (const waiter of this.headerWaiters.splice(0)) {
            waiter.resolve();
        }
    }

    /**
     * Waits for the handler to start answering, with a handle for giving up when the waiting
     * client disappears - otherwise an abandoned pre-header resume would hold its resources
     * until the generation finishes on its own.
     * @returns {{ promise: Promise<void>, cancel: () => void }}
     */
    waitForHeaders() {
        if (this.headersReady || this.done) {
            return { promise: Promise.resolve(), cancel: () => undefined };
        }
        let resolve;
        const promise = new Promise(settle => {
            resolve = settle;
        });
        const waiter = { resolve: () => resolve() };
        this.headerWaiters.push(waiter);
        return {
            promise,
            cancel: () => {
                const index = this.headerWaiters.indexOf(waiter);
                if (index !== -1) {
                    this.headerWaiters.splice(index, 1);
                    resolve();
                }
            },
        };
    }

    /**
     * Gives the buffered reply bytes back to the global budget. Safe to call twice.
     */
    freeBuffers() {
        totalBufferedBytes -= this.size;
        this.chunks = [];
        this.size = 0;
    }

    /**
     * @param {unknown} chunk Response bytes
     * @param {unknown} [encoding] String encoding
     */
    write(chunk, encoding) {
        if (this.done || this.overflowed) {
            return;
        }
        const buffer = toBuffer(chunk, encoding);
        if (!buffer?.length) {
            return;
        }
        if (this.size + buffer.length > MAX_BUFFER_BYTES ||
            (totalBufferedBytes + buffer.length > MAX_TOTAL_BUFFER_BYTES && !fitGlobalByteBudget(buffer.length))) {
            // ponytail: a text reply never gets here; if it does, forget it rather than eat the heap.
            this.overflowed = true;
            this.forceDiscard();
            return;
        }
        this.chunks.push(buffer);
        this.size += buffer.length;
        totalBufferedBytes += buffer.length;
        for (const subscriber of this.subscribers) {
            subscriber.onChunk(buffer);
        }
    }

    /**
     * Keeps a quiet event-stream reply open through proxies for whoever reads it, the original
     * client or a resume reader. The comment is written through the mirrored response, so resume
     * byte offsets still match what each reader received.
     */
    startKeepAlive() {
        if (this.keepAlive || !this.commentTarget || this.done || this.cancelled || this.overflowed) {
            return;
        }
        this.keepAlive = startSseKeepAlive({
            write: this.commentTarget.write,
            isOpen: () => !this.done && !this.cancelled && !this.overflowed,
        });
    }

    /**
     * Starts the keep-alive before the first byte when `response` is this reply's own event stream,
     * so a provider that thinks quietly before answering does not leave a proxy waiting for headers.
     * @param {unknown} response Response the provider stream is written to
     */
    keepEventStreamAlive(response) {
        const target = this.commentTarget?.response;
        if (target && target === response && isEventStreamContentType(target.getHeader('content-type'))) {
            this.startKeepAlive();
        }
    }

    /**
     * @param {unknown} chunk Bytes just written
     * @param {unknown} encoding String encoding
     */
    touchKeepAlive(chunk, encoding) {
        if (this.done || this.cancelled || this.overflowed) {
            return;
        }
        if (!this.keepAlive && isEventStreamContentType(this.contentType)) {
            this.startKeepAlive();
        }
        this.keepAlive?.touch(chunk, typeof encoding === 'string' ? encoding : undefined);
    }

    stopKeepAlive() {
        this.keepAlive?.stop();
        this.keepAlive = null;
    }

    end() {
        if (this.done) {
            return;
        }
        this.finishedAt = Date.now();
        this.stopKeepAlive();
        this.endWork();
        this.cancelHooks.clear();
        this.releaseHeaderWaiters();
        for (const subscriber of this.subscribers) {
            subscriber.onEnd();
        }
        this.subscribers.clear();
    }

    forceDiscard() {
        this.endWork();
        if (generations.get(this.key) === this) {
            generations.delete(this.key);
        }
        if (!this.done) {
            const subscribers = [...this.subscribers];
            this.subscribers.clear();
            for (const subscriber of subscribers) {
                subscriber.onFail?.();
            }
            this.cancel();
            this.end();
        } else {
            this.subscribers.clear();
        }
        this.freeBuffers();
    }

    /**
     * Registers work to run if the generation is cancelled.
     * @param {() => void | Promise<void>} hook Cancel hook
     * @returns {() => void} Unregister
     */
    onCancel(hook) {
        if (typeof hook !== 'function' || this.done) {
            return () => undefined;
        }
        if (this.cancelled) {
            runCancelHook(hook);
            return () => undefined;
        }
        this.cancelHooks.add(hook);
        return () => this.cancelHooks.delete(hook);
    }

    /**
     * Stops the upstream work. Safe to call more than once.
     * @returns {boolean} Whether there was anything left to cancel
     */
    cancel() {
        // Stop can arrive after the last provider byte but before the chat is saved.
        this.context = null;
        if (this.cancelled || this.done) {
            return false;
        }
        this.cancelled = true;
        this.stopKeepAlive();
        // A reply the user stopped on purpose must not come back as a recovered message.
        const hooks = [...this.cancelHooks];
        this.cancelHooks.clear();
        for (const hook of hooks) {
            runCancelHook(hook);
        }
        return true;
    }

    /**
     * Replays everything from a byte offset, then forwards live chunks until the reply ends.
     * @param {number} offset Bytes the subscriber already has
     * @param {ResumableSubscriber} subscriber Sink
     * @returns {(() => void)|null} Unsubscribe, or null when too many readers are attached
     */
    subscribe(offset, subscriber) {
        if (this.subscribers.size >= MAX_RESUME_CLIENTS) {
            return null;
        }
        let skip = Math.max(0, Math.min(offset, this.size));
        for (const chunk of this.chunks) {
            if (skip >= chunk.length) {
                skip -= chunk.length;
                continue;
            }
            subscriber.onChunk(skip > 0 ? chunk.subarray(skip) : chunk);
            skip = 0;
        }
        if (this.done) {
            subscriber.onEnd();
            return () => undefined;
        }
        this.subscribers.add(subscriber);
        return () => this.subscribers.delete(subscriber);
    }
}

/**
 * Tries to absorb upcoming bytes by dropping finished replies, oldest first. Live generations are
 * never touched for the byte budget - losing a cached reply costs a resume, losing a live one
 * costs the model call.
 * @param {number} needed Bytes the caller wants to append
 * @returns {boolean} Whether the budget can take the bytes now
 */
function fitGlobalByteBudget(needed) {
    for (const generation of generations.values()) {
        if (totalBufferedBytes + needed <= MAX_TOTAL_BUFFER_BYTES) {
            return true;
        }
        if (generation.done) {
            generation.forceDiscard();
        }
    }
    return totalBufferedBytes + needed <= MAX_TOTAL_BUFFER_BYTES;
}

/**
 * @param {import('express').Request} request Express request
 * @returns {string} Profile handle the request is authenticated as
 */
function getProfileHandle(request) {
    return request?.user?.profile?.handle ?? '';
}

/**
 * @param {import('express').Request} request Express request
 * @param {string} id Client-chosen generation id
 * @returns {string}
 */
function getGenerationKey(request, id) {
    return `${getProfileHandle(request)}:${id}`;
}

/**
 * Picks the reply that costs least to forget, oldest first within each group: a finished one that
 * no chat is waiting to recover, then one the user already stopped, then a finished one that a chat
 * could still recover.
 * @param {ResumableGeneration[]} candidates Replies in registration order
 * @param {boolean} allowCancelled Whether a stopped reply that is still winding down may be picked
 * @returns {ResumableGeneration|undefined}
 */
function pickDiscardable(candidates, allowCancelled) {
    return candidates.find(generation => generation.done && !generation.context)
        ?? (allowCancelled ? candidates.find(generation => generation.cancelled && !generation.done) : undefined)
        ?? candidates.find(generation => generation.done);
}

/**
 * Makes room for a new registration. An over-cap profile gives up its own oldest finished reply
 * that no chat can recover, then one it has already cancelled, then a recoverable finished one;
 * globally only finished replies are fair game. A reply that is
 * still being written is never discarded to make room - that would cancel a model call, the
 * profile's own or anyone else's - so the new request is served without resume support instead.
 * @param {string} handle Profile handle of the incoming registration
 * @returns {boolean} Whether a new registration fits the caps
 */
function trimRegistry(handle) {
    const prefix = `${handle}:`;
    let owned = [...generations.entries()].filter(([key]) => key.startsWith(prefix));
    while (owned.length >= MAX_GENERATIONS_PER_PROFILE) {
        const victim = pickDiscardable(owned.map(([, generation]) => generation), true);
        if (!victim) {
            return false;
        }
        victim.forceDiscard();
        owned = owned.filter(([, generation]) => generation !== victim);
    }
    while (generations.size >= MAX_GENERATIONS) {
        const victim = pickDiscardable([...generations.values()], false);
        if (!victim) {
            return false;
        }
        victim.forceDiscard();
    }
    return true;
}

/**
 * @param {number} [now] Current time
 */
function sweepGenerations(now = Date.now()) {
    for (const generation of generations.values()) {
        const retention = generation.context ? CONTEXT_RETENTION_MS : FINISHED_RETENTION_MS;
        const expired = generation.done
            ? now - generation.finishedAt > retention
            : now - generation.createdAt > MAX_LIFETIME_MS;
        if (expired) {
            generation.forceDiscard();
        }
    }
    if (generations.size === 0 && sweepTimer) {
        clearInterval(sweepTimer);
        sweepTimer = null;
    }
}

/**
 * @param {string} handle Profile handle
 * @param {string} key Registry key
 * @returns {ResumableGeneration|null} The new generation, or null when the registry is full of
 * live replies and the request has to proceed without resume support
 */
function registerGeneration(handle, key) {
    // A flaky connection can make the browser replay a POST whose response never started. That
    // arrives as a second registration of the same id, and without this the superseded generation
    // would keep running upstream with nobody to read it - one client request, two model calls.
    const superseded = generations.get(key);
    if (superseded && !superseded.done) {
        console.info('Superseding an earlier resumable generation for the same id');
        superseded.cancel();
        superseded.end();
    }
    if (superseded) {
        superseded.freeBuffers();
        generations.delete(key);
    }

    if (!trimRegistry(handle)) {
        console.warn('Too many live resumable generations; serving this request without resume support');
        return null;
    }

    const generation = new ResumableGeneration(key);
    generations.set(key, generation);
    if (!sweepTimer) {
        sweepTimer = setInterval(sweepGenerations, SWEEP_INTERVAL_MS);
        sweepTimer.unref?.();
    }
    return generation;
}

/**
 * The generation registered for this request, if the client asked for a resumable one.
 * @param {import('express').Request|null|undefined} request Express request
 * @returns {ResumableGeneration|null}
 */
export function getResumableGeneration(request) {
    return request?.resumableGeneration ?? null;
}

/**
 * @param {import('express').Response} response Express response
 * @returns {{ aborted?: boolean, onabort?: (() => void) }|null}
 */
function getBunResponseHandle(response) {
    if (!response || typeof response !== 'object') {
        return null;
    }
    const symbol = Object.getOwnPropertySymbols(response).find(entry => entry.description === 'handle');
    return (symbol && response[symbol]) || null;
}

/**
 * Invokes `onDisconnect` once on `request` `'aborted'` or `response` `'close'`/`'finish'`,
 * and repairs Bun 1.3's POST-body EOF clearing of the native response `onabort` callback.
 * @param {import('express').Request|null|undefined} request Express request
 * @param {import('express').Response} response Express response
 * @param {() => void} onDisconnect Callback invoked at most once
 * @returns {() => void} Idempotent cleanup
 */
export function observeResponseDisconnect(request, response, onDisconnect) {
    let done = false;
    const handle = getBunResponseHandle(response);
    let previousOnAbort = handle?.onabort;
    const onHandleAbort = function () {
        if (typeof previousOnAbort === 'function' && previousOnAbort !== onHandleAbort) {
            try {
                previousOnAbort.apply(this, arguments);
            } catch {
                // Ignore native callback errors after disconnect.
            }
        }
        cleanup();
    };
    const bindHandleAbort = () => {
        if (done || !handle) {
            return;
        }
        if (handle.aborted) {
            cleanup();
            return;
        }
        if (handle.onabort !== onHandleAbort) {
            if (typeof handle.onabort === 'function') {
                previousOnAbort = handle.onabort;
            }
            try {
                handle.onabort = onHandleAbort;
            } catch {
                // Ignore non-writable handle properties.
            }
        }
    };
    const cleanup = () => {
        if (done) {
            return;
        }
        done = true;
        request?.off?.('aborted', cleanup);
        request?.off?.('close', bindHandleAbort);
        response.off?.('close', cleanup);
        response.off?.('finish', cleanup);
        if (handle && handle.onabort === onHandleAbort) {
            try {
                handle.onabort = previousOnAbort;
            } catch {
                // Ignore non-writable handle properties.
            }
        }
        onDisconnect();
    };
    request?.once?.('aborted', cleanup);
    request?.once?.('close', bindHandleAbort);
    response.once('close', cleanup);
    response.once('finish', cleanup);
    bindHandleAbort();
    return cleanup;
}

/**
 * Mirrors every write to the generation, and keeps writes after the client is gone from throwing.
 * @param {import('express').Request} request Express request
 * @param {import('express').Response} response Express response
 * @param {ResumableGeneration} generation Generation to mirror into
 */
function attachResponse(request, response, generation) {
    const write = response.write;
    const end = response.end;
    generation.attached = true;
    const detach = observeResponseDisconnect(request, response, () => {
        generation.attached = false;
    });
    generation.commentTarget = {
        response,
        write: comment => {
            // Nobody is reading: skip the comment rather than grow the stored reply.
            if (generation.attached || generation.subscribers.size > 0) {
                response.write(comment);
            }
        },
    };

    response.write = function (chunk, encoding, callback) {
        if (typeof encoding === 'function') {
            callback = encoding;
            encoding = undefined;
        }
        generation.captureHeaders(this);
        generation.write(chunk, encoding);
        generation.touchKeepAlive(chunk, encoding);
        if (!generation.attached || this.destroyed || this.writableEnded) {
            if (typeof callback === 'function') {
                callback();
            }
            return true;
        }
        try {
            return write.call(this, chunk, encoding, callback);
        } catch (error) {
            console.warn('Resumable generation client write failed:', error?.message ?? error);
            return false;
        }
    };

    response.end = function (chunk, encoding, callback) {
        if (typeof chunk === 'function') {
            callback = chunk;
            chunk = undefined;
            encoding = undefined;
        } else if (typeof encoding === 'function') {
            callback = encoding;
            encoding = undefined;
        }
        generation.captureHeaders(this);
        generation.write(chunk, encoding);
        generation.end();
        const connected = generation.attached && !this.destroyed && !this.writableEnded;
        detach();
        if (!connected) {
            if (typeof callback === 'function') {
                callback();
            }
            return this;
        }
        try {
            return end.call(this, chunk, encoding, callback);
        } catch (error) {
            console.warn('Resumable generation client end failed:', error?.message ?? error);
            return this;
        }
    };
}

/**
 * Registers a resumable generation when the request carries the X-Generation-Id header.
 * @param {import('express').Request} request Express request
 * @param {import('express').Response} response Express response
 * @param {import('express').NextFunction} next Next middleware
 */
export function resumableGenerationMiddleware(request, response, next) {
    const id = String(request.get?.(RESUMABLE_GENERATION_HEADER) ?? '');
    if (!GENERATION_ID_PATTERN.test(id)) {
        return next();
    }
    const generation = registerGeneration(getProfileHandle(request), getGenerationKey(request, id));
    if (!generation) {
        return next();
    }
    generation.context = parseContextHeader(request.get?.(RESUMABLE_GENERATION_CONTEXT_HEADER));
    request.resumableGeneration = generation;
    attachResponse(request, response, generation);
    return next();
}

/**
 * @param {unknown} raw Header value: base64 of a UTF-8 JSON object
 * @returns {Record<string, unknown>|null} The object, or null when absent, oversized or malformed
 */
function parseContextHeader(raw) {
    if (typeof raw !== 'string' || !raw) {
        return null;
    }
    try {
        const decoded = Buffer.from(raw, 'base64');
        if (!decoded.length || decoded.length > MAX_CONTEXT_BYTES) {
            return null;
        }
        const parsed = JSON.parse(decoded.toString('utf8'));
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
    } catch {
        return null;
    }
}

/**
 * @param {import('express').Request} request Express request
 * @returns {ResumableGeneration|null}
 */
function findGeneration(request) {
    const id = String(request.body?.id ?? '');
    if (!GENERATION_ID_PATTERN.test(id)) {
        return null;
    }
    return generations.get(getGenerationKey(request, id)) ?? null;
}

export const router = express.Router();

router.post('/resume', async (request, response) => {
    const generation = findGeneration(request);
    if (!generation) {
        return response.sendStatus(404);
    }

    const offset = Number(request.body?.offset ?? 0);
    if (!Number.isInteger(offset) || offset < 0) {
        return response.sendStatus(400);
    }

    // Queued waiters become readers, so they count against the same limit; otherwise a full
    // queue would graduate into rejections after the headers finally arrive.
    if (!generation.headersReady && !generation.done &&
        generation.subscribers.size + generation.headerWaiters.length >= MAX_RESUME_CLIENTS) {
        return response.sendStatus(503);
    }

    const wait = generation.waitForHeaders();
    let disconnected = false;
    let unsubscribe = () => undefined;
    const cleanup = observeResponseDisconnect(request, response, () => {
        disconnected = true;
        wait.cancel();
        unsubscribe();
    });
    const giveUp = setTimeout(wait.cancel, resumeHeaderWaitMs);
    await wait.promise;
    clearTimeout(giveUp);

    if (disconnected || response.destroyed || response.writableEnded) {
        cleanup();
        return;
    }
    if (!generation.headersReady && !generation.done) {
        // Still waiting for the provider: a defined answer the client retries, not an open-ended wait.
        cleanup();
        return response.sendStatus(504);
    }
    if (!generation.headersReady) {
        cleanup();
        return response.sendStatus(410);
    }
    if (offset > generation.size) {
        cleanup();
        return response.sendStatus(416);
    }
    if (generation.subscribers.size >= MAX_RESUME_CLIENTS) {
        cleanup();
        return response.sendStatus(429);
    }

    response.status(200);
    response.setHeader('Cache-Control', 'no-store, no-transform');
    // A proxy that buffers the replay would hold a live reply back until it finished.
    response.setHeader('X-Accel-Buffering', 'no');
    response.setHeader('X-Generation-Status', String(generation.statusCode));
    const statusText = generation.statusMessage.replace(/[^\x20-\x7E]/g, '').slice(0, 200);
    if (statusText) {
        response.setHeader('X-Generation-Status-Text', statusText);
    }
    if (generation.contentType) {
        response.setHeader('Content-Type', generation.contentType);
    }
    response.flushHeaders();

    // The replay hands over bytes the server already holds, all at once, so it does not count as a
    // reader falling behind; only what piles up on top of it does.
    let replaying = true;
    let replayedBytes = 0;
    const unsub = generation.subscribe(offset, {
        onChunk: chunk => {
            if (disconnected || response.writableEnded || response.destroyed) {
                return;
            }
            response.write(chunk);
            if (replaying) {
                replayedBytes += chunk.length;
                return;
            }
            if (response.writableLength > MAX_RESUME_BACKLOG_BYTES + replayedBytes) {
                // This reader stopped draining; drop it instead of buffering the reply into RAM.
                cleanup();
                response.destroy();
            }
        },
        onEnd: () => {
            if (!response.writableEnded) {
                response.end();
            }
        },
        onFail: () => response.destroy(),
    });
    replaying = false;
    if (unsub) {
        unsubscribe = unsub;
        if (disconnected) {
            unsubscribe();
        }
    }
});

/**
 * Neconyan: lets a page whose connection has gone quiet check whether it has fallen behind the reply.
 */
router.post('/status', (request, response) => {
    const generation = findGeneration(request);
    if (!generation) {
        return response.sendStatus(404);
    }
    response.setHeader('Cache-Control', 'no-store');
    return response.json({ done: generation.done, headersReady: generation.headersReady, size: generation.size });
});

router.post('/cancel', (request, response) => {
    const generation = findGeneration(request);
    if (!generation) {
        return response.sendStatus(404);
    }
    generation.cancel();
    return response.sendStatus(204);
});

/**
 * Every reply this profile owns that still knows which chat it belongs to. Cancelled replies
 * dropped their context, so they never show up here.
 */
router.post('/list', (request, response) => {
    const prefix = `${getProfileHandle(request)}:`;
    const jobs = [];
    for (const [key, generation] of generations) {
        if (!key.startsWith(prefix) || !generation.context) {
            continue;
        }
        jobs.push({
            id: key.slice(prefix.length),
            status: !generation.done ? 'running' : (generation.statusCode ?? 200) >= 400 ? 'failed' : 'finished',
            attached: generation.attached || generation.subscribers.size > 0,
            context: generation.context,
            createdAt: generation.createdAt,
            finishedAt: generation.finishedAt,
            size: generation.size,
            statusCode: generation.statusCode,
            contentType: generation.contentType,
        });
    }
    response.setHeader('Cache-Control', 'no-store');
    return response.json({ jobs });
});

router.post('/discard', (request, response) => {
    const generation = findGeneration(request);
    if (!generation) {
        return response.sendStatus(404);
    }
    generation.forceDiscard();
    return response.sendStatus(204);
});

export const testExports = {
    FINISHED_RETENTION_MS,
    CONTEXT_RETENTION_MS,
    MAX_LIFETIME_MS,
    MAX_GENERATIONS,
    MAX_GENERATIONS_PER_PROFILE,
    MAX_BUFFER_BYTES,
    MAX_TOTAL_BUFFER_BYTES,
    MAX_RESUME_CLIENTS,
    RESUME_HEADER_WAIT_MS,
    generations,
    sweepGenerations,
    get resumeHeaderWaitMs() {
        return resumeHeaderWaitMs;
    },
    set resumeHeaderWaitMs(value) {
        resumeHeaderWaitMs = value;
    },
    get totalBufferedBytes() {
        return totalBufferedBytes;
    },
    /**
     * Test seam for simulating a loaded byte budget without allocating hundreds of megabytes.
     * @param {number} value Absolute byte total to pretend is currently buffered
     */
    setTotalBufferedBytes(value) {
        totalBufferedBytes = value;
    },
};

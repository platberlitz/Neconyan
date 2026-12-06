import { Buffer } from 'node:buffer';
import { Readable } from 'node:stream';
import nodeFetch from 'node-fetch';

const NULL_BODY_STATUSES = new Set([101, 103, 204, 205, 304]);

/**
 * Wraps a Node Readable in a Web ReadableStream without hitting Node's
 * Readable.toWeb() cancel race, where a buffered PassThrough chunk can fire
 * after cancel() closes the controller and crash with ERR_INVALID_STATE.
 * @param {Readable} readable Node readable stream
 * @returns {ReadableStream<Uint8Array>}
 */
function nodeReadableToWebStream(readable) {
    let settled = false;
    let onData;
    let onEnd;
    let onError;
    let onClose;
    const cleanup = () => {
        if (onData) readable.off('data', onData);
        if (onEnd) readable.off('end', onEnd);
        if (onError) readable.off('error', onError);
        if (onClose) readable.off('close', onClose);
    };
    return new ReadableStream({
        start(controller) {
            onData = (chunk) => {
                if (settled) return;
                try {
                    controller.enqueue(chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk));
                } catch {
                    settled = true;
                    cleanup();
                    readable.destroy();
                    return;
                }
                if (controller.desiredSize !== null && controller.desiredSize <= 0) {
                    readable.pause();
                }
            };
            onEnd = () => {
                if (settled) return;
                settled = true;
                cleanup();
                try { controller.close(); } catch { /* stream already closed */ }
            };
            onError = (error) => {
                if (settled) return;
                settled = true;
                cleanup();
                try { controller.error(error); } catch { /* stream already settled */ }
            };
            onClose = () => {
                if (settled) return;
                settled = true;
                cleanup();
                try { controller.close(); } catch { /* stream already closed */ }
            };
            readable.on('data', onData);
            readable.once('end', onEnd);
            readable.once('error', onError);
            readable.once('close', onClose);
        },
        pull() {
            if (!settled && readable.isPaused()) readable.resume();
        },
        cancel() {
            settled = true;
            cleanup();
            if (!readable.destroyed) readable.destroy();
        },
    });
}

/**
 * Server-side fetch for Quick Image Gen provider calls. node-fetch sends through the
 * http/https global agents, so the private address whitelist and the request proxy
 * apply; the built-in fetch bypasses both. Native FormData and web stream bodies are
 * encoded first because node-fetch only understands its own, and the answer is
 * returned as a standard Response so the shared helpers can read it with getReader().
 * @param {string|URL} resource Request address
 * @param {RequestInit} [init] Request options
 * @returns {Promise<Response>}
 */
export async function quickImageGenFetch(resource, init = {}) {
    const options = /** @type {Record<string, any>} */ ({ ...init });
    if (options.body instanceof FormData) {
        const encoded = new Response(options.body);
        const headers = new Headers(options.headers);
        headers.set('content-type', String(encoded.headers.get('content-type')));
        options.headers = Object.fromEntries(headers);
        options.body = Buffer.from(await encoded.arrayBuffer());
    } else if (options.body instanceof ReadableStream) {
        options.body = Readable.fromWeb(/** @type {any} */ (options.body));
    } else if (options.headers instanceof Headers) {
        options.headers = Object.fromEntries(options.headers);
    }
    const response = await nodeFetch(resource instanceof URL ? resource.href : String(resource), options);
    const body = response.body && !NULL_BODY_STATUSES.has(response.status)
        ? nodeReadableToWebStream(/** @type {Readable} */ (response.body))
        : null;
    const converted = new Response(body, {
        status: response.status,
        statusText: response.statusText,
        headers: [...response.headers],
    });
    Object.defineProperties(converted, {
        url: { value: response.url },
        redirected: { value: response.redirected },
    });
    return converted;
}

/**
 * Uses the injected fetch when a caller provides one, and the filtered node-fetch
 * client otherwise. Callers that forward the built-in fetch as a plain default are
 * treated as not injecting one, so they cannot bypass the request filter.
 * @param {Function|undefined} fetchImpl Injected fetch
 * @returns {Function}
 */
export function resolveQuickImageGenFetch(fetchImpl) {
    return typeof fetchImpl === 'function' && fetchImpl !== globalThis.fetch ? fetchImpl : quickImageGenFetch;
}

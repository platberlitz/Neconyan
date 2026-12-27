// Neconyan: the browser side of 'Let AI choose'. It sends the bounded chooser request to the
// server, which calls the chosen model with its saved key, including Text Completion profiles
// and the saved main connection. When the server cannot call that connection itself, the
// request goes through the browser's own connection instead. Ten seconds at most, cancellable, never retried.

import { buildNaturalChooserMessages, NATURAL_CHOOSER_FAILURES, NATURAL_CHOOSER_LIMITS, parseNaturalChooserReply } from './world-info-natural-chooser.js';

export const NATURAL_SELECT_URL = '/api/worldinfo/natural-select';

function failure(reason, message = '') {
    return { ok: false, reason: NATURAL_CHOOSER_FAILURES.includes(reason) ? reason : 'request_failed', ...(message ? { message } : {}) };
}

/**
 * Asks the 'Let AI choose' model which candidates fit this reply.
 * @param {ReturnType<typeof import('./world-info-natural-chooser.js').buildNaturalChooserRequest>} request
 * @param {object} options
 * @param {unknown} options.settings Natural activation settings.
 * @param {AbortSignal} [options.signal] Cancels the request (the Cancel button or Stop).
 * @param {number} [options.timeoutMs]
 * @param {() => Record<string, string>} [options.getHeaders]
 * @param {typeof fetch} [options.fetchImpl]
 * @param {(messages: { role: string, content: string }[], options: { settings: unknown, signal: AbortSignal, maxTokens: number }) => Promise<string>} [options.sendWithConnection]
 *  Sends through the browser's own connection when the server asks it to.
 * @returns {Promise<{ ok: true, keys: string[] } | { ok: false, reason: string, message?: string }>}
 */
export async function requestNaturalChoiceFromBrowser(request, { settings, signal, timeoutMs = NATURAL_CHOOSER_LIMITS.timeoutMs,
    getHeaders = () => ({ 'Content-Type': 'application/json' }), fetchImpl = globalThis.fetch, sendWithConnection } = {}) {
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
        timedOut = true;
        controller.abort(new DOMException('Let AI choose took too long.', 'TimeoutError'));
    }, timeoutMs);
    const onAbort = () => controller.abort(signal?.reason);
    signal?.addEventListener('abort', onAbort, { once: true });
    if (signal?.aborted) onAbort();
    const stopped = () => timedOut ? failure('timeout') : signal?.aborted ? failure('cancelled') : null;
    try {
        controller.signal.throwIfAborted();
        const response = await fetchImpl(NATURAL_SELECT_URL, {
            method: 'POST',
            headers: getHeaders(),
            body: JSON.stringify({ settings, request }),
            signal: controller.signal,
        });
        const data = await response.json().catch(() => null);
        controller.signal.throwIfAborted();
        if (!response.ok) {
            return failure('request_failed', typeof data?.error === 'string' ? data.error : `HTTP ${response.status}`);
        }
        if (data?.useExistingConnection === true) {
            if (typeof sendWithConnection !== 'function') {
                return failure('unavailable');
            }
            const text = await sendWithConnection(buildNaturalChooserMessages(request),
                { settings, signal: controller.signal, maxTokens: NATURAL_CHOOSER_LIMITS.outputTokens });
            controller.signal.throwIfAborted();
            const parsed = parseNaturalChooserReply(text, request);
            return parsed.ok ? parsed : failure('invalid_reply', parsed.reason);
        }
        if (data?.ok === true && Array.isArray(data.keys) && data.keys.every(key => typeof key === 'string')) {
            return { ok: true, keys: [...data.keys] };
        }
        return failure(data?.reason, typeof data?.message === 'string' ? data.message : '');
    } catch (error) {
        return stopped() ?? failure(error?.reason ?? 'request_failed', String(error?.message ?? ''));
    } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
    }
}

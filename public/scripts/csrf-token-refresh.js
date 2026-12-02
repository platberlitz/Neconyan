const INVALID_CSRF_TOKEN_TEXT = 'Invalid CSRF token';

/**
 * Checks whether a response is the server's stale-CSRF rejection.
 * @param {Response} response Fetch response to inspect
 * @returns {Promise<boolean>} True when the response is an invalid-CSRF 403.
 */
export async function isInvalidCsrfTokenResponse(response) {
    if (response?.status !== 403 || typeof response.clone !== 'function') {
        return false;
    }

    try {
        const text = await response.clone().text();
        return text.includes(INVALID_CSRF_TOKEN_TEXT);
    } catch {
        return false;
    }
}

function createAbortError(signal) {
    if (signal?.reason instanceof Error) {
        return signal.reason;
    }
    const error = new Error('The operation was aborted.');
    error.name = 'AbortError';
    return error;
}

function attachSignal(requestInit, signal) {
    if (!signal || requestInit?.signal) {
        return requestInit;
    }
    return { ...(requestInit || {}), signal };
}

async function awaitWithSignal(promise, signal) {
    if (!signal) {
        return await promise;
    }
    if (signal.aborted) {
        throw createAbortError(signal);
    }
    return await new Promise((resolve, reject) => {
        const onAbort = () => reject(createAbortError(signal));
        signal.addEventListener('abort', onAbort, { once: true });
        Promise.resolve(promise).then(
            value => {
                signal.removeEventListener('abort', onAbort);
                resolve(value);
            },
            error => {
                signal.removeEventListener('abort', onAbort);
                reject(error);
            },
        );
    });
}

/**
 * Fetches once, refreshes a stale CSRF token, then retries the request once.
 * @param {string|URL|Request} resource Fetch resource
 * @param {() => RequestInit|Promise<RequestInit>} buildInit Builds fresh request init for each attempt
 * @param {object} options Retry options
 * @param {() => Promise<unknown>} options.refreshCsrfToken Function that refreshes the CSRF token
 * @param {typeof fetch} [options.fetchFn=fetch] Fetch implementation
 * @param {AbortSignal} [options.signal] Optional abort signal forwarded to each attempt
 * @returns {Promise<Response>} Fetch response
 */
export async function fetchWithCsrfRetry(resource, buildInit, { refreshCsrfToken, fetchFn = fetch, signal } = {}) {
    const firstInit = attachSignal(await awaitWithSignal(buildInit(), signal), signal);
    const activeSignal = signal ?? firstInit?.signal ?? null;
    if (activeSignal?.aborted) {
        throw createAbortError(activeSignal);
    }

    const response = await fetchFn(resource, firstInit);

    if (!await isInvalidCsrfTokenResponse(response) || typeof refreshCsrfToken !== 'function') {
        return response;
    }

    if (activeSignal?.aborted) {
        throw createAbortError(activeSignal);
    }

    await awaitWithSignal(refreshCsrfToken(), activeSignal);

    if (activeSignal?.aborted) {
        throw createAbortError(activeSignal);
    }

    const retryInit = attachSignal(await awaitWithSignal(buildInit(), activeSignal), activeSignal);
    return fetchFn(resource, retryInit);
}

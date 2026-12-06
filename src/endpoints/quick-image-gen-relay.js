// Quick Image Gen relay: same-origin routes that carry CivitAI, Replicate,
// and NanoGPT output requests for the browser when direct CORS or proxy
// forwarding is unavailable. Only fixed provider API origins and provider
// output hosts are ever contacted from here, and a provider API key travels
// only to its own API origin (never for NanoGPT).
import express from 'express';
import { PROVIDER_OUTPUT_HOST_SUFFIXES } from '../../public/scripts/extensions/quick-image-gen/lib/hosted-provider.js';
import { MAX_IMAGE_BYTES, readResponseArrayBuffer, readResponseText } from '../../public/scripts/extensions/quick-image-gen/lib/security.js';
import { resolveQuickImageGenFetch } from '../generation/quick-image-gen-fetch.js';
import { isLocalOrInternalHostname } from '../safe-http.js';

const REQUEST_TIMEOUT_MS = 60_000;
const MAX_RELAY_REQUEST_BYTES = '1mb';
const MAX_JSON_RESPONSE_BYTES = 5 * 1024 * 1024;
const MAX_IN_FLIGHT_RESPONSE_BYTES = 4 * MAX_IMAGE_BYTES;
const MAX_ACTION_BYTES = 64;
const MAX_API_KEY_BYTES = 8 * 1024;
const MAX_TOKEN_BYTES = 8 * 1024;
const MAX_PREDICTION_ID_BYTES = 256;
const MAX_OUTPUT_URL_BYTES = 8 * 1024;
const MAX_OUTPUT_REDIRECTS = 3;
const GLOBAL_CONCURRENCY = 16;
const PER_ACCOUNT_CONCURRENCY = 4;

const API_ORIGINS = Object.freeze({
    civitai: 'https://orchestration.civitai.com',
    replicate: 'https://api.replicate.com',
});

const PROVIDER_LABELS = Object.freeze({ civitai: 'CivitAI', replicate: 'Replicate', nanogpt: 'NanoGPT' });
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const ALLOWED_IMAGE_MIME_TYPES = new Set([
    'image/png',
    'image/jpeg',
    'image/webp',
    'image/gif',
    'image/avif',
    'image/bmp',
    'application/octet-stream',
]);
const ID_PATTERN = /^[A-Za-z0-9_-]+$/;

function httpError(status, message) {
    const error = new Error(message);
    error.status = status;
    return error;
}

function sendJson(res, status, body) {
    if (res.destroyed || res.writableEnded) return false;
    res.status(status).type('application/json').set('Cache-Control', 'no-store').send(JSON.stringify(body));
    return true;
}

function requireBoundedString(value, name, maxBytes) {
    if (typeof value !== 'string' || !value.trim()) throw httpError(400, `${name} is required`);
    const normalized = value.trim();
    if (Buffer.byteLength(normalized, 'utf8') > maxBytes) throw httpError(400, `${name} is too long`);
    return normalized;
}

function requireJsonObject(value, name) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw httpError(400, `${name} must be a JSON object`);
    return value;
}

function isJsonMediaType(value) {
    const mediaType = String(value || '').split(';', 1)[0].trim().toLowerCase();
    return mediaType === 'application/json' || /^application\/[a-z0-9!#$&^_.+-]+\+json$/.test(mediaType);
}

/**
 * A provider output address the relay may contact: HTTPS, no embedded
 * credentials, and a host inside the provider's own domains.
 * @param {string} provider Provider id
 * @param {string} value Output URL
 * @returns {URL} Parsed output URL
 */
export function requireTrustedOutputUrl(provider, value) {
    const suffixes = Object.hasOwn(PROVIDER_LABELS, provider) ? PROVIDER_OUTPUT_HOST_SUFFIXES[provider] : null;
    if (!Array.isArray(suffixes) || suffixes.length === 0) throw httpError(400, `Unsupported provider: ${provider}`);
    const raw = requireBoundedString(value, 'url', MAX_OUTPUT_URL_BYTES);
    let parsed;
    try {
        parsed = new URL(raw);
    } catch {
        throw httpError(400, 'Invalid provider output URL');
    }
    const host = parsed.hostname.toLowerCase().replace(/\.$/, '');
    const trusted = parsed.protocol === 'https:'
        && !parsed.username
        && !parsed.password
        && !isLocalOrInternalHostname(host)
        && suffixes.some(suffix => host === suffix || host.endsWith(`.${suffix}`));
    if (!trusted) throw httpError(400, `Untrusted ${provider} output URL`);
    return parsed;
}

function requireAuthScheme(value) {
    const scheme = requireBoundedString(value, 'authScheme', MAX_ACTION_BYTES);
    if (scheme.toLowerCase() !== 'bearer') throw httpError(400, `Unsupported authorization scheme: ${scheme}`);
    return 'Bearer';
}

function createResponseByteBudget(maxBytes = MAX_IN_FLIGHT_RESPONSE_BYTES) {
    let reservedBytes = 0;
    return {
        tryReserve(bytes) {
            if (bytes > maxBytes - reservedBytes) return null;
            reservedBytes += bytes;
            let released = false;
            return () => {
                if (released) return;
                released = true;
                reservedBytes = Math.max(0, reservedBytes - bytes);
            };
        },
    };
}

function accountKey(req) {
    const handle = req.user?.profile?.handle;
    if ((typeof handle === 'string' || typeof handle === 'number') && String(handle).trim()) {
        return `user:${String(handle).trim().slice(0, 256)}`;
    }
    return `address:${String(req.ip || req.socket?.remoteAddress || 'unknown').slice(0, 256)}`;
}

function createConcurrencyLimiter() {
    let activeGlobal = 0;
    const activeByAccount = new Map();
    return function limit(req, res, next) {
        const key = accountKey(req);
        const activeForAccount = activeByAccount.get(key) || 0;
        if (activeGlobal >= GLOBAL_CONCURRENCY) return sendJson(res, 503, { error: 'Quick Image Gen relay is busy' });
        if (activeForAccount >= PER_ACCOUNT_CONCURRENCY) return sendJson(res, 429, { error: 'Too many concurrent Quick Image Gen relay requests' });

        activeGlobal += 1;
        activeByAccount.set(key, activeForAccount + 1);
        let released = false;
        const release = () => {
            if (released) return;
            released = true;
            activeGlobal = Math.max(0, activeGlobal - 1);
            const remaining = (activeByAccount.get(key) || 1) - 1;
            if (remaining > 0) activeByAccount.set(key, remaining);
            else activeByAccount.delete(key);
            req.removeListener('aborted', release);
            res.removeListener('finish', release);
            res.removeListener('close', release);
        };
        req.once('aborted', release);
        res.once('finish', release);
        res.once('close', release);
        next();
    };
}

function withTimeout(signal) {
    const controller = new AbortController();
    let timedOut = false;
    const timeout = setTimeout(() => {
        timedOut = true;
        controller.abort();
    }, REQUEST_TIMEOUT_MS);
    if (signal?.aborted) controller.abort();
    else signal?.addEventListener('abort', () => controller.abort(), { once: true });
    return {
        signal: controller.signal,
        abort: () => controller.abort(),
        done: () => clearTimeout(timeout),
        didTimeOut: () => timedOut,
    };
}

/** Shared bookkeeping for one relayed request: byte reservation, deadline and client disconnects. */
async function relayRequest(req, res, maxResponseBytes, responseByteBudget, run) {
    const release = responseByteBudget.tryReserve(maxResponseBytes);
    if (!release) return sendJson(res, 503, { error: 'Quick Image Gen relay is busy' });

    const timeout = withTimeout();
    let clientDisconnected = false;
    const abortOnDisconnect = () => {
        if (!res.writableEnded) {
            clientDisconnected = true;
            timeout.abort();
        }
    };
    req.once('aborted', abortOnDisconnect);
    res.once('close', abortOnDisconnect);
    if (req.aborted || res.destroyed) abortOnDisconnect();
    const isClientGone = () => clientDisconnected || req.aborted || res.destroyed || res.writableEnded;

    try {
        if (!clientDisconnected) await run({ signal: timeout.signal, isClientGone });
    } catch (error) {
        if (isClientGone()) return;
        if (error?.name === 'AbortError') {
            const timedOut = timeout.didTimeOut();
            sendJson(res, timedOut ? 504 : 502, { error: `Quick Image Gen relay request ${timedOut ? 'timed out' : 'was aborted'}` });
            return;
        }
        sendJson(res, error.status || 502, { error: error.message || 'Quick Image Gen relay request failed' });
    } finally {
        release();
        timeout.done();
        req.removeListener('aborted', abortOnDisconnect);
        res.removeListener('close', abortOnDisconnect);
    }
}

function validRetryAfter(response) {
    const raw = response?.headers?.get?.('retry-after');
    if (typeof raw !== 'string') return null;
    const value = raw.trim();
    if (!value || value.length > 64 || /[\r\n]/.test(value)) return null;
    if (/^\d+(?:\.\d+)?$/.test(value)) return Number.isFinite(Number(value)) ? value : null;
    return Number.isFinite(Date.parse(value)) ? value : null;
}

/**
 * Builds the relay router. Every request it forwards goes to a fixed provider
 * API origin, or to an output address inside the provider's own domains.
 * @param {object} [options] Router options
 * @param {Function} [options.fetchImpl] Fetch used for upstream requests (defaults to quickImageGenFetch so node-fetch, requestProxy and PrivateRequestAgent apply)
 * @param {Record<string, string>} [options.apiOrigins] Provider API origins
 * @returns {import('express').Router} Express router
 */
export function createQuickImageGenRelayRouter({ fetchImpl, apiOrigins = API_ORIGINS } = {}) {
    const upstreamFetch = resolveQuickImageGenFetch(fetchImpl);
    const responseByteBudget = createResponseByteBudget();
    const limitConcurrency = createConcurrencyLimiter();

    function relayJson(req, res, url, authorization, init) {
        return relayRequest(req, res, MAX_JSON_RESPONSE_BYTES, responseByteBudget, async ({ signal, isClientGone }) => {
            const upstream = await upstreamFetch(url, {
                method: init.method || 'GET',
                headers: {
                    'Accept': 'application/json',
                    'Authorization': authorization,
                    ...(init.body === undefined ? {} : { 'Content-Type': 'application/json' }),
                },
                body: init.body === undefined ? undefined : JSON.stringify(init.body),
                signal,
                redirect: 'error',
            });

            const retryAfter = validRetryAfter(upstream);
            if ([101, 204, 205, 304].includes(upstream.status)) {
                if (isClientGone()) return;
                if (retryAfter) res.set('Retry-After', retryAfter);
                res.status(upstream.status).set('Cache-Control', 'no-store').end();
                return;
            }
            let text;
            try {
                text = await readResponseText(upstream, MAX_JSON_RESPONSE_BYTES);
            } catch (error) {
                void upstream.body?.cancel?.().catch(() => {});
                if (/size limit|streaming is unavailable/.test(String(error?.message || ''))) throw httpError(502, 'Quick Image Gen relay response was too large to read');
                throw error;
            }
            if (isClientGone()) return;
            if (retryAfter) res.set('Retry-After', retryAfter);
            res.status(upstream.status).type('application/json').set('Cache-Control', 'no-store').send(text);
        });
    }

    /**
     * Downloads a provider output, following the provider's own redirects.
     * Every destination is checked before it is contacted, so a redirect can
     * never send this server or the API key anywhere outside the provider.
     */
    async function fetchOutput({ signal }, url, provider, authorization) {
        const label = PROVIDER_LABELS[provider];
        const apiOrigin = Object.hasOwn(apiOrigins, provider) ? apiOrigins[provider] : null;
        let current = url;
        let leftApiOrigin = !apiOrigin || current.origin !== apiOrigin;
        for (let hop = 0; ; hop++) {
            // The key goes only to the provider's own API origin, and never after leaving it.
            const sendAuthorization = Boolean(apiOrigin && authorization && !leftApiOrigin && current.origin === apiOrigin);
            const response = await upstreamFetch(current.href, {
                headers: {
                    'Accept': 'image/*,application/octet-stream',
                    ...(sendAuthorization ? { 'Authorization': authorization } : {}),
                },
                signal,
                redirect: 'manual',
            });
            if (!REDIRECT_STATUSES.has(response.status)) return response;
            void response.body?.cancel?.().catch(() => {});
            if (hop >= MAX_OUTPUT_REDIRECTS) throw httpError(502, `${label} output redirected too many times`);
            const location = response.headers.get('location');
            if (!location) throw httpError(502, `${label} output redirect did not include a destination`);
            let destination;
            try {
                destination = new URL(location, current.href);
                requireTrustedOutputUrl(provider, destination.href);
            } catch {
                throw httpError(502, `${label} output redirected to an untrusted host`);
            }
            if (!apiOrigin || destination.origin !== apiOrigin) leftApiOrigin = true;
            current = destination;
        }
    }

    function relayImage(req, res, provider, url, authorization) {
        return relayRequest(req, res, MAX_IMAGE_BYTES, responseByteBudget, async ({ signal, isClientGone }) => {
            const label = PROVIDER_LABELS[provider];
            const upstream = await fetchOutput({ signal }, url, provider, authorization);
            if (!upstream.ok) {
                void upstream.body?.cancel?.().catch(() => {});
                if (upstream.status >= 300 && upstream.status < 400) {
                    throw httpError(502, `${label} image request returned an unhandled redirect (${upstream.status})`);
                }
                const retryAfter = validRetryAfter(upstream);
                if (retryAfter) res.set('Retry-After', retryAfter);
                const detail = await readResponseText(upstream, 64 * 1024).catch(() => '');
                sendJson(res, upstream.status, { error: detail.slice(0, 1000) || `${label} image request failed with HTTP ${upstream.status}` });
                return;
            }
            const mediaType = String(upstream.headers.get('content-type') || '').split(';', 1)[0].trim().toLowerCase();
            if (!ALLOWED_IMAGE_MIME_TYPES.has(mediaType)) {
                void upstream.body?.cancel?.().catch(() => {});
                throw httpError(502, 'Provider output URL did not return an image');
            }
            const bytes = await readResponseArrayBuffer(upstream, MAX_IMAGE_BYTES);
            if (isClientGone()) return;
            res.status(200).type(mediaType).set('Cache-Control', 'no-store').send(Buffer.from(bytes));
        });
    }

    function outputAuthorization(req, provider, url, authorization) {
        return req.body.sendOutputAuthorization === true && url.origin === apiOrigins[provider] ? authorization : null;
    }

    function requireId(value, label, maxBytes) {
        const id = requireBoundedString(value, 'id', maxBytes);
        if (!ID_PATTERN.test(id)) throw httpError(400, `Invalid ${label}`);
        return encodeURIComponent(id);
    }

    async function handleCivitai(req, res) {
        const action = requireBoundedString(req.body.action, 'action', MAX_ACTION_BYTES);
        const authorization = `Bearer ${requireBoundedString(req.body.apiKey, 'apiKey', MAX_API_KEY_BYTES)}`;
        const workflows = `${apiOrigins.civitai}/v2/consumer/workflows`;

        if (action === 'createWorkflow') {
            return relayJson(req, res, `${workflows}?wait=0`, authorization, { method: 'POST', body: requireJsonObject(req.body.body, 'body') });
        }
        if (action === 'getWorkflow' || action === 'cancelWorkflow') {
            const id = requireId(req.body.id, 'CivitAI workflow id', MAX_TOKEN_BYTES);
            return relayJson(req, res, `${workflows}/${id}`, authorization, { method: action === 'cancelWorkflow' ? 'DELETE' : 'GET' });
        }
        if (action === 'getOutput') {
            const url = requireTrustedOutputUrl('civitai', req.body.url);
            return relayImage(req, res, 'civitai', url, outputAuthorization(req, 'civitai', url, authorization));
        }
        throw httpError(400, `Unsupported CivitAI action: ${action}`);
    }

    async function handleReplicate(req, res) {
        const action = requireBoundedString(req.body.action, 'action', MAX_ACTION_BYTES);
        const authorization = `${requireAuthScheme(req.body.authScheme)} ${requireBoundedString(req.body.apiKey, 'apiKey', MAX_API_KEY_BYTES)}`;
        const predictions = `${apiOrigins.replicate}/v1/predictions`;

        if (action === 'createPrediction') {
            return relayJson(req, res, predictions, authorization, { method: 'POST', body: requireJsonObject(req.body.body, 'body') });
        }
        if (action === 'getPrediction' || action === 'cancelPrediction') {
            const id = requireId(req.body.id, 'Replicate prediction id', MAX_PREDICTION_ID_BYTES);
            return relayJson(req, res, `${predictions}/${id}${action === 'cancelPrediction' ? '/cancel' : ''}`, authorization, { method: action === 'cancelPrediction' ? 'POST' : 'GET' });
        }
        if (action === 'getOutput') {
            const url = requireTrustedOutputUrl('replicate', req.body.url);
            return relayImage(req, res, 'replicate', url, outputAuthorization(req, 'replicate', url, authorization));
        }
        throw httpError(400, `Unsupported Replicate action: ${action}`);
    }

    async function handleNanogpt(req, res) {
        const action = requireBoundedString(req.body.action, 'action', MAX_ACTION_BYTES);
        if (action !== 'getOutput') {
            throw httpError(400, `Unsupported NanoGPT action: ${action}`);
        }
        const rawUrl = req.body.url !== undefined ? req.body.url : req.body.outputUrl;
        const url = requireTrustedOutputUrl('nanogpt', rawUrl);
        return relayImage(req, res, 'nanogpt', url, null);
    }

    const route = (handler) => (req, res) => handler(req, res).catch((error) => {
        sendJson(res, error.status || 500, { error: error.message || 'Quick Image Gen relay request failed' });
    });

    function requireJson(req, res, next) {
        if (!isJsonMediaType(req.get('content-type'))) return sendJson(res, 415, { error: 'Relay requests must use application/json' });
        if (req.get('content-encoding') && req.get('content-encoding') !== 'identity') return sendJson(res, 415, { error: 'Compressed relay requests are not supported' });
        if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) return sendJson(res, 400, { error: 'Relay request body must be a JSON object' });
        return next();
    }

    function parserErrors(error, req, res, next) {
        if (error?.type === 'entity.too.large' || error?.status === 413) return sendJson(res, 413, { error: 'Relay request body is too large' });
        if (error?.type === 'encoding.unsupported') return sendJson(res, 415, { error: 'Compressed relay requests are not supported' });
        if (error instanceof SyntaxError || error?.type === 'entity.parse.failed') return sendJson(res, 400, { error: 'Relay request body must be valid JSON' });
        return next(error);
    }

    function markRelayResponse(_req, res, next) {
        res.setHeader('X-QIG-Relay', '1');
        next();
    }

    const router = express.Router();
    router.get('/healthz', markRelayResponse, (_req, res) => res.status(204).set('Cache-Control', 'no-store').end());
    // Concurrency limits run before buffering the request body; only bounded JSON passes.
    const guards = [markRelayResponse, limitConcurrency, express.json({ limit: MAX_RELAY_REQUEST_BYTES, inflate: false, type: (req) => isJsonMediaType(req.get('content-type')) }), requireJson];
    router.post('/civitai', ...guards, route(handleCivitai));
    router.post('/replicate', ...guards, route(handleReplicate));
    router.post('/nanogpt', ...guards, route(handleNanogpt));
    router.use(parserErrors);
    return router;
}

export const quickImageGenRelayRouter = createQuickImageGenRelayRouter();
export default quickImageGenRelayRouter;

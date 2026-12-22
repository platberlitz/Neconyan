import { createHash } from 'node:crypto';
import fetch from 'node-fetch';
import {
    CAPABILITY_RECORD_KEY,
    listReportsCapabilities,
    mergeCapabilityRecords,
    readLiteLlmModelGroupInfo,
    readLiteLlmModelInfo,
    readLlamaCppProps,
    readModelListEntry,
    readOllamaShow,
} from '../../../public/scripts/model-capability-discovery.js';
import { assertSameOriginHttpUrl, parseHttpBaseUrl } from '../provider-url-validation.js';

export const CAPABILITY_LOOKUP_BUDGET_MS = 2500;
export const CAPABILITY_LOOKUP_TIMEOUT_MS = 2000;
export const CAPABILITY_LOOKUP_MAX_BYTES = 4 * 1024 * 1024;
export const CAPABILITY_CACHE_TTL_MS = 30 * 60 * 1000;
export const CAPABILITY_NEGATIVE_TTL_MS = 6 * 60 * 60 * 1000;
export const CAPABILITY_CACHE_MAX_ENDPOINTS = 64;
export const OLLAMA_SHOW_MAX_MODELS = 40;
export const LLAMACPP_PROPS_MAX_MODELS = 8;
const OLLAMA_SHOW_CONCURRENCY = 4;

/** @type {Map<string, { expiresAt: number, records: Map<string, object> }>} */
const cache = new Map();

function isPlainObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function stableHeaders(headers) {
    const entries = Object.entries(isPlainObject(headers) ? headers : {})
        .map(([name, value]) => [String(name).toLowerCase(), String(value)])
        .sort(([a], [b]) => a.localeCompare(b));
    return JSON.stringify(entries);
}

function normaliseBaseUrl(baseUrl) {
    try {
        return parseHttpBaseUrl(String(baseUrl ?? ''), 'API base URL').toString().replace(/\/+$/, '');
    } catch {
        return null;
    }
}

/**
 * The key covers who asked, which endpoint, which saved key and which extra headers, so a
 * record learnt with one key is never served for another. The key value itself is only hashed.
 */
function cacheKey({ baseUrl, handle, secretId, apiKey, headers }) {
    const base = normaliseBaseUrl(baseUrl);
    if (!base) return null;
    return createHash('sha256')
        .update([String(handle ?? ''), base, String(secretId ?? ''), String(apiKey ?? ''), stableHeaders(headers)].join('\n'))
        .digest('hex');
}

function readCache(key, now = Date.now()) {
    const hit = key ? cache.get(key) : null;
    if (!hit) return null;
    if (hit.expiresAt <= now) {
        cache.delete(key);
        return null;
    }
    return hit;
}

function writeCache(key, records, ttl) {
    if (!key) return;
    cache.delete(key);
    cache.set(key, { expiresAt: Date.now() + ttl, records });
    while (cache.size > CAPABILITY_CACHE_MAX_ENDPOINTS) cache.delete(cache.keys().next().value);
}

function recordReportsSomething(record) {
    return Array.isArray(record?.reasoning?.efforts)
        || typeof record?.reasoning?.mandatory === 'boolean'
        || Array.isArray(record?.samplers?.parameters);
}

/** Test hook: forget everything learnt. */
export function clearCustomCapabilityCache() {
    cache.clear();
}

/**
 * The record learnt for this endpoint and model, from the cache only. Never makes a request.
 * @returns {object|null|undefined}
 */
export function peekCustomCapabilityRecord({ baseUrl, handle, secretId, apiKey, headers }, modelId) {
    const hit = readCache(cacheKey({ baseUrl, handle, secretId, apiKey, headers }));
    // undefined: this endpoint has not been read lately. null: it was, and reported nothing for this model.
    if (!hit) return undefined;
    const record = hit.records.get(String(modelId ?? ''));
    return record && recordReportsSomething(record) ? structuredClone(record) : null;
}

/** Settles with the signal even when an injected fetch ignores it. */
function untilAborted(promise, signal) {
    if (signal.aborted) return Promise.reject(signal.reason);
    return new Promise((resolve, reject) => {
        const abort = () => reject(signal.reason);
        signal.addEventListener('abort', abort, { once: true });
        promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
    });
}

async function readCappedJson(response, signal) {
    const declared = Number(response.headers?.get?.('content-length'));
    if (Number.isFinite(declared) && declared > CAPABILITY_LOOKUP_MAX_BYTES) return null;
    const body = await untilAborted(response.text(), signal);
    if (Buffer.byteLength(body) > CAPABILITY_LOOKUP_MAX_BYTES) return null;
    return JSON.parse(body);
}

function createLookup({ base, apiKey, headers, fetchImpl, signal }) {
    return async function lookup(target, { method = 'GET', body } = {}) {
        let url;
        try {
            url = assertSameOriginHttpUrl(target, base, 'API base URL');
        } catch {
            return null;
        }
        const lookupSignal = AbortSignal.any([signal, AbortSignal.timeout(CAPABILITY_LOOKUP_TIMEOUT_MS)]);
        try {
            const response = await untilAborted(fetchImpl(url, {
                method,
                headers: {
                    'Authorization': 'Bearer ' + (apiKey ?? ''),
                    ...headers,
                    ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
                },
                body: body === undefined ? undefined : JSON.stringify(body),
                redirect: 'error',
                size: CAPABILITY_LOOKUP_MAX_BYTES,
                signal: lookupSignal,
            }), lookupSignal);
            if (!response.ok) {
                response.body?.destroy?.();
                return null;
            }
            return await readCappedJson(response, lookupSignal);
        } catch {
            return null;
        }
    };
}

function rootOf(base) {
    const root = new URL(base.toString());
    root.pathname = root.pathname.replace(/\/+$/, '').replace(/\/v1$/i, '') || '/';
    return root;
}

function joinUrl(base, path, query = {}) {
    const url = new URL(base.toString());
    url.pathname = `${url.pathname.replace(/\/+$/, '')}/${path}`;
    for (const [name, value] of Object.entries(query)) url.searchParams.set(name, value);
    return url;
}

async function mapLimited(items, limit, task) {
    const results = new Array(items.length).fill(null);
    let next = 0;
    async function worker() {
        while (next < items.length) {
            const index = next++;
            results[index] = await task(items[index], index);
        }
    }
    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
    return results;
}

/**
 * The extra read-only lookups for a list that reported nothing. Each answers per model id with
 * a partial; a failed or unrecognised answer is simply absent.
 */
async function runLookups({ entries, base, lookup }) {
    const root = rootOf(base);
    const ids = entries.map(entry => String(entry.id ?? '')).filter(Boolean);
    const routerMode = entries.some(entry => isPlainObject(entry.status) && typeof entry.status.value === 'string');

    const detailed = lookup(joinUrl(base, 'models', { detailed: 'true' })).then(json => {
        const list = Array.isArray(json?.data) ? json.data.filter(isPlainObject) : [];
        const reports = listReportsCapabilities(list);
        if (!reports.samplers && !reports.reasoning) return new Map();
        return new Map(list.filter(entry => typeof entry.id === 'string').map(entry => [entry.id,
            readModelListEntry(entry, { listReportsReasoning: reports.reasoning, source: 'models-list-detailed' })]));
    });
    const liteLlmInfo = lookup(joinUrl(base, 'model/info')).then(readLiteLlmModelInfo);
    const liteLlmGroup = lookup(joinUrl(root, 'model_group/info')).then(readLiteLlmModelGroupInfo);

    const llamaCpp = (async () => {
        const records = new Map();
        if (routerMode) {
            const loaded = entries.filter(entry => entry.status?.value === 'loaded' && typeof entry.id === 'string')
                .slice(0, LLAMACPP_PROPS_MAX_MODELS);
            const answers = await Promise.all(loaded.map(entry => lookup(joinUrl(root, 'props', { model: entry.id }))));
            loaded.forEach((entry, index) => { if (answers[index]) records.set(entry.id, readLlamaCppProps(answers[index])); });
        } else if (ids.length === 1) {
            const answer = await lookup(joinUrl(root, 'props'));
            if (answer) records.set(ids[0], readLlamaCppProps(answer));
        }
        return records;
    })();

    const ollama = (async () => {
        const records = new Map();
        const tags = await lookup(joinUrl(root, 'api/tags'));
        if (!Array.isArray(tags?.models)) return records;
        const wanted = ids.slice(0, OLLAMA_SHOW_MAX_MODELS);
        const answers = await mapLimited(wanted, OLLAMA_SHOW_CONCURRENCY, id => lookup(joinUrl(root, 'api/show'), { method: 'POST', body: { model: id } }));
        wanted.forEach((id, index) => { if (answers[index]) records.set(id, readOllamaShow(answers[index])); });
        return records;
    })();

    const settled = await Promise.allSettled([detailed, liteLlmInfo, liteLlmGroup, llamaCpp, ollama]);
    return settled.map(result => (result.status === 'fulfilled' && result.value instanceof Map ? result.value : new Map()));
}

/**
 * Adds a capability record under CAPABILITY_RECORD_KEY to each entry of a Custom /models answer.
 * Never throws and never makes the status check fail: whatever cannot be learnt stays unreported.
 */
export async function attachCustomCapabilities({ models, baseUrl, handle, secretId, apiKey, headers = {}, fetch: fetchImpl, signal, force = false }) {
    try {
        if (!Array.isArray(models)) return;
        const entries = models.filter(entry => isPlainObject(entry) && typeof entry.id === 'string' && entry.id);
        if (!entries.length) return;
        const key = cacheKey({ baseUrl, handle, secretId, apiKey, headers });
        const fetchedAt = Date.now();
        const reports = listReportsCapabilities(entries);
        const listPartials = new Map(entries.map(entry => [entry.id, readModelListEntry(entry, { listReportsReasoning: reports.reasoning })]));

        let lookups = [];
        const cached = force ? null : readCache(key);
        if (!reports.samplers && !reports.reasoning && !cached) {
            const base = normaliseBaseUrl(baseUrl);
            if (base) {
                const budget = AbortSignal.timeout(CAPABILITY_LOOKUP_BUDGET_MS);
                const lookupSignal = signal ? AbortSignal.any([signal, budget]) : budget;
                const lookup = createLookup({ base: new URL(`${base}/`), apiKey, headers, fetchImpl: fetchImpl || fetch, signal: lookupSignal });
                lookups = await runLookups({ entries, base: new URL(`${base}/`), lookup });
            }
        }

        const records = new Map();
        for (const entry of entries) {
            const fromCache = cached?.records.get(entry.id);
            const record = fromCache && !reports.samplers && !reports.reasoning
                ? fromCache
                : mergeCapabilityRecords(entry.id, [listPartials.get(entry.id), ...lookups.map(map => map.get(entry.id))], fetchedAt);
            records.set(entry.id, record);
            entry[CAPABILITY_RECORD_KEY] = structuredClone(record);
        }
        if (!cached || reports.samplers || reports.reasoning) {
            const anything = [...records.values()].some(recordReportsSomething);
            writeCache(key, records, anything ? CAPABILITY_CACHE_TTL_MS : CAPABILITY_NEGATIVE_TTL_MS);
        }
    } catch (error) {
        console.warn('Custom endpoint capability lookup skipped:', error?.message ?? error);
    }
}

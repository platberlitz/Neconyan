import { Readable } from 'node:stream';
import { nearestSupportedEffort } from '../../../public/scripts/model-capability-discovery.js';
import { REASONING_REPLAY_KEYS } from '../../../public/scripts/custom-reasoning-protocol.js';
import { cleanProviderData, cleanProviderText } from '../../provider-error-cleaner.js';

export const DROPPED_PARAMETERS_HEADER = 'X-Neconyan-Dropped-Parameters';
export const MAX_PARAMETER_RESENDS = 3;
const MAX_REMEMBERED = 500;
const REMEMBER_FOR_MS = 24 * 60 * 60 * 1000;
const MAX_MESSAGE_LENGTH = 4000;

// A range or type complaint ('temperature must be <= 1') is the user's to fix, so only wording that refuses the parameter counts.
const REFUSAL = /unsupported (?:parameter|value|argument|field)|not (?:\w+ )?support(?:ed)?\b|n't support|unknown (?:parameter|name|field|argument)|unrecogni[sz]ed|unexpected (?:keyword|parameter|field|argument)|extra inputs? (?:is|are) not permitted|not permitted|not allowed|cannot find field|deprecated for|only be set to|cannot both|cannot be (?:specified|set|used)|must be verified/i;

/** Parameters a request can lose without changing what it asks for. `loose` names are plain enough to match outside quotes. */
const PARAMETERS = [
    { id: 'temperature', names: ['temperature'], paths: [['temperature'], ['generationConfig', 'temperature']], loose: true },
    { id: 'top_p', names: ['top_p', 'topP'], paths: [['top_p'], ['generationConfig', 'topP']], loose: true },
    { id: 'top_k', names: ['top_k', 'topK'], paths: [['top_k'], ['generationConfig', 'topK']], loose: true },
    ...['min_p', 'top_a', 'typical_p', 'repetition_penalty', 'logit_bias'].map(id => ({ id, names: [id], paths: [[id]], loose: true })),
    { id: 'frequency_penalty', names: ['frequency_penalty', 'frequencyPenalty'], paths: [['frequency_penalty']], loose: true },
    { id: 'presence_penalty', names: ['presence_penalty', 'presencePenalty'], paths: [['presence_penalty']], loose: true },
    { id: 'logprobs', names: ['logprobs', 'top_logprobs'], paths: [['logprobs'], ['top_logprobs']], loose: true },
    { id: 'seed', names: ['seed'], paths: [['seed'], ['generationConfig', 'seed']] },
    { id: 'stop', names: ['stop', 'stop_sequences', 'stopSequences'], paths: [['stop'], ['stop_sequences'], ['generationConfig', 'stopSequences']] },
    { id: 'verbosity', names: ['verbosity', 'text.verbosity'], paths: [['verbosity'], ['text', 'verbosity']] },
    { id: 'reasoning.summary', names: ['reasoning.summary', 'summary'], paths: [['reasoning', 'summary']] },
    { id: 'include', names: ['include', 'reasoning.encrypted_content'], paths: [['include']] },
    { id: 'thinking.display', names: ['thinking.display', 'thinking.adaptive.display', 'thinking.enabled.display', 'display'], paths: [['thinking', 'display']] },
    { id: 'include_thoughts', names: ['include_thoughts', 'includeThoughts'], paths: [['generationConfig', 'thinkingConfig', 'includeThoughts']], loose: true },
    ...REASONING_REPLAY_KEYS.map(id => ({ id, names: [id], replay: true, loose: true })),
];
/** Names an endpoint may use when it refuses fields Neconyan added to ask for thoughts. */
const AUTOMATIC_NAMES = ['extra_body', 'google', 'thinking_config', 'include_thoughts', 'include_reasoning', 'thinking', 'reasoning'];
const EFFORT_PATHS = [['reasoning_effort'], ['reasoning', 'effort'], ['output_config', 'effort'], ['generationConfig', 'thinkingConfig', 'thinkingLevel']];
const EFFORT_WORDS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];

const remembered = new Map();

export function clearProviderRejections() {
    remembered.clear();
}

function readPath(body, path) {
    return path.reduce((value, key) => value?.[key], body);
}

function deletePath(body, path) {
    const parent = readPath(body, path.slice(0, -1));
    if (!parent || parent[path.at(-1)] === undefined) return false;
    delete parent[path.at(-1)];
    if (path.length > 1 && !Object.keys(parent).length) deletePath(body, path.slice(0, -1));
    return true;
}

function readError(text) {
    let data;
    try { data = JSON.parse(text); } catch { return { message: String(text), param: '' }; }
    const error = (Array.isArray(data) ? data[0] : data)?.error ?? data;
    const message = [error?.message, error?.metadata?.raw, data?.message, data?.detail, error]
        .filter(value => value !== undefined && value !== null)
        .map(value => typeof value === 'string' ? value : JSON.stringify(value));
    return { message: message.join('\n'), param: typeof error?.param === 'string' ? error.param : '' };
}

function escapeRegex(value) {
    return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function mentions(message, name, loose) {
    const escaped = escapeRegex(name);
    return loose
        ? new RegExp(`(?<![\\w.])${escaped}(?![\\w])`).test(message)
        : new RegExp(`["'\`]${escaped}["'\`]|(?:^|\\n)\\s*${escaped}\\s*:|parameter:?\\s+${escaped}\\b`).test(message);
}

function removeReplay(body, key) {
    let removed = false;
    for (const message of Array.isArray(body.messages) ? body.messages : []) {
        for (const holder of [message, ...(Array.isArray(message?.tool_calls) ? message.tool_calls : [])]) {
            if (holder && holder[key] !== undefined) {
                delete holder[key];
                removed = true;
            }
        }
    }
    return removed;
}

function removeParameter(body, id, { protectedKeys, automaticKeys }) {
    if (id.startsWith('auto:')) {
        const key = id.slice(5);
        if (!automaticKeys.has(key) || body[key] === undefined) return false;
        delete body[key];
        return true;
    }
    const parameter = PARAMETERS.find(item => item.id === id);
    if (!parameter) return false;
    if (parameter.replay) return removeReplay(body, id);
    return parameter.paths.filter(path => !protectedKeys.has(path[0])).map(path => deletePath(body, path)).some(Boolean);
}

/**
 * The one parameter a provider refused, out of those the request carried.
 * @param {string} text Provider error reply
 * @param {object} body Request body that was sent; the parameter is removed from it
 * @param {{ protectedKeys?: Set<string>, automaticKeys?: Set<string> }} [options] Keys the user wrote, and keys Neconyan added by itself
 * @returns {string|null} Parameter id, or null when nothing was removed
 */
export function removeRejectedParameter(text, body, { protectedKeys = new Set(), automaticKeys = new Set() } = {}) {
    const { message, param } = readError(text);
    if (!message || message.length > MAX_MESSAGE_LENGTH || !REFUSAL.test(message)) return null;
    const options = { protectedKeys, automaticKeys };
    if (/cannot both/i.test(message) && mentions(message, 'temperature', true) && mentions(message, 'top_p', true)) {
        return removeParameter(body, 'top_p', options) ? 'top_p' : null;
    }
    const named = PARAMETERS.filter(item => param && item.names.includes(param));
    // A reply that names its parameter in `param` is taken at its word.
    const matches = param && !AUTOMATIC_NAMES.includes(param.split('.')[0]) ? named
        : [...named, ...PARAMETERS.filter(item => item.names.some(name => mentions(message, name, item.loose)))];
    for (const { id } of matches) {
        if (removeParameter(body, id, options)) return id;
    }
    const automatic = AUTOMATIC_NAMES.some(name => param.split('.')[0] === name || mentions(message, name, name.includes('_')));
    if (automatic) {
        for (const key of automaticKeys) {
            if (removeParameter(body, `auto:${key}`, options)) return `auto:${key}`;
        }
    }
    return null;
}

/** Lowers a refused reasoning level to the nearest one the provider's own message lists. Background work only. */
export function lowerRejectedEffort(text, body) {
    const { message, param } = readError(text);
    if (message.length > MAX_MESSAGE_LENGTH || !/effort|thinking_?level/i.test(`${param} ${message}`)) return null;
    const path = EFFORT_PATHS.find(candidate => typeof readPath(body, candidate) === 'string');
    if (!path) return null;
    const sent = readPath(body, path);
    const listed = message.slice(message.search(/support|expected|must be|one of|input should be|allowed|valid/i));
    const levels = EFFORT_WORDS.filter(word => word !== sent && new RegExp(`["'\`]${word}["'\`]`).test(listed));
    if (levels.length < 2) return null;
    const canonical = value => value === 'minimal' ? 'min' : value;
    const nearest = nearestSupportedEffort(canonical(sent), levels.map(canonical));
    if (!nearest || nearest === canonical(sent)) return null;
    readPath(body, path.slice(0, -1))[path.at(-1)] = nearest === 'min' ? 'minimal' : nearest;
    return { requested: canonical(sent), sent: nearest };
}

function recall(key) {
    const entry = remembered.get(key);
    if (!entry) return [];
    if (entry.expires < Date.now()) {
        remembered.delete(key);
        return [];
    }
    return [...entry.ids];
}

function remember(key, id) {
    const ids = new Set(recall(key)).add(id);
    remembered.delete(key);
    remembered.set(key, { ids, expires: Date.now() + REMEMBER_FOR_MS });
    while (remembered.size > MAX_REMEMBERED) remembered.delete(remembered.keys().next().value);
}

/** The refusal's body was already read to inspect it, so callers get the same text again. */
function replayResponse(response, headers, text) {
    return {
        ok: false, status: response.status, statusText: response.statusText, url: response.url, headers,
        body: Readable.from([Buffer.from(text)]),
        text: async () => text,
        json: async () => JSON.parse(text),
        arrayBuffer: async () => new Uint8Array(Buffer.from(text)).buffer,
    };
}

/**
 * Wraps a provider fetch so no key it quotes in an error reaches a log, a job or a screen. Goes outside any wrapper that reads
 * the refusal to decide on a retry. A streamed reply is cleaned by forwardFetchResponse instead.
 * @param {import('express').Request} request Request whose account's keys are hidden
 * @param {Function} fetchProvider Fetch to wrap
 */
export function withCleanProviderErrors(request, fetchProvider) {
    return async (...args) => {
        const response = await fetchProvider(...args);
        if (!response?.ok && typeof response?.text === 'function') {
            const body = await response.text().catch(error => {
                if (error?.name === 'AbortError' || args[1]?.signal?.aborted) throw error;
                // The connection broke off inside the refusal. Its status still says what went wrong.
                return '';
            });
            const text = cleanProviderText(request, body);
            const { status, statusText, url } = response;
            return replayResponse({ status, statusText: cleanProviderText(request, statusText), url }, response.headers ?? new Map(), text);
        }
        if (typeof response?.json === 'function') {
            // Some providers answer 200 with an error inside.
            const json = response.json.bind(response);
            response.json = async () => cleanProviderData(request, await json());
        }
        return response;
    };
}

/**
 * Wraps a provider fetch so a refused optional parameter costs a resend instead of the reply.
 * Only a 400 or 422 that names a parameter the request carried is resent, without that parameter
 * and at most three times. Such an answer holds no reply content, so nothing is generated twice.
 * @param {Function} fetchProvider Fetch to wrap
 * @param {object} options Options
 * @param {string} options.scope Account, provider and model the lesson applies to
 * @param {Set<string>} [options.protectedKeys] Top-level keys the user wrote
 * @param {Set<string>} [options.automaticKeys] Top-level keys Neconyan added; read when a request is sent
 * @param {boolean} [options.lowerEffort] Whether a refused reasoning level may be lowered
 * @param {(ids: string[]) => void} [options.onDropped] Told which parameters were left out
 * @param {(change: { requested: string, sent: string }) => void} [options.onLowered] Told about a lowered level
 */
export function withParameterResend(fetchProvider, { scope, protectedKeys = new Set(), automaticKeys = new Set(), lowerEffort = false, onDropped, onLowered }) {
    return async (url, config) => {
        if (String(config?.method).toUpperCase() !== 'POST' || typeof config.body !== 'string') return fetchProvider(url, config);
        let body;
        try { body = JSON.parse(config.body); } catch { return fetchProvider(url, config); }
        const options = { protectedKeys, automaticKeys };
        const key = `${scope}|${String(url).split('?')[0]}`;
        const dropped = recall(key).filter(id => removeParameter(body, id, options));
        const report = () => { if (dropped.length) onDropped?.([...dropped]); };
        report();
        let request = dropped.length ? { ...config, body: JSON.stringify(body) } : config;
        for (let resends = 0; ; resends++) {
            const response = await fetchProvider(url, request);
            if (![400, 422].includes(response?.status) || typeof response.text !== 'function' || resends >= MAX_PARAMETER_RESENDS) return response;
            const text = await response.text();
            const lowered = lowerEffort ? lowerRejectedEffort(text, body) : null;
            const id = lowered ? null : removeRejectedParameter(text, body, options);
            if (!lowered && !id) {
                const headers = new Map(typeof response.headers?.entries === 'function' ? response.headers.entries() : []);
                headers.delete('content-encoding');
                headers.delete('content-length');
                return replayResponse(response, headers, text);
            }
            if (lowered) {
                onLowered?.(lowered);
            } else {
                console.info(`The provider refused '${id.replace(/^auto:/, '')}'. Sending the request again without it.`);
                remember(key, id);
                dropped.push(id);
                report();
            }
            request = { ...config, body: JSON.stringify(body) };
        }
    };
}

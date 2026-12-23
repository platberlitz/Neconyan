import path from 'node:path';
import fetch from 'node-fetch';
import { CHAT_COMPLETION_SOURCES } from '../constants.js';
import { readJsonShared } from '../mewmory/store.js';
import { resolveModelProfile } from '../mewmory/connection-profiles.js';
import { resolveDecisionUrl, validateDecisionModel, validateEndpoint } from '../mewmory/models.js';
import { readSecret, replaceSecret, SECRET_KEYS } from '../endpoints/secrets.js';
import { requestDecisionBatches } from '../decision-batches.js';
import { readArtifact, writeArtifact } from '../jobs/artifacts.js';
import { defaultDecisionThreshold, effectiveDecisionMode, JEV_DECISION_PRESETS } from '../../public/scripts/mewmory/jev-presets.js';
import { normalizeNaturalSettings } from '../../public/scripts/world-info-natural.js';
import { buildNaturalChooserMessages, buildNaturalDecisionPayload, NATURAL_CHOOSER_LIMITS, NATURAL_CHOOSER_VERSION,
    parseNaturalChooserReply, parseNaturalDecisionReply } from '../../public/scripts/world-info-natural-chooser.js';
import { uiText } from '../../public/scripts/ui-text.js';
import { formatLocaleSlots } from '../../public/scripts/localization-format.js';

export const NATURAL_CHOICE_ARTIFACT = 'roleplay-natural-choice';

const PROFILE_ALIASES = { oai: 'openai', google: 'makersuite' };
const CHAT_SOURCES = new Set(Object.values(CHAT_COMPLETION_SOURCES));
// Main connections the server can call with nothing more than a source, a model and an address.
const SIMPLE_MAIN_SOURCES = new Set(['openai', 'openrouter', 'custom', 'claude', 'makersuite', 'mistralai', 'deepseek', 'xai',
    'groq', 'nanogpt', 'cohere', 'perplexity', 'moonshot', 'fireworks', 'electronhub', 'aimlapi', 'pollinations', 'cometapi', 'chutes']);
const DECISION_KEYS = [
    [/(^|\.)openrouter\.ai$/i, SECRET_KEYS.OPENROUTER],
    [/(^|\.)nano-gpt\.com$/i, SECRET_KEYS.NANOGPT],
];

function unavailable(message) {
    return Object.assign(new Error(message), { status: 409, reason: 'unavailable' });
}

function isLocalHost(hostname) {
    return ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(String(hostname).toLowerCase());
}

function decisionModel({ url, model, key, threshold }) {
    const resolved = validateEndpoint(url, { allowRemote: true, localOnly: false });
    validateDecisionModel(resolved, model);
    return { protocol: 'decision', url: resolved, model, key: key || '', threshold };
}

// Keys saved in Natural activation live in their own server-only slot, one per service, so
// saving one never changes the key the account's main connection uses.
function naturalKeySlot(hostname) {
    return `natural_decision_${hostname.toLowerCase()}`;
}

function accountKey(directories, hostname) {
    const match = DECISION_KEYS.find(([pattern]) => pattern.test(hostname));
    return match ? readSecret(directories, match[1]) : '';
}

function presetKey(directories, endpoint) {
    const { hostname } = new URL(endpoint);
    if (isLocalHost(hostname)) return '';
    const key = readSecret(directories, naturalKeySlot(hostname)) || accountKey(directories, hostname);
    if (!key) throw unavailable(formatLocaleSlots(uiText('Save an API key for ${0} under Decision preset in Natural activation before \'Let AI choose\' can use this model.'), hostname));
    return key;
}

/**
 * Saves, removes or only reports the key a decision preset uses. The key itself is never returned.
 * @param {object} directories
 * @param {unknown} presetId
 * @param {string} [key] A key to save, '' to remove the saved one, undefined to leave it alone.
 * @returns {{ host: string, needed: boolean, source: 'own' | 'account' | '' } | null} null for an unknown preset.
 */
export function updateNaturalDecisionKey(directories, presetId, key) {
    const preset = JEV_DECISION_PRESETS.find(item => item.id === presetId);
    if (!preset) return null;
    const { hostname } = new URL(preset.endpoint);
    if (isLocalHost(hostname)) return { host: hostname, needed: false, source: '' };
    const slot = naturalKeySlot(hostname);
    if (key !== undefined) replaceSecret(directories, slot, key);
    const source = readSecret(directories, slot) ? 'own' : accountKey(directories, hostname) ? 'account' : '';
    return { host: hostname, needed: true, source };
}

/**
 * Which model 'Let AI choose' calls for these settings. A connection the server cannot call on
 * its own (a Text Completion profile or main connection) returns `useExistingConnection`, so the
 * browser sends the request through its own connection instead.
 * @param {object} directories
 * @param {unknown} value Natural activation settings.
 */
export function resolveNaturalModel(directories, value) {
    const settings = normalizeNaturalSettings(value);
    const saved = readJsonShared(path.join(directories.root, 'settings.json'), {});
    if (settings.modelSource === 'decision') {
        const preset = JEV_DECISION_PRESETS.find(item => item.id === settings.decisionPreset);
        if (!preset) throw unavailable(uiText('Choose a decision model for \'Let AI choose\' in Natural activation.'));
        return decisionModel({ url: preset.endpoint, model: preset.model, key: presetKey(directories, preset.endpoint),
            threshold: preset.threshold ?? defaultDecisionThreshold(preset.model) });
    }
    if (settings.modelSource === 'profile') {
        if (!settings.profileId) throw unavailable(uiText('Choose a connection profile for \'Let AI choose\' in Natural activation.'));
        const profile = saved.extension_settings?.connectionManager?.profiles?.find(item => item?.id === settings.profileId);
        if (!profile) throw unavailable(uiText('The connection profile chosen for \'Let AI choose\' no longer exists. Choose another one in Natural activation.'));
        if (!CHAT_SOURCES.has(PROFILE_ALIASES[profile.api] || profile.api)) return { useExistingConnection: true };
        let connection;
        try {
            connection = resolveModelProfile(directories, settings.profileId, false, '');
        } catch (error) {
            throw unavailable(formatLocaleSlots(uiText('The connection profile chosen for \'Let AI choose\' cannot be used: ${0}'), error.message));
        }
        if (effectiveDecisionMode({ model: connection.model, endpoint: connection.endpoint }) === 'decision') {
            const key = connection.payload.reverse_proxy ? connection.payload.proxy_password
                : connection.secretId || connection.api !== 'custom' ? readSecret(directories, connection.secretType, connection.secretId) : '';
            return decisionModel({ url: resolveDecisionUrl(connection.endpoint, connection), model: connection.model, key,
                threshold: defaultDecisionThreshold(connection.model) });
        }
        return { protocol: 'chat', model: connection.model, payload: { ...connection.payload },
            anonymousCustom: connection.api === 'custom' && !connection.secretId };
    }
    if (saved.main_api !== 'openai') return { useExistingConnection: true };
    const active = saved.oai_settings ?? {};
    const source = active.chat_completion_source;
    const model = String(saved.active_generation?.model ?? '').trim();
    if (!SIMPLE_MAIN_SOURCES.has(source) || saved.active_generation?.source !== source) return { useExistingConnection: true };
    if (!model) throw unavailable(uiText('Save a model for the main connection before \'Let AI choose\' uses it.'));
    const endpoint = active.reverse_proxy || (source === 'custom' ? active.custom_url : '');
    const secretId = source === 'custom' ? saved.selected_custom_endpoint_preset?.secretId || '' : '';
    if (effectiveDecisionMode({ model, endpoint }) === 'decision') {
        const key = active.reverse_proxy ? active.proxy_password : readSecret(directories, SECRET_KEYS[source.toUpperCase()], secretId || null);
        return decisionModel({ url: resolveDecisionUrl(endpoint, { api: source }), model, key, threshold: defaultDecisionThreshold(model) });
    }
    const payload = { chat_completion_source: source, model, stream: false,
        ...(secretId ? { secret_id: secretId } : {}),
        ...(source === 'custom' ? { custom_url: active.custom_url } : {}),
        ...(active.reverse_proxy ? { reverse_proxy: active.reverse_proxy, proxy_password: active.proxy_password || '' } : {}) };
    return { protocol: 'chat', model, payload, anonymousCustom: source === 'custom' && !secretId };
}

function failure(reason, message = '') {
    return { ok: false, reason, ...(message ? { message } : {}) };
}

/**
 * One bounded request: 128 output tokens, ten seconds, no retry. A failure is returned, not thrown.
 * @param {object} directories
 * @param {ReturnType<typeof resolveNaturalModel>} model
 * @param {ReturnType<typeof import('../../public/scripts/world-info-natural-chooser.js').buildNaturalChooserRequest>} request
 * @param {{ signal?: AbortSignal, timeoutMs?: number, fetchImpl?: typeof fetch, runBackend?: Function }} [options]
 */
export async function requestNaturalChoice(directories, model, request, { signal, timeoutMs = NATURAL_CHOOSER_LIMITS.timeoutMs,
    fetchImpl = fetch, runBackend } = {}) {
    const timeout = AbortSignal.timeout(timeoutMs);
    const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
    const stopped = () => signal?.aborted ? failure('cancelled') : timeout.aborted ? failure('timeout') : null;
    try {
        if (model.protocol === 'decision') {
            const body = { model: model.model, ...buildNaturalDecisionPayload(request) };
            const dispatch = async part => {
                combined.throwIfAborted();
                const response = await fetchImpl(model.url, { method: 'POST', redirect: 'error', size: 1024 * 1024, signal: combined,
                    headers: { 'Content-Type': 'application/json', ...(model.key ? { Authorization: `Bearer ${model.key}` } : {}) },
                    body: JSON.stringify(part) });
                if (!response.ok) throw Object.assign(new Error(formatLocaleSlots(uiText('The decision model returned HTTP ${0}.'), response.status)), { status: response.status });
                return response.json();
            };
            const data = await requestDecisionBatches(model.url, body, dispatch);
            const parsed = parseNaturalDecisionReply(data, request, model.threshold);
            return parsed.ok ? parsed : failure('invalid_reply', parsed.reason);
        }
        const run = runBackend ?? (await import('../endpoints/conversation-generation.js')).runBackendGeneration;
        const { extractGeneratedText } = await import('../endpoints/conversation-generation.js');
        const result = await run({ user: { directories }, headers: {} }, 'chat', {
            ...model.payload, messages: buildNaturalChooserMessages(request), max_tokens: NATURAL_CHOOSER_LIMITS.outputTokens, stream: false,
        }, { signal: combined, anonymousCustom: model.anonymousCustom === true });
        const parsed = parseNaturalChooserReply(extractGeneratedText(result), request);
        return parsed.ok ? parsed : failure('invalid_reply', parsed.reason);
    } catch (error) {
        return stopped() ?? failure(error?.reason === 'unavailable' ? 'unavailable' : 'request_failed', String(error?.message ?? ''));
    }
}

const ID = /^c([1-9]\d?)$/;

/**
 * Strictly checks a chooser request sent by the browser before anything is paid for.
 * @param {unknown} value
 */
export function isValidNaturalChooserRequest(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)
        || Object.keys(value).sort().join() !== 'candidates,fingerprint,maxEntries,messages,version') return false;
    const { version, messages, candidates, maxEntries, fingerprint } = value;
    if (version !== NATURAL_CHOOSER_VERSION || typeof fingerprint !== 'string' || !/^[a-f0-9]{14}$/.test(fingerprint)) return false;
    if (!Array.isArray(messages) || messages.length > NATURAL_CHOOSER_LIMITS.messages
        || messages.some(text => typeof text !== 'string')
        || messages.reduce((total, text) => total + text.length, 0) > NATURAL_CHOOSER_LIMITS.messageTokens * 4) return false;
    if (!Array.isArray(candidates) || !candidates.length || candidates.length > NATURAL_CHOOSER_LIMITS.candidates) return false;
    const keys = new Set();
    for (const [index, item] of candidates.entries()) {
        if (!item || typeof item !== 'object' || Object.keys(item).sort().join() !== 'id,key,preview,revision,title'
            || item.id !== `c${index + 1}` || !ID.test(item.id) || typeof item.key !== 'string' || !item.key || item.key.length > 1000
            || keys.has(item.key) || typeof item.title !== 'string' || item.title.length > NATURAL_CHOOSER_LIMITS.titleChars
            || typeof item.preview !== 'string' || item.preview.length > NATURAL_CHOOSER_LIMITS.maxPreviewChars
            || typeof item.revision !== 'string' || !/^[a-f0-9]{14}$/.test(item.revision)) return false;
        keys.add(item.key);
    }
    return Number.isSafeInteger(maxEntries) && maxEntries >= 1 && maxEntries <= Math.min(3, candidates.length);
}

/**
 * 'Let AI choose' inside a durable server reply. The outcome is saved before and after the
 * call, so a resumed or recovered job reuses the recorded choice and never calls again: an
 * outcome that was never recorded counts as a failure, and the reply goes ahead without it.
 * @param {{ directories: object, job: { id: string }, signal?: AbortSignal }} context
 * @param {unknown} settings Natural activation settings captured for this reply.
 * @param {object} request From buildNaturalChooserRequest.
 * @param {{ resolve?: typeof resolveNaturalModel, choose?: typeof requestNaturalChoice }} [options]
 */
export async function chooseNaturalLoreForJob(context, settings, request, { resolve = resolveNaturalModel, choose = requestNaturalChoice } = {}) {
    const { directories, job } = context;
    const record = value => writeArtifact(directories, job.id, NATURAL_CHOICE_ARTIFACT, { version: 1, fingerprint: request.fingerprint, ...value });
    const saved = readArtifact(directories, job.id, NATURAL_CHOICE_ARTIFACT);
    if (saved !== undefined) {
        if (saved?.version !== 1 || saved.fingerprint !== request.fingerprint) return failure('unknown_outcome');
        if (saved.status === 'chosen' && Array.isArray(saved.keys)) return { ok: true, keys: [...saved.keys] };
        if (saved.status === 'failed') return failure(saved.reason || 'request_failed');
        record({ status: 'failed', reason: 'unknown_outcome' });
        return failure('unknown_outcome');
    }
    let model;
    try {
        model = resolve(directories, settings);
    } catch (error) {
        record({ status: 'failed', reason: 'unavailable' });
        return failure('unavailable', String(error?.message ?? ''));
    }
    if (!model || model.useExistingConnection) {
        record({ status: 'failed', reason: 'unavailable' });
        return failure('unavailable');
    }
    record({ status: 'pending', model: { protocol: model.protocol, model: model.model } });
    const outcome = await choose(directories, model, request, { signal: context.signal });
    record(outcome.ok ? { status: 'chosen', keys: outcome.keys } : { status: 'failed', reason: outcome.reason });
    return outcome;
}

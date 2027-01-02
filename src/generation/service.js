import { classifyGenerationOutcome } from '../../public/scripts/generation-outcome.js';
import { mergeChatPresetSettings } from '../../public/scripts/chat-preset-request.js';
import { resolveProfileRequestOverrides } from '../../public/scripts/connection-profile-request.js';
import path from 'node:path';
import fetch from 'node-fetch';
import {
    buildGenerationRequestBody,
    extractGeneratedText,
    normalizeGenerationBackend,
    runBackendGeneration,
    runBackendRequest,
} from '../endpoints/conversation-generation.js';
import { handleChatCompletionsBias, handleChatCompletionsStatus, peekCustomRequestCapabilities, unsupportedReasoningMessage } from '../endpoints/backends/chat-completions.js';
import { updateJob } from '../jobs/store.js';
import { CAPABILITY_RECORD_KEY, resolveBackgroundReasoningEffort } from '../../public/scripts/model-capability-discovery.js';
import { customCredentialsWithheld } from '../../public/scripts/custom-credential-pairing.js';
import { fail, hash } from '../mewmory/core.js';
import { readJsonShared } from '../mewmory/store.js';
import { isDefiniteProviderRefusal, providerRefused, providerStep, providerNotDispatched, readArtifact, writeArtifact } from '../jobs/artifacts.js';
import { activeSamplerSnapshot, buildChatProfileRequest, getChatProfileContextLimit, resolveGenerationProfile } from './profiles.js';
import { buildTextProfileRequest, expandSavedMessageMacros } from './text-request.js';
import { prepareActiveRegex, applyActiveRegex } from './active-regex.js';
import { cleanGeneratedText, cleanScopedTextResponse, createRawPrompt, extractMessageFromData, extractJsonFromData, normalizeContentText, removePartialStops } from '../../public/scripts/generation-format.js';
import { createChatGenerationParameters, preserveClaudeReasoning } from '../../public/scripts/chat-provider-parameters.js';
import { REVERSE_PROXY_SUPPORTED_SOURCES, resolveChatReasoningEffort, resolveCustomStoppingStrings } from '../../public/scripts/chat-request-controls.js';
import { checkChatReasoningEffort, getCustomFallbackEfforts, getNativeReasoningRoute } from '../../public/scripts/chat-reasoning-capabilities.js';
import { normalizeReasoningEffort } from '../reasoning-effort.js';
import { getConfigValue } from '../util.js';
import { applyClaudeModelParameterConstraints, buildChatCompletionSamplerMetadata } from '../../public/scripts/openai-model-capabilities.js';
import { getNanoGptServiceTiers, isNanoGptPayg } from '../../public/scripts/service-tiers.js';
import { createMacroEnvironment, speakerMacroNames } from '../macros/index.js';
import { runLegacyProfile } from './legacy-request.js';
import { notifyPromptReady } from './prompt-ready.js';
import { validFunctionTools } from '../../public/scripts/chat-input-capabilities.js';
import { reasoningOnlyResult, separateConfiguredReasoning } from './reasoning-only-result.js';

import { CUSTOM_API_FORMATS, getChatProtocolSource } from '../../public/scripts/custom-api-format.js';
import { getMaterialApiFormat } from './material-protocol.js';
import { uiText } from '../../public/scripts/ui-text.js';
import { jobFeature, materialPresetName } from '../usage/features.js';

const REASONING_STEP_DOWN_FIELD = 'neconyan_reasoning_step_down';
const transportFields = ['proxy_password', 'custom_include_headers', 'custom_include_body', 'reverse_proxy', 'custom_url', 'api_server', 'azure_base_url'];
const withoutTransport = payload => Object.fromEntries(Object.entries(payload).filter(([key]) => !transportFields.includes(key)));
// Saved provider results are hashed as plain JSON, so a blank model is left out rather than stored as undefined.
const modelField = model => (model ? { model } : {});
function restoreTransport(payload, material) {
    const active = material.kind === 'active';
    const settings = mergeChatPresetSettings(material.active, material.preset);
    // A saved profile carries its own headers and body additions. The active connection's
    // belong to a different server and must never be sent to the profile's.
    const { overrides } = active ? { overrides: {} } : resolveProfileRequestOverrides(material.profile ?? {}, {}, material.preset);
    const fromPreset = key => (material.preset && Object.hasOwn(material.preset, key) ? settings[key] : undefined);
    return { ...payload, ...Object.fromEntries(transportFields.flatMap(key => {
        const value = key === 'reverse_proxy' || key === 'proxy_password' ? material.proxy?.[key]
            : key === 'api_server' ? material.active?.api_server
                : active ? settings[key]
                    : key === 'custom_url' ? material.profile?.['api-url']
                        : overrides[key] ?? fromPreset(key);
        return value === undefined ? [] : [[key, value]];
    })) };
}

/**
 * Run one provider request on behalf of a job. This is the same
 * server transport the Conversation API uses. Callers supply an already-built
 * request; saved chat profiles use runChatProfile below.
 */
export async function runTextGeneration({ context, backend, payload, signal, anonymousCustom = false, boundProfile = false, fetch: fetchImpl, validatePrompt, beforeDispatch, onStream, idleTimeoutMs, jobType, usagePreset } = {}) {
    if (!context?.directories) throw Object.assign(new Error('A generation context is required.'), { status: 400, code: 'GENERATION_CONTEXT_MISSING' });
    if (!payload || typeof payload !== 'object' || Object.keys(payload).length === 0) {
        throw Object.assign(new Error('A generation payload is required.'), { status: 400, code: 'GENERATION_PAYLOAD_MISSING' });
    }
    const resolvedBackend = normalizeGenerationBackend(backend);
    const request = {
        user: { profile: { handle: context.owner }, directories: context.directories },
        headers: {},
        usageLabel: { feature: jobFeature(jobType ?? context.job?.type), preset: usagePreset },
    };
    let validationError;
    const send = validatePrompt && payload.chat_completion_source === 'custom' ? async (url, options) => {
        try {
            await validatePrompt(JSON.parse(options.body));
            // Custom sources only reach this wrapper, so this is their last
            // source check before the network request. Mark a refusal here as
            // pre-dispatch so the job never records an uncertain paid call.
            await beforeDispatch?.();
        } catch (error) { validationError = providerNotDispatched(error); throw validationError; }
        return (fetchImpl || fetch)(url, options);
    } : fetchImpl;
    let response;
    const startedAt = Date.now();
    let reasoningFinishedAt = null;
    let hasReasoning = false;
    const observe = value => {
        hasReasoning ||= Boolean(value.reasoning);
        if (value.text && reasoningFinishedAt === null) reasoningFinishedAt = Date.now();
        onStream?.({ ...value, gen_started: new Date(startedAt).toISOString(),
            reasoning_duration: hasReasoning ? Math.max(0, (reasoningFinishedAt ?? Date.now()) - startedAt) : undefined,
            reasoning_finished: hasReasoning && reasoningFinishedAt !== null });
    };
    try {
        response = await runBackendGeneration(request, resolvedBackend, payload, { signal, fetch: send, anonymousCustom, boundProfile, onStream: observe, idleTimeoutMs });
    } catch (error) {
        if (validationError) throw validationError;
        throw isDefiniteProviderRefusal(error?.providerStatus) ? providerRefused(error) : error;
    }
    if (response == null) throw Object.assign(new Error(uiText('The AI service ended the reply before it was finished.')), { status: 502 });
    const text = resolvedBackend === 'text'
        ? normalizeContentText(typeof response === 'string' ? response : response?.choices?.[0]?.text ?? response?.choices?.[0]?.message?.content ?? response?.content ?? response?.response ?? response?.[0]?.content ?? '', { excludeReasoning: true })
        : extractMessageFromData(response, 'openai', { excludeReasoning: true })
            || normalizeContentText(response?.content ?? response?.response, { excludeReasoning: true });
    return { response, text, ...(classifyGenerationOutcome(response) ? { outcome: classifyGenerationOutcome(response) } : {}), timing: { gen_started: new Date(startedAt).toISOString(), gen_finished: new Date(Date.now()).toISOString(),
        ...(hasReasoning ? { reasoning_duration: Math.max(0, (reasoningFinishedAt ?? Date.now()) - startedAt) } : {}) } };
}

export { buildGenerationRequestBody, extractGeneratedText, normalizeGenerationBackend };

/** Check browser-only requirements before accepting input or uploading its files. */
export async function validateActiveGenerationContext(material, macroEnvironment, messages = [], rawOptions = {}, { maxTokens = 1, groupNames = [], ephemeralStops = [], preparedText, preparedMessages = false, fillRuleNames, replyIsData } = {}) {
    if (material.kind !== 'active') return;
    const isolated = macroEnvironment?.fork ? macroEnvironment.fork() : createMacroEnvironment(macroEnvironment || {});
    isolated.extra.powerUser = { ...material.power, instruct: material.instruct || material.power.instruct || {},
        context: material.context || material.power.context || {}, sysprompt: material.power.sysprompt || {} };
    Object.assign(isolated.extra, {
        mainApi: material.backend === 'text' ? 'textgenerationwebui' : 'openai',
        getMaxResponseTokens: () => maxTokens,
        getMaxContextTokens: () => material.contextLimit || material.active.openai_max_context,
        getMaxPromptTokens: () => (material.contextLimit || material.active.openai_max_context) - maxTokens,
    });
    if (material.backend === 'text') {
        await buildTextProfileRequest({}, material, structuredClone(messages), maxTokens, { macroEnvironment: isolated, rawOptions, groupNames, ephemeralStops,
            userName: isolated.names.user, characterName: isolated.names.char, validateOnly: true, captureCleanupStops: () => {}, preparedText });
    } else {
        const substitute = value => isolated.evaluate(value, { legacy: !material.power.experimental_macro_engine, strictCapabilities: true });
        const prompt = preparedMessages ? structuredClone(messages) : createRawPrompt(structuredClone(messages), 'openai', rawOptions.instructOverride, rawOptions.quietToLoud,
            rawOptions.systemPrompt, rawOptions.prefill, { instruct: material.power.instruct, context: material.power.context,
                name1: isolated.names.user, name2: isolated.names.char, selectedGroup: groupNames.length > 0, substitute });
        const settings = { ...material.active, openai_max_tokens: rawOptions.preserveReasoningBudget ? material.active.openai_max_tokens : maxTokens };
        if (Number.isFinite(rawOptions.temperature)) settings.temp_openai = rawOptions.temperature;
        if (typeof rawOptions.reasoningEffort === 'string') settings.reasoning_effort = rawOptions.reasoningEffort;
        // Exercise the shared formatter's actual stop passes without catalogue or tokeniser requests.
        await createChatGenerationParameters(settings, material.profile.model, 'quiet', prompt, {
            getReasoningRoute: () => getNativeReasoningRoute(settings, { googleApiVersion: settings.chat_completion_source === 'makersuite' ? getConfigValue('gemini.apiVersion', 'v1beta') : undefined }),
            appendReasoning: value => value, userName: isolated.names.user, characterName: isolated.names.char,
            getGroupNames: () => groupNames, getLogitBias: () => ({}),
            getStoppingStrings: limit => resolveCustomStoppingStrings(material.power, substitute, ephemeralStops, limit),
            getIncludeReasoning: () => Boolean(settings.show_thoughts || settings.auto_append_reasoning_tags),
            getReasoningEffort: metadata => resolveChatReasoningEffort(settings, material.profile.model, undefined, metadata,
                getNativeReasoningRoute(settings, { googleApiVersion: settings.chat_completion_source === 'makersuite' ? getConfigValue('gemini.apiVersion', 'v1beta') : undefined })),
            getVerbosity: () => settings.verbosity === 'auto' ? undefined : settings.verbosity,
            canPerformToolCalls: () => false, registerTools: async () => {},
            reverseProxySources: REVERSE_PROXY_SUPPORTED_SOURCES, validateReverseProxy: () => {},
            getAssistantPrefill: () => '', getServiceTier: () => settings.nanogpt_service_tier,
            getSamplerMetadata: () => settings.model_sampler_metadata,
        }, { jsonSchema: rawOptions.jsonSchema, cacheScope: rawOptions.cacheScope });
        resolveCustomStoppingStrings(material.power, substitute, ephemeralStops);
    }
    if (!rawOptions.jsonSchema && !replyIsData) prepareActiveRegex(material, macroEnvironment, fillRuleNames);
}

// A Custom catalogue lives at the connection's own URL, read with its own headers and key.
// Without them the status check had no URL to read, so profile jobs never saw a Custom catalogue.
function customStatusBody(material) {
    const body = { chat_completion_source: material.source, secret_id: material.profile?.['secret-id'] };
    if (material.source !== 'custom') return body;
    const { custom_url, custom_include_headers, reverse_proxy } = restoreTransport(body, material);
    const apiFormat = getMaterialApiFormat(material);
    const format = apiFormat === CUSTOM_API_FORMATS.CHAT ? {} : { custom_api_format: apiFormat };
    // The active connection may hold an address nobody has pressed Connect for; its saved key and headers stay home.
    if (material.kind === 'active' && customCredentialsWithheld({ ...material.active, custom_url })) {
        return { chat_completion_source: material.source, custom_url, custom_anonymous: true, ...format };
    }
    return { ...body, custom_url, custom_include_headers, reverse_proxy, ...format };
}

const anonymousCustomStatus = body => body.chat_completion_source === 'custom' && !body.secret_id && !body.reverse_proxy;

/** Read model capabilities using the captured account connection and its selected key. */
export async function fetchChatProfileModels({ context, material, signal, fetch: fetchImpl, timeoutMs = 10000 }) {
    const controller = new AbortController();
    const abort = () => controller.abort(signal.reason);
    signal?.addEventListener('abort', abort, { once: true });
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    timeout.unref();
    try {
        if (signal?.aborted) abort();
        const body = customStatusBody(material);
        const status = await runBackendRequest({ user: { profile: { handle: context.owner }, directories: context.directories }, headers: {} },
            handleChatCompletionsStatus, body,
            { signal: controller.signal, fetch: fetchImpl, boundProfile: true, anonymousCustom: anonymousCustomStatus(body) });
        if (!Array.isArray(status?.data)) fail('The profile’s model catalogue is unavailable.', 502);
        return status.data;
    } finally {
        clearTimeout(timeout);
        signal?.removeEventListener('abort', abort);
    }
}

const CUSTOM_CAPABILITY_FAILURE_MS = 5 * 60 * 1000;
const customCapabilityFailures = new Map();
const reportsCapabilities = record => Array.isArray(record?.reasoning?.efforts) || typeof record?.reasoning?.mandatory === 'boolean'
    || Array.isArray(record?.samplers?.parameters);

/**
 * What a Custom endpoint reported for one model, read from the capability cache
 * or from one short catalogue read. Null when it reported nothing or could not be read.
 */
async function readCustomCapabilityRecord({ context, material, model, signal, fetch: fetchImpl }) {
    const body = { ...customStatusBody(material), model };
    if (!body.custom_url || !model) return null;
    const request = { user: { profile: { handle: context.owner }, directories: context.directories }, anonymousCustom: anonymousCustomStatus(body) };
    const cached = peekCustomRequestCapabilities(request, body);
    if (cached !== undefined) return reportsCapabilities(cached) ? cached : null;
    const failureKey = [context.owner, body.custom_url, body.secret_id ?? ''].join('\n');
    if (Date.now() - (customCapabilityFailures.get(failureKey) ?? -Infinity) < CUSTOM_CAPABILITY_FAILURE_MS) return null;
    try {
        const models = await fetchChatProfileModels({ context, material, signal, fetch: fetchImpl, timeoutMs: 4000 });
        const record = models.find(item => item?.id === model)?.[CAPABILITY_RECORD_KEY];
        return reportsCapabilities(record) ? record : null;
    } catch {
        signal?.throwIfAborted();
        customCapabilityFailures.delete(failureKey);
        customCapabilityFailures.set(failureKey, Date.now());
        if (customCapabilityFailures.size > 64) customCapabilityFailures.delete(customCapabilityFailures.keys().next().value);
        return null;
    }
}

/**
 * Background work keeps going on a Custom model that rejects the saved Reasoning
 * Effort by sending the nearest level it accepts. Returns what changed, or null.
 * A chat reply refuses instead, wherever it is generated.
 */
function stepDownCustomReasoning(payload, refuse = false) {
    if (payload.chat_completion_source !== 'custom' || !Object.hasOwn(payload, 'reasoning_effort')) return null;
    const model = payload.model;
    const requested = normalizeReasoningEffort(payload.reasoning_effort);
    if (!requested || requested === 'auto') return null;
    const decision = checkChatReasoningEffort({ source: 'custom', model, metadata: payload.model_sampler_metadata, route: getNativeReasoningRoute(payload), effort: requested });
    const choices = getCustomFallbackEfforts(decision);
    if (decision.supported || !choices) return null;
    if (refuse) {
        throw Object.assign(new Error(unsupportedReasoningMessage(decision, requested)), { status: 400, code: 'UNSUPPORTED_REASONING_EFFORT' });
    }
    const sent = resolveBackgroundReasoningEffort(requested, choices);
    if (!sent || sent === requested) return null;
    payload.reasoning_effort = sent;
    console.info(`Custom endpoint: reasoning effort '${requested}' is not available for ${model}; sent '${sent}'.`);
    return { model: String(model), requested, sent };
}

/** Keep a step-down on the job and the jobs above it, so an open browser can say so. */
function noteJobReasoningStepDown(directories, job, fact) {
    const seen = new Set();
    let id = job?.id;
    for (let depth = 0; id && depth < 5 && !seen.has(id); depth++) {
        seen.add(id);
        try {
            const { job: updated } = updateJob(directories, id, current => {
                const notes = Array.isArray(current.reasoningStepDowns) ? current.reasoningStepDowns : [];
                if (notes.some(note => note?.model === fact.model && note.requested === fact.requested && note.sent === fact.sent) || notes.length >= 8) return {};
                return { reasoningStepDowns: [...notes, fact] };
            });
            id = updated?.parentId;
        } catch {
            return;
        }
    }
}

/** Tells the endpoint this Custom request is a chat reply, so it refuses a level rather than lowering it. */
const withoutStepDown = payload => payload.chat_completion_source === 'custom'
    ? { ...payload, reasoning_effort_step_down: false } : payload;

const takeReasoningStepDown = (payload, directories, jobContext) => {
    const fact = payload[REASONING_STEP_DOWN_FIELD];
    delete payload[REASONING_STEP_DOWN_FIELD];
    if (fact && jobContext?.job) noteJobReasoningStepDown(directories, jobContext.job, fact);
};

/** Give macros the speaker, model and token limits of the request they are expanded for. */
function bindRequestMacros(macroEnvironment, { mainApi, model, contextLimit, maxTokens, userName, characterName, groupNames }) {
    macroEnvironment.names = { ...speakerMacroNames(macroEnvironment.names, characterName), user: userName, char: characterName,
        group: macroEnvironment.names?.group ?? (groupNames.join(', ') || characterName),
        groupNotMuted: macroEnvironment.names?.groupNotMuted ?? (groupNames.join(', ') || characterName),
        notChar: macroEnvironment.names?.notChar ?? [...groupNames.filter(name => name !== characterName), userName].join(', ') };
    macroEnvironment.system = { ...macroEnvironment.system, model };
    Object.assign(macroEnvironment.extra ??= {}, { mainApi,
        getMaxResponseTokens: () => maxTokens,
        getMaxContextTokens: () => contextLimit,
        getMaxPromptTokens: () => contextLimit - maxTokens });
}

/**
 * Execute a bound Chat Completion profile without browser globals or credential persistence.
 * `expandMacros` is for Conversation: a saved profile expands its messages like the active connection.
 * It stays out of the step key, which hashes the messages as written, so a paid or prepared step
 * accepted before a restart or an update keeps its identity.
 */
export async function runChatProfile({ context, binding, messages, maxTokens, macroEnvironment, samplerMetadata,
    ephemeralStops = [], userName = 'User', characterName = 'Character', groupNames = [], fetchReasoningModels,
    signal, fetch: fetchImpl, jobContext, modelOverride = '', overridePayload = {}, rawOptions = {}, beforeDispatch, validatePrompt, stream = false, preparedText, cfgValues, preparedMessages = false, onProviderStep, onStream, functionTools = [], generationType = 'quiet', lastAssistant = null, stepNamespace = '', captureMacroState = false, parseInlineReasoning = false, onPromptReady,
    refuseUnsupportedReasoning = false, expandMacros = false,
    // The reply is read as data, so the person's output rules are not run on it; kept out of the step key.
    replyIsData = false,
    // Also return the reply from before the person's output rules, for Agents that rewrite it; kept out of the step key.
    keepRegexSource = false,
} = {}) {
    if (!context?.directories) fail('A generation context is required.', 400);
    if (typeof stepNamespace !== 'string' || stepNamespace.length > 512) fail('The saved generation step identity is invalid.', 400);
    signal ||= jobContext?.signal;
    signal?.throwIfAborted();
    if (preparedText !== undefined && (typeof preparedText !== 'string' || Buffer.byteLength(preparedText) > 8 * 1024 * 1024
        || !['text', 'kobold', 'novel', 'horde'].includes(binding?.backend))) fail('The prepared text prompt is invalid.', 409);
    if (typeof preparedMessages !== 'boolean' || preparedMessages && (binding.backend && binding.backend !== 'chat')) {
        fail(uiText('Prepared chat messages need a Chat Completion connection.'), 409);
    }
    if (!validFunctionTools(functionTools) || functionTools.length && binding?.backend && binding.backend !== 'chat') {
        fail(uiText('The prepared function tools need a Chat Completion connection.'), 409);
    }
    if (!['quiet', 'normal', 'continue', 'swipe', 'regenerate'].includes(generationType)) fail('Invalid generation type.', 400);
    if (cfgValues && (!Number.isFinite(cfgValues.guidanceScale?.value) || cfgValues.guidanceScale.value <= 0
        || !['text', 'novel', 'kobold', 'horde'].includes(binding?.backend)
        || cfgValues.negativePrompt !== undefined && (typeof cfgValues.negativePrompt !== 'string' || Buffer.byteLength(cfgValues.negativePrompt) > 8 * 1024 * 1024))) {
        fail('The prepared guidance prompt is invalid.', 409);
    }
    const raw = binding?.kind === 'active';
    // Conversation and server-written Roleplay fill the user and character names in output rules, as the page does.
    const fillRuleNames = Boolean(macroEnvironment?.asTyped) || String(jobContext?.job?.type ?? '').startsWith('roleplay.');
    if (raw) expandMacros = false; // The active connection already expands its messages below.
    if (expandMacros && !macroEnvironment?.evaluate) fail('This profile requires the captured chat macro context.', 400);
    if (['kobold', 'novel', 'horde'].includes(binding?.backend)) return runLegacyProfile({ context, binding, messages, maxTokens, macroEnvironment,
        ephemeralStops, userName, characterName, groupNames, signal, fetch: fetchImpl, jobContext,
        modelOverride, overridePayload, rawOptions, beforeDispatch, validatePrompt, stream, preparedText, cfgValues, onProviderStep, stepNamespace, captureMacroState, onPromptReady });
    if (!raw && Object.keys(rawOptions).some(option => !['jsonSchema', 'cacheScope', 'includePreset', 'includeInstruct', 'includeStructuredPrefill', 'resolvedStoppingStrings'].includes(option))) {
        fail('This request option requires the acknowledged active connection.', 409);
    }
    if (['includePreset', 'includeInstruct', 'includeStructuredPrefill'].some(key => rawOptions[key] !== undefined && typeof rawOptions[key] !== 'boolean')) fail('Preset request controls must be boolean.', 400);
    if (!raw && binding?.backend === 'text' && Object.keys(rawOptions).some(key => !['includePreset', 'includeInstruct'].includes(key))) {
        fail(uiText('Structured request controls require a Chat Completion connection.'), 409);
    }
    if (binding?.backend === 'text' || raw) {
        const options = { context, binding, samplerMetadata, macroEnvironment, ephemeralStops, userName, characterName, groupNames, signal, fetch: fetchImpl, fetchReasoningModels, modelOverride, overridePayload, rawOptions, maxTokens, preparedText, cfgValues, functionTools, generationType, lastAssistant, refuseUnsupportedReasoning, expandMacros };
        const key = hash({ binding, messages, maxTokens, ephemeralStops, userName, characterName, groupNames, modelOverride, overridePayload, ...(generationType !== 'quiet' ? { generationType } : {}),
            ...(stream ? { stream: true } : {}), ...(raw || Object.keys(rawOptions).length ? { rawOptions } : {}), ...(preparedText !== undefined ? { preparedText } : {}), ...(cfgValues ? { cfgValues } : {}),
            ...(preparedMessages ? { preparedMessages: true } : {}), ...(functionTools.length ? { functionTools } : {}), ...(lastAssistant !== null ? { lastAssistant } : {}), ...(stepNamespace ? { stepNamespace } : {}) });
        if (jobContext) {
            const retained = readArtifact(context.directories, jobContext.job.id, 'provider:' + key);
            if (retained !== undefined) return retained;
        }
        const material = resolveGenerationProfile(context.directories, binding);
        if (macroEnvironment) bindRequestMacros(macroEnvironment, { mainApi: binding.backend === 'text' ? 'textgenerationwebui' : 'openai',
            model: modelOverride || material.profile.model, contextLimit: material.contextLimit || material.active.openai_max_context,
            maxTokens, userName, characterName, groupNames });
        if (raw) await validateActiveGenerationContext(material, macroEnvironment, messages, rawOptions, { maxTokens, groupNames, ephemeralStops, preparedText, preparedMessages, fillRuleNames, replyIsData });
        if (raw) {
            const allowed = ['instructOverride', 'quietToLoud', 'systemPrompt', 'prefill', 'trimNames', 'temperature', 'reasoningEffort', 'jsonSchema', 'cacheScope', 'preserveReasoningBudget'];
            if (Object.keys(rawOptions).some(key => !allowed.includes(key))) fail('This raw generation option cannot run on the server.', 409);
            if (['proxy_password', 'custom_include_headers', 'custom_include_body'].some(key => Object.hasOwn(overridePayload, key))) {
                fail(uiText('Save authentication overrides in the active connection before generating a reply.'), 409);
            }
            if (rawOptions.jsonSchema && material.source === 'perplexity' && material.power.reasoning?.auto_parse) {
                fail(uiText('Automatic reasoning parsing for structured Perplexity replies is not available on the server.'), 409);
            }
        }
        const preparedName = (raw ? 'active-request:' : 'text-request:') + key;
        const prepared = jobContext && readArtifact(context.directories, jobContext.job.id, preparedName);
        let payload = raw || captureMacroState ? prepared?.payload : prepared;
        let macroState = prepared?.macroState;
        if (prepared && captureMacroState && !macroState) fail(uiText('The saved request has lost its macro state. Recover this Roleplay job before retrying.'), 409);
        let cleanupStops = prepared?.cleanupStops;
        let regexScripts = replyIsData ? [] : prepared?.regexScripts;
        if (!payload) {
            if (raw) regexScripts = rawOptions.jsonSchema || replyIsData ? [] : prepareActiveRegex(material, macroEnvironment, fillRuleNames);
            if (binding.backend === 'text') payload = await buildTextProfileRequest(context, material, messages, maxTokens, {
                ...options, captureCleanupStops: stops => { cleanupStops = stops; },
            });
            else {
                const substitute = value => {
                    if (macroEnvironment?.evaluate) return macroEnvironment.evaluate(value, { legacy: !material.power.experimental_macro_engine, strictCapabilities: true });
                    if (String(value).includes('{{')) fail('This connection requires the captured chat macro context.', 400);
                    return value;
                };
                if (macroEnvironment?.extra) macroEnvironment.extra.powerUser = { ...structuredClone(material.power),
                    instruct: structuredClone(material.power.instruct ?? {}), context: structuredClone(material.power.context ?? {}),
                    sysprompt: structuredClone(material.power.sysprompt ?? {}) };
                const prompt = preparedMessages ? structuredClone(messages) : createRawPrompt(structuredClone(messages), 'openai', rawOptions.instructOverride, rawOptions.quietToLoud,
                    rawOptions.systemPrompt, rawOptions.prefill, { instruct: material.power.instruct, context: material.power.context,
                        name1: userName, name2: characterName, selectedGroup: groupNames.length > 0, substitute });
                payload = await prepareChatRequest({ ...options, messages: prompt,
                    captureCleanupStops: stops => { cleanupStops = stops.filter(Boolean); } }, material);
            }
            payload.stream = stream === true;
            if (captureMacroState) macroState = macroEnvironment.captureState();
            if (jobContext) {
                const savedPayload = withoutTransport(payload);
                writeArtifact(context.directories, jobContext.job.id, preparedName, raw || captureMacroState
                    ? { payload: savedPayload, ...(raw ? { cleanupStops, regexScripts } : {}), ...(captureMacroState ? { macroState } : {}) } : savedPayload);
            }
        }
        payload.stream = stream === true;
        const current = resolveGenerationProfile(context.directories, binding);
        payload = restoreTransport(payload, current);
        takeReasoningStepDown(payload, context.directories, jobContext);
        // A Custom source validates the final serialised body immediately before
        // its fetch; validating the same body twice only delays the request.
        const dispatchValidation = payload.chat_completion_source === 'custom' && Boolean(validatePrompt);
        if (!dispatchValidation) await validatePrompt?.(payload, material);
        const protocol = binding.backend === 'text' ? material.source : getChatProtocolSource(payload);
        const generation = { backend: binding.backend || 'chat', source: material.source, ...(protocol === material.source ? {} : { protocol }),
            ...modelField(payload.model || modelOverride || material.profile.model),
            ...(payload.reasoning_effort ? { reasoning_effort: String(payload.reasoning_effort) } : {}),
            showThoughts: Boolean(material.active.show_thoughts || material.active.auto_append_reasoning_tags) };
        const reasoningSettings = parseInlineReasoning ? material.power.reasoning : null;
        const call = async () => {
            if (!dispatchValidation) {
                try { await beforeDispatch?.(); } catch (error) { throw providerNotDispatched(error); }
            }
            const requestPayload = payload;
            notifyPromptReady(onPromptReady, requestPayload, current, binding);
            const result = separateConfiguredReasoning(await runTextGeneration({ context, jobType: jobContext?.job?.type, usagePreset: materialPresetName(material), backend: binding.backend, payload: refuseUnsupportedReasoning ? withoutStepDown(requestPayload) : requestPayload, signal, fetch: fetchImpl, validatePrompt,
                beforeDispatch: dispatchValidation ? beforeDispatch : undefined,
                onStream: onStream && (value => onStream({ ...separateConfiguredReasoning(value, reasoningSettings, protocol), generation })),
                anonymousCustom: binding.backend === 'text' ? !material.secretId : payload.chat_completion_source === 'custom' && !payload.secret_id && !payload.reverse_proxy, boundProfile: true }), reasoningSettings, protocol);
            if (result.outcome || reasoningOnlyResult({ ...result, generation })) return { ...result, generation: { ...generation, ...result.timing } };
            if (raw && rawOptions.jsonSchema) return { ...result, generation: { ...generation, ...result.timing }, text: extractJsonFromData(result.response, {
                mainApi: 'openai', chatCompletionSource: getChatProtocolSource(payload), returnInvalidJson: rawOptions.jsonSchema.returnInvalid,
            }) };
            const rawText = raw && result.reasoning === undefined ? extractMessageFromData(result.response, binding.backend === 'text' ? 'textgenerationwebui' : 'openai') : result.text;
            const ruleNames = fillRuleNames ? { user: userName, char: characterName } : undefined;
            const clean = value => cleanGeneratedText(value, {
                power: material.power, mainApi: binding.backend === 'text' ? 'textgenerationwebui' : 'openai',
                name1: userName, name2: characterName, groupNames, trimNames: rawOptions.trimNames !== false,
                trimWrongNames: rawOptions.trimNames !== false, displayIncompleteSentences: true,
            });
            const stopped = raw ? removePartialStops(rawText, cleanupStops) : undefined;
            const text = raw ? clean(applyActiveRegex(stopped, regexScripts, ruleNames)) : cleanScopedTextResponse(result.text, payload.stopping_strings, rawOptions.includeInstruct !== false && material.instruct.enabled ? material.instruct : undefined);
            if (raw && !text && !functionTools.length) fail(uiText('The model sent an empty reply. Try again, or choose another model in Connections.'), 502);
            const regexSource = keepRegexSource && raw && regexScripts?.length
                ? { text: clean(stopped), scripts: regexScripts, ...(ruleNames ? { names: ruleNames } : {}) } : undefined;
            return { ...result, text, ...(regexSource ? { regexSource } : {}), generation: { ...generation, ...result.timing } };
        };
        if (jobContext) await onProviderStep?.('provider:' + key, macroState);
        return jobContext ? providerStep(jobContext, key, call) : call();
    }
    const key = hash({ binding, messages, maxTokens, ephemeralStops, userName, characterName, groupNames,
        modelOverride, overridePayload, rawOptions, functionTools, stream, generationType, ...(lastAssistant !== null ? { lastAssistant } : {}), ...(stepNamespace ? { stepNamespace } : {}) });
    if (jobContext) {
        const result = readArtifact(context.directories, jobContext.job.id, 'provider:' + key);
        if (result !== undefined) return result;
    }
    const material = resolveGenerationProfile(context.directories, binding);
    const preparedName = 'chat-request:' + key;
    const prepared = jobContext && readArtifact(context.directories, jobContext.job.id, preparedName);
    let payload = captureMacroState ? prepared?.payload : prepared;
    let macroState = prepared?.macroState;
    if (prepared && captureMacroState && !macroState) fail(uiText('The saved request has lost its macro state. Recover this Roleplay job before retrying.'), 409);
    if (!payload) {
        if (expandMacros) bindRequestMacros(macroEnvironment, { mainApi: 'openai', model: modelOverride || material.profile.model,
            contextLimit: getChatProfileContextLimit(context.directories, binding), maxTokens, userName, characterName, groupNames });
        payload = await prepareChatRequest({ context, binding, messages, maxTokens, macroEnvironment, ephemeralStops,
            userName, characterName, groupNames, signal, fetch: fetchImpl, fetchReasoningModels, modelOverride, overridePayload, rawOptions, functionTools, generationType, lastAssistant, refuseUnsupportedReasoning, expandMacros }, material);
        if (captureMacroState) macroState = macroEnvironment.captureState();
        if (jobContext) writeArtifact(context.directories, jobContext.job.id, preparedName, captureMacroState
            ? { payload: withoutTransport(payload), macroState } : withoutTransport(payload));
    }
    payload = { ...restoreTransport(payload, material), stream: stream === true };
    takeReasoningStepDown(payload, context.directories, jobContext);
    const dispatchValidation = payload.chat_completion_source === 'custom' && Boolean(validatePrompt);
    if (!dispatchValidation) await validatePrompt?.(payload, material);
    const protocol = getChatProtocolSource(payload);
    const generation = { backend: 'chat', source: material.source, ...(protocol === material.source ? {} : { protocol }),
        ...modelField(payload.model || modelOverride || material.profile.model),
        ...(payload.reasoning_effort ? { reasoning_effort: String(payload.reasoning_effort) } : {}),
        showThoughts: Boolean(material.active.show_thoughts || material.active.auto_append_reasoning_tags) };
    const reasoningSettings = parseInlineReasoning ? material.power.reasoning : null;
    const call = async () => {
        if (!dispatchValidation) {
            try { await beforeDispatch?.(); } catch (error) { throw providerNotDispatched(error); }
        }
        notifyPromptReady(onPromptReady, payload, material, binding);
        return runTextGeneration({ context, jobType: jobContext?.job?.type, usagePreset: materialPresetName(material), backend: 'chat', payload: refuseUnsupportedReasoning ? withoutStepDown(payload) : payload, signal, fetch: fetchImpl, validatePrompt,
            beforeDispatch: dispatchValidation ? beforeDispatch : undefined,
            onStream: onStream && (value => onStream({ ...separateConfiguredReasoning(value, reasoningSettings, protocol), generation })),
            anonymousCustom: payload.chat_completion_source === 'custom' && !payload.secret_id && !payload.reverse_proxy, boundProfile: true })
            .then(result => separateConfiguredReasoning(result, reasoningSettings, protocol))
            .then(result => ({ ...result, text: result.outcome ? result.text : cleanGeneratedText(removePartialStops(result.text,
                Array.isArray(payload.stop) ? payload.stop : []), { power: material.power,
                mainApi: 'openai', name1: userName, name2: characterName, groupNames, displayIncompleteSentences: true }),
            generation: { ...generation, ...result.timing } }));
    };
    if (jobContext) await onProviderStep?.('provider:' + key, macroState);
    return jobContext ? providerStep(jobContext, key, call) : call();
}

async function prepareChatRequest({ context, binding, samplerMetadata, messages, maxTokens, macroEnvironment, ephemeralStops,
    userName, characterName, groupNames, signal, fetch: fetchImpl, fetchReasoningModels, modelOverride, overridePayload, rawOptions = {}, functionTools = [], generationType = 'quiet', lastAssistant = null, captureCleanupStops, refuseUnsupportedReasoning = false, expandMacros = false }, material) {
    const saved = readJsonShared(path.join(context.directories.root, 'settings.json'), {});
    const power = { ...saved.power_user, ...material?.power };
    if (expandMacros) messages = expandSavedMessageMacros(messages, macroEnvironment, power);
    const capturedStops = rawOptions.resolvedStoppingStrings;
    if (capturedStops !== undefined && (!Array.isArray(capturedStops) || capturedStops.some(value => typeof value !== 'string'))) fail('The captured stopping strings are invalid.', 400);
    if (capturedStops === undefined && power.custom_stopping_strings_macro && !macroEnvironment?.evaluate) fail('This profile requires the captured chat macro context.', 400);
    let stoppingStrings;
    const getStoppingStrings = limit => {
        stoppingStrings ??= capturedStops !== undefined ? [...capturedStops, ...ephemeralStops] : resolveCustomStoppingStrings(power, text => macroEnvironment.evaluate(text, {
            legacy: material?.kind === 'active' && !power.experimental_macro_engine, strictCapabilities: material?.kind === 'active',
        }), ephemeralStops);
        return limit > 0 ? stoppingStrings.slice(0, limit) : stoppingStrings;
    };
    const request = { user: { profile: { handle: context.owner }, directories: context.directories }, headers: {} };
    const catalogs = new Map();
    const getCatalog = async source => {
        if (fetchReasoningModels && source !== material.source) return [];
        if (!catalogs.has(source)) catalogs.set(source, await fetchChatProfileModels({ context,
            material: material ?? resolveGenerationProfile(context.directories, binding), signal, fetch: fetchImpl }));
        return catalogs.get(source);
    };
    const needsReasoningEvidence = source => fetchReasoningModels && ['nanogpt', 'openrouter', 'electronhub'].includes(source);
    let optionalModels, generatedMetadata;
    // Both formatter and final overrides use one attempt against the captured connection.
    async function reasoningEvidence(source, model, effort, metadata, priorMetadata) {
        let models = catalogs.get(source);
        if (!model || !effort || effort === 'auto') return { models, metadata };
        const identity = { source, model, effort };
        if ((source === 'electronhub' && effort === 'none') || checkChatReasoningEffort(identity).forbidden) return { models, metadata };
        const field = source === 'openrouter' ? 'reasoning' : 'reasoning_efforts';
        const project = declaration => {
            const matching = metadata?.source === source && metadata.model === model;
            return { ...(matching ? metadata : { source, model }), [field]: declaration[field] };
        };
        if (source !== 'electronhub') {
            for (const candidate of [overridePayload.model_sampler_metadata, metadata, priorMetadata]) {
                const decision = checkChatReasoningEffort({ ...identity, metadata: candidate });
                if (decision.known || decision.forbidden) return { models, metadata: project(candidate) };
            }
        }
        if (!models && material.source === source) {
            if (optionalModels === undefined) {
                try {
                    optionalModels = await fetchReasoningModels({ context, material, signal, fetch: fetchImpl }) ?? [];
                } catch {
                    optionalModels = [];
                }
                signal?.throwIfAborted();
            }
            models = optionalModels;
        }
        models ??= [];
        const record = models.find(item => item?.id === model);
        if (source !== 'electronhub' && record && Object.hasOwn(record, field)) {
            metadata = project(buildChatCompletionSamplerMetadata(source, model, { [field]: record[field] }));
        }
        return { models, metadata };
    }
    const serviceTier = (settings, model, catalog) => {
        const tier = settings.nanogpt_service_tier;
        if (!tier || !['flex', 'priority'].includes(tier)) return tier || undefined;
        const record = catalog?.find(item => item.id === model);
        if (!record) fail('The selected model is absent from the profile’s model catalogue.', 409);
        if (!isNanoGptPayg(record, settings)) return undefined;
        if (!getNanoGptServiceTiers(record, settings).includes(tier)) fail(uiText('The selected model does not support this service tier.'), 409);
        return tier;
    };
    // An accepted active declaration controls sampling only. Tier and reasoning
    // checks still use their own evidence, including after a provider restart.
    const nanoMetadata = (model, supplied, record, { quietBypass = false } = {}) => {
        const matching = supplied?.source === 'nanogpt' && supplied.model === model ? supplied : undefined;
        const catalogue = record ? buildChatCompletionSamplerMetadata('nanogpt', model, record) : undefined;
        const accepted = samplerMetadata && model === material.profile.model
            ? activeSamplerSnapshot(material, samplerMetadata) : null;
        const hasSamplers = matching && ['supported_parameters', 'sampling_parameters', 'open_weights'].some(key => Object.hasOwn(matching, key));
        const samplers = accepted ?? (hasSamplers ? matching : catalogue ?? matching);
        if (!samplers) return undefined;
        // Quiet profiles without a preset previously consulted tier data for
        // reasoning only through the optional discovery path below.
        const reasoning = matching ?? (quietBypass ? undefined : catalogue);
        const metadata = { ...samplers };
        if (reasoning && Object.hasOwn(reasoning, 'reasoning_efforts')) metadata.reasoning_efforts = reasoning.reasoning_efforts;
        else delete metadata.reasoning_efforts;
        return metadata;
    };
    const getTierMetadata = async payload => {
        const catalog = await getCatalog('nanogpt');
        return nanoMetadata(payload.model, payload.model_sampler_metadata, catalog.find(item => item.id === payload.model), { quietBypass: true });
    };
    const generate = async (settings, model, _type, input) => {
        const source = settings.chat_completion_source;
        const needsCatalog = source === 'electronhub' || (source === 'nanogpt' && ['flex', 'priority'].includes(settings.nanogpt_service_tier));
        let catalog = needsCatalog ? await getCatalog(source) : undefined;
        const record = catalog?.find(item => item.id === model);
        let metadata = source === 'nanogpt' ? nanoMetadata(model, settings.model_sampler_metadata, record)
            : settings.model_sampler_metadata || (record ? buildChatCompletionSamplerMetadata(source, model, record) : undefined);
        if (source === 'custom' && !metadata) {
            const reported = await readCustomCapabilityRecord({ context, material: material ?? resolveGenerationProfile(context.directories, binding),
                model, signal, fetch: fetchImpl });
            if (reported) metadata = buildChatCompletionSamplerMetadata(source, model, { id: model, [CAPABILITY_RECORD_KEY]: reported });
        }
        if (needsReasoningEvidence(source)) {
            // A late tier override needs a strict lookup too. Reuse it for reasoning without changing sampler selection.
            if (source === 'nanogpt' && ['flex', 'priority'].includes(overridePayload.service_tier)) await getCatalog(source);
            const effort = normalizeReasoningEffort(Object.hasOwn(overridePayload, 'reasoning_effort') ? overridePayload.reasoning_effort : settings.reasoning_effort);
            ({ models: catalog, metadata } = await reasoningEvidence(source, model, effort, metadata, material.active.model_sampler_metadata));
            generatedMetadata = metadata;
            settings = { ...settings, reasoning_effort: effort && effort !== 'auto' ? effort : undefined };
        }
        return createChatGenerationParameters(generationType === 'quiet' ? settings : { ...settings, n: 1 }, model, generationType, input, {
            getReasoningRoute: () => getNativeReasoningRoute(settings, { googleApiVersion: source === 'makersuite' ? getConfigValue('gemini.apiVersion', 'v1beta') : undefined }),
            appendReasoning: value => value, // Native main prompts already contain the saved reasoning instruction.
            logPrompts: power.console_log_prompts, requestTokenProbabilities: power.request_token_probabilities,
            userName, characterName, getGroupNames: () => groupNames,
            getLogitBias: entries => runBackendRequest({ ...request, query: { model } }, handleChatCompletionsBias, entries, { signal }),
            getStoppingStrings,
            getIncludeReasoning: () => Boolean(settings.show_thoughts || settings.auto_append_reasoning_tags),
            getReasoningEffort: metadata => resolveChatReasoningEffort(settings, model, catalog, metadata,
                getNativeReasoningRoute(settings, { googleApiVersion: source === 'makersuite' ? getConfigValue('gemini.apiVersion', 'v1beta') : undefined })),
            getVerbosity: () => settings.verbosity === 'auto' ? undefined : settings.verbosity,
            canPerformToolCalls: () => functionTools.length > 0,
            registerTools: async payload => {
                if (functionTools.length) Object.assign(payload, { tools: structuredClone(functionTools), tool_choice: 'auto' });
            },
            reverseProxySources: REVERSE_PROXY_SUPPORTED_SOURCES,
            validateReverseProxy: () => {
                let url;
                try { url = new URL(settings.reverse_proxy); } catch { fail('The profile proxy URL is invalid.', 400); }
                if (!['http:', 'https:'].includes(url.protocol)) fail('The profile proxy URL is invalid.', 400);
            },
            getAssistantPrefill: () => macroEnvironment?.evaluate(settings.assistant_prefill ?? '',
                { legacy: !power.experimental_macro_engine, strictCapabilities: true }) ?? '',
            getServiceTier: () => serviceTier(settings, model, catalog),
            getSamplerMetadata: () => metadata,
        }, { jsonSchema: rawOptions.jsonSchema, cacheScope: rawOptions.cacheScope });
    };
    const payload = await buildChatProfileRequest(context.directories, binding, structuredClone(messages), maxTokens, generate, { modelOverride, overridePayload, rawOptions, generationType, getTierMetadata });
    if (captureCleanupStops) captureCleanupStops(getStoppingStrings());
    // Quiet requests on profiles without a preset skip the request builder that registers tools.
    if (functionTools.length && !payload.tools) Object.assign(payload, { tools: structuredClone(functionTools), tool_choice: 'auto' });
    if (rawOptions.includeStructuredPrefill !== false && power.structured_prefill?.enabled) {
        const { structuredPrefillRequest } = await import('../../public/scripts/structured-prefill.js');
        payload.structured_prefill = structuredPrefillRequest(payload, { ...power.structured_prefill, last_assistant: lastAssistant,
            starter_stopping_strings: getStoppingStrings(),
            original_prefill: macroEnvironment?.evaluate(power.user_prompt_bias || '', { strictCapabilities: true }) ?? power.user_prompt_bias ?? '' }, generationType,
        value => macroEnvironment?.evaluate(value, { strictCapabilities: true }) ?? value);
    }
    if (payload.chat_completion_source === 'nanogpt' && ['flex', 'priority'].includes(payload.service_tier)) {
        payload.service_tier = serviceTier({ ...payload, nanogpt_service_tier: payload.service_tier }, payload.model, await getCatalog('nanogpt'));
    }
    const source = payload.chat_completion_source;
    if (needsReasoningEvidence(source) && Object.hasOwn(payload, 'reasoning_effort')) {
        const { model } = payload;
        const effort = normalizeReasoningEffort(payload.reasoning_effort);
        const { models, metadata } = await reasoningEvidence(source, model, effort, payload.model_sampler_metadata, generatedMetadata);
        if (metadata) payload.model_sampler_metadata = metadata;
        const route = getNativeReasoningRoute(payload);
        const decision = checkChatReasoningEffort({ source, model, metadata, route, effort });
        // A deliberate invalid rung belongs to the backend's structured validation.
        const explicitInvalid = effort !== 'none' && !decision.supported && Object.hasOwn(overridePayload, 'reasoning_effort');
        const resolved = explicitInvalid ? effort : resolveChatReasoningEffort({ ...payload, reasoning_effort: effort }, model, models, metadata, route);
        const constrained = applyClaudeModelParameterConstraints({ model, reasoning_effort: resolved },
            { preserveReasoning: explicitInvalid || preserveClaudeReasoning(source, model, metadata, route) });
        if (effort !== 'auto' && constrained.reasoning_effort) payload.reasoning_effort = constrained.reasoning_effort;
        else delete payload.reasoning_effort;
    }
    const stepDown = stepDownCustomReasoning(payload, refuseUnsupportedReasoning);
    if (stepDown) payload[REASONING_STEP_DOWN_FIELD] = stepDown;
    return payload;
}

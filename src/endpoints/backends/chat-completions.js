import { classifyGenerationOutcome } from '../../../public/scripts/generation-outcome.js';
import { safeProviderErrorMessage } from '../../generation/provider-error.js';
import { providerUnreachableReply } from '../../generation/provider-reach.js';
/* eslint-disable dot-notation */
import process from 'node:process';
import { validateHeaderValue } from 'node:http';
import https from 'node:https';
import { text } from 'node:stream/consumers';
import nodeUtil from 'node:util';
import { StringDecoder } from 'node:string_decoder';
import express from 'express';
import fetch from 'node-fetch';
import urlJoin from 'url-join';
import { getLocalPromptCacheValue, isLikelyLocalServerUrl } from '../../../public/scripts/local-url-utils.js';
import { getLinkApiBaseUrl, getLinkApiRequestFormat } from '../../../public/scripts/linkapi-utils.js';
import { claudeSamplingRule, geminiIgnoresSampling, applyGrokModelParameterConstraints, applyKimiK3ModelParameterConstraints, isKimiK3Model, buildChatCompletionSamplerMetadata, filterChatCompletionSamplingParameters, zaiSupportsReasoningEffort } from '../../../public/scripts/openai-model-capabilities.js';
import { CAPABILITY_RECORD_KEY, resolveBackgroundReasoningEffort } from '../../../public/scripts/model-capability-discovery.js';
import { applyGenerationRequestControls, requestUsesReasoning } from '../../../public/scripts/generation-request-controls.js';
import { checkChatReasoningEffort, getCustomFallbackEfforts, getNativeReasoningRoute, GOOGLE_IMAGE_GENERATION_MODELS, resolveKnownInvalidNoneEffort, stripModelBracketTags } from '../../../public/scripts/chat-reasoning-capabilities.js';
import { coerceRequestBoolean } from '../../../public/scripts/chat-preset-request.js';
import { applyOpenAiGpt6RequestConstraints } from './openai-gpt6-constraints.js';
import { DROPPED_PARAMETERS_HEADER, withCleanProviderErrors, withParameterResend } from './provider-rejections.js';
import { cleanProviderData, cleanProviderText, hideCredentials, onlyHidden } from '../../provider-error-cleaner.js';
import { CUSTOM_API_FORMATS, normalizeCustomApiFormat, resolveChatProtocolSource } from '../../../public/scripts/custom-api-format.js';
import { GOOGLE_SIGNATURE_PLACEHOLDER, buildCustomThoughtRequestFields, mergeCustomThoughtRequestFields, normalizeCustomReply } from '../../../public/scripts/custom-reasoning-protocol.js';
import { attachCustomCapabilities, peekCustomCapabilityRecord } from './custom-capability-discovery.js';

import {
    AIMLAPI_HEADERS,
    AZURE_OPENAI_KEYS,
    CHAT_COMPLETION_SOURCES,
    GEMINI_SAFETY,
    OPENAI_REASONING_EFFORT_MODELS,
    OPENAI_VERBOSITY_MODELS,
    OPENROUTER_HEADERS,
    VERTEX_SAFETY,
    SILICONFLOW_ENDPOINT,
    MINIMAX_ENDPOINT,
    ZAI_ENDPOINT,
} from '../../constants.js';
import {
    forwardFetchResponse,
    abortOnRequestClose,
    getConfigValue,
    pollStreamingRequestConnection,
    tryParse,
    uuidv4,
    mergeObjectWithYaml,
    excludeKeysByYaml,
    color,
    trimTrailingSlash,
    flattenSchema,
    summarizeLlmPayloadForLog,
} from '../../util.js';
import { getResumableGeneration } from '../../resumable-generations.js';
import { isClientResponse, setEventStreamHeaders, startSseKeepAlive } from '../../sse-keep-alive.js';
import {
    convertClaudeMessages,
    convertGooglePrompt,
    convertTextCompletionPrompt,
    convertCohereMessages,
    convertMistralMessages,
    convertAI21Messages,
    convertXAIMessages,
    cachingAtDepthForOpenRouterClaude,
    cachingAtDepthForClaude,
    getPromptNames,
    calculateClaudeBudgetTokens,
    calculateGoogleBudgetTokens,
    postProcessPrompt,
    PROMPT_PROCESSING_TYPE,
    addAssistantPrefix,
    seedKimiK3PartialReasoning,
    embedOpenRouterMedia,
    addReasoningContentToToolCalls,
    cachingSystemPromptForOpenRouter,
    addOpenRouterSignatures,
} from '../../prompt-converters.js';
import { applyReasoningEffortNormalization, toWireReasoningEffort } from '../../reasoning-effort.js';
import {
    planAssistantPrefill, removeAssistantPrefill, removeAssistantPrefillFlags, isKnownNoPrefillModel,
    createAssistantPrefillProbe, guardResponseForPrefillRetry, withAssistantPrefillSkipped, AssistantPrefillRejectedError,
    isAssistantPrefillProbe, inspectAssistantPrefillTransport, assistantPrefillSkippedFrame,
} from '../../../public/scripts/assistant-prefill.js';
import { isBunRuntime } from '../../runtime.js';

import { readSecret, SECRET_KEYS, secretIdExists } from '../secrets.js';
import {
    getTokenizerModel,
    getSentencepiceTokenizer,
    getTiktokenTokenizer,
    sentencepieceTokenizers,
    TEXT_COMPLETION_MODELS,
    webTokenizers,
    getWebTokenizer,
} from '../tokenizers.js';
import { getVertexAIAuth, getProjectIdFromServiceAccount, getGoogleApiBaseUrl } from '../google.js';
import {
    assertSameOriginHttpUrl,
    isProviderUrlValidationError,
    parseHttpBaseUrl,
    resolveVertexAiBaseUrl,
    validateGoogleModelPath,
    validateSafePathSegment,
    validateVertexRegion,
} from '../provider-url-validation.js';
import { uiText } from '../../../public/scripts/ui-text.js';
import { formatLocaleSlots } from '../../../public/scripts/localization-format.js';
import { savePrices } from '../../usage/prices.js';
import { trackReplyUsage } from '../../usage/track-reply.js';

const API_OPENAI = 'https://api.openai.com/v1';
const API_CLAUDE = 'https://api.anthropic.com/v1';
const API_MISTRAL = 'https://api.mistral.ai/v1';
const API_COHERE_V1 = 'https://api.cohere.ai/v1';
const API_COHERE_V2 = 'https://api.cohere.ai/v2';
const API_PERPLEXITY = 'https://api.perplexity.ai';
const API_GROQ = 'https://api.groq.com/openai/v1';
const API_MAKERSUITE = 'https://generativelanguage.googleapis.com';
const API_VERTEX_AI = 'https://us-central1-aiplatform.googleapis.com';
const API_AI21 = 'https://api.ai21.com/studio/v1';
const API_CHUTES = 'https://llm.chutes.ai/v1';
const API_ELECTRONHUB = 'https://api.electronhub.ai/v1';
const API_NANOGPT = 'https://nano-gpt.com/api/v1';
const API_DEEPSEEK = 'https://api.deepseek.com/beta';
const API_XAI = 'https://api.x.ai/v1';
const API_AIMLAPI = 'https://api.aimlapi.com/v1';
const API_POLLINATIONS = 'https://gen.pollinations.ai/v1';
const API_MOONSHOT = 'https://api.moonshot.ai/v1';
const API_FIREWORKS = 'https://api.fireworks.ai/inference/v1';
const API_COMETAPI = 'https://api.cometapi.com/v1';
const API_ZAI_COMMON = 'https://api.z.ai/api/paas/v4';
const API_ZAI_CODING = 'https://api.z.ai/api/coding/paas/v4';
const API_SILICONFLOW = 'https://api.siliconflow.com/v1';
const API_SILICONFLOW_CN = 'https://api.siliconflow.cn/v1';
const API_MINIMAX = 'https://api.minimax.io/v1';
const API_MINIMAX_CN = 'https://api.minimaxi.com/v1';
const API_WORKERS_AI = 'https://api.cloudflare.com/client/v4/accounts';
const API_OPENROUTER = 'https://openrouter.ai/api/v1';

/**
 * Module-scoped Claude caching configuration values.
 */
const cacheTTL = getConfigValue('claude.extendedTTL', false, 'boolean') ? '1h' : '5m';
const enableSystemPromptCache = getConfigValue('claude.enableSystemPromptCache', false, 'boolean');
const cachingAtDepth = (() => {
    const value = getConfigValue('claude.cachingAtDepth', -1, 'number');
    return Number.isInteger(value) && value >= 0 ? value : -1;
})();
const enableAdaptiveThinking = getConfigValue('claude.enableAdaptiveThinking', true, 'boolean');

/**
 * Cache for cacheable (writing) OpenRouter model IDs.
 * @type {string[]}
 */
const openRouterCacheableModels = [];

/**
 * Checks if an OpenRouter model supports prompt cache writing.
 * Uses a cache to avoid repeated API calls.
 * @param {string} modelId - The OpenRouter model ID
 * @returns {Promise<boolean>} `true` if the model supports writing cache
 */
async function isOpenRouterModelCacheable(modelId) {
    if (openRouterCacheableModels.includes(modelId)) {
        return true;
    }

    try {
        const response = await fetch(`${API_OPENROUTER}/models`, {
            method: 'GET',
            headers: { 'Accept': 'application/json' },
            signal: AbortSignal.timeout(5000),
        });

        if (!response.ok) {
            console.warn(`OpenRouter models API returned ${response.status}: ${response.statusText}`);
            return false;
        }

        /** @type {any} */
        const data = await response.json();

        if (!Array.isArray(data?.data)) {
            console.warn('OpenRouter API response format unexpected');
            return false;
        }

        const model = data.data.find(m => m.id === modelId);
        const supportsCache = model?.pricing?.input_cache_write != null;

        if (supportsCache) {
            openRouterCacheableModels.push(modelId);
        }

        return supportsCache;
    } catch (error) {
        console.warn(`Failed to check OpenRouter cache support for ${modelId}:`, error.message);
        return false;
    }
}

/**
 * Gets OpenRouter transforms based on the request.
 * @param {import('express').Request} request Express request
 * @returns {string[] | undefined} OpenRouter transforms
 */
function getOpenRouterTransforms(request) {
    switch (request.body.middleout) {
        case 'on':
            return ['middle-out'];
        case 'off':
            return [];
        case 'auto':
            return undefined;
    }
}

/**
 * Gets OpenRouter plugins based on the request.
 * @param {import('express').Request} request
 * @returns {any[]} OpenRouter plugins
 */
function getOpenRouterPlugins(request) {
    const plugins = [];

    if (request.body.enable_web_search) {
        plugins.push({ 'id': 'web' });
    }

    return plugins;
}

export function shouldIncludeOpenRouterQuantizations(requestBody) {
    return Array.isArray(requestBody.quantizations)
        && requestBody.quantizations.length > 0
        && (requestBody.active_connection === true || !Object.hasOwn(requestBody, 'secret_id'));
}

function hasCustomReasoningParamConfig(requestBody) {
    return requestBody.chat_completion_source === CHAT_COMPLETION_SOURCES.CUSTOM
        && typeof requestBody.custom_reasoning_param_name === 'string'
        && requestBody.custom_reasoning_param_name.trim().length > 0
        && typeof requestBody.custom_reasoning_param_format === 'string'
        && requestBody.custom_reasoning_param_format.trim().length > 0;
}

function resolveCustomOpenAiReasoningEffort(requestBody) {
    if (!requestBody.reasoning_effort) {
        return undefined;
    }

    // Neconyan: Auto means 'send nothing' on every Custom model, not the literal 'auto'.
    if (String(requestBody.reasoning_effort).trim().toLowerCase() === 'auto') {
        return undefined;
    }

    return toWireReasoningEffort(requestBody.reasoning_effort);
}

function shouldEnableCustomReasoning(requestBody) {
    if (typeof requestBody.include_reasoning === 'boolean') {
        return requestBody.include_reasoning;
    }

    return Boolean(requestBody.reasoning_effort && !['auto', 'none'].includes(String(requestBody.reasoning_effort)));
}

function applyCustomReasoningParameters(bodyParams, requestBody) {
    if (!hasCustomReasoningParamConfig(requestBody)) {
        return;
    }

    const paramName = String(requestBody.custom_reasoning_param_name ?? '').trim();
    const format = String(requestBody.custom_reasoning_param_format ?? '').trim();
    if (!paramName || !format) {
        return;
    }

    const enabledValue = String(requestBody.custom_reasoning_enabled_value ?? 'enabled').trim() || 'enabled';
    const disabledValue = String(requestBody.custom_reasoning_disabled_value ?? 'disabled').trim() || 'disabled';
    const isEnabled = shouldEnableCustomReasoning(requestBody);

    switch (format) {
        case 'openai': {
            const reasoningEffort = resolveCustomOpenAiReasoningEffort(requestBody);
            if (reasoningEffort !== undefined) {
                bodyParams[paramName] = reasoningEffort;
            }
            break;
        }
        case 'boolean':
            bodyParams[paramName] = isEnabled;
            break;
        case 'string':
            bodyParams[paramName] = isEnabled ? enabledValue : disabledValue;
            break;
        case 'thinking_object':
            bodyParams[paramName] = { type: isEnabled ? enabledValue : disabledValue };
            break;
    }
}

/** Neconyan: how long the Custom endpoint model-list probe may hang before Connect gives up. */
export const CUSTOM_STATUS_TIMEOUT_MS = 15000;

/**
 * Neconyan: the capabilities a Custom endpoint reported for the request's model, from the cache
 * filled by the last model-list fetch for the same URL, key and headers. Never fetches.
 * @param {import('express').Request} request Express request
 * @param {object} [body] Request body
 * @returns {object|null|undefined} Capability record, null when the endpoint reported nothing for the model, undefined when it has not been read lately
 */
export function peekCustomRequestCapabilities(request, body = request.body) {
    if (body?.chat_completion_source !== CHAT_COMPLETION_SOURCES.CUSTOM || !body.custom_url || !body.model) return undefined;
    try {
        const headers = {};
        mergeObjectWithYaml(headers, body.custom_include_headers);
        const apiKey = request.anonymousCustom ? '' : readSecret(request.user.directories, SECRET_KEYS.CUSTOM, body.secret_id);
        return peekCustomCapabilityRecord({
            baseUrl: body.custom_url,
            handle: request.user?.profile?.handle,
            secretId: body.secret_id,
            apiKey,
            headers,
        }, body.model);
    } catch {
        return undefined;
    }
}

export const REASONING_STEP_DOWN_HEADER = 'X-Neconyan-Reasoning-Step-Down';

/**
 * Neconyan: background work through a Custom endpoint steps a saved reasoning level the model's
 * reported or documented list rejects down to the nearest listed one, so a saved profile keeps working.
 * Interactive chat keeps the refusal. Returns the step-down fact, or null when nothing changed.
 * @param {import('express').Request} request Express request
 * @param {object} identity Reasoning identity
 * @param {object} support Result of checkChatReasoningEffort
 * @param {boolean} background Whether the caller asked for background handling
 * @returns {{ model: string, requested: string, sent: string }|null}
 */
function stepDownCustomReasoningEffort(request, identity, support, background) {
    const choices = getCustomFallbackEfforts(support);
    if (!background || identity.source !== CHAT_COMPLETION_SOURCES.CUSTOM || !choices) return null;
    const requested = request.body.reasoning_effort === 'minimal' ? 'min' : request.body.reasoning_effort;
    const sent = resolveBackgroundReasoningEffort(requested, choices);
    if (!sent || sent === requested) return null;
    console.info(`Custom endpoint: reasoning effort '${requested}' is not available for ${identity.model}; sent '${sent}'.`);
    return { model: String(identity.model), requested, sent };
}

/** What a person reads when a chat asks for a Reasoning Effort the model does not take. */
export function unsupportedReasoningMessage(support, effort) {
    const labels = { none: 'None', min: 'Minimum', low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra High', max: 'Maximum' };
    const choices = support.supportedEfforts.map(value => labels[value]).join(' or ');
    const canonical = effort === 'minimal' ? 'min' : effort;
    const selected = labels[canonical] ?? 'This reasoning level';
    const aliasTarget = support.effortAliases?.[canonical];
    if (aliasTarget && labels[aliasTarget]) {
        return formatLocaleSlots(uiText('${0} acts as ${1} on this model. Choose ${2} in Reasoning Effort, then try again.'), selected, labels[aliasTarget], choices);
    }
    if (support.state === 'no-selector') {
        return uiText('This model does not expose an effort setting. Remove the effort override or choose another model.');
    }
    if (support.forbiddenReason === 'gemini-family-limit' && support.forbidden && !choices) {
        return canonical === 'none' ? 'Reasoning cannot be turned off for this Gemini model. Choose another level.'
            : 'Maximum is not a level Gemini models accept. Choose another level.';
    }
    if (support.state === 'unknown' && support.forbidden) {
        return 'Reasoning cannot be disabled for this model. Choose another model to turn it off.';
    }
    return formatLocaleSlots(uiText('${0} is not available for this model. Choose ${1} in Reasoning Effort, then try again.'), selected, choices);
}

/**
 * Neconyan: endpoint profiles pin a Custom secret by id. A deleted or foreign id must fail loudly
 * instead of sending an empty bearer token to the endpoint.
 * @param {import('express').Request} request Express request
 * @returns {string} Error message, or an empty string when the binding is fine
 */
export function getCustomSecretIdError(request) {
    const secretId = String(request.body?.secret_id ?? '').trim();
    if (!secretId) {
        return '';
    }
    if (secretIdExists(request.user.directories, SECRET_KEYS.CUSTOM, secretId)) {
        return '';
    }
    return uiText('This endpoint profile points at an API key that no longer exists. Type the key again and press Connect to rebind it.');
}

/**
 * Neconyan: turn a failed Custom endpoint /models probe into a sentence the user can act on.
 * @param {Response} response Fetch response
 * @returns {Promise<string>} Message
 */
export async function describeCustomStatusFailure(response) {
    const contentType = String(response.headers.get('content-type') ?? '');
    const body = await response.text().catch(() => '');
    const looksLikeHtml = /text\/html/i.test(contentType) || /^\s*<(!doctype|html)/i.test(body);
    if (response.status === 401 || response.status === 403) {
        return looksLikeHtml
            ? formatLocaleSlots(uiText('The endpoint sent a login page (HTTP ${0}). The URL is behind a web login that an API key cannot pass.'), response.status)
            : formatLocaleSlots(uiText('The endpoint rejected the API key (HTTP ${0}). Check the key saved for this profile.'), response.status);
    }
    if (response.status === 404) {
        return uiText('The endpoint has no /models route at this URL (HTTP 404). Check that the URL ends with the API base, for example /v1.');
    }
    if (looksLikeHtml) {
        return formatLocaleSlots(uiText('The endpoint answered with a web page (HTTP ${0}) instead of a model list. Check the URL.'), response.status);
    }
    let detail = '';
    try {
        const json = JSON.parse(body);
        detail = String(json?.error?.message ?? json?.message ?? json?.error ?? '').trim();
    } catch {
        detail = body.trim().slice(0, 200);
    }
    return detail
        ? formatLocaleSlots(uiText('The endpoint returned HTTP ${0}: ${1}.'), response.status, detail)
        : formatLocaleSlots(uiText('The endpoint returned HTTP ${0}.'), response.status);
}

function getOpenAiCompatibleServerUrl(requestBody) {
    return requestBody.chat_completion_source === CHAT_COMPLETION_SOURCES.CUSTOM ? requestBody.custom_url : '';
}

function applyLocalPromptCacheScope(bodyParams, requestBody) {
    if (requestBody.chat_completion_source !== CHAT_COMPLETION_SOURCES.CUSTOM) {
        return;
    }

    const serverUrl = getOpenAiCompatibleServerUrl(requestBody);
    if (!isLikelyLocalServerUrl(serverUrl)) {
        return;
    }

    // Neconyan: helper generations must explicitly opt out, because some
    // local llama.cpp servers default to --cache-prompt for every request.
    bodyParams.cache_prompt = getLocalPromptCacheValue(requestBody.cacheScope);
}

function formatVerboseGenerationPayload(payload) {
    const fullPayload = summarizeLlmPayloadForLog(payload, { includeText: true });

    try {
        return JSON.stringify(fullPayload, null, 2);
    } catch {
        return nodeUtil.inspect(fullPayload, { depth: null, colors: true, maxArrayLength: null, maxStringLength: null });
    }
}

function logVerboseGenerationRequest(provider, request, payload) {
    if (!request.body.log_prompts) {
        return;
    }

    // Neconyan: keep full prompt payload diagnostics available through the existing prompt-log toggle.
    const metadata = `type=${request.body.type} source=${request.body.chat_completion_source} model=${request.body.model} stream=${request.body.stream}`;
    const payloadText = formatVerboseGenerationPayload(payload);
    console.log(`[ChatCompletions] ${provider} request payload: ${metadata}\n${payloadText}`);
}

/**
 * Hacky way to use JSON schema only if json_object format is supported.
 * @param {object} bodyParams Additional body parameters
 * @param {object[]} messages Array of messages
 * @param {object} jsonSchema JSON schema object
 */
function setJsonObjectFormat(bodyParams, messages, jsonSchema) {
    bodyParams['response_format'] = {
        type: 'json_object',
    };
    const message = {
        role: 'user',
        content: `JSON schema for the response:\n${JSON.stringify(jsonSchema.value, null, 4)}`,
    };
    messages.push(message);
}

function fetchBunLinkApiStream(url, options) {
    return new Promise((resolve, reject) => {
        const { body, ...requestOptions } = options;
        const upstreamRequest = https.request(url, requestOptions, upstreamResponse => {
            upstreamRequest.setTimeout(0);
            const status = upstreamResponse.statusCode ?? 500;
            resolve({
                ok: status >= 200 && status < 300,
                status,
                statusText: upstreamResponse.statusMessage ?? '',
                body: upstreamResponse,
                text: () => text(upstreamResponse),
            });
        });

        upstreamRequest.once('error', reject);
        upstreamRequest.end(body);
    });
}

/**
 * Neconyan: a Custom connection can speak a provider's own format. The native sender then runs
 * against the Custom address with the Custom key only; a saved provider key is never read for it.
 * @param {import('express').Request} request Express request
 * @returns {string} Error message, or an empty string when the request can go ahead
 */
function prepareCustomApiFormat(request) {
    const body = request.body;
    if (body?.chat_completion_source !== CHAT_COMPLETION_SOURCES.CUSTOM) return '';
    const format = normalizeCustomApiFormat(body.custom_api_format);
    if (format === CUSTOM_API_FORMATS.CHAT) return '';
    const staleSecretError = getCustomSecretIdError(request);
    if (staleSecretError) return staleSecretError;
    if (!Array.isArray(body.messages)) return uiText('This API format needs a list of messages. Choose Chat Completions in API Format for plain text prompts.');
    let baseUrl;
    try {
        baseUrl = getCustomApiBaseUrl(body.custom_url, format);
    } catch (error) {
        return error.message;
    }
    request.customApi = {
        format,
        includeBody: body.custom_include_body,
        excludeBody: body.custom_exclude_body,
        includeHeaders: body.custom_include_headers,
    };
    request.body = {
        ...body,
        chat_completion_source: resolveChatProtocolSource(CHAT_COMPLETION_SOURCES.CUSTOM, format),
        reverse_proxy: baseUrl,
        proxy_password: request.anonymousCustom ? '' : readSecret(request.user.directories, SECRET_KEYS.CUSTOM, body.secret_id),
    };
    return '';
}

/** Google's OpenAI-compatible address ends in /openai; its own format lives one level up. */
function getCustomApiBaseUrl(customUrl, format) {
    const base = trimTrailingSlash(parseHttpBaseUrl(customUrl, 'Custom endpoint URL').toString());
    return format === CUSTOM_API_FORMATS.GEMINI ? base.replace(/\/openai$/, '') : base;
}

/** The request as the Custom connection sees it, for rules and capability records kept under 'custom'. */
function getCustomIdentityBody(request) {
    return request.customApi
        ? { ...request.body, chat_completion_source: CHAT_COMPLETION_SOURCES.CUSTOM, reverse_proxy: undefined, proxy_password: undefined }
        : request.body;
}

/** Applies the include and exclude body settings of a Custom connection to a native request body. */
function applyCustomApiBody(request, requestBody) {
    if (!request.customApi) return requestBody;
    const { generationConfig, max_tokens: maxTokens, max_output_tokens: maxOutputTokens } = requestBody;
    mergeObjectWithYaml(requestBody, request.customApi.includeBody);
    if (generationConfig && requestBody.generationConfig !== generationConfig) {
        requestBody.generationConfig = { ...generationConfig, ...requestBody.generationConfig };
    }
    excludeKeysByYaml(requestBody, request.customApi.excludeBody);
    if (requestBody.max_tokens !== maxTokens || requestBody.max_output_tokens !== maxOutputTokens) {
        return applyGenerationRequestControls(requestBody, request.body.request_controls);
    }
    return requestBody;
}

function getYamlKeys(yamlString) {
    const values = {};
    mergeObjectWithYaml(values, yamlString);
    return new Set(Object.keys(values));
}

/** Puts the Custom headers on, and the parameter resend around, every provider call of this request. */
function wrapProviderFetch(request, response, background) {
    const { chat_completion_source: source, model } = request.body;
    // LinkAPI streams choose their own transport under Bun by looking at request.fetch.
    if (source === CHAT_COMPLETION_SOURCES.LINKAPI) {
        if (!request.body.stream) request.fetch = withCleanProviderErrors(request, request.fetch || fetch);
        return;
    }
    let send = request.fetch || fetch;
    if (request.customApi) {
        const headers = {};
        mergeObjectWithYaml(headers, request.customApi.includeHeaders);
        const fetchProvider = send;
        // A redirect would carry the Custom key to another address.
        send = (url, config) => fetchProvider(url, { ...config, headers: { ...config.headers, ...headers }, redirect: 'error' });
    }
    request.automaticBodyKeys = new Set();
    const isCustom = Boolean(request.customApi) || source === CHAT_COMPLETION_SOURCES.CUSTOM;
    request.fetch = withCleanProviderErrors(request, withParameterResend(send, {
        scope: [request.user?.profile?.handle, source, model].join('|'),
        protectedKeys: isCustom ? getYamlKeys(request.body.custom_include_body) : new Set(),
        automaticKeys: request.automaticBodyKeys,
        lowerEffort: background,
        onDropped: ids => {
            if (!response.headersSent) response.setHeader?.(DROPPED_PARAMETERS_HEADER, ids.map(id => id.replace(/^auto:/, '')).join(','));
        },
        onLowered: change => {
            const stepDown = { model: String(model), requested: request.reasoningEffortStepDown?.requested ?? change.requested, sent: change.sent };
            request.reasoningEffortStepDown = stepDown;
            if (!response.headersSent) response.setHeader?.(REASONING_STEP_DOWN_HEADER, encodeURIComponent(JSON.stringify(stepDown)));
        },
    }));
}

/** Keeps only the reasoning fields a Chat Completions endpoint can have sent itself. */
function prepareCustomChatReplay(messages, model, apiUrl) {
    if (!Array.isArray(messages)) return;
    const isGoogle = /^https:\/\/generativelanguage\.googleapis\.com\//i.test(String(apiUrl)) && /gemini-(?:[3-9]|helium)/i.test(String(model));
    for (const message of messages) {
        delete message.signature;
        delete message.reasoning_items;
        for (const [index, toolCall] of (Array.isArray(message.tool_calls) ? message.tool_calls : []).entries()) {
            delete toolCall.signature;
            if (isGoogle && index === 0 && !toolCall.extra_content) {
                toolCall.extra_content = { google: { thought_signature: GOOGLE_SIGNATURE_PLACEHOLDER } };
            }
        }
    }
}

/** The bare Claude name behind a routing prefix, with 4.5 written as 4-5. */
function nativeClaudeModelId(model) {
    const id = stripModelBracketTags(model).trim().toLowerCase();
    return id.slice(Math.max(0, id.search(/claude-/))).replace(/(\d)\.(\d)/g, '$1-$2');
}

/**
 * Sends a request to Claude API.
 * @param {express.Request} request Express request
 * @param {express.Response} response Express response
 */
async function sendClaudeRequest(request, response) {
    let apiUrl;
    try {
        apiUrl = parseHttpBaseUrl(request.body.reverse_proxy || API_CLAUDE, 'Claude API URL').toString().replace(/\/$/, '');
    } catch (error) {
        console.warn(`Claude URL validation failed: ${error.message}`);
        return response.status(400).send({ error: true, message: error.message });
    }
    const apiKey = request.body.reverse_proxy ? request.body.proxy_password : readSecret(request.user.directories, SECRET_KEYS.CLAUDE, request.body.secret_id);
    const divider = '-'.repeat(process.stdout.columns);

    if (!apiKey && !request.customApi) {
        console.warn(color.red(`Claude API key is missing.\n${divider}`));
        return response.status(400).send({ error: true });
    }

    try {
        const controller = new AbortController();
        abortOnRequestClose(request, controller, response);
        const additionalHeaders = {};
        const betaHeaders = ['output-128k-2025-02-19', 'context-1m-2025-08-07'];
        const useTools = Array.isArray(request.body.tools) && request.body.tools.length > 0;
        const useSystemPrompt = Boolean(request.body.use_sysprompt);
        // A Custom address may list prefixed names, so the rules read the bare model name and the request keeps the full one.
        const claudeId = nativeClaudeModelId(request.body.model);
        const samplingRule = claudeSamplingRule(claudeId);
        const isFableModel = /claude-(?:fable|mythos)/.test(claudeId);
        // Neconyan: Claude Sonnet 5 and Opus 5 require adaptive thinking and reject sampling params and assistant prefill.
        const isSonnetOrOpus5 = /^claude-(?:sonnet|opus|haiku)-5/.test(claudeId);
        const useThinking = /^claude-(3-7|opus-4|sonnet-4|haiku-4-5|opus-4-5|opus-4-6|opus-4-7|sonnet-4-6)/.test(claudeId) || (isFableModel && enableAdaptiveThinking) || isSonnetOrOpus5;
        const useWebSearch = (/^claude-(3-5|3-7|opus-4|sonnet-4|haiku-4-5|opus-4-5|opus-4-6|opus-4-7|sonnet-4-6)/.test(claudeId) || isFableModel || isSonnetOrOpus5) && Boolean(request.body.enable_web_search);
        const useVerbosity = /^claude-(opus-4-5|opus-4-6|opus-4-7|opus-4-8|sonnet-4-6)/.test(claudeId) || isFableModel || isSonnetOrOpus5;
        const noPrefillModel = /^claude-(opus-4-6|opus-4-7|opus-4-8|sonnet-4-6)/.test(claudeId) || isFableModel || isSonnetOrOpus5;
        // Sonnet 5 and Opus 5 are always adaptive; other adaptive models require the feature flag.
        const isAdaptiveModel = (enableAdaptiveThinking && (/^claude-(opus-4-6|opus-4-7|opus-4-8|sonnet-4-6)/.test(claudeId) || isFableModel)) || isSonnetOrOpus5;
        const convertedPrompt = convertClaudeMessages(request.body.messages, request.body.assistant_prefill, useSystemPrompt, useTools, getPromptNames(request));
        let fixThinkingPrefill = false;
        // Add custom stop sequences
        const stopSequences = [];
        if (Array.isArray(request.body.stop)) {
            stopSequences.push(...request.body.stop);
        }

        let requestBody = {
            /** @type {any} */ system: [],
            messages: convertedPrompt.messages,
            model: request.body.model,
            max_tokens: request.body.max_tokens,
            stop_sequences: stopSequences,
            temperature: request.body.temperature,
            top_p: request.body.top_p,
            top_k: request.body.top_k > 0 ? request.body.top_k : undefined,
            stream: request.body.stream,
        };
        if (useSystemPrompt) {
            if (enableSystemPromptCache && Array.isArray(convertedPrompt.systemPrompt) && convertedPrompt.systemPrompt.length) {
                convertedPrompt.systemPrompt[convertedPrompt.systemPrompt.length - 1].cache_control = { type: 'ephemeral', ttl: cacheTTL };
            }

            requestBody.system = convertedPrompt.systemPrompt;
        } else {
            delete requestBody.system;
        }
        if (useTools) {
            betaHeaders.push('tools-2024-05-16');
            requestBody.tool_choice = { type: request.body.tool_choice };
            requestBody.tools = request.body.tools
                .filter(tool => tool.type === 'function')
                .map(tool => tool.function)
                .map(fn => ({ name: fn.name, description: fn.description, input_schema: flattenSchema(fn.parameters, request.body.chat_completion_source) }));

            if (enableSystemPromptCache && requestBody.tools.length) {
                requestBody.tools[requestBody.tools.length - 1].cache_control = { type: 'ephemeral', ttl: cacheTTL };
            }
        }

        // Structured output is a forced tool
        if (request.structuredPrefill && request.body.json_schema) {
            requestBody.output_config ??= {};
            requestBody.output_config.format = { type: 'json_schema', schema: request.body.json_schema.value };
        } else if (request.body.json_schema) {
            const jsonTool = {
                name: request.body.json_schema.name,
                description: request.body.json_schema.description || 'Well-formed JSON object',
                input_schema: request.body.json_schema.value,
            };
            requestBody.tools = [...(requestBody.tools || []), jsonTool];
            requestBody.tool_choice = { type: 'tool', name: request.body.json_schema.name };
        }

        if (useWebSearch) {
            const webSearchTool = [{
                'type': 'web_search_20250305',
                'name': 'web_search',
            }];
            requestBody.tools = [...webSearchTool, ...(requestBody.tools || [])];
        }

        if (cachingAtDepth !== -1) {
            cachingAtDepthForClaude(convertedPrompt.messages, cachingAtDepth, cacheTTL);
        }

        if (enableSystemPromptCache || cachingAtDepth !== -1) {
            betaHeaders.push('prompt-caching-2024-07-31');
            betaHeaders.push('extended-cache-ttl-2025-04-11');
        }

        if (request.body.claude_disable_temperature) {
            delete requestBody.temperature;
        }

        if (request.body.claude_disable_top_p) {
            delete requestBody.top_p;
        }

        if (samplingRule === 'one' && requestBody.temperature !== undefined) {
            delete requestBody.top_p;
        }

        // Neconyan: Claude 4.7 and later answer any of these with HTTP 400.
        if (samplingRule === 'none') {
            delete requestBody.temperature;
            delete requestBody.top_p;
            delete requestBody.top_k;
        }

        const reasoningEffort = request.body.reasoning_effort;
        const budgetTokens = calculateClaudeBudgetTokens(requestBody.max_tokens, reasoningEffort, requestBody.stream, isAdaptiveModel);
        const alwaysThinks = isFableModel || /^claude-(?:opus|sonnet)-5-(?:[5-9]|\d{2})(?!\d)/.test(claudeId);
        const highVerbosity = ['xhigh', 'max'].includes(request.body.verbosity);

        // Adaptive thinking: returns a string effort level (like Gemini 3)
        if (useThinking && typeof budgetTokens === 'string') {
            fixThinkingPrefill = true;
            requestBody.thinking = { type: 'adaptive' };
            // Neconyan: newer models omit the thought text unless a summary is asked for.
            if (samplingRule === 'none' && request.body.include_reasoning) {
                requestBody.thinking.display = 'summarized';
            }
            requestBody.output_config ??= {};
            requestBody.output_config.effort = budgetTokens;
            // Samplers are not allowed while thinking.
            delete requestBody.temperature;
            delete requestBody.top_p;
            delete requestBody.top_k;
        } else if (useThinking && Number.isInteger(budgetTokens)) {
            // Traditional thinking: returns a numeric budget
            fixThinkingPrefill = true;
            const minThinkTokens = 1024;
            if (requestBody.max_tokens <= minThinkTokens) {
                const newValue = requestBody.max_tokens + minThinkTokens;
                console.warn(color.yellow(`Claude thinking requires a minimum of ${minThinkTokens} response tokens.`));
                console.info(color.blue(`Increasing response length to ${newValue}.`));
                requestBody.max_tokens = newValue;
            }
            requestBody.thinking = {
                type: 'enabled',
                budget_tokens: budgetTokens,
            };

            // NO I CAN'T SILENTLY IGNORE THE TEMPERATURE.
            delete requestBody.temperature;
            delete requestBody.top_p;
            delete requestBody.top_k;
        } else if (alwaysThinks) {
            // Neconyan: these models refuse 'disabled'. Without a thinking field they think and leave the text out.
            if (/^claude-sonnet-5-5(?!\d)/.test(claudeId) && reasoningEffort === 'none' && !highVerbosity) {
                requestBody.thinking = { type: 'between_tools' };
            } else if (request.body.include_reasoning) {
                requestBody.thinking = { type: 'adaptive', display: 'summarized' };
            }
        } else if (isSonnetOrOpus5 && budgetTokens === null && !(highVerbosity && !/^claude-sonnet-5(?!-\d(?!\d))/.test(claudeId))) {
            // Neconyan: Claude 5 enables adaptive thinking by default; explicitly disable when effort is none/auto.
            // Opus 5 and Haiku 5.5 refuse that above high effort, which verbosity sets here.
            requestBody.thinking = { type: 'disabled' };
        }

        // Signed thoughts are only accepted back while the model is thinking.
        const thinks = requestBody.thinking ? requestBody.thinking.type !== 'disabled' : alwaysThinks;
        if (!thinks || !useTools) {
            for (const message of convertedPrompt.messages) {
                message.content = message.content.filter(block => !['thinking', 'redacted_thinking'].includes(block.type));
            }
        }

        if ((fixThinkingPrefill || noPrefillModel) && convertedPrompt.messages.length && convertedPrompt.messages[convertedPrompt.messages.length - 1].role === 'assistant') {
            convertedPrompt.messages[convertedPrompt.messages.length - 1].role = 'user';
        }

        // Verbosity = 'effort' (same values as OpenAI) - only if not already set by adaptive thinking
        if (useVerbosity && request.body.verbosity && !requestBody.output_config?.effort) {
            betaHeaders.push('effort-2025-11-24');
            requestBody.output_config ??= {};
            requestBody.output_config.effort = request.body.verbosity;
        }

        if (betaHeaders.length) {
            additionalHeaders['anthropic-beta'] = betaHeaders.join(',');
        }

        requestBody = applyCustomApiBody(request, requestBody);
        logVerboseGenerationRequest('Claude', request, requestBody);

        const requestUrl = apiUrl + '/messages';
        const requestOptions = {
            method: 'POST',
            signal: controller.signal,
            body: JSON.stringify(requestBody),
            headers: {
                'Content-Type': 'application/json',
                'anthropic-version': '2023-06-01',
                ...(apiKey ? { 'x-api-key': apiKey } : {}),
                ...additionalHeaders,
            },
        };
        // Neconyan: node-fetch's stream pipeline leaks Bun timeout rejections; direct HTTPS preserves global agents.
        // The prefill probe is not a transport: it only inspects fetch replies, so Bun keeps its own path.
        const useBunTransport = (!request.fetch || isAssistantPrefillProbe(request.fetch)) && isBunRuntime()
            && request.body.stream && request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.LINKAPI;
        const generateResponse = useBunTransport
            ? await inspectAssistantPrefillTransport(request.fetch, await fetchBunLinkApiStream(requestUrl, requestOptions))
            : await (request.fetch || fetch)(requestUrl, requestOptions);

        if (request.body.stream) {
            // Pipe remote SSE stream to Express response
            forwardFetchResponse(generateResponse, response, request, () => controller.abort());
        } else {
            if (!generateResponse.ok) {
                const generateResponseText = await generateResponse.text();
                console.warn(color.red(`Claude API returned error: ${generateResponse.status} ${generateResponse.statusText}\n${generateResponseText}\n${divider}`));
                // Neconyan: forward upstream error body/status so the client toast shows the real cause (401→400 per forwardFetchResponse convention)
                const errorBody = tryParse(generateResponseText) ?? { error: { message: generateResponseText || generateResponse.statusText } };
                return response.status(generateResponse.status === 401 ? 400 : generateResponse.status).send(errorBody);
            }

            /** @type {any} */
            const generateResponseJson = await generateResponse.json();
            if (generateResponseJson.structured_prefill_wire) return response.send(generateResponseJson);
            // Neconyan: scan all content blocks for the first text block, not just
            // content[0]. When adaptive thinking is enabled, content[0] is a thinking
            // block ({ type: 'thinking', thinking: '...' }) with no .text property,
            // causing empty responses for Fable and other thinking-enabled models.
            const textBlock = Array.isArray(generateResponseJson?.content)
                ? generateResponseJson.content.find(block => block?.type === 'text')
                : null;
            const responseText = textBlock?.text || generateResponseJson?.content?.[0]?.text || '';
            console.debug('Claude response:', summarizeLlmPayloadForLog(generateResponseJson));

            // Wrap it back to OAI format + save the original content
            const usage = generateResponseJson.usage || {};
            const reply = { choices: [{ message: { content: responseText }, finish_reason: generateResponseJson.stop_reason === 'max_tokens' ? 'length' : generateResponseJson.stop_reason }],
                content: generateResponseJson.content, usage: { prompt_tokens: (usage.input_tokens || 0) + (usage.cache_creation_input_tokens || 0) + (usage.cache_read_input_tokens || 0), completion_tokens: usage.output_tokens || 0 } };
            return response.send(reply);
        }
    } catch (error) {
        console.error(color.red(`Error communicating with Claude: ${error}\n${divider}`));
        if (!response.headersSent) {
            return response.status(500).send({ error: true });
        }
    }
}

/**
 * Sends a request to Google AI API.
 * @param {express.Request} request Express request
 * @param {express.Response} response Express response
 */
async function sendMakerSuiteRequest(request, response) {
    const useVertexAi = request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.VERTEXAI;
    const apiName = useVertexAi ? 'Google Vertex AI' : 'Google AI Studio';
    let apiUrl;
    let apiKey;

    let authHeader;
    let authType;
    let safeModel;

    try {
        safeModel = validateGoogleModelPath(request.body.model);
        if (useVertexAi) {
            apiUrl = parseHttpBaseUrl(request.body.reverse_proxy || API_VERTEX_AI, 'Vertex AI URL');
            if (!request.body.reverse_proxy) {
                validateVertexRegion(request.body.vertexai_region);
                if ((request.body.vertexai_auth_mode || 'express') === 'express' && request.body.vertexai_express_project_id) {
                    validateSafePathSegment(request.body.vertexai_express_project_id, 'Vertex AI project ID');
                }
            }

            const auth = await getVertexAIAuth(request);
            authHeader = auth.authHeader;
            authType = auth.authType;
            console.debug(`Using Vertex AI authentication type: ${authType}`);
        } else {
            apiUrl = parseHttpBaseUrl(request.body.reverse_proxy || API_MAKERSUITE, 'Google AI Studio URL');
            apiKey = request.body.reverse_proxy ? request.body.proxy_password : readSecret(request.user.directories, SECRET_KEYS.MAKERSUITE, request.body.secret_id);

            if (!request.body.reverse_proxy && !apiKey) {
                console.warn(`${apiName} API key is missing.`);
                return response.status(400).send({ error: true });
            }

            authHeader = `Bearer ${apiKey}`;
            authType = 'api_key';
        }
    } catch (error) {
        console.warn(`${apiName} validation/authentication failed: ${error.message}`);
        return response.status(400).send({ error: true, message: error.message });
    }

    const model = safeModel;
    const stream = Boolean(request.body.stream);
    const enableWebSearch = Boolean(request.body.enable_web_search);
    const requestImages = Boolean(request.body.request_images);
    // Neconyan divergence: a bare String() turns an absent effort into "undefined", which Gemini 3 would forward as a thinking level.
    const reasoningEffort = String(request.body.reasoning_effort ?? '');
    const includeReasoning = Boolean(request.body.include_reasoning);
    // Neconyan divergence: a bare String() turns absent image settings into "undefined", which would reach Gemini as the aspect ratio and image size.
    const aspectRatio = String(request.body.request_image_aspect_ratio ?? '');
    const imageSize = String(request.body.request_image_resolution ?? '');
    const isGemma = model.includes('gemma');
    const isLearnLM = model.includes('learnlm');

    const responseMimeType = request.body.responseMimeType ?? (request.body.json_schema ? 'application/json' : undefined);
    const responseSchema = request.body.responseSchema ?? (request.body.json_schema ? request.body.json_schema.value : undefined);

    const generationConfig = {
        stopSequences: request.body.stop,
        candidateCount: 1,
        maxOutputTokens: request.body.max_tokens,
        temperature: request.body.temperature,
        topP: request.body.top_p,
        topK: request.body.top_k || undefined,
        responseMimeType: responseMimeType,
        responseSchema: responseSchema,
        seed: request.body.seed,
    };
    if (request.structuredPrefill && request.body.json_schema) {
        delete generationConfig.responseSchema;
        generationConfig.responseJsonSchema = request.body.json_schema.value;
    }

    function getGeminiBody() {
        // #region UGLY MODEL LISTS AREA


        const isThinkingConfigModel = m => (/^gemini-2.5-(flash|pro)/.test(m) && !/-image(-preview)?$/.test(m)) || (/^gemini-3[.\d]*-(flash|pro)/.test(m)) || (/^gemini-(?:[4-9]|helium)/.test(m) && !/-image/.test(m));
        const isImageSizeModel = m => /^gemini-3/.test(m);
        const noSamplingModel = geminiIgnoresSampling(model);

        const noSearchModels = [
            'gemini-2.0-flash-lite',
            'gemini-2.0-flash-lite-001',
            'gemini-2.0-flash-lite-preview-02-05',
            'gemini-robotics-er-1.5-preview',
        ];
        // #endregion

        if (!Array.isArray(generationConfig.stopSequences) || !generationConfig.stopSequences.length) {
            delete generationConfig.stopSequences;
        }

        if (noSamplingModel) {
            delete generationConfig.temperature;
            delete generationConfig.topP;
            delete generationConfig.topK;
            delete generationConfig.candidateCount;
        }

        const enableImageModality = requestImages && GOOGLE_IMAGE_GENERATION_MODELS.includes(model);
        const enableImageConfig = enableImageModality && (aspectRatio || imageSize);
        if (enableImageModality) {
            generationConfig.responseModalities = ['text', 'image'];
            if (enableImageConfig) {
                const imageConfig = {};
                if (imageSize && isImageSizeModel(model)) {
                    imageConfig.imageSize = imageSize;
                }
                if (aspectRatio) {
                    imageConfig.aspectRatio = aspectRatio;
                }
                if (Object.keys(imageConfig).length > 0) {
                    generationConfig.imageConfig = imageConfig;
                }
            }
        }

        const useSystemPrompt = !enableImageModality && !isGemma && request.body.use_sysprompt;

        const tools = [];
        const prompt = convertGooglePrompt(request.body.messages, model, useSystemPrompt, getPromptNames(request));
        const safetySettings = [...GEMINI_SAFETY, ...(useVertexAi ? VERTEX_SAFETY : [])];

        if (Array.isArray(request.body.tools) && request.body.tools.length > 0 && !enableImageModality && !isGemma) {
            const functionDeclarations = [];
            const customTools = [];
            for (const tool of request.body.tools) {
                if (tool.type === 'function') {
                    if (tool.function.parameters?.$schema) {
                        delete tool.function.parameters.$schema;
                    }
                    if (tool.function.parameters?.properties && Object.keys(tool.function.parameters.properties).length === 0) {
                        delete tool.function.parameters;
                    }
                    functionDeclarations.push(tool.function);
                } else if (tool[tool.type]) {
                    customTools.push({ [tool.type]: tool[tool.type] });
                }
            }
            if (functionDeclarations.length > 0) {
                tools.push({ function_declarations: functionDeclarations });
            }
            // Custom tools are only supported when no function calling is present
            if (functionDeclarations.length === 0 && customTools.length > 0) {
                tools.push(...customTools);
            }
        }

        if (enableWebSearch && !enableImageModality && !isGemma && !isLearnLM && !noSearchModels.includes(model)) {
            // Tool use with function calling is unsupported
            if (!tools.some(t => t.function_declarations)) {
                tools.push({ google_search: {} });
            }
        }

        if (isThinkingConfigModel(model) || ((request.reasoningCapabilities?.nativeFallback || request.reasoningCapabilities?.reason === 'documented-native-efforts') && reasoningEffort)) {
            const thinkingConfig = {};
            const shouldIncludeThoughts = includeReasoning;

            const thinkingBudget = (request.reasoningCapabilities?.nativeFallback || request.reasoningCapabilities?.reason === 'documented-native-efforts') && reasoningEffort
                ? reasoningEffort : calculateGoogleBudgetTokens(generationConfig.maxOutputTokens, reasoningEffort, model);
            if (typeof thinkingBudget === 'number' && Number.isInteger(thinkingBudget)) {
                thinkingConfig.thinkingBudget = thinkingBudget;
            }

            if (typeof thinkingBudget === 'string' && thinkingBudget.length > 0) {
                thinkingConfig.thinkingLevel = thinkingBudget;
            }

            // Vertex doesn't allow mixing disabled thinking with includeThoughts
            if (shouldIncludeThoughts && useVertexAi && thinkingBudget === 0) {
                console.info('Thinking budget is 0, but includeThoughts is true. Thoughts will not be included in the response.');
            } else if (shouldIncludeThoughts) {
                thinkingConfig.includeThoughts = true;
            }

            if (Object.keys(thinkingConfig).length > 0) {
                generationConfig.thinkingConfig = thinkingConfig;
            }
        }

        let body = {
            contents: prompt.contents,
            safetySettings: safetySettings,
            generationConfig: generationConfig,
        };

        if (useSystemPrompt && Array.isArray(prompt.system_instruction.parts) && prompt.system_instruction.parts.length) {
            body.systemInstruction = prompt.system_instruction;
        }

        if (tools.length) {
            body.tools = tools;

            const toolChoice = request.body.tool_choice;
            let functionCallingConfig;

            // Translate OpenAI's `tool_choice` to Gemini's `functionCallingConfig`
            if (typeof toolChoice === 'string') {
                switch (toolChoice) {
                    case 'none':
                        functionCallingConfig = { mode: 'NONE' };
                        break;
                    case 'required':
                        functionCallingConfig = { mode: 'ANY' };
                        break;
                    case 'auto':
                        functionCallingConfig = { mode: 'AUTO' };
                        break;
                }
            } else if (typeof toolChoice === 'object' && toolChoice?.function?.name) {
                // Force a specific function call
                functionCallingConfig = {
                    mode: 'ANY',
                    allowedFunctionNames: [toolChoice.function.name],
                };
            }

            if (functionCallingConfig) {
                body.toolConfig = { functionCallingConfig };
            }
        }

        return body;
    }

    const body = applyCustomApiBody(request, getGeminiBody());
    logVerboseGenerationRequest(apiName, request, body);

    try {
        const controller = new AbortController();
        abortOnRequestClose(request, controller, response);

        const apiVersion = getConfigValue('gemini.apiVersion', 'v1beta');
        const responseType = (stream ? 'streamGenerateContent' : 'generateContent');

        let url;
        let headers = {
            'Content-Type': 'application/json',
        };

        if (useVertexAi) {
            if (authType === 'express') {
                // For Express mode (API key authentication), use the key parameter
                const keyParam = authHeader.replace('Bearer ', '');
                const resolved = resolveVertexAiBaseUrl(request.body.vertexai_region, { includeVersion: false });
                const region = resolved.region;
                const projectId = request.body.vertexai_express_project_id
                    ? validateSafePathSegment(request.body.vertexai_express_project_id, 'Vertex AI project ID')
                    : '';
                const baseUrl = resolved.baseUrl;
                if (projectId) {
                    const globalResolved = resolveVertexAiBaseUrl('global', { includeVersion: false });
                    const rawUrl = `${globalResolved.baseUrl}/v1/projects/${projectId}/locations/${region}/publishers/google/models/${model}:${responseType}?key=${encodeURIComponent(keyParam)}${stream ? '&alt=sse' : ''}`;
                    url = assertSameOriginHttpUrl(rawUrl, globalResolved.origin, 'Vertex AI URL').toString();
                } else {
                    const rawUrl = `${baseUrl}/v1/publishers/google/models/${model}:${responseType}?key=${encodeURIComponent(keyParam)}${stream ? '&alt=sse' : ''}`;
                    url = assertSameOriginHttpUrl(rawUrl, resolved.origin, 'Vertex AI URL').toString();
                }
            } else if (authType === 'full') {
                // For Full mode (service account authentication), use project-specific URL
                // Get project ID from Service Account JSON
                const serviceAccountJson = readSecret(request.user.directories, SECRET_KEYS.VERTEXAI_SERVICE_ACCOUNT, request.body.secret_id);
                if (!serviceAccountJson) {
                    console.warn('Vertex AI Service Account JSON is missing.');
                    return response.status(400).send({ error: true });
                }

                let projectId;
                try {
                    const serviceAccount = JSON.parse(serviceAccountJson);
                    projectId = getProjectIdFromServiceAccount(serviceAccount);
                } catch (error) {
                    console.error('Failed to extract project ID from Service Account JSON:', error);
                    return response.status(400).send({ error: true });
                }
                const resolved = resolveVertexAiBaseUrl(request.body.vertexai_region, { includeVersion: false });
                const region = resolved.region;
                const rawUrl = `${resolved.baseUrl}/v1/projects/${projectId}/locations/${region}/publishers/google/models/${model}:${responseType}${stream ? '?alt=sse' : ''}`;
                url = assertSameOriginHttpUrl(rawUrl, resolved.origin, 'Vertex AI URL').toString();
                headers['Authorization'] = authHeader;
            } else {
                // For proxy mode, use the original URL with Authorization header
                const baseUrl = getGoogleApiBaseUrl(apiUrl.toString(), 'v1');
                const rawUrl = `${baseUrl}/publishers/google/models/${model}:${responseType}${stream ? '?alt=sse' : ''}`;
                url = assertSameOriginHttpUrl(rawUrl, apiUrl, 'Vertex AI reverse proxy URL').toString();
                headers['Authorization'] = authHeader;
            }
        } else {
            const baseUrl = getGoogleApiBaseUrl(apiUrl.toString(), apiVersion);
            const rawUrl = `${baseUrl}/models/${model}:${responseType}?key=${encodeURIComponent(apiKey ?? '')}${stream ? '&alt=sse' : ''}`;
            url = assertSameOriginHttpUrl(rawUrl, apiUrl, 'Google AI Studio URL').toString();
        }

        const generateResponse = await (request.fetch || fetch)(url, {
            body: JSON.stringify(body),
            method: 'POST',
            headers: headers,
            signal: controller.signal,
        });

        if (stream) {
            try {
                // Pipe remote SSE stream to Express response
                forwardFetchResponse(generateResponse, response, request, () => controller.abort());
            } catch (error) {
                console.error('Error forwarding streaming response:', error);
                if (!response.headersSent) {
                    return response.status(500).send({ error: true });
                }
            }
        } else {
            if (!generateResponse.ok) {
                const errorText = await generateResponse.text();
                console.warn(`${apiName} API returned error: ${generateResponse.status} ${generateResponse.statusText} ${errorText}`);
                const errorJson = tryParse(errorText) ?? { error: true };
                return response.status(500).send(errorJson);
            }

            /** @type {any} */
            const generateResponseJson = await generateResponse.json();

            if (generateResponseJson.structured_prefill_wire) return response.send(generateResponseJson);
            const candidates = generateResponseJson?.candidates;
            if (!candidates || candidates.length === 0) {
                let message = `${apiName} API returned no candidate`;
                console.warn(message, generateResponseJson);
                if (generateResponseJson?.promptFeedback?.blockReason) {
                    message += `\nPrompt was blocked due to : ${generateResponseJson.promptFeedback.blockReason}`;
                }
                return response.send({ error: { message }, ...(classifyGenerationOutcome(generateResponseJson) ? { choices: [{ finish_reason: classifyGenerationOutcome(generateResponseJson).reason, message: { content: '' } }] } : {}) });
            }

            const responseContent = candidates[0].content ?? candidates[0].output;
            const functionCall = (candidates?.[0]?.content?.parts ?? []).some(part => part.functionCall);
            const inlineData = (candidates?.[0]?.content?.parts ?? []).some(part => part.inlineData);
            console.debug(`${apiName} response:`, summarizeLlmPayloadForLog(generateResponseJson));

            const responseText = typeof responseContent === 'string' ? responseContent : responseContent?.parts?.filter(part => !part.thought)?.map(part => part.text)?.join('\n\n');
            if (!responseText && !functionCall && !inlineData) {
                let message = `${apiName} Candidate text empty`;
                console.warn(message, generateResponseJson);
                return response.send({ error: { message }, ...(classifyGenerationOutcome(generateResponseJson) ? { choices: [{ finish_reason: classifyGenerationOutcome(generateResponseJson).reason, message: { content: '' } }] } : {}) });
            }

            // Wrap it back to OAI format (responseContent includes thought signatures in parts array)
            const usage = generateResponseJson.usageMetadata || {};
            const reply = { choices: [{ message: { content: responseText }, finish_reason: candidates[0].finishReason === 'MAX_TOKENS' ? 'length' : candidates[0].finishReason }],
                responseContent, usage: { prompt_tokens: usage.promptTokenCount || 0, completion_tokens: (usage.candidatesTokenCount || 0) + (usage.thoughtsTokenCount || 0) } };
            return response.send(reply);
        }
    } catch (error) {
        // The key travels in the request URL, which a network failure quotes in its message.
        console.error(`Error communicating with ${apiName} API:`, String(error?.message ?? error).replace(/([?&]key=)[^&\s]+/g, '$1[redacted]'));
        if (!response.headersSent) {
            return response.status(500).send({ error: true });
        }
    }
}

/**
 * Sends a request to AI21 API.
 * @param {express.Request} request Express request
 * @param {express.Response} response Express response
 */
async function sendAI21Request(request, response) {
    if (!request.body) return response.sendStatus(400);

    const apiKey = readSecret(request.user.directories, SECRET_KEYS.AI21, request.body.secret_id);
    if (!apiKey) {
        console.warn('AI21 API key is missing.');
        return response.status(400).send({ error: true });
    }

    const bodyParams = {};
    const controller = new AbortController();
    abortOnRequestClose(request, controller, response);
    // Hack to support JSON schema
    if (request.body.json_schema) {
        bodyParams.response_format = {
            type: 'json_object',
        };
        const message = {
            role: 'user',
            content: `JSON schema for the response:\n${JSON.stringify(request.body.json_schema.value, null, 4)}`,
        };
        request.body.messages.push(message);
    }
    const convertedPrompt = convertAI21Messages(request.body.messages, getPromptNames(request));
    const body = {
        messages: convertedPrompt,
        model: request.body.model,
        max_tokens: request.body.max_tokens,
        temperature: request.body.temperature,
        top_p: request.body.top_p,
        stop: request.body.stop,
        stream: request.body.stream,
        tools: request.body.tools,
        ...bodyParams,
    };
    const options = {
        method: 'POST',
        headers: {
            accept: 'application/json',
            'content-type': 'application/json',
            Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify(body),
        signal: controller.signal,
    };

    logVerboseGenerationRequest('AI21', request, body);

    try {
        const generateResponse = await (request.fetch || fetch)(API_AI21 + '/chat/completions', options);
        if (request.body.stream) {
            forwardFetchResponse(generateResponse, response, request, () => controller.abort());
        } else {
            if (!generateResponse.ok) {
                const errorText = await generateResponse.text();
                console.warn(`AI21 API returned error: ${generateResponse.status} ${generateResponse.statusText} ${errorText}`);
                const errorJson = tryParse(errorText) ?? { error: true };
                return response.status(500).send(errorJson);
            }
            const generateResponseJson = await generateResponse.json();
            console.debug('AI21 response:', summarizeLlmPayloadForLog(generateResponseJson));
            return response.send(generateResponseJson);
        }
    } catch (error) {
        console.error('Error communicating with AI21 API: ', error);
        if (!response.headersSent) {
            response.send({ error: true });
        } else {
            response.end();
        }
    }
}

/**
 * Sends a request to MistralAI API.
 * @param {express.Request} request Express request
 * @param {express.Response} response Express response
 */
async function sendMistralAIRequest(request, response) {
    let apiUrl;
    try {
        apiUrl = parseHttpBaseUrl(request.body.reverse_proxy || API_MISTRAL, 'MistralAI API URL').toString().replace(/\/$/, '');
    } catch (error) {
        console.warn(`MistralAI URL validation failed: ${error.message}`);
        return response.status(400).send({ error: true, message: error.message });
    }
    const apiKey = request.body.reverse_proxy ? request.body.proxy_password : readSecret(request.user.directories, SECRET_KEYS.MISTRALAI, request.body.secret_id);

    if (!apiKey) {
        console.warn('MistralAI API key is missing.');
        return response.status(400).send({ error: true });
    }

    try {
        const messages = convertMistralMessages(request.body.messages, getPromptNames(request));
        const controller = new AbortController();
        abortOnRequestClose(request, controller, response);

        const requestBody = {
            'model': request.body.model,
            'messages': messages,
            'temperature': request.body.temperature,
            'top_p': request.body.top_p,
            'frequency_penalty': request.body.frequency_penalty,
            'presence_penalty': request.body.presence_penalty,
            'max_tokens': request.body.max_tokens,
            'stream': request.body.stream,
            'safe_prompt': request.body.safe_prompt,
            'random_seed': request.body.seed === -1 ? undefined : request.body.seed,
            'stop': Array.isArray(request.body.stop) && request.body.stop.length > 0 ? request.body.stop : undefined,
        };

        if ((request.reasoningCapabilities?.provenance === 'mistralai-documentation' || request.reasoningCapabilities?.nativeFallback) && request.body.reasoning_effort) {
            requestBody.reasoning_effort = request.body.reasoning_effort;
        }

        if (Array.isArray(request.body.tools) && request.body.tools.length > 0) {
            requestBody['tools'] = request.body.tools;
            requestBody['tool_choice'] = request.body.tool_choice;
        }

        if (request.body.json_schema) {
            requestBody['response_format'] = {
                type: 'json_schema',
                json_schema: {
                    name: request.body.json_schema.name,
                    description: request.body.json_schema.description,
                    schema: request.body.json_schema.value,
                    strict: request.body.json_schema.strict ?? true,
                },
            };
        }

        const config = {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': 'Bearer ' + apiKey,
            },
            body: JSON.stringify(requestBody),
            signal: controller.signal,
            timeout: 0,
        };

        logVerboseGenerationRequest('MistralAI', request, requestBody);

        const generateResponse = await (request.fetch || fetch)(apiUrl + '/chat/completions', config);
        if (request.body.stream) {
            forwardFetchResponse(generateResponse, response, request, () => controller.abort());
        } else {
            if (!generateResponse.ok) {
                const errorText = await generateResponse.text();
                console.warn(`MistralAI API returned error: ${generateResponse.status} ${generateResponse.statusText} ${errorText}`);
                const errorJson = tryParse(errorText) ?? { error: true };
                return response.status(500).send(errorJson);
            }
            const generateResponseJson = await generateResponse.json();
            console.debug('MistralAI response:', summarizeLlmPayloadForLog(generateResponseJson));
            return response.send(generateResponseJson);
        }
    } catch (error) {
        console.error('Error communicating with MistralAI API: ', error);
        if (!response.headersSent) {
            response.send({ error: true });
        } else {
            response.end();
        }
    }
}

/**
 * Sends a request to Cohere API.
 * @param {express.Request} request Express request
 * @param {express.Response} response Express response
 */
async function sendCohereRequest(request, response) {
    const apiKey = readSecret(request.user.directories, SECRET_KEYS.COHERE, request.body.secret_id);
    const controller = new AbortController();
    abortOnRequestClose(request, controller, response);

    if (!apiKey) {
        console.warn('Cohere API key is missing.');
        return response.status(400).send({ error: true });
    }

    try {
        const convertedHistory = convertCohereMessages(request.body.messages, getPromptNames(request));
        const tools = [];
        const toolChoice = String(request.body.tool_choice ?? '').toUpperCase();

        if (Array.isArray(request.body.tools) && request.body.tools.length > 0) {
            tools.push(...request.body.tools);
            tools.forEach(tool => {
                if (tool?.function?.parameters?.$schema) {
                    delete tool.function.parameters.$schema;
                }
            });
        }

        // https://docs.cohere.com/reference/chat
        const requestBody = {
            stream: Boolean(request.body.stream),
            model: request.body.model,
            messages: convertedHistory.chatHistory,
            temperature: request.body.temperature,
            max_tokens: request.body.max_tokens,
            k: request.body.top_k > 0 ? request.body.top_k : undefined,
            p: request.body.top_p,
            seed: request.body.seed,
            stop_sequences: request.body.stop,
            frequency_penalty: request.body.frequency_penalty,
            presence_penalty: request.body.presence_penalty,
            documents: [],
            tools: tools,
            tool_choice: ['REQUIRED', 'NONE'].includes(toolChoice) ? toolChoice : undefined,
        };

        const canDoSafetyMode = String(request.body.model).endsWith('08-2024');
        if (canDoSafetyMode) {
            requestBody.safety_mode = 'OFF';
        }

        if (request.body.json_schema) {
            requestBody.response_format = {
                type: request.structuredPrefill ? 'json_object' : 'json_schema',
                schema: request.body.json_schema.value,
            };
        }

        logVerboseGenerationRequest('Cohere', request, requestBody);

        const config = {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': 'Bearer ' + apiKey,
            },
            body: JSON.stringify(requestBody),
            signal: controller.signal,
            timeout: 0,
        };

        const apiUrl = API_COHERE_V2 + '/chat';

        if (request.body.stream) {
            const stream = await (request.fetch || fetch)(apiUrl, config);
            forwardFetchResponse(stream, response, request, () => controller.abort());
        } else {
            const generateResponse = await (request.fetch || fetch)(apiUrl, config);
            if (!generateResponse.ok) {
                const errorText = await generateResponse.text();
                console.warn(`Cohere API returned error: ${generateResponse.status} ${generateResponse.statusText} ${errorText}`);
                const errorJson = tryParse(errorText) ?? { error: true };
                return response.status(500).send(errorJson);
            }
            const generateResponseJson = await generateResponse.json();
            console.debug('Cohere response:', summarizeLlmPayloadForLog(generateResponseJson));
            return response.send(generateResponseJson);
        }
    } catch (error) {
        console.error('Error communicating with Cohere API: ', error);
        if (!response.headersSent) {
            response.send({ error: true });
        } else {
            response.end();
        }
    }
}

/**
 * Sends a request to DeepSeek API.
 * @param {express.Request} request Express request
 * @param {express.Response} response Express response
 */
async function sendDeepSeekRequest(request, response) {
    let apiUrl;
    try {
        apiUrl = parseHttpBaseUrl(request.body.reverse_proxy || API_DEEPSEEK, 'DeepSeek API URL').toString().replace(/\/$/, '');
    } catch (error) {
        console.warn(`DeepSeek URL validation failed: ${error.message}`);
        return response.status(400).send({ error: true, message: error.message });
    }
    const apiKey = request.body.reverse_proxy ? request.body.proxy_password : readSecret(request.user.directories, SECRET_KEYS.DEEPSEEK, request.body.secret_id);

    if (!apiKey && !request.body.reverse_proxy) {
        console.warn('DeepSeek API key is missing.');
        return response.status(400).send({ error: true });
    }

    const controller = new AbortController();
    abortOnRequestClose(request, controller, response);

    try {
        let bodyParams = {};
        const isThinkingModel = /(?:^|-)reasoner$|deepseek-v4|^deepseek-flash$/i.test(String(request.body.model || ''));
        const disableNativeThinking = request.reasoningCapabilities?.provenance === 'deepseek-documentation' && request.body.reasoning_effort === 'none';
        const effectiveThinking = isThinkingModel && !disableNativeThinking;

        if (request.body.logprobs > 0 && !effectiveThinking) {
            bodyParams['top_logprobs'] = request.body.logprobs;
            bodyParams['logprobs'] = true;
        }

        if ((isThinkingModel || request.reasoningCapabilities?.nativeFallback) && request.body.reasoning_effort && (!['auto', 'none'].includes(request.body.reasoning_effort) || disableNativeThinking || request.reasoningCapabilities?.nativeFallback)) {
            bodyParams['reasoning_effort'] = toWireReasoningEffort(request.body.reasoning_effort);
        }

        if (Array.isArray(request.body.tools) && request.body.tools.length > 0) {
            bodyParams['tools'] = request.body.tools;
            bodyParams['tool_choice'] = request.body.tool_choice;

            // DeepSeek doesn't permit empty required arrays
            bodyParams.tools.forEach(tool => {
                const required = tool?.function?.parameters?.required;
                if (Array.isArray(required) && required.length === 0) {
                    delete tool.function.parameters.required;
                }
            });
        }

        const inputMessages = disableNativeThinking ? structuredClone(request.body.messages) : request.body.messages;
        if (disableNativeThinking && Array.isArray(inputMessages)) {
            for (const message of inputMessages) if (message && typeof message === 'object') delete message.reasoning_content;
        }

        // Hack to support JSON schema
        if (request.body.json_schema) {
            bodyParams.response_format = {
                type: 'json_object',
            };
            const message = {
                role: 'user',
                content: `JSON schema for the response:\n${JSON.stringify(request.body.json_schema.value, null, 4)}`,
            };
            inputMessages.push(message);
        }

        const processedMessages = addAssistantPrefix(postProcessPrompt(inputMessages, PROMPT_PROCESSING_TYPE.SEMI_TOOLS, getPromptNames(request)), bodyParams.tools, 'prefix');

        if (effectiveThinking && bodyParams.tools) {
            addReasoningContentToToolCalls(processedMessages);
        } else if (isThinkingModel) {
            for (const message of processedMessages) {
                if (message && typeof message === 'object' && 'reasoning_content' in message) {
                    delete message.reasoning_content;
                }
            }
        }

        const requestBody = {
            'messages': processedMessages,
            'model': request.body.model,
            'temperature': request.body.temperature,
            'max_tokens': request.body.max_tokens,
            'stream': request.body.stream,
            'presence_penalty': request.body.presence_penalty,
            'frequency_penalty': request.body.frequency_penalty,
            'top_p': request.body.top_p,
            'stop': request.body.stop,
            'seed': request.body.seed,
            ...bodyParams,
        };

        const config = {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': 'Bearer ' + apiKey,
            },
            body: JSON.stringify(requestBody),
            signal: controller.signal,
        };

        logVerboseGenerationRequest('DeepSeek', request, requestBody);

        const generateResponse = await (request.fetch || fetch)(apiUrl + '/chat/completions', config);

        if (request.body.stream) {
            forwardFetchResponse(generateResponse, response, request, () => controller.abort());
        } else {
            if (!generateResponse.ok) {
                const errorText = await generateResponse.text();
                console.warn(`DeepSeek API returned error: ${generateResponse.status} ${generateResponse.statusText} ${errorText}`);
                const errorJson = tryParse(errorText) ?? { error: true };
                return response.status(500).send(errorJson);
            }
            const generateResponseJson = await generateResponse.json();
            console.debug('DeepSeek response:', summarizeLlmPayloadForLog(generateResponseJson));
            return response.send(generateResponseJson);
        }
    } catch (error) {
        console.error('Error communicating with DeepSeek API: ', error);
        if (!response.headersSent) {
            response.send({ error: true });
        } else {
            response.end();
        }
    }
}

/**
 * Sends a request to XAI API.
 * @param {express.Request} request Express request
 * @param {express.Response} response Express response
 */
async function sendXaiRequest(request, response) {
    let apiUrl;
    try {
        apiUrl = parseHttpBaseUrl(request.body.reverse_proxy || API_XAI, 'xAI API URL').toString().replace(/\/$/, '');
    } catch (error) {
        console.warn(`xAI URL validation failed: ${error.message}`);
        return response.status(400).send({ error: true, message: error.message });
    }
    const apiKey = request.body.reverse_proxy ? request.body.proxy_password : readSecret(request.user.directories, SECRET_KEYS.XAI, request.body.secret_id);

    if (!apiKey && !request.body.reverse_proxy) {
        console.warn('xAI API key is missing.');
        return response.status(400).send({ error: true });
    }

    const controller = new AbortController();
    abortOnRequestClose(request, controller, response);

    try {
        let bodyParams = {};

        if (request.body.logprobs > 0) {
            bodyParams['top_logprobs'] = request.body.logprobs;
            bodyParams['logprobs'] = true;
        }

        if (Array.isArray(request.body.tools) && request.body.tools.length > 0) {
            bodyParams['tools'] = request.body.tools;
            bodyParams['tool_choice'] = request.body.tool_choice;
        }

        if (Array.isArray(request.body.stop) && request.body.stop.length > 0) {
            bodyParams['stop'] = request.body.stop;
        }

        if (request.body.reasoning_effort && !['auto', 'none'].includes(request.body.reasoning_effort)) {
            bodyParams['reasoning_effort'] = toWireReasoningEffort(request.body.reasoning_effort);
        }

        if (request.body.json_schema) {
            bodyParams['response_format'] = {
                type: 'json_schema',
                json_schema: {
                    name: request.body.json_schema.name,
                    strict: request.body.json_schema.strict ?? true,
                    schema: request.body.json_schema.value,
                },
            };
        }

        const processedMessages = request.body.messages = convertXAIMessages(request.body.messages, getPromptNames(request));

        const requestBody = {
            'messages': processedMessages,
            'model': request.body.model,
            'temperature': request.body.temperature,
            'max_tokens': request.body.max_tokens,
            'max_completion_tokens': request.body.max_completion_tokens,
            'stream': request.body.stream,
            'presence_penalty': request.body.presence_penalty,
            'frequency_penalty': request.body.frequency_penalty,
            'top_p': request.body.top_p,
            'seed': request.body.seed,
            'n': request.body.n,
            ...bodyParams,
        };

        const config = {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': 'Bearer ' + apiKey,
            },
            body: JSON.stringify(requestBody),
            signal: controller.signal,
        };

        logVerboseGenerationRequest('xAI', request, requestBody);

        const generateResponse = await (request.fetch || fetch)(apiUrl + '/chat/completions', config);

        if (request.body.stream) {
            forwardFetchResponse(generateResponse, response, request, () => controller.abort());
        } else {
            if (!generateResponse.ok) {
                const errorText = await generateResponse.text();
                console.warn(`xAI API returned error: ${generateResponse.status} ${generateResponse.statusText} ${errorText}`);
                const errorJson = tryParse(errorText) ?? { error: true };
                return response.status(500).send(errorJson);
            }
            const generateResponseJson = await generateResponse.json();
            console.debug('xAI response:', summarizeLlmPayloadForLog(generateResponseJson));
            return response.send(generateResponseJson);
        }
    } catch (error) {
        console.error('Error communicating with xAI API: ', error);
        if (!response.headersSent) {
            response.send({ error: true });
        } else {
            response.end();
        }
    }
}

/**
 * Sends a request to AI/ML API.
 * @param {express.Request} request Express request
 * @param {express.Response} response Express response
 */
async function sendAimlapiRequest(request, response) {
    const apiUrl = API_AIMLAPI;
    const apiKey = readSecret(request.user.directories, SECRET_KEYS.AIMLAPI, request.body.secret_id);

    if (!apiKey) {
        console.warn('AI/ML API key is missing.');
        return response.status(400).send({ error: true });
    }

    const controller = new AbortController();
    abortOnRequestClose(request, controller, response);

    try {
        let bodyParams = {};

        if (request.body.logprobs > 0) {
            bodyParams['top_logprobs'] = request.body.logprobs;
            bodyParams['logprobs'] = true;
        }

        if (Array.isArray(request.body.tools) && request.body.tools.length > 0) {
            bodyParams['tools'] = request.body.tools;
            bodyParams['tool_choice'] = request.body.tool_choice;
        }

        if (Array.isArray(request.body.stop) && request.body.stop.length > 0) {
            bodyParams['stop'] = request.body.stop;
        }

        if (request.body.reasoning_effort) {
            bodyParams['reasoning_effort'] = request.body.reasoning_effort;
        }

        if (request.body.json_schema) {
            bodyParams['response_format'] = {
                type: 'json_schema',
                json_schema: {
                    name: request.body.json_schema.name,
                    description: request.body.json_schema.description,
                    schema: request.body.json_schema.value,
                    strict: request.body.json_schema.strict ?? true,
                },
            };
        }

        const requestBody = {
            'messages': request.body.messages,
            'model': request.body.model,
            'temperature': request.body.temperature,
            'max_tokens': request.body.max_tokens,
            'stream': request.body.stream,
            'presence_penalty': request.body.presence_penalty,
            'frequency_penalty': request.body.frequency_penalty,
            'top_p': request.body.top_p,
            'seed': request.body.seed,
            'n': request.body.n,
            ...bodyParams,
        };

        const config = {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': 'Bearer ' + apiKey,
                ...AIMLAPI_HEADERS,
            },
            body: JSON.stringify(requestBody),
            signal: controller.signal,
        };

        logVerboseGenerationRequest('AI/ML API', request, requestBody);

        const generateResponse = await (request.fetch || fetch)(apiUrl + '/chat/completions', config);

        if (request.body.stream) {
            forwardFetchResponse(generateResponse, response, request, () => controller.abort());
        } else {
            if (!generateResponse.ok) {
                const errorText = await generateResponse.text();
                console.warn(`AI/ML API returned error: ${generateResponse.status} ${generateResponse.statusText} ${errorText}`);
                const errorJson = tryParse(errorText) ?? { error: true };
                return response.status(500).send(errorJson);
            }
            const generateResponseJson = await generateResponse.json();
            console.debug('AI/ML API response:', summarizeLlmPayloadForLog(generateResponseJson));
            return response.send(generateResponseJson);
        }
    } catch (error) {
        console.error('Error communicating with AI/ML API: ', error);
        if (!response.headersSent) {
            response.send({ error: true });
        } else {
            response.end();
        }
    }
}

/**
 * Sends a request to Electron Hub.
 * @param {express.Request} request Express request
 * @param {express.Response} response Express response
 */
async function sendElectronHubRequest(request, response) {
    const apiUrl = API_ELECTRONHUB;
    const apiKey = readSecret(request.user.directories, SECRET_KEYS.ELECTRONHUB, request.body.secret_id);

    if (!apiKey) {
        console.warn('Electron Hub key is missing.');
        return response.status(400).send({ error: true });
    }

    const controller = new AbortController();
    abortOnRequestClose(request, controller, response);

    try {
        let bodyParams = {};

        if (request.body.enable_web_search) {
            bodyParams['web_search'] = true;
        }

        if (Array.isArray(request.body.tools) && request.body.tools.length > 0) {
            bodyParams['tools'] = request.body.tools;
            bodyParams['tool_choice'] = request.body.tool_choice;
        }

        if (request.body.reasoning_effort) {
            bodyParams['reasoning_effort'] = request.body.reasoning_effort;
        }

        if (request.body.json_schema) {
            bodyParams['response_format'] = {
                type: 'json_schema',
                json_schema: {
                    name: request.body.json_schema.name,
                    description: request.body.json_schema.description,
                    schema: request.body.json_schema.value,
                    strict: request.body.json_schema.strict ?? true,
                },
            };
        }

        const isClaude = /^claude-/.test(request.body.model);

        if (Array.isArray(request.body.messages) && isClaude) {
            if (enableSystemPromptCache) {
                cachingSystemPromptForOpenRouter(request.body.messages, cacheTTL);
            }

            if (cachingAtDepth !== -1) {
                cachingAtDepthForOpenRouterClaude(request.body.messages, cachingAtDepth, cacheTTL);
            }
        }

        const requestBody = {
            'messages': request.body.messages,
            'model': request.body.model,
            'temperature': request.body.temperature,
            'max_tokens': request.body.max_tokens,
            'stream': request.body.stream,
            'presence_penalty': request.body.presence_penalty,
            'frequency_penalty': request.body.frequency_penalty,
            'top_p': request.body.top_p,
            'top_k': request.body.top_k > 0 ? request.body.top_k : undefined,
            'logit_bias': request.body.logit_bias,
            'seed': request.body.seed,
            ...bodyParams,
        };

        const config = {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': 'Bearer ' + apiKey,
            },
            body: JSON.stringify(requestBody),
            signal: controller.signal,
        };

        logVerboseGenerationRequest('Electron Hub', request, requestBody);

        const generateResponse = await (request.fetch || fetch)(apiUrl + '/chat/completions', config);

        if (request.body.stream) {
            forwardFetchResponse(generateResponse, response, request, () => controller.abort());
        } else {
            if (!generateResponse.ok) {
                const errorText = await generateResponse.text();
                console.warn('Electron Hub returned error: ', errorText);
                const errorJson = tryParse(errorText) ?? { error: true };
                return response.status(500).send(errorJson);
            }
            const generateResponseJson = await generateResponse.json();
            console.debug('Electron Hub response:', summarizeLlmPayloadForLog(generateResponseJson));
            return response.send(generateResponseJson);
        }
    } catch (error) {
        console.error('Error communicating with Electron Hub: ', error);
        if (!response.headersSent) {
            response.send({ error: true });
        } else {
            response.end();
        }
    }
}

/**
 * Sends a request to Chutes.
 * @param {express.Request} request Express request
 * @param {express.Response} response Express response
 */
async function sendChutesRequest(request, response) {
    const apiUrl = API_CHUTES;
    const apiKey = readSecret(request.user.directories, SECRET_KEYS.CHUTES, request.body.secret_id);

    if (!apiKey) {
        console.warn('Chutes key is missing.');
        return response.status(400).send({ error: true });
    }

    const controller = new AbortController();
    abortOnRequestClose(request, controller, response);

    try {
        let bodyParams = {};

        if (Array.isArray(request.body.tools) && request.body.tools.length > 0) {
            bodyParams['tools'] = request.body.tools;
            bodyParams['tool_choice'] = request.body.tool_choice;
        }

        if (request.body.logprobs > 0) {
            bodyParams['top_logprobs'] = request.body.logprobs;
            bodyParams['logprobs'] = true;
        }

        if (request.body.json_schema) {
            bodyParams['response_format'] = {
                type: 'json_schema',
                json_schema: {
                    name: request.body.json_schema.name,
                    description: request.body.json_schema.description,
                    schema: request.body.json_schema.value,
                    strict: request.body.json_schema.strict ?? true,
                },
            };
        }

        const requestBody = {
            'messages': request.body.messages,
            'model': request.body.model,
            'temperature': request.body.temperature,
            'max_tokens': request.body.max_tokens,
            'stream': request.body.stream,
            'presence_penalty': request.body.presence_penalty,
            'frequency_penalty': request.body.frequency_penalty,
            'repetition_penalty': request.body.repetition_penalty,
            'min_p': request.body.min_p,
            'top_p': request.body.top_p,
            'top_k': request.body.top_k > 0 ? request.body.top_k : undefined,
            'seed': request.body.seed,
            'stop': request.body.stop,
            'reasoning_effort': request.body.reasoning_effort,
            'logit_bias': request.body.logit_bias,
            ...bodyParams,
        };

        const config = {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': 'Bearer ' + apiKey,
            },
            body: JSON.stringify(requestBody),
            signal: controller.signal,
        };

        logVerboseGenerationRequest('Chutes', request, requestBody);

        const generateResponse = await (request.fetch || fetch)(apiUrl + '/chat/completions', config);

        if (request.body.stream) {
            forwardFetchResponse(generateResponse, response, request, () => controller.abort());
        } else {
            if (!generateResponse.ok) {
                const errorText = await generateResponse.text();
                console.warn('Chutes returned error: ', errorText);
                const errorJson = tryParse(errorText) ?? { error: true };
                return response.status(500).send(errorJson);
            }
            const generateResponseJson = await generateResponse.json();
            console.debug('Chutes response:', summarizeLlmPayloadForLog(generateResponseJson));
            return response.send(generateResponseJson);
        }
    } catch (error) {
        console.error('Error communicating with Chutes: ', error);
        if (!response.headersSent) {
            response.send({ error: true });
        } else {
            response.end();
        }
    }
}

/**
 * Sends a request to MiniMax.
 * @param {express.Request} request Express request
 * @param {express.Response} response Express response
 */
async function sendMinimaxRequest(request, response) {
    const apiUrl = request.body.minimax_endpoint === MINIMAX_ENDPOINT.CN
        ? API_MINIMAX_CN : API_MINIMAX;
    const apiKey = readSecret(request.user.directories, SECRET_KEYS.MINIMAX, request.body.secret_id);

    if (!apiKey) {
        console.warn('MiniMax key is missing.');
        return response.status(400).send({ error: true });
    }

    const controller = new AbortController();
    abortOnRequestClose(request, controller, response);

    try {
        // MiniMax does not allow consecutive messages with the same role.
        const messages = postProcessPrompt(request.body.messages, PROMPT_PROCESSING_TYPE.MERGE_TOOLS, getPromptNames(request));

        let bodyParams = {};

        if (Array.isArray(request.body.tools) && request.body.tools.length > 0) {
            bodyParams['tools'] = request.body.tools;
            bodyParams['tool_choice'] = request.body.tool_choice;
        }

        const requestBody = {
            'messages': messages,
            'model': request.body.model,
            'temperature': request.body.temperature,
            'max_tokens': request.body.model === 'M2-her' ? Math.min(request.body.max_tokens, 2048) : request.body.max_tokens,
            'stream': request.body.stream,
            'top_p': request.body.top_p,
            'stop': request.body.stop,
            ...bodyParams,
        };

        if ((request.reasoningCapabilities?.provenance === 'minimax-documentation' || request.reasoningCapabilities?.nativeFallback) && request.body.reasoning_effort) {
            requestBody.reasoning_effort = request.body.reasoning_effort;
        }

        const config = {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': 'Bearer ' + apiKey,
            },
            body: JSON.stringify(requestBody),
            signal: controller.signal,
        };

        logVerboseGenerationRequest('MiniMax', request, requestBody);

        const generateResponse = await (request.fetch || fetch)(apiUrl + '/chat/completions', config);

        if (request.body.stream) {
            return forwardFetchResponse(generateResponse, response, request, () => controller.abort());
        }

        if (!generateResponse.ok) {
            const errorText = await generateResponse.text();
            console.warn('MiniMax returned error: ', errorText);
            const errorJson = tryParse(errorText) ?? { error: true };
            return response.status(500).send(errorJson);
        }

        const generateResponseJson = await generateResponse.json();
        console.debug('MiniMax response:', summarizeLlmPayloadForLog(generateResponseJson));
        return response.send(generateResponseJson);
    } catch (error) {
        console.error('Error communicating with MiniMax: ', error);
        if (!response.headersSent) {
            response.send({ error: true });
        } else {
            response.end();
        }
    }
}

/**
 * Sends a chat completion request to Azure OpenAI.
 * @param {express.Request} request Express request object (contains request.body with all generate_data)
 * @param {express.Response} response Express response object
 */
async function sendAzureOpenAIRequest(request, response) {
    // 1. GATHER & VALIDATE SETTINGS
    const { azure_base_url, azure_deployment_name, azure_api_version } = request.body;
    const apiKey = readSecret(request.user.directories, SECRET_KEYS.AZURE_OPENAI, request.body.secret_id);
    if (!azure_base_url || !azure_deployment_name || !azure_api_version || !apiKey) {
        return response.status(400).send({
            error: {
                message: uiText('Azure OpenAI configuration is incomplete. Please provide Base URL, Deployment Name, API Version, and API Key in the connection settings.'),
            },
        });
    }

    // 2. PREPARE THE REQUEST
    let endpointUrl;
    try {
        const azureBase = parseHttpBaseUrl(azure_base_url, 'Azure OpenAI base URL');
        const safeDeployment = validateSafePathSegment(azure_deployment_name, 'Azure deployment name');
        const url = new URL(`/openai/deployments/${encodeURIComponent(safeDeployment)}/chat/completions`, azureBase);
        url.searchParams.set('api-version', String(azure_api_version));
        endpointUrl = assertSameOriginHttpUrl(url, azureBase, 'Azure OpenAI base URL').toString();
    } catch (error) {
        return response.status(400).send({
            error: {
                message: error.message || 'Invalid Azure OpenAI configuration.',
            },
        });
    }

    // Create the base payload with all standard parameters
    const apiRequestBody = /** @type {any} */ ({});
    for (const key of AZURE_OPENAI_KEYS) {
        if (Object.hasOwn(request.body, key)) {
            apiRequestBody[key] = request.body[key];
        }
    }

    // Handle Structured Output (JSON Mode) by translating the custom `json_schema` object.
    if (request.body.json_schema) {
        apiRequestBody['response_format'] = {
            type: 'json_schema',
            json_schema: {
                name: request.body.json_schema.name,
                strict: request.body.json_schema.strict ?? true,
                schema: request.body.json_schema.value,
            },
        };
    }

    // Adjust logprobs for Azure OpenAI, which follows the OpenAI Chat Completions API spec.
    if (typeof apiRequestBody.logprobs === 'number' && apiRequestBody.logprobs > 0) {
        apiRequestBody.top_logprobs = apiRequestBody.logprobs;
        apiRequestBody.logprobs = true;
    }

    // Do not send reasoning effort to models which do not support it
    apiRequestBody['reasoning_effort'] = OPENAI_REASONING_EFFORT_MODELS.includes(request.body.model)
        ? toWireReasoningEffort(request.body.reasoning_effort)
        : undefined;

    const controller = new AbortController();
    abortOnRequestClose(request, controller, response);

    const config = {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'api-key': apiKey,
        },
        body: JSON.stringify(apiRequestBody),
        signal: controller.signal,
    };

    console.info(`Sending request to Azure OpenAI: ${endpointUrl}`);
    logVerboseGenerationRequest('Azure OpenAI', request, apiRequestBody);
    try {
        const fetchResponse = await (request.fetch || fetch)(endpointUrl, config);

        if (request.body.stream) {
            return forwardFetchResponse(fetchResponse, response, request, () => controller.abort());
        }

        if (fetchResponse.ok) {
            /** @type {any} */
            const json = await fetchResponse.json();
            console.debug('Azure OpenAI response:', summarizeLlmPayloadForLog(json));
            return response.send(json);
        }

        const text = await fetchResponse.text();
        const data = tryParse(text) || { error: { message: fetchResponse.statusText || 'Unknown error occurred' } };
        return response.status(500).send(data);
    } catch (error) {
        const message = error.name === 'AbortError'
            ? 'Request was aborted by the client.'
            : (error.message || 'An unknown network error occurred.');
        return response.status(500).send({ error: { message, ...error } });
    }
}

export const router = express.Router();

/** Reads the model list of a Custom connection that speaks Claude Messages or Google Gemini. */
async function sendCustomNativeStatus(request, statusResponse, { format, apiKey, headers }) {
    const isGemini = format === CUSTOM_API_FORMATS.GEMINI;
    const base = parseHttpBaseUrl(getCustomApiBaseUrl(request.body.custom_url, format), 'API base URL');
    const root = isGemini ? getGoogleApiBaseUrl(base.toString(), getConfigValue('gemini.apiVersion', 'v1beta')) : base.toString();
    const modelsUrl = assertSameOriginHttpUrl(new URL(urlJoin(root, '/models')), base, 'API base URL');
    modelsUrl.searchParams.set(isGemini ? 'pageSize' : 'limit', '1000');
    if (isGemini && apiKey) modelsUrl.searchParams.set('key', apiKey);
    const response = await withCleanProviderErrors(request, request.fetch || fetch)(modelsUrl, {
        method: 'GET',
        headers: {
            ...(isGemini ? {} : { 'anthropic-version': '2023-06-01', ...(apiKey ? { 'x-api-key': apiKey } : {}) }),
            ...headers,
        },
        redirect: 'error',
        signal: request.generationSignal || AbortSignal.timeout(CUSTOM_STATUS_TIMEOUT_MS),
    });
    const fail = message => {
        console.error('Custom endpoint status check failed:', message);
        return statusResponse.send({ error: true, bypass: true, data: [], message });
    };
    if (!response.ok) return fail(await describeCustomStatusFailure(response));
    const data = tryParse(await response.text());
    if (!data) return fail(uiText('The endpoint answered with a web page instead of a model list. Check the URL and that no login wall sits in front of it.'));
    const models = isGemini
        ? (Array.isArray(data.models) ? data.models : [])
            .filter(model => model?.name && (!model.supportedGenerationMethods || model.supportedGenerationMethods.includes('generateContent')))
            .map(model => ({ id: String(model.name).replace(/^models\//, '') }))
        : (Array.isArray(data.data) ? data.data : []).filter(model => model?.id);
    if (!models.length) return fail(uiText('The endpoint returned no models in this API format. Check API Format and the URL.'));
    console.info('Available models:', models.map(model => model.id));
    return statusResponse.send({ data: models });
}

/** Why a connection check failed. Without readable saved keys the cause still shows, because it is often the reason itself. */
function connectionFailureText(request, text) {
    const cleaned = cleanProviderText(request, text);
    return onlyHidden(cleaned) ? hideCredentials(text) : cleaned;
}

export async function handleChatCompletionsStatus(request, statusResponse) {
    try {
        if (!request.body) return statusResponse.sendStatus(400);

        let apiUrl = '';
        let apiKey = '';
        let headers = {};
        let queryParams = {};

        if ([CHAT_COMPLETION_SOURCES.OPENAI, CHAT_COMPLETION_SOURCES.OPENAI_RESPONSES].includes(request.body.chat_completion_source)) {
            apiUrl = parseHttpBaseUrl(request.body.reverse_proxy || API_OPENAI, 'OpenAI API URL').toString();
            apiKey = request.body.reverse_proxy ? request.body.proxy_password : readSecret(request.user.directories, SECRET_KEYS.OPENAI, request.body.secret_id);
            headers = {};
        } else if (request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.CLAUDE) {
            apiUrl = parseHttpBaseUrl(request.body.reverse_proxy || API_CLAUDE, 'Claude API URL').toString();
            apiKey = request.body.reverse_proxy ? request.body.proxy_password : readSecret(request.user.directories, SECRET_KEYS.CLAUDE, request.body.secret_id);

            if (!apiKey && !request.body.reverse_proxy) {
                console.warn('Claude API key is missing.');
                return statusResponse.status(400).send({ error: true });
            }

            const modelsUrl = assertSameOriginHttpUrl(new URL(urlJoin(apiUrl, '/models')), apiUrl, 'Claude API URL');
            modelsUrl.searchParams.set('limit', '1000');
            const anthropicHeaders = {
                'anthropic-version': '2023-06-01',
            };
            if (apiKey) {
                anthropicHeaders['x-api-key'] = apiKey;
            }

            try {
                const response = await fetch(modelsUrl, {
                    method: 'GET',
                    headers: anthropicHeaders,
                });

                if (response.ok) {
                    /** @type {any} */
                    const data = await response.json();
                    const models = Array.isArray(data?.data)
                        ? data.data.filter(model => model?.id).map(model => ({ ...model, id: model.id }))
                        : [];

                    console.info('Available Claude models:', models.map(m => m.id));
                    return statusResponse.send({ data: models });
                }

                console.warn('Claude models endpoint failed:', response.status, response.statusText);
                return statusResponse.send({ error: true, bypass: true, data: [] });
            } catch (error) {
                console.error('Error fetching Claude models:', error);
                return statusResponse.send({ error: true, bypass: true, data: [] });
            }
        } else if (request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.OPENROUTER) {
            apiUrl = 'https://openrouter.ai/api/v1';
            apiKey = readSecret(request.user.directories, SECRET_KEYS.OPENROUTER, request.body.secret_id);
            // OpenRouter needs to pass the Referer and X-Title: https://openrouter.ai/docs#requests
            headers = { ...OPENROUTER_HEADERS };
        } else if (request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.MISTRALAI) {
            apiUrl = parseHttpBaseUrl(request.body.reverse_proxy || API_MISTRAL, 'MistralAI API URL').toString();
            apiKey = request.body.reverse_proxy ? request.body.proxy_password : readSecret(request.user.directories, SECRET_KEYS.MISTRALAI, request.body.secret_id);
            headers = {};
        } else if (request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.CUSTOM) {
            apiUrl = request.body.custom_url;
            if (coerceRequestBoolean(request.body.custom_anonymous) === true) {
                // An address nobody has connected to yet: the saved key and extra headers belong to another one.
                request.anonymousCustom = true;
                delete request.body.secret_id;
                delete request.body.custom_include_headers;
            }
            const staleSecretError = getCustomSecretIdError(request);
            if (staleSecretError) {
                console.warn(staleSecretError);
                return statusResponse.send({ error: true, bypass: true, data: [], message: staleSecretError });
            }
            apiKey = request.anonymousCustom ? '' : readSecret(request.user.directories, SECRET_KEYS.CUSTOM, request.body.secret_id);
            headers = {};
            mergeObjectWithYaml(headers, request.body.custom_include_headers);
            const format = normalizeCustomApiFormat(request.body.custom_api_format);
            if ([CUSTOM_API_FORMATS.CLAUDE, CUSTOM_API_FORMATS.GEMINI].includes(format)) {
                return await sendCustomNativeStatus(request, statusResponse, { format, apiKey, headers });
            }
        } else if (request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.COHERE) {
            apiUrl = API_COHERE_V1;
            apiKey = readSecret(request.user.directories, SECRET_KEYS.COHERE, request.body.secret_id);
            headers = {};
        } else if (request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.CHUTES) {
            apiUrl = API_CHUTES;
            apiKey = readSecret(request.user.directories, SECRET_KEYS.CHUTES, request.body.secret_id);
            headers = {};
        } else if (request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.ELECTRONHUB) {
            apiUrl = API_ELECTRONHUB;
            apiKey = readSecret(request.user.directories, SECRET_KEYS.ELECTRONHUB, request.body.secret_id);
            headers = {};
        } else if (request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.NANOGPT) {
            apiUrl = API_NANOGPT;
            apiKey = readSecret(request.user.directories, SECRET_KEYS.NANOGPT, request.body.secret_id);
            headers = {};
            queryParams = { detailed: true };
        } else if (request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.DEEPSEEK) {
            apiUrl = parseHttpBaseUrl(request.body.reverse_proxy || API_DEEPSEEK.replace('/beta', ''), 'DeepSeek API URL').toString();
            apiKey = request.body.reverse_proxy ? request.body.proxy_password : readSecret(request.user.directories, SECRET_KEYS.DEEPSEEK, request.body.secret_id);
            headers = {};
        } else if (request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.XAI) {
            apiUrl = parseHttpBaseUrl(request.body.reverse_proxy || API_XAI, 'xAI API URL').toString();
            apiKey = request.body.reverse_proxy ? request.body.proxy_password : readSecret(request.user.directories, SECRET_KEYS.XAI, request.body.secret_id);
            headers = {};
        } else if (request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.AIMLAPI) {
            apiUrl = API_AIMLAPI;
            apiKey = readSecret(request.user.directories, SECRET_KEYS.AIMLAPI, request.body.secret_id);
            headers = { ...AIMLAPI_HEADERS };
        } else if (request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.POLLINATIONS) {
            apiUrl = 'https://gen.pollinations.ai/text';
            apiKey = readSecret(request.user.directories, SECRET_KEYS.POLLINATIONS, request.body.secret_id);
            headers = {};
        } else if (request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.GROQ) {
            apiUrl = API_GROQ;
            apiKey = readSecret(request.user.directories, SECRET_KEYS.GROQ, request.body.secret_id);
            headers = {};
        } else if (request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.COMETAPI) {
            apiUrl = API_COMETAPI;
            apiKey = readSecret(request.user.directories, SECRET_KEYS.COMETAPI, request.body.secret_id);
            headers = {};
            throw new Error(uiText('This provider is temporarily disabled.'));
        } else if (request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.MOONSHOT) {
            apiUrl = parseHttpBaseUrl(request.body.reverse_proxy || API_MOONSHOT, 'Moonshot API URL').toString();
            apiKey = request.body.reverse_proxy ? request.body.proxy_password : readSecret(request.user.directories, SECRET_KEYS.MOONSHOT, request.body.secret_id);
            headers = {};
        } else if (request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.FIREWORKS) {
            apiUrl = API_FIREWORKS;
            apiKey = readSecret(request.user.directories, SECRET_KEYS.FIREWORKS, request.body.secret_id);
            headers = {};
        } else if (request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.MAKERSUITE) {
            let studioBase;
            try {
                studioBase = parseHttpBaseUrl(request.body.reverse_proxy || API_MAKERSUITE, 'Google AI Studio URL');
            } catch (error) {
                console.warn(`Google AI Studio URL validation failed: ${error.message}`);
                return statusResponse.status(400).send({ error: true, message: error.message });
            }
            apiKey = request.body.reverse_proxy ? request.body.proxy_password : readSecret(request.user.directories, SECRET_KEYS.MAKERSUITE, request.body.secret_id);
            apiUrl = trimTrailingSlash(studioBase.toString());
            const apiVersion = getConfigValue('gemini.apiVersion', 'v1beta');
            const baseUrl = getGoogleApiBaseUrl(apiUrl, apiVersion);
            const rawModelsUrl = !apiKey && request.body.reverse_proxy
                ? `${baseUrl}/models`
                : `${baseUrl}/models?key=${encodeURIComponent(apiKey ?? '')}`;
            let modelsUrl;
            try {
                modelsUrl = assertSameOriginHttpUrl(rawModelsUrl, studioBase, 'Google AI Studio URL').toString();
            } catch (error) {
                console.warn(`Google AI Studio URL validation failed: ${error.message}`);
                return statusResponse.status(400).send({ error: true, message: error.message });
            }

            if (!apiKey && !request.body.reverse_proxy) {
                console.warn('Google AI Studio API key is missing.');
                return statusResponse.status(400).send({ error: true });
            }

            try {
                const response = await fetch(modelsUrl);

                if (response.ok) {
                    /** @type {any} */
                    const data = await response.json();
                    // Transform Google AI Studio models to OpenAI format
                    const models = data.models
                        ?.filter(model => model.supportedGenerationMethods?.includes('generateContent'))
                        ?.map(model => ({
                            id: model.name.replace('models/', ''),
                        })) || [];

                    console.info('Available Google AI Studio models:', models.map(m => m.id));
                    return statusResponse.send({ data: models, ...(!request.body.reverse_proxy
                        ? { reasoning_context: { source: 'makersuite', apiVersion } } : {}) });
                } else {
                    console.warn('Google AI Studio models endpoint failed:', response.status, response.statusText);
                    return statusResponse.send({ error: true, bypass: true, data: { data: [] } });
                }
            } catch (error) {
                // The key travels in the request URL, which a network failure quotes in its message.
                console.error('Error fetching Google AI Studio models:', connectionFailureText(request, nodeUtil.inspect(error)));
                return statusResponse.send({ error: true, bypass: true, data: { data: [] } });
            }
        } else if (request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.VERTEXAI) {
            let auth;
            let resolvedRegion;
            let proxyBase;
            try {
                if (request.body.reverse_proxy) {
                    proxyBase = parseHttpBaseUrl(request.body.reverse_proxy, 'Vertex AI reverse proxy URL');
                } else {
                    resolvedRegion = resolveVertexAiBaseUrl(request.body.vertexai_region, { includeVersion: true });
                    if ((request.body.vertexai_auth_mode || 'express') === 'express' && request.body.vertexai_express_project_id) {
                        validateSafePathSegment(request.body.vertexai_express_project_id, 'Vertex AI project ID');
                    }
                }
                auth = await getVertexAIAuth(request);
            } catch (error) {
                console.warn(`Google Vertex AI authentication failed: ${error.message}`);
                return statusResponse.status(400).send({ error: true, message: error.message });
            }

            const vertexHeaders = {};
            let modelsUrl;

            try {
                if (auth.authType === 'express') {
                    const apiKey = auth.authHeader.replace('Bearer ', '');
                    const projectId = request.body.vertexai_express_project_id
                        ? validateSafePathSegment(request.body.vertexai_express_project_id, 'Vertex AI project ID')
                        : '';
                    const resolved = resolvedRegion ?? resolveVertexAiBaseUrl(request.body.vertexai_region, { includeVersion: true });
                    const parent = projectId
                        ? `projects/${projectId}/locations/${resolved.region}/publishers/google`
                        : 'publishers/google';
                    modelsUrl = assertSameOriginHttpUrl(`${resolved.baseUrl}/${parent}/models`, resolved.origin, 'Vertex AI URL');
                    vertexHeaders['x-goog-api-key'] = apiKey;
                } else if (auth.authType === 'full') {
                    const serviceAccountJson = readSecret(request.user.directories, SECRET_KEYS.VERTEXAI_SERVICE_ACCOUNT, request.body.secret_id);
                    if (!serviceAccountJson) {
                        console.warn('Vertex AI Service Account JSON is missing.');
                        return statusResponse.status(400).send({ error: true });
                    }

                    let projectId;
                    try {
                        const serviceAccount = JSON.parse(serviceAccountJson);
                        projectId = getProjectIdFromServiceAccount(serviceAccount);
                    } catch (error) {
                        console.error('Failed to extract project ID from Service Account JSON:', error);
                        return statusResponse.status(400).send({ error: true });
                    }

                    const resolved = resolvedRegion ?? resolveVertexAiBaseUrl(request.body.vertexai_region, { includeVersion: true });
                    modelsUrl = assertSameOriginHttpUrl(`${resolved.baseUrl}/projects/${projectId}/locations/${resolved.region}/publishers/google/models`, resolved.origin, 'Vertex AI URL');
                    vertexHeaders['Authorization'] = auth.authHeader;
                } else {
                    const resolvedProxyBase = proxyBase ?? parseHttpBaseUrl(request.body.reverse_proxy || API_VERTEX_AI, 'Vertex AI reverse proxy URL');
                    const apiUrl = trimTrailingSlash(resolvedProxyBase.toString());
                    const baseUrl = getGoogleApiBaseUrl(apiUrl, 'v1');
                    modelsUrl = assertSameOriginHttpUrl(`${baseUrl}/publishers/google/models`, resolvedProxyBase, 'Vertex AI reverse proxy URL');
                    vertexHeaders['Authorization'] = auth.authHeader;
                }
            } catch (error) {
                console.warn(`Google Vertex AI URL validation failed: ${error.message}`);
                return statusResponse.status(400).send({ error: true, message: error.message });
            }

            modelsUrl.searchParams.set('pageSize', '1000');

            try {
                const response = await fetch(modelsUrl, {
                    method: 'GET',
                    headers: vertexHeaders,
                });

                if (response.ok) {
                    /** @type {any} */
                    const data = await response.json();
                    const rawModels = Array.isArray(data) ? data : data?.publisherModels || data?.models || data?.data || [];
                    const models = Array.isArray(rawModels)
                        ? rawModels
                            .map(model => ({ ...model, id: String(model?.id || model?.name || '').split('/').pop() }))
                            .filter(model => /^(gemini|gemma|learnlm)-/.test(model.id))
                            .filter(model => !Array.isArray(model.supportedGenerationMethods) || model.supportedGenerationMethods.includes('generateContent'))
                        : [];

                    console.info('Available Google Vertex AI models:', models.map(m => m.id));
                    return statusResponse.send({ data: models });
                }

                console.warn('Google Vertex AI models endpoint failed:', response.status, response.statusText);
                return statusResponse.send({ error: true, bypass: true, data: [] });
            } catch (error) {
                console.error('Error fetching Google Vertex AI models:', error);
                return statusResponse.send({ error: true, bypass: true, data: [] });
            }
        } else if (request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.AZURE_OPENAI) {
            const { azure_base_url, azure_deployment_name, azure_api_version } = request.body;
            const apiKey = readSecret(request.user.directories, SECRET_KEYS.AZURE_OPENAI, request.body.secret_id);

            // 1) Validate configuration from the frontend
            if (!apiKey || !azure_base_url || !azure_deployment_name || !azure_api_version) {
                console.warn('Azure OpenAI status check failed: missing config from frontend.');
                return statusResponse.status(400).send({ error: true, message: 'Azure configuration is incomplete.' });
            }
            // 2) Build URLs using the URL API for consistency and robustness.
            let modelsUrl;
            let chatUrl;
            try {
                const azureBase = parseHttpBaseUrl(azure_base_url, 'Azure OpenAI base URL');
                const safeDeployment = validateSafePathSegment(azure_deployment_name, 'Azure deployment name');
                modelsUrl = new URL('/openai/models', azureBase);
                modelsUrl.searchParams.set('api-version', String(azure_api_version));
                assertSameOriginHttpUrl(modelsUrl, azureBase, 'Azure OpenAI base URL');

                chatUrl = new URL(`/openai/deployments/${encodeURIComponent(safeDeployment)}/chat/completions`, azureBase);
                chatUrl.searchParams.set('api-version', String(azure_api_version));
                assertSameOriginHttpUrl(chatUrl, azureBase, 'Azure OpenAI base URL');
            } catch (error) {
                console.warn('Azure OpenAI status check failed: invalid URL parameters:', error.message);
                return statusResponse.status(400).send({ error: true, message: error.message });
            }

            // Map common status codes to user-friendly error messages
            const azureStatusErrorMap = {
                400: 'API version may be invalid for this resource.',
                401: 'Invalid API key or insufficient permissions.',
                403: 'Invalid API key or insufficient permissions.',
                404: 'Endpoint URL appears incorrect (404).',
            };

            try {
                // ---- A) GET /models: fast sanity check for endpoint + api key + api version ----
                const apiConfigTest = await withCleanProviderErrors(request, fetch)(modelsUrl, {
                    method: 'GET',
                    headers: { 'api-key': apiKey, 'Accept': 'application/json' },
                });

                if (!apiConfigTest.ok) {
                    let errText = '';
                    try { errText = await apiConfigTest.text(); } catch { /* response body may be empty */ }

                    console.warn('Azure OpenAI GET /models failed:', apiConfigTest.status, apiConfigTest.statusText, errText || '');

                    const defaultMessage = `Azure Models endpoint error: ${apiConfigTest.statusText}`;
                    const message = azureStatusErrorMap[apiConfigTest.status] ?? defaultMessage;
                    return statusResponse.status(apiConfigTest.status).send({ error: true, message });
                }

                // ---- B) POST /chat/completions: verify deployment + read underlying model ID ----
                // Small, deterministic probe to minimize cost/latency
                const modelPayload = {
                    messages: [{ role: 'user', content: 'Say word Hi' }],
                    stream: false,
                    max_completion_tokens: 5,
                };

                const modelRequest = await fetch(chatUrl, {
                    method: 'POST',
                    headers: { 'api-key': apiKey, 'Content-Type': 'application/json', 'Accept': 'application/json' },
                    body: JSON.stringify(modelPayload),
                });

                let modelResponse;
                try {
                    modelResponse = await modelRequest.json();
                } catch {
                    modelResponse = { raw: 'Failed to parse JSON response from chat completions probe.' };
                }

                const modelId = /** @type {any} */ (modelResponse)?.model;
                if (!modelId) {
                    console.warn('Azure status check succeeded but could not find a model ID in the response.');
                    console.debug('Azure Response Body:', summarizeLlmPayloadForLog(modelResponse));
                    // Keep a benign success to avoid UX disruption in the UI
                    return statusResponse.send({ data: [] });
                }

                console.info(color.green('Azure OpenAI connection successful. Detected model:'), modelId);
                // Consistent response format: always an array of { id }
                return statusResponse.send({ data: [{ id: modelId }] });
            } catch (error) {
                console.error('Azure OpenAI status check connection error:', error);
                return statusResponse.status(500).send({ error: true, message: 'Failed to connect to the Azure endpoint.' });
            }
        } else if (request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.SILICONFLOW) {
            const defaultApiUrl = request.body.siliconflow_endpoint === SILICONFLOW_ENDPOINT.CN
                ? API_SILICONFLOW_CN : API_SILICONFLOW;
            apiUrl = defaultApiUrl;
            apiKey = readSecret(request.user.directories, SECRET_KEYS.SILICONFLOW, request.body.secret_id);
            headers = {};
            queryParams = { type: 'text', sub_type: 'chat' };
        } else if (request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.WORKERS_AI) {
            let accountId;
            try {
                const accountIdRaw = String(request.body.workers_ai_account_id || '').trim();
                if (!accountIdRaw) {
                    console.warn('Cloudflare Workers AI Account ID is missing.');
                    return statusResponse.status(400).send({ error: true });
                }
                accountId = validateSafePathSegment(accountIdRaw, 'Cloudflare account ID');
            } catch (error) {
                console.warn('Cloudflare Workers AI Account ID is invalid:', error.message);
                return statusResponse.status(400).send({ error: true });
            }

            apiKey = readSecret(request.user.directories, SECRET_KEYS.WORKERS_AI, request.body.secret_id);

            if (!apiKey) {
                console.warn('Cloudflare Workers AI API key is missing.');
                return statusResponse.status(400).send({ error: true });
            }

            try {
                const modelsUrl = new URL(`${API_WORKERS_AI}/${encodeURIComponent(accountId)}/ai/models/search`);
                modelsUrl.searchParams.set('task', 'Text Generation');
                modelsUrl.searchParams.set('per_page', '1000');

                const response = await fetch(modelsUrl, {
                    method: 'GET',
                    headers: {
                        'Authorization': 'Bearer ' + apiKey,
                    },
                });

                if (response.ok) {
                    /** @type {any} */
                    const data = await response.json();
                    const models = Array.isArray(data?.result)
                        ? data.result.map(model => ({ ...model, id: model.name }))
                        : [];

                    console.debug('Available Cloudflare Workers AI models:', models.map(m => m.id));
                    return statusResponse.send({ data: models });
                } else {
                    console.warn('Cloudflare Workers AI models endpoint failed:', response.status, response.statusText);
                    return statusResponse.status(response.status).send({ error: true });
                }
            } catch (error) {
                console.error('Error fetching Cloudflare Workers AI models:', error);
                return statusResponse.status(500).send({ error: true });
            }
        } else if (request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.LINKAPI) {
            apiUrl = `${getLinkApiBaseUrl(request.body.linkapi_endpoint)}/v1`;
            apiKey = readSecret(request.user.directories, SECRET_KEYS.LINKAPI, request.body.secret_id);
            headers = {};
        } else {
            console.warn('This chat completion source is not supported yet.');
            return statusResponse.status(400).send({ error: true });
        }

        if (!apiKey && !request.body.reverse_proxy && request.body.chat_completion_source !== CHAT_COMPLETION_SOURCES.CUSTOM) {
            console.warn('Chat Completion API key is missing.');
            return statusResponse.status(400).send({ error: true });
        }

        const isCustomSource = request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.CUSTOM;
        const parsedStatusBase = parseHttpBaseUrl(apiUrl, 'API base URL');
        const modelsUrl = assertSameOriginHttpUrl(new URL(urlJoin(parsedStatusBase.toString(), '/models')), parsedStatusBase, 'API base URL');
        Object.keys(queryParams).forEach(key => {
            modelsUrl.searchParams.append(key, queryParams[key]);
        });
        const response = await withCleanProviderErrors(request, request.fetch || fetch)(modelsUrl, {
            method: 'GET',
            headers: {
                'Authorization': 'Bearer ' + apiKey,
                ...headers,
            },
            // Neconyan: a hanging custom endpoint must not leave the Connect button stuck forever.
            signal: request.generationSignal || (isCustomSource ? AbortSignal.timeout(CUSTOM_STATUS_TIMEOUT_MS) : undefined),
        });

        if (isCustomSource && !response.ok) {
            const message = await describeCustomStatusFailure(response);
            console.error('Custom endpoint status check failed:', message);
            return statusResponse.send({ error: true, bypass: true, data: [], message });
        }

        if (isCustomSource && response.ok) {
            // Neconyan: a login page or HTML error served with 200 must not pass as a valid endpoint.
            const rawBody = await response.text();
            let data;
            try {
                data = JSON.parse(rawBody);
            } catch {
                const message = 'The endpoint answered with a web page instead of a model list. Check the URL and that no login wall sits in front of it.';
                console.error('Custom endpoint status check failed:', message);
                return statusResponse.send({ error: true, bypass: true, data: [], message });
            }
            const modelIds = Array.isArray(data?.data) ? data.data.filter(x => x && typeof x === 'object').map(x => x.id).sort() : [];
            console.info('Available models:', modelIds);
            if (Array.isArray(data?.data)) {
                await attachCustomCapabilities({
                    models: data.data,
                    baseUrl: parsedStatusBase.toString(),
                    handle: request.user?.profile?.handle,
                    secretId: request.body.secret_id,
                    apiKey,
                    headers,
                    fetch: request.fetch,
                    signal: request.generationSignal,
                    force: request.body.refresh_capabilities === true,
                });
            }
            // Some proxies answer 200 with an error inside.
            return statusResponse.send(cleanProviderData(request, data));
        }

        if (response.ok) {
            /** @type {any} */
            let data = await response.json();

            if (request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.POLLINATIONS && Array.isArray(data)) {
                data = { data: data.map(model => ({ id: model.name, ...model })) };
            }

            if (request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.CHUTES && Array.isArray(data?.data)) {
                data.data = data.data
                    .filter(model => model?.id)
                    .map(model => {
                        if (model.pricing?.prompt !== undefined && model.pricing?.completion !== undefined) {
                            return {
                                ...model,
                                pricing: {
                                    ...model.pricing,
                                    input: model.pricing.prompt,
                                    output: model.pricing.completion,
                                },
                            };
                        }
                        return model;
                    });
            }

            if (request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.COHERE && Array.isArray(data?.models)) {
                data.data = data.models.map(model => ({ id: model.name, ...model }));
            }

            statusResponse.send(data);
            void savePrices(request.user?.directories, request.body.chat_completion_source, data?.data);

            if (request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.OPENROUTER && Array.isArray(data?.data)) {
                let models = [];

                data.data.forEach(model => {
                    const context_length = model.context_length;
                    const tokens_dollar = Number(1 / (1000 * model.pricing?.prompt));
                    const tokens_rounded = (Math.round(tokens_dollar * 1000) / 1000).toFixed(0);
                    models[model.id] = {
                        tokens_per_dollar: tokens_rounded + 'k',
                        context_length: context_length,
                    };
                });

                console.info('Available OpenRouter models:', models);
            } else if (request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.MISTRALAI) {
                const models = data?.data;
                console.info(models);
            } else {
                const models = data?.data;

                if (Array.isArray(models)) {
                    const modelIds = models.filter(x => x && typeof x === 'object').map(x => x.id).sort();
                    console.info('Available models:', modelIds);
                } else {
                    console.warn('Chat Completion endpoint did not return a list of models.');
                }
            }
        } else {
            console.error('Chat Completion status check failed. Either Access Token is incorrect or API endpoint is down.');
            statusResponse.send({ error: true, data: { data: [] } });
        }
    } catch (e) {
        // A Custom endpoint in Gemini format has its key in the request URL too.
        console.error(connectionFailureText(request, nodeUtil.inspect(e)));

        if (!statusResponse.headersSent) {
            if (request.body?.chat_completion_source === CHAT_COMPLETION_SOURCES.CUSTOM) {
                const timedOut = e?.name === 'TimeoutError' || e?.name === 'AbortError';
                const message = timedOut
                    ? formatLocaleSlots(uiText('The endpoint did not answer within ${0} seconds. Check the URL and that the server is reachable.'), Math.round(CUSTOM_STATUS_TIMEOUT_MS / 1000))
                    : formatLocaleSlots(uiText('The endpoint could not be reached: ${0}.'), connectionFailureText(request, e?.cause?.message || e?.message || 'unknown error'));
                return statusResponse.send({ error: true, bypass: true, data: [], message });
            }
            if (isProviderUrlValidationError(e)) {
                return statusResponse.status(400).send({ error: true, message: e.message });
            }
            statusResponse.send({ error: true });
        } else {
            statusResponse.end();
        }
    }
}
router.post('/status', handleChatCompletionsStatus);

export async function handleChatCompletionsBias(request, response) {
    if (!request.body || !Array.isArray(request.body))
        return response.sendStatus(400);

    try {
        const result = {};
        const model = getTokenizerModel(String(request.query.model || ''));

        // no bias for claude
        if (model == 'claude') {
            return response.send(result);
        }

        let encodeFunction;

        if (sentencepieceTokenizers.includes(model)) {
            const tokenizer = getSentencepiceTokenizer(model);
            const instance = await tokenizer?.get();
            if (!instance) {
                console.error('Tokenizer not initialized:', model);
                return response.send({});
            }
            encodeFunction = (text) => new Uint32Array(instance.encodeIds(text));
        } else if (webTokenizers.includes(model)) {
            const tokenizer = getWebTokenizer(model);
            const instance = await tokenizer?.get();
            if (!instance) {
                console.warn('Tokenizer not initialized:', model);
                return response.send({});
            }
            encodeFunction = (text) => new Uint32Array(instance.encode(text));
        } else {
            const tokenizer = getTiktokenTokenizer(model);
            encodeFunction = (tokenizer.encode.bind(tokenizer));
        }

        /**
         * Gets tokenids for a given entry
         * @param {string} text Entry text
         * @param {(string) => Uint32Array} encode Function to encode text to token ids
         * @returns {Uint32Array} Array of token ids
         */
        const getEntryTokens = (text, encode) => {
            // Get raw token ids from JSON array
            if (text.trim().startsWith('[') && text.trim().endsWith(']')) {
                try {
                    const json = JSON.parse(text);
                    if (Array.isArray(json) && json.every(x => typeof x === 'number')) {
                        return new Uint32Array(json);
                    }
                } catch {
                    // ignore
                }
            }

            // Otherwise, get token ids from tokenizer
            return encode(text);
        };

        for (const entry of request.body) {
            if (!entry || !entry.text) {
                continue;
            }

            try {
                const tokens = getEntryTokens(entry.text, encodeFunction);

                for (const token of tokens) {
                    result[token] = entry.value;
                }
            } catch {
                console.warn('Tokenizer failed to encode:', entry.text);
            }
        }

        // not needed for cached tokenizers
        //tokenizer.free();
        return response.send(result);
    } catch (error) {
        console.error(error);
        return response.send({});
    }
}
router.post('/bias', handleChatCompletionsBias);

function getResponsesText(content) {
    if (Array.isArray(content)) return content.filter(part => part?.type === 'text').map(part => part.text).join('\n\n');
    return String(content ?? '');
}

/** The parts of a reasoning item the API accepts back when nothing is stored on its side. */
function getReplayableReasoningItem(item) {
    if (item?.type !== 'reasoning' || !item.encrypted_content) return null;
    return { type: 'reasoning', ...(item.id ? { id: item.id } : {}), summary: item.summary ?? [], encrypted_content: item.encrypted_content };
}

/** Whether an OpenAI model name is one that reasons. Asking the others for a summary is refused. */
function isOpenAiReasoningModel(model) {
    const id = stripModelBracketTags(model).trim().toLowerCase().split('/').pop();
    return /^(?:o\d|gpt-(?:[5-9]|\d{2}))/.test(id) && !/-chat/.test(id);
}

/**
 * Converts Chat Completions messages array to Responses API input format.
 * Extracts system messages as instructions and converts the rest to input items.
 * @param {Array} messages Chat Completions messages array
 * @returns {{ input: Array, instructions: string|undefined }}
 */
function convertMessagesToResponsesFormat(messages) {
    if (!Array.isArray(messages)) {
        return { input: String(messages), instructions: undefined };
    }

    const systemParts = [];
    const inputItems = [];

    for (const msg of messages) {
        if (msg.role === 'system') {
            if (typeof msg.content === 'string') {
                systemParts.push(msg.content);
            } else if (Array.isArray(msg.content)) {
                for (const part of msg.content) {
                    if (part.type === 'text') {
                        systemParts.push(part.text);
                    }
                }
            }
        } else if (msg.role === 'tool') {
            inputItems.push({ type: 'function_call_output', call_id: msg.tool_call_id, output: getResponsesText(msg.content) });
        } else if (msg.role === 'assistant' && Array.isArray(msg.tool_calls) && msg.tool_calls.length) {
            // Encrypted reasoning goes back in front of the calls it led to.
            if (Array.isArray(msg.reasoning_items)) inputItems.push(...msg.reasoning_items);
            const text = getResponsesText(msg.content);
            if (text) inputItems.push({ role: 'assistant', content: text });
            for (const toolCall of msg.tool_calls) {
                const args = toolCall.function?.arguments;
                inputItems.push({
                    type: 'function_call',
                    call_id: toolCall.id,
                    name: toolCall.function?.name,
                    arguments: typeof args === 'string' ? args : JSON.stringify(args ?? {}),
                });
            }
        } else {
            const inputItem = { role: msg.role === 'assistant' ? 'assistant' : 'user' };
            if (typeof msg.content === 'string') {
                inputItem.content = msg.content;
            } else if (Array.isArray(msg.content)) {
                inputItem.content = msg.content.map(part => {
                    if (part.type === 'text') {
                        return { type: msg.role === 'assistant' ? 'output_text' : 'input_text', text: part.text };
                    }
                    if (part.type === 'image_url') {
                        return { type: 'input_image', image_url: part.image_url.url };
                    }
                    return part;
                });
            } else {
                inputItem.content = msg.content;
            }
            inputItems.push(inputItem);
        }
    }

    return {
        input: inputItems,
        instructions: systemParts.length > 0 ? systemParts.join('\n\n') : undefined,
    };
}

function getResponsesFinishReason(data, hasToolCalls) {
    if (data?.status === 'incomplete' && data.incomplete_details?.reason) {
        return data.incomplete_details.reason === 'max_output_tokens' ? 'length' : data.incomplete_details.reason;
    }
    if (hasToolCalls) return 'tool_calls';
    return data?.status === 'completed' ? 'stop' : (data?.status || 'stop');
}

/**
 * Transforms a Responses API response to Chat Completions format.
 * @param {object} data Responses API response
 * @returns {object} Chat Completions compatible response
 */
function transformResponsesApiResponse(data) {
    let content = '';
    let reasoning_content = '';
    const reasoning_items = [];
    const tool_calls = [];

    if (Array.isArray(data.output)) {
        for (const outputItem of data.output) {
            if (outputItem.type === 'message' && Array.isArray(outputItem.content)) {
                for (const part of outputItem.content) {
                    if (part.type === 'output_text') {
                        content += part.text;
                    }
                }
            }
            if (outputItem.type === 'reasoning') {
                const parts = [...(Array.isArray(outputItem.summary) ? outputItem.summary : []).filter(part => part?.type === 'summary_text'),
                    ...(Array.isArray(outputItem.content) ? outputItem.content : []).filter(part => part?.type === 'reasoning_text')];
                reasoning_content = [reasoning_content, ...parts.map(part => part.text)].filter(Boolean).join('\n\n');
                const replayItem = getReplayableReasoningItem(outputItem);
                if (replayItem) reasoning_items.push(replayItem);
            }
            if (outputItem.type === 'function_call') {
                tool_calls.push({ id: outputItem.call_id, type: 'function', function: { name: outputItem.name, arguments: outputItem.arguments ?? '' } });
            }
        }
    }

    const choice = {
        index: 0,
        message: {
            role: 'assistant',
            content: content,
        },
        finish_reason: getResponsesFinishReason(data, tool_calls.length > 0),
    };

    if (reasoning_content) {
        choice.message.reasoning_content = reasoning_content;
    }
    if (tool_calls.length) choice.message.tool_calls = tool_calls;
    if (reasoning_items.length) choice.message.reasoning_items = reasoning_items;

    return {
        id: data.id || 'resp-' + uuidv4(),
        object: 'chat.completion',
        created: Math.floor(Date.now() / 1000),
        model: data.model || '',
        choices: [choice],
        usage: data.usage ? {
            prompt_tokens: data.usage.input_tokens || 0,
            completion_tokens: data.usage.output_tokens || 0,
            total_tokens: (data.usage.input_tokens || 0) + (data.usage.output_tokens || 0),
        } : undefined,
    };
}

/**
 * Transforms a Responses API SSE stream into Chat Completions SSE format.
 * @param {import('node-fetch').Response} fetchResponse The upstream Responses API response
 * @param {import('express').Response} expressResponse The Express response to write to
 * @param {import('express').Request} request The Express request to poll for OS-level disconnects
 * @param {() => void} onDisconnect Upstream disconnect callback
 */
function forwardResponsesApiStream(fetchResponse, expressResponse, request, onDisconnect = null) {
    let statusCode = fetchResponse.status;
    const statusText = fetchResponse.statusText;

    if (!fetchResponse.ok) {
        console.warn(`Responses API streaming request failed with status ${statusCode} ${statusText}`);
    }

    if (statusCode === 401) {
        statusCode = 400;
    }

    expressResponse.statusCode = statusCode;
    expressResponse.statusMessage = statusText;

    if (!fetchResponse.ok || !fetchResponse.body) {
        if (fetchResponse.body) fetchResponse.body.pipe(expressResponse);
        else expressResponse.end();
        return;
    }

    expressResponse.setHeader('Content-Type', 'text/event-stream');
    setEventStreamHeaders(expressResponse);
    expressResponse.setHeader('Connection', 'keep-alive');

    // Neconyan: a reply generated without the assistant prefill says so first, as forwardFetchResponse does.
    if (request?.assistantPrefillSkipped && !request.assistantPrefillSkipAnnounced) {
        request.assistantPrefillSkipAnnounced = true;
        expressResponse.write(assistantPrefillSkippedFrame());
    }

    let buffer = '';
    // A character can arrive split across two network chunks, so bytes are decoded as one stream.
    const decoder = new StringDecoder('utf8');
    let done = false;
    let completed = false;
    const state = { toolCalls: new Map() };
    const writeDelta = delta => {
        const message = `data: ${JSON.stringify(delta)}\n\n`;
        expressResponse.write(message);
        keepAlive?.touch(message);
    };
    const resumableGeneration = getResumableGeneration(request);
    resumableGeneration?.keepEventStreamAlive(expressResponse);
    // A resumable reply keeps itself open; this covers a plain streamed request.
    const keepAlive = !resumableGeneration && isClientResponse(expressResponse)
        ? startSseKeepAlive({
            write: comment => expressResponse.write(comment),
            isOpen: () => !done && !expressResponse.writableEnded && !expressResponse.destroyed,
        })
        : null;
    const stopPolling = pollStreamingRequestConnection(request, expressResponse, closeStream);
    const stopStreamTimers = () => {
        stopPolling();
        keepAlive?.stop();
    };

    function closeStream() {
        if (done) {
            return;
        }

        done = true;
        stopStreamTimers();
        try {
            onDisconnect?.();
        } catch (error) {
            console.warn('Error handling Responses API stream disconnect:', error);
        }
        if (fetchResponse.body && typeof fetchResponse.body.destroy === 'function') {
            fetchResponse.body.destroy();
        }
        if (!expressResponse.writableEnded) {
            expressResponse.end();
        }
    }

    function finishStream() {
        if (done) return;
        done = true;
        stopStreamTimers();
        if (!expressResponse.writableEnded) {
            expressResponse.write('data: [DONE]\n\n');
            expressResponse.end();
        }
    }

    fetchResponse.body.on('data', (chunk) => {
        if (done) return;
        expressResponse.reportStreamActivity?.();
        buffer += decoder.write(chunk);
        const lines = buffer.split('\n');
        buffer = lines.pop() || '';

        for (const line of lines) {
            if (done) break;
            if (line.startsWith('data: ')) {
                const dataStr = line.slice(6).trim();
                if (!dataStr || dataStr === '[DONE]') {
                    finishStream();
                    break;
                }

                try {
                    const event = JSON.parse(dataStr);
                    expressResponse.reportReplyUsage?.(event);
                    if (event.type === 'response.completed' || event.type === 'response.done') {
                        if (state.toolCalls.size) writeDelta(getResponsesChunk(event, {}, 'tool_calls'));
                        finishStream();
                        break;
                    }
                    if (['response.failed', 'response.incomplete', 'error'].includes(event.type) && expressResponse.reportStreamError) {
                        expressResponse.reportStreamError(new Error(uiText('The Responses API stream did not complete successfully.')));
                        closeStream();
                        break;
                    }
                    if (event.type === 'response.incomplete') {
                        writeDelta(getResponsesChunk(event, {}, getResponsesFinishReason({ ...event.response, status: 'incomplete' }, false)));
                        finishStream();
                        break;
                    }
                    if (event.type === 'response.failed' || event.type === 'error') {
                        const message = event.response?.error?.message || event.error?.message || event.message || uiText('The reply could not be completed.');
                        writeDelta({ error: { message: cleanProviderText(request, message) } });
                        finishStream();
                        break;
                    }
                    const chatDelta = convertResponsesEventToChatDelta(event, state);
                    if (chatDelta) writeDelta(chatDelta);
                } catch (error) {
                    if (expressResponse.reportStreamError) {
                        expressResponse.reportStreamError(new Error('The Responses API stream contains an invalid event.', { cause: error }));
                        closeStream();
                    }
                }
            } else if (line.startsWith('event: ')) {
                const eventType = line.slice(7).trim();
                // The data line that follows still says how the reply ended.
                if (eventType === 'response.completed' || eventType === 'response.done') completed = true;
            }
        }
    });

    fetchResponse.body.on('end', () => {
        if (done) return;
        if (completed) return finishStream();
        done = true;
        stopStreamTimers();
        expressResponse.reportStreamError?.(new Error(uiText('The Responses API stream ended before completion.')));
        if (!expressResponse.writableEnded) expressResponse.end();
    });

    fetchResponse.body.on('error', (err) => {
        stopStreamTimers();
        if (done) return;
        done = true;
        if (resumableGeneration || !expressResponse.destroyed) {
            console.error('Responses API stream error:', err);
            expressResponse.reportStreamError?.(err);
        }
        if (!expressResponse.writableEnded) {
            expressResponse.end();
        }
    });

    if (resumableGeneration) {
        // Neconyan: a resumable generation finishes without the client; only an explicit cancel stops it.
        resumableGeneration.onCancel(closeStream);
    } else {
        expressResponse.on('close', () => {
            closeStream();
        });
    }
}

function getResponsesChunk(event, delta, finishReason = null) {
    return {
        id: event.response_id || event.response?.id || 'chatcmpl-' + uuidv4(),
        object: 'chat.completion.chunk',
        choices: [{ index: 0, delta, finish_reason: finishReason }],
    };
}

/**
 * Converts a Responses API SSE event to a Chat Completions delta chunk.
 * @param {object} event Parsed Responses API event
 * @param {{ toolCalls: Map<number, { index: number, sent: boolean }> }} state What this stream has opened so far
 * @returns {object|null} Chat Completions chunk or null if event should be skipped
 */
function convertResponsesEventToChatDelta(event, state) {
    const toolCall = state.toolCalls.get(event.output_index);
    switch (event.type) {
        case 'response.output_text.delta':
            return getResponsesChunk(event, { content: event.delta || '' });
        case 'response.reasoning_summary_text.delta':
        case 'response.reasoning_text.delta':
            return getResponsesChunk(event, { reasoning_content: event.delta || '' });
        case 'response.reasoning_summary_part.added':
            return event.summary_index > 0 ? getResponsesChunk(event, { reasoning_content: '\n\n' }) : null;
        case 'response.output_item.added': {
            if (event.item?.type !== 'function_call') return null;
            const index = state.toolCalls.size;
            state.toolCalls.set(event.output_index, { index, sent: false });
            return getResponsesChunk(event, { tool_calls: [{ index, id: event.item.call_id, type: 'function', function: { name: event.item.name, arguments: '' } }] });
        }
        case 'response.function_call_arguments.delta':
            if (!toolCall) return null;
            toolCall.sent = true;
            return getResponsesChunk(event, { tool_calls: [{ index: toolCall.index, function: { arguments: event.delta || '' } }] });
        case 'response.output_item.done': {
            const reasoningItem = getReplayableReasoningItem(event.item);
            if (reasoningItem) return getResponsesChunk(event, { reasoning_items: [reasoningItem] });
            if (event.item?.type !== 'function_call' || toolCall?.sent) return null;
            const index = toolCall?.index ?? state.toolCalls.size;
            state.toolCalls.set(event.output_index, { index, sent: true });
            return getResponsesChunk(event, { tool_calls: [{ index, ...(toolCall ? {} : { id: event.item.call_id, type: 'function' }),
                function: { ...(toolCall ? {} : { name: event.item.name }), arguments: event.item.arguments ?? '' } }] });
        }
        default:
            return null;
    }
}

/**
 * Sends a request to the OpenAI Responses API (/v1/responses).
 * Transforms requests from Chat Completions format and normalizes responses back.
 */
async function sendOpenAIResponsesRequest(request, response) {
    let apiUrl;
    try {
        apiUrl = parseHttpBaseUrl(request.body.reverse_proxy || API_OPENAI, 'OpenAI API URL').toString();
    } catch (error) {
        console.warn(`OpenAI URL validation failed: ${error.message}`);
        return response.status(400).send({ error: true, message: error.message });
    }
    const apiKey = request.body.reverse_proxy ? request.body.proxy_password : readSecret(request.user.directories, SECRET_KEYS.OPENAI, request.body.secret_id);

    if (!apiKey && !request.body.reverse_proxy) {
        console.warn('OpenAI API key is missing.');
        return response.status(400).send({ error: true });
    }

    const controller = new AbortController();
    abortOnRequestClose(request, controller, response);

    try {
        const { input, instructions } = convertMessagesToResponsesFormat(request.body.messages);

        // The Responses API only accepts: model, input, instructions, stream, store, tools, tool_choice,
        // include, temperature, top_p, max_output_tokens, reasoning, text, and truncation.
        // Parameters like presence_penalty, frequency_penalty, seed, stop, logit_bias
        // are Chat Completions-only and must NOT be sent here.
        let requestBody = {
            model: request.body.model,
            input: input,
            instructions: instructions,
            temperature: request.body.temperature,
            max_output_tokens: request.body.max_tokens || request.body.max_completion_tokens,
            top_p: request.body.top_p,
            stream: request.body.stream || false,
            store: false,
        };

        const effort = request.body.reasoning_effort === 'auto' ? undefined : toWireReasoningEffort(request.body.reasoning_effort);
        const reasons = effort !== 'none' && (Boolean(effort) || isOpenAiReasoningModel(request.body.model));
        if (effort) requestBody.reasoning = { effort };
        // The API leaves the thought text out unless a summary is asked for.
        if (reasons && request.body.include_reasoning) requestBody.reasoning = { ...requestBody.reasoning, summary: 'auto' };

        const tools = request.customApi && Array.isArray(request.body.tools) ? request.body.tools.filter(tool => tool?.type === 'function' && tool.function) : [];
        if (tools.length) {
            requestBody.tools = tools.map(({ function: fn }) => ({
                type: 'function', name: fn.name, description: fn.description, parameters: fn.parameters, strict: fn.strict ?? false,
            }));
            const toolChoice = request.body.tool_choice;
            requestBody.tool_choice = toolChoice?.function?.name ? { type: 'function', name: toolChoice.function.name } : toolChoice;
            // Nothing is stored on OpenAI's side, so the reasoning behind a tool call has to travel with it.
            if (reasons) requestBody.include = ['reasoning.encrypted_content'];
        }

        if (request.body.verbosity && OPENAI_VERBOSITY_MODELS.test(request.body.model)) {
            requestBody.text = {
                verbosity: request.body.verbosity,
            };
        }

        if (request.body.json_schema) {
            requestBody.text ??= {};
            requestBody.text.format = { type: 'json_schema', name: request.body.json_schema.name,
                strict: request.structuredPrefill ? true : request.body.json_schema.strict ?? true, schema: request.body.json_schema.value };
        }

        // Model-specific parameter cleanup (mirrors frontend logic in createGenerationParameters)
        const model = request.body.model || '';
        if (/^(o1|o3|o4)/.test(model)) {
            delete requestBody.temperature;
            delete requestBody.top_p;
        } else if (/gpt-5/.test(model)) {
            if (!/gpt-5-chat-latest/.test(model) && !/gpt-5\.\d/.test(model)) {
                delete requestBody.temperature;
                delete requestBody.top_p;
            }
        }

        requestBody = applyCustomApiBody(request, requestBody);
        const endpointUrl = new URL('responses', trimTrailingSlash(apiUrl) + '/').toString();
        const config = {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                ...(apiKey || !request.customApi ? { 'Authorization': 'Bearer ' + apiKey } : {}),
            },
            body: JSON.stringify(requestBody),
            signal: controller.signal,
        };

        logVerboseGenerationRequest('OpenAI Responses API', request, requestBody);

        const fetchResponse = await (request.fetch || fetch)(endpointUrl, config);

        if (request.body.stream) {
            console.info('Streaming Responses API request in progress');
            if (request.structuredPrefill) return forwardFetchResponse(fetchResponse, response, request, () => controller.abort());
            return forwardResponsesApiStream(fetchResponse, response, request, () => controller.abort());
        }

        if (fetchResponse.ok) {
            const json = await fetchResponse.json();
            if (json.structured_prefill_wire) return response.send(json);
            console.debug('OpenAI Responses API response:', summarizeLlmPayloadForLog(json));
            const transformed = transformResponsesApiResponse(json);
            return response.send(transformed);
        } else {
            const responseText = await fetchResponse.text();
            const errorData = tryParse(responseText);
            const message = fetchResponse.statusText || 'Unknown error occurred';
            console.error('OpenAI Responses API request error: ', message, responseText);
            if (!response.headersSent) {
                return response.status(fetchResponse.status).send(errorData ?? { error: true });
            }
        }
    } catch (error) {
        if (controller.signal.aborted) {
            if (!response.writableEnded) {
                if (!response.headersSent) response.status(499);
                response.end();
            }
            return;
        }

        console.error('Error communicating with OpenAI Responses API: ', error);
        if (!response.headersSent) {
            response.status(502).send(providerUnreachableReply(error) ?? { error: { message: error.message, ...error } });
        } else if (!response.writableEnded) {
            response.end();
        }
    }
}

function getSafeCompletionErrorStatus(status) {
    const parsed = Number(status);
    return Number.isInteger(parsed) && parsed >= 400 && parsed < 500 ? parsed : 502;
}

// Neconyan divergence: export the existing handler so Conversation REST can reuse upstream request assembly without forking backend logic.
/**
 * Neconyan: answers a chat completion, leaving out the assistant prefill when the model cannot
 * accept it. Models known to refuse a prefill never receive it. Any other model that rejects the
 * request with a prefill error gets one automatic retry without it, on every provider, for
 * streamed and non-streamed replies alike. The reply then carries `assistant_prefill_skipped`.
 * @param {express.Request} request Express request
 * @param {express.Response} response Express response
 */
export async function handleChatCompletionsGenerate(request, response) {
    const customFormatError = prepareCustomApiFormat(request);
    if (customFormatError) {
        console.warn(customFormatError);
        return response.status(400).send({ error: { message: customFormatError } });
    }
    trackReplyUsage(request, response, { provider: request.body?.chat_completion_source, model: request.body?.model });
    const plan = request.body ? planAssistantPrefill(request.body) : null;
    // A structured prefill makes the model write the prefill itself: nothing is continued, so it
    // is kept for every model and the request is sent as it arrived.
    if (plan?.hasPrefill && plan.structured) {
        const { structuredPrefillRequest } = await import('../../../public/scripts/structured-prefill.js');
        const settings = request.body.structured_prefill;
        if (structuredPrefillRequest(request.body, settings, settings?.type)) {
            plan.hasPrefill = false;
            // A prefill the preparation keeps is sent as an ordinary message: the internal marker
            // never reaches a provider.
            removeAssistantPrefillFlags(request.body.messages);
        }
    }
    if (!plan?.hasPrefill) return handleChatCompletionsGenerateOnce(request, response);

    // The handler converts the messages for its provider in place, so each attempt works on its
    // own copy and the retry starts from the request as it arrived. A body that cannot be copied
    // is sent once, as it came.
    const originalBody = request.body;
    const copyRequestBody = body => { try { return structuredClone(body); } catch { return null; } };
    const firstBody = copyRequestBody(originalBody);
    const retryBody = copyRequestBody(originalBody);
    if (isKnownNoPrefillModel(originalBody.model) || claudeThinkingForbidsPrefill(originalBody)) {
        request.body = firstBody ?? originalBody;
        removeAssistantPrefill(request.body);
        request.assistantPrefillSkipped = true;
        announceAssistantPrefillSkip(response);
        return handleChatCompletionsGenerateOnce(request, response);
    }
    if (!firstBody || !retryBody) {
        // The internal marker never reaches a provider.
        removeAssistantPrefillFlags(originalBody.messages);
        return handleChatCompletionsGenerateOnce(request, response);
    }

    const baseFetch = request.fetch || fetch;
    const probe = createAssistantPrefillProbe(baseFetch);
    const guarded = guardResponseForPrefillRetry(response, probe);
    request.body = firstBody;
    removeAssistantPrefillFlags(request.body.messages);
    request.fetch = probe.fetch;
    // The handler catches provider faults itself and answers 502 on the guarded response, so the
    // probe's state decides whether the first attempt was a prefill rejection.
    let firstAttempt;
    try {
        firstAttempt = await handleChatCompletionsGenerateOnce(request, guarded);
    } catch (error) {
        if (!probe.rejected() && !(error instanceof AssistantPrefillRejectedError)) throw error;
    }
    if (!probe.rejected()) return firstAttempt;
    console.warn('[Neconyan] The model rejected the assistant prefill. Sending the request again without it.');
    request.body = retryBody;
    removeAssistantPrefill(request.body);
    request.structuredPrefill = undefined;
    request.assistantPrefillSkipped = true;
    request.fetch = baseFetch === fetch ? undefined : baseFetch;
    announceAssistantPrefillSkip(response);
    return handleChatCompletionsGenerateOnce(request, response);
}

/**
 * Neconyan: a Claude model with thinking enabled cannot continue an assistant prefill.
 * @param {any} body Chat completion request body
 * @returns {boolean}
 */
function claudeThinkingForbidsPrefill(body) {
    if (!['claude', 'linkapi'].includes(body?.chat_completion_source)) return false;
    // Mirrors the thinking switch in sendClaudeRequest, so a prefill is only left out when thinking is really sent.
    const model = nativeClaudeModelId(body.model);
    const alwaysAdaptive = /^claude-(?:sonnet|opus|haiku)-5/.test(model);
    const fable = /claude-(?:fable|mythos)/.test(model) && enableAdaptiveThinking;
    const thinking = /^claude-(3-7|opus-4|sonnet-4|haiku-4-5)/.test(model) || fable || alwaysAdaptive;
    if (!thinking) return false;
    const adaptive = (enableAdaptiveThinking && /^claude-(opus-4-6|opus-4-7|opus-4-8|sonnet-4-6)/.test(model)) || fable || alwaysAdaptive;
    return calculateClaudeBudgetTokens(body.max_tokens, body.reasoning_effort, body.stream, adaptive) !== null;
}

/**
 * Neconyan: non-streamed replies report the skipped prefill as a field on the reply body, however
 * the handler sends it.
 * @param {express.Response} response Express response
 */
function announceAssistantPrefillSkip(response) {
    if (!response || response.assistantPrefillSkipAnnounced) return;
    response.assistantPrefillSkipAnnounced = true;
    if (typeof response.send === 'function') {
        const send = response.send.bind(response);
        response.send = payload => send(withAssistantPrefillSkipped(payload));
    }
    if (typeof response.json === 'function') {
        const json = response.json.bind(response);
        response.json = payload => json(withAssistantPrefillSkipped(payload));
    }
}

async function handleChatCompletionsGenerateOnce(request, response) {
    const controller = new AbortController();
    try {
        if (!request.body) return response.status(400).send({ error: true });

        if (request.body.structured_prefill?.enabled) {
            try {
                const { prepareStructuredPrefill } = await import('../../structured-prefill.js');
                await prepareStructuredPrefill(request);
            } catch (error) { return response.status(400).send({ error: { message: error.message } }); }
        }

        // Neconyan divergence: normalize here, before the source switch, so every provider
        // branch below inherits it. Extensions and hand-edited connection profiles can supply a
        // reasoning effort the frontend never validated, and the pass-through sources forward it
        // to the provider verbatim.
        applyReasoningEffortNormalization(request.body);
        if (request.body.custom_reasoning_offer_all_levels !== undefined) {
            request.body.custom_reasoning_offer_all_levels = coerceRequestBoolean(request.body.custom_reasoning_offer_all_levels);
        }
        // A chat says false and is refused; background work says true. A caller that says nothing and sent no
        // model details is background work too.
        const backgroundReasoning = request.body.reasoning_effort_step_down === undefined ? null
            : coerceRequestBoolean(request.body.reasoning_effort_step_down) === true;
        delete request.body.reasoning_effort_step_down;
        const identityBody = getCustomIdentityBody(request);
        if (identityBody.chat_completion_source === CHAT_COMPLETION_SOURCES.CUSTOM && !request.body.model_sampler_metadata) {
            const record = peekCustomRequestCapabilities(request, identityBody);
            if (record) {
                request.body.model_sampler_metadata = buildChatCompletionSamplerMetadata(CHAT_COMPLETION_SOURCES.CUSTOM, request.body.model,
                    { id: request.body.model, [CAPABILITY_RECORD_KEY]: record });
                request.customCapabilitiesBackfilled = true;
            }
        }
        const reasoningIdentity = {
            source: identityBody.chat_completion_source,
            model: request.body.model,
            metadata: request.body.model_sampler_metadata,
            route: getNativeReasoningRoute(identityBody, { googleApiVersion: identityBody.chat_completion_source === CHAT_COMPLETION_SOURCES.MAKERSUITE
                ? getConfigValue('gemini.apiVersion', 'v1beta') : undefined }),
        };
        if (resolveKnownInvalidNoneEffort({ ...reasoningIdentity, effort: request.body.reasoning_effort }) === undefined) {
            delete request.body.reasoning_effort;
        }
        let reasoningSupport = checkChatReasoningEffort({ ...reasoningIdentity, effort: request.body.reasoning_effort });
        const stepDown = reasoningSupport.supported ? null
            : stepDownCustomReasoningEffort(request, reasoningIdentity, reasoningSupport, backgroundReasoning ?? request.customCapabilitiesBackfilled === true);
        if (stepDown) {
            request.body.reasoning_effort = stepDown.sent;
            reasoningSupport = checkChatReasoningEffort({ ...reasoningIdentity, effort: request.body.reasoning_effort });
            request.reasoningEffortStepDown = stepDown;
            if (!response.headersSent) response.setHeader(REASONING_STEP_DOWN_HEADER, encodeURIComponent(JSON.stringify(stepDown)));
        }
        if (!reasoningSupport.supported) {
            return response.status(400).json({ error: {
                code: 'UNSUPPORTED_REASONING_EFFORT',
                message: unsupportedReasoningMessage(reasoningSupport, request.body.reasoning_effort),
                supported_reasoning_efforts: reasoningSupport.supportedEfforts,
            } });
        }
        // Neconyan: with no declared evidence for this model, Minimum must not be
        // upgraded to the wire spelling 'minimal'. Real endpoints reject that
        // spelling for unlisted models (valid levels: low, medium, high), so
        // the nearest universally accepted rung is Low. Models that declare
        // Minimum keep the minimal wire spelling below, as do the NanoGPT, Z.AI,
        // Moonshot and ElectronHub gateways, which document 'minimal' as their
        // own spelling (ElectronHub catalogues declare that exact rung).
        const canonicalReasoningEffort = request.body.reasoning_effort === 'minimal' ? 'min' : request.body.reasoning_effort;
        const gatewayDocumentsMinimal = [CHAT_COMPLETION_SOURCES.NANOGPT, CHAT_COMPLETION_SOURCES.ZAI, CHAT_COMPLETION_SOURCES.MOONSHOT, CHAT_COMPLETION_SOURCES.ELECTRONHUB].includes(reasoningIdentity.source);
        if (canonicalReasoningEffort === 'min' && reasoningSupport.state === 'unknown' && !gatewayDocumentsMinimal) {
            request.body.reasoning_effort = 'low';
        } else if (reasoningSupport.state !== 'unknown' || reasoningSupport.forbiddenEfforts.length || reasoningSupport.nativeFallback) {
            if (reasoningSupport.omitted) delete request.body.reasoning_effort;
            else request.body.reasoning_effort = toWireReasoningEffort(request.body.reasoning_effort);
        }
        request.reasoningCapabilities = reasoningSupport;
        filterChatCompletionSamplingParameters(request.body, { source: identityBody.chat_completion_source, stripMetadata: true });
        wrapProviderFetch(request, response, (backgroundReasoning ?? request.customCapabilitiesBackfilled === true) && identityBody.chat_completion_source === CHAT_COMPLETION_SOURCES.CUSTOM);

        // Neconyan: apply GPT-6 reasoning-model request constraints before dispatch so
        // profile overrides and Conversation REST requests follow the same native OpenAI path.
        if ([CHAT_COMPLETION_SOURCES.OPENAI, CHAT_COMPLETION_SOURCES.OPENAI_RESPONSES, CHAT_COMPLETION_SOURCES.CUSTOM].includes(request.body.chat_completion_source)) {
            applyOpenAiGpt6RequestConstraints(request.body);
        }

        console.log(`[ChatCompletions] generate: type=${request.body.type} source=${request.body.chat_completion_source} model=${request.body.model} stream=${request.body.stream}`);

        const postProcessingType = request.body.custom_prompt_post_processing;
        if (Array.isArray(request.body.messages) && postProcessingType) {
            console.debug('Applying custom prompt post-processing of type', postProcessingType);
            request.body.messages = postProcessPrompt(
                request.body.messages,
                postProcessingType,
                getPromptNames(request));
        }

        if (request.body.json_schema?.value) {
            if (!request.structuredPrefill) request.body.json_schema.value = flattenSchema(request.body.json_schema.value, request.body.chat_completion_source);
        }

        switch (request.body.chat_completion_source) {
            case CHAT_COMPLETION_SOURCES.CLAUDE: return await sendClaudeRequest(request, response);
            case CHAT_COMPLETION_SOURCES.AI21: return await sendAI21Request(request, response);
            case CHAT_COMPLETION_SOURCES.MAKERSUITE: return await sendMakerSuiteRequest(request, response);
            case CHAT_COMPLETION_SOURCES.VERTEXAI: return await sendMakerSuiteRequest(request, response);
            case CHAT_COMPLETION_SOURCES.MISTRALAI: return await sendMistralAIRequest(request, response);
            case CHAT_COMPLETION_SOURCES.COHERE: return await sendCohereRequest(request, response);
            case CHAT_COMPLETION_SOURCES.DEEPSEEK: return await sendDeepSeekRequest(request, response);
            case CHAT_COMPLETION_SOURCES.AIMLAPI: return await sendAimlapiRequest(request, response);
            case CHAT_COMPLETION_SOURCES.XAI: return await sendXaiRequest(request, response);
            case CHAT_COMPLETION_SOURCES.CHUTES: return await sendChutesRequest(request, response);
            case CHAT_COMPLETION_SOURCES.MINIMAX: return await sendMinimaxRequest(request, response);
            case CHAT_COMPLETION_SOURCES.ELECTRONHUB: return await sendElectronHubRequest(request, response);
            case CHAT_COMPLETION_SOURCES.AZURE_OPENAI: return await sendAzureOpenAIRequest(request, response);
            case CHAT_COMPLETION_SOURCES.OPENAI_RESPONSES: return await sendOpenAIResponsesRequest(request, response);
            case CHAT_COMPLETION_SOURCES.LINKAPI: {
                const format = getLinkApiRequestFormat(request.body.model);
                if (format === 'openai') {
                    break; // OpenAI-compatible models use the shared chat/completions path below
                }
                const baseUrl = getLinkApiBaseUrl(request.body.linkapi_endpoint);
                const apiKey = readSecret(request.user.directories, SECRET_KEYS.LINKAPI, request.body.secret_id);
                if (!apiKey) {
                    console.warn('LinkAPI key is missing.');
                    return response.status(400).send({ error: true });
                }
                // Delegate to the native handlers through their reverse-proxy override path.
                request.body.proxy_password = apiKey;
                if (format === 'anthropic') {
                    request.body.reverse_proxy = `${baseUrl}/v1`; // handler appends '/messages'
                    return await sendClaudeRequest(request, response);
                }
                request.body.reverse_proxy = baseUrl; // getGoogleApiBaseUrl appends '/v1beta'
                return await sendMakerSuiteRequest(request, response);
            }
        }

        let apiUrl;
        let apiKey;
        let headers;
        let bodyParams;
        const isTextCompletion = Boolean(request.body.model && TEXT_COMPLETION_MODELS.includes(request.body.model)) || typeof request.body.messages === 'string';

        if (request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.OPENAI) {
            try {
                apiUrl = parseHttpBaseUrl(request.body.reverse_proxy || API_OPENAI, 'OpenAI API URL').toString().replace(/\/$/, '');
            } catch (error) {
                console.warn(`OpenAI URL validation failed: ${error.message}`);
                return response.status(400).send({ error: { message: error.message } });
            }
            apiKey = request.body.reverse_proxy ? request.body.proxy_password : readSecret(request.user.directories, SECRET_KEYS.OPENAI, request.body.secret_id);
            headers = {};
            bodyParams = {
                logprobs: request.body.logprobs,
                top_logprobs: undefined,
            };

            // Adjust logprobs params for Chat Completions API, which expects { top_logprobs: number; logprobs: boolean; }
            if (!isTextCompletion && bodyParams.logprobs > 0) {
                bodyParams.top_logprobs = bodyParams.logprobs;
                bodyParams.logprobs = true;
            }

            if (getConfigValue('openai.randomizeUserId', false, 'boolean')) {
                bodyParams['user'] = uuidv4();
            }

            embedOpenRouterMedia(request.body.messages, { audio: true, video: false });
        } else if (request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.OPENROUTER) {
            apiUrl = 'https://openrouter.ai/api/v1';
            apiKey = readSecret(request.user.directories, SECRET_KEYS.OPENROUTER, request.body.secret_id);
            // OpenRouter needs to pass the Referer and X-Title: https://openrouter.ai/docs#requests
            headers = { ...OPENROUTER_HEADERS };
            const includeReasoning = Boolean(request.body.include_reasoning);
            bodyParams = {
                transforms: getOpenRouterTransforms(request),
                plugins: getOpenRouterPlugins(request),
                reasoning: {
                    exclude: !includeReasoning,
                },
            };

            if (request.body.min_p !== undefined) {
                bodyParams['min_p'] = request.body.min_p;
            }

            if (request.body.top_a !== undefined) {
                bodyParams['top_a'] = request.body.top_a;
            }

            if (request.body.repetition_penalty !== undefined) {
                bodyParams['repetition_penalty'] = request.body.repetition_penalty;
            }

            if (Array.isArray(request.body.provider) && request.body.provider.length > 0) {
                bodyParams['provider'] = {
                    allow_fallbacks: request.body.allow_fallbacks ?? true,
                    order: request.body.provider ?? [],
                };
            }

            // Connection Manager profile requests use secret_id and may target models that reject quantizations.
            if (shouldIncludeOpenRouterQuantizations(request.body)) {
                bodyParams['provider'] ??= {};
                bodyParams['provider']['quantizations'] = request.body.quantizations;
            }

            if (request.body.use_fallback) {
                bodyParams['route'] = 'fallback';
            }

            if (request.body.reasoning_effort) {
                bodyParams['reasoning']['effort'] = request.body.reasoning_effort;
            }

            if (request.body.verbosity) {
                bodyParams['verbosity'] = request.body.verbosity;
            }

            if (request.body.json_schema) {
                bodyParams['response_format'] = {
                    type: 'json_schema',
                    json_schema: {
                        name: request.body.json_schema.name,
                        strict: request.body.json_schema.strict ?? true,
                        schema: request.body.json_schema.value,
                    },
                };
            }

            const isClaude = /^anthropic\/claude/.test(request.body.model);
            const isGemini = /google\/gemini/.test(request.body.model);
            const isCacheableGemini = isGemini && await isOpenRouterModelCacheable(request.body.model);
            const enableGeminiSystemPromptCache = getConfigValue('gemini.enableSystemPromptCache', false, 'boolean');

            if (Array.isArray(request.body.messages)) {
                embedOpenRouterMedia(request.body.messages, { audio: true, video: true });
                addOpenRouterSignatures(request.body.messages, request.body.model);

                if (isClaude) {
                    if (enableSystemPromptCache) {
                        cachingSystemPromptForOpenRouter(request.body.messages, cacheTTL);
                    }

                    if (cachingAtDepth !== -1) {
                        cachingAtDepthForOpenRouterClaude(request.body.messages, cachingAtDepth, cacheTTL);
                    }
                }

                if (isCacheableGemini && enableGeminiSystemPromptCache) {
                    cachingSystemPromptForOpenRouter(request.body.messages);
                }
            }

            if (isGemini) {
                bodyParams['safety_settings'] = GEMINI_SAFETY;
            }
        } else if (request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.CUSTOM) {
            apiUrl = request.body.custom_url;
            const staleSecretError = getCustomSecretIdError(request);
            if (staleSecretError) {
                console.warn(staleSecretError);
                return response.status(400).send({ error: { message: staleSecretError } });
            }
            apiKey = request.anonymousCustom ? '' : readSecret(request.user.directories, SECRET_KEYS.CUSTOM, request.body.secret_id);
            headers = {};
            bodyParams = {
                logprobs: request.body.logprobs,
                top_logprobs: undefined,
            };

            // Adjust logprobs params for Chat Completions API, which expects { top_logprobs: number; logprobs: boolean; }
            if (!isTextCompletion && bodyParams.logprobs > 0) {
                bodyParams.top_logprobs = bodyParams.logprobs;
                bodyParams.logprobs = true;
            }

            applyCustomReasoningParameters(bodyParams, request.body);
            mergeObjectWithYaml(bodyParams, request.body.custom_include_body);
            mergeObjectWithYaml(headers, request.body.custom_include_headers);
            if (!isTextCompletion) {
                prepareCustomChatReplay(request.body.messages, request.body.model, apiUrl);
                const thoughts = buildCustomThoughtRequestFields({
                    model: request.body.model,
                    style: request.body.custom_thought_request,
                    includeReasoning: request.body.include_reasoning === true,
                });
                const added = mergeCustomThoughtRequestFields(bodyParams, thoughts.fields);
                if (thoughts.automatic) added.forEach(key => request.automaticBodyKeys.add(key));
            }
            embedOpenRouterMedia(request.body.messages, { audio: true, video: false });
        } else if (request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.PERPLEXITY) {
            apiUrl = API_PERPLEXITY;
            apiKey = readSecret(request.user.directories, SECRET_KEYS.PERPLEXITY, request.body.secret_id);
            headers = {};
            bodyParams = {
                reasoning_effort: request.body.reasoning_effort,
            };
            request.body.messages = postProcessPrompt(request.body.messages, PROMPT_PROCESSING_TYPE.STRICT, getPromptNames(request));
            if (request.body.json_schema) {
                bodyParams['response_format'] = {
                    type: 'json_schema',
                    json_schema: {
                        schema: request.body.json_schema.value,
                    },
                };
            }
        } else if (request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.GROQ) {
            apiUrl = API_GROQ;
            apiKey = readSecret(request.user.directories, SECRET_KEYS.GROQ, request.body.secret_id);
            headers = {};
            bodyParams = {};
            if ((reasoningSupport.provenance === 'groq-documentation' || reasoningSupport.nativeFallback) && request.body.reasoning_effort) {
                bodyParams.reasoning_effort = request.body.reasoning_effort;
            }
            if (request.body.json_schema) {
                bodyParams['response_format'] = {
                    type: 'json_schema',
                    json_schema: {
                        name: request.body.json_schema.name,
                        description: request.body.json_schema.description,
                        schema: request.body.json_schema.value,
                        strict: request.body.json_schema.strict ?? true,
                    },
                };
            }
        } else if (request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.FIREWORKS) {
            apiUrl = API_FIREWORKS;
            apiKey = readSecret(request.user.directories, SECRET_KEYS.FIREWORKS, request.body.secret_id);
            headers = {};
            bodyParams = {};
            if ((reasoningSupport.provenance === 'fireworks-documentation' || reasoningSupport.nativeFallback) && request.body.reasoning_effort) {
                bodyParams.reasoning_effort = request.body.reasoning_effort;
            }
            if (request.body.json_schema) {
                bodyParams['response_format'] = {
                    type: 'json_schema',
                    json_schema: {
                        name: request.body.json_schema.name,
                        description: request.body.json_schema.description,
                        schema: request.body.json_schema.value,
                        strict: request.body.json_schema.strict ?? true,
                    },
                };
            }
        } else if (request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.NANOGPT) {
            apiUrl = API_NANOGPT;
            apiKey = readSecret(request.user.directories, SECRET_KEYS.NANOGPT, request.body.secret_id);
            headers = {};
            bodyParams = {};

            // Neconyan: explicit lists replace the legacy selector even when empty; malformed restrictions must fail closed.
            let hasProviderLists = false;
            for (const [field, key] of [
                ['nanogpt_allowed_providers', 'only'],
                ['nanogpt_ignored_providers', 'ignore'],
            ]) {
                // Direct server callers may retain undefined fields that JSON would omit.
                if (!Object.hasOwn(request.body, field) || request.body[field] === undefined) continue;
                hasProviderLists = true;
                const providers = request.body[field];
                if (!Array.isArray(providers) || providers.some(provider => typeof provider !== 'string' || !provider.trim())) {
                    return response.status(400).send({ error: true });
                }
                if (providers.length > 0) {
                    bodyParams['provider'] ??= {};
                    bodyParams['provider'][key] = providers;
                }
            }
            if (!hasProviderLists && Object.hasOwn(request.body, 'nanogpt_provider') && request.body.nanogpt_provider !== undefined) {
                const provider = request.body.nanogpt_provider;
                if (typeof provider !== 'string') {
                    return response.status(400).send({ error: true });
                }
                try {
                    validateHeaderValue('X-Provider', provider);
                } catch {
                    return response.status(400).send({ error: true });
                }
                if (provider.trim()) {
                    headers['X-Provider'] = provider;
                }
            }
            if (Object.hasOwn(request.body, 'nanogpt_payg_override') && typeof request.body.nanogpt_payg_override !== 'boolean') {
                return response.status(400).send({ error: true });
            }
            if (request.body.nanogpt_payg_override === true) {
                headers['X-Billing-Mode'] = 'paygo';
                bodyParams['billing_mode'] = 'paygo';
            }

            if (request.body.enable_web_search && !/:online$/.test(request.body.model)) {
                request.body.model = `${request.body.model}:online`;
            }
            if (request.body.min_p !== undefined) {
                bodyParams['min_p'] = request.body.min_p;
            }
            if (request.body.top_a !== undefined) {
                bodyParams['top_a'] = request.body.top_a;
            }
            if (request.body.repetition_penalty !== undefined) {
                bodyParams['repetition_penalty'] = request.body.repetition_penalty;
            }
            // Neconyan divergence: 'auto' is truthy but means "unset", and upstream shipped it as
            // a bare `"reasoning": {}`. Every real rung, 'none' included, goes through untouched.
            if (request.body.reasoning_effort && request.body.reasoning_effort !== 'auto') {
                bodyParams['reasoning'] = { effort: toWireReasoningEffort(request.body.reasoning_effort) };
            }

            const isClaude = /(?:^|\/)claude[-_]/.test(request.body.model);
            if (enableSystemPromptCache && isClaude) {
                bodyParams['cache_control'] = {
                    'enabled': true,
                    'ttl': cacheTTL,
                };
            }
        } else if (request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.POLLINATIONS) {
            apiUrl = API_POLLINATIONS;
            apiKey = readSecret(request.user.directories, SECRET_KEYS.POLLINATIONS, request.body.secret_id);
            headers = {};
            bodyParams = {
                reasoning_effort: request.body.reasoning_effort,
                seed: request.body.seed ?? Math.floor(Math.random() * 99999999),
            };
            if (request.body.json_schema) {
                bodyParams['response_format'] = {
                    type: 'json_schema',
                    json_schema: {
                        schema: request.body.json_schema.value,
                    },
                };
            }
        } else if (request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.MOONSHOT) {
            try {
                apiUrl = parseHttpBaseUrl(request.body.reverse_proxy || API_MOONSHOT, 'Moonshot API URL').toString().replace(/\/$/, '');
            } catch (error) {
                console.warn(`Moonshot URL validation failed: ${error.message}`);
                return response.status(400).send({ error: { message: error.message } });
            }
            apiKey = request.body.reverse_proxy ? request.body.proxy_password : readSecret(request.user.directories, SECRET_KEYS.MOONSHOT, request.body.secret_id);
            headers = {};
            bodyParams = isKimiK3Model(request.body.model) || (reasoningSupport.nativeFallback && request.body.reasoning_effort) ? {} : {
                thinking: {
                    type: request.body.include_reasoning ? 'enabled' : 'disabled',
                },
            };
            // Neconyan divergence: K3 always reasons and takes the depth from a top-level
            // reasoning_effort instead of the thinking object the older Kimi models use.
            if (request.body.reasoning_effort && (reasoningSupport.nativeFallback || (isKimiK3Model(request.body.model) && !['auto', 'none'].includes(request.body.reasoning_effort)))) {
                bodyParams['reasoning_effort'] = toWireReasoningEffort(request.body.reasoning_effort);
            }
            request.body.json_schema
                ? setJsonObjectFormat(bodyParams, request.body.messages, request.body.json_schema)
                : addAssistantPrefix(request.body.messages, [], 'partial');
        } else if (request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.COMETAPI) {
            apiUrl = API_COMETAPI;
            apiKey = readSecret(request.user.directories, SECRET_KEYS.COMETAPI, request.body.secret_id);
            headers = {};
            bodyParams = {
                reasoning_effort: request.body.reasoning_effort,
            };
            throw new Error('This provider is temporarily disabled.');
        } else if (request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.ZAI) {
            const defaultApiUrl = request.body.zai_endpoint === ZAI_ENDPOINT.CODING ? API_ZAI_CODING : API_ZAI_COMMON;
            try {
                apiUrl = parseHttpBaseUrl(request.body.reverse_proxy || defaultApiUrl, 'Z.AI API URL').toString().replace(/\/$/, '');
            } catch (error) {
                console.warn(`Z.AI URL validation failed: ${error.message}`);
                return response.status(400).send({ error: { message: error.message } });
            }
            apiKey = request.body.reverse_proxy ? request.body.proxy_password : readSecret(request.user.directories, SECRET_KEYS.ZAI, request.body.secret_id);
            headers = {
                'Accept-Language': 'en-US,en',
            };
            const requiresThinking = /(?:^|[/:])glm-5\.3(?:[-/:]|$)/i.test(String(request.body.model));
            bodyParams = {
                thinking: {
                    type: requiresThinking || request.body.include_reasoning ? 'enabled' : 'disabled',
                },
            };
            if (reasoningSupport.nativeFallback && request.body.reasoning_effort) delete bodyParams.thinking;
            // Neconyan divergence: Z.AI takes the reasoning depth alongside thinking.type from
            // GLM-5.2 onwards.
            if (request.body.reasoning_effort && (reasoningSupport.nativeFallback || (zaiSupportsReasoningEffort(request.body.model) && !['auto', 'none'].includes(request.body.reasoning_effort)))) {
                bodyParams['reasoning_effort'] = toWireReasoningEffort(request.body.reasoning_effort);
            }
            if (request.body.json_schema) {
                setJsonObjectFormat(bodyParams, request.body.messages, request.body.json_schema);
            }
        } else if (request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.SILICONFLOW) {
            const defaultApiUrl = request.body.siliconflow_endpoint === SILICONFLOW_ENDPOINT.CN
                ? API_SILICONFLOW_CN : API_SILICONFLOW;
            apiUrl = defaultApiUrl;
            apiKey = readSecret(request.user.directories, SECRET_KEYS.SILICONFLOW, request.body.secret_id);
            headers = {};
            bodyParams = {};
            if (request.body.json_schema) {
                setJsonObjectFormat(bodyParams, request.body.messages, request.body.json_schema);
            }
        } else if (request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.WORKERS_AI) {
            const accountIdRaw = String(request.body.workers_ai_account_id || '').trim();
            if (!accountIdRaw) {
                console.warn('Cloudflare Workers AI Account ID is missing.');
                return response.status(400).send({ error: true });
            }
            let accountId;
            try {
                accountId = validateSafePathSegment(accountIdRaw, 'Cloudflare account ID');
            } catch (error) {
                console.warn('Cloudflare Workers AI Account ID is invalid:', error.message);
                return response.status(400).send({ error: true });
            }
            apiKey = readSecret(request.user.directories, SECRET_KEYS.WORKERS_AI, request.body.secret_id);
            apiUrl = `${API_WORKERS_AI}/${encodeURIComponent(accountId)}/ai/v1`;
            headers = {};
            bodyParams = {
                repetition_penalty: request.body.repetition_penalty,
            };
            if (request.body.json_schema) {
                bodyParams['response_format'] = {
                    type: 'json_schema',
                    json_schema: request.body.json_schema.value,
                };
            }
        } else if (request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.LINKAPI) {
            apiUrl = `${getLinkApiBaseUrl(request.body.linkapi_endpoint)}/v1`;
            apiKey = readSecret(request.user.directories, SECRET_KEYS.LINKAPI, request.body.secret_id);
            headers = {};
            bodyParams = {};
            if (request.body.reasoning_effort && request.body.reasoning_effort !== 'none') {
                bodyParams['reasoning_effort'] = toWireReasoningEffort(request.body.reasoning_effort);
            }
        } else {
            console.warn('This chat completion source is not supported yet.');
            return response.status(400).send({ error: true });
        }

        // Neconyan: service tiers are explicit routing choices on these two aggregators.
        if ([CHAT_COMPLETION_SOURCES.NANOGPT, CHAT_COMPLETION_SOURCES.OPENROUTER].includes(request.body.chat_completion_source)
            && request.body.service_tier !== undefined) {
            if (!['auto', 'default', 'flex', 'priority'].includes(request.body.service_tier)) {
                return response.status(400).json({ error: true, field: 'service_tier' });
            }
            bodyParams.service_tier = request.body.service_tier;
        }

        // A few of OpenAIs reasoning models support reasoning effort
        const shouldUseDefaultOpenAiReasoningEffort = request.body.chat_completion_source !== CHAT_COMPLETION_SOURCES.CUSTOM
            || !hasCustomReasoningParamConfig(request.body);
        if (request.body.reasoning_effort
            && shouldUseDefaultOpenAiReasoningEffort
            && [CHAT_COMPLETION_SOURCES.CUSTOM, CHAT_COMPLETION_SOURCES.OPENAI, CHAT_COMPLETION_SOURCES.OPENAI_RESPONSES].includes(request.body.chat_completion_source)
            && !(request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.CUSTOM && request.body.reasoning_effort === 'auto')
            && (OPENAI_REASONING_EFFORT_MODELS.includes(request.body.model) || reasoningSupport.nativeFallback || reasoningSupport.reason === 'documented-native-efforts')) {
            bodyParams['reasoning_effort'] = toWireReasoningEffort(request.body.reasoning_effort);
        }

        if (request.body.verbosity && [CHAT_COMPLETION_SOURCES.CUSTOM, CHAT_COMPLETION_SOURCES.OPENAI, CHAT_COMPLETION_SOURCES.OPENAI_RESPONSES].includes(request.body.chat_completion_source)) {
            if (OPENAI_VERBOSITY_MODELS.test(request.body.model)) {
                bodyParams['verbosity'] = request.body.verbosity;
            }
        }

        applyLocalPromptCacheScope(bodyParams, request.body);

        if (!apiKey && !request.body.reverse_proxy && request.body.chat_completion_source !== CHAT_COMPLETION_SOURCES.CUSTOM) {
            console.warn('OpenAI API key is missing.');
            return response.status(400).send({ error: true });
        }

        // Add custom stop sequences
        if (Array.isArray(request.body.stop) && request.body.stop.length > 0) {
            bodyParams['stop'] = request.body.stop;
        }

        const textPrompt = isTextCompletion ? convertTextCompletionPrompt(request.body.messages) : '';
        let endpointUrl;
        try {
            const parsedApiBase = parseHttpBaseUrl(apiUrl, 'API base URL');
            const rawEndpointUrl = isTextCompletion && request.body.chat_completion_source !== CHAT_COMPLETION_SOURCES.OPENROUTER
                ? `${trimTrailingSlash(parsedApiBase.toString())}/completions`
                : `${trimTrailingSlash(parsedApiBase.toString())}/chat/completions`;
            endpointUrl = assertSameOriginHttpUrl(rawEndpointUrl, parsedApiBase, 'API base URL').toString();
        } catch (error) {
            console.warn('Invalid chat completion endpoint URL:', error.message);
            return response.status(400).send({ error: { message: error.message } });
        }

        abortOnRequestClose(request, controller, response);

        if (!isTextCompletion && Array.isArray(request.body.tools) && request.body.tools.length > 0) {
            bodyParams['tools'] = request.body.tools;
            bodyParams['tool_choice'] = request.body.tool_choice;
        }

        if (request.body.json_schema && !bodyParams['response_format']) {
            bodyParams['response_format'] = {
                type: 'json_schema',
                json_schema: {
                    name: request.body.json_schema.name,
                    strict: request.body.json_schema.strict ?? true,
                    schema: request.body.json_schema.value,
                },
            };
        }

        // Grok rejects 'name' on non-user messages ("Only messages of role 'user' can have a name"),
        // so fold names into content like the native xAI path when a Grok model is reached through
        // OpenRouter, custom endpoints, or other OpenAI-compatible providers.
        if (!isTextCompletion && Array.isArray(request.body.messages) && /grok/i.test(String(request.body.model))) {
            request.body.messages = convertXAIMessages(request.body.messages, getPromptNames(request));
        }

        let requestBody = {
            'messages': isTextCompletion === false ? request.body.messages : undefined,
            'prompt': isTextCompletion === true ? textPrompt : undefined,
            'model': request.body.model,
            'temperature': request.body.temperature,
            'max_tokens': request.body.max_tokens,
            'max_completion_tokens': request.body.max_completion_tokens,
            'stream': request.body.stream,
            'presence_penalty': request.body.presence_penalty,
            'frequency_penalty': request.body.frequency_penalty,
            'top_p': request.body.top_p,
            'top_k': request.body.top_k > 0 ? request.body.top_k : undefined,
            'min_p': request.body.min_p,
            'top_a': request.body.top_a,
            'typical_p': request.body.typical_p,
            'repetition_penalty': request.body.repetition_penalty,
            'stop': isTextCompletion === false ? request.body.stop : undefined,
            'logit_bias': request.body.logit_bias,
            'seed': request.body.seed,
            'n': request.body.n,
            ...bodyParams,
        };

        // OpenAI sends no token counts with a streamed reply unless asked. Proxies may refuse the field.
        if (request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.OPENAI && request.body.stream && !request.body.reverse_proxy) {
            requestBody.stream_options = { include_usage: true };
        }

        // LinkAPI relays Grok verbatim, so penalty samplers reach a reasoning model and error the
        // request. Stripped here rather than frontend-side to also cover the Conversation REST API,
        // which forwards a caller-supplied payload straight into this handler.
        if (request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.LINKAPI) {
            applyGrokModelParameterConstraints(requestBody);
        }

        const isKimiK3Request = !isTextCompletion
            && [CHAT_COMPLETION_SOURCES.CUSTOM, CHAT_COMPLETION_SOURCES.MOONSHOT, CHAT_COMPLETION_SOURCES.NANOGPT, CHAT_COMPLETION_SOURCES.OPENROUTER].includes(request.body.chat_completion_source)
            && isKimiK3Model(requestBody.model);

        if (isKimiK3Request) {
            applyKimiK3ModelParameterConstraints(requestBody);
        }

        // Neconyan: Fable 5.1 rejects legacy thinking types supplied by Custom endpoint settings.
        if (!isTextCompletion
            && request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.CUSTOM
            && /(?:^|[/:])claude-fable-5(?:-1|\.1)(?:[-/:@]|$)/i.test(stripModelBracketTags(requestBody.model))) {
            // Some endpoints refuse the field altogether; unless the user set it, a refusal drops it.
            if (requestBody.thinking === undefined) request.automaticBodyKeys.add('thinking');
            requestBody.thinking = { type: 'adaptive' };
        }

        if (request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.CUSTOM) {
            excludeKeysByYaml(requestBody, request.body.custom_exclude_body);
            delete requestBody.request_controls;
            // Neconyan: enforce owned controls after custom body overrides, never on helper requests.
            let reasoning;
            if (hasCustomReasoningParamConfig(request.body)) {
                const value = requestBody[request.body.custom_reasoning_param_name.trim()];
                const format = request.body.custom_reasoning_param_format.trim();
                const enabled = String(request.body.custom_reasoning_enabled_value ?? 'enabled').trim() || 'enabled';
                const disabled = String(request.body.custom_reasoning_disabled_value ?? 'disabled').trim() || 'disabled';
                const switchValue = format === 'thinking_object' ? value?.type : value;
                if (format === 'boolean' && typeof value === 'boolean') reasoning = value;
                if (['string', 'thinking_object'].includes(format) && [enabled, disabled].includes(switchValue)) reasoning = switchValue === enabled;
                if (format === 'openai' && typeof value === 'string') reasoning = requestUsesReasoning({ ...requestBody, reasoning_effort: value });
            }
            requestBody = applyGenerationRequestControls(requestBody, { ...request.body.request_controls, reasoning });
        }

        if (isKimiK3Request) {
            const responseFormatType = requestBody.response_format?.type;
            const usesStructuredOutput = Boolean(request.body.json_schema)
                || Boolean(requestBody.response_format && responseFormatType !== 'text');
            if (!usesStructuredOutput && Array.isArray(requestBody.messages)) {
                if ([CHAT_COMPLETION_SOURCES.CUSTOM, CHAT_COMPLETION_SOURCES.NANOGPT, CHAT_COMPLETION_SOURCES.OPENROUTER].includes(request.body.chat_completion_source)) {
                    addAssistantPrefix(requestBody.messages, [], 'partial');
                }
                // Neconyan: smol-alibaba answers an empty reply when a plain prefill carries the stock
                // reasoning, but continues fine without it (it echoes the prefill; the client dedupes).
                seedKimiK3PartialReasoning(requestBody.messages, { stockReasoning: !/(?:^|[/:])smol-alibaba\//i.test(stripModelBracketTags(requestBody.model)) });
            }
        }

        /** @type {import('node-fetch').RequestInit} */
        const config = {
            method: 'post',
            headers: {
                'Content-Type': 'application/json',
                ...(apiKey ? { Authorization: 'Bearer ' + apiKey } : {}),
                ...headers,
            },
            body: JSON.stringify(requestBody),
            signal: controller.signal,
        };

        logVerboseGenerationRequest('Chat Completion', request, requestBody);

        const fetchResponse = await (request.fetch || fetch)(endpointUrl, config);

        if (request.body.stream) {
            console.info('Streaming request in progress');
            return forwardFetchResponse(fetchResponse, response, request, () => controller.abort());
        }

        if (fetchResponse.ok) {
            /** @type {any} */
            const json = await fetchResponse.json();
            console.debug('Chat Completion response:', summarizeLlmPayloadForLog(json));
            return response.send(request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.CUSTOM
                ? normalizeCustomReply(json, { model: request.body.model, style: request.body.custom_thought_request }) : json);
        } else {
            const responseText = await fetchResponse.text();
            const errorData = tryParse(responseText);

            const message = safeProviderErrorMessage(errorData, {
                status: fetchResponse.status, statusText: fetchResponse.statusText,
                secrets: [apiKey, request.body.proxy_password], headers: config.headers, requestBody,
            });
            const quota_error = fetchResponse.status === 429 && errorData?.error?.type === 'insufficient_quota';
            console.error('Chat completion request error:', fetchResponse.status, message);

            if (!response.headersSent) {
                response.status(getSafeCompletionErrorStatus(fetchResponse.status)).send({ error: { message, ...(classifyGenerationOutcome(errorData) ? { code: classifyGenerationOutcome(errorData).reason } : {}) }, quota_error: quota_error, provider_status: fetchResponse.status });
            } else if (!response.writableEnded) {
                response.write(message);
            } else {
                response.end();
            }
        }
    } catch (error) {
        if (controller.signal.aborted || (!getResumableGeneration(request) && request.socket.destroyed)) {
            if (!response.headersSent && !response.writableEnded) {
                response.status(499).end();
            } else if (!response.writableEnded) {
                response.end();
            }

            return;
        }

        console.error('Generation failed', error);
        const message = error.code === 'ECONNREFUSED'
            ? `Connection refused: ${error.message}`
            : error.message || 'Unknown error occurred';

        if (!response.headersSent) {
            response.status(502).send(providerUnreachableReply(error) ?? { error: { message, ...error } });
        } else {
            response.end();
        }
    }
}

router.post('/generate', handleChatCompletionsGenerate);

const multimodalModels = express.Router();

multimodalModels.post('/pollinations', async (_req, res) => {
    try {
        const response = await fetch('https://gen.pollinations.ai/models');

        if (!response.ok) {
            return res.json([]);
        }

        /** @type {any} */
        const data = await response.json();

        if (!Array.isArray(data)) {
            return res.json([]);
        }

        const multimodalModels = data
            .filter(m => Array.isArray(m?.input_modalities))
            .filter(m => m.input_modalities.includes('image'))
            .map(m => m.name);
        return res.json(multimodalModels);
    } catch (error) {
        console.error(error);
        return res.sendStatus(500);
    }
});

multimodalModels.post('/aimlapi', async (_req, res) => {
    try {
        const response = await fetch('https://api.aimlapi.com/v1/models');

        if (!response.ok) {
            return res.json([]);
        }

        /** @type {any} */
        const data = await response.json();

        if (!Array.isArray(data?.data)) {
            return res.json([]);
        }

        const multimodalModels = data.data.filter(m => m?.features?.includes('openai/chat-completion.vision')).map(m => m.id);
        return res.json(multimodalModels);
    } catch (error) {
        console.error(error);
        return res.sendStatus(500);
    }
});

multimodalModels.post('/nanogpt', async (_req, res) => {
    try {
        const response = await fetch('https://nano-gpt.com/api/v1/models?detailed=true');

        if (!response.ok) {
            return res.json([]);
        }

        /** @type {any} */
        const data = await response.json();

        if (!Array.isArray(data?.data)) {
            return res.json([]);
        }

        const multimodalModels = data.data.filter(m => m?.capabilities?.vision).map(m => m.id);
        return res.json(multimodalModels);
    } catch (error) {
        console.error(error);
        return res.sendStatus(500);
    }
});

multimodalModels.post('/workers_ai', async (req, res) => {
    try {
        const accountIdRaw = String(req.body.workers_ai_account_id || '').trim();
        if (!accountIdRaw) {
            return res.json([]);
        }
        const accountId = validateSafePathSegment(accountIdRaw, 'Cloudflare account ID');
        const key = readSecret(req.user.directories, SECRET_KEYS.WORKERS_AI, req.body.secret_id);

        if (!key) {
            return res.json([]);
        }

        const apiUrl = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/ai/models/search?task=Text+Generation&per_page=1000`;
        const response = await fetch(apiUrl, {
            method: 'GET',
            headers: { 'Authorization': 'Bearer ' + key },
        });

        if (!response.ok) {
            return res.json([]);
        }

        /** @type {any} */
        const data = await response.json();
        const models = Array.isArray(data?.result)
            ? data.result
                .filter(m => Array.isArray(m.properties) && m.properties.some(p => p.property_id === 'vision' && p.value === 'true'))
                .map(m => m.name)
            : [];
        return res.json(models);
    } catch (error) {
        if (isProviderUrlValidationError(error)) {
            console.warn('Invalid Cloudflare Workers AI Account ID:', error.message);
            return res.sendStatus(400);
        }
        console.error(error);
        return res.sendStatus(500);
    }
});

multimodalModels.post('/electronhub', async (_req, res) => {
    try {
        const response = await fetch('https://api.electronhub.ai/v1/models');

        if (!response.ok) {
            return res.json([]);
        }

        /** @type {any} */
        const data = await response.json();
        const multimodalModels = data.data.filter(m => m.metadata?.vision).map(m => m.id);
        return res.json(multimodalModels);
    } catch (error) {
        console.error(error);
        return res.sendStatus(500);
    }
});

multimodalModels.post('/chutes', async (req, res) => {
    try {
        const key = readSecret(req.user.directories, SECRET_KEYS.CHUTES, req.body.secret_id);

        if (!key) {
            return res.json([]);
        }

        const response = await fetch('https://llm.chutes.ai/v1/models', {
            headers: {
                'Authorization': `Bearer ${key}`,
            },
        });

        if (!response.ok) {
            return res.json([]);
        }

        const data = await response.json();

        const modelsData = /** @type {{object: string, data: Array<{id: string, input_modalities?: string[]}>}} */ (data);
        const multimodalModels = modelsData.data
            .filter(m => m.input_modalities?.includes('image'))
            .map(m => m.id);
        return res.json(multimodalModels);
    } catch (error) {
        console.error(error);
        return res.sendStatus(500);
    }
});

multimodalModels.post('/mistral', async (req, res) => {
    try {
        const key = readSecret(req.user.directories, SECRET_KEYS.MISTRALAI, req.body.secret_id);

        if (!key) {
            return res.json([]);
        }

        const response = await fetch('https://api.mistral.ai/v1/models', {
            headers: {
                'Authorization': `Bearer ${key}`,
            },
        });

        if (!response.ok) {
            return res.json([]);
        }

        /** @type {any} */
        const data = await response.json();
        const multimodalModels = data.data.filter(m => m.capabilities?.vision).map(m => m.id);
        return res.json(multimodalModels);
    } catch (error) {
        console.error(error);
        return res.sendStatus(500);
    }
});

multimodalModels.post('/xai', async (req, res) => {
    try {
        const key = readSecret(req.user.directories, SECRET_KEYS.XAI, req.body.secret_id);

        if (!key) {
            return res.json([]);
        }

        // xAI's /models endpoint doesn't return modality info, so we must use /language-models instead
        const response = await fetch('https://api.x.ai/v1/language-models', {
            headers: {
                'Authorization': `Bearer ${key}`,
            },
        });

        if (!response.ok) {
            return res.json([]);
        }

        /** @type {any} */
        const data = await response.json();
        const multimodalModels = data.models.filter(m => m.input_modalities?.includes('image')).map(m => m.id);
        if (!multimodalModels.includes('grok-4-0709')) {
            // The endpoint says it doesn't support images, but it does
            multimodalModels.push('grok-4-0709');
        }
        return res.json(multimodalModels);
    } catch (error) {
        console.error(error);
        return res.sendStatus(500);
    }
});

multimodalModels.post('/moonshot', async (req, res) => {
    try {
        const key = readSecret(req.user.directories, SECRET_KEYS.MOONSHOT, req.body.secret_id);

        if (!key) {
            return res.json([]);
        }

        const response = await fetch('https://api.moonshot.ai/v1/models', {
            headers: {
                'Authorization': `Bearer ${key}`,
            },
        });

        if (!response.ok) {
            return res.json([]);
        }

        /** @type {any} */
        const data = await response.json();

        const multimodalModels = data.data.filter(m => m.supports_image_in).map(m => m.id);
        return res.json(multimodalModels);
    } catch (error) {
        console.error(error);
        return res.sendStatus(500);
    }
});

router.use('/multimodal-models', multimodalModels);

router.post('/process', async function (request, response) {
    try {
        if (!Array.isArray(request.body.messages)) {
            return response.status(400).send({ error: 'Invalid messages format' });
        }

        if (!Object.values(PROMPT_PROCESSING_TYPE).includes(request.body.type)) {
            return response.status(400).send({ error: 'Unknown processing type' });
        }

        const messages = postProcessPrompt(request.body.messages, request.body.type, getPromptNames(request));
        return response.send({ messages });
    } catch (error) {
        console.error(error);
        return response.sendStatus(500);
    }
});

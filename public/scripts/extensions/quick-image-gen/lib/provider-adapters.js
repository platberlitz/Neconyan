import { formatLocaleSlots } from '../../../localization-format.js';
import { uiText } from '../../../ui-text.js';
import { detectImageFormat } from './image-metadata.js';
import { encodeNanobananaModelPath, normalizeNanobananaModel } from './nanobanana-settings.js';
import { providerError } from './provider-error.js';
import {
    MAX_IMAGE_BYTES,
    normalizeImageSource,
    readResponseArrayBuffer,
    readResponseText,
} from './security.js';

function arrayBufferToBase64(buffer) {
    const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
    if (typeof globalThis.Buffer !== 'undefined') return globalThis.Buffer.from(bytes).toString('base64');
    let binary = '';
    const chunkSize = 0x8000;
    for (let offset = 0; offset < bytes.length; offset += chunkSize) {
        binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
    }
    return globalThis.btoa(binary);
}

function base64ToBytes(base64) {
    const padded = base64.padEnd(base64.length + ((4 - (base64.length % 4)) % 4), '=');
    if (typeof globalThis.atob === 'function') {
        const binary = globalThis.atob(padded);
        return Uint8Array.from(binary, character => character.charCodeAt(0));
    }
    if (typeof globalThis.Buffer !== 'undefined') return new Uint8Array(globalThis.Buffer.from(padded, 'base64'));
    throw new Error('No base64 decoder is available');
}

function imageBytesToDataUrl(buffer) {
    const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
    const format = detectImageFormat(bytes);
    if (!format) throw new Error('Provider returned image with unknown or corrupted file format');
    return `data:${format.mime};base64,${arrayBufferToBase64(bytes)}`;
}

function validateInlineImage(source, materializeBytes = imageBytesToDataUrl) {
    const normalized = normalizeImageSource(source, {
        allowHttp: false,
        allowRelative: false,
        maxInlineBytes: MAX_IMAGE_BYTES,
    });
    if (!normalized) throw new Error('Provider returned malformed or oversized image data');
    const match = normalized.match(/^data:[^;,]+;base64,([A-Za-z0-9+/=]+)$/i);
    if (!match) throw new Error('Provider returned malformed image data URL');

    let bytes;
    try {
        bytes = base64ToBytes(match[1]);
    } catch (error) {
        throw new Error(`Provider returned malformed image base64: ${error?.message || 'decode failed'}`);
    }
    if (bytes.byteLength < 32) throw new Error('Provider returned empty or incomplete image payload');
    return materializeBytes(bytes);
}

function getUrlPath(value) {
    try {
        return new URL(value).pathname.replace(/\/$/, '');
    } catch {
        return String(value || '').split(/[?#]/, 1)[0].replace(/\/$/, '');
    }
}

function editUrlPath(value, editPath) {
    const raw = String(value || '').trim();
    try {
        const absolute = new URL(raw);
        absolute.pathname = editPath(absolute.pathname);
        return absolute.toString();
    } catch {
        const match = raw.match(/^([^?#]*)(\?[^#]*)?(#.*)?$/s);
        const path = match?.[1] || '';
        return `${editPath(path)}${match?.[2] || ''}${match?.[3] || ''}`;
    }
}

function removeUrlQueryParameter(value, name) {
    const raw = String(value || '');
    try {
        const url = new URL(raw);
        url.searchParams.delete(name);
        return url.toString();
    } catch {
        if (!raw.includes('?')) return raw;
        try {
            // Relative endpoints never reach the absolute parse above; use a synthetic base so
            // credential query parameters are stripped from those too.
            const synthetic = new URL(raw, 'http://qig.invalid/');
            synthetic.searchParams.delete(name);
            return `${synthetic.pathname}${synthetic.search}${synthetic.hash}`;
        } catch {
            return raw;
        }
    }
}

export function isOpenAIChatCompletionsEndpoint(value) {
    return /\/chat\/completions$/i.test(getUrlPath(value));
}

export function isNovelAICompatibleProxyUrl(value) {
    const path = getUrlPath(value);
    if (/\/generate$/i.test(path)) return false;
    return /\/v1$/i.test(path) || /\/chat\/completions$/i.test(path);
}

// Sunburst and Flare IDs are Responses image tool models, never images endpoint models, so each
// generation the proxy exposes them for belongs in this list.
// Capture the optional provider prefix separately: it routes the parent model, not the image tool.
const RESPONSES_IMAGE_TOOL_MODEL = /^((?:[^/]+\/)*)(gpt-image-2\.(?:5|6)-(?:sunburst|flare)(?:-\d{4}-\d{2}-\d{2})?)$/i;

export function usesImageResponsesApi(proxyUrl, model) {
    return /\/responses$/i.test(getUrlPath(proxyUrl))
        || !!String(proxyUrl || '').trim() && RESPONSES_IMAGE_TOOL_MODEL.test(String(model || '').trim());
}

export function getImageResponsesApiUrl(proxyUrl) {
    return editUrlPath(proxyUrl, path => `${path.replace(/\/+$/, '')
        .replace(/\/(?:images(?:\/generations)?|chat\/completions|responses)$/i, '')}/responses`);
}

export function getGptImageApiUrl(proxyUrl = '', model = '') {
    const endpoint = String(proxyUrl || '').trim();
    if (!endpoint) return 'https://api.openai.com/v1/images/generations';
    if (usesImageResponsesApi(endpoint, model)) return getImageResponsesApiUrl(endpoint);

    const normalizedPath = getUrlPath(endpoint);
    if (/\/images\/generations$/i.test(normalizedPath)) return endpoint;
    if (/\/chat\/completions$/i.test(normalizedPath)) return editUrlPath(endpoint, path => path.replace(/\/+$/, '').replace(/\/chat\/completions$/i, '/images/generations'));
    if (/\/images$/i.test(normalizedPath)) return editUrlPath(endpoint, path => `${path.replace(/\/+$/, '')}/generations`);
    if (/\/v1$/i.test(normalizedPath)) return editUrlPath(endpoint, path => `${path.replace(/\/+$/, '')}/images/generations`);
    return endpoint;
}

export function getOpenAICompatibleApiUrl(value, endpointMode = 'images_generations') {
    const endpoint = String(value || '').trim();
    if (!endpoint) return '';
    if (endpointMode === 'responses') return getImageResponsesApiUrl(endpoint);
    const path = getUrlPath(endpoint);
    if (endpointMode === 'chat_completions') {
        if (/\/chat\/completions$/i.test(path)) return endpoint;
        if (/\/images\/generations$/i.test(path)) return editUrlPath(endpoint, current => current.replace(/\/+$/, '').replace(/\/images\/generations$/i, '/chat/completions'));
        if (/\/images$/i.test(path)) return editUrlPath(endpoint, current => current.replace(/\/+$/, '').replace(/\/images$/i, '/chat/completions'));
        return editUrlPath(endpoint, current => `${current.replace(/\/+$/, '')}/chat/completions`);
    }
    if (/\/images\/generations$/i.test(path)) return endpoint;
    if (/\/chat\/completions$/i.test(path)) return editUrlPath(endpoint, current => current.replace(/\/+$/, '').replace(/\/chat\/completions$/i, '/images/generations'));
    if (/\/images$/i.test(path)) return editUrlPath(endpoint, current => `${current.replace(/\/+$/, '')}/generations`);
    if (/\/v1$/i.test(path)) return editUrlPath(endpoint, current => `${current.replace(/\/+$/, '')}/images/generations`);
    return endpoint;
}

export function extractProviderErrorMessage(data) {
    const candidates = [
        data?.error?.message,
        data?.error,
        data?.detail,
        data?.message,
        data?.choices?.[0]?.message?.content,
    ];
    for (const candidate of candidates) {
        if (typeof candidate !== 'string') continue;
        const message = candidate.trim();
        if (message) return message.slice(0, 1000);
    }
    return '';
}

export async function readProviderErrorResponse(response, maxBytes = 1024 * 1024) {
    const text = await readResponseText(response, maxBytes);
    let data = null;
    if (text) {
        try {
            data = JSON.parse(text);
        } catch {
            data = null;
        }
    }
    const message = extractProviderErrorMessage(data)
        || text.replace(/\s+/g, ' ').trim().slice(0, 1000)
        || response?.statusText
        || '';
    return { data, text, message };
}

export function getGptImageRouteRetryUrl(endpoint, responseData) {
    const message = extractProviderErrorMessage(responseData);
    if (!/proxy error\s*\(\s*http\s+404\s+not found\s*\)/i.test(message)
        || !/requested proxy endpoint does not exist/i.test(message)) {
        return '';
    }

    const value = String(endpoint || '').trim();
    if (!value) return '';
    const normalizedPath = getUrlPath(value);
    if (!normalizedPath || /\/(?:images\/generations|responses)$/i.test(normalizedPath)) return '';
    return editUrlPath(value, path => `${path.replace(/\/+$/, '')}/images/generations`);
}

function isGptImageRequestError(result) {
    if (!result || typeof result !== 'object') return false;
    const status = Number(result.status);
    return result.ok === false
        || (Number.isFinite(status) && status >= 400)
        || result.error != null;
}

function throwGptImageRequestError(result) {
    if (result.error instanceof Error) throw result.error;

    const status = Number(result.status);
    const detail = extractProviderErrorMessage(result.data)
        || (typeof result.error === 'string' ? result.error.trim().slice(0, 1000) : '');
    const error = Number.isFinite(status)
        ? providerError('GPT Image', status, detail || undefined)
        : new Error(detail ? `GPT Image request failed: ${detail}` : 'GPT Image request failed');
    if (Number.isFinite(status)) error.status = status;
    error.data = result.data;
    throw error;
}

export async function requestGptImageWithRouteRetry(endpoint, request, onRetry = () => {}) {
    const firstResult = await request(endpoint);
    if (firstResult?.image || firstResult?.source) return firstResult;
    if (!isGptImageRequestError(firstResult)) return firstResult;

    const retryUrl = Number(firstResult.status) === 404
        ? getGptImageRouteRetryUrl(endpoint, firstResult.data)
        : '';
    if (!retryUrl) throwGptImageRequestError(firstResult);

    onRetry(retryUrl);
    const retryResult = await request(retryUrl);
    if (retryResult?.image || retryResult?.source || !isGptImageRequestError(retryResult)) return retryResult;
    throwGptImageRequestError(retryResult);
}

export function getNanobananaApiUrl(proxyUrl = '', model = 'gemini-3-pro-image', apiKey = '') {
    const modelPath = encodeNanobananaModelPath(normalizeNanobananaModel(model));
    const trimmedProxy = String(proxyUrl || '').trim();
    if (!trimmedProxy) {
        return `https://generativelanguage.googleapis.com/v1beta/models/${modelPath}:generateContent`;
    }
    if (isOpenAIChatCompletionsEndpoint(trimmedProxy)) return trimmedProxy;
    if (getUrlPath(trimmedProxy).includes(':generateContent')) return removeUrlQueryParameter(trimmedProxy, 'key');
    const endpoint = editUrlPath(trimmedProxy, path => {
        // A shared proxy's OpenAI /v1 and Gemini /v1beta routes are siblings.
        const base = path.replace(/\/+$/, '').replace(/\/v1$/i, '');
        const versioned = /\/v1beta$/i.test(base) ? base : `${base}/v1beta`;
        return `${versioned}/models/${modelPath}:generateContent`;
    });
    // A key left in the proxy base's query string must not survive into the final endpoint.
    return removeUrlQueryParameter(endpoint, 'key');
}

export function getNanobananaAuthHeaders(endpointUrl, apiKey = '') {
    const key = String(apiKey || '');
    if (!key) return {};
    return isOpenAIChatCompletionsEndpoint(endpointUrl)
        ? { Authorization: `Bearer ${key}` }
        : { 'x-goog-api-key': key };
}

export function buildGptImagePayload({
    model,
    prompt,
    negative = '',
    size,
    quality = 'auto',
    outputFormat = 'png',
    background = 'auto',
    moderation = 'auto',
}) {
    const payload = {
        model,
        prompt: negative ? `${prompt}\n\nAvoid in the image: ${negative}` : prompt,
        size,
        n: 1,
    };
    if (quality !== 'auto') payload.quality = quality;
    if (outputFormat !== 'png') payload.output_format = outputFormat;
    const supportsBackground = /^gpt-image-(?:1(?:\.5)?|2)(?:$|-)/i.test(String(model || ''));
    if (supportsBackground && background !== 'auto' && !(background === 'transparent' && outputFormat === 'jpeg')) {
        payload.background = background;
    }
    if (moderation !== 'auto') payload.moderation = moderation;
    return payload;
}

/** Sunburst/Flare proxies expose the image model as a Responses tool, not the outer model. */
export function buildImageResponsesPayload({ references = [], instructions = '', ...options }) {
    const { model, prompt, n: _count, ...imageOptions } = buildGptImagePayload(options);
    const imageModel = String(model || '').trim();
    const modelParts = imageModel.match(RESPONSES_IMAGE_TOOL_MODEL);
    return {
        model: `${modelParts?.[1] || ''}gpt-5.5`,
        input: [{ role: 'user', content: [
            { type: 'input_text', text: prompt },
            ...references.map(image_url => ({ type: 'input_image', image_url, detail: 'high' })),
        ] }],
        tools: [{ type: 'image_generation', model: modelParts?.[2] || imageModel, ...imageOptions, action: references.length ? 'edit' : 'generate' }],
        tool_choice: { type: 'image_generation' },
        ...(instructions ? { instructions } : {}),
    };
}

export function extractResponsesImageSource(data, defaultMime = 'image/png') {
    if (data?.error || data?.status && data.status !== 'completed') return null;
    const image = data?.output?.find?.(item => item?.type === 'image_generation_call'
        && (!item.status || item.status === 'completed') && typeof item.result === 'string' && item.result);
    return image ? `data:${defaultMime};base64,${image.result}` : null;
}

export function buildNanobananaPayload({ endpointUrl, model, parts, generationConfig, safetySettings }) {
    if (!isOpenAIChatCompletionsEndpoint(endpointUrl)) {
        return {
            contents: [{ role: 'user', parts }],
            generationConfig,
            safetySettings,
        };
    }

    const content = [];
    for (const part of parts || []) {
        if (part?.inlineData?.data) {
            content.push({
                type: 'image_url',
                image_url: { url: `data:${part.inlineData.mimeType || 'image/png'};base64,${part.inlineData.data}` },
            });
        } else if (part?.text) {
            content.push({ type: 'text', text: part.text });
        }
    }

    const hasImage = content.some(part => part.type === 'image_url');
    const messageContent = hasImage
        ? content
        : content.filter(part => part.type === 'text').map(part => part.text).join('\n');
    const payload = {
        model,
        messages: [{ role: 'user', content: messageContent }],
        modalities: ['text', 'image'],
    };
    if (generationConfig?.imageConfig) {
        payload.image_config = {
            aspect_ratio: generationConfig.imageConfig.aspectRatio,
            ...(generationConfig.imageConfig.imageSize ? { image_size: generationConfig.imageConfig.imageSize } : {}),
        };
    }
    return payload;
}

function extractImageFromString(value, defaultMime) {
    const text = typeof value === 'string' ? value.trim() : '';
    if (!text) return null;
    if (/^data:image\/[^;]+;base64,[A-Za-z0-9+/=_\-\s]+$/i.test(text)) return text;
    if (/^https?:\/\/\S+$/i.test(text)) return text;

    const markdown = text.match(/!\[.*?\]\((https?:\/\/[^\s)]+|data:image\/[^;]+;base64,[^\s)]+)\)/i);
    if (markdown) return markdown[1];
    const dataUrl = text.match(/data:image\/[^;]+;base64,[A-Za-z0-9+/=_\-]+/i);
    if (dataUrl) return dataUrl[0];
    const imageUrl = text.match(/https?:\/\/[^\s)]+\.(?:png|jpe?g|webp|gif|avif)(?:\?[^\s)]*)?/i);
    if (imageUrl) return imageUrl[0];
    if (/^[A-Za-z0-9+/]{100,}={0,2}$/.test(text)) return `data:${defaultMime};base64,${text}`;
    return null;
}

function extractImageValue(candidate, defaultMime) {
    const MAX_NODES = 4096;
    const MAX_DEPTH = 64;
    // Array cursors keep unread siblings out of the work queue and the access budget.
    const stack = [{ values: [candidate], index: 0, depth: 0 }];
    let visited = 0;
    while (stack.length && visited < MAX_NODES) {
        const frame = stack.at(-1);
        if (frame.index >= frame.values.length) {
            stack.pop();
            continue;
        }
        const value = frame.values[frame.index++];
        const depth = frame.depth;
        visited += 1;
        if (!value) continue;
        if (Array.isArray(value)) {
            if (depth >= MAX_DEPTH) continue;
            stack.push({ values: value, index: 0, depth: depth + 1 });
            continue;
        }
        if (typeof value === 'string') {
            const source = extractImageFromString(value, defaultMime);
            if (source) return source;
            continue;
        }
        if (typeof value !== 'object') continue;
        if (typeof value.image_url === 'string') return value.image_url;
        if (value.image_url?.url) return value.image_url.url;
        if (value.url) return value.url;
        if (value.fileData?.fileUri) return value.fileData.fileUri;
        if (value.file_data?.file_uri) return value.file_data.file_uri;
        if (value.b64_json) return `data:${defaultMime};base64,${value.b64_json}`;
        if (value.base64) return `data:${defaultMime};base64,${value.base64}`;
        if (value.source?.data) return `data:${value.source.media_type || defaultMime};base64,${value.source.data}`;
        if (value.inline_data?.data) return `data:${value.inline_data.mime_type || defaultMime};base64,${value.inline_data.data}`;
        if (value.inlineData?.data) return `data:${value.inlineData.mimeType || defaultMime};base64,${value.inlineData.data}`;
        if (depth >= MAX_DEPTH) continue;
        stack.push({ values: [value.content, value.text, value.image], index: 0, depth: depth + 1 });
    }
    return null;
}

export function extractProviderImageSource(data, { defaultMime = 'image/png', includeGeminiCandidates = true } = {}) {
    if (data?.object === 'response' || data?.output?.some?.(item => item?.type === 'image_generation_call')) {
        return extractResponsesImageSource(data, defaultMime);
    }
    const directCandidates = [
        data?.data,
        data?.output,
        data?.images,
        data?.artifacts,
        { url: data?.url },
        { image_url: data?.image_url },
        { url: data?.imageUrl },
        { b64_json: data?.b64_json || data?.image_base64 || data?.imageBase64 },
        { base64: data?.base64 },
        data?.image,
    ];
    for (const candidate of directCandidates) {
        const source = extractImageValue(candidate, defaultMime);
        if (source) return source;
    }

    const message = data?.choices?.[0]?.message;
    for (const collection of [message?.images, message?.content, message?.parts]) {
        if (Array.isArray(collection)) {
            for (const candidate of collection) {
                const source = extractImageValue(candidate, defaultMime);
                if (source) return source;
            }
        } else {
            const source = extractImageValue(collection, defaultMime);
            if (source) return source;
        }
    }

    if (includeGeminiCandidates) {
        const candidates = Array.isArray(data?.candidates) ? data.candidates : [];
        for (const candidate of candidates) {
            const parts = Array.isArray(candidate?.content?.parts) ? candidate.content.parts : [];
            for (const part of parts) {
                const source = extractImageValue(part, defaultMime);
                if (source) return source;
            }
            const source = extractImageValue(candidate, defaultMime);
            if (source) return source;
        }
    }
    return null;
}

export async function imageResponseToDataUrl(response) {
    const contentType = String(response?.headers?.get?.('content-type') || '').toLowerCase();
    const mime = contentType.split(';', 1)[0].trim();
    if (!mime.startsWith('image/') && mime !== 'application/octet-stream') {
        throw new Error(formatLocaleSlots(uiText('Provider returned ${0} instead of an image'), contentType || 'an unknown content type'));
    }
    return imageBytesToDataUrl(await readResponseArrayBuffer(response, MAX_IMAGE_BYTES));
}

function getCredentialHeaders(headers) {
    const credentials = {};
    const entries = typeof headers?.entries === 'function' ? headers.entries() : Object.entries(headers || {});
    for (const [name, value] of entries) {
        const normalizedName = String(name).toLowerCase();
        if (normalizedName === 'authorization') credentials.Authorization = value;
        if (normalizedName === 'x-goog-api-key') credentials['x-goog-api-key'] = value;
    }
    return credentials;
}

export function describeProviderImageSource(source, baseUrl = globalThis.location?.href || 'http://localhost/') {
    const value = String(source || '').trim();
    if (value.startsWith('data:')) return 'inline image data';
    try {
        const parsed = new URL(value, baseUrl);
        return `${parsed.origin}${parsed.pathname}`;
    } catch {
        return 'provider image URL';
    }
}

export async function materializeProviderImageSource(source, {
    requestUrl,
    responseUrl = '',
    headers = {},
    signal,
    fetchImpl = globalThis.fetch,
    allowBrowserFallback = true,
    forceFetch = false,
    allowedHostSuffixes = [],
    credentialHostSuffixes = [],
    credentialOrigins = [],
    materializeBytes = imageBytesToDataUrl,
} = {}) {
    if (typeof source !== 'string' || !source.trim()) throw new Error('Provider returned an empty or invalid image source');
    if (source.trim().startsWith('data:')) return validateInlineImage(source.trim(), materializeBytes);

    const environmentBaseUrl = globalThis.location?.href || responseUrl || 'http://localhost/';
    let request;
    let result;
    try {
        request = new URL(requestUrl, environmentBaseUrl);
        result = new URL(source, responseUrl || request.href);
    } catch {
        throw new Error('Provider returned an invalid image URL');
    }

    const hostMatches = (suffixes) => suffixes.some(suffix => {
        const host = result.hostname.toLowerCase().replace(/\.$/, '');
        const normalizedSuffix = String(suffix || '').toLowerCase().replace(/^\./, '').replace(/\.$/, '');
        return normalizedSuffix && (host === normalizedSuffix || host.endsWith(`.${normalizedSuffix}`));
    });
    const isTrustedOrigin = result.origin === request.origin;
    const isAllowedOutputHost = isTrustedOrigin || hostMatches(allowedHostSuffixes);
    const normalized = normalizeImageSource(result.href, {
        allowHttp: isTrustedOrigin,
        allowRelative: false,
        blockPrivateHosts: !isTrustedOrigin,
    });
    if (!normalized) throw new Error('Provider returned an unsafe or unsupported image URL');
    if (forceFetch && !isAllowedOutputHost) throw new Error('Provider returned an image URL from an untrusted host');
    if (!forceFetch && !isTrustedOrigin) return normalized;
    const allowedCredentialOrigins = new Set(credentialOrigins.map(origin => {
        try { return new URL(origin).origin; } catch { return ""; }
    }).filter(Boolean));
    const credentialHeaders = isTrustedOrigin || allowedCredentialOrigins.has(result.origin) || hostMatches(credentialHostSuffixes)
        ? getCredentialHeaders(headers)
        : {};
    if (!forceFetch && !Object.keys(credentialHeaders).length) return normalized;
    if (typeof fetchImpl !== 'function') throw new Error('Image fetch is unavailable');

    let response;
    try {
        response = await fetchImpl(normalized, {
            method: 'GET',
            headers: credentialHeaders,
            redirect: 'error',
            signal,
        });
    } catch (error) {
        // Forced retrieval must never degrade into letting <img> follow redirects or contact
        // hosts the bounded fetch was supposed to enforce; browser fallback applies only to
        // optional fetches.
        if (error instanceof TypeError && !signal?.aborted && allowBrowserFallback && !forceFetch) return normalized;
        const sourceDescription = describeProviderImageSource(normalized);
        const detail = String(error?.message || 'request failed').split(normalized).join(sourceDescription);
        throw new Error(formatLocaleSlots(uiText('Could not retrieve generated image from ${0}: ${1}'), sourceDescription, detail));
    }
    if (!response.ok) {
        try { await response.body?.cancel?.(); } catch { /* best-effort disposal */ }
        throw new Error(formatLocaleSlots(uiText('Generated image URL returned HTTP ${0}'), response.status));
    }

    const contentType = String(response.headers?.get?.('content-type') || '').toLowerCase();
    const mime = contentType.split(';', 1)[0].trim();
    if (mime && !mime.startsWith('image/') && mime !== 'application/octet-stream') {
        const detail = await readResponseText(response, 64 * 1024).catch(() => '');
        try { await response.body?.cancel?.(); } catch { /* best-effort disposal */ }
        const preview = detail.replace(/\s+/g, ' ').trim().slice(0, 200);
        throw new Error(`Generated image URL returned ${contentType}${preview ? `: ${preview}` : ''}`);
    }
    const buffer = await readResponseArrayBuffer(response, MAX_IMAGE_BYTES);
    return materializeBytes(buffer);
}

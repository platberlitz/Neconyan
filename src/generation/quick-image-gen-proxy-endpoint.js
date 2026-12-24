import { Buffer } from 'node:buffer';

import { getOpenAICompatibleApiUrl, isOpenAIChatCompletionsEndpoint, usesImageResponsesApi } from '../../public/scripts/extensions/quick-image-gen/lib/provider-adapters.js';
import { assertSafeConfigurableEndpoint } from '../../public/scripts/extensions/quick-image-gen/lib/network-runtime.js';
import { MAX_PROVIDER_RESPONSE_BYTES, normalizeImageSource } from '../../public/scripts/extensions/quick-image-gen/lib/security.js';
import { uiText } from '../../public/scripts/ui-text.js';

// Proxy endpoint rules without the request machinery, so capability checks
// (such as image editing support) can load before any configured server state.
const fail = (message, code = 'QIG_PROXY_ERROR') => Object.assign(new Error(message), { status: 409, code });
const oneOf = (value, options, fallback) => options.includes(value) ? value : fallback;

function endpointMode(settings) {
    if (usesImageResponsesApi(settings.proxyUrl, settings.proxyModel)) return 'responses';
    if (settings.proxyChatImageMode && !settings.proxyChatImageAllowImagesEndpoint) return 'chat_completions';
    const configured = oneOf(settings.proxyEndpointMode, ['auto', 'chat_completions', 'images_generations'], 'auto');
    return configured === 'auto'
        ? isOpenAIChatCompletionsEndpoint(settings.proxyUrl) ? 'chat_completions' : 'images_generations' : configured;
}

/** A proxy URL with a query token stays in memory; no full request URL is saved in an artifact. */
export function proxyImageEndpoint(settings) {
    const source = String(settings.proxyUrl || '').trim();
    if (!source) throw fail(uiText('The Quick Image Gen proxy URL is missing.'), 'QIG_MISSING_URL');
    try {
        if (!/^https?:$/.test(new URL(source).protocol)) throw new Error('Invalid protocol');
    } catch { throw fail('The image proxy needs an explicit HTTP or HTTPS URL.', 'QIG_MISSING_URL'); }
    if (settings.proxyComfyMode) {
        const base = assertSafeConfigurableEndpoint(source, 'Image proxy URL').replace(/\/$/, '');
        const parsed = new URL(base);
        if (parsed.search || parsed.hash) throw fail('The configured Comfy proxy URL must not contain a query or fragment.');
        const workflow = String(settings.proxyComfyWorkflow || '').trim();
        if (workflow) {
            if (Buffer.byteLength(workflow) > 1024 * 1024) throw fail('The configured proxy workflow is too large.');
            try { JSON.parse(workflow); } catch { throw fail('The configured proxy workflow is not JSON.'); }
        }
        return { base, mode: 'comfy', workflow };
    }
    const mode = endpointMode(settings);
    const url = getOpenAICompatibleApiUrl(source, mode);
    if (!url) throw fail('The Quick Image Gen proxy URL is invalid.', 'QIG_MISSING_URL');
    assertSafeConfigurableEndpoint(url, 'Image proxy URL');
    const payloadMode = oneOf(settings.proxyPayloadMode, ['extended', 'openai_strict'], 'extended');
    const refMode = oneOf(settings.proxyRefImageMode, ['auto', 'url_only', 'inline_or_url'], 'auto');
    const sse = oneOf(settings.proxySse, ['auto', 'on', 'off'], 'auto');
    if (settings.proxyChatImageMode && settings.proxyChatImageIncludePersonality && typeof settings.__qigProxyContext !== 'string') {
        throw fail('Chat Image personality needs a saved character and persona context before provider dispatch.', 'QIG_CONTEXT_MISSING');
    }
    return { url, mode, payloadMode, refMode, sse: mode === 'images_generations'
        && (sse === 'on' || sse === 'auto' && payloadMode !== 'openai_strict') };
}

export function proxyRefSources(settings) {
    if (!Array.isArray(settings.proxyRefImages ?? []) || !Array.isArray(settings.__qigProxyReferences ?? [])) {
        throw fail('The configured proxy references are invalid.', 'QIG_INVALID_REFERENCE');
    }
    const sources = [...(settings.proxyRefImages ?? []), ...(settings.__qigProxyReferences ?? [])];
    if (!Array.isArray(sources) || sources.length > 15
        || sources.some(value => typeof value !== 'string' || !value.trim()
            || Buffer.byteLength(value) > MAX_PROVIDER_RESPONSE_BYTES)) {
        throw fail('The configured proxy references are invalid or too large.', 'QIG_INVALID_REFERENCE');
    }
    return [...new Set(sources.map(value => value.trim()))];
}

export function assertProxyImageConfigured(settings, prompt, negative, seed) {
    const request = proxyImageEndpoint(settings);
    if (!Number.isSafeInteger(seed) || seed < 0) throw fail('The saved proxy image seed is invalid.');
    if (request.mode !== 'comfy') {
        const refs = proxyRefSources(settings);
        if (request.mode === 'images_generations' && request.payloadMode === 'openai_strict' && refs.length) {
            throw fail(uiText('OpenAI-strict proxy images do not accept reference images.'), 'QIG_INVALID_REFERENCE');
        }
        if (request.refMode === 'url_only' && refs.some(value =>
            !normalizeImageSource(value, { allowHttp: false, allowRelative: false, blockPrivateHosts: true })?.startsWith('https://'))) {
            throw fail('URL-only proxy references must be public HTTPS images without credentials.', 'QIG_INVALID_REFERENCE');
        }
    }
    void prompt;
    void negative;
    return request;
}

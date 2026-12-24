import { normalizeCustomBackendConfig } from '../../public/scripts/extensions/quick-image-gen/lib/custom-backend.js';
import { assertProxyImageConfigured } from './quick-image-gen-proxy-endpoint.js';
import { formatLocaleSlots } from '../../public/scripts/localization-format.js';
import { uiText } from '../../public/scripts/ui-text.js';

// Quick Image Gen configuration rules with no server state behind them, so any
// caller (the executor, Boxes & Kitties art before the executor loads) asks the
// same question and gets the same answer.

/** Providers the executor sends directly; `quick-image-gen.js` keeps one generator for each. */
export const DIRECT_IMAGE_PROVIDERS = Object.freeze([
    'novelai', 'gptimage', 'routeway', 'navy', 'together', 'zai', 'fal', 'arliai', 'stability',
    'pollinations', 'chutes', 'nanogpt', 'nanobanana', 'local', 'custom', 'proxy',
]);

/** Providers whose paid submission is saved before read-only polling. */
export const QUEUED_IMAGE_PROVIDERS = Object.freeze(['replicate', 'civitai', 'pixai', 'kie']);

const trustedErrors = new WeakSet();

/** An error whose message is safe to show as it is. */
export function quickImageGenFailure(message, { status = 502, code = 'QIG_PROVIDER_ERROR', recoverable = true } = {}) {
    const error = Object.assign(new Error(message), { status, code, recoverable });
    trustedErrors.add(error);
    return error;
}

export const isTrustedQuickImageGenError = error => trustedErrors.has(error);
const fail = quickImageGenFailure;

export function requireQuickImageGenKey(value, label) {
    const key = String(value || '').trim();
    if (!key) throw fail(formatLocaleSlots(uiText('${0} is not configured in Quick Image Gen.'), label), { code: 'QIG_MISSING_KEY' });
    return key;
}
const requireKey = requireQuickImageGenKey;

export function resolveQuickImageGenSeed(seed) {
    const value = seed == null || seed === '' ? -1 : Number(seed);
    if (Number.isFinite(value) && value >= 0) return Math.min(Math.floor(value), 0xffffffff);
    return Math.floor(Math.random() * 0x7fffffff);
}

export function customConfig(settings) {
    return {
        mode: settings.customApiMode, url: settings.customApiUrl,
        method: settings.customApiMethod, requestType: settings.customApiRequestType,
        authType: settings.customApiAuthType, authName: settings.customApiAuthName, apiKey: settings.customApiKey,
        requestTemplate: settings.customApiRequestTemplate, responsePath: settings.customApiResponsePath,
        responseType: settings.customApiResponseType, timeoutMs: Number(settings.customApiTimeout) * 1000,
        jobIdPath: settings.customApiJobIdPath, pollUrl: settings.customApiPollUrl,
        pollMethod: settings.customApiPollMethod, statusPath: settings.customApiStatusPath,
        successValues: settings.customApiSuccessValues, failureValues: settings.customApiFailureValues,
        pollIntervalMs: settings.customApiPollInterval,
    };
}

const comfyInvalid = (message, code = 'QIG_COMFY_INVALID') => Object.assign(new Error(message), { status: 409, code });

export function comfyImageBaseUrl(settings) {
    const value = String(settings.localUrl || '').trim().replace(/\/+$/, '');
    let parsed;
    try { parsed = new URL(value); } catch { throw comfyInvalid(uiText('A saved ComfyUI address is required.')); }
    if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password || parsed.hash || parsed.search) {
        throw comfyInvalid('The saved ComfyUI address is invalid.');
    }
    return parsed.href.replace(/\/+$/, '');
}

// The same error shape as roleplayError in roleplay-store.js.
const a1111Invalid = (message, code = 'QIG_INVALID_A1111') => Object.assign(new Error(message), { code, status: 409 });

export function a1111BaseUrl(settings) {
    let url;
    try { url = new URL(settings.localUrl); } catch { throw a1111Invalid('The saved A1111 URL is invalid.'); }
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
        throw a1111Invalid('The saved A1111 URL must be an explicit HTTP address without credentials or a query.');
    }
    return url.href.replace(/\/+$/, '');
}

/** Reject a configuration known to be unable to send a request before recording provider uncertainty. */
export function assertQuickImageGenConfigured(settings) {
    const provider = String(settings?.provider || '').trim();
    if (!DIRECT_IMAGE_PROVIDERS.includes(provider) && !QUEUED_IMAGE_PROVIDERS.includes(provider)) {
        throw fail(provider
            ? formatLocaleSlots(uiText('Quick Image Gen provider \'${0}\' has no server-side implementation yet.'), provider)
            : uiText('No Quick Image Gen provider is configured for this account.'),
        { status: 409, code: 'QIG_PROVIDER_UNSUPPORTED' });
    }
    switch (provider) {
        case 'gptimage': requireKey(settings.gptImageProxyKey || settings.gptImageKey, 'GPT Image API key'); break;
        case 'routeway': requireKey(settings.routewayKey, 'Routeway API key'); break;
        case 'navy': requireKey(settings.navyKey, 'Navy.ai API key'); break;
        case 'together': requireKey(settings.togetherKey, 'Together AI API key'); break;
        case 'zai': requireKey(settings.zaiKey, 'Z.AI API key'); break;
        case 'fal': requireKey(settings.falKey, 'Fal.ai API key'); break;
        case 'arliai': requireKey(settings.arliKey, 'ArliAI API key'); break;
        case 'stability': requireKey(settings.stabilityKey, 'Stability AI API key'); break;
        case 'chutes': requireKey(settings.chutesKey, 'Chutes API key'); break;
        case 'nanogpt': requireKey(settings.nanogptKey, 'NanoGPT API key'); break;
        case 'nanobanana': requireKey(settings.nanobananaProxyKey || settings.nanobananaKey, 'Nanobanana API key'); break;
        case 'novelai': requireKey(settings.naiProxyKey || settings.naiKey, 'NovelAI API key'); break;
        case 'replicate': requireKey(settings.replicateKey, 'Replicate API key'); break;
        case 'civitai': requireKey(settings.civitaiKey, 'CivitAI API key'); break;
        case 'pixai': requireKey(settings.pixaiKey, 'PixAI API key'); break;
        case 'kie': requireKey(settings.kieKey, 'Kie.ai API key'); break;
        case 'local':
            if (settings.localType === 'comfyui') comfyImageBaseUrl(settings);
            else a1111BaseUrl(settings);
            break;
        case 'custom': normalizeCustomBackendConfig(customConfig(settings)); break;
        case 'proxy': assertProxyImageConfigured(settings, '', '', resolveQuickImageGenSeed(settings.proxySeed)); break;
        default: break;
    }
    return provider;
}

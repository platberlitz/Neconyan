import { randomBytes } from 'node:crypto';

import { parseHttpBaseUrl } from '../../endpoints/provider-url-validation.js';
import { safeFetchFollowRedirects } from '../../safe-http.js';
import { sanitiseFailureText } from '../llm-dispatch.js';
import { parseTestBaseUrl } from '../assets/archive-stream.js';
import { AUDIO_FORMATS, MiB, sniffAudio } from './validate.js';

// AI audio services. Each adapter turns a short description into audio bytes,
// either at once or through a remote job the server polls. Keys come from the
// account's server-side secrets and never leave this module.
export const PROVIDER_MAX_BYTES = 24 * MiB;
export const PROVIDER_TIMEOUT_MS = 120_000;
export const DESCRIPTION_MAX = 600;
export const CUSTOM_NOTICE = 'This is not an official Suno or Udio connection. You are responsible for the service you point this at and for the licence of anything it makes.';

// Secret names match SECRET_KEYS in src/endpoints/secrets.js.
const SECRET = Object.freeze({ elevenlabs: 'api_key_elevenlabs', stability: 'api_key_stability', custom: 'api_key_bk_audio_custom' });
const hooks = { baseUrls: {}, allowPrivate: false, timeoutMs: 0 };

export class AudioProviderError extends Error {
    constructor(code, message, status = 502) {
        super(message);
        this.name = 'AudioProviderError';
        this.code = code;
        this.status = status;
    }
}

// Browser tests point the named services at a local stand-in; only http://127.0.0.1 or localhost is accepted.
function testBase() {
    return parseTestBaseUrl(process.env.NECONYAN_BK_AUDIO_AI_TEST_BASE_URL)?.origin || '';
}

function baseUrl(name, fallback) {
    return hooks.baseUrls[name] || testBase() || fallback;
}

/** Pulls the readable part out of a JSON error body, if there is one. */
function errorText(text) {
    try {
        const value = JSON.parse(text);
        const found = [value?.detail?.message, value?.detail, value?.message, value?.error?.message, value?.error, value?.errors?.[0]?.message, value?.errors?.[0]]
            .find(item => typeof item === 'string' && item.trim());
        if (found) return found;
    } catch {
        // Not JSON; use the text as it is.
    }
    return text;
}

function scrub(text, key) {
    let out = sanitiseFailureText(errorText(String(text || '')), 160);
    if (key && key.length >= 4) out = out.split(key).join('[hidden]');
    return out.replace(/(authorization|xi-api-key|bearer)\s*[:=]?\s*\S+/gi, '$1 [hidden]');
}

async function readBody(response) {
    const buffer = await response.buffer();
    return Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
}

function errorFromStatus(label, status, detail) {
    if (status === 401 || status === 403) {
        return new AudioProviderError('provider_key', `${label} did not accept the key. Check it in the Audio tab.`, 502);
    }
    if (status === 402 || status === 429) {
        return new AudioProviderError('provider_busy', `${label} is busy or your plan is out of credit. Try again later.`, 502);
    }
    const tail = detail ? `: ${detail}` : '.';
    if (status >= 500) return new AudioProviderError('provider_failed', `${label} had a problem${tail}`, 502);
    return new AudioProviderError('provider_refused', `${label} turned this request down${tail}`, 502);
}

/** One outbound call with byte, time and redirect caps. Returns { status, type, body }. */
async function send(label, url, { method = 'POST', headers = {}, body, signal, key = '', allowPrivate = false }) {
    let response;
    try {
        response = await safeFetchFollowRedirects(url, {
            method,
            headers,
            body,
            signal,
            maxRedirects: 2,
            maxBytes: PROVIDER_MAX_BYTES,
            timeoutMs: hooks.timeoutMs || PROVIDER_TIMEOUT_MS,
            allowPrivate: allowPrivate || hooks.allowPrivate || Boolean(testBase() && url.startsWith(`${testBase()}/`)),
        });
    } catch (error) {
        throw transportError(label, error, signal);
    }
    let bytes;
    try {
        bytes = await readBody(response);
    } catch (error) {
        throw transportError(label, error, signal);
    }
    const type = String(response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (response.status >= 400) {
        const detail = type.includes('json') || type.startsWith('text/') ? scrub(bytes.toString('utf8'), key) : '';
        throw errorFromStatus(label, response.status, detail);
    }
    return { status: response.status, type, body: bytes };
}

function transportError(label, error, signal) {
    if (signal?.aborted) return new AudioProviderError('cancelled', 'Stopped.', 499);
    if (error?.code === 'SAFE_HTTP_TOO_LARGE' || error?.type === 'max-size') {
        return new AudioProviderError('provider_too_large', `${label} sent a file larger than 24 MB.`, 502);
    }
    if (error?.code === 'SAFE_HTTP_TOO_MANY_REDIRECTS') {
        return new AudioProviderError('provider_redirects', `${label} redirected too many times.`, 502);
    }
    const blocked = ['SAFE_HTTP_PRIVATE_HOST', 'SAFE_HTTP_PRIVATE_IP', 'SAFE_HTTP_IP_LITERAL_FORBIDDEN', 'SAFE_HTTP_INVALID_PORT', 'SAFE_HTTP_HOST_NOT_WHITELISTED', 'SAFE_HTTP_CREDENTIALS_FORBIDDEN'];
    if (blocked.includes(error?.code)) {
        return new AudioProviderError('provider_blocked', `${label} points at an address this server does not allow.`, 400);
    }
    return new AudioProviderError('provider_unreachable', `${label} did not answer.`, 504);
}

function audioResult(label, bytes) {
    const format = sniffAudio(bytes);
    if (!format) throw new AudioProviderError('provider_not_audio', `${label} sent something that is not audio.`, 502);
    return { done: true, audio: bytes, mime: AUDIO_FORMATS[format].mime };
}

function json(label, bytes) {
    try {
        const value = JSON.parse(bytes.toString('utf8'));
        if (value && typeof value === 'object') return value;
    } catch {
        // fall through
    }
    throw new AudioProviderError('provider_bad_reply', `${label} sent a reply this app cannot read.`, 502);
}

function clampSeconds(adapter, seconds) {
    const value = Number(seconds);
    const { minSeconds, maxSeconds } = adapter.limits;
    if (!Number.isFinite(value)) return Math.min(maxSeconds, Math.max(minSeconds, 30));
    return Math.min(maxSeconds, Math.max(minSeconds, value));
}

const elevenSfx = {
    id: 'elevenlabs-sfx',
    label: 'ElevenLabs Sound Effects',
    kinds: ['sfx'],
    secretKey: SECRET.elevenlabs,
    limits: { minSeconds: 0.5, maxSeconds: 22, promptMax: 450 },
    async start({ prompt, seconds, loop, signal, key }) {
        const url = `${baseUrl('elevenlabs', 'https://api.elevenlabs.io')}/v1/sound-generation?output_format=mp3_44100_128`;
        const result = await send(this.label, url, {
            headers: { 'xi-api-key': key, 'Content-Type': 'application/json', Accept: 'audio/mpeg' },
            body: JSON.stringify({ text: prompt, duration_seconds: clampSeconds(this, seconds), loop: loop === true }),
            signal,
            key,
        });
        return audioResult(this.label, result.body);
    },
};

const elevenMusic = {
    id: 'elevenlabs-music',
    label: 'ElevenLabs Music',
    kinds: ['music'],
    secretKey: SECRET.elevenlabs,
    limits: { minSeconds: 10, maxSeconds: 180, promptMax: DESCRIPTION_MAX },
    async start({ prompt, seconds, signal, key }) {
        const url = `${baseUrl('elevenlabs', 'https://api.elevenlabs.io')}/v1/music?output_format=mp3_44100_128`;
        const result = await send(this.label, url, {
            headers: { 'xi-api-key': key, 'Content-Type': 'application/json', Accept: 'audio/mpeg' },
            body: JSON.stringify({ prompt, music_length_ms: Math.round(clampSeconds(this, seconds) * 1000) }),
            signal,
            key,
        });
        return audioResult(this.label, result.body);
    },
};

function multipart(fields) {
    const boundary = `----bk-audio-${randomBytes(12).toString('hex')}`;
    const parts = Object.entries(fields).map(([name, value]) =>
        `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`);
    return { boundary, body: Buffer.from(`${parts.join('')}--${boundary}--\r\n`, 'utf8') };
}

const stableAudio = {
    id: 'stable-audio',
    label: 'Stable Audio',
    kinds: ['music', 'sfx'],
    secretKey: SECRET.stability,
    limits: { minSeconds: 1, maxSeconds: 180, promptMax: DESCRIPTION_MAX },
    async start({ prompt, seconds, signal, key }) {
        const url = `${baseUrl('stability', 'https://api.stability.ai')}/v2beta/audio/stable-audio-2/text-to-audio`;
        const form = multipart({ prompt, duration: String(Math.round(clampSeconds(this, seconds))), output_format: 'mp3' });
        const result = await send(this.label, url, {
            headers: {
                Authorization: `Bearer ${key}`,
                Accept: 'audio/*',
                'Content-Type': `multipart/form-data; boundary=${form.boundary}`,
            },
            body: form.body,
            signal,
            key,
        });
        return audioResult(this.label, result.body);
    },
};

function customResult(label, result, key) {
    if (result.type.startsWith('audio/') || result.type === 'application/octet-stream' || sniffAudio(result.body)) {
        return audioResult(label, result.body);
    }
    const value = json(label, result.body);
    if (typeof value.audio === 'string') {
        return audioResult(label, Buffer.from(value.audio, 'base64'));
    }
    const status = String(value.status || '').toLowerCase();
    if (['failed', 'error', 'cancelled', 'canceled'].includes(status)) {
        const reason = typeof value.error === 'string' ? scrub(value.error, key) : '';
        return { done: false, failed: true, reason: reason ? `${label} could not make it: ${reason}` : `${label} could not make it.` };
    }
    const remoteId = typeof value.id === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value.id) ? value.id : '';
    const progress = Number.isFinite(value.progress) ? Math.max(0, Math.min(1, value.progress)) : undefined;
    return { done: false, remoteId, progress };
}

const customHttp = {
    id: 'generic-http',
    label: 'Your audio service',
    kinds: ['music', 'sfx'],
    secretKey: SECRET.custom,
    limits: { minSeconds: 1, maxSeconds: 240, promptMax: DESCRIPTION_MAX },
    needsUrl: true,
    notice: CUSTOM_NOTICE,
    async start({ kind, prompt, seconds, loop, signal, key, options = {} }) {
        const url = checkCustomUrl(options.url);
        const headers = { 'Content-Type': 'application/json', Accept: 'audio/*, application/json' };
        if (key) headers.Authorization = `Bearer ${key}`;
        const result = await send(this.label, url, {
            headers,
            body: JSON.stringify({ kind, prompt, seconds: clampSeconds(this, seconds), loop: loop === true }),
            signal,
            key,
            allowPrivate: options.allowPrivate === true,
        });
        const out = customResult(this.label, result, key);
        if (!out.done && !out.failed && !out.remoteId) {
            throw new AudioProviderError('provider_bad_reply', `${this.label} sent a reply this app cannot read.`, 502);
        }
        return out;
    },
    async poll({ remoteId, signal, key, options = {} }) {
        const base = checkCustomUrl(options.url);
        const headers = { Accept: 'audio/*, application/json' };
        if (key) headers.Authorization = `Bearer ${key}`;
        const result = await send(this.label, `${base.replace(/\/+$/, '')}/${encodeURIComponent(remoteId)}`, {
            method: 'GET',
            headers,
            signal,
            key,
            allowPrivate: options.allowPrivate === true,
        });
        return customResult(this.label, result, key);
    },
};

export function checkCustomUrl(value) {
    if (typeof value !== 'string' || !value.trim()) {
        throw new AudioProviderError('provider_no_url', 'Add the address of your audio service first.', 400);
    }
    let parsed;
    try {
        parsed = parseHttpBaseUrl(value.trim(), 'Audio service address');
    } catch {
        throw new AudioProviderError('provider_bad_url', 'That address is not a plain http or https link.', 400);
    }
    return String(parsed instanceof URL ? parsed.href : parsed);
}

export const AUDIO_PROVIDERS = Object.freeze([elevenSfx, elevenMusic, stableAudio, customHttp]);
const BY_ID = new Map(AUDIO_PROVIDERS.map(adapter => [adapter.id, adapter]));

export function audioProvider(id) {
    return BY_ID.get(id) ?? null;
}

// Shared with the voice service adapters in ./voice.js.
export { send, scrub, baseUrl, json, audioResult };

/** Test-only: point adapters at local mock servers. */
export function setAudioProviderTestHooks(next = {}) {
    hooks.baseUrls = { ...(next.baseUrls ?? {}) };
    hooks.allowPrivate = next.allowPrivate === true;
    hooks.timeoutMs = Number(next.timeoutMs) || 0;
}

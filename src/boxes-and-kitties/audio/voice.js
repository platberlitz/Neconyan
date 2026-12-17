import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { readJson, writeJsonAtomic } from '../store/files.js';
import { StoreError, campaignVoicesPath, voicesPath } from '../store/paths.js';
import { withFamilyLock } from '../store/saves.js';
import { AudioProviderError, audioResult, baseUrl, checkCustomUrl, json, send } from './providers.js';
import { AUDIO_FORMATS, sniffAudio } from './validate.js';
import { readVoiceCache, voiceCacheDir, voiceCacheKey, writeVoiceCache } from './voice-cache.js';

// Per-speaker voices: account and campaign voices.json, the server voice
// services and the speak route. Keys stay in secrets.json and never leave here.
export const VOICE_SCHEMA = 'bk-voices/1';
export const VOICE_TEXT_MAX = 600;
export const VOICE_MODES = Object.freeze(['', 'off', 'tap', 'auto']);
export const VOICE_PROVIDER_IDS = Object.freeze(['elevenlabs', 'openai', 'custom', 'system', 'kokoro']);
const SERVER_IDS = ['elevenlabs', 'openai', 'custom'];
const ENTRY_MAX = 400;
const DEFAULTS = JSON.parse(fs.readFileSync(fileURLToPath(new URL('./voice-defaults.json', import.meta.url)), 'utf8'));
export const VOICE_SAMPLE = DEFAULTS.sample;
const LIMITS = { inflight: 4, calls: 240, windowMs: 10 * 60_000 };
const inflight = new Map();
const calls = new Map();

const ELEVEN_POOL = [
    ['21m00Tcm4TlvDq8ikWAM', 'Rachel'], ['pNInz6obpgDQGcFmaJgB', 'Adam'], ['EXAVITQu4vr4xnSDxMaL', 'Bella'],
    ['ErXwobaYiN019PkySvjV', 'Antoni'], ['TxGEqnHWrfWFTfGW9XL0', 'Josh'], ['VR6AewLTigWG4xSOukaG', 'Arnold'],
    ['AZnzlk1XvdvUeBnXmlld', 'Domi'], ['MF3mGyEYCl7XYWbV9V6O', 'Elli'], ['yoZ06aMxZJJ28mfd3POQ', 'Sam'],
].map(([id, name]) => ({ id, name }));
const OPENAI_POOL = ['alloy', 'ash', 'ballad', 'coral', 'echo', 'fable', 'nova', 'onyx', 'sage', 'shimmer', 'verse']
    .map(id => ({ id, name: id[0].toUpperCase() + id.slice(1) }));

function speechBody(model, voice, input) {
    return JSON.stringify({ model, voice, input, response_format: 'mp3' });
}

const ADAPTERS = {
    elevenlabs: {
        label: 'ElevenLabs',
        secretKey: 'api_key_elevenlabs',
        pool: () => ELEVEN_POOL,
        async list({ key, signal }) {
            if (!key) return ELEVEN_POOL;
            const result = await send(this.label, `${baseUrl('elevenlabs', 'https://api.elevenlabs.io')}/v1/voices`, {
                method: 'GET', headers: { 'xi-api-key': key, Accept: 'application/json' }, signal, key,
            });
            const voices = json(this.label, result.body).voices;
            if (!Array.isArray(voices)) return ELEVEN_POOL;
            return voices.filter(item => typeof item?.voice_id === 'string').slice(0, 200)
                .map(item => ({ id: item.voice_id.slice(0, 160), name: String(item.name || item.voice_id).slice(0, 80) }));
        },
        async speak({ text, voiceId, key, signal }) {
            const url = `${baseUrl('elevenlabs', 'https://api.elevenlabs.io')}/v1/text-to-speech/${encodeURIComponent(voiceId)}?output_format=mp3_44100_128`;
            const result = await send(this.label, url, {
                headers: { 'xi-api-key': key, 'Content-Type': 'application/json', Accept: 'audio/mpeg' },
                body: JSON.stringify({ text, model_id: 'eleven_multilingual_v2' }),
                signal,
                key,
            });
            return audioResult(this.label, result.body);
        },
    },
    openai: {
        label: 'OpenAI',
        secretKey: 'api_key_openai',
        model: 'gpt-4o-mini-tts',
        pool: () => OPENAI_POOL,
        async list() {
            return OPENAI_POOL;
        },
        async speak({ text, voiceId, key, signal }) {
            const result = await send(this.label, `${baseUrl('openai', 'https://api.openai.com')}/v1/audio/speech`, {
                headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', Accept: 'audio/mpeg' },
                body: speechBody(this.model, voiceId, text),
                signal,
                key,
            });
            return audioResult(this.label, result.body);
        },
    },
    custom: {
        label: 'Your voice service',
        secretKey: 'api_key_bk_tts_custom',
        needsUrl: true,
        pool: custom => custom.voices.map(id => ({ id, name: id })),
        async list({ custom }) {
            return this.pool(custom);
        },
        async speak({ text, voiceId, key, signal, custom, allowPrivate }) {
            const headers = { 'Content-Type': 'application/json', Accept: 'audio/*' };
            if (key) headers.Authorization = `Bearer ${key}`;
            const result = await send(this.label, checkCustomUrl(custom.url), {
                headers, body: speechBody(custom.model || 'tts-1', voiceId, text), signal, key, allowPrivate,
            });
            return audioResult(this.label, result.body);
        },
    },
};

export function voiceSecretKey(providerId) {
    return SERVER_IDS.includes(providerId) ? ADAPTERS[providerId].secretKey : '';
}

/** `gm:beau:3` and `gm:Beau` both become `gm:beau`; anything else unknown becomes ''. */
export function voiceSpeakerKey(value) {
    const [kind, raw = ''] = String(value ?? '').toLowerCase().split(':');
    if (kind === 'pc' || kind === 'narrator') return kind;
    if (!['gm', 'party', 'npc', 'enemy'].includes(kind)) return '';
    const id = raw.replace(/[^a-z0-9_-]/g, '').slice(0, 64);
    return id ? `${kind}:${id}` : '';
}

const text = (value, max) => (typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max) : '');

function normaliseEntry(value) {
    if (!value || typeof value !== 'object') return null;
    const provider = VOICE_PROVIDER_IDS.includes(value.provider) ? value.provider : '';
    const voiceId = text(value.voiceId, 160);
    return provider && voiceId ? { provider, voiceId, name: text(value.name, 80) } : null;
}

function normaliseEntries(value) {
    const out = {};
    for (const [raw, entry] of Object.entries(value && typeof value === 'object' ? value : {}).slice(0, ENTRY_MAX)) {
        const key = voiceSpeakerKey(raw);
        const clean = normaliseEntry(entry);
        if (key && clean) out[key] = clean;
    }
    return out;
}

function normaliseCustom(value) {
    const list = Array.isArray(value?.voices) ? value.voices : String(value?.voices ?? '').split(',');
    const voices = [...new Set(list.map(item => text(String(item), 80)).filter(Boolean))].slice(0, 48);
    return { url: text(value?.url, 600), model: text(value?.model, 120), voices };
}

const revisionOf = data => (Number.isInteger(data?.revision) && data.revision >= 0 ? data.revision : 0);

export function readVoices(root) {
    const data = readJson(voicesPath(root), VOICE_SCHEMA, { optional: true });
    return {
        revision: revisionOf(data),
        mode: VOICE_MODES.includes(data?.mode) ? data.mode : '',
        provider: VOICE_PROVIDER_IDS.includes(data?.provider) ? data.provider : '',
        custom: normaliseCustom(data?.custom),
        entries: normaliseEntries(data?.entries),
        updatedAt: data?.updatedAt ?? null,
    };
}

function patchEntries(entries, patch, resetAll) {
    const next = resetAll ? {} : { ...entries };
    for (const [raw, entry] of Object.entries(patch && typeof patch === 'object' ? patch : {})) {
        const key = voiceSpeakerKey(raw);
        if (!key) throw new StoreError(400, 'bad_voice', 'That speaker is not valid.');
        if (entry === null) {
            delete next[key];
            continue;
        }
        const clean = normaliseEntry(entry);
        if (!clean) throw new StoreError(400, 'bad_voice', 'That voice is not valid.');
        next[key] = clean;
    }
    if (Object.keys(next).length > ENTRY_MAX) throw new StoreError(400, 'bad_voice', 'There are too many voices.');
    return next;
}

function conflict() {
    return new StoreError(409, 'voices_conflict', 'Voice choices changed in another window. Refresh and try again.');
}

/** Body: { revision?, mode?, provider?, custom?: { url, model, voices }, entries?: { key: entry | null }, resetAll? }. */
export function updateVoices(root, body) {
    const current = readVoices(root);
    if (body.revision !== undefined && body.revision !== null && Number(body.revision) !== current.revision) throw conflict();
    const custom = body.custom ? normaliseCustom(body.custom) : current.custom;
    if (body.custom && custom.url) {
        try {
            custom.url = checkCustomUrl(custom.url);
        } catch {
            throw new StoreError(400, 'bad_url', 'That address is not a plain http or https link.');
        }
    }
    const record = {
        schema: VOICE_SCHEMA,
        revision: current.revision + 1,
        mode: VOICE_MODES.includes(body.mode) ? body.mode : current.mode,
        provider: VOICE_PROVIDER_IDS.includes(body.provider) || body.provider === '' ? body.provider : current.provider,
        custom,
        entries: patchEntries(current.entries, body.entries, body.resetAll === true),
        updatedAt: new Date().toISOString(),
    };
    writeJsonAtomic(voicesPath(root), record);
    return readVoices(root);
}

export function readCampaignVoices(root, familyId) {
    const data = readJson(campaignVoicesPath(root, familyId), VOICE_SCHEMA, { optional: true });
    return { revision: revisionOf(data), entries: normaliseEntries(data?.entries), updatedAt: data?.updatedAt ?? null };
}

export function updateCampaignVoices(root, familyId, body) {
    return withFamilyLock(root, familyId, () => {
        const current = readCampaignVoices(root, familyId);
        if (Number(body.revision) !== current.revision) throw conflict();
        const record = {
            schema: VOICE_SCHEMA,
            revision: current.revision + 1,
            entries: patchEntries(current.entries, body.entries, body.resetAll === true),
            updatedAt: new Date().toISOString(),
        };
        writeJsonAtomic(campaignVoicesPath(root, familyId), record);
        return readCampaignVoices(root, familyId);
    });
}

/** Services with key presence only. `active` is what the table uses right now. */
export function voiceProviders(account, secretState) {
    const providers = SERVER_IDS.map(id => {
        const adapter = ADAPTERS[id];
        const hasKey = Boolean(secretState?.[adapter.secretKey]);
        return {
            id,
            label: adapter.label,
            route: 'server',
            hasKey,
            ready: adapter.needsUrl ? Boolean(account.custom.url) : hasKey,
            ...(adapter.needsUrl ? { needsUrl: true, url: account.custom.url, model: account.custom.model, voices: account.custom.voices } : {}),
        };
    });
    providers.push({ id: 'system', label: 'System voice', route: 'browser', ready: true }, { id: 'kokoro', label: 'Kokoro', route: 'browser', ready: true });
    const chosen = providers.find(item => item.id === account.provider);
    const provider = chosen ? chosen.id : (providers.find(item => item.route === 'server' && item.hasKey)?.id ?? '');
    const ready = Boolean(providers.find(item => item.id === provider)?.ready);
    const mode = account.mode || (ready ? 'tap' : 'off');
    return { providers, active: { provider, mode: ready ? mode : 'off' } };
}

export async function listVoices(providerId, { custom, key, signal } = {}) {
    const adapter = ADAPTERS[providerId];
    if (!adapter) return [];
    try {
        return await adapter.list({ custom, key, signal });
    } catch (error) {
        throw hideKey(error, key);
    }
}

function hash(value) {
    let out = 2166136261;
    for (const char of String(value)) out = Math.imul(out ^ char.codePointAt(0), 16777619);
    return out >>> 0;
}

/** Campaign, then account, then curated default, then a steady pick from the pool. */
export function resolveVoice({ account, campaign, provider, speakerKey, narrator = false, pool = [] }) {
    const keys = narrator && speakerKey !== 'narrator' ? ['narrator', speakerKey] : [speakerKey];
    for (const key of keys) {
        for (const entries of [campaign?.entries, account?.entries]) {
            const entry = entries?.[key];
            if (entry?.provider === provider) return entry.voiceId;
        }
    }
    const curated = DEFAULTS.providers[provider]?.[speakerKey];
    if (curated) return curated;
    return pool.length ? pool[hash(speakerKey) % pool.length].id : '';
}

function hideKey(error, key) {
    if (key && key.length >= 4 && typeof error?.message === 'string' && error.message.includes(key)) {
        error.message = error.message.split(key).join('[hidden]');
    }
    return error;
}

export function cleanVoiceText(value) {
    return String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
}

function reserve(id) {
    const now = Date.now();
    const recent = (calls.get(id) ?? []).filter(at => now - at < LIMITS.windowMs);
    if ((inflight.get(id) ?? 0) >= LIMITS.inflight || recent.length >= LIMITS.calls) {
        calls.set(id, recent);
        throw new StoreError(429, 'voice_busy', 'Too many voice requests. Wait a moment and try again.');
    }
    recent.push(now);
    calls.set(id, recent);
    inflight.set(id, (inflight.get(id) ?? 0) + 1);
    return () => {
        const left = (inflight.get(id) ?? 1) - 1;
        if (left > 0) inflight.set(id, left);
        else inflight.delete(id);
    };
}

/**
 * Speaks one line through a server voice service, from the cache when it can.
 * Body: { speakerKey, narrator?, text, provider?, voiceId? }.
 */
export async function speakLine({ accountRoot, account, campaign = null, secretState, readKey, body, allowPrivate = false, signal }) {
    const line = cleanVoiceText(body.text);
    if (!line) throw new StoreError(400, 'bad_text', 'There is nothing to read.');
    if (line.length > VOICE_TEXT_MAX) throw new StoreError(400, 'bad_text', 'That line is too long to read aloud.');
    const { active } = voiceProviders(account, secretState);
    const provider = SERVER_IDS.includes(body.provider) ? body.provider : active.provider;
    const adapter = ADAPTERS[provider];
    if (!adapter) throw new StoreError(400, 'no_voice_service', 'Choose a voice service in Workshop first.');
    const key = String(readKey(adapter.secretKey) || '');
    if (!key && !adapter.needsUrl) throw new StoreError(400, 'no_key', `Add your ${adapter.label} key in Workshop first.`);
    if (adapter.needsUrl && !account.custom.url) throw new StoreError(400, 'no_url', 'Add the address of your voice service first.');
    const speakerKey = voiceSpeakerKey(body.speakerKey) || 'narrator';
    const voiceId = text(body.voiceId, 160) || resolveVoice({
        account, campaign, provider, speakerKey, narrator: body.narrator === true, pool: adapter.pool(account.custom),
    });
    if (!voiceId) throw new StoreError(400, 'no_voice', 'Add a voice for this speaker first.');
    const model = adapter.needsUrl ? account.custom.model : adapter.model || '';
    const dir = voiceCacheDir(accountRoot);
    const cacheKey = voiceCacheKey([provider, adapter.needsUrl ? account.custom.url : '', model, voiceId, '', line]);
    const cached = readVoiceCache(dir, cacheKey);
    const cachedFormat = cached && sniffAudio(cached);
    if (cachedFormat) return { audio: cached, mime: AUDIO_FORMATS[cachedFormat].mime, cached: true, provider, voiceId };
    const release = reserve(path.resolve(accountRoot));
    try {
        const result = await adapter.speak({ text: line, voiceId, key, signal, custom: account.custom, allowPrivate });
        writeVoiceCache(dir, cacheKey, result.audio);
        return { audio: result.audio, mime: result.mime, cached: false, provider, voiceId };
    } catch (error) {
        if (error instanceof AudioProviderError) throw hideKey(error, key);
        throw error;
    } finally {
        release();
    }
}

/** Test-only: shrink the request limits and forget counted calls. */
export function setVoiceTestLimits(next = {}) {
    LIMITS.inflight = Number(next.inflight) || 4;
    LIMITS.calls = Number(next.calls) || 240;
    inflight.clear();
    calls.clear();
}

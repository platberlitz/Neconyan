// Spotify for Boxes & Kitties: PKCE sign-in, Spotify Connect control, tokens kept on the server.
// Only accounts.spotify.com and api.spotify.com are ever called; tests point both at one loopback mock.
import crypto from 'node:crypto';

import { safeFetchFollowRedirects } from '../../safe-http.js';
import { parseTestBaseUrl } from '../assets/archive-stream.js';
import { parseSpotifyLink } from '../../../public/scripts/boxes-and-kitties/shared/spotify-uri.js';
import { SPOTIFY_CLIENT_ID } from './settings.js';

export const SPOTIFY_SECRET = 'spotify_refresh_token';
export const SPOTIFY_SCOPES = 'user-read-playback-state user-modify-playback-state user-read-currently-playing';
export const SPOTIFY_CALLBACK_PATH = '/api/boxes-and-kitties/spotify/callback';

const ACCOUNTS = 'https://accounts.spotify.com';
const API = 'https://api.spotify.com';
const PENDING_MS = 10 * 60_000;
const REFRESH_MARGIN_MS = 60_000;
const MAX_BYTES = 1024 * 1024;
const TIMEOUT_MS = 10_000;
const DEVICE_ID = /^[\w-]{1,128}$/;

let hooks = { accountsBase: null, apiBase: null };
const pending = new Map();
const tokens = new Map();
const refreshing = new Map();

export function setSpotifyTestHooks(next = {}) {
    hooks = { accountsBase: next.accountsBase ?? null, apiBase: next.apiBase ?? null };
    pending.clear();
    tokens.clear();
    refreshing.clear();
}

function testBase(kind) {
    const raw = hooks[kind] ?? process.env.NECONYAN_BK_SPOTIFY_TEST_BASE_URL;
    return raw ? parseTestBaseUrl(raw) : null;
}

function target(kind, pathname) {
    const base = testBase(kind);
    const url = new URL(pathname, base ? base.href : (kind === 'accountsBase' ? ACCOUNTS : API));
    return { url, test: Boolean(base) };
}

export class SpotifyError extends Error {
    constructor(status, code, message, state) {
        super(message);
        this.name = 'SpotifyError';
        this.status = status;
        this.code = code;
        if (state) this.state = state;
    }
}

async function secrets() {
    return import('../../endpoints/secrets.js');
}

async function request(kind, pathname, { method = 'GET', headers = {}, body, signal } = {}) {
    const { url, test } = target(kind, pathname);
    const host = url.host;
    try {
        return await safeFetchFollowRedirects(url, {
            method,
            headers,
            body,
            signal,
            maxRedirects: 0,
            maxBytes: MAX_BYTES,
            timeoutMs: TIMEOUT_MS,
            allowPrivate: test,
            isAllowedHost: (_name, next) => next.host === host,
        });
    } catch (error) {
        if (signal?.aborted) throw error;
        throw new SpotifyError(503, 'spotify_offline', 'Spotify could not be reached.', 'offline');
    }
}

async function readJson(response) {
    const text = await response.text().catch(() => '');
    try {
        return text ? JSON.parse(text) : {};
    } catch {
        return {};
    }
}

function base64Url(buffer) {
    return Buffer.from(buffer).toString('base64url');
}

// The browser address the reader uses decides the callback, so Spotify returns to the same Neconyan.
export function redirectUriFor(origin) {
    return `${origin}${SPOTIFY_CALLBACK_PATH}`;
}

export function checkOrigin(value, requestOrigin) {
    if (typeof value !== 'string' || value.length > 200) return null;
    let url;
    try {
        url = new URL(value);
    } catch {
        return null;
    }
    if (url.origin !== value || !['http:', 'https:'].includes(url.protocol)) return null;
    if (url.hostname === 'localhost') return null;
    const loopback = url.protocol === 'http:' && url.hostname === '127.0.0.1';
    return value === requestOrigin || loopback ? value : null;
}

export function startAuth(root, { clientId, origin }) {
    if (!SPOTIFY_CLIENT_ID.test(clientId ?? '')) throw new SpotifyError(409, 'spotify_not_configured', 'Add your Spotify Client ID first.', 'not-configured');
    for (const [key, entry] of pending) {
        if (entry.root === root || entry.expires < Date.now()) pending.delete(key);
    }
    const verifier = base64Url(crypto.randomBytes(48));
    const challenge = base64Url(crypto.createHash('sha256').update(verifier).digest());
    const state = base64Url(crypto.randomBytes(24));
    const redirectUri = redirectUriFor(origin);
    pending.set(state, { root, verifier, clientId, redirectUri, expires: Date.now() + PENDING_MS });
    const { url } = target('accountsBase', '/authorize');
    url.search = new URLSearchParams({
        client_id: clientId,
        response_type: 'code',
        redirect_uri: redirectUri,
        code_challenge_method: 'S256',
        code_challenge: challenge,
        scope: SPOTIFY_SCOPES,
        state,
    }).toString();
    return { url: url.href, redirectUri };
}

// Pasted return addresses only give up their code and state; nothing else in them is used.
export function returnParams(address) {
    if (typeof address !== 'string' || address.length > 2000) return null;
    let url;
    try {
        url = new URL(address.trim());
    } catch {
        return null;
    }
    if (!url.pathname.endsWith(SPOTIFY_CALLBACK_PATH)) return null;
    return { code: url.searchParams.get('code') ?? '', state: url.searchParams.get('state') ?? '', error: url.searchParams.get('error') ?? '' };
}

async function tokenCall(params, signal) {
    const response = await request('accountsBase', '/api/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams(params).toString(),
        signal,
    });
    const data = await readJson(response);
    return { ok: response.ok, status: response.status, data };
}

function remember(root, data) {
    if (typeof data.access_token !== 'string' || !data.access_token) return null;
    const seconds = Number.isFinite(data.expires_in) ? data.expires_in : 3600;
    const entry = { access: data.access_token, expires: Date.now() + seconds * 1000 };
    tokens.set(root, entry);
    return entry;
}

export async function finishAuth(root, directories, { code, state, error }, { signal } = {}) {
    const entry = typeof state === 'string' ? pending.get(state) : null;
    if (!entry || entry.root !== root || entry.expires < Date.now()) {
        throw new SpotifyError(400, 'spotify_bad_state', 'That Spotify sign-in has expired. Press Connect Spotify again.');
    }
    pending.delete(state);
    if (error || typeof code !== 'string' || !code || code.length > 1000) {
        throw new SpotifyError(400, 'spotify_denied', 'Spotify did not allow the connection.');
    }
    const result = await tokenCall({
        grant_type: 'authorization_code',
        code,
        redirect_uri: entry.redirectUri,
        client_id: entry.clientId,
        code_verifier: entry.verifier,
    }, signal);
    if (!result.ok || typeof result.data.refresh_token !== 'string' || !result.data.refresh_token) {
        throw new SpotifyError(400, 'spotify_exchange_failed', 'Spotify did not accept the sign-in. Check the Client ID and Redirect URI, then try again.');
    }
    const { replaceSecret } = await secrets();
    replaceSecret(directories, SPOTIFY_SECRET, result.data.refresh_token);
    remember(root, result.data);
    return { connected: true };
}

export async function disconnect(root, directories) {
    tokens.delete(root);
    for (const [key, entry] of pending) {
        if (entry.root === root) pending.delete(key);
    }
    const { replaceSecret } = await secrets();
    replaceSecret(directories, SPOTIFY_SECRET, '');
    return { connected: false };
}

export function forgetSpotify(root) {
    tokens.delete(root);
    refreshing.delete(root);
}

async function refresh(root, directories, clientId, signal) {
    const { readSecret, replaceSecret } = await secrets();
    const stored = readSecret(directories, SPOTIFY_SECRET);
    if (!stored) return null;
    const result = await tokenCall({ grant_type: 'refresh_token', refresh_token: stored, client_id: clientId }, signal);
    if (!result.ok) {
        if (result.data?.error === 'invalid_grant' || result.data?.error === 'invalid_client') {
            replaceSecret(directories, SPOTIFY_SECRET, '');
            tokens.delete(root);
            return null;
        }
        throw new SpotifyError(503, 'spotify_offline', 'Spotify could not be reached.', 'offline');
    }
    if (typeof result.data.refresh_token === 'string' && result.data.refresh_token && result.data.refresh_token !== stored) {
        replaceSecret(directories, SPOTIFY_SECRET, result.data.refresh_token);
    }
    return remember(root, result.data);
}

async function accessToken(root, directories, clientId, signal) {
    const cached = tokens.get(root);
    if (cached && cached.expires - Date.now() > REFRESH_MARGIN_MS) return cached.access;
    if (!refreshing.has(root)) {
        refreshing.set(root, refresh(root, directories, clientId, signal).finally(() => refreshing.delete(root)));
    }
    const entry = await refreshing.get(root);
    return entry?.access ?? null;
}

async function connected(directories) {
    const { readSecret } = await secrets();
    return Boolean(readSecret(directories, SPOTIFY_SECRET));
}

async function api(root, directories, clientId, pathname, { method = 'GET', body, signal } = {}) {
    const access = await accessToken(root, directories, clientId, signal);
    if (!access) throw new SpotifyError(409, 'spotify_disconnected', 'Spotify is not connected.', 'disconnected');
    const response = await request('apiBase', pathname, {
        method,
        headers: { Authorization: `Bearer ${access}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        signal,
    });
    if (response.status === 401) tokens.delete(root);
    return { status: response.status, ok: response.ok, retryAfter: Number(response.headers?.get?.('retry-after')) || 0, data: await readJson(response) };
}

function device(item) {
    return {
        id: typeof item?.id === 'string' && DEVICE_ID.test(item.id) ? item.id : '',
        name: String(item?.name ?? 'Spotify device').slice(0, 80),
        type: String(item?.type ?? '').slice(0, 40),
        active: item?.is_active === true,
        supportsVolume: item?.supports_volume === true,
        volume: Number.isInteger(item?.volume_percent) ? Math.min(Math.max(item.volume_percent, 0), 100) : null,
    };
}

function playerState(result) {
    if (result.status === 429) return { ok: false, state: 'rate-limited', retryAfter: Math.min(Math.max(result.retryAfter, 1), 600) };
    if (result.status === 403) return { ok: false, state: 'no-premium' };
    if (result.status === 404) return { ok: false, state: 'no-device' };
    if (result.status === 401) return { ok: false, state: 'disconnected' };
    if (!result.ok) return { ok: false, state: 'offline' };
    return null;
}

async function guarded(work) {
    try {
        return await work();
    } catch (error) {
        if (error instanceof SpotifyError && error.state) return { ok: false, state: error.state };
        throw error;
    }
}

export async function listDevices(root, directories, clientId, { signal } = {}) {
    return guarded(async () => {
        const result = await api(root, directories, clientId, '/v1/me/player/devices', { signal });
        const failed = playerState(result);
        if (failed) return { ...failed, devices: [] };
        const devices = Array.isArray(result.data.devices) ? result.data.devices.slice(0, 20).map(device).filter(item => item.id) : [];
        return { ok: true, state: devices.length ? 'ready' : 'no-device', devices };
    }).then(result => ({ devices: [], ...result }));
}

export async function spotifyStatus(root, directories, clientId, { signal } = {}) {
    const configured = SPOTIFY_CLIENT_ID.test(clientId ?? '');
    const blank = { configured, connected: false, premium: false, displayName: '', device: null, devices: [] };
    if (!configured) return { ...blank, state: 'not-configured' };
    if (!await connected(directories)) return { ...blank, state: 'disconnected' };
    const result = await guarded(async () => {
        const me = await api(root, directories, clientId, '/v1/me', { signal });
        const failed = playerState(me);
        if (failed) return failed;
        const premium = me.data.product === 'premium';
        const displayName = String(me.data.display_name ?? '').slice(0, 80);
        if (!premium) return { ...blank, connected: true, displayName, state: 'no-premium' };
        const listed = await listDevices(root, directories, clientId, { signal });
        const active = listed.devices.find(item => item.active) ?? null;
        return {
            ...blank,
            connected: true,
            premium,
            displayName,
            device: active && { id: active.id, name: active.name, type: active.type, supportsVolume: active.supportsVolume, volume: active.volume },
            devices: listed.devices,
            state: listed.ok ? (active ? 'ready' : 'no-device') : listed.state,
        };
    });
    if ('configured' in result) return result;
    const still = result.state !== 'disconnected' || await connected(directories);
    return { ...blank, connected: still, state: still && result.state === 'disconnected' ? 'offline' : result.state, ...(result.retryAfter ? { retryAfter: result.retryAfter } : {}) };
}

function deviceQuery(deviceId) {
    return typeof deviceId === 'string' && DEVICE_ID.test(deviceId) ? `?device_id=${encodeURIComponent(deviceId)}` : '';
}

export async function play(root, directories, clientId, { uri, deviceId }, { signal } = {}) {
    const link = parseSpotifyLink(uri);
    if (!link) throw new SpotifyError(400, 'bad_spotify_link', 'Paste a Spotify track, playlist or album link.');
    return guarded(async () => {
        const body = link.kind === 'track' ? { uris: [link.uri] } : { context_uri: link.uri };
        const result = await api(root, directories, clientId, `/v1/me/player/play${deviceQuery(deviceId)}`, { method: 'PUT', body, signal });
        return playerState(result) ?? { ok: true, state: 'playing' };
    });
}

export async function pause(root, directories, clientId, { deviceId } = {}, { signal } = {}) {
    return guarded(async () => {
        const result = await api(root, directories, clientId, `/v1/me/player/pause${deviceQuery(deviceId)}`, { method: 'PUT', signal });
        // Pausing something that is already paused or gone is fine.
        if (result.status === 403 || result.status === 404) return { ok: true, state: 'ready' };
        return playerState(result) ?? { ok: true, state: 'ready' };
    });
}

export async function setVolume(root, directories, clientId, { percent, deviceId }, { signal } = {}) {
    const value = Math.round(Number(percent));
    if (!Number.isFinite(value) || value < 0 || value > 100) throw new SpotifyError(400, 'bad_volume', 'Volume must be between 0 and 100.');
    return guarded(async () => {
        const query = new URLSearchParams({ volume_percent: String(value) });
        if (typeof deviceId === 'string' && DEVICE_ID.test(deviceId)) query.set('device_id', deviceId);
        const result = await api(root, directories, clientId, `/v1/me/player/volume?${query}`, { method: 'PUT', signal });
        return playerState(result) ?? { ok: true, state: 'playing' };
    });
}

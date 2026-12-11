/**
 * Small JanitorAI browser bridge, based on JAR's Playwright flow.
 *
 * Playwright is loaded only when the user asks to use this bridge. The browser
 * is headful and persistent so its cookies and Cloudflare clearance live in a
 * server-side profile; no cookie or bearer is returned to the client.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import nodeFetch from 'node-fetch';

import { detectImageType } from './imagetype.js';

export const JANITOR_ORIGIN = 'https://janitorai.com';
export const JANITOR_BACKUP_ORIGIN = 'https://jani.com';
const ORIGINS = [JANITOR_ORIGIN, JANITOR_BACKUP_ORIGIN];
const NAVIGATION = { waitUntil: 'domcontentloaded', timeout: 30000 };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PROFILE_ENV = 'SBBS_JANNY_PROFILE_DIR';
const REQUEST_TIMEOUT_MS = 30000;
const CLOSE_TIMEOUT_MS = 5000;
export const FRONTPAGE_SECTIONS = Object.freeze(['popular', 'trending24', 'trending', 'latest']);
export const FRONTPAGE_MAX_PAGE = 50;
const FRONTPAGE_CACHE_MS = 5 * 60 * 1000;
const FRONTPAGE_CACHE_ENTRIES = 64;
// Both domains must fit in Beau's existing socket request window.
const LIST_IO_TIMEOUT_MS = 4000;
const SESSION_MARGIN_MS = 60 * 1000;
const SESSION_WAIT_MS = 20 * 1000;
const SESSION_ABSENT_WAIT_MS = 2000;
const SESSION_POLL_MS = 500;

let playwrightImport;

export class JannyBrowserError extends Error {
    constructor(code, status = 503, detail = undefined) {
        super(code);
        this.name = 'JannyBrowserError';
        this.code = code;
        this.status = status;
        // Server-log context only; never sent to the client.
        this.detail = detail;
    }
}

/** Accepts only the fixed public JannyAI/JanitorAI character URL forms. */
export function parseJannyUrl(raw) {
    if (typeof raw !== 'string' || raw.length > 512) {
        return null;
    }
    let url;
    try {
        url = new URL(raw.trim());
    } catch {
        return null;
    }
    if (url.protocol !== 'https:' || !['jannyai.com', 'janitorai.com', 'jani.com'].includes(url.hostname)
        || (url.port !== '' && url.port !== '443')
        || url.username !== '' || url.password !== '' || url.search !== '' || url.hash !== '') {
        return null;
    }
    const match = url.pathname.match(/^\/characters\/([0-9a-f-]{36})(?:_[A-Za-z0-9-]{1,160})?\/?$/i);
    if (!match || !UUID.test(match[1])) {
        return null;
    }
    return {
        id: match[1],
        url: `${url.origin === JANITOR_BACKUP_ORIGIN ? JANITOR_BACKUP_ORIGIN : JANITOR_ORIGIN}/characters/${match[1]}`,
    };
}

function profileDir() {
    const configured = typeof process.env[PROFILE_ENV] === 'string'
        ? process.env[PROFILE_ENV].trim()
        : '';
    // Keep browser cookies outside the release-owned public tree. Deployments
    // can still choose a dedicated location through SBBS_JANNY_PROFILE_DIR.
    const dataRoot = typeof globalThis.DATA_ROOT === 'string' && path.isAbsolute(globalThis.DATA_ROOT)
        ? globalThis.DATA_ROOT
        : path.join(process.cwd(), 'data');
    return path.resolve(configured || path.join(dataRoot, 'neconyan-janny-profile'));
}
async function importPlaywright() {
    if (!playwrightImport) {
        playwrightImport = import('playwright').catch(() => null);
    }
    return playwrightImport;
}

async function loadPlaywright() {
    const module = await importPlaywright();
    if (!module?.chromium) {
        throw new JannyBrowserError('janny_browser_unavailable', 503);
    }
    return module;
}

async function browserCapability() {
    const module = await importPlaywright();
    if (!module?.chromium) {
        return { available: false, reason: 'playwright-missing' };
    }
    try {
        const executablePath = module.chromium.executablePath?.();
        return typeof executablePath === 'string' && executablePath !== '' && fs.existsSync(executablePath)
            ? { available: true }
            : { available: false, reason: 'chromium-missing' };
    } catch {
        return { available: false, reason: 'chromium-missing' };
    }
}

async function openPersistentContext(directory) {
    const { chromium } = await loadPlaywright();
    try {
        return await chromium.launchPersistentContext(directory, {
            headless: false,
            viewport: null,
            args: [
                '--disable-blink-features=AutomationControlled',
                '--window-position=80,60',
                '--window-size=1100,820',
            ],
        });
    } catch {
        throw new JannyBrowserError('janny_browser_unavailable', 503);
    }
}

function pageOrigin(page) {
    return URL.parse(page.url())?.origin;
}

async function pageFor(context, origin) {
    const existing = context.pages().find((page) => pageOrigin(page) === origin)
        ?? context.pages().find((page) => ORIGINS.includes(pageOrigin(page)));
    const page = existing ?? context.pages()[0] ?? await context.newPage();
    page.setDefaultTimeout?.(15000);
    return page;
}

async function visit(page, origin, pathname = '', timeout = NAVIGATION.timeout) {
    const response = await page.goto(origin + pathname, { ...NAVIGATION, timeout });
    const status = response?.status();
    // Character permalinks can 404 even when the API still has the card.
    if (pageOrigin(page) !== origin || (status >= 400 && !(status === 404 && pathname.startsWith('/characters/')))) {
        throw new JannyBrowserError('janny_browser_request_failed', 502, 'JanitorAI navigation failed');
    }
}

async function withTimeout(promise, timeoutMs = REQUEST_TIMEOUT_MS) {
    let timer;
    try {
        return await Promise.race([
            promise,
            new Promise((_, reject) => {
                timer = setTimeout(() => reject(new JannyBrowserError('janny_browser_request_failed', 502, `timed out after ${timeoutMs} ms`)), timeoutMs);
            }),
        ]);
    } finally {
        clearTimeout(timer);
    }
}

async function inPageFetch(page, url, init = {}, { probe = false, origin = new URL(url).origin, timeoutMs = REQUEST_TIMEOUT_MS } = {}) {
    const pending = page.evaluate(async ({ target, request, timeoutMs, probe, origin }) => {
        if (location.origin !== origin) {
            throw new Error('JanitorAI page changed origin');
        }
        function decode(raw) {
            try {
                return decodeURIComponent(raw);
            } catch {
                return raw;
            }
        }

        function tokenFrom(raw) {
            if (!raw) {
                return null;
            }
            let value = decode(raw);
            if (value.startsWith('base64-')) {
                value = value.slice(7);
            }
            if (value.startsWith('eyJ') && value.split('.').length === 3) {
                return value;
            }
            for (const candidate of [value, (() => {
                try {
                    return atob(value.replace(/-/g, '+').replace(/_/g, '/'));
                } catch {
                    return '';
                }
            })()]) {
                if (!candidate) {
                    continue;
                }
                const match = candidate.match(/"access_token":"(eyJ[^"]+)"/);
                if (match) {
                    return match[1];
                }
                try {
                    const parsed = JSON.parse(candidate);
                    const token = parsed?.access_token ?? parsed?.accessToken ?? parsed?.token
                        ?? parsed?.currentSession?.access_token;
                    if (typeof token === 'string' && token.startsWith('eyJ')) {
                        return token;
                    }
                } catch {
                    // Try the next storage value.
                }
            }
            return null;
        }

        let token = null;
        try {
            const parts = {};
            for (const cookie of (document.cookie || '').split('; ')) {
                const separator = cookie.indexOf('=');
                if (separator < 0) {
                    continue;
                }
                const match = cookie.slice(0, separator).match(/^(sb-.*-auth-token)(?:\.(\d+))?$/);
                if (match) {
                    const base = match[1];
                    const index = Number(match[2] ?? 0);
                    (parts[base] ||= {})[index] = cookie.slice(separator + 1);
                }
            }
            for (const base of Object.keys(parts)) {
                const joined = Object.keys(parts[base])
                    .map(Number)
                    .sort((left, right) => left - right)
                    .map((index) => parts[base][index])
                    .join('');
                token = tokenFrom(joined);
                if (token) {
                    break;
                }
            }
        } catch {
            // Local storage is the usual Supabase path.
        }
        if (!token) {
            try {
                for (let index = 0; index < localStorage.length; index += 1) {
                    token = tokenFrom(localStorage.getItem(localStorage.key(index)));
                    if (token) {
                        break;
                    }
                }
            } catch {
                // Let the request answer the actual authentication state.
            }
        }
        if (probe) {
            try {
                const claims = JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
                return { expiresAt: Number.isFinite(claims?.exp) ? claims.exp * 1000 : null };
            } catch {
                return { expiresAt: null };
            }
        }

        const headers = { accept: 'application/json, text/plain, */*', ...(request.headers || {}) };
        if (token) {
            headers.authorization = `Bearer ${token}`;
        }
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        try {
            const response = await fetch(target, {
                ...request,
                credentials: 'include',
                redirect: 'error',
                headers,
                signal: controller.signal,
            });
            return { status: response.status, body: await response.text() };
        } finally {
            clearTimeout(timer);
        }
    }, { target: url, request: init, timeoutMs, probe, origin });
    try {
        // Also bound an unresponsive renderer, whose own abort timer cannot run.
        return await withTimeout(pending, timeoutMs + 1000);
    } catch (error) {
        if (error instanceof JannyBrowserError) {
            await withTimeout(page.close(), CLOSE_TIMEOUT_MS).catch(() => {});
        }
        throw new JannyBrowserError('janny_browser_request_failed', 502, error?.detail ?? error?.message);
    }
}

async function jsonFromPage(page, url, init = {}, options) {
    const result = await inPageFetch(page, url, init, options);
    if (result.status === 401 || result.status === 403) {
        throw new JannyBrowserError('janny_login_required', 401, `JanitorAI answered HTTP ${result.status}`);
    }
    if (result.status >= 400) {
        throw new JannyBrowserError('janny_card_unavailable', 502, `JanitorAI answered HTTP ${result.status}`);
    }
    try {
        return JSON.parse(result.body);
    } catch {
        throw new JannyBrowserError('janny_card_unavailable', 502, 'JanitorAI answer was not JSON');
    }
}

/**
 * Waits until the page holds a JanitorAI session token that is not about to
 * expire. JanitorAI answers a missing, expired or invalid token with its
 * signed-out list (HTTP 200, not 401), so a list read before the site renews
 * a freshly launched browser's token would show guest picks as Trending.
 */
async function awaitSignedInSession(page, origin, { now, waitMs }) {
    const started = Date.now();
    let sawToken = false;
    let reloaded = false;
    for (;;) {
        const expiresAt = (await inPageFetch(page, null, {}, { probe: true, origin, timeoutMs: LIST_IO_TIMEOUT_MS }))?.expiresAt;
        if (Number.isFinite(expiresAt)) {
            if (expiresAt - now() > SESSION_MARGIN_MS) {
                return;
            }
            sawToken = true;
        }
        const waited = Date.now() - started;
        if (waited >= (sawToken ? waitMs : Math.min(waitMs, SESSION_ABSENT_WAIT_MS))) {
            throw new JannyBrowserError('janny_login_required', 401,
                sawToken ? 'JanitorAI session token expired and was not renewed' : 'no JanitorAI session token');
        }
        if (sawToken && !reloaded && waited >= waitMs / 3) {
            // A fresh load of the site starts its own token renewal.
            reloaded = true;
            await visit(page, origin, '', LIST_IO_TIMEOUT_MS).catch(() => {});
        }
        await new Promise((resolve) => setTimeout(resolve, SESSION_POLL_MS));
    }
}

const AVATAR_HOST = 'ella.janitorai.com';
const AVATAR_FILE = /^[A-Za-z0-9_-]{1,120}\.(?:avif|gif|jfif|jpe?g|png|webp)$/;
const MAX_AVATAR_SOURCE_BYTES = 20 * 1024 * 1024;
const MAX_AVATAR_PNG_BYTES = 6 * 1024 * 1024;
// ponytail: fixed pixel ceiling keeps the PNG under the card cap; make it a
// setting if users ask for full-resolution portraits.
const MAX_AVATAR_PIXELS = 2_000_000;

/**
 * Picks the avatar URL to download, or null. Only the fixed JanitorAI image
 * host is ever returned, so metadata cannot point the browser at an internal
 * or attacker-chosen address.
 *
 * @param {object} meta character metadata from /hampter/characters/:id
 * @param {string | null} [renderedSrc] the avatar <img> the page rendered
 */
export function resolveAvatarUrl(meta, renderedSrc = null) {
    if (typeof renderedSrc === 'string') {
        try {
            const url = new URL(renderedSrc);
            if (url.protocol === 'https:' && url.hostname === AVATAR_HOST && url.port === ''
                && url.username === '' && url.password === ''
                && /^\/(?:bot-avatars|chats)\/[A-Za-z0-9_./-]{1,200}$/.test(url.pathname)) {
                url.hash = '';
                return url.href;
            }
        } catch {
            // Fall through to the metadata fields.
        }
    }
    for (const value of [meta?.avatar, meta?.profile_image]) {
        if (typeof value === 'string' && AVATAR_FILE.test(value)) {
            return `https://${AVATAR_HOST}/bot-avatars/${value}?width=1200`;
        }
    }
    return null;
}

async function renderedAvatarSrc(page) {
    return withTimeout(page.evaluate((host) => {
        const img = Array.from(document.querySelectorAll('img'))
            .find((candidate) => candidate.src.startsWith(`https://${host}/`)
                && (candidate.src.includes('/bot-avatars/') || candidate.src.includes('/chats/')));
        return img?.src ?? null;
    }, AVATAR_HOST)).catch(() => null);
}

/**
 * Downloads the avatar through the browser's session and re-encodes it as a
 * static PNG with Chromium's own decoders, so JPEG/WebP/AVIF/GIF sources all
 * become a picture the card can live inside. Returns null when anything about
 * the avatar is unusable; the caller then falls back to a JSON card.
 *
 * @returns {Promise<Buffer | null>}
 */
async function avatarPngFrom(page, url, fetchAvatar) {
    try {
        return await transcodeAvatar(page, url, fetchAvatar);
    } catch (error) {
        console.warn(`[BotSearcher] JanitorAI avatar skipped (${error?.message ?? error}); the card imports without its portrait`);
        return null;
    }
}

async function transcodeAvatar(page, url, fetchAvatar) {
    const controller = new AbortController();
    const context = page.context();
    const abort = () => controller.abort();
    context.on('close', abort);
    const timer = setTimeout(abort, REQUEST_TIMEOUT_MS);
    let source;
    try {
        const userAgent = await withTimeout(page.evaluate(() => navigator.userAgent));
        for (let hop = 0; hop <= 3; hop += 1) {
            url = resolveAvatarUrl(null, url);
            if (!url) {
                throw new Error('avatar redirect is not allowed');
            }
            const cookies = await withTimeout(context.cookies(url));
            let response;
            try {
                // Playwright buffers the whole response before returning it.
                // node-fetch enforces this cap while reading decoded chunks.
                response = await fetchAvatar(url, {
                    redirect: 'manual',
                    size: MAX_AVATAR_SOURCE_BYTES,
                    signal: controller.signal,
                    headers: {
                        'user-agent': userAgent,
                        cookie: cookies.map(({ name, value }) => `${name}=${value}`).join('; '),
                    },
                });
                if ([301, 302, 303, 307, 308].includes(response.status)) {
                    const location = response.headers.get('location');
                    if (!location || hop === 3) {
                        throw new Error('avatar redirect limit or missing destination');
                    }
                    url = new URL(location, url).href;
                    continue;
                }
                if (!response.ok) {
                    throw new Error(`avatar HTTP ${response.status}`);
                }
                if (Number(response.headers.get('content-length')) > MAX_AVATAR_SOURCE_BYTES) {
                    throw new Error('avatar exceeds the download size cap');
                }
                source = Buffer.from(await response.arrayBuffer());
                break;
            } finally {
                response?.body?.destroy();
            }
        }
    } finally {
        clearTimeout(timer);
        context.off('close', abort);
        controller.abort();
    }
    const type = detectImageType(source);
    if (source.length === 0 || source.length > MAX_AVATAR_SOURCE_BYTES || !type) {
        throw new Error(`unusable download: ${source.length} bytes, ${type ?? 'not a known image type'}`);
    }
    // The bytes cross into the page as base64 and become a Blob directly:
    // janitorai.com's Content-Security-Policy has no data: in connect-src, so
    // fetch('data:...') would be refused there.
    const encoded = await withTimeout(page.evaluate(async ({ base64, type, maxPixels, maxBytes }) => {
        const binary = atob(base64);
        const bytes = new Uint8Array(binary.length);
        for (let index = 0; index < binary.length; index += 1) {
            bytes[index] = binary.charCodeAt(index);
        }
        const bitmap = await createImageBitmap(new Blob([bytes], { type }));
        try {
            if (bitmap.width === 0 || bitmap.height === 0) {
                throw new Error('decoded picture is empty');
            }
            let scale = Math.min(1, Math.sqrt(maxPixels / (bitmap.width * bitmap.height)));
            for (let attempt = 0; attempt < 2; attempt += 1) {
                const canvas = document.createElement('canvas');
                canvas.width = Math.max(1, Math.round(bitmap.width * scale));
                canvas.height = Math.max(1, Math.round(bitmap.height * scale));
                canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
                const png = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
                if (png && png.size <= maxBytes) {
                    const reader = new FileReader();
                    return new Promise((resolve, reject) => {
                        reader.onloadend = () => resolve(String(reader.result).split(',')[1] ?? '');
                        reader.onerror = () => reject(new Error('could not read the PNG back'));
                        reader.readAsDataURL(png);
                    });
                }
                scale /= 2;
            }
            throw new Error('PNG stays over the size cap even at reduced scale');
        } finally {
            bitmap.close();
        }
    }, {
        base64: source.toString('base64'),
        type,
        maxPixels: MAX_AVATAR_PIXELS,
        maxBytes: MAX_AVATAR_PNG_BYTES,
    }));
    const png = Buffer.from(typeof encoded === 'string' ? encoded : '', 'base64');
    if (detectImageType(png) !== 'image/png') {
        throw new Error('browser returned something other than a PNG');
    }
    return png;
}

async function settingsRequest(page, url, init = {}) {
    const result = await inPageFetch(page, url, init);
    if (result.status === 401 || result.status === 403) {
        throw new JannyBrowserError('janny_login_required', 401);
    }
    if (result.status >= 400) {
        throw new JannyBrowserError('janny_private_capture_failed', 502);
    }
    if (result.body.trim() === '') {
        return null;
    }
    try {
        return JSON.parse(result.body);
    } catch {
        throw new JannyBrowserError('janny_private_capture_failed', 502);
    }
}

async function captureProfileId(page, origin) {
    try {
        const profile = await jsonFromPage(page, `${origin}/hampter/profiles/mine`, { cache: 'no-store' });
        if (typeof profile?.id !== 'string' || profile.id.trim() === '') {
            throw new JannyBrowserError('janny_restore_failed', 502);
        }
        return profile.id;
    } catch {
        throw new JannyBrowserError('janny_restore_failed', 502);
    }
}

async function captureRequest(page, snapshot, url, init) {
    if (await captureProfileId(page, snapshot.origin) !== snapshot.profileId) {
        throw new JannyBrowserError('janny_restore_failed', 502);
    }
    return settingsRequest(page, url, init);
}

async function enterCaptureMode(page, origin, recovery) {
    const url = `${origin}/hampter/api-settings`;
    const profileId = await captureProfileId(page, origin);
    const before = await settingsRequest(page, url);
    // A visible login can change while settings are being read. Do not retain
    // another account's settings under the first account's identity.
    if (await captureProfileId(page, origin) !== profileId) {
        throw new JannyBrowserError('janny_restore_failed', 502);
    }
    const settings = before?.settings;
    if (!settings || typeof settings !== 'object' || Array.isArray(settings)
        || !Object.hasOwn(settings, 'selected_proxy_config_id')
        || (settings.selected_proxy_config_id !== null && !['string', 'number'].includes(typeof settings.selected_proxy_config_id))
        || (settings.source !== undefined && settings.source !== null && typeof settings.source !== 'string')
        || (settings.generation_settings !== undefined && settings.generation_settings !== null
            && (typeof settings.generation_settings !== 'object' || Array.isArray(settings.generation_settings)))) {
        throw new JannyBrowserError('janny_private_capture_failed', 502);
    }
    const original = { selected_proxy_config_id: settings.selected_proxy_config_id };
    for (const key of ['source', 'generation_settings']) {
        if (Object.hasOwn(settings, key)) {
            original[key] = settings[key];
        }
    }
    const preset = {
        api_key: `sk-${crypto.randomBytes(36).toString('base64url')}`,
        api_url: `http://127.0.0.1:${crypto.randomInt(8001, 65001)}/v1/chat/completions`,
        model: 'gpt-4o',
        name: crypto.randomBytes(9).toString('base64url'),
        prompt_id: null,
        client_id: crypto.randomUUID(),
    };
    // Keep the original settings before the first mutation, including when a
    // request succeeds remotely but its response is lost. Never write to disk.
    const snapshot = { original, origin, profileId, clientId: preset.client_id, serverId: null, chatId: null };
    recovery.snapshot = snapshot;
    await captureRequest(page, snapshot, `${url}/proxy-configs`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(preset),
    });
    const after = await settingsRequest(page, url);
    const created = (Array.isArray(after?.proxy_configs) ? after.proxy_configs : [])
        .find((candidate) => candidate?.client_id === preset.client_id);
    if (created?.id === undefined || created?.id === null) {
        throw new JannyBrowserError('janny_private_capture_failed', 502);
    }
    snapshot.serverId = String(created.id);
    await captureRequest(page, snapshot, url, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ selected_proxy_config_id: snapshot.serverId }),
    });
    // Older accounts may reject these fields. Do not change fields whose
    // original value the settings response did not supply.
    if (Object.hasOwn(original, 'source')) {
        await captureRequest(page, snapshot, url, {
            method: 'PATCH',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ source: 'proxy' }),
        }).catch((error) => {
            if (error.code === 'janny_restore_failed') {
                throw error;
            }
        });
    }
    if (Object.hasOwn(original, 'generation_settings')) {
        await captureRequest(page, snapshot, url, {
            method: 'PATCH',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
                generation_settings: { ...(original.generation_settings ?? {}), context_length: 0 },
            }),
        }).catch((error) => {
            if (error.code === 'janny_restore_failed') {
                throw error;
            }
        });
    }
    return snapshot;
}

async function restoreCaptureMode(page, recovery) {
    const snapshot = recovery.snapshot;
    if (!snapshot) {
        return;
    }
    const url = `${snapshot.origin}/hampter/api-settings`;
    try {
        await captureRequest(page, snapshot, url, {
            method: 'PATCH',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(snapshot.original),
        });
        const restored = await settingsRequest(page, url);
        if (!restored?.settings || !Array.isArray(restored.proxy_configs)
            || Object.entries(snapshot.original).some(([key, value]) =>
                !Object.hasOwn(restored.settings, key) || !isDeepStrictEqual(restored.settings[key], value))) {
            throw new JannyBrowserError('janny_restore_failed', 502);
        }
        const preset = restored.proxy_configs.find((candidate) => candidate?.client_id === snapshot.clientId
            || (snapshot.serverId !== null && String(candidate?.id) === snapshot.serverId));
        if (preset) {
            if (preset.id === null || preset.id === undefined
                || String(restored.settings.selected_proxy_config_id) === String(preset.id)) {
                throw new JannyBrowserError('janny_restore_failed', 502);
            }
            await captureRequest(page, snapshot, `${url}/proxy-configs/${encodeURIComponent(preset.id)}`, { method: 'DELETE' });
        }
        if (snapshot.chatId !== null) {
            await captureRequest(page, snapshot, `${snapshot.origin}/hampter/chats/${encodeURIComponent(snapshot.chatId)}`, { method: 'DELETE' }).catch((error) => {
                // Chat removal remains best-effort, but never across accounts.
                if (error.code === 'janny_restore_failed') {
                    throw error;
                }
            });
            snapshot.chatId = null;
        }
        if (await captureProfileId(page, snapshot.origin) !== snapshot.profileId) {
            throw new JannyBrowserError('janny_restore_failed', 502);
        }
        recovery.snapshot = null;
    } catch {
        throw new JannyBrowserError('janny_restore_failed', 502);
    }
}

function characterOf(payload) {
    return payload?.character && typeof payload.character === 'object' ? payload.character : payload;
}

function text(value, max = 32768) {
    return typeof value === 'string' ? value.slice(0, max) : '';
}

/**
 * Two copies of one greeting can differ in line endings or in the whitespace
 * at the end of a line. That is not a second greeting.
 */
function greetingKey(value) {
    return value.replace(/\r\n?/g, '\n').split('\n').map((line) => line.trimEnd()).join('\n').trim();
}

/**
 * @param {unknown[]} values
 * @param {string[]} [excluded]
 * @returns {string[]}
 */
function uniqueGreetings(values, excluded = []) {
    const seen = new Set(excluded.map(greetingKey));
    const greetings = [];
    for (const value of values) {
        const greeting = text(value).trim();
        const key = greetingKey(greeting);
        if (key === '' || seen.has(key)) {
            continue;
        }
        seen.add(key);
        greetings.push(greeting);
    }
    return greetings;
}

/**
 * JanitorAI lists a character's greetings in slots. On a card that hides its
 * definition the first slot comes back empty while the later intros keep
 * their own slots, so the list must not be compacted: that would move the
 * second intro into the first message. The legacy `first_message` carries the
 * same greeting as the first slot, so it only ever fills an empty first slot
 * and is never added as another alternate.
 *
 * @param {any} meta character metadata from /hampter/characters/:id
 * @returns {{ first: string, alternates: string[], missingFirstSlot: boolean }}
 */
export function extractGreetings(meta) {
    const slots = Array.isArray(meta?.first_messages) ? meta.first_messages : [];
    const extra = Array.isArray(meta?.alternate_greetings) ? meta.alternate_greetings : [];
    const legacy = text(meta?.first_message).trim();
    const first = slots.length > 0 ? text(slots[0]).trim() || legacy : legacy;
    const alternates = uniqueGreetings([...slots.slice(1), ...extra], [first]);
    return {
        first,
        alternates,
        missingFirstSlot: first === '' && (slots.length > 0 || alternates.length > 0),
    };
}

export function buildPublicCard(meta) {
    const greetings = extractGreetings(meta);
    const personality = text(meta?.personality).trim();
    const scenario = text(meta?.scenario).trim();
    if (!meta?.showdefinition || (personality === '' && scenario === '')) {
        throw new JannyBrowserError('janny_private_card_unsupported', 422);
    }

    const name = text(meta?.name, 200).trim() || 'Unnamed';
    const chatName = text(meta?.chat_name, 200).trim();

    return {
        spec: 'chara_card_v2',
        spec_version: '2.0',
        data: {
            name,
            ...(chatName && chatName !== name ? { nickname: chatName } : {}),
            description: personality,
            personality: '',
            scenario,
            first_mes: greetings.first,
            mes_example: text(meta?.example_dialogs),
            creator_notes: text(meta?.description),
            system_prompt: text(meta?.system_prompt),
            post_history_instructions: text(meta?.post_history_instructions),
            alternate_greetings: greetings.alternates,
            tags: Array.isArray(meta?.custom_tags)
                ? meta.custom_tags.filter((tag) => typeof tag === 'string').slice(0, 32)
                : [],
            creator: text(meta?.creator_name ?? meta?.creator ?? meta?.user?.username, 200),
            character_version: '',
            extensions: {},
        },
    };
}

function messageContent(message) {
    if (typeof message?.content === 'string') {
        return message.content;
    }
    if (Array.isArray(message?.content)) {
        return message.content
            .map((part) => typeof part === 'string' ? part : part?.text)
            .filter((part) => typeof part === 'string')
            .join('');
    }
    return '';
}

function systemContent(payload) {
    const messages = Array.isArray(payload?.messages) ? payload.messages : [];
    const message = messages.find((candidate) => candidate?.role === 'system') ?? messages[0];
    return messageContent(message);
}

// Pronouns a persona might be called that also appear as ordinary words.
const UNSAFE_PERSONA_NAMES = new Set(['i', 'me', 'you', 'your', 'we', 'he', 'she', 'it', 'they']);

function usablePersonaName(value, characterName) {
    const name = text(value, 200).trim();
    if (name.length < 2 || name.length > 80 || /[{}<>\n]/.test(name)) {
        return '';
    }
    const folded = name.toLocaleLowerCase();
    if (UNSAFE_PERSONA_NAMES.has(folded) || folded === characterName.trim().toLocaleLowerCase()) {
        return '';
    }
    return name;
}

/**
 * JanitorAI sends the probe message as 'Persona: .', so the user turns of the
 * captured prompt name the persona the site put in place of {{user}}.
 */
function personaNamesFromCapture(payload) {
    return (Array.isArray(payload?.messages) ? payload.messages : [])
        .filter((message) => message?.role === 'user')
        .map((message) => messageContent(message).match(/^\s*([^\n:]{2,80}?)\s*:\s*\.\s*$/u)?.[1] ?? '')
        .filter(Boolean);
}

function escapeRegExp(value) {
    return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * JanitorAI builds the proxy prompt with {{user}} already swapped for the
 * importer's persona name, so a captured definition would otherwise carry
 * that name in place of the macro.
 */
export function restoreUserMacro(value, personaNames, characterName = '') {
    if (typeof value !== 'string' || value === '') {
        return typeof value === 'string' ? value : '';
    }
    const names = [...new Set((Array.isArray(personaNames) ? personaNames : [])
        .map((name) => usablePersonaName(name, characterName))
        .filter(Boolean))]
        .sort((a, b) => b.length - a.length);
    return names.reduce((result, name) => result.replace(
        new RegExp(`(?<![\\p{L}\\p{N}_])${escapeRegExp(name)}(?![\\p{L}\\p{N}_])`, 'gu'),
        '{{user}}',
    ), value);
}

function withoutUserPersona(value) {
    return value.replace(/<User\s*Persona>[\s\S]*?<\/User\s*Persona>/gi, '').trim();
}

function cardTextFromCapture(payload) {
    const content = systemContent(payload);
    const pattern = /<([^<>\n]*?)Persona>([\s\S]*?)<\/[^<>\n]*?Persona>/gi;
    let match;
    while ((match = pattern.exec(content)) !== null) {
        if (/^user(?:\s*persona)?$/i.test(match[1].trim())) {
            continue;
        }
        return {
            name: match[1].replace(/['’]s\s*$/i, '').trim(),
            text: match[2].trim(),
        };
    }
    return null;
}

function taggedText(payload, tag) {
    const match = systemContent(payload).match(new RegExp(`<${tag}>([\\s\\S]*?)<\\/${tag}>`, 'i'));
    return match ? match[1].trim() : '';
}

function assistantText(payload) {
    const message = (Array.isArray(payload?.messages) ? payload.messages : [])
        .find((candidate) => candidate?.role === 'assistant' && messageContent(candidate).trim() !== '');
    return message ? messageContent(message).trim() : '';
}

export function buildPrivateCard(payload, meta, { personaNames = [], chatGreeting = '' } = {}) {
    const captured = cardTextFromCapture(payload);
    if (!captured?.text) {
        throw new JannyBrowserError('janny_private_capture_failed', 502);
    }
    const name = text(meta?.name, 200).trim() || captured.name || 'Unnamed';
    const chatName = text(meta?.chat_name, 200).trim();
    const rpName = chatName || name;
    const names = [...personaNames, ...personaNamesFromCapture(payload)];
    const fromCapture = (value) => restoreUserMacro(withoutUserPersona(value), names, rpName);
    const metaGreetings = extractGreetings(meta);
    const firstMessage = metaGreetings.first
        || fromCapture(typeof chatGreeting === 'string' ? chatGreeting : '')
        || fromCapture(assistantText(payload));
    // A card that hides its definition leaves its first greeting slot empty.
    // The capture chat or prompt usually still shows the greeting. Without it
    // the card would quietly open on the second intro, so refuse it instead.
    if (metaGreetings.missingFirstSlot && firstMessage === '') {
        throw new JannyBrowserError('janny_private_capture_failed', 502,
            'JanitorAI left the first greeting empty and the capture did not show it');
    }
    return {
        spec: 'chara_card_v2',
        spec_version: '2.0',
        data: {
            name,
            ...(chatName && chatName !== name ? { nickname: chatName } : {}),
            description: fromCapture(captured.text),
            personality: '',
            scenario: text(meta?.scenario) || fromCapture(taggedText(payload, 'Scenario')),
            first_mes: firstMessage,
            mes_example: text(meta?.example_dialogs) || fromCapture(taggedText(payload, 'Example')),
            creator_notes: text(meta?.description),
            system_prompt: '',
            post_history_instructions: '',
            alternate_greetings: uniqueGreetings(metaGreetings.alternates, [firstMessage]),
            tags: Array.isArray(meta?.custom_tags)
                ? meta.custom_tags.filter((tag) => typeof tag === 'string').slice(0, 32)
                : [],
            creator: text(meta?.creator_name ?? meta?.creator ?? meta?.user?.username, 200),
            character_version: '',
            extensions: {},
        },
    };
}

async function capturedResponseBody(response) {
    try {
        return await response.json();
    } catch {
        const raw = await response.text().catch(() => '');
        const start = raw.indexOf('{');
        const end = raw.lastIndexOf('}');
        if (start < 0 || end <= start) {
            return null;
        }
        try {
            return JSON.parse(raw.slice(start, end + 1));
        } catch {
            return null;
        }
    }
}

async function sendMessage(page, message) {
    const inputs = ['textarea[placeholder]', 'form textarea', 'textarea', 'div[contenteditable="true"]'];
    const deadline = Date.now() + 15000;
    let input = null;
    while (Date.now() < deadline && !input) {
        for (const selector of inputs) {
            const candidate = page.locator(selector).last();
            if (await candidate.count() > 0 && await candidate.isVisible().catch(() => false)) {
                input = candidate;
                break;
            }
        }
        if (!input) {
            await page.waitForTimeout(300);
        }
    }
    if (!input) {
        throw new JannyBrowserError('janny_private_capture_failed', 502);
    }

    await input.click();
    if (await input.getAttribute('contenteditable') === 'true') {
        await input.evaluate((element) => { element.textContent = ''; });
        await page.keyboard.insertText(message);
    } else {
        await input.fill(message);
    }

    const buttons = [
        'button[aria-label*="send" i]',
        'button[class*="sendButton" i]',
        'button[type="submit"]',
    ];
    for (const selector of buttons) {
        const button = page.locator(selector).last();
        if (await button.count() > 0 && await button.isVisible().catch(() => false)
            && await button.isEnabled().catch(() => false)) {
            await button.click();
            return;
        }
    }
    await input.press('Enter');
}

async function createChat(page, id, snapshot) {
    const data = await captureRequest(page, snapshot, `${snapshot.origin}/hampter/chats`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ character_id: id }),
    });
    return data?.id === null || data?.id === undefined ? null : String(data.id);
}

function chatMessageId(candidate) {
    const value = candidate?.id;
    if (typeof value !== 'number' && (typeof value !== 'string' || value.trim() === '')) {
        return null;
    }
    const id = Number(value);
    return Number.isFinite(id) ? id : null;
}

function chatMessageTime(candidate) {
    const value = candidate?.created_at ?? candidate?.createdAt;
    if (typeof value !== 'number' && (typeof value !== 'string' || value.trim() === '')) {
        return null;
    }
    const time = new Date(value).getTime();
    return Number.isFinite(time) ? time : null;
}

/**
 * The entry whose number is smallest. Entries without a number never win,
 * and a tie goes to the entry listed last.
 */
function earliestOf(candidates, read) {
    let chosen = null;
    let best = null;
    for (const candidate of candidates) {
        const value = read(candidate);
        if (value === null || (best !== null && value > best)) {
            continue;
        }
        chosen = candidate;
        best = value;
    }
    return chosen;
}

/**
 * A new JanitorAI chat opens with the character's first greeting already in
 * it. On a card which hides its definition the character payload leaves the
 * first greeting out, so this message is where it can still be read. The
 * chat payload lists messages newest first.
 *
 * @param {any} chat response of /hampter/chats/:id
 * @returns {string} the greeting, or an empty string when the chat has none
 */
export function chatFirstMessage(chat) {
    const bots = (Array.isArray(chat?.chatMessages) ? chat.chatMessages : [])
        .filter((candidate) => candidate?.is_bot === true && typeof candidate?.message === 'string' && candidate.message.trim() !== '');
    const main = bots.filter((candidate) => candidate?.is_main === true);
    const greetings = main.length > 0 ? main : bots;
    const greeting = earliestOf(greetings, chatMessageId)
        ?? earliestOf(greetings, chatMessageTime)
        ?? greetings[greetings.length - 1];
    return greeting?.message.trim() ?? '';
}

/**
 * The capture chat is read once for the two things it knows better than the
 * character payload: the persona JanitorAI applied, which is the name it put
 * in place of {{user}}, and the greeting it opened with. Both only refine the
 * import, so the lookup fails quietly unless the visible login changed.
 */
async function chatCaptureDetails(page, chatId, snapshot) {
    try {
        const chat = await withTimeout(captureRequest(page, snapshot, `${snapshot.origin}/hampter/chats/${encodeURIComponent(chatId)}`));
        return {
            personaNames: (Array.isArray(chat?.personas) ? chat.personas : [])
                .map((persona) => persona?.name)
                .filter((name) => typeof name === 'string'),
            firstMessage: chatFirstMessage(chat),
        };
    } catch (error) {
        if (error?.code === 'janny_restore_failed') {
            throw error;
        }
        return { personaNames: [], firstMessage: '' };
    }
}

/**
 * A creator who turns proxies off limits the card to JanitorAI's own models,
 * so the capture, which reads the prompt a proxy would receive, can never see
 * it. Refusing first leaves the account settings and chat list untouched.
 */
export function assertCardCapturable(meta) {
    if (meta?.allow_proxy === false) {
        throw new JannyBrowserError('janny_proxy_disabled', 422);
    }
}

async function capturePrivateCard(page, origin, id, meta, recovery) {
    assertCardCapturable(meta);
    try {
        const snapshot = await enterCaptureMode(page, origin, recovery);
        const chatId = await createChat(page, id, snapshot);
        snapshot.chatId = chatId;
        if (!chatId) {
            throw new JannyBrowserError('janny_private_capture_failed', 502);
        }
        await visit(page, origin, `/chats/${encodeURIComponent(chatId)}`);
        const [response] = await Promise.all([
            page.waitForResponse((response) => response.url().includes('/generateAlpha')
                && response.request().method() === 'POST', { timeout: 120000 }),
            sendMessage(page, '.'),
        ]);
        const payload = await withTimeout(capturedResponseBody(response));
        const { personaNames, firstMessage } = await chatCaptureDetails(page, chatId, snapshot);
        return buildPrivateCard(payload, meta, { personaNames, chatGreeting: firstMessage });
    } catch (error) {
        if (error instanceof JannyBrowserError) {
            throw error;
        }
        throw new JannyBrowserError('janny_private_capture_failed', 502, error?.message);
    } finally {
        await restoreCaptureMode(page, recovery);
    }
}

/**
 * @param {{ profileDir?: string, launchContext?: typeof openPersistentContext, fetchAvatar?: typeof nodeFetch, now?: () => number, sessionWaitMs?: number }} [options]
 */
export function createJannyBrowser({
    profileDir: configuredProfileDir,
    launchContext = openPersistentContext,
    fetchAvatar = nodeFetch,
    now = Date.now,
    sessionWaitMs = SESSION_WAIT_MS,
} = {}) {
    const directory = path.resolve(configuredProfileDir || profileDir());
    const frontpageCache = new Map();
    let context = null;
    let starting = null;
    let closing = null;
    let stopped = false;
    let preferredOrigin = JANITOR_ORIGIN;
    const recovery = { snapshot: null };
    // ponytail: one persistent page is shared by the browser bridge; serialize
    // navigation and capture until a multi-page pool is actually needed.
    let operationTail = Promise.resolve();

    function exclusive(operation) {
        const run = operationTail.then(() => {
            if (stopped) {
                throw new JannyBrowserError('janny_browser_unavailable', 503);
            }
            return operation();
        });
        operationTail = run.catch(() => {});
        return run;
    }

    async function ensureContext() {
        if (stopped) {
            throw new JannyBrowserError('janny_browser_unavailable', 503);
        }
        if (context) {
            return context;
        }
        if (starting) {
            return starting;
        }
        starting = launchContext(directory)
            .then(async (opened) => {
                if (stopped) {
                    await withTimeout(opened.close(), CLOSE_TIMEOUT_MS).catch(() => {});
                    throw new JannyBrowserError('janny_browser_unavailable', 503);
                }
                context = opened;
                starting = null;
                opened.on?.('close', () => {
                    if (context === opened) {
                        context = null;
                    }
                });
                return opened;
            })
            .catch((error) => {
                starting = null;
                throw error;
            });
        return starting;
    }

    async function restorePending(opened) {
        if (!recovery.snapshot) return;
        const { origin } = recovery.snapshot;
        const page = await pageFor(opened, origin);
        try {
            if (pageOrigin(page) !== origin) await visit(page, origin);
            await restoreCaptureMode(page, recovery);
        } catch {
            throw new JannyBrowserError('janny_restore_failed', 502);
        }
    }

    async function readFromOrigins(first, read) {
        const opened = await ensureContext();
        await restorePending(opened);
        let failure;
        for (const origin of [first, ...ORIGINS.filter((candidate) => candidate !== first)]) {
            try {
                const page = await pageFor(opened, origin);
                const value = await read(page, origin);
                preferredOrigin = origin;
                return { page, origin, value };
            } catch (error) {
                if (error?.code === 'janny_restore_failed') throw error;
                if (!failure || (error?.code === 'janny_login_required' && failure.code !== error.code)) {
                    failure = error;
                    // If the primary was unreachable but the backup just needs a login,
                    // open that login rather than sending the admin to the broken site.
                    if (error?.code === 'janny_login_required') preferredOrigin = origin;
                }
            }
        }
        if (failure instanceof JannyBrowserError) throw failure;
        throw new JannyBrowserError('janny_browser_request_failed', 502, failure?.message);
    }

    async function status(onlyOrigin) {
        const result = { ready: Boolean(context), loggedIn: false };
        if (context) {
            try {
                const read = async (page, origin) => {
                    if (pageOrigin(page) !== origin) await visit(page, origin);
                    const profile = await jsonFromPage(page, `${origin}/hampter/profiles/mine`);
                    if (profile === null) throw new JannyBrowserError('janny_login_required', 401);
                };
                if (onlyOrigin) {
                    await read(await pageFor(context, onlyOrigin), onlyOrigin);
                    await restorePending(context);
                } else {
                    await readFromOrigins(preferredOrigin, read);
                }
                result.loggedIn = true;
            } catch (error) {
                if (!(error instanceof JannyBrowserError) || error.code !== 'janny_login_required') {
                    result.code = 'janny_browser_request_failed';
                }
            }
        }
        return {
            ...result,
            restorePending: recovery.snapshot !== null,
            ...(recovery.snapshot ? { code: 'janny_restore_failed' } : {}),
        };
    }

    return Object.freeze({
        async capability() {
            return browserCapability();
        },

        async status() {
            return exclusive(status);
        },

        async login() {
            frontpageCache.clear();
            return exclusive(async () => {
                if (recovery.snapshot) {
                    // Re-authentication must remain possible if a restore lost its session.
                    const { origin } = recovery.snapshot;
                    const page = await pageFor(await ensureContext(), origin);
                    await visit(page, origin, '/login').catch(() => {});
                    return status(origin);
                }
                try {
                    const { origin } = await readFromOrigins(preferredOrigin, (page, host) => visit(page, host, '/login'));
                    return status(origin);
                } catch (error) {
                    return { ready: Boolean(context), loggedIn: false, restorePending: Boolean(recovery.snapshot), code: error.code };
                }
            });
        },

        async logout() {
            frontpageCache.clear();
            return exclusive(async () => {
                const opened = await ensureContext();
                // Restore while credentials still exist. A failed restore must
                // not discard the only session that can retry it.
                await restorePending(opened);
                try {
                    try {
                        await withTimeout((async () => {
                            await opened.setOffline(true);
                            await Promise.all(opened.pages().map((page) => page.goto('about:blank', { timeout: 15000 })));
                            // Include JanitorAI explicitly: a newly opened saved
                            // profile need not have visited the origin this run.
                            await opened.setStorageState({
                                cookies: [],
                                origins: ORIGINS.map((origin) => ({ origin, localStorage: [] })),
                            });
                        })());
                    } finally {
                        await withTimeout(opened.close(), CLOSE_TIMEOUT_MS);
                    }
                } catch {
                    throw new JannyBrowserError('janny_browser_request_failed', 502);
                }
                preferredOrigin = JANITOR_ORIGIN;
                return { ready: false, loggedIn: false, restorePending: false };
            });
        },

        async fetchCard(rawUrl) {
            return exclusive(async () => {
                const parsed = parseJannyUrl(rawUrl);
                if (!parsed) {
                    throw new JannyBrowserError('bad_import_url', 400);
                }
                const first = new URL(parsed.url).origin === JANITOR_BACKUP_ORIGIN ? JANITOR_BACKUP_ORIGIN : preferredOrigin;
                const id = encodeURIComponent(parsed.id);
                const { page, origin, value: meta } = await readFromOrigins(first, async (tab, host) => {
                    await visit(tab, host, `/characters/${id}`);
                    const character = characterOf(await jsonFromPage(tab, `${host}/hampter/characters/${id}`));
                    if (text(character?.id).toLowerCase() !== parsed.id.toLowerCase()) {
                        throw new JannyBrowserError('janny_card_unavailable', 502, 'JanitorAI character was missing');
                    }
                    return character;
                });
                // The portrait is fetched first: the private capture below
                // navigates away from the character page.
                const avatarUrl = resolveAvatarUrl(meta, await renderedAvatarSrc(page));
                const avatarPng = avatarUrl ? await avatarPngFrom(page, avatarUrl, fetchAvatar) : null;
                return {
                    id: parsed.id,
                    card: meta?.showdefinition && (text(meta?.personality).trim() !== '' || text(meta?.scenario).trim() !== '')
                        ? buildPublicCard(meta)
                        : await capturePrivateCard(page, origin, parsed.id, meta, recovery),
                    avatarPng,
                };
            });
        },

        async frontpage(section = 'popular', mode = 'all', pageNumber = 1) {
            if (!FRONTPAGE_SECTIONS.includes(section) || !['all', 'sfw'].includes(mode)
                || !Number.isSafeInteger(pageNumber) || pageNumber < 1 || pageNumber > FRONTPAGE_MAX_PAGE) {
                throw new Error('Unsupported public JanitorAI filter.');
            }
            // Beau and BotSearcher read the same lists; one shared copy keeps
            // the signed-in browser from hitting JanitorAI for every viewer.
            const key = `${section}:${mode}:${pageNumber}`;
            const cached = frontpageCache.get(key);
            if (cached && now() - cached.at < FRONTPAGE_CACHE_MS) {
                return cached.value;
            }
            const value = exclusive(async () => {
                const query = new URLSearchParams({ page: String(pageNumber), language: 'en', mode, count_mode: 'bounded', include_top_custom_tags: 'false' });
                query.set(section.startsWith('trending') ? 'special_mode' : 'sort', section);
                const { origin, value: payload } = await readFromOrigins(preferredOrigin, async (page, host) => {
                    if (pageOrigin(page) !== host) await visit(page, host, '', LIST_IO_TIMEOUT_MS);
                    await awaitSignedInSession(page, host, { now, waitMs: sessionWaitMs });
                    const list = await jsonFromPage(page, `${host}/hampter/characters?${query}`, {}, { timeoutMs: LIST_IO_TIMEOUT_MS });
                    if (!Array.isArray(list?.data)) throw new JannyBrowserError('janny_card_unavailable', 502, 'JanitorAI list was missing');
                    return list;
                });
                return { ...payload, origin };
            });
            const entry = { at: now(), value };
            frontpageCache.delete(key);
            frontpageCache.set(key, entry);
            while (frontpageCache.size > FRONTPAGE_CACHE_ENTRIES) {
                frontpageCache.delete(frontpageCache.keys().next().value);
            }
            value.catch(() => {
                if (frontpageCache.get(key) === entry) {
                    frontpageCache.delete(key);
                }
            });
            return value;
        },

        async close() {
            if (!closing) {
                stopped = true;
                closing = (async () => {
                    // Allow capture cleanup briefly, then close out of queue so
                    // a stalled page cannot prevent server shutdown.
                    await withTimeout((async () => {
                        await operationTail;
                        if (context && recovery.snapshot) {
                            await restorePending(context);
                        }
                    })(), CLOSE_TIMEOUT_MS).catch(() => {});
                    const opened = context;
                    context = null;
                    await withTimeout(opened?.close(), CLOSE_TIMEOUT_MS).catch(() => {});
                    if (recovery.snapshot) {
                        console.warn('[BotSearcher] JanitorAI settings were not restored (janny_restore_failed); check the settings in JanitorAI before another private import');
                    }
                })();
            }
            return closing;
        },
    });
}

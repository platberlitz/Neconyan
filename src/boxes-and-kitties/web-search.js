/**
 * Pre-generation web search for Boxes & Kitties (M4.3).
 *
 * Reuses Neconyan's shared Scratchpad web search stack read-only:
 * - Reads `<root>/scratchpad/web-search.json` via `readWebSearchLocked`
 *   inside a read-only roleplay account lease; never modifies it.
 * - Campaign opt-in mode: `'off' | 'auto' | 'always'`, default `'off'` so
 *   zero surprise outbound requests ever leave the server.
 * - Plans safe queries strictly from public scene/world/action fields,
 *   scrubbing any persona text, private card text, credentials, or paths.
 * - Executes bounded searches via `planWebSearch` and `performWebSearch`
 *   with timeout/size caps, and formats untrusted evidence via
 *   `buildWebSearchPrompt`, `webSearchAcknowledgement`, and `webSearchMetadata`
 *   for injection strictly below immutable Hard Rules.
 */

import fs from 'node:fs';
import path from 'node:path';

import { roleplayAccountBase, roleplayAccountStamp, withRoleplayAccount } from '../roleplay-store.js';
import {
    normaliseSearchUrl,
    plainSearchText,
    webSearchQuery,
} from '../scratchpad/web-search-record.js';
import { decideWebSearch } from './decision-sites.js';

let scratchpadWebSearchPromise = null;

async function loadScratchpadWebSearch() {
    if (!scratchpadWebSearchPromise) {
        scratchpadWebSearchPromise = import('../scratchpad/web-search.js');
    }
    return scratchpadWebSearchPromise;
}

function defaultOffWebSearchConfig() {
    return {
        version: 1,
        revision: 0,
        provider: 'off',
        searxngUrl: '',
        customUrl: '',
        customHeader: '',
        results: 5,
    };
}

function hasScratchpadWebSearchFile(directories) {
    if (!directories || !directories.root) return false;
    try {
        return fs.existsSync(path.join(directories.root, 'scratchpad', 'web-search.json'));
    } catch {
        return false;
    }
}

export const WEB_SEARCH_MODES = Object.freeze(['off', 'auto', 'always']);
export const DEFAULT_WEB_SEARCH_TIMEOUT_MS = 8_000;
export const MAX_BK_WEB_RESULTS = 5;
export const MAX_BK_QUERY_CHARS = 160;
export const MAX_BK_WEB_EVIDENCE_CHARS = 1450;

const ELIGIBLE_STEPS = new Set(['opening', 'turn', 'epilogue', 'worldgen']);

const SECRET_PATTERNS = [
    /\bsk-[A-Za-z0-9_-]{8,}\b/g,
    /\b(?:pk|rk|ak|ghp|gho|github_pat|xox[baprs])_[A-Za-z0-9_-]{8,}\b/gi,
    /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}\b/gi,
    /\b(?:api[_-]?key|secret|token|password|passwd|auth)\s*[:=]\s*\S+/gi,
    /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,
    /(?:^|\s)(?:\/(?:home|srv|etc|var|Users|tmp)\/\S+|[A-Za-z]:\\\S+)/g,
    /https?:\/\/\S+/gi,
];

const DETERMINISTIC_REFERENCE_CUE = /\b(?:what is|how does|how do|history of|historical|century|medieval|victorian|renaissance|ancient|mythology|folklore|alchemy|astronomy|nautical|sailing|botany|herbal|anatomy|medicine|architecture|cuisine|physics|chemistry|geology|geography|meteorology|engineering|forensics|law|treaty|museum|real[- ]world|factual|reference)\b/i;

/** Test-only overrides; never exposed to HTTP routes. */
let testSearchOverrides = null;

export const webSearchTesting = Object.freeze({
    setOverrides(overrides) {
        testSearchOverrides = overrides && typeof overrides === 'object' ? { ...overrides } : null;
    },
    reset() {
        testSearchOverrides = null;
    },
});

export function normalizeWebSearchMode(value) {
    if (value === true) return 'auto';
    if (value === false || value == null) return 'off';
    const text = String(value).trim().toLowerCase();
    return WEB_SEARCH_MODES.includes(text) ? text : 'off';
}

const VALID_PROVIDERS = new Set(['off', 'brave', 'searxng', 'nanogpt', 'exa', 'tavily', 'custom']);

function readPlainWebSearchFile(directories) {
    const file = path.join(directories.root, 'scratchpad', 'web-search.json');
    try {
        const stat = fs.lstatSync(file);
        if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 64 * 1024) return defaultOffWebSearchConfig();
        const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (!parsed || typeof parsed !== 'object' || !VALID_PROVIDERS.has(parsed.provider)) {
            return defaultOffWebSearchConfig();
        }
        const results = Number.isInteger(parsed.results) && parsed.results >= 1 && parsed.results <= 10
            ? parsed.results
            : 5;
        return {
            version: 1,
            revision: Number.isSafeInteger(parsed.revision) && parsed.revision >= 0 ? parsed.revision : 0,
            provider: parsed.provider,
            searxngUrl: typeof parsed.searxngUrl === 'string' ? parsed.searxngUrl.trim() : '',
            customUrl: typeof parsed.customUrl === 'string' ? parsed.customUrl.trim() : '',
            customHeader: typeof parsed.customHeader === 'string' ? parsed.customHeader.trim() : '',
            results,
        };
    } catch {
        return defaultOffWebSearchConfig();
    }
}

/**
 * Read `<root>/scratchpad/web-search.json` read-only using Neconyan's
 * roleplay account lease and `readWebSearchLocked` when the protected store is
 * bootstrapped, falling back to a bounded read-only file read for unbootstrapped
 * local directories. Never creates or writes any file in the Scratchpad store.
 */
export async function readAccountWebSearchConfig(directories) {
    if (!hasScratchpadWebSearchFile(directories)) return defaultOffWebSearchConfig();
    try {
        const base = roleplayAccountBase(directories);
        if (base) {
            const sws = await loadScratchpadWebSearch();
            return withRoleplayAccount(base, roleplayAccountStamp(base), lease => sws.readWebSearchLocked(lease));
        }
        return readPlainWebSearchFile(directories);
    } catch {
        return defaultOffWebSearchConfig();
    }
}

/** Public, secret-free readiness snapshot for Setup and Table Studio. */
export async function getWebSearchStatus(directories) {
    if (!hasScratchpadWebSearchFile(directories)) {
        return {
            provider: 'off',
            configured: false,
            ready: false,
            results: MAX_BK_WEB_RESULTS,
            message: 'Web search is turned off in Neconyan settings.',
        };
    }
    const config = await readAccountWebSearchConfig(directories);
    const provider = config.provider ?? 'off';
    if (provider === 'off') {
        return {
            provider: 'off',
            configured: false,
            ready: false,
            results: Math.min(MAX_BK_WEB_RESULTS, Math.max(1, Number(config.results) || 5)),
            message: 'Web search is turned off in Neconyan settings.',
        };
    }
    const sws = await loadScratchpadWebSearch();
    const readiness = sws.webSearchReadiness(directories, config);
    const ready = Boolean(provider !== 'off' && readiness?.configured);
    return {
        provider,
        configured: ready,
        ready,
        results: Math.min(MAX_BK_WEB_RESULTS, Math.max(1, Number(config.results) || 5)),
        message: ready
            ? ''
            : String(readiness?.message || 'Web search is turned off in Neconyan settings.'),
    };
}

function escapeRegExp(text) {
    return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function collectPrivateTokens(persona, privateTexts = []) {
    const tokens = new Set();
    const addPhrase = (value) => {
        const text = String(value ?? '').trim();
        if (text.length >= 3) tokens.add(text);
        for (const word of text.split(/[^A-Za-z0-9_-]+/)) {
            if (word.length >= 5) tokens.add(word);
        }
    };
    if (persona && typeof persona === 'object') {
        addPhrase(persona.name);
        addPhrase(persona.title);
        addPhrase(persona.description);
        addPhrase(persona.notes);
    } else if (typeof persona === 'string') {
        addPhrase(persona);
    }
    for (const item of Array.isArray(privateTexts) ? privateTexts : []) {
        addPhrase(item);
    }
    return [...tokens].sort((a, b) => b.length - a.length);
}

/**
 * Scrub persona details, private card text, credentials, emails, URLs, and
 * filesystem paths out of any candidate query string.
 */
export function scrubQueryText(raw, { persona = null, privateTexts = [] } = {}) {
    let text = String(raw ?? '');
    for (const pattern of SECRET_PATTERNS) {
        text = text.replace(pattern, ' ');
    }
    const privateTokens = collectPrivateTokens(persona, privateTexts);
    for (const token of privateTokens) {
        text = text.replace(new RegExp(escapeRegExp(token), 'gi'), ' ');
    }
    text = plainSearchText(text, MAX_BK_QUERY_CHARS * 2)
        .replace(/[<>{}[\]|`"]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    return webSearchQuery(text.slice(0, MAX_BK_QUERY_CHARS));
}

/**
 * Build a safe, concise search query strictly from public non-private scene
 * fields. Persona, secrets, and private card data are never inputs and are
 * actively scrubbed if echoed in any scene label.
 */
export function buildSafeSearchQuery({
    genre = '',
    sceneTitle = '',
    location = '',
    chosenLabel = '',
    spoken = '',
    world = null,
    persona = null,
    privateTexts = [],
    topicHint = '',
} = {}) {
    const scrub = (value) => scrubQueryText(value, { persona, privateTexts });
    const parts = [];
    const seen = new Set();
    const push = (value, maxLen = 70) => {
        const cleaned = scrub(value).slice(0, maxLen).trim();
        if (!cleaned) return;
        const lower = cleaned.toLowerCase();
        if (seen.has(lower)) return;
        seen.add(lower);
        parts.push(cleaned);
    };

    if (topicHint) push(topicHint, 90);
    // Use public scene/location/action/genre cues only. Never persona or private notes.
    push(location, 50);
    push(sceneTitle, 50);
    if (spoken && DETERMINISTIC_REFERENCE_CUE.test(String(spoken))) {
        push(spoken, 75);
    } else if (chosenLabel) {
        push(chosenLabel, 55);
    }
    if (parts.length < 2 && genre) push(genre, 40);
    if (!parts.length && world?.title) push(world.title, 60);

    const combined = webSearchQuery(parts.join(' ').slice(0, MAX_BK_QUERY_CHARS));
    return combined;
}

/**
 * Deterministic fallback gate for 'auto' mode when Jev J8 is unavailable or
 * disabled. Fires only on concrete real-world factual/reference cues so
 * ordinary fictional scenes do not issue surprise searches.
 */
export function shouldRunWebSearchDeterministic({ sceneTitle = '', location = '', chosenLabel = '', spoken = '' } = {}) {
    const text = [sceneTitle, location, chosenLabel, spoken]
        .filter(Boolean)
        .join(' ')
        .trim();
    if (!text) return { run: false, reason: 'empty' };
    if (DETERMINISTIC_REFERENCE_CUE.test(text)) return { run: true, reason: 'reference_cue' };
    return { run: false, reason: 'no_reference_cue' };
}

function stripOuterWebTag(prompt) {
    return String(prompt ?? '')
        .replace(/^\s*<web_search_results>\s*/i, '')
        .replace(/\s*<\/web_search_results>\s*$/i, '')
        .trim();
}

/**
 * Run pre-generation web search for a Boxes & Kitties scene if opted in.
 * Returns untrusted evidence entries (for injection strictly below Hard Rules)
 * and clean public source citations. Always degrades gracefully on error,
 * timeout, or unconfigured provider.
 */
export async function searchForScene({
    mode = 'off',
    step = 'turn',
    directories = null,
    genre = '',
    sceneTitle = '',
    location = '',
    chosenLabel = '',
    spoken = '',
    world = null,
    persona = null,
    privateTexts = [],
    decision = null,
    signal = null,
    fetch = undefined,
    timeoutMs = DEFAULT_WEB_SEARCH_TIMEOUT_MS,
    allowPrivate = undefined,
    lookupAddresses = undefined,
} = {}) {
    const effectiveMode = normalizeWebSearchMode(mode);
    if (effectiveMode === 'off') {
        return { ran: false, ok: false, reason: 'mode_off', entries: [], sources: [], acknowledgement: null, metadata: null };
    }
    if (!ELIGIBLE_STEPS.has(step)) {
        return { ran: false, ok: false, reason: 'step_ineligible', entries: [], sources: [], acknowledgement: null, metadata: null };
    }

    if (!hasScratchpadWebSearchFile(directories)) {
        return {
            ran: false,
            ok: false,
            reason: 'provider_off',
            error: 'Web search is turned off in Neconyan settings.',
            entries: [],
            sources: [],
            acknowledgement: null,
            metadata: null,
        };
    }

    const config = await readAccountWebSearchConfig(directories);
    const sws = await loadScratchpadWebSearch();
    const readiness = sws.webSearchReadiness(directories, config);
    if (config.provider === 'off' || !readiness?.configured) {
        return {
            ran: false,
            ok: false,
            reason: 'provider_off',
            error: String(readiness?.message || 'Web search is turned off in Neconyan settings.'),
            entries: [],
            sources: [],
            acknowledgement: null,
            metadata: null,
        };
    }

    let gateReason = 'always';
    if (effectiveMode === 'auto') {
        const safeScene = scrubQueryText(sceneTitle, { persona, privateTexts });
        const safeLocation = scrubQueryText(location, { persona, privateTexts });
        const safeAction = scrubQueryText(chosenLabel, { persona, privateTexts });
        const safeSpoken = scrubQueryText(spoken, { persona, privateTexts });
        const j8 = await decideWebSearch(decision, {
            genre: scrubQueryText(genre, { persona, privateTexts }),
            sceneTitle: safeScene,
            location: safeLocation,
            chosenLabel: safeAction,
            spoken: safeSpoken,
            signal,
        });
        if (j8.ok) {
            if (!j8.shouldSearch) {
                return { ran: false, ok: false, reason: 'jev_skipped', entries: [], sources: [], acknowledgement: null, metadata: null };
            }
            gateReason = 'jev_j8';
        } else {
            const det = shouldRunWebSearchDeterministic({
                sceneTitle: safeScene,
                location: safeLocation,
                chosenLabel: safeAction,
                spoken: safeSpoken,
            });
            if (!det.run) {
                return { ran: false, ok: false, reason: 'deterministic_skipped', entries: [], sources: [], acknowledgement: null, metadata: null };
            }
            gateReason = det.reason;
        }
    }

    const query = buildSafeSearchQuery({
        genre,
        sceneTitle,
        location,
        chosenLabel,
        spoken,
        world,
        persona,
        privateTexts,
    });
    if (!query) {
        return { ran: false, ok: false, reason: 'empty_query', entries: [], sources: [], acknowledgement: null, metadata: null };
    }

    let plan;
    try {
        plan = sws.planWebSearch(
            directories,
            { ...config, results: Math.min(MAX_BK_WEB_RESULTS, Math.max(1, Number(config.results) || 5)) },
            query,
        );
    } catch (error) {
        return {
            ran: false,
            ok: false,
            reason: error instanceof sws.WebSearchError ? error.code : 'plan_failed',
            error: sws.webSearchFailure(error, timeoutMs),
            entries: [],
            sources: [],
            acknowledgement: null,
            metadata: null,
        };
    }

    const effectiveFetch = fetch ?? testSearchOverrides?.fetch;
    const envAllowPrivate = process.env.NECONYAN_BK_WEB_SEARCH_TEST_ALLOW_PRIVATE === '1';
    const effectiveAllowPrivate = typeof allowPrivate === 'boolean'
        ? allowPrivate
        : (typeof testSearchOverrides?.allowPrivate === 'boolean' ? testSearchOverrides.allowPrivate : envAllowPrivate);
    const effectiveLookup = lookupAddresses ?? testSearchOverrides?.lookupAddresses;
    const effectiveTimeout = Math.max(100, Math.min(Number(testSearchOverrides?.timeoutMs ?? timeoutMs) || DEFAULT_WEB_SEARCH_TIMEOUT_MS, 20_000));

    let result;
    try {
        result = await sws.performWebSearch(plan, {
            directories,
            signal,
            fetch: effectiveFetch,
            timeoutMs: effectiveTimeout,
            allowPrivate: effectiveAllowPrivate,
            lookupAddresses: effectiveLookup,
        });
    } catch (error) {
        if (signal?.aborted) throw error;
        const message = sws.webSearchFailure(error, effectiveTimeout);
        const failed = { ok: false, provider: plan.provider, query: plan.query, error: message };
        return {
            ran: true,
            ok: false,
            reason: error instanceof sws.WebSearchError ? error.code : 'search_failed',
            gate: gateReason,
            provider: plan.provider,
            query: plan.query,
            error: message,
            entries: [],
            sources: [],
            acknowledgement: sws.webSearchAcknowledgement(failed),
            metadata: sws.webSearchMetadata(plan, failed),
        };
    }

    const metadata = sws.webSearchMetadata(plan, result);
    const acknowledgement = sws.webSearchAcknowledgement(result);
    const prompt = sws.buildWebSearchPrompt(plan, result);
    const inner = stripOuterWebTag(prompt).slice(0, MAX_BK_WEB_EVIDENCE_CHARS).trim();
    const sources = (metadata.sources ?? [])
        .map(item => ({
            title: plainSearchText(item.title, 160),
            url: normaliseSearchUrl(item.url),
            query: plainSearchText(metadata.query || plan.query, 160),
        }))
        .filter(item => item.url)
        .slice(0, MAX_BK_WEB_RESULTS);

    const entries = result?.ok && sources.length && inner
        ? [{ kind: 'web', text: inner }]
        : [];

    return {
        ran: true,
        ok: Boolean(result?.ok),
        reason: entries.length ? 'ok' : 'no_results',
        gate: gateReason,
        provider: plan.provider,
        query: plan.query,
        entries,
        sources,
        prompt,
        acknowledgement,
        metadata,
    };
}

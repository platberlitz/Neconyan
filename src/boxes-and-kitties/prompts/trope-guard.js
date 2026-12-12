// Optional Trope Guard settings and pre-reply avoidance prompt block for Boxes & Kitties.
// Shares Neconyan's exact 14 TROPE_GUARD_PRESETS and tag parsing rules from
// public/scripts/extensions/in-chat-agents/companion/companion-shared.js.

import {
    TROPE_GUARD_LIST_MAX_CHARS,
    TROPE_GUARD_PRESETS,
    TROPE_GUARD_TAG_MAX_CHARS,
    parseTropeGuardTags,
} from '../../../public/scripts/extensions/in-chat-agents/companion/companion-shared.js';
import { sanitiseText } from './sanitise.js';

export { TROPE_GUARD_LIST_MAX_CHARS, TROPE_GUARD_PRESETS, TROPE_GUARD_TAG_MAX_CHARS };

export const TROPE_GUARD_LIMITS = Object.freeze({
    maxTropes: 60,
    maxTagChars: TROPE_GUARD_TAG_MAX_CHARS,
    maxListChars: TROPE_GUARD_LIST_MAX_CHARS,
});

export const TROPE_GUARD_MODES = Object.freeze(['prevent-and-check', 'prevent']);

export const TROPE_GUARD_DEFAULTS = Object.freeze({
    enabled: false,
    tropes: Object.freeze([]),
    mode: 'prevent-and-check',
    autoRewrite: false,
    showCard: true,
});

const USER_MACRO_SENTINEL = '__BK_TG_USER_TOKEN__';

function cleanTropeList(value) {
    const raw = Array.isArray(value) ? value.join('\n') : String(value ?? '');
    const parsed = parseTropeGuardTags(raw);
    const out = [];
    let total = 0;
    for (const item of parsed) {
        const protectedText = String(item ?? '').replaceAll(/\{\{user\}\}/gi, USER_MACRO_SENTINEL);
        const clean = sanitiseText(protectedText, { max: TROPE_GUARD_TAG_MAX_CHARS + USER_MACRO_SENTINEL.length })
            .replaceAll(USER_MACRO_SENTINEL, '{{user}}')
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, TROPE_GUARD_TAG_MAX_CHARS);
        if (!clean) continue;
        const nextTotal = total + (out.length ? 1 : 0) + clean.length;
        if (nextTotal > TROPE_GUARD_LIST_MAX_CHARS) break;
        out.push(clean);
        total = nextTotal;
    }
    return out;
}

export function normaliseTropeGuardSettings(input, base = TROPE_GUARD_DEFAULTS) {
    const merged = (input && typeof input === 'object' && !Array.isArray(input))
        ? { ...TROPE_GUARD_DEFAULTS, ...base, ...input }
        : { ...TROPE_GUARD_DEFAULTS, ...base };
    return {
        enabled: merged.enabled === true,
        tropes: cleanTropeList(merged.tropes),
        mode: TROPE_GUARD_MODES.includes(merged.mode) ? merged.mode : TROPE_GUARD_DEFAULTS.mode,
        autoRewrite: merged.autoRewrite === true,
        showCard: merged.showCard !== false,
    };
}

export function resolveTropeTags(input = [], pcName = '') {
    const name = String(pcName ?? '').trim() || 'the player character';
    const list = Array.isArray(input)
        ? input
        : Array.isArray(input?.tropes)
            ? input.tropes
            : [];
    return list
        .map(tag => String(tag ?? '').replaceAll(/\{\{user\}\}/gi, name).trim())
        .filter(Boolean);
}

/**
 * Layer L5e: pre-reply Trope Guard avoidance block injected below Hard Rules Core.
 * Returns empty string when disabled or no tropes are listed.
 */
export function tropeGuardAvoidanceBlock(tropeGuardInput = TROPE_GUARD_DEFAULTS, pcName = '') {
    const settings = normaliseTropeGuardSettings(tropeGuardInput);
    if (!settings.enabled) return '';
    const tags = resolveTropeTags(settings.tropes, pcName);
    if (!tags.length) return '';
    return [
        '# Trope Guard - tropes to avoid',
        'The player has asked for replies free of these tropes. Keep each one out of the scene and choose a fresh, specific alternative that fits these characters and the settled ruling:',
        ...tags.map(tag => `- ${tag}`),
    ].join('\n');
}

import { getPixaiModelFamily } from '../../../public/scripts/extensions/quick-image-gen/lib/pixai.js';
import { ART_INSTRUCTIONS_MAX_CHARS } from '../rules/constants.js';
import { StoreError } from '../store/paths.js';

// Fits Workshop art cues, appearance data and negatives into what the image
// provider accepts, so the player's own cues are never the part that is lost.

export const ART_CUE_MAX_CHARS = 400;
const NEGATIVE_LIMIT = 4096;

const flat = (value, max) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max).trim();
const ended = text => (!text || /[.!?)\]"']$/.test(text) ? text : `${text}.`);

/** The player's own cues for this picture, then the account-wide art instructions. */
export function combineArtCues(local, global) {
    const own = flat(local, ART_CUE_MAX_CHARS);
    const shared = flat(global, ART_INSTRUCTIONS_MAX_CHARS);
    if (!own) return shared;
    if (!shared) return own;
    const a = own.toLowerCase();
    const b = shared.toLowerCase();
    if (a.includes(b)) return own;
    if (b.includes(a)) return shared;
    return `${ended(own)} ${shared}`;
}

const SAFE_CUE = /(?:^|[^a-z])(?:sfw|safe[\s-]for[\s-]work|fully (?:clothed|dressed)|no (?:nudity|nsfw)|not (?:nude|naked)|modest(?:ly)? dressed)(?![a-z])/i;

export function wantsSafeClothing(cues) {
    return SAFE_CUE.test(String(cues || ''));
}

export const SAFE_CLOTHING_LINE = 'Safe for work and fully clothed: complete, opaque clothing covers the chest, torso, hips and legs at all times.';
export const SAFE_CLOTHING_NEGATIVE = 'nsfw, nude, naked, nudity, topless, bare chest, exposed breasts, nipples, exposed genitals, bottomless, underwear only, lingerie, see-through clothing';

const NUDITY_WORDS = /\b(?:nsfw|nude|naked|nudity|topless|bottomless|unclothed|undressed|without (?:any )?clothes|no clothes|bare[\s-]breasted|exposed (?:breasts|genitals))\b/gi;

/** With a safe-clothing cue, nudity words in appearance data would fight the cue, so they go. */
export function withoutNudity(details) {
    let removed = 0;
    const text = String(details || '').replace(NUDITY_WORDS, () => { removed += 1; return ''; })
        .replace(/\s+([,.;:])/g, '$1').replace(/([,;:])\s*(?=[,;:.])/g, '').replace(/\s+/g, ' ').trim();
    return { text, removed };
}

export function cueLine(cues) {
    return cues ? `Art cues from the player (follow these exactly): ${ended(cues)}` : '';
}

/** Comma terms, required ones first, then the player's Quick Image Gen negatives; nothing is cut silently. */
export function mergeNegatives(parts, limit = NEGATIVE_LIMIT) {
    const seen = new Set();
    const kept = [];
    const dropped = [];
    let length = 0;
    for (const part of parts) {
        for (const raw of String(part || '').replace(/\{\{[^}]*\}\}/g, ' ').split(/[,\n]/)) {
            const term = raw.replace(/\s+/g, ' ').trim();
            const key = term.toLowerCase();
            if (!term || seen.has(key)) continue;
            seen.add(key);
            const next = length + (kept.length ? 2 : 0) + term.length;
            if (next > limit) { dropped.push(term); continue; }
            kept.push(term);
            length = next;
        }
    }
    return { negative: kept.join(', '), dropped };
}

/** Prompt limits the provider enforces by cutting the end off; null when none is known. */
export function promptLimitsFor(settings) {
    if (String(settings?.provider || '').toLowerCase() !== 'pixai') return null;
    const family = getPixaiModelFamily(settings?.pixaiModel);
    return { prompt: family === 'tsubaki' ? 10_000 : 4096, negative: NEGATIVE_LIMIT };
}

/**
 * Joins the parts around the appearance data and, when a limit applies,
 * shortens only the appearance data so every other line arrives intact.
 */
export function assemblePrompt({ before = [], details = '', wrap = text => text, after = [], limit = 0 }) {
    const head = before.filter(Boolean).join(' ');
    const tail = after.filter(Boolean).join(' ');
    const join = middle => [head, middle, tail].filter(Boolean).join(' ');
    const full = join(details ? wrap(details) : '');
    const fit = { limit: limit || null, appearanceChars: details.length, appearanceKeptChars: details.length, trimmed: false };
    if (!limit || full.length <= limit) return { prompt: full, fit };
    const bare = join('');
    const room = limit - bare.length - 1 - wrap('').length;
    fit.trimmed = true;
    if (room < 80) {
        fit.appearanceKeptChars = 0;
        return { prompt: bare, fit: { ...fit, overLimit: bare.length > limit } };
    }
    const headLen = Math.floor((room - 5) * 0.65);
    const tailLen = room - 5 - headLen;
    const squeezed = `${details.slice(0, headLen).trim()} ... ${details.slice(details.length - tailLen).trim()}`;
    fit.appearanceKeptChars = squeezed.length;
    return { prompt: join(wrap(squeezed)), fit };
}

export const DRAFT_POSITIVE_MAX_CHARS = 600;
export const DRAFT_NEGATIVE_MAX_CHARS = 400;

/** The Text AI's art direction, kept on its own line after the player's own cues. */
export function draftLine(draft) {
    const text = flat(draft?.positive, DRAFT_POSITIVE_MAX_CHARS);
    return text ? `Art direction drafted from those cues: ${ended(text)}` : '';
}

/**
 * The approved final prompt replaces the built one word for word. Text over
 * the provider's limit is refused, never cut short.
 */
export function applyPromptOverride(spec, override, limits) {
    if (!override) return spec;
    const prompt = String(override.prompt ?? '').trim();
    const negative = String(override.negative ?? '').trim();
    if (!prompt) throw new StoreError(400, 'prompt_empty', 'The approved prompt is empty.');
    if (prompt.length > (limits?.prompt || 20000) || negative.length > (limits?.negative || 8000)) {
        throw new StoreError(400, 'prompt_too_long', 'That prompt is longer than this image provider accepts. Shorten it and try again.');
    }
    return { prompt, negative, fit: { ...spec?.fit, approved: true, edited: prompt !== spec?.prompt || negative !== spec?.negative } };
}

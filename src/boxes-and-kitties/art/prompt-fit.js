import { getPixaiModelFamily } from '../../../public/scripts/extensions/quick-image-gen/lib/pixai.js';
import { ART_INSTRUCTIONS_MAX_CHARS, WORKSHOP_GLOBAL_ART_CUES_MAX_CHARS } from '../rules/constants.js';
import { StoreError } from '../store/paths.js';

// Fits Workshop art cues, appearance data and negatives into what the image
// provider accepts, so the player's own cues are never the part that is lost.

export const ART_CUE_MAX_CHARS = 400;
export const SPRITE_COMBINED_CUE_MAX_CHARS = ART_CUE_MAX_CHARS + WORKSHOP_GLOBAL_ART_CUES_MAX_CHARS + ART_INSTRUCTIONS_MAX_CHARS + 16;
const NEGATIVE_LIMIT = 4096;

const flat = (value, max) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max).trim();
const ended = text => (!text || /[.!?)\]"']$/.test(text) ? text : `${text}.`);

/** Combines cue strings in priority order without repeating matching substrings. */
function joinUniqueCues(parts) {
    const kept = [];
    for (const part of parts) {
        if (!part) continue;
        const lower = part.toLowerCase();
        if (kept.some(existing => existing.toLowerCase().includes(lower))) continue;
        for (let i = kept.length - 1; i >= 0; i -= 1) {
            if (lower.includes(kept[i].toLowerCase())) kept.splice(i, 1);
        }
        kept.push(part);
    }
    return kept.map((part, index) => (index < kept.length - 1 ? ended(part) : part)).join(' ');
}

/** The player's own cues for this picture, then the account-wide art instructions. */
export function combineArtCues(local, global) {
    return joinUniqueCues([
        flat(local, ART_CUE_MAX_CHARS),
        flat(global, ART_INSTRUCTIONS_MAX_CHARS),
    ]);
}

/** Sprite-only cue merge: per-character cues, account-wide Global extra art cues, then general art instructions. */
export function combineSpriteArtCues(local, globalCues, generalInstructions) {
    return joinUniqueCues([
        flat(local, ART_CUE_MAX_CHARS),
        flat(globalCues, WORKSHOP_GLOBAL_ART_CUES_MAX_CHARS),
        flat(generalInstructions, ART_INSTRUCTIONS_MAX_CHARS),
    ]);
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
export const DRAFT_COMPLETE_MAX_CHARS = 2400;
export const DRAFT_EXPRESSION_MAX_CHARS = 220;
export const DRAFT_NEGATIVE_MAX_CHARS = 400;

/** The Text AI's art direction, kept on its own line after the player's own cues. */
export function draftLine(draft) {
    const text = flat(draft?.positive, DRAFT_POSITIVE_MAX_CHARS);
    return text ? `Art direction drafted from those cues: ${ended(text)}` : '';
}

/**
 * Builds the complete sprite prompt from a Text AI draft without tacking raw
 * character cards, interview text or scaffolding back onto the drafted words.
 */
export function composeDraftPrompt({ draft, expression = 'neutral', editMode = false, keySpec = '', safe = false, limit = 0 }) {
    const base = flat(draft?.positive, DRAFT_COMPLETE_MAX_CHARS);
    const lowerBase = base.toLowerCase();
    const mood = flat(expression || 'neutral', 40) || 'neutral';
    const facePose = flat(draft?.expressions?.[mood], DRAFT_EXPRESSION_MAX_CHARS);
    const prefix = [];
    if (editMode && !/\breference\b/i.test(base)) {
        prefix.push('Keep the exact character identity, outfit, colours and proportions from the attached reference sprite.');
    }
    const suffix = [];
    if (safe && !/(?:fully clothed|safe[\s-]for[\s-]work|\bsfw\b|opaque clothing)/i.test(base)) {
        suffix.push(SAFE_CLOTHING_LINE);
    }
    if (facePose) {
        suffix.push(`Expression and pose: ${ended(facePose)}`);
    } else {
        suffix.push(`Expression and pose: clearly ${mood}.`);
    }
    if (!editMode && !/(?:head to toe|full[\s-]figure|full body|both feet)/i.test(lowerBase)) {
        suffix.push('Show the whole standing figure from head to toe with both feet in frame, centred.');
    }
    const keyHex = keySpec.match(/#(?:00ff00|ff00ff)/i)?.[0]?.toLowerCase() || '';
    if (keySpec && !(keyHex ? lowerBase.includes(keyHex) : /chroma[\s-]key/i.test(lowerBase))) {
        suffix.push(`Isolated against a ${keySpec} with crisp clean silhouette edges, no floor, no cast shadows, no gradients, no scenery and no text.`);
    }
    const join = body => [...prefix, ended(body), ...suffix].filter(Boolean).join(' ');
    let prompt = join(base);
    let trimmed = false;
    if (limit && prompt.length > limit) {
        const bare = join('');
        const room = Math.max(0, limit - bare.length - 1);
        prompt = room ? join(base.slice(0, room).trim()) : bare.slice(0, limit).trim();
        trimmed = true;
    }
    return {
        prompt,
        fit: { limit: limit || null, appearanceChars: 0, appearanceKeptChars: 0, trimmed, drafted: true },
    };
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

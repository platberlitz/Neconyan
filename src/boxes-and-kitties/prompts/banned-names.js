// Banned LLM cliché names and user-editable prose lexicon rules for Boxes & Kitties.
// Combines the 54-name base banned list, Mara (1), and the extended 35-name
// LLM cliché pack (90 total), all enabled by default, plus user-added banned
// names, banned phrases, and allow-list exemptions.

import { sanitiseText } from './sanitise.js';

export const BASE_BANNED_NAMES = Object.freeze([
    'Kira', 'Kael', 'Kaleb', 'Orion', 'Nova', 'Astra', 'Astraea', 'Jax', 'Jaxon',
    'Vesper', 'Ember', 'Lumen', 'Elara', 'Elaria', 'Silas', 'Seraphina', 'Seraphine',
    'Valerius', 'Valerian', 'Alastair', 'Lyra', 'Liora', 'Liria', 'Lysander',
    'Cassian', 'Lucien', 'Malachi', 'Marcus', 'Elena', 'Eleanor', 'Clara', 'Daniel',
    'Ethan', 'Lucas', 'Eli', 'Sarah', 'Lily', 'Emily', 'Thorne', 'Thorn', 'Vance',
    'Chen', 'Voss', 'Blackwood', 'Ashworth', 'Hargreaves', 'Eldoria', 'Veridian',
    'Aethelgard', 'Oakhaven', 'Ironhold', 'Vell', 'Tanaka', 'Vane',
]);

export const BK_EXTRA_DEFAULT_BANNED_NAMES = Object.freeze([
    'Mara',
]);

export const DEFAULT_BANNED_NAMES = Object.freeze([
    ...BASE_BANNED_NAMES,
    ...BK_EXTRA_DEFAULT_BANNED_NAMES,
]);

export const EXTENDED_LLM_BANNED_NAMES = Object.freeze([
    'Aria', 'Mira', 'Evelyn', 'Lilith', 'Victoria', 'Aurora', 'Celeste', 'Isla',
    'Freya', 'Astrid', 'Liam', 'Julian', 'Viktor', 'Adrian', 'Alistair', 'Elias',
    'Damian', 'Gideon', 'Theo', 'Ezra', 'Sebastian', 'Dorian', 'Mercer', 'Sterling',
    'Ashford', 'Cross', 'Hale', 'Rivers', 'Stone', 'Frost', 'Ravenscroft',
    'Hawthorne', 'Nightshade', 'Shadow', 'Steel',
]);

export const ALL_BANNED_NAMES = Object.freeze([
    ...DEFAULT_BANNED_NAMES,
    ...EXTENDED_LLM_BANNED_NAMES,
]);

// Common English words or place-kind nouns in the banned set: only match them
// when used as a proper noun (capitalised name) rather than ordinary prose.
export const COMMON_WORD_PROPER_NOUN_ONLY = new Set([
    'Aria', 'Thorn', 'Lily', 'Stone', 'Steel', 'Shadow', 'Cross', 'Frost',
    'Rivers', 'Hale', 'Ember', 'Nova', 'Victoria', 'Isla',
]);

// Benign non-name phrases that happen to include a common word from the list.
const BENIGN_PROPER_PHRASES = Object.freeze([
    /\bIsla\s+Dorada\b/g,
]);

export const DIRECTOR_STYLES = Object.freeze(['standard', 'minimal']);
export const STYLE_BUDGETS = Object.freeze(['auto', 'compact', 'full']);
export const GROUNDED_MODES = Object.freeze(['auto', 'on', 'off']);
export const POLISH_MODES = Object.freeze(['auto', 'off', 'proofreader', 'dialogue', 'both']);
export const STORY_LANGUAGE_MODES = Object.freeze(['en-gb', 'en-us', 'custom']);
export const STORY_LANGUAGE_CUSTOM_MAX = 80;

export const DEFAULT_STORY_LANGUAGE = Object.freeze({ mode: 'en-gb', custom: '' });

export function normaliseStoryLanguage(input) {
    const raw = (input && typeof input === 'object' && !Array.isArray(input)) ? input : {};
    const mode = STORY_LANGUAGE_MODES.includes(raw.mode) ? raw.mode : 'en-gb';
    const custom = typeof raw.custom === 'string'
        ? sanitiseText(raw.custom, { max: STORY_LANGUAGE_CUSTOM_MAX }).replace(/\s+/g, ' ').trim()
        : '';
    if (mode === 'custom' && !custom) return { mode: 'en-gb', custom: '' };
    return { mode, custom };
}

export function storyLanguageDirective(input) {
    const lang = normaliseStoryLanguage(input);
    if (lang.mode === 'en-us') return 'Write all story prose and spoken dialogue in American English (American spelling and idiom).';
    if (lang.mode === 'custom' && lang.custom) return `Write all story prose and spoken dialogue in ${lang.custom}. Keep structured @tags, speaker IDs, JSON keys, and game mechanics unchanged.`;
    return 'Write all story prose and spoken dialogue in British English (British spelling and idiom).';
}

export const PROSE_LIMITS = Object.freeze({
    extraBannedNames: 100,
    extraBannedNameChars: 40,
    allowNames: 50,
    allowNameChars: 40,
    extraBannedPhrases: 40,
    extraBannedPhraseChars: 80,
});

export const PROSE_DEFAULTS = Object.freeze({
    directorStyle: 'standard',
    styleBudget: 'auto',
    groundedRules: 'auto',
    groundedInline: false,
    groundedInlineText: '',
    banDefaultNames: true,
    banExtendedNames: true,
    extraBannedNames: Object.freeze([]),
    allowNames: Object.freeze([]),
    extraBannedPhrases: Object.freeze([]),
    polishMode: 'auto',
});

function cleanList(value, maxCount, maxChars) {
    const raw = Array.isArray(value)
        ? value
        : typeof value === 'string'
            ? value.split(/[\n,;]+/)
            : [];
    const seen = new Set();
    const out = [];
    for (const item of raw) {
        if (typeof item !== 'string') continue;
        const cleaned = sanitiseText(item, { max: maxChars }).replace(/\s+/g, ' ').trim();
        if (!cleaned) continue;
        const key = cleaned.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(cleaned);
        if (out.length >= maxCount) break;
    }
    return out;
}

export function normaliseProseSettings(input, base = PROSE_DEFAULTS) {
    const merged = (input && typeof input === 'object' && !Array.isArray(input))
        ? { ...PROSE_DEFAULTS, ...base, ...input }
        : { ...PROSE_DEFAULTS, ...base };
    return {
        directorStyle: DIRECTOR_STYLES.includes(merged.directorStyle) ? merged.directorStyle : PROSE_DEFAULTS.directorStyle,
        styleBudget: STYLE_BUDGETS.includes(merged.styleBudget) ? merged.styleBudget : PROSE_DEFAULTS.styleBudget,
        groundedRules: GROUNDED_MODES.includes(merged.groundedRules) ? merged.groundedRules : PROSE_DEFAULTS.groundedRules,
        groundedInline: merged.groundedInline === true,
        groundedInlineText: typeof merged.groundedInlineText === 'string' ? sanitiseText(merged.groundedInlineText, { max: 4000 }).trim() : '',
        banDefaultNames: merged.banDefaultNames !== false,
        banExtendedNames: merged.banExtendedNames !== false,
        extraBannedNames: cleanList(merged.extraBannedNames, PROSE_LIMITS.extraBannedNames, PROSE_LIMITS.extraBannedNameChars),
        allowNames: cleanList(merged.allowNames, PROSE_LIMITS.allowNames, PROSE_LIMITS.allowNameChars),
        extraBannedPhrases: cleanList(merged.extraBannedPhrases, PROSE_LIMITS.extraBannedPhrases, PROSE_LIMITS.extraBannedPhraseChars),
        polishMode: POLISH_MODES.includes(merged.polishMode) ? merged.polishMode : PROSE_DEFAULTS.polishMode,
    };
}

/**
 * Extracts individual name tokens (length >= 2) from a list of full names so a
 * player character or active campaign cast member is never flagged by the ban.
 */
export function nameTokensFrom(names = []) {
    const tokens = new Set();
    for (const entry of names) {
        const text = String(entry ?? '').trim();
        if (!text) continue;
        tokens.add(text);
        for (const part of text.split(/[\s'"().,;:/-]+/)) {
            const clean = part.trim();
            if (clean.length >= 2) tokens.add(clean);
        }
    }
    return [...tokens];
}

/**
 * Computes the active banned names and phrases after applying toggles, custom
 * additions, user allow-list entries, and runtime allow-list tokens (PC + cast).
 */
export function effectiveBannedLexicon(proseInput = PROSE_DEFAULTS, runtimeAllowNames = [], globalAllowNames = []) {
    const prose = normaliseProseSettings(proseInput);
    const proseGlobalAllow = Array.isArray(proseInput?.globalAllowNames) ? proseInput.globalAllowNames : [];
    const allow = new Set([
        ...nameTokensFrom(prose.allowNames),
        ...nameTokensFrom(runtimeAllowNames),
        ...nameTokensFrom(proseGlobalAllow),
        ...nameTokensFrom(globalAllowNames),
    ].map(item => item.toLowerCase()));

    const rawNames = [
        ...(prose.banDefaultNames ? DEFAULT_BANNED_NAMES : []),
        ...(prose.banExtendedNames ? EXTENDED_LLM_BANNED_NAMES : []),
        ...prose.extraBannedNames,
    ];
    const seen = new Set();
    const names = [];
    for (const name of rawNames) {
        const key = name.toLowerCase();
        if (allow.has(key) || seen.has(key)) continue;
        seen.add(key);
        names.push(name);
    }

    const phrases = prose.extraBannedPhrases.filter(phrase => !allow.has(phrase.toLowerCase()));
    return { names, phrases };
}

export function bannedLexiconBlock(proseInput = PROSE_DEFAULTS, runtimeAllowNames = [], globalAllowNames = []) {
    const { names, phrases } = effectiveBannedLexicon(proseInput, runtimeAllowNames, globalAllowNames);
    if (!names.length && !phrases.length) return '';
    const sections = ['# Naming and phrase bans'];
    if (names.length) {
        sections.push(
            'Do not use any of these names as first names, surnames, or place names for newly invented characters or locations (established characters already in the scene keep their names):',
            names.join(', '),
        );
    }
    if (phrases.length) {
        sections.push(
            'Never write any of these banned phrases:',
            phrases.map(phrase => `- ${phrase}`).join('\n'),
        );
    }
    return sections.join('\n');
}

function escapeRegex(text) {
    return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const TITLE_BEFORE = /\b(?:Mr|Mrs|Ms|Miss|Dr|Prof|Professor|Sir|Lady|Lord|Captain|Capt|Major|Colonel|Judge|Father|Mother|Brother|Sister|Agent|Inspector|Detective|Chief|Marshal|Elder|King|Queen|Prince|Princess|Duke|Duchess|Master|Mistress|Baron|Baroness|Dame|General|Sergeant|Corporal|Private|Officer|Constable|Warden|Abbot|Dean|Governor|Mayor|Sheriff|Reverend|Rev|Saint|St)\.?\s*$/;

function isSentenceStart(text, index) {
    const before = text.slice(Math.max(0, index - 40), index);
    if (!before.trim()) return true;
    return /(?:[.!?…\n\r]|["'\u201C\u2018])\s*$/.test(before);
}

const TITLE_CASE_STOP = new Set(['a', 'an', 'the', 'of', 'in', 'on', 'at', 'to', 'for', 'and', 'or', 'no', 'by', 'with', 'from', 'beneath', 'over', 'under', 'into']);

function isTitleCaseHeading(text) {
    const trimmed = text.trim();
    if (!trimmed || trimmed.length > 70 || /[.!?]$/.test(trimmed)) return false;
    const words = trimmed.split(/[\s-]+/).filter(Boolean);
    if (words.length < 3) return false;
    let capitalised = 0;
    let content = 0;
    for (const raw of words) {
        const clean = raw.replace(/^[^A-Za-z]+|[^A-Za-z]+$/g, '');
        if (!clean) continue;
        if (TITLE_CASE_STOP.has(clean.toLowerCase())) continue;
        content += 1;
        if (/^[A-Z]/.test(clean)) capitalised += 1;
    }
    const startsWithStop = TITLE_CASE_STOP.has(words[0].replace(/^[^A-Za-z]+|[^A-Za-z]+$/g, '').toLowerCase());
    return capitalised === content && (content >= 3 || (startsWithStop && content >= 2));
}

function looksLikeProperNameUse(text, matchIndex, matchLength, name) {
    // Must be capitalised (Title Case or ALL CAPS).
    const found = text.slice(matchIndex, matchIndex + matchLength);
    if (!/^[A-Z]/.test(found)) return false;

    const before = text.slice(Math.max(0, matchIndex - 32), matchIndex);
    const after = text.slice(matchIndex + matchLength, matchIndex + matchLength + 32);

    // Explicitly preceded by a human title (e.g. "Lord Stone", "Father Ambrose Hale").
    if (TITLE_BEFORE.test(before)) return true;

    // Compound words like "Double-Cross" or label prefixes after colons are not names.
    if (/[-–:]\s*$/.test(before)) return false;

    // Short Title Case headings like "Clean Hands, Real Stone" or "Your Host Casts No Shadow"
    // capitalise common English nouns without turning them into character names.
    if (isTitleCaseHeading(text)) return false;

    // Possessive or dialogue/action attribution ("Stone's", "Frost muttered").
    if (/^(?:'s|\u2019s)\b/.test(after)) return true;
    if (/^\s+(?:said|says|asked|asks|replied|muttered|whispered|nodded|shook|turned|stepped|looked|glanced|smiled|frowned|laughed|waited|spoke)\b/.test(after)) return true;

    // Preceded by a capitalised given name mid-sentence (e.g. "Seren Hale").
    if (/\b[A-Z][a-z]{1,20}\s+$/.test(before) && !isSentenceStart(before, before.length - 1)) return true;

    // Not at sentence start and capitalised mid-sentence -> proper noun.
    if (!isSentenceStart(text, matchIndex)) return true;

    // At sentence start, common words like "Stone steps...", "Cross Salt Hollow..." are ordinary prose.
    void name;
    return false;
}

/**
 * Scans text for banned names and phrases.
 * mode: 'prose' (uses proper-noun gating for common English words)
 *     | 'entity' (treats the entire string as an entity/character/place name)
 */
export function findBannedNameHits(text, {
    prose = PROSE_DEFAULTS,
    allowNames = [],
    globalAllowNames = [],
    mode = 'prose',
} = {}) {
    const source = String(text ?? '');
    if (!source.trim()) return [];
    let scrubbed = source;
    for (const pattern of BENIGN_PROPER_PHRASES) {
        scrubbed = scrubbed.replace(pattern, match => ' '.repeat(match.length));
    }

    const { names, phrases } = effectiveBannedLexicon(prose, allowNames, globalAllowNames);
    const hits = [];
    const seen = new Set();

    for (const name of names) {
        const common = COMMON_WORD_PROPER_NOUN_ONLY.has(name);
        const flags = common && mode === 'prose' ? 'g' : 'gi';
        const re = new RegExp(`(?<![A-Za-z0-9_])${escapeRegex(name)}(?![A-Za-z0-9_])`, flags);
        let match;
        while ((match = re.exec(scrubbed)) !== null) {
            if (common && mode === 'prose' && !looksLikeProperNameUse(scrubbed, match.index, match[0].length, name)) {
                continue;
            }
            const key = `name:${name.toLowerCase()}`;
            if (!seen.has(key)) {
                seen.add(key);
                const start = Math.max(0, match.index - 24);
                const end = Math.min(source.length, match.index + match[0].length + 24);
                hits.push({ kind: 'name', name, excerpt: source.slice(start, end).trim() });
            }
            break;
        }
    }

    for (const phrase of phrases) {
        const re = new RegExp(escapeRegex(phrase), 'i');
        const match = re.exec(source);
        if (match) {
            const key = `phrase:${phrase.toLowerCase()}`;
            if (!seen.has(key)) {
                seen.add(key);
                const start = Math.max(0, match.index - 24);
                const end = Math.min(source.length, match.index + match[0].length + 24);
                hits.push({ kind: 'phrase', name: phrase, excerpt: source.slice(start, end).trim() });
            }
        }
    }

    return hits;
}

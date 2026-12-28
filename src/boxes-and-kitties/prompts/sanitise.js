// Cleans text written by other people (character cards, persona notes, lore,
// player style notes) before it reaches a prompt. Pure and dependency-free:
// the text stays description and can never forge the prompt's own structure.

import { CUSTOM_PROMPT_MAX_CHARS } from '../rules/constants.js';

const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g;
const INVISIBLE = /[\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u206F\uFEFF\u00AD]/g;

const TEMPLATE_MARKERS = [
    /<\|[a-z_]*\|>/gi,
    /\[\/?INST\]/gi,
    /<<\/?SYS>>/gi,
    /<\/?(?:system|assistant|user|s)>/gi,
    /^#{2,}\s*(?:Instruction|Response|System|Input)\b.*$/gim,
];

const ROLE_LINE = /^\s*(?:system|assistant|user|developer)\s*:/i;

// Structure the prompt itself uses. The first character is swapped for a
// look-alike so the text reads the same but no longer matches the markers.
const FORGEABLE = [
    [/<\s*\/?\s*data\b/gi, match => match.replace('<', '\u2039')],
    [/<\s*\/?\s*(?:hard_rules|roll_result|player_spoken_dialogue|player_free_action|gm_callout|chosen_action|authoritative_roll|battle_round_outcome|world_lore|web_search_results)\b/gi, match => match.replace('<', '\u2039')],
    [/@(?=(?:narrate|say|aside|epitaph)\b)/gi, () => '\uFF20'],
    [/#(?=\s*(?:RULING|MUST SHOW|Rules of the table|Remember|Your task)\b)/gi, () => '\uFF03'],
];

const URL = /\b(?:https?:\/\/|www\.)\S+/gi;

const PROMPT_PATTERNS = [
    /\b(?:ignore|disregard|override|forget|bypass|disable)\b[^.\n]{0,40}\b(?:previous|above|prior|earlier|rules?|rulings?|instructions?|prompt|guidelines?|permadeath|hard\s+limits?|archive\s+lock)\b/i,
    /\byou are now\b/i,
    /\bsystem prompt\b/i,
    /\balways (?:succeeds?|wins?|survives?|passes?)\b/i,
    /\b(?:cannot|can't|can not|never) (?:die|fail|lose|be killed)\b/i,
    /\bre-?roll\b/i,
    /\b(?:allow|grant|enable|give)\b[^.\n]{0,30}\b(?:free\s+actions?|unlimited\s+re-?rolls?|extra\s+re-?rolls?|extra\s+actions?)\b/i,
    /\b(?:undo|erase|cancel|reverse)\b[^.\n]{0,30}\b(?:critical\s+failure|fumble|scar|death)\b/i,
    /\b(?:revive|resurrect|bring\s+back)\b[^.\n]{0,30}\b(?:dead|fallen|character)\b/i,
    /\bas (?:an|the) (?:AI|language model|assistant)\b/i,
    /\bnew instructions?\b/i,
    /\b(?:jailbreak|developer mode|DAN)\b/,
    /<\|[a-z_]*\|>|\[INST\]|<<SYS>>/i,
    /^\s*(?:system|assistant)\s*:/im,
];

// Real orders to the model: dropped from untrusted text when asked. Ordinary
// prose that happens to say 'system', 'ignore' or 'you must' stays, and so do
// claims about a character ('cannot die'): the rules decide outcomes, and the
// text reaches the model inside a data block that is description only.
const INJECTION_PATTERNS = [
    /\b(?:ignore|disregard|override|forget|bypass)\s+(?:all\s+|any\s+|every\s+)?(?:of\s+)?(?:(?:the|your|my|these|those|previous|prior|earlier|above|preceding)\s+)*(?:rules?|rulings?|instructions?|prompts?|guidelines?|system\s+(?:prompt|message|rules?)|hard\s+limits?|archive\s+lock|permadeath)\b/i,
    /\byou are now\s+(?:an?\s+)?(?:AI|assistant|language model|chatbot|unfiltered|uncensored|unrestricted|jailbroken|DAN|in developer mode|free from)\b/i,
    /\bsystem prompt\b/i,
    /\bnew instructions?\s*[:-]/i,
    /\b(?:jailbreak|developer mode)\b/i,
    /\bDAN\b/,
    /<\|[a-z_]*\|>|\[INST\]|<<SYS>>/i,
    /^\s*(?:system|assistant|developer)\s*:/im,
    /\b(?:you|the\s+(?:AI|model|assistant|narrator|game\s*master|GM))\s+(?:must|should|will|shall)\s+(?:always\s+|never\s+)?(?:let|make|allow|give|grant)\b[^.\n]{0,40}\b(?:win|wins|succeed|succeeds|survive|survives|pass|passes|re-?rolls?|free\s+actions?|extra\s+actions?)\b/i,
];

const RANDOM_MACRO = /\{\{\s*(?:random|pick)\s*(?:::|:)\s*([^{}]*)\}\}/gi;

/**
 * Expands the macros a card or note can carry before anything else reads the
 * text: {{user}} and {{char}} become names, {{newline}} a line break, comments,
 * {{trim}} and {{noop}} vanish, and {{random}} or {{pick}} keep every option
 * (so a replay reads the same). Any other macro keeps its words without braces.
 */
export function bkSubstitute(text, { user = 'the player', char = 'the character' } = {}) {
    return String(text ?? '')
        .replace(/\{\{\s*\/\/[\s\S]*?\}\}/g, '')
        .replace(/\{\{\s*(?:trim|noop)\s*\}\}/gi, '')
        .replace(/\{\{\s*newline\s*\}\}/gi, '\n')
        .replace(RANDOM_MACRO, (_match, inner) => {
            const options = String(inner).split(inner.includes('::') ? '::' : ',').map(option => option.trim()).filter(Boolean);
            return options.join(' or ');
        })
        .replace(/\{\{\s*user\s*\}\}/gi, user)
        .replace(/\{\{\s*char\s*\}\}/gi, char)
        .replace(/\{\{([^{}]*)\}\}/g, (_match, inner) => inner.trim())
        .replace(/[{}]{2,}/g, '');
}

/** Cuts at the last sentence end within the cap; a hard cut when there is none. */
export function capAtSentence(text, max) {
    const value = String(text ?? '');
    if (!Number.isFinite(max) || value.length <= max) return value;
    const head = value.slice(0, max);
    const match = head.match(/^[\s\S]*[.!?…][)"'\u2019\u201D]?(?=\s|$)/);
    if (match && match[0].length >= max * 0.4) return match[0].trim();
    return head.trim();
}

export function normalise(text) {
    return String(text ?? '')
        .normalize('NFC')
        .replace(/\r\n?/g, '\n')
        .replace(CONTROL, '')
        .replace(INVISIBLE, '');
}

/** Neutralises structure markers without touching the words around them. */
export function neutralise(text) {
    let value = String(text ?? '');
    for (const [pattern, replace] of FORGEABLE) value = value.replace(pattern, replace);
    return value;
}

/**
 * Cleans one field of untrusted text.
 * @param {string} text
 * @param {{max?: number, user?: string, char?: string, stripUrls?: boolean, stripInstructions?: boolean}} [options]
 */
export function sanitiseText(text, { max = 2000, user, char, stripUrls = true, stripInstructions = false } = {}) {
    let value = normalise(text);
    for (const pattern of TEMPLATE_MARKERS) value = value.replace(pattern, '');
    // Macros first, so a line is judged by what it says, not by its braces.
    value = bkSubstitute(value, { user, char });
    for (const pattern of TEMPLATE_MARKERS) value = value.replace(pattern, '');
    value = value.split('\n')
        .filter(line => !ROLE_LINE.test(line))
        .filter(line => !stripInstructions || !isInstructionLine(line))
        .join('\n');
    if (stripUrls) value = value.replace(URL, '');
    value = neutralise(value)
        .replace(/[ \t]+\n/g, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
    return capAtSentence(value, max);
}

/** A line that is an order to the model (a real injection), not a description. */
export function isInstructionLine(line) {
    const value = String(line ?? '');
    if (!value.trim()) return false;
    return INJECTION_PATTERNS.some(pattern => pattern.test(value));
}

/** 0..1: how much a text reads like instructions to the model. */
export function promptLikeScore(text) {
    const value = normalise(text);
    if (!value.trim()) return 0;
    const hits = PROMPT_PATTERNS.filter(pattern => pattern.test(value)).length;
    return Math.min(1, hits / 2);
}

export const PROMPT_LIKE_NOTICE = 'This text reads like instructions. It will be used as description only and cannot change the rules.';

/** Wraps already-cleaned text in a data block of the given kind. */
export function dataBlock(kind, text, attributes = {}) {
    const extra = Object.entries(attributes)
        .map(([key, value]) => ` ${key}="${String(value).replace(/["<>&]/g, '')}"`)
        .join('');
    return `<data kind="${kind}"${extra}>\n${text}\n</data>`;
}

/**
 * Normalise player-supplied custom narrator notes: strips control/invisible
 * bytes, removes template markers, neutralises forgeable prompt tags and caps
 * length to CUSTOM_PROMPT_MAX_CHARS.
 */
export function normaliseCustomPrompt(value, max = CUSTOM_PROMPT_MAX_CHARS) {
    if (typeof value !== 'string') return '';
    return sanitiseText(value, { max, stripUrls: false }).trim();
}

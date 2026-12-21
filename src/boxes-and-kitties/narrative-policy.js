// One pure answer to 'how long, how talkative and how much of the Persona'
// for a single narration call. Every narrator module, the parser limits, the
// verifier and the repair read the same frozen policy, so prompt and checks
// never disagree.

import { NARRATION_LIMITS } from './prompts/narration-format.js';

export const NARRATIVE_POLICY_VERSION = 1;
export const PERSONA_MODES = Object.freeze(['off', 'brief', 'full']);
export const TURN_LENGTH_LIMITS = Object.freeze({ minWords: 80, maxWords: 1600, maxExchanges: 30, wordsPerExchange: 20 });

const STANDARD_WORDS = Object.freeze({
    turn: Object.freeze([120, 200]),
    opening: Object.freeze([100, 180]),
    battle: Object.freeze([60, 120]),
    epilogue: Object.freeze([100, 180]),
});
// Battle rounds and the epilogue keep their own pace; turn length shapes story turns and the opening.
const SHAPED_KINDS = new Set(['turn', 'opening']);
// Length is steered by the prompt and the short-turn check, never by cutting
// the reply: the only character and line ceilings are the runaway guard.
const SHORT_WORDS_SHARE = 0.7;

/** 'off' | 'brief' | 'full' from a table, reading the legacy writeForPlayer boolean. */
export function personaModeOf(table) {
    const mode = table?.personaMode;
    if (PERSONA_MODES.includes(mode)) return mode;
    return table?.writeForPlayer === true ? 'brief' : 'off';
}

/** Whole numbers inside the range, or null. */
export function validTargetWords(value) {
    return Number.isInteger(value) && value >= TURN_LENGTH_LIMITS.minWords && value <= TURN_LENGTH_LIMITS.maxWords ? value : null;
}

export function validMinExchanges(value) {
    return Number.isInteger(value) && value >= 0 && value <= TURN_LENGTH_LIMITS.maxExchanges ? value : 0;
}

function kindOf(kind) {
    return Object.hasOwn(STANDARD_WORDS, kind) ? kind : 'turn';
}

/**
 * @param {{kind?: string, story?: object|null, personaMode?: string, piece?: string|null}} [input]
 */
export function narrativePolicy({ kind = 'turn', story = null, personaMode = 'off', piece = null } = {}) {
    const k = kindOf(kind);
    const asMode = PERSONA_MODES.includes(personaMode) ? personaMode : 'off';
    // The epilogue has no next choice to hand back, so Full character speaks there as Brief.
    const mode = k === 'epilogue' && asMode === 'full' ? 'brief' : asMode;
    const shaped = SHAPED_KINDS.has(k);
    const asked = shaped ? validTargetWords(story?.targetWords) : null;
    const exchanges = shaped ? validMinExchanges(story?.minExchanges) : 0;
    const [lo, hi] = STANDARD_WORDS[k];
    const custom = asked !== null || exchanges > 0;
    const share = piece ? 0.5 : 1;
    const effective = custom
        ? Math.max(asked ?? Math.round((lo + hi) / 2), exchanges * TURN_LENGTH_LIMITS.wordsPerExchange)
        : null;
    const targetWords = effective === null ? null : Math.round(effective * share);
    const minExchanges = Math.ceil(exchanges * share);
    const full = mode === 'full';
    return Object.freeze({
        kind: k,
        custom,
        targetWords,
        wordRange: Object.freeze(targetWords === null
            ? [Math.round(lo * share), Math.round(hi * share)]
            : [Math.round(targetWords * 0.8), Math.round(targetWords * 1.2)]),
        minExchanges,
        maxChars: NARRATION_LIMITS.maxChars,
        maxLines: NARRATION_LIMITS.maxChars,
        personaMode: mode,
        playerLineLimit: mode === 'off' ? 0 : NARRATION_LIMITS.playerLinesPerTurn,
        playerLineChars: NARRATION_LIMITS.playerLineChars,
        allowInteriority: full,
        piece: piece || null,
        version: NARRATIVE_POLICY_VERSION,
    });
}

/** Parser limits for any later pass (polish, trope guard, verify) that re-reads a draft from its step ctx. */
export function parseLimitsFor(ctx) {
    const policy = narrativePolicy({
        kind: ctx?.kind,
        story: ctx?.story,
        personaMode: ctx?.personaMode ?? (ctx?.writeForPlayer ? 'brief' : 'off'),
    });
    return {
        maxChars: policy.maxChars,
        maxLines: policy.maxLines,
        playerLinesPerTurn: policy.playerLineLimit || NARRATION_LIMITS.playerLinesPerTurn,
        playerLineChars: policy.playerLineChars,
    };
}

/** 'about 120 to 200 words' for the standard pace, 'about 500 words' for a chosen length. */
export function lengthPhrase(policy) {
    if (policy?.targetWords) return `about ${policy.targetWords} words`;
    const [lo, hi] = policy?.wordRange ?? STANDARD_WORDS.turn;
    return `about ${lo} to ${hi} words`;
}

const FULL_PERSONA = [
    'Write the Persona as a co-protagonist. Give them sustained replies, initiative, banter, movement and brief, grounded inner reactions tied to what just happened.',
    'Do not invent strong feelings (shame, self-loathing, longing, desire, fear, etc.) unless the persona text or the player\'s own action or line suggests them for this moment, and keep them brief.',
    'Use @say pc (expression): for their spoken lines and @narrate: for their actions and brief reactions. Let other people answer. Leave the next consequential choice to the player and the choice cards.',
    'Their lines never invent a roll, a success, an attack result, a cost, an item changing hands, a party change or a move to a new place, never decide their next consequential action and never contradict the chosen action.',
].join('\n');

/** Extra task lines for a chosen length, a dialogue floor or a full-character Persona. */
export function policyInstruction(policy) {
    if (!policy) return '';
    const lines = [];
    if (policy.custom) lines.push(`Write ${lengthPhrase(policy)}.`);
    if (policy.minExchanges > 0) {
        lines.push(
            `Give the present characters at least ${policy.minExchanges} complete exchanges: an exchange is one spoken line and an answer from a different speaker, so write at least ${policy.minExchanges * 2} @say lines.`,
            'Let the exchange move naturally: replies can answer directly, sidestep, misunderstand, push back, or land unevenly while still carrying the settled result. The last line can be a remark, a reaction or a silence; nobody needs to hand the moment back to the player.',
        );
    }
    if (policy.personaMode === 'full') lines.push(FULL_PERSONA);
    return lines.join('\n');
}

function speakerOf(line) {
    if (line?.tag === 'player') return 'pc';
    if (line?.tag === 'say' && line.speaker) return String(line.speaker);
    return null;
}

/**
 * Disjoint pairs of spoken lines by different speakers, after merging a
 * speaker's consecutive lines: A-B-A-B is two exchanges, A-A-B is one.
 */
export function countExchanges(lines) {
    const turns = [];
    for (const line of lines ?? []) {
        const who = speakerOf(line);
        if (!who) continue;
        if (turns[turns.length - 1] !== who) turns.push(who);
    }
    return Math.floor(turns.length / 2);
}

export function countWords(lines) {
    return (lines ?? []).reduce((sum, line) => sum + (String(line?.text ?? '').match(/[\p{L}\p{N}'’-]+/gu)?.length ?? 0), 0);
}

/**
 * The shortfall of a valid draft against its policy, or null when it meets it.
 * @returns {null|{words: number, targetWords: number|null, exchanges: number, minExchanges: number}}
 */
export function shortfallOf(lines, policy) {
    if (!policy?.custom) return null;
    const words = countWords(lines);
    const exchanges = countExchanges(lines);
    const shortWords = policy.targetWords && words < Math.round(policy.targetWords * SHORT_WORDS_SHARE);
    const fewExchanges = exchanges < policy.minExchanges;
    if (!shortWords && !fewExchanges) return null;
    return { words, targetWords: policy.targetWords, exchanges, minExchanges: policy.minExchanges };
}

/** Error codes for a shortfall; both are soft and never cost the draft. */
export function shortfallErrors(shortfall) {
    if (!shortfall) return [];
    const errors = [];
    if (shortfall.targetWords && shortfall.words < Math.round(shortfall.targetWords * SHORT_WORDS_SHARE)) errors.push('short-turn');
    if (shortfall.exchanges < shortfall.minExchanges) errors.push('few-exchanges');
    return errors;
}

export const SOFT_ERRORS = Object.freeze(['short-turn', 'few-exchanges']);

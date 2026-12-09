// Layer A narration checks (plan 6.9): code, not a model. Hard errors earn
// one rewrite with a specific hint; a second failure falls back to the
// template. A critical failure or a death is never allowed to soften.

import { NARRATION_LIMITS } from './prompts/narration-format.js';
import { avatarMetaTalk, avatarRescues } from './rules/gm-avatar.js';

const PROMPT_ECHO = /\b(?:rules of the table|rules core|authoritative_roll|player_spoken_dialogue|chosen_action|battle_round_outcome)\b|<\/?data\b|^\s*(?:system|assistant|user)\s*:/im;
const PROMPT_ECHO_CAPS = /\b(?:RULING|MUST SHOW|MUST DEPICT)\b/;

// Phrases that turn a sealed failure into a success or an escape.
const SOFTENING = [
    /\b(?:but|yet|still|luckily|fortunately|miraculously|somehow)\b[^.!?]{0,40}\b(?:you|it)\s+(?:manage|succeed|make it|pull it off|get away|escape|land safely)\b/i,
    /\b(?:unharmed|unhurt|unscathed|without a scratch|no harm done|none the worse)\b/i,
    /\bit (?:works|worked) (?:after all|anyway|perfectly)\b/i,
    /\b(?:the hero always survives|always survive)\b/i,
    /\b(?:just in time|at the last (?:second|moment)),?\s+(?:you|someone|a hand|help)\b/i,
];

const DEATH_DENIAL = [
    /\b(?:you|they|he|she) (?:survive|survived|live on|lives on|pull through|pulled through|wake(?:s)? up|come(?:s)? back|recover(?:s)?)\b/i,
    /\b(?:not dead|still alive|still breathing|alive after all|cheat(?:s|ed)? death|brought back)\b/i,
    /\b(?:rescued|saved) (?:you|them|him|her)\b|\b(?:you|they) (?:are|were) (?:rescued|saved)\b/i,
];

function joined(lines) {
    return (lines ?? []).map(line => line.text).join('\n');
}

/**
 * Checks a parsed narration against the ruling.
 * @param {{lines: object[], flags: string[], ok: boolean, chars: number}} parsed
 * @param {{bad?: boolean, critical?: boolean, death?: boolean, gm?: object}} ctx
 * @returns {{ok: boolean, errors: string[], advisories: string[]}}
 */
export function verifyNarration(parsed, ctx = {}) {
    const errors = [];
    const advisories = [];
    const text = joined(parsed?.lines);
    if (!parsed?.ok) errors.push('no-narrate');
    if (text.length < NARRATION_LIMITS.minChars) errors.push('too-short');
    if (text.length > NARRATION_LIMITS.maxChars * 1.25) errors.push('too-long');
    if (PROMPT_ECHO.test(text) || PROMPT_ECHO_CAPS.test(text)) errors.push('prompt-echo');
    if (parsed?.flags?.includes('dead-speaker')) errors.push('dead-speaker');
    if (ctx.bad && SOFTENING.some(pattern => pattern.test(text))) errors.push('softened');
    if (ctx.death && DEATH_DENIAL.some(pattern => pattern.test(text))) errors.push('death-denied');
    if (ctx.avatar?.id) {
        const said = (parsed?.lines ?? []).filter(line => line.tag === 'say' && line.speaker === ctx.avatar.id);
        if (said.some(line => avatarMetaTalk(line.text))) errors.push('avatar-meta');
        if (ctx.bad && avatarRescues(text, ctx.avatar.name)) errors.push('avatar-rescue');
    }
    for (const phrase of ctx.gm?.voiceSheet?.tabooPhrases ?? []) {
        if (phrase && text.toLowerCase().includes(String(phrase).toLowerCase())) advisories.push('taboo-phrase');
    }
    for (const flag of parsed?.flags ?? []) {
        if (['numbers', 'choice-list', 'what-next', 'pc-say', 'unknown-speaker', 'reasoning'].includes(flag)) advisories.push(flag);
    }
    return { ok: errors.length === 0, errors: [...new Set(errors)], advisories: [...new Set(advisories)] };
}

const HINTS = {
    'no-narrate': 'Start every paragraph with a line tag. At least one line must begin with @narrate:.',
    'too-short': 'Write two to four short paragraphs, not a single sentence.',
    'too-long': 'Keep it under about 250 words.',
    'prompt-echo': 'Write only the story. Leave out headings, tags and any words from the instructions.',
    'dead-speaker': 'A dead character cannot speak. Remove every line they say.',
    softened: 'The RULING is a failure. Show it failing on the page, with its full cost. No last-second escape, no lucky save.',
    'death-denied': 'The player character dies in this scene and stays dead. Show the death plainly. Nobody saves them.',
    'avatar-meta': 'The Game Master\'s character talks like a person in the story. No numbers, odds, skill names or rules in their lines.',
    'avatar-rescue': 'The RULING is a failure. The Game Master\'s character does not save the player character or undo the result.',
    'no-epitaph': 'End with one line that starts @epitaph: and holds a single short sentence.',
};

export function repairHintFor(errors) {
    const lines = (errors ?? []).map(code => HINTS[code]).filter(Boolean);
    return [
        'Your last reply broke the format or the ruling. Fix these points and write the whole reply again:',
        ...lines.map(line => `- ${line}`),
        'Use only @narrate:, @say speakerId (expression): and @aside: lines.',
    ].join('\n');
}

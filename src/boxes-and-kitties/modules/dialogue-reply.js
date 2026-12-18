// One reply in a conversation (plan 5.5): the person answers the line the
// player chose, in their own voice. The rules have already settled what the
// line gave; the reply only says it. A slow, absent or failing model gives
// the authored gist at once, so a conversation never waits on Retry.

import { BK_OUTPUT_FLOOR, visibleReply } from '../run-step.js';
import { StepParseError } from './narrative.js';
import { TALK_REPLY_MAX } from '../rules/dialogue.js';
import { DISPOSITIONS, DISPOSITION_MIN } from '../rules/tables/v1.js';

export const DIALOGUE_REPLY_TIMEOUT_MS = 8000;

// Game terms a person in the story never says.
const MECHANICS = /\b(?:roll(?:ed|s|ing)?|dice|die roll|d100|d20|odds|patience|doom|resolve points?|hit points|health points|skill check|objective|percent|per cent)\b/i;
const TAG = /^\s*@\w+(?:\s+[\w-]+)?(?:\s*\([^)]*\))?\s*:\s*/;

const SYSTEM = [
    'You write one reply spoken by one person in a tabletop visual novel.',
    'Speak only as that person, in their own voice, in British English.',
    'Reply with one to three short spoken sentences, under 600 characters, as plain text: no tags, no name before the line, no stage directions in brackets, no quotation marks round the whole reply.',
    'Say what the settled summary says, in your own words, and nothing more. The rules have already decided what this exchange gives; the reply carries it.',
    'Keep every secret the summary keeps. Answer only what was asked.',
    'Use plain story words only: leave dice, rolls, odds, patience and every other game term out.',
].join('\n');

function mood(disposition) {
    const index = Math.min(DISPOSITIONS.length - 1, Math.max(0, Number(disposition) - DISPOSITION_MIN));
    return DISPOSITIONS[index] ?? 'neutral';
}

const OUTCOME_WORDS = Object.freeze({
    'CRITICAL SUCCESS': 'it lands better than hoped',
    SUCCESS: 'it lands',
    'PARTIAL SUCCESS': 'it lands, but costs some goodwill',
    FAILURE: 'it falls flat',
    'CRITICAL FAILURE': 'it goes down badly',
});

function userText(ctx) {
    return [
        `Person: ${ctx.name}${ctx.role ? `, ${ctx.role}` : ''}. Mood towards the hero: ${mood(ctx.disposition)}.`,
        ctx.place ? `Where: ${ctx.place}.` : '',
        `The hero's line: ${ctx.line}`,
        ctx.outcome ? `How it went: ${OUTCOME_WORDS[ctx.outcome] ?? 'it is settled'}.` : '',
        `Settled summary of the reply: ${ctx.gist}`,
        `Write ${ctx.name}'s reply now.`,
    ].filter(Boolean).join('\n');
}

/** The reply as plain spoken text: thinking, tags, wrapping quotes and long dashes taken out. */
export function cleanReply(text) {
    let value = visibleReply(text)
        .replace(/^```[a-z]*\s*|```\s*$/gi, '')
        .split(/\r?\n/)
        .map(line => line.replace(TAG, '').trim())
        .filter(Boolean)
        .join(' ')
        .replace(/\s*[\u2014\u2013]\s*/g, ', ')
        .replace(/\s+/g, ' ')
        .trim();
    if (/^["\u201c].*["\u201d]$/.test(value) && !/["\u201c\u201d]/.test(value.slice(1, -1))) value = value.slice(1, -1).trim();
    return value;
}

/**
 * Checks a reply: short enough, in story words, and naming no thing the hero
 * has yet to find (ctx.secrets), so the model can never give a lead away.
 */
export function checkReply(value, ctx = {}) {
    const errors = [];
    if (!value) errors.push('empty');
    if (value.length > TALK_REPLY_MAX) errors.push('too_long');
    if (MECHANICS.test(value)) errors.push('game_terms');
    const lower = value.toLowerCase();
    if ((ctx.secrets ?? []).some(name => typeof name === 'string' && name.length >= 4 && lower.includes(name.toLowerCase()))) errors.push('gives_away');
    return errors;
}

export const dialogueReplyModule = Object.freeze({
    id: 'dialogue-reply',
    sourceTemplateId: 'bk-dialogue-reply',
    sourceTemplateVersion: 1,
    role: 'story',
    // A reasoning model spends its thinking from the same budget.
    maxTokens: BK_OUTPUT_FLOOR,
    buildMessages(ctx) {
        return {
            messages: [
                { role: 'system', content: SYSTEM },
                { role: 'user', content: userText(ctx) },
            ],
            prefill: '',
        };
    },
    parse(text) {
        const value = cleanReply(text);
        if (!value) throw new StepParseError(['empty']);
        return value;
    },
    validate(value, ctx = {}) {
        const errors = checkReply(value, ctx);
        return errors.length ? { ok: false, errors } : { ok: true, value };
    },
    repairHint() {
        return `Reply again as the same person: one to three short spoken sentences, under ${TALK_REPLY_MAX} characters, plain story words, no game terms, and nothing the summary does not say.`;
    },
    fallback(ctx = {}) {
        return String(ctx.gist ?? '');
    },
});

export default dialogueReplyModule;

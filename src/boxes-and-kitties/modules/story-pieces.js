// Piece-by-piece story generation modules (Wave 2A: storyCalls === 'pieces').
// Splits turn, opening, and eligible battle prose into two focused calls
// (reaction/impact + continuation/aftermath) whose combined block is validated
// by the exact same Layer A, J3, Polish, and Trope Guard pipeline.

import { EXPRESSION_GUIDANCE, NARRATION_LIMITS } from '../prompts/narration-format.js';
import { lengthPhrase } from '../narrative-policy.js';
import { narrativeModule, stripOverreachingPlayerLines } from './narrative.js';
import { formatTaggedLines } from './prose-polish.js';
import { casualtySayCount, depicts, dropForeignNumbers, revives } from './battle-narration.js';
import { repairHintFor, verifyNarration } from '../verify.js';

const TURN_FORMAT = [
    'Write every line with a tag:',
    'Let speakers answer the last relevant line or what just happened. MUST SHOW facts may be carried by narration and one or two characters together, never one clue per head.',
    '@narrate: or @narrate (expression): story text in the second person (never quote the player character speaking inside @narrate:)',
    '@say speakerId (expression): a line spoken by someone in the PRESENT list (or @say pc for the player character only when permitted below)',
    '@aside: or @aside (expression): one short remark in your own Game Master voice, used sparingly',
    '@aside speakerId (expression): an optional quiet aside or mutter from a present character (sparingly)',
    EXPRESSION_GUIDANCE,
].join('\n');

const BATTLE_FORMAT = [
    'Write every line with a tag:',
    '@narrate: or @narrate (expression): story text in the second person (never quote the player character speaking inside @narrate:)',
    '@say speakerId (expression): a short line from a fighter who is still standing, by the @say id in the roster (or @say pc for the player character when permitted below)',
    '@aside: or @aside (expression): one short remark in your own Game Master voice, used sparingly',
    '@aside speakerId (expression): an optional quick muttered aside from a standing fighter (sparingly)',
    'Include 1 to 2 short in-character spoken lines (@say speakerId (expression): ...) from standing fighters or foes across the exchange (brief banter, warnings, taunts, or rejoinders) using only standing @say ids from the roster.',
    EXPRESSION_GUIDANCE,
].join('\n');

function priorPieceBlock(priorLines) {
    const formatted = formatTaggedLines(priorLines);
    if (!formatted) return '';
    return [
        'Part 1 has already been written and shown to the player. Continue directly from it without repeating its lines or re-narrating what already happened:',
        formatted,
    ].join('\n');
}

// A chosen turn length replaces the piece's standard size; Full character
// persona lines come from the shared policy instruction instead of a brief cap.
function size(policy, standard, rest) {
    return policy?.custom ? `Write ${lengthPhrase(policy)} for this part. ${rest}` : `${standard} ${rest}`;
}

function pcLine(ctx, policy, text) {
    return ctx?.writeForPlayer && policy?.personaMode !== 'full' ? text : '';
}

function reactionTask(ctx, policy) {
    const lines = [
        'Write Part 1 of 2 (Reaction): show what the player character just did and the immediate result stated in the RULING.',
        size(policy, 'One or two short paragraphs, about 60 to 100 words.', 'Land the immediate physical consequence cleanly and stop before the room settles.'),
        TURN_FORMAT,
        pcLine(ctx, policy, '@say pc (expression): an optional short reaction for the player character (sparingly, colour only, never choosing an action)'),
    ].filter(Boolean);
    if (ctx.callout) lines.splice(1, 0, 'A <gm_callout> is active: call out the player\'s impossible or rule-breaking attempt directly in-character, refuse it, and depict every consequence in MUST SHOW.');
    if (ctx.critical) lines.splice(1, 0, 'This is a critical failure. Make the immediate blow land hard on the page.');
    if (ctx.death) lines.splice(1, 0, 'The player character dies in this scene. Show it plainly; nobody comes to save them.');
    return lines.join('\n');
}

function continuationTask(ctx, policy) {
    const lines = [
        'Write Part 2 of 2 (Continuation): carry the scene forward from Part 1, show how the people present react or how the room shifts, and stop where the scene naturally lands. The choice cards ask for the next decision, so the story itself never does.',
        size(policy, 'One or two short paragraphs, about 60 to 100 words.', 'Do not repeat Part 1 or contradict any settled fact in the RULING.'),
        priorPieceBlock(ctx.priorPiece),
        TURN_FORMAT,
        pcLine(ctx, policy, '@say pc (expression): an optional short spoken line for the player character (sparingly, colour only)'),
    ].filter(Boolean);
    return lines.join('\n');
}

function openingArrivalTask(ctx, policy) {
    return [
        'Write Part 1 of 2 (Arrival): open the story with where the player character stands right now and the immediate sensory setting.',
        size(policy, 'One or two short paragraphs, about 50 to 90 words.', 'Ground it in the premise and setting in the Game Master voice.'),
        TURN_FORMAT,
        pcLine(ctx, policy, '@say pc (expression): short lines for the player character, sparingly (colour only).'),
    ].filter(Boolean).join('\n');
}

function openingSceneTask(ctx, policy) {
    return [
        'Write Part 2 of 2 (Scene hook): continue directly from Part 1, introduce the people present and the live tension, and stop where the scene naturally lands. The choice cards ask for the first decision, so the story itself never does.',
        size(policy, 'One or two short paragraphs, about 50 to 90 words.', 'Do not repeat Part 1.'),
        priorPieceBlock(ctx.priorPiece),
        TURN_FORMAT,
        pcLine(ctx, policy, '@say pc (expression): short lines for the player character, sparingly (colour only).'),
    ].filter(Boolean).join('\n');
}

function battleImpactTask(ctx, policy) {
    const lines = [
        'Write Part 1 of 2 (Impact): narrate every action in ORDER and depict every MUST SHOW item plainly from the battle_round_outcome block.',
        'One short paragraph, about 40 to 70 words. Include 1 short in-character spoken line (@say speakerId (expression): ...) from a standing fighter or foe when it fits the blow. Use names, not numbers. Fighters marked DOWNED or DEAD stay silent and stay down.',
        BATTLE_FORMAT,
        pcLine(ctx, policy, '@say pc (expression): optional short line while standing (sparingly, colour only)'),
    ].filter(Boolean);
    if (ctx.callout) lines.splice(1, 0, 'A <gm_callout> is active: call out the impossible battle stunt in-character, refuse it, and depict every consequence and enemy action.');
    if (ctx.death) lines.splice(1, 0, 'The player character dies in this round. Show it plainly; nobody comes to save them.');
    else if (ctx.critical) lines.splice(1, 0, 'The player character\'s action is a critical failure. Make it hurt on the page.');
    return lines.join('\n');
}

function battleAftermathTask(ctx) {
    return [
        'Write Part 2 of 2 (Aftermath): write one brief tactical aftermath beat (standing fighters shifting, footing, or pressure before the next round) continuing from Part 1.',
        'One short paragraph, about 30 to 55 words. Include 1 short in-character line (@say speakerId (expression): ...) from a standing fighter or foe if the clash still has room for a rejoinder. Use names, not numbers. Never revive or give dialogue to any DOWNED or DEAD fighter, and do not repeat Part 1.',
        priorPieceBlock(ctx.priorPiece),
        BATTLE_FORMAT,
    ].filter(Boolean).join('\n');
}

// Piece-level relaxations: an individual piece can be shorter than a full turn's minChars
// because the combined block is validated against the full Layer A contract.
function wrapPieceModule(base, { isBattle = false, piece = null } = {}) {
    return Object.freeze({
        ...base,
        buildMessages(ctx = {}) {
            return base.buildMessages(piece ? { ...ctx, storyPiece: piece } : ctx);
        },
        parse(text, ctx = {}) {
            const parsed = base.parse(text, ctx);
            if (!isBattle) return parsed;
            const silencedIds = ctx.casualtySpeakers ?? [];
            const spoke = casualtySayCount(text, silencedIds);
            const numbers = ctx.block?.numbers ?? new Set();
            let foreign = false;
            const lines = parsed.lines
                .map(line => {
                    const res = dropForeignNumbers(line.text, numbers);
                    if (res.dropped) foreign = true;
                    return { ...line, text: res.text };
                })
                .filter(line => line.text);
            const flags = [...parsed.flags];
            if (foreign) flags.push('battle-number');
            if (spoke > 0) flags.push('casualty-say');
            return {
                ...parsed,
                lines,
                flags: [...new Set(flags)],
                ok: lines.some(line => line.tag === 'narrate'),
                chars: lines.reduce((sum, line) => sum + line.text.length, 0),
                casualtySays: spoke,
            };
        },
        validate(parsed, ctx = {}) {
            let current = parsed;
            const pieceCtx = { ...ctx, minChars: 24, openingCast: [], maxChars: base.policy?.(ctx)?.maxChars };
            let result = verifyNarration(current, pieceCtx);
            const extraAdvisories = [];
            if (!result.ok && result.errors.length === 1 && result.errors[0] === 'persona-overreach') {
                const stripped = stripOverreachingPlayerLines(current, pieceCtx);
                if (stripped) {
                    const recheck = verifyNarration(stripped, pieceCtx);
                    if (recheck.ok) {
                        current = stripped;
                        result = recheck;
                        extraAdvisories.push('persona-overreach-stripped');
                    }
                }
            }
            const errors = result.errors.filter(err => err !== 'too-short' || current.chars < 20);
            const advisories = [...result.advisories, ...extraAdvisories];
            if (isBattle) {
                const text = (current?.lines ?? []).map(line => line.text).join('\n');
                const pcName = ctx.persona?.name ?? '';
                const casualties = (ctx.casualties ?? []).map(entry => entry.name).filter(Boolean);
                if (ctx.requireMustShow) {
                    const missing = (ctx.block?.mustShow ?? []).filter(item => !depicts(text, item, pcName));
                    if (missing.length) errors.push('must-show-missing');
                }
                if ((current?.casualtySays ?? 0) >= 2) errors.push('casualty-spoke');
                else if (current?.casualtySays) advisories.push('casualty-say');
                if (revives(text, casualties, pcName, ctx.standingNames ?? [])) errors.push('casualty-revived');
            }
            return { ok: errors.length === 0, value: current, errors: [...new Set(errors)], advisories: [...new Set(advisories)] };
        },
        repairHint(errors) {
            return repairHintFor(errors);
        },
    });
}

export const narrationReactionModule = wrapPieceModule(narrativeModule({
    id: 'narration-reaction',
    promptModuleId: 'narration',
    maxTokens: 160,
    task: reactionTask,
}), { piece: 'part1' });

export const narrationContinuationModule = wrapPieceModule(narrativeModule({
    id: 'narration-continuation',
    promptModuleId: 'narration',
    maxTokens: 160,
    task: continuationTask,
}), { piece: 'part2' });

export const openingArrivalModule = wrapPieceModule(narrativeModule({
    id: 'opening-arrival',
    promptModuleId: 'opening',
    maxTokens: 160,
    task: openingArrivalTask,
}), { piece: 'part1' });

export const openingSceneModule = wrapPieceModule(narrativeModule({
    id: 'opening-scene',
    promptModuleId: 'opening',
    maxTokens: 160,
    task: openingSceneTask,
}), { piece: 'part2' });

export const battleImpactModule = wrapPieceModule(narrativeModule({
    id: 'battle-impact',
    promptModuleId: 'battle-narration',
    maxTokens: 150,
    task: battleImpactTask,
}), { isBattle: true, piece: 'part1' });

export const battleAftermathModule = wrapPieceModule(narrativeModule({
    id: 'battle-aftermath',
    promptModuleId: 'battle-narration',
    maxTokens: 120,
    task: battleAftermathTask,
}), { isBattle: true, piece: 'part2' });

function normaliseKey(text) {
    return String(text ?? '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
}

/**
 * Merges piece 1 and piece 2 lines cleanly, deduplicating repeated opening
 * lines and capping asides, player lines, and total character budget.
 */
export function combinePieceLines(part1, part2, {
    asidesPerTurn = NARRATION_LIMITS.asidesPerTurn,
    characterAsidesPerTurn = NARRATION_LIMITS.characterAsidesPerTurn,
    maxChars = NARRATION_LIMITS.maxChars,
    playerLinesPerTurn = NARRATION_LIMITS.playerLinesPerTurn,
} = {}) {
    const first = Array.isArray(part1?.lines) ? part1.lines : [];
    const second = Array.isArray(part2?.lines) ? part2.lines : [];
    const seenKeys = new Set(first.map(line => normaliseKey(line.text)).filter(Boolean));
    const merged = [];
    let gmAsides = 0;
    let characterAsides = 0;
    let playerLines = 0;
    let chars = 0;

    const pushLine = (line, dedupe) => {
        const text = String(line?.text ?? '').trim();
        if (!text) return;
        const key = normaliseKey(text);
        if (dedupe && key && seenKeys.has(key)) return;
        if (line.tag === 'aside' && !line.speaker) {
            if (gmAsides >= asidesPerTurn) return;
            gmAsides += 1;
        } else if (line.tag === 'aside' && line.speaker) {
            if (characterAsides >= characterAsidesPerTurn) return;
            characterAsides += 1;
        }
        if (line.tag === 'player') {
            if (playerLines >= playerLinesPerTurn) return;
            playerLines += 1;
        }
        if (chars + text.length > maxChars && merged.length > 0) return;
        chars += text.length;
        merged.push({ ...line, text });
    };

    for (const line of first) pushLine(line, false);
    for (const line of second) pushLine(line, true);

    const flags = [...new Set([...(part1?.flags ?? []), ...(part2?.flags ?? [])])];
    const casualtySays = (part1?.casualtySays ?? 0) + (part2?.casualtySays ?? 0);
    const prop = part2?.prop ?? part1?.prop ?? null;
    return {
        lines: merged,
        epitaph: part2?.epitaph ?? part1?.epitaph ?? null,
        ...(prop ? { prop } : {}),
        flags,
        ok: merged.some(line => line.tag === 'narrate'),
        chars,
        casualtySays,
        raw: [part1?.raw, part2?.raw].filter(Boolean).join('\n'),
    };
}

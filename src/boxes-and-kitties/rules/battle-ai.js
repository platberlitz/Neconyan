import { pickIndex } from './dice.js';
import {
    battleRoll,
    defenceBand,
    hasBattleStatus,
    memberTarget,
    partyChance,
    partyHarm,
    ratio,
    standing,
    standingFoes,
    standingParty,
    weaknessFactor,
} from './battle-math.js';
import {
    AI_WEIGHTS,
    FRAMES,
    POSITIONS,
    SETUPS,
    STANCE_WEIGHTS,
    WRONG_POSITION,
} from './tables/battle-v1.js';

// Party AI (spec 14.12): every member move is chosen by code from the
// legal moves, scored by fixed weights and the member's stance, with a
// seeded roll only to break a tie between equal best moves.

const SETUP_STATUSES = new Set(Object.keys(SETUPS));
const FOE_KINDS = new Set(['attack', 'control', 'utility']);
const ALLY_KINDS = new Set(['guard', 'heal', 'support']);

export function positionRank(position) {
    return Math.max(0, POSITIONS.indexOf(position));
}

/** Whether an actor at its position can use a power of this range. */
export function inRange(actor, range) {
    if (range === 'any' || range === 'far') return true;
    if (range === 'mid') return positionRank(actor.position) <= 1;
    return actor.position === 'close';
}

export function powerUsable(actor, power, frame) {
    if (!power) return false;
    if ((actor.cooldowns?.[power.id] ?? 0) > 0) return false;
    if (actor.locked?.[power.id]) return false;
    if ((actor.resource?.cur ?? 0) < power.cost) return false;
    if (Array.isArray(power.frames) && power.frames.length && !power.frames.includes(frame)) return false;
    // Position only moves in a fight, and a self power has no distance to close.
    return frame !== 'fight' || power.target === 'self' || inRange(actor, power.range);
}

/** -15 for a melee move from beyond close or a ranged one from close (fights only). */
export function positionModifier(actor, style, frame) {
    if (frame !== 'fight') return null;
    if (style === 'melee' && actor.position !== 'close') return { source: 'position', value: WRONG_POSITION };
    if (style === 'ranged' && actor.position === 'close') return { source: 'position', value: WRONG_POSITION };
    return null;
}

/**
 * The position modifier a power roll takes: a close-range attack power is a
 * melee move. Card odds and the roll both read this, so they never disagree.
 */
export function powerPositionModifier(actor, power, frame) {
    if (power?.kind !== 'attack' || power.range !== 'close') return null;
    return positionModifier(actor, 'melee', frame);
}

function singleTargets(battle) {
    return standingFoes(battle).filter(foe => !hasBattleStatus(foe, 'hidden'));
}

function memberStrikeStyle(actor) {
    return actor.skill === 'ranged' ? 'ranged' : 'melee';
}

/** Every legal move for a member this round. */
export function legalMoves(battle, actor) {
    if (!standing(actor) || actor.kind !== 'member') return [];
    const moves = [];
    const foes = singleTargets(battle);
    const allies = standingParty(battle);
    for (const foe of foes) moves.push({ type: 'strike', targetId: foe.id, style: memberStrikeStyle(actor) });
    for (const power of actor.powers || []) {
        if (!powerUsable(actor, power, battle.frame)) continue;
        if (FOE_KINDS.has(power.kind)) {
            for (const foe of foes) moves.push({ type: 'power', powerId: power.id, targetId: foe.id });
        } else if (ALLY_KINDS.has(power.kind) && power.target !== 'self') {
            for (const ally of allies) moves.push({ type: 'power', powerId: power.id, targetId: ally.id });
        } else {
            moves.push({ type: 'power', powerId: power.id, targetId: actor.id });
        }
    }
    if (actor.stance !== 'aggressive') moves.push({ type: 'guard', targetId: actor.id });
    for (const ally of allies) {
        if (ally.id === actor.id) continue;
        if (ally.kind === 'pc' && (actor.loyalty ?? 5) <= 2) continue;
        moves.push({ type: 'intercept', targetId: ally.id });
    }
    for (const ally of Object.values(battle.actors)) {
        if (ally.side === 'party' && ally.downed?.dying > 0 && !ally.out) moves.push({ type: 'stabilise', targetId: ally.id });
    }
    for (const foe of foes) {
        const hidden = (foe.weak || []).some(tag => !battle.revealed?.[foe.id]?.includes(tag));
        if (hidden) moves.push({ type: 'study', targetId: foe.id });
    }
    return moves;
}

/** A move's stable key, shared with the J15 decision answers. */
export function moveKey(move) {
    return `${move.type}|${move.powerId ?? ''}|${move.targetId ?? ''}`;
}

function heavyIntentOn(battle, foeId) {
    const intent = battle.intents?.[foeId];
    return Boolean(intent && (intent.kind === 'heavy' || intent.band === 'heavy' || intent.band === 'deadly'));
}

function threatenedBy(battle, allyId) {
    let worst = 0;
    for (const intent of Object.values(battle.intents || {})) {
        if (intent.targetId !== allyId && !intent.area) continue;
        worst = Math.max(worst, intent.band === 'deadly' ? 3 : intent.band === 'heavy' ? 2 : 1);
    }
    return worst;
}

/** The member's chance and target for a move against one foe. */
export function moveCheck(battle, actor, move, tierId) {
    const foe = battle.actors[move.targetId];
    const band = foe?.side === 'foe' ? defenceBand(foe, battle.frame) : 'standard';
    const extra = [];
    if (move.type === 'strike') {
        const position = positionModifier(actor, move.style, battle.frame);
        if (position) extra.push(position);
    } else if (move.type === 'power') {
        const position = powerPositionModifier(actor, (actor.powers || []).find(entry => entry.id === move.powerId), battle.frame);
        if (position) extra.push(position);
    }
    if (foe?.side === 'foe') {
        for (const status of foe.statuses || []) {
            if (status.id === 'marked') extra.push({ source: 'against:marked', value: 10 });
            if (status.id === 'lost-tempo') extra.push({ source: 'against:lost-tempo', value: 10 });
        }
    }
    if (actor.coordinated) extra.push({ source: 'coordinate', value: actor.coordinated });
    const { target, modifiers } = memberTarget({ actor, band, tierId, extra, frame: battle.frame });
    return { target, band, modifiers, chance: partyChance(target, tierId) / 100 };
}

/** Score of one move, from AI_WEIGHTS and the member's stance weights. */
export function scoreMove(battle, actor, move, tierId) {
    const stance = STANCE_WEIGHTS[actor.stance] ?? STANCE_WEIGHTS.balanced;
    const w = AI_WEIGHTS;
    const target = battle.actors[move.targetId];
    const power = move.powerId ? actor.powers.find(entry => entry.id === move.powerId) : null;
    let score = 0;
    if (move.type === 'strike' || (power && power.kind === 'attack')) {
        const { chance } = moveCheck(battle, actor, move, tierId);
        const band = power ? power.band : 'solid';
        const tags = power ? [power.tags?.domain, power.kind] : [move.style];
        const harm = Math.ceil(partyHarm(band, 'success') * weaknessFactor(target, tags).factor);
        const wall = target.hp + (hasBattleStatus(target, 'exposed') ? 0 : target.guard);
        score += chance * harm * w.harmPerPoint * stance.harm;
        if (harm >= wall) score += w.finish * chance;
        score += Math.max(0, harm - wall) * w.overkillPerPoint;
        if (power?.rider && SETUP_STATUSES.has(power.rider.status)) score += w.setupCombo * chance * (1 + stance.support / 4);
        if (power?.rider?.status === 'staggered' && heavyIntentOn(battle, target.id)) score += w.interruptWindup * chance;
    } else if (power && (power.kind === 'control' || power.kind === 'utility')) {
        const { chance } = moveCheck(battle, actor, move, tierId);
        const status = power.rider?.status;
        if (status && !hasBattleStatus(target, status)) {
            if (SETUP_STATUSES.has(status)) score += w.setupCombo * chance * (1 + stance.support / 4);
            else score += 2 * chance;
            if (status === 'staggered' && heavyIntentOn(battle, target.id)) score += w.interruptWindup * chance;
        }
        if (power.kind === 'utility' && (target.weak || []).some(tag => !battle.revealed?.[target.id]?.includes(tag))) {
            score += w.revealWeakness;
        }
    } else if (power && power.kind === 'heal') {
        if (ratio(target) < 0.5) score += w.healBelow50 + stance.support;
        else score -= 2;
    } else if (power && power.kind === 'guard') {
        const threat = threatenedBy(battle, target.id);
        if (ratio(target) < 0.35) score += w.protectBelow35 + stance.protect;
        score += threat * stance.guard * 1.5;
        if (target.id === actor.id) score += 0.5 * stance.guard;
    } else if (power) {
        const status = power.rider?.status;
        if (status && !hasBattleStatus(target, status)) score += 2 + stance.support;
        if (power.kind === 'mobility' && actor.position !== power.range && power.range !== 'any') score += 1;
    } else if (move.type === 'guard') {
        score += (1 + threatenedBy(battle, actor.id)) * stance.guard;
        if (ratio(actor) < 0.35) score += 2 * stance.guard;
    } else if (move.type === 'intercept') {
        const threat = threatenedBy(battle, target.id);
        if (ratio(target) < 0.35 && threat) score += w.protectBelow35 + stance.protect;
        if (threat >= 2) score += stance.protect;
        if (target.kind === 'pc' && (actor.loyalty ?? 5) <= 2) score += w.lowLoyaltyIntercept;
        if (ratio(actor) < 0.35) score -= 4;
    } else if (move.type === 'stabilise') {
        score += 16 + stance.support + (target.downed?.dying <= 1 ? 6 : 0);
    } else if (move.type === 'study') {
        score += w.revealWeakness;
    }
    if (power && (actor.resource?.cur ?? 0) - power.cost <= 0) score += w.emptyResource;
    return Math.round(score * 100) / 100;
}

function scoredMoves(battle, actor, tierId) {
    return legalMoves(battle, actor)
        .map(move => ({ move, score: scoreMove(battle, actor, move, tierId) }))
        .sort((a, b) => b.score - a.score || (moveKey(a.move) < moveKey(b.move) ? -1 : 1));
}

/**
 * The moves J15 may ask about: the member's top three by the code's own score.
 * @returns {{move: object, key: string, score: number}[]}
 */
export function tacticCandidates(battle, actor, tierId) {
    return scoredMoves(battle, actor, tierId).slice(0, AI_WEIGHTS.keepTop).map(entry => ({ ...entry, key: moveKey(entry.move) }));
}

/** The J15 share of a move's score: at most a quarter of the score range (spec 14.12.2). */
export const TACTIC_SHARE = 0.25;

// Final scores for the top moves when the decision answers fit this member now:
// the same stance and an answer for every top move. Otherwise null, and the
// code's score decides alone.
function tacticScores(scored, top, actor, tactic) {
    if (!tactic || tactic.stance !== actor.stance || !tactic.scores) return null;
    const range = scored[0].score - scored[scored.length - 1].score;
    const finals = [];
    for (const entry of top) {
        const jev = tactic.scores[moveKey(entry.move)];
        if (typeof jev !== 'number' || !Number.isFinite(jev) || jev < 0 || jev > 1) return null;
        finals.push({ ...entry, final: Math.round((entry.score + TACTIC_SHARE * range * jev) * 100) / 100 });
    }
    return finals;
}

/**
 * Picks the member's move: score every legal move, keep the top three,
 * take the best; equal best scores are split by the seeded ally roll.
 * A J15 tactic (decision scores for those same three moves, taken while the
 * player thought) can nudge the order among them, never add a move.
 */
export function pickMove(battle, actor, ctx, tactic = null) {
    const scored = scoredMoves(battle, actor, ctx.tierId);
    if (!scored.length) return { move: { type: 'guard', targetId: actor.id }, score: 0, top: [] };
    const top = scored.slice(0, AI_WEIGHTS.keepTop);
    const nudged = tacticScores(scored, top, actor, tactic);
    if (nudged) {
        const high = Math.max(...nudged.map(entry => entry.final));
        const best = nudged.filter(entry => entry.final === high);
        const chosen = best.length > 1 ? best[pickIndex(battleRoll(ctx, battle.round, 'ally', `${actor.id}-pick`), best.length)] : best[0];
        return { move: chosen.move, score: chosen.final, top: top.map(entry => ({ ...entry.move, score: entry.score })), tactic: true };
    }
    const best = top.filter(entry => entry.score === top[0].score);
    const chosen = best.length > 1 ? best[pickIndex(battleRoll(ctx, battle.round, 'ally', `${actor.id}-pick`), best.length)] : best[0];
    return { move: chosen.move, score: chosen.score, top: top.map(entry => ({ ...entry.move, score: entry.score })) };
}

export function frameVerb(frame, verb) {
    return FRAMES[frame]?.verbs?.[verb] ?? verb;
}

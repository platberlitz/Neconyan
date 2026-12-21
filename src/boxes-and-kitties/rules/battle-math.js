import { computeTarget } from './character.js';
import { hasSheetEntries, memberModifiers, sheetModifiers } from './persona-sheet.js';
import { rollFor } from './dice.js';
import { bkOutcome, outcomeKey, successChance } from './outcome.js';
import { BAND_ORDER, BANDS, TIERS } from './tables/v1.js';
import {
    BATTLE_STATUSES,
    BATTLE_TIERS,
    DEFENCE_BANDS,
    ENEMY_CRIT_FAIL_FROM,
    ENEMY_CRIT_SUCCESS_TO,
    ENEMY_HARM,
    ESCALATION_STEP,
    PARTY_BAND_ORDER,
    PARTY_HARM,
} from './tables/battle-v1.js';

// Shared battle arithmetic (spec 14.5): targets, outcomes, harm and actor
// statuses. Everything is pure apart from the actor objects handed in to
// the status and harm helpers, which are mutated in place on a draft.

export const SITUATIONAL_CAP = 20;

/** The skills each frame uses for its common verbs (spec 14.7). */
export const FRAME_SKILLS = Object.freeze({
    fight: { strike: ['melee', 'ranged'], defend: 'defence', reposition: 'athletics', retreat: ['athletics', 'stealth'], stabilise: 'survival', coordinate: 'persuade' },
    showdown: { strike: ['persuade', 'intimidate', 'deceive'], defend: 'notice', reposition: 'lore', retreat: ['persuade', 'deceive'], stabilise: 'persuade', coordinate: 'persuade' },
    chase: { strike: ['athletics', 'survival'], defend: 'athletics', reposition: 'survival', retreat: ['athletics', 'stealth'], stabilise: 'survival', coordinate: 'persuade' },
});

export function clamp(value, min, max) {
    return Math.max(min, Math.min(max, value));
}

export function battleSlot(round, kind, id) {
    return `battle:${round}:${kind}:${id}`;
}

/**
 * One seeded d100 for a battle slot. ctx carries seed, campaignId and turn.
 * A draw the campaign family already committed for this turn and slot is
 * reused, so loading a save cannot redraw it; new draws are noted in ctx.draws.
 */
export function battleRoll(ctx, round, kind, id) {
    const slot = battleSlot(round, kind, id);
    const key = `${ctx.turn}:${slot}`;
    const kept = ctx.committedDraws?.[key]?.roll;
    if (Number.isInteger(kept)) return kept;
    const roll = rollFor(ctx.seed, ctx.campaignId, ctx.turn, slot);
    if (ctx.draws) ctx.draws[key] = roll;
    return roll;
}

export function standing(actor) {
    return Boolean(actor) && !actor.out && !actor.downed;
}

export function partyActors(battle) {
    return Object.values(battle.actors).filter(actor => actor.side === 'party');
}

export function foeActors(battle) {
    return Object.values(battle.actors).filter(actor => actor.side === 'foe');
}

export function standingParty(battle) {
    return partyActors(battle).filter(standing).sort(byId);
}

export function standingFoes(battle) {
    return foeActors(battle).filter(standing).sort(byId);
}

/** The foes an area power reaches: the chosen one, then every other visible foe still up. */
export function areaTargets(battle, first) {
    return [first, ...standingFoes(battle).filter(foe => foe.id !== first.id && !hasBattleStatus(foe, 'hidden'))];
}

export function byId(a, b) {
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

export function hasBattleStatus(actor, id) {
    return (actor.statuses || []).some(status => status.id === id);
}

/**
 * Adds or refreshes a status. A status lasts for the rest of the round it
 * lands in and then for `rounds` more rounds.
 */
export function addBattleStatus(actor, id, round, rounds = BATTLE_STATUSES[id]?.rounds ?? 1) {
    if (!BATTLE_STATUSES[id]) throw new RangeError(`Unknown battle status: ${id}`);
    actor.statuses = actor.statuses || [];
    const existing = actor.statuses.find(status => status.id === id);
    if (existing) {
        existing.rounds = Math.max(existing.rounds, rounds);
        existing.since = round;
        return existing;
    }
    const status = { id, rounds, since: round };
    actor.statuses.push(status);
    if (id === 'exposed') actor.guard = 0;
    return status;
}

export function removeBattleStatus(actor, id) {
    const before = actor.statuses?.length ?? 0;
    actor.statuses = (actor.statuses || []).filter(status => status.id !== id);
    return actor.statuses.length !== before;
}

/** End of round: statuses that did not land this round lose a round. */
export function tickStatuses(actor, round) {
    const kept = [];
    for (const status of actor.statuses || []) {
        if (status.since === round) {
            kept.push(status);
            continue;
        }
        const rounds = status.rounds - 1;
        if (rounds > 0) kept.push({ ...status, rounds });
    }
    actor.statuses = kept;
}

export function escalationLevel(battle) {
    return battle.round >= battle.escalationFrom ? battle.round - battle.escalationFrom + 1 : 0;
}

function statusModifier(actor, key) {
    let total = 0;
    for (const status of actor.statuses || []) {
        const value = BATTLE_STATUSES[status.id]?.[key];
        if (Number.isFinite(value)) total += value;
    }
    return total;
}

/** Modifiers an actor carries on its own checks. */
export function ownModifiers(actor) {
    const out = [];
    for (const status of actor.statuses || []) {
        const value = BATTLE_STATUSES[status.id]?.modifier;
        if (Number.isFinite(value) && value !== 0) out.push({ source: `battle:${status.id}`, value });
    }
    return out;
}

/** Modifiers others get when they act against this actor. */
export function againstModifiers(actor) {
    const out = [];
    for (const status of actor.statuses || []) {
        const value = BATTLE_STATUSES[status.id]?.against;
        if (Number.isFinite(value) && value !== 0) out.push({ source: `against:${status.id}`, value });
    }
    return out;
}

export function sumModifiers(list) {
    return list.reduce((sum, entry) => sum + (entry?.value || 0), 0);
}

/** Showdowns read a foe one band softer: words land where blows would not. */
export function defenceBand(foe, frame = 'fight') {
    const band = DEFENCE_BANDS[foe?.defence] ?? 'standard';
    if (frame !== 'showdown') return band;
    return BAND_ORDER[Math.max(0, BAND_ORDER.indexOf(band) - 1)];
}

export function partyTier(tierId) {
    return { critFailFrom: BATTLE_TIERS[tierId].critFailFrom, critSuccessTo: TIERS[tierId].critSuccessTo };
}

export const ENEMY_TIER = Object.freeze({ critFailFrom: ENEMY_CRIT_FAIL_FROM, critSuccessTo: ENEMY_CRIT_SUCCESS_TO });

/**
 * What a persona sheet reads about one battle check: the frame, the round, the
 * player's range, whether the target is below half and whether the party stands
 * beside them. Sheets without entries never read it.
 */
export function battleSituation(battle, actor, targetActor = null) {
    const friends = Object.values(battle?.actors ?? {}).filter(other => other.side === 'party' && other.id !== actor?.id && standing(other));
    return {
        frame: battle?.frame ?? null,
        round: battle?.round ?? null,
        range: actor?.position ?? null,
        targetHurt: Boolean(targetActor && targetActor.side === 'foe' && targetActor.hpMax > 0 && targetActor.hp * 2 < targetActor.hpMax),
        alone: friends.length === 0,
        hurt: Boolean(actor && actor.hpMax > 0 && actor.hp * 2 <= actor.hpMax),
    };
}

/** The player's target: the exploration rule plus the battle modifiers. */
export function pcTarget({ sheet, actor, skill, band, tierId, extra = [], situation = null }) {
    const mods = [...ownModifiers(actor), ...extra];
    if (situation && hasSheetEntries(sheet)) mods.push(...sheetModifiers(sheet, { ...situation, skill, battle: true }));
    return computeTarget({ sheet, skill, band, tierId, extra: mods });
}

/** A member's target: role rating, band, tier, situational capped at 20. */
export function memberTarget({ actor, band, tierId, extra = [], frame = null }) {
    // A light sheet's trait (plan 8.6) joins the same capped list.
    const trait = actor?.trait ? memberModifiers(actor.trait, { battle: true, frame, hurt: actor.hpMax > 0 && actor.hp * 2 <= actor.hpMax }) : [];
    const mods = [...ownModifiers(actor), ...extra, ...trait].filter(entry => entry && entry.value);
    const situational = clamp(sumModifiers(mods), -SITUATIONAL_CAP, SITUATIONAL_CAP);
    const target = clamp(actor.rating + BANDS[band] + TIERS[tierId].targetMod + situational, 5, 95);
    return { target, rating: actor.rating, modifiers: mods };
}

/** An enemy's target against one defender. */
export function enemyTarget({ battle, enemy, defender, tierId }) {
    const escalation = escalationLevel(battle) * ESCALATION_STEP;
    const mods = [...ownModifiers(enemy), ...againstModifiers(defender)];
    if (escalation) mods.push({ source: 'escalation', value: escalation });
    const tier = BATTLE_TIERS[tierId];
    const target = clamp(enemy.accuracy + tier.enemyAccuracy + sumModifiers(mods), 5, 95);
    return { target, modifiers: mods };
}

export function partyOutcome(roll, target, tierId) {
    const outcome = bkOutcome(roll, target, partyTier(tierId));
    return { outcome, key: outcomeKey(outcome) };
}

export function enemyOutcome(roll, target) {
    const outcome = bkOutcome(roll, target, ENEMY_TIER);
    return { outcome, key: outcomeKey(outcome) };
}

export function partyChance(target, tierId) {
    return successChance(target, partyTier(tierId));
}

export function bandUp(band, steps = 1) {
    const index = PARTY_BAND_ORDER.indexOf(band);
    const capped = Math.min(PARTY_BAND_ORDER.indexOf('heavy'), Math.max(0, index) + steps);
    return PARTY_BAND_ORDER[capped];
}

/** Party harm for an outcome key, before weakness and Guard. */
export function partyHarm(band, key) {
    const base = PARTY_HARM[band] ?? PARTY_HARM.solid;
    switch (key) {
        case 'criticalSuccess': return Math.ceil(base * 1.5);
        case 'success': return base;
        case 'partial': return Math.ceil(base * 0.5);
        default: return 0;
    }
}

export function weaknessFactor(target, tags) {
    const list = tags.filter(Boolean);
    if (list.some(tag => target.weak?.includes(tag))) return { factor: 1.5, weak: true, resist: false };
    if (list.some(tag => target.resist?.includes(tag))) return { factor: 0.5, weak: false, resist: true };
    return { factor: 1, weak: false, resist: false };
}

/** Enemy harm for an outcome key at this tier. */
export function enemyHarm(band, key, tierId) {
    const row = ENEMY_HARM[band] ?? ENEMY_HARM.solid;
    const base = row[key] ?? 0;
    return base > 0 ? Math.max(1, Math.round(base * BATTLE_TIERS[tierId].enemyHarm)) : 0;
}

/**
 * Lands harm on an actor: Shielded absorbs, Braced halves, Exposed adds
 * half and skips Guard, Guard soaks the rest unless pastGuard.
 * Returns { taken, guardLost, absorbed, guardBroke, zeroed }.
 */
export function applyHarm(actor, amount, { pastGuard = false, ignoreGuard = false, harmTaken = 0 } = {}) {
    const result = { taken: 0, guardLost: 0, absorbed: 0, guardBroke: false, zeroed: false };
    if (!(amount > 0) || !standing(actor)) return result;
    let left = amount;
    if (harmTaken) left = Math.ceil(left * (1 + harmTaken));
    if (actor.poolScale > 0 && actor.poolScale < 1) left = Math.max(1, Math.ceil(left * actor.poolScale));
    if (!pastGuard && hasBattleStatus(actor, 'shielded')) {
        const absorb = Math.min(left, BATTLE_STATUSES.shielded.absorb);
        left -= absorb;
        result.absorbed = absorb;
        removeBattleStatus(actor, 'shielded');
    }
    if (!pastGuard && hasBattleStatus(actor, 'braced') && left > 0) {
        left = Math.ceil(left / 2);
    }
    let skipGuard = pastGuard || ignoreGuard;
    if (!pastGuard && hasBattleStatus(actor, 'exposed') && left > 0) {
        left = Math.ceil(left * 1.5);
        skipGuard = true;
        removeBattleStatus(actor, 'exposed');
    }
    if (!skipGuard && actor.guard > 0 && left > 0) {
        const soak = Math.min(actor.guard, left);
        actor.guard -= soak;
        left -= soak;
        result.guardLost = soak;
        result.guardBroke = actor.guard === 0;
    }
    if (left > 0) {
        const before = actor.hp;
        actor.hp = Math.max(0, actor.hp - left);
        result.taken = before - actor.hp;
        result.zeroed = actor.hp === 0;
    }
    return result;
}

export function healActor(actor, amount) {
    const before = actor.hp;
    actor.hp = Math.min(actor.hpMax, actor.hp + Math.max(0, amount));
    return actor.hp - before;
}

export function effectiveSpeed(actor) {
    return actor.speed + statusModifier(actor, 'speed');
}

export function actsLast(actor) {
    return hasBattleStatus(actor, 'staggered') || hasBattleStatus(actor, 'lost-tempo');
}

/** Speed order: faster first, Staggered and Lost Tempo last, party wins ties. */
export function speedOrder(actors) {
    return [...actors].sort((a, b) => {
        const lastA = actsLast(a) ? 1 : 0;
        const lastB = actsLast(b) ? 1 : 0;
        if (lastA !== lastB) return lastA - lastB;
        const speed = effectiveSpeed(b) - effectiveSpeed(a);
        if (speed) return speed;
        if (a.side !== b.side) return a.side === 'party' ? -1 : 1;
        return byId(a, b);
    });
}

export function hpShare(actors) {
    const max = actors.reduce((sum, actor) => sum + actor.hpMax, 0);
    const now = actors.reduce((sum, actor) => sum + (actor.out === 'dead' ? 0 : actor.hp), 0);
    return max ? now / max : 0;
}

export function ratio(actor) {
    return actor.hpMax ? actor.hp / actor.hpMax : 0;
}

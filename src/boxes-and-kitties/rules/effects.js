// The closed effects list (INV-06) and how a sealed outcome row becomes the
// concrete effects committed to the log (INV-05).
//
// resolve* functions may use the campaign dice (calamity draws, scar ties);
// applyEffect never does, so state can always be rebuilt from the log.

import {
    INVENTORY_SLOTS,
    MAX_STATUSES,
    SCAR_MAX_HEALTH_COST,
    SUPPLIES_MAX,
} from './constants.js';
import { clone } from './canonical.js';
import { pickIndex, rollFor } from './dice.js';
import { itemBonusValue } from './character.js';
import { isKeyItem } from './adventure.js';
import { isBonded, regardEffects } from './bonds.js';
import { applyKamigeEffect, isKamigeEffect } from './kamige-conditions.js';
import { allowedMove } from './meters.js';
import { stowItem } from './trade.js';
import { sheetStatusTurns } from './persona-sheet.js';
import { startMorale } from './party.js';
import { findPartnerMember } from './talk-targets.js';
import { LOYALTY_MAX } from './tables/battle-v1.js';
import {
    DISPOSITION_MAX,
    DISPOSITION_MIN,
    EFFECT_TYPES,
    LENGTHS,
    STATUSES,
    TIERS,
} from './tables/v1.js';

const EFFECT_TYPE_SET = new Set(EFFECT_TYPES);

export class EffectError extends Error {
    constructor(message) {
        super(message);
        this.name = 'EffectError';
        this.code = 'bad_effect';
    }
}

function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
}

function requireInteger(effect, key = 'value') {
    if (!Number.isInteger(effect[key])) throw new EffectError(`${effect.type} needs an integer ${key}`);
    return effect[key];
}

function ensureExtra(state) {
    state.clocks ??= {};
    state.clocks.extra ??= {};
    return state.clocks.extra;
}

export function isKnownEffect(type) {
    return EFFECT_TYPE_SET.has(type);
}

function addStatus(state, id) {
    if (!STATUSES[id]) throw new EffectError(`Unknown status: ${id}`);
    const statuses = state.sheet.statuses;
    const existing = statuses.find(status => status.id === id);
    if (existing) {
        existing.since = state.turn;
        return;
    }
    statuses.push({ id, since: state.turn });
    while (statuses.length > MAX_STATUSES) statuses.shift();
}

function removeStatus(state, id) {
    state.sheet.statuses = state.sheet.statuses.filter(status => status.id !== id);
}

function findItemIndex(state, key) {
    return state.sheet.inventory.findIndex(item => item.key === key);
}

/**
 * Applies one concrete effect to a state, in place. No dice, no clock reads:
 * the same log always rebuilds the same state.
 */
export function applyEffect(state, effect) {
    // A kamige's own effects (meters and bonds) live in its pack, beside the closed list.
    if (state.kamige && isKamigeEffect(effect?.type)) {
        applyKamigeEffect(state, effect);
        return;
    }
    if (!effect || !isKnownEffect(effect.type)) {
        throw new EffectError(`Unknown effect: ${effect?.type}`);
    }
    const sheet = state.sheet;
    switch (effect.type) {
        case 'health': {
            const value = requireInteger(effect);
            sheet.health.now = clamp(sheet.health.now + value, 0, sheet.health.max);
            return;
        }
        case 'resolve': {
            const value = requireInteger(effect);
            sheet.resolve.now = clamp(sheet.resolve.now + value, 0, sheet.resolve.max);
            return;
        }
        case 'supplies': {
            const value = requireInteger(effect);
            sheet.supplies = clamp(sheet.supplies + value, 0, SUPPLIES_MAX);
            if (sheet.supplies === 0) addStatus(state, 'exhausted');
            else removeStatus(state, 'exhausted');
            return;
        }
        case 'doom': {
            const value = requireInteger(effect);
            if (value < 0) {
                if (effect.rule !== 'time-crit' || value !== -1) {
                    throw new EffectError('Doom only lowers by one, through the time-crit rule');
                }
                ensureExtra(state).timeCritAct = state.act;
            }
            const doom = state.clocks.doom;
            doom.now = clamp(doom.now + value, 0, doom.max);
            return;
        }
        case 'objective': {
            const value = requireInteger(effect);
            if (value < 0) throw new EffectError('Objective progress never goes backwards');
            const objective = state.clocks.objective;
            objective.now = clamp(objective.now + value, 0, objective.max);
            return;
        }
        case 'status.add':
            addStatus(state, effect.id);
            return;
        case 'status.remove':
            removeStatus(state, effect.id);
            return;
        case 'item.add': {
            if (!effect.item?.key) throw new EffectError('item.add needs an item with a key');
            const adventure = state.adventure;
            if (adventure && isKeyItem(effect.item)) {
                // Key items live in the pockets and are never silently dropped: a full
                // set of pockets (POCKETS_MAX shapes puzzle authoring) still takes one more.
                if (adventure.pockets.some(item => item.key === effect.item.key)) return;
                adventure.pockets.push(clone(effect.item));
                return;
            }
            if (findItemIndex(state, effect.item.key) !== -1) return;
            if (state.trade?.held && sheet.inventory.length >= INVENTORY_SLOTS) {
                // Trading campaigns hold the new item and ask the player to make room.
                stowItem(state, effect.item);
                return;
            }
            if (sheet.inventory.length >= INVENTORY_SLOTS) {
                if (adventure && !adventure.leftBehind.some(item => item.key === effect.item.key)) {
                    adventure.leftBehind.push(clone(effect.item));
                }
                return;
            }
            sheet.inventory.push(clone(effect.item));
            return;
        }
        case 'item.use': {
            const index = findItemIndex(state, effect.key);
            if (index === -1) return;
            const item = sheet.inventory[index];
            if (Number.isInteger(item.uses)) {
                item.uses -= 1;
                if (item.uses <= 0) sheet.inventory.splice(index, 1);
            } else {
                item.damaged = true;
            }
            return;
        }
        case 'item.damage': {
            const index = findItemIndex(state, effect.key);
            if (index !== -1) sheet.inventory[index].damaged = true;
            return;
        }
        case 'item.lose': {
            const index = findItemIndex(state, effect.key);
            if (index !== -1) sheet.inventory.splice(index, 1);
            else if (state.adventure && effect.pocket === true) {
                // Only a Combine or a Give names a pocket; no stake ever does.
                state.adventure.pockets = state.adventure.pockets.filter(item => item.key !== effect.key);
            }
            return;
        }
        case 'npc.disposition': {
            const value = requireInteger(effect);
            const npc = state.npcs?.[effect.npc];
            if (npc) {
                if (!npc.alive) return;
                npc.disposition = clamp((npc.disposition || 0) + value, DISPOSITION_MIN, DISPOSITION_MAX);
                return;
            }
            const member = findPartnerMember(state, effect.npc);
            if (!member) return;
            member.loyalty = clamp((Number(member.loyalty) || 0) + value, 0, LOYALTY_MAX);
            member.morale = startMorale(member);
            return;
        }
        case 'npc.kill': {
            const npc = state.npcs?.[effect.npc];
            if (npc) npc.alive = false;
            if (state.scene?.npcsPresent) state.scene.npcsPresent = state.scene.npcsPresent.filter(id => id !== effect.npc);
            return;
        }
        case 'fact.reveal':
            state.revealedFacts ??= [];
            if (!state.revealedFacts.includes(effect.id)) state.revealedFacts.push(effect.id);
            return;
        case 'flag.set':
            state.flags ??= {};
            state.flags[effect.id] = true;
            return;
        case 'scene.move':
            if (typeof effect.location !== 'string' || !effect.location) throw new EffectError('scene.move needs a location');
            state.scene.location = effect.location;
            return;
        case 'scar.add': {
            sheet.scars.push({ group: effect.group, source: effect.source || null, turn: state.turn });
            const cost = Number.isInteger(effect.maxHealthCost) && effect.maxHealthCost > 0 ? effect.maxHealthCost : SCAR_MAX_HEALTH_COST;
            sheet.health.max = Math.max(1, sheet.health.max - cost);
            sheet.health.now = Math.min(sheet.health.now, sheet.health.max);
            return;
        }
        case 'secondWind.spend':
            if (!(sheet.secondWinds > 0)) throw new EffectError('No Second Wind left');
            sheet.secondWinds -= 1;
            if (effect.pool === 'resolve') {
                sheet.resolve.now = 1;
            } else {
                sheet.health.now = 1;
            }
            return;
        case 'momentum': {
            const had = sheet.statuses.find(status => status.id === 'inspired');
            addStatus(state, 'inspired');
            const stackMax = Number.isInteger(effect.stack) ? Math.max(1, Math.min(2, effect.stack)) : 1;
            if (had && stackMax > 1) had.stacks = Math.min(stackMax, (had.stacks || 1) + 1);
            return;
        }
        case 'mark': {
            // A signature rule's counter (Prep tokens, the noticed flag), kept with the clocks.
            if (typeof effect.key !== 'string' || !/^[a-z][a-z-]{0,23}$/.test(effect.key)) throw new EffectError('mark needs a key');
            const value = requireInteger(effect);
            const max = Number.isInteger(effect.max) ? effect.max : 9;
            const marks = (ensureExtra(state).marks ??= {});
            marks[effect.key] = clamp((marks[effect.key] || 0) + value, 0, max);
            return;
        }
        default:
            throw new EffectError(`Unhandled effect: ${effect.type}`);
    }
}

// Effects only touch these parts of the state, so the long history (turns, journal,
// offered choices) is shared with the original instead of being copied every check.
const EFFECT_FIELDS = ['sheet', 'clocks', 'npcs', 'party', 'flags', 'revealedFacts', 'scene', 'adventure', 'kamige'];

export function effectDraft(state) {
    const draft = { ...state };
    for (const field of EFFECT_FIELDS) {
        if (state[field] !== undefined) draft[field] = clone(state[field]);
    }
    return draft;
}

/**
 * Applies a list of effects to a copy of the state and returns the copy.
 */
export function applyEffects(state, effects) {
    const next = effectDraft(state);
    for (const effect of effects) applyEffect(next, effect);
    return next;
}

const HARM_SOURCE_GROUPS = {
    physical: 'combat',
    calamity: 'combat',
    critical: 'combat',
    bleeding: 'utility',
    poisoned: 'utility',
    nerve: 'social',
    resolve: 'social',
};

/**
 * The skill group a Scar lands in, from what dealt the blow. An unknown
 * source is settled with the campaign dice.
 */
export function scarGroupFor(source, ctx) {
    if (HARM_SOURCE_GROUPS[source]) return HARM_SOURCE_GROUPS[source];
    const groups = ['combat', 'utility', 'social'];
    return groups[pickIndex(rollFor(ctx.seed, ctx.campaignId, ctx.turn, 'scar'), groups.length)];
}

function bestToolKey(state) {
    let best = null;
    for (const item of state.sheet.inventory) {
        const value = itemBonusValue(item);
        if (value > 0 && (!best || value > best.value)) best = { key: item.key, value };
    }
    return best?.key || null;
}

/**
 * Picks a Calamity card for a marker, or null when the deck has none left.
 */
export function drawCalamity(state, marker, ctx) {
    const tier = TIERS[ctx.tierId];
    const used = new Set(state.clocks?.extra?.calamitiesUsed || []);
    let deck = (ctx.world?.sealed?.calamities || []).filter(card => !used.has(card.id));
    if (tier.calamity.minorOnly) deck = deck.filter(card => card.minor);
    if (!deck.length) return null;
    const stakes = new Set(marker.stakes || []);
    const matching = deck.filter(card => stakes.has(card.stake));
    const pool = matching.length ? matching : deck;
    const roll = rollFor(ctx.seed, ctx.campaignId, ctx.turn, marker.slot);
    return pool[pickIndex(roll, pool.length)];
}

function concreteCardEffect(state, effect) {
    if ((effect.type === 'item.lose' || effect.type === 'item.damage') && effect.pick) {
        const key = effect.pick === 'best-tool' ? bestToolKey(state) : null;
        return key ? { type: effect.type, key, source: 'calamity' } : null;
    }
    const out = { ...effect };
    if (out.type === 'health' && !out.source) out.source = 'calamity';
    return out;
}

function stillMeaningful(state, effect) {
    switch (effect.type) {
        case 'item.use':
        case 'item.damage':
        case 'item.lose':
            return findItemIndex(state, effect.key) !== -1
                || (effect.type === 'item.lose' && effect.pocket === true && Boolean(state.adventure?.pockets?.some(item => item.key === effect.key)));
        case 'item.add':
            if (state.adventure && isKeyItem(effect.item)) return !state.adventure.pockets.some(item => item.key === effect.item.key);
            return state.sheet.inventory.length < INVENTORY_SLOTS || Boolean(state.adventure);
        case 'npc.disposition':
            return Boolean(state.npcs?.[effect.npc]?.alive) || Boolean(findPartnerMember(state, effect.npc));
        case 'npc.kill':
            return Boolean(state.npcs?.[effect.npc]?.alive);
        case 'fact.reveal':
            return !(state.revealedFacts || []).includes(effect.id);
        case 'doom':
            if (effect.value < 0) return state.clocks?.extra?.timeCritAct !== state.act && state.clocks.doom.now > 0;
            return true;
        case 'scene.move':
            return state.scene?.location !== effect.location;
        default:
            return true;
    }
}

// Whether the npc an effect touches is a living ally (friendly or better).
function allyStanding(state, effect) {
    if (effect.type !== 'npc.kill' && effect.type !== 'npc.disposition') return false;
    const npc = state.npcs?.[effect.npc];
    return Boolean(npc?.alive) && (npc.disposition || 0) >= 1;
}

/**
 * Turns a list of sealed effects into concrete ones, simulating on a copy.
 * Calamity markers become their card's effects, Health 0 spends a Second
 * Wind (and leaves a Scar) when one is left, a heavy hit leaves the hero
 * Wounded, and effects with nothing left to act on are dropped.
 * @returns {{effects: object[], events: {type: string, data: object}[], state: object, killedBy: string|null}}
 */
export function resolveEffects(state, list, ctx) {
    const draft = effectDraft(state);
    const effects = [];
    const events = [];
    let killedBy = null;

    const commit = effect => {
        // Death is final: nothing later in the same result may heal or revive.
        if (killedBy || !stillMeaningful(draft, effect)) return;
        // In a kamige the scene chart alone decides the place, whatever a failure or a lead would do.
        if (draft.kamige && effect.type === 'scene.move') return;
        if (draft.kamige && effect.type === 'npc.disposition' && isBonded(draft, effect.npc)) {
            // Somebody bonded has meters for an attitude. A typed action moves neither.
            if (!ctx.typed) regardEffects(draft, effect).forEach(commit);
            return;
        }
        if (draft.kamige && effect.type === 'meter.add') {
            const amount = allowedMove(draft.kamige, effect);
            if (amount === 0) return;
            effect = { ...effect, amount };
        }
        const before = draft.sheet.health.now;
        const wasAlly = allyStanding(draft, effect);
        applyEffect(draft, effect);
        effects.push(effect);
        if (wasAlly && !allyStanding(draft, effect) && typeof ctx.signature?.onLoss === 'function') {
            for (const loss of ctx.signature.onLoss(effect, ctx)) commit(loss);
        }
        if (effect.type !== 'health' || effect.value >= 0) return;
        const lost = before - draft.sheet.health.now;
        if (lost > 0 && lost * 4 >= draft.sheet.health.max && draft.sheet.health.now > 0) {
            const wounded = { type: 'status.add', id: 'wounded' };
            applyEffect(draft, wounded);
            effects.push(wounded);
        }
        if (draft.sheet.health.now === 0) {
            const source = effect.source || 'physical';
            if (draft.sheet.secondWinds > 0 && !ctx.noSecondWind) {
                const group = scarGroupFor(source, ctx);
                const spend = { type: 'secondWind.spend', source };
                const scarCost = ctx.signature?.scarMaxHealthCost;
                const scar = Number.isInteger(scarCost) && scarCost !== SCAR_MAX_HEALTH_COST
                    ? { type: 'scar.add', group, source, maxHealthCost: scarCost }
                    : { type: 'scar.add', group, source };
                applyEffect(draft, spend);
                applyEffect(draft, scar);
                effects.push(spend, scar);
                events.push({ type: 'secondwind.spent', data: { source, group, left: draft.sheet.secondWinds } });
            } else {
                killedBy = source;
            }
        }
    };

    for (const effect of list) {
        if (effect.type === 'calamity') {
            if (draft.kamige && draft.kamige.systems?.calamities !== true) continue;
            const card = drawCalamity(draft, effect, ctx);
            if (!card) continue;
            const extra = ensureExtra(draft);
            extra.calamitiesUsed = [...(extra.calamitiesUsed || []), card.id];
            events.push({
                type: 'calamity.drawn',
                data: { cardId: card.id, slot: effect.slot, stake: card.stake, title: card.title, mustDepict: card.mustDepict || '' },
            });
            for (const cardEffect of card.effects || []) {
                const concrete = concreteCardEffect(draft, cardEffect);
                if (concrete && concrete.type !== 'calamity') commit(concrete);
            }
            continue;
        }
        commit({ ...effect });
    }
    return { effects, events, state: draft, killedBy };
}

/**
 * Next-check statuses used by this check: they were in the sealed target,
 * so they go before the outcome effects (which may add fresh ones).
 */
export function consumedStatusEffects(state, skill) {
    const out = [];
    for (const status of state.sheet.statuses) {
        const definition = STATUSES[status.id];
        if (!definition?.nextCheck) continue;
        const appliesToSkill = !definition.modifiers?.length
            || definition.modifiers.some(modifier => modifier.all || modifier.skills?.includes(skill));
        if (appliesToSkill) out.push({ type: 'status.remove', id: status.id });
    }
    return out;
}

/**
 * End-of-turn ticks: bleeding and poison damage, timed statuses running out
 * and overtime Doom once the act has gone past its turn budget.
 * @param {object} state state after the outcome effects
 * @param {{tierId: string, lengthId: string, signature?: {turnTick?: Function}}} ctx
 */
export function turnTickEffects(state, ctx) {
    const out = [];
    for (const status of state.sheet.statuses) {
        const definition = STATUSES[status.id];
        if (definition?.tick?.health) out.push({ type: 'health', value: definition.tick.health, source: status.id });
    }
    for (const status of state.sheet.statuses) {
        const definition = STATUSES[status.id];
        // A persona sheet may make a timed status last a turn more or less, never under one.
        const turns = definition?.turns ? Math.max(1, definition.turns + sheetStatusTurns(state.sheet, status.id)) : 0;
        if (turns && state.turn - status.since + 1 >= turns) {
            out.push({ type: 'status.remove', id: status.id });
        }
    }
    const tier = TIERS[ctx.tierId];
    const length = LENGTHS[ctx.lengthId];
    const actTurn = (state.clocks?.extra?.actTurns || 0) + 1;
    const over = actTurn - length.actBudget;
    // A kamige's chapters end with their scenes, so they have no overtime.
    if (!state.kamige && over > 0 && over % tier.overtimeDoomEvery === 0) out.push({ type: 'doom', value: 1, source: 'overtime' });
    if (typeof ctx.signature?.turnTick === 'function') out.push(...ctx.signature.turnTick(state, ctx));
    return out;
}

/**
 * Whether this turn already runs past the act's turn budget (a failure then
 * also costs one Doom, sealed when the choices are offered).
 */
export function isOverBudget(state, lengthId) {
    if (state.kamige) return false;
    const actTurn = (state.clocks?.extra?.actTurns || 0) + 1;
    return actTurn > LENGTHS[lengthId].actBudget;
}

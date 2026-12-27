import { SUPPLIES_MAX } from './constants.js';
import { actCompletes, advanceOffers } from './arc.js';
import { clone } from './canonical.js';
import { evaluateEnding } from './endings.js';
import { resolveEffects } from './effects.js';
import { activeWard, holdsEdge, isKeyItem, quickState } from './adventure.js';
import { healActor, removeBattleStatus } from './battle-math.js';
import { encounterTie } from './battle.js';
import { cardCheck } from './battle-deck.js';
import { battleItemFits } from './free-action-adjudicator.js';
import { PlayError } from './play-error.js';
import { applyPreview } from './preview.js';
import { leadCardLive, leadCards, matchTrigger, progressEvents, puzzleObjects } from './puzzles.js';
import { talkItemEvents } from './dialogue.js';
import { findPartnerMember, partnerCanReceiveGift, talkPartners } from './talk-targets.js';
import { signatureFor } from './signature.js';
import { sealChoice } from './stakes.js';
import { tradeOn } from './trade.js';
import {
    ADVENTURE_CONSUMABLES,
    BOOST_PRIMER,
    FIDDLING_LINE,
    REFUSALS,
    SCENE_OBJECTS_MAX,
    STOCK_RECIPES,
    V1_CONSUMABLE_KINDS,
} from './tables/adventure-v1.js';
import { BATTLE_STATUSES, LOYALTY_MAX } from './tables/battle-v1.js';
import { CONSUMABLES } from './tables/v1.js';

/**
 * Items used any time (bk-adventure/1). Every verb is decided here, on the
 * server: the browser only shows the verbs and reasons this module sends.
 */

const PC_ID = 'pc';
const SETTLED_PHASES = new Set(['awaiting-choice', 'awaiting-advance']);
const BATTLE_PRIMERS = new Set(['primer', 'luck']);

export function itemKind(item) {
    if (isKeyItem(item)) return 'key';
    const consumable = item?.consumable;
    if (ADVENTURE_CONSUMABLES[consumable]) return ADVENTURE_CONSUMABLES[consumable].kind;
    if (V1_CONSUMABLE_KINDS[consumable]) return V1_CONSUMABLE_KINDS[consumable];
    if (item?.bonus) return 'tool';
    return 'plain';
}

function carried(state) {
    const gear = (state.sheet?.inventory || []).map(item => ({ item, pocket: false }));
    const pockets = (state.adventure?.pockets || []).map(item => ({ item, pocket: true }));
    return [...gear, ...pockets];
}

function findCarried(state, key) {
    return carried(state).find(entry => entry.item?.key === key) ?? null;
}

export function itemTargets(state, world, people = {}) {
    const cast = new Map((world?.sealed?.cast || []).map(member => [member.id, member]));
    const npcs = (state.scene?.npcsPresent || [])
        .filter(id => state.npcs?.[id]?.alive !== false && cast.has(id))
        .map(id => ({ id, name: String(cast.get(id).name || id) }));
    const addPartner = person => {
        if (!person?.id || npcs.some(entry => entry.id === person.id)) return;
        const showOnly = !partnerCanReceiveGift(state, person);
        npcs.push({ id: person.id, name: person.name || person.id, partner: person, ...(showOnly ? { showOnly: true } : {}) });
    };
    for (const person of talkPartners(state, people)) addPartner(person);
    const talking = state.adventure?.talk;
    if (talking?.partner) addPartner({ id: talking.npc, ...talking.partner });
    const objects = (state.scene?.objects || [])
        .filter(entry => entry && typeof entry.id === 'string')
        .map(entry => ({ id: entry.id, name: String(entry.name || entry.id) }));
    for (const entry of puzzleObjects(state)) {
        if (objects.length < SCENE_OBJECTS_MAX && !objects.some(seen => seen.id === entry.id)) objects.push(entry);
    }
    return { npcs: talking ? npcs.filter(person => person.id === talking.npc) : npcs, objects };
}

function nextHiddenFact(state, world) {
    const revealed = new Set(state.revealedFacts || []);
    return (world?.sealed?.facts || []).find(fact => fact.hidden && !revealed.has(fact.id))?.id ?? null;
}

function hasStatus(state, id) {
    return (state.sheet?.statuses || []).some(status => status.id === id);
}

function remedyUseful(state, consumable) {
    const effects = CONSUMABLES[consumable]?.effects || [];
    return effects.some(effect => {
        if (effect.type === 'health') return state.sheet.health.now < state.sheet.health.max;
        if (effect.type === 'resolve') return state.sheet.resolve.now < state.sheet.resolve.max;
        if (effect.type === 'supplies') return state.sheet.supplies < SUPPLIES_MAX;
        if (effect.type === 'status.remove') return hasStatus(state, effect.id);
        return false;
    });
}

function battlePc(state) {
    return state.mode === 'battle' ? state.battle?.actors?.[PC_ID] ?? null : null;
}

function battleRemedyUseful(state, consumable) {
    const pc = battlePc(state);
    if (!pc || !battleItemFits(consumable, state.battle.frame)) return false;
    return (CONSUMABLES[consumable]?.effects || []).some(effect => {
        if (effect.type === 'status.remove') return hasStatus(state, effect.id) || (pc.statuses || []).some(status => status.id === effect.id);
        return pc.hp < pc.hpMax;
    });
}

function useReason(state, item, { tierId, world }) {
    const battle = state.mode === 'battle';
    const kind = itemKind(item);
    if (item.damaged) return 'It is damaged';
    if (kind === 'key') return 'Show it, or use it on something';
    if (kind === 'gift') return 'Give it to someone';
    if (kind === 'tool') return 'It helps by itself when a check fits it';
    if (kind === 'plain') return 'Nothing to use it for here';
    if (battle && kind !== 'remedy' && !BATTLE_PRIMERS.has(kind)) return 'No use in the middle of a fight';
    if (quickState(state, tierId).left <= 0) return battle ? 'No quick use left this round' : 'No quick use left this turn';
    if (kind === 'remedy') {
        if (battle) return battleRemedyUseful(state, item.consumable) ? null : 'No use in this fight right now';
        return remedyUseful(state, item.consumable) ? null : 'You do not need it now';
    }
    if (kind === 'luck' && holdsEdge(state, 'edge')) return 'You already hold an Edge';
    if (kind === 'ward' && activeWard(state)) return 'You already carry a ward';
    if (kind === 'insight' && !nextHiddenFact(state, world)) return 'Nothing more to learn from it here';
    if (kind === 'shortcut') {
        if (state.adventure.once?.shortcut === state.act) return 'One shortcut each act';
        if (state.clocks.objective.now >= state.clocks.objective.max) return 'The goal is already in reach';
    }
    return null;
}

/** Each verb for one item, with the reason when it cannot be used now. */
export function itemVerbs(state, item, { tierId, world, targets = itemTargets(state, world) } = {}) {
    const battle = state.mode === 'battle';
    const fiddled = quickState(state, tierId).wrongLeft <= 0 ? FIDDLING_LINE : null;
    const fight = battle ? 'Not in the middle of a fight' : null;
    const others = carried(state).length > 1 ? null : 'Nothing else to combine it with';
    const gift = itemKind(item) === 'gift' || handsOver(state, item);
    const verb = (id, reason) => ({ id, enabled: !reason, reason: reason || null });
    return [
        verb('use', useReason(state, item, { tierId, world })),
        verb('combine', fight || others || fiddled),
        verb('show', fight || (targets.npcs.length ? null : 'Nobody here to show it to') || fiddled),
        verb('give', fight || (targets.npcs.some(person => !person.showOnly) ? null : 'Nobody here to give it to') || (gift ? null : fiddled)),
        verb('use-on', fight || (targets.objects.length ? null : 'Nothing here to use it on') || fiddled),
    ];
}

function handsOver(state, item) {
    return tradeOn(state) && !isKeyItem(item);
}

function tokens(item) {
    const words = String(item?.name || '').toLowerCase().match(/[a-z]+/g) || [];
    return new Set([...(item?.tags || []).map(tag => String(tag).toLowerCase()), ...words]);
}

function stockRecipe(a, b) {
    if (isKeyItem(a) || isKeyItem(b)) return null;
    const ta = tokens(a);
    const tb = tokens(b);
    return STOCK_RECIPES.find(recipe => (ta.has(recipe.a) && tb.has(recipe.b)) || (ta.has(recipe.b) && tb.has(recipe.a))) ?? null;
}

function refusal(state) {
    return REFUSALS[(state.adventure.counters?.item ?? 0) % REFUSALS.length];
}

function useEffects(state, item, world) {
    const kind = itemKind(item);
    const spend = { type: 'item.use', key: item.key, source: 'item' };
    if (kind === 'remedy') return { effects: [spend, ...clone(CONSUMABLES[item.consumable]?.effects || [])] };
    if (item.consumable === 'boost-15') {
        return { effects: [spend], prime: [{ source: item.key, value: BOOST_PRIMER.value, left: BOOST_PRIMER.checks }] };
    }
    const rule = ADVENTURE_CONSUMABLES[item.consumable];
    if (kind === 'primer') {
        return { effects: [spend], prime: [{ source: item.key, value: rule.primer.value, group: rule.primer.group, left: rule.primer.checks }] };
    }
    if (kind === 'luck') return { effects: [spend], prime: [{ source: item.key, edge: rule.edge, left: 1 }] };
    if (kind === 'ward') return { effects: [spend], prime: [{ source: item.key, ward: rule.ward, left: 1 }] };
    if (kind === 'insight') return { effects: [spend, { type: 'fact.reveal', id: nextHiddenFact(state, world) }] };
    if (kind === 'shortcut') return { effects: [spend, ...clone(rule.effects)], once: 'shortcut' };
    return null;
}

function battleUse(state, item) {
    const battle = clone(state.battle);
    const pc = battle.actors[PC_ID];
    const effects = [{ type: 'item.use', key: item.key, source: 'battle' }];
    for (const effect of CONSUMABLES[item.consumable]?.effects || []) {
        if (effect.type === 'health' && battle.frame === 'fight') healActor(pc, effect.value);
        if (effect.type === 'resolve' && battle.frame === 'showdown') healActor(pc, effect.value);
        if (effect.type === 'status.remove') {
            if (BATTLE_STATUSES[effect.id]) removeBattleStatus(pc, effect.id);
            effects.push({ type: 'status.remove', id: effect.id, source: 'battle' });
        }
    }
    return { effects, battle };
}

// Show, Give, Use on and Combine first try every lead's next step; a match
// is never a wrong try and never uses the item up unless the step says so.
function puzzleMatch(state, input) {
    if (!['show', 'give', 'use-on', 'combine'].includes(input.verb)) return null;
    // A companion can help present the proof, and the narrator can confirm
    // it at the table. Check a direct step first, then any open local Show step here.
    if (input.verb === 'show' && input.partner) {
        const direct = matchTrigger(state, { type: 'show', item: input.item.key, npc: input.npc });
        if (direct) return direct;
        for (const npc of state.scene?.npcsPresent ?? []) {
            if (!state.npcs?.[npc]?.alive) continue;
            const match = matchTrigger(state, { type: 'show', item: input.item.key, npc });
            if (match?.entry.status === 'open') return match;
        }
        return null;
    }
    return matchTrigger(state, {
        type: input.verb,
        item: input.item.key,
        ...(input.verb === 'combine' ? { withItem: input.other?.key } : {}),
        ...(input.verb === 'show' || input.verb === 'give' ? { npc: input.npc } : {}),
        ...(input.verb === 'use-on' ? { object: input.object } : {}),
    });
}

function act(state, input, outcome) {
    const kind = itemKind(input.item);
    const lead = puzzleMatch(state, input);
    if (lead) return { result: 'matched', lead, line: lead.step.reveal };
    if (input.verb === 'use') {
        if (state.mode === 'battle' && kind === 'remedy') return { result: 'applied', quick: true, ...battleUse(state, input.item) };
        return { result: 'applied', quick: true, ...useEffects(state, input.item, input.world) };
    }
    if (input.verb === 'combine') {
        const recipe = stockRecipe(input.item, input.other);
        if (!recipe) return { result: 'no-match', wrong: true, line: refusal(state) };
        const made = { ...clone(recipe.makes), key: `m${state.turn}-${state.adventure.counters?.item ?? 0}`, damaged: false };
        const lose = entry => ({ type: 'item.lose', key: entry.item.key, ...(entry.pocket ? { pocket: true } : {}) });
        return { result: 'matched', made: made.name, effects: [lose(outcome.first), lose(outcome.second), { type: 'item.add', item: made }] };
    }
    if (input.verb === 'give' && kind === 'gift') {
        if (input.partner) {
            const member = findPartnerMember(state, input.npc, input.partner);
            if (!member) return { result: 'refused', line: `${input.partner.name} cannot take gifts right now.` };
            if ((Number(member.loyalty) || 0) >= LOYALTY_MAX) {
                return { result: 'refused', line: `${input.partner.name} already trusts you completely and waves the gift away.` };
            }
        }
        const once = `gift:${input.npc}`;
        if (state.adventure.once?.[once] === state.act) return { result: 'refused', line: state.kamige ? 'They already have a gift from you this chapter.' : 'They already have a gift from you this act.' };
        const value = ADVENTURE_CONSUMABLES[input.item.consumable].disposition;
        return { result: 'applied', once, ...(state.kamige ? { line: 'They take it with thanks.' } : {}), effects: [{ type: 'item.use', key: input.item.key, source: 'item' }, { type: 'npc.disposition', npc: input.npc, value, ...(state.kamige ? { source: 'gift' } : {}) }] };
    }
    if (input.verb === 'give' && handsOver(state, input.item)) {
        if (input.partner && !findPartnerMember(state, input.npc, input.partner)) {
            return { result: 'refused', line: `${input.partner.name} cannot take items right now.` };
        }
        // With trading on anything ordinary can change hands; the first thing each act warms them.
        const once = `gift:${input.npc}`;
        const lose = { type: 'item.lose', key: input.item.key };
        if (state.adventure.once?.[once] === state.act) return { result: 'applied', line: 'They take it with thanks.', effects: [lose] };
        return { result: 'applied', once, ...(state.kamige ? { line: 'They take it with thanks.' } : {}), effects: [lose, { type: 'npc.disposition', npc: input.npc, value: 1, ...(state.kamige ? { source: 'gift' } : {}) }] };
    }
    return { result: 'no-match', wrong: true, line: refusal(state) };
}

function sealCtx(state, game, set, index) {
    return {
        state,
        world: game.world,
        tierId: game.tierId,
        lengthId: game.lengthId,
        turn: state.turn,
        set,
        index,
        seed: game.seed,
        campaignId: game.campaignId,
        consumables: CONSUMABLES,
        signature: signatureFor(game.signatureId ?? 'none'),
    };
}

const SEALED_FIELDS = ['target', 'chance', 'modifiers', 'sealed'];

/**
 * The same for a Battle round's cards: the same ids, the same round, only
 * their shown odds, so they match what the player's check will roll now
 * that a primer, an Edge or a remedy is in play. The round resolves every
 * check afresh either way; this keeps the numbers on the cards honest.
 */
function resealBattle(after, game) {
    const battle = after.battle;
    const pc = battle?.actors?.pc;
    if (!pc || battle.result) return null;
    const changed = [];
    for (const offered of after.choices?.offered || []) {
        if (!offered.card || !Number.isInteger(offered.target)) continue;
        const fresh = cardCheck({ battle, sheet: after.sheet, pc, tierId: game.tierId, card: offered.card, adventure: after.adventure });
        const edge = fresh.edge ?? null;
        const same = fresh.target === offered.target && fresh.chance === offered.chance
            && JSON.stringify(fresh.modifiers) === JSON.stringify(offered.modifiers) && edge === (offered.edge ?? null);
        if (!same) changed.push({ id: offered.id, target: fresh.target, chance: fresh.chance, modifiers: fresh.modifiers, edge });
    }
    if (!changed.length) return null;
    const set = after.choices?.set ?? 0;
    return { type: 'choices.resealed', turn: after.turn, data: { turn: after.turn, set, round: battle.round, choices: changed } };
}

/**
 * Seals the offered cards again against the state after an item use, and
 * returns a choices.resealed event for the cards whose odds or rows moved.
 */
export function resealOffered(after, game) {
    if (after.mode === 'dialogue' || after.phase !== 'awaiting-choice') return null;
    if (after.mode === 'battle') return resealBattle(after, game);
    const set = after.choices?.set ?? 0;
    const changed = [];
    for (const card of after.choices?.offered || []) {
        const index = Number(/c(\d+)$/.exec(String(card.id))?.[1]);
        if (!card.sealed || !Number.isInteger(card.target) || !Number.isInteger(index)) continue;
        const fresh = sealChoice(card, sealCtx(after, game, set, index));
        const edge = fresh.edge ?? null;
        const same = SEALED_FIELDS.every(key => JSON.stringify(fresh[key]) === JSON.stringify(card[key])) && edge === (card.edge ?? null);
        if (!same) changed.push({ id: card.id, target: fresh.target, chance: fresh.chance, modifiers: fresh.modifiers, sealed: fresh.sealed, edge });
    }
    const held = after.choices?.leads ?? [];
    const leads = after.choices?.finale ? [] : leadCards(after, game, set);
    const leadsMoved = JSON.stringify(leads) !== JSON.stringify(held.filter(card => leadCardLive(after, card)))
        || held.some(card => !leadCardLive(after, card));
    // A lead that took a fight off the table takes its card with it.
    const fightGone = Boolean(after.choices?.encounter?.encounterId) && encounterTie(after, after.choices.encounter.encounterId) === 'remove';
    if (!changed.length && !leadsMoved && !fightGone) return null;
    return {
        type: 'choices.resealed',
        turn: after.turn,
        data: { turn: after.turn, set, choices: changed, ...(leadsMoved ? { leads } : {}), ...(fightGone ? { encounter: null } : {}) },
    };
}

/**
 * What an item use or a hint between turns closes at once, as a turn would:
 * the campaign when Health, Resolve or Doom ran out, else the act when its
 * goal is now full (the act break is offered straight away: no turn passed,
 * so there is nothing to narrate). Battles and talks close these themselves.
 */
export function settleEvents(after, game) {
    if (after.status !== 'active' || (after.mode && after.mode !== 'exploration')) return [];
    const ending = evaluateEnding(after, game.world, { signatureId: game.signatureId ?? 'none' });
    if (ending) return [{ type: 'ending.triggered', turn: after.turn, data: { ...ending, at: game.at ?? null } }];
    if (after.phase !== 'awaiting-choice' || after.advance || !actCompletes(after)) return [];
    return [{ type: 'act.completed', turn: after.turn, data: { act: after.act, offers: advanceOffers(after), settled: true } }];
}

/**
 * One item action, as the events to commit. The caller has already checked
 * the campaign is live, settled and that the request is new.
 */
export function actOnItem(state, game, input) {
    if (!state.adventure) throw new PlayError(409, 'adventure_off', 'This campaign plays without the adventure rules.');
    if (!SETTLED_PHASES.has(state.phase) || state.pending) throw new PlayError(409, 'not_settled', 'Wait for the table to settle first.');
    const first = findCarried(state, input.itemKey);
    if (!first) throw new PlayError(409, 'no_item', 'You are not carrying that.');
    const targets = itemTargets(state, game.world, game);
    const verbs = itemVerbs(state, first.item, { tierId: game.tierId, world: game.world, targets });
    const verb = verbs.find(entry => entry.id === input.verb);
    if (!verb) throw new PlayError(400, 'bad_verb', 'Unknown item verb.');
    if (!verb.enabled) throw new PlayError(409, 'item_unavailable', verb.reason);
    const second = input.verb === 'combine' ? findCarried(state, input.withKey) : null;
    if (input.verb === 'combine' && (!second || second.item.key === first.item.key)) {
        throw new PlayError(409, 'no_item', 'Pick a second item you carry.');
    }
    const person = targets.npcs.find(npc => npc.id === input.npc);
    if (TALK_VERBS.has(input.verb) && !person) {
        throw new PlayError(409, 'no_target', 'They are not here.');
    }
    if (input.verb === 'give' && person?.showOnly) {
        throw new PlayError(409, 'item_unavailable', `${person.name} cannot take items directly.`);
    }
    // Mid-conversation, Show and Give go to the person you are talking to.
    const talking = state.mode === 'dialogue' && state.adventure.talk ? state.adventure.talk : null;
    if (talking && (input.verb === 'show' || input.verb === 'give') && input.npc !== talking.npc) {
        throw new PlayError(409, 'no_target', 'You are in the middle of talking to someone else.');
    }
    if (input.verb === 'use-on' && !targets.objects.some(entry => entry.id === input.object)) {
        throw new PlayError(409, 'no_target', 'That is not here.');
    }

    const outcome = act(state, { ...input, partner: person?.partner ?? null, showOnly: Boolean(person?.showOnly), item: first.item, other: second?.item, world: game.world }, { first, second });
    const effectCtx = {
        seed: game.seed,
        campaignId: game.campaignId,
        turn: state.turn,
        world: game.world,
        tierId: game.tierId,
        noSecondWind: true,
        signature: signatureFor(game.signatureId ?? 'none'),
    };
    const resolved = resolveEffects(state, outcome.effects || [], effectCtx);
    const acted = {
        turn: state.turn,
        action: input.verb,
        key: first.item.key,
        ...(second ? { withKey: second.item.key } : {}),
        ...(input.npc && input.verb !== 'combine' && input.verb !== 'use' ? { npc: input.npc } : {}),
        ...(input.object && input.verb === 'use-on' ? { object: input.object } : {}),
        result: outcome.result,
        ...(outcome.made ? { made: outcome.made } : {}),
        ...(outcome.line ? { line: outcome.line } : {}),
        ...(outcome.quick ? { quick: true } : {}),
        // In a conversation a wrong Show costs patience instead of a wrong try.
        ...(outcome.wrong && !(talking && TALK_VERBS.has(input.verb)) ? { wrong: true } : {}),
        ...(outcome.prime ? { prime: outcome.prime } : {}),
        ...(outcome.once ? { once: outcome.once } : {}),
        ...(outcome.battle ? { battle: outcome.battle } : {}),
        requestId: input.requestId,
    };
    const events = [{ type: 'item.acted', turn: state.turn, data: acted }];
    if (outcome.lead) {
        // The lead step's own effects and rewards, then any arrival step it leads straight into.
        const moved = progressEvents(applyPreview(state, events, game.at), game, outcome.lead, 'item', { stage: 'item' });
        events.push(...moved.events);
        const solved = moved.events.some(entry => entry.type === 'puzzle.advanced' && entry.data?.solved === true);
        if (talking) events.push(...talkItemEvents(moved.after, game, { verb: input.verb, result: outcome.result, line: outcome.line, solved }));
        return {
            events,
            outcome: { action: input.verb, result: outcome.result, line: outcome.line ?? null, made: null, effects: moved.effects, lead: { id: outcome.lead.id, step: outcome.lead.step.id } },
        };
    }
    if (resolved.effects.length) {
        events.push({ type: 'effects.applied', turn: state.turn, data: { stage: 'item', effects: resolved.effects } });
    }
    events.push(...resolved.events);
    if (talking) events.push(...talkItemEvents(applyPreview(state, events, game.at), game, { verb: input.verb, result: outcome.result, line: outcome.line }));
    return { events, outcome: { action: input.verb, result: outcome.result, line: outcome.line ?? null, made: outcome.made ?? null, effects: resolved.effects } };
}

const TALK_VERBS = new Set(['show', 'give']);

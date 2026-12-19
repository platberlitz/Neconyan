// Plays Boxes & Kitties campaigns in memory through the pure turn machine.
// Shared by the turn machine, reroll, endings and balance suites.
import crypto from 'node:crypto';

import { buildCharacter } from '../src/boxes-and-kitties/rules/character.js';
import { pickIndex, rollFor } from '../src/boxes-and-kitties/rules/dice.js';
import { LANTERN_BELOW_WORLD } from '../src/boxes-and-kitties/content/the-lantern-below.js';
import * as tm from '../src/boxes-and-kitties/rules/turn-machine.js';
import { beginEvents, startEncounter } from '../src/boxes-and-kitties/rules/battle-flow.js';
import { buildBatch, genesisHash } from '../src/boxes-and-kitties/store/events.js';
import { reduceAll } from '../src/boxes-and-kitties/store/reducer.js';
import { createInitialState } from '../src/boxes-and-kitties/store/state.js';
import { actOnItem, itemTargets, resealOffered, settleEvents } from '../src/boxes-and-kitties/rules/items.js';
import { currentStep, matchTrigger, puzzleAuthorEvents } from '../src/boxes-and-kitties/rules/puzzles.js';
import { adventureTerms } from '../src/boxes-and-kitties/rules/version.js';
import { planPlayPuzzle, playPuzzleEvent, stockPlayPuzzle } from '../src/boxes-and-kitties/modules/puzzle-draft.js';

export const CAMPAIGN_ID = 'abcdefghijklmnopqrst';

export function seedFrom(text) {
    return crypto.createHash('sha256').update(String(text)).digest('hex');
}

export function newGame({
    tierId = 'alley-cat',
    lengthId = 'standard',
    seedText = 'seed',
    archetype = 'scout',
    world = LANTERN_BELOW_WORLD,
    signatureId = 'forbidden-knowledge',
    genreId = 'cosmic-horror',
    campaignId = CAMPAIGN_ID,
    party = null,
} = {}) {
    const game = {
        campaignId,
        seed: seedFrom(seedText),
        tierId,
        lengthId,
        signatureId,
        genreId,
        world,
        at: '2026-12-09T10:00:00.000Z',
    };
    const sheet = buildCharacter({ name: 'Pip', archetype }, tierId);
    const initial = createInitialState({ sheet, world, tierId, lengthId });
    let state = commit(null, [{ type: 'campaign.begun', turn: 0, data: { campaignId, state: initial } }], game);
    if (party) state = commit(state, beginEvents(state, game, party), game);
    state = commit(state, tm.openingEvents(state, game), game);
    return { game, state };
}

/**
 * Commits events the way the store does: one hash-chained batch per command,
 * so seq moves on by one each time.
 */
export function commit(state, events, game) {
    const head = { seq: state?.seq ?? 0, hash: state?.headHash ?? genesisHash(game.campaignId) };
    const batch = buildBatch({ head, events, at: game.at });
    return reduceAll(batch.records, state);
}

/** Runs one turn machine command and commits its events. */
export function run(state, game, command, ...args) {
    const result = command(state, game, ...args);
    return { ...result, state: result.events.length ? commit(state, result.events, game) : state };
}

function best(choices, score) {
    return [...choices].sort((a, b) => score(b) - score(a) || a.id.localeCompare(b.id))[0];
}

/** The exploration set; the opt-in encounter rides beside it, so these players never start a battle. */
export function exploring(state) {
    return state.choices.offered;
}

/** Arena moves that only add a status are worth little once the foes already carry it. */
function situationalValue(card, state) {
    const effect = state.battle?.arena?.affordances?.find(item => item.id === card.situationalId)?.effect ?? {};
    if (effect.harm) return 18;
    if (!effect.status || effect.on === 'self') return 8;
    const foes = Object.values(state.battle?.actors ?? {}).filter(actor => actor.side === 'foe' && !actor.out && !actor.downed);
    const fresh = foes.some(foe => !foe.statuses.some(status => status.id === effect.status));
    return fresh ? 12 : 2;
}

function heavyAtMe(state) {
    return Object.values(state.battle?.intents ?? {}).some(intent => !intent.done && (intent.targetId === 'pc' || intent.area)
        && (intent.band === 'heavy' || intent.band === 'deadly'));
}

function cardValue(choice, state) {
    const card = choice.card || {};
    const chance = (choice.chance ?? 100) / 100;
    const pool = state.battle?.actors?.pc;
    const low = pool && pool.hp / Math.max(1, pool.hpMax) < 0.35;
    switch (card.type) {
        case 'surrender': return 1000;
        case 'objective': return 40 * chance;
        case 'item': return low ? 60 : 1;
        case 'combo': return 30 * chance;
        case 'stabilise': return 25 * chance;
        case 'power': return (card.harmBand ? 22 : 14) * chance;
        case 'strike': return 20 * chance;
        case 'situational': return situationalValue(card, state) * chance;
        case 'coordinate': return 15 * chance;
        case 'defend': return low || heavyAtMe(state) ? 18 : 6;
        case 'retreat': return low && !(state.sheet.secondWinds > 0) ? 50 * chance : 0;
        default: return 0;
    }
}

/** Plays a battle round: the best card by a simple value of chance and kind. */
export function battlePick(state) {
    return { choiceId: best(state.choices.offered, choice => cardValue(choice, state)).id };
}

/** Starts a battle straight away, as if its encounter choice had been taken. */
export function startBattle({ game, state }, encounterId) {
    const start = startEncounter(state, game, { id: 'x', kind: 'encounter', encounterId }, { spoken: null, speechGuard: null });
    return commit(state, start.events, game);
}

/**
 * Plays the battle under way to its end. `pick` chooses each round's card;
 * `onRound` sees every resolved round. Returns the state and the rounds played.
 */
export function playBattle({ game, state }, { pick = battlePick, onRound = null, maxRounds = 30 } = {}) {
    let rounds = 0;
    while (state.mode === 'battle' && state.status === 'active') {
        if (rounds++ >= maxRounds) throw new Error('battle did not end');
        const result = tm.choose(state, game, { seq: state.seq, ...pick(state, game) });
        state = result.after;
        if (onRound) onRound(result, state);
        if (state.phase === 'narrating' && state.status === 'active') state = tm.turnJob(state, game).after;
    }
    return { state, rounds };
}

/** Turns the adventure rules on and plants the campaign's leads, as Begin does. */
export function withAdventure({ game, state }) {
    const enabled = commit(state, [{ type: 'adventure.enabled', turn: state.turn, data: { ...adventureTerms(), source: 'begin' } }], game);
    return { game, state: commit(enabled, puzzleAuthorEvents(enabled, game), game) };
}

/**
 * The lead a new act adds in play, as Advance plants it with no model: the
 * same planned structure with stock words. Returns the state unchanged when
 * the act adds none.
 */
export function plantPlayLead(state, game) {
    const plan = planPlayPuzzle(state, game);
    const def = plan ? stockPlayPuzzle(plan, game.world) : null;
    return def ? commit(state, [playPuzzleEvent(plan, def, 'stock')], game) : state;
}

/** One item action between turns, as the item route commits it: the use, then what it settles or seals again. */
export function useItem(state, game, input) {
    const acted = actOnItem(state, game, input);
    const after = tm.applyPreview(state, acted.events, game.at);
    const tail = settleEvents(after, game);
    const resealed = tail.length ? null : resealOffered(after, game);
    return commit(state, [...acted.events, ...tail, ...(resealed ? [resealed] : [])], game);
}

const carriedKeys = state => new Set([...(state.sheet?.inventory || []), ...(state.adventure?.pockets || [])].map(item => item.key));

/**
 * The item move that settles a lead's next step here and now, or null: the
 * right item shown, given, used on or combined, as a player reading the
 * Leads list would. Arrival steps settle by themselves.
 */
export function leadItemMove(state, game) {
    if (!state.adventure || state.mode !== 'exploration') return null;
    const carried = carriedKeys(state);
    const targets = itemTargets(state, game.world);
    for (const [id, entry] of Object.entries(state.adventure.puzzles ?? {})) {
        if (!entry?.def || entry.status === 'solved') continue;
        const trigger = currentStep(entry)?.step?.trigger;
        if (!trigger || !['show', 'give', 'use-on', 'combine'].includes(trigger.type)) continue;
        if (![trigger.item, trigger.withItem].filter(Boolean).every(key => carried.has(key))) continue;
        if ((trigger.type === 'show' || trigger.type === 'give') && !targets.npcs.some(npc => npc.id === trigger.npc)) continue;
        if (trigger.type === 'use-on' && !targets.objects.some(object => object.id === trigger.object)) continue;
        const action = { type: trigger.type, item: trigger.item, withItem: trigger.withItem, npc: trigger.npc, object: trigger.object };
        if (matchTrigger(state, action)?.id !== id) continue;
        return {
            requestId: `lead-${id}-${state.seq}`,
            verb: trigger.type,
            itemKey: trigger.item,
            ...(trigger.withItem ? { withKey: trigger.withItem } : {}),
            ...(trigger.npc ? { npc: trigger.npc } : {}),
            ...(trigger.object ? { object: trigger.object } : {}),
        };
    }
    return null;
}

/** Players pick a choice id (or forfeit) from the offered set. */
export const PLAYERS = Object.freeze({
    random(state, game) {
        if (rollFor(game.seed, game.campaignId, state.turn, 'surprise:2') === 100) return { forfeit: true };
        const offered = exploring(state);
        return { choiceId: offered[pickIndex(rollFor(game.seed, game.campaignId, state.turn, 'surprise:1'), offered.length)].id };
    },
    cautious(state) {
        return { choiceId: best(exploring(state), choice => choice.chance).id };
    },
    /** Greedy exploration that accepts every offered encounter and fights it out. */
    fighter(state) {
        if (state.mode === 'battle') return battlePick(state);
        const encounter = state.choices.encounter;
        if (encounter) return { choiceId: encounter.id };
        return PLAYERS.greedy(state);
    },
    /**
     * Greedy, and a lead solver: settles any lead step its items can settle
     * here between turns (see leadItemMove), and takes a lead's own route
     * past a lock (the costly way, else a fair skill check) when one rides
     * beside the set.
     */
    leads(state, game) {
        const routes = state.choices.leads ?? [];
        const costly = routes.find(card => card.lead?.route === 'costly');
        if (costly) return { choiceId: costly.id };
        const skill = routes.find(card => card.lead?.route === 'skill' && card.chance >= 50);
        if (skill) return { choiceId: skill.id };
        return PLAYERS.greedy(state, game);
    },
    greedy(state) {
        const offered = exploring(state);
        const sheet = state.sheet;
        if (sheet.health.now / sheet.health.max < 0.35 || sheet.resolve.now / sheet.resolve.max < 0.35) {
            const recover = offered.filter(choice => choice.reward.includes('recover'));
            if (recover.length) return { choiceId: best(recover, choice => choice.chance).id };
        }
        const progress = offered.filter(choice => choice.reward.includes('progress'));
        return { choiceId: best(progress.length ? progress : offered, choice => choice.chance).id };
    },
});

/**
 * Plays one campaign to its sealed-ready end. Returns the final state and a
 * count of turns resolved. Throws if the campaign ever runs past the turn cap.
 */
export function playCampaign({ game, state }, player = PLAYERS.greedy, { advanceId = 'hardy', rest = 2, maxSteps = 400 } = {}) {
    let steps = 0;
    while (state.status === 'active') {
        if (steps++ > maxSteps) throw new Error('campaign did not end');
        if (state.phase === 'awaiting-choice') {
            // A lead solver uses items between turns first, free of a turn.
            const move = player === PLAYERS.leads ? leadItemMove(state, game) : null;
            if (move) {
                try {
                    state = useItem(state, game, move);
                    continue;
                } catch {
                    // Not on offer now (no quick use or wrong tries left): play the turn instead.
                }
            }
            const pick = player(state, game);
            if (pick.forfeit) {
                state = tm.forfeit(state, game, { seq: state.seq, confirm: 'forfeit' }).after;
                break;
            }
            state = tm.choose(state, game, { seq: state.seq, choiceId: pick.choiceId }).after;
            if (state.status !== 'active') break;
            if (state.phase === 'narrating') state = tm.turnJob(state, game).after;
        } else if (state.phase === 'awaiting-advance') {
            state = tm.advance(state, game, { seq: state.seq, advanceId, rest }).after;
            if (state.adventure && state.status === 'active') state = plantPlayLead(state, game);
        } else {
            throw new Error(`unexpected phase ${state.phase}`);
        }
    }
    if (state.status === 'ending') state = tm.epilogueJob(state, game).after;
    return state;
}

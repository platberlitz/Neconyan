// Puzzle leads (bk.puzzle/1, plan 5.3 to 5.7). Code owns every rule here:
// which step an action moves on, what a step gives, the three routes past a
// lock, hint prices and the automatic Nudge. Definitions live only on the
// server; the browser sees titles, goals, done steps and bought hints.

import { clone } from './canonical.js';
import { skillRating } from './character.js';
import { resolveEffects } from './effects.js';
import { evaluateCondition } from './endings.js';
import { OPEN_TABLE_ID } from './open-table.js';
import { PlayError } from './play-error.js';
import { applyPreview } from './preview.js';
import { signatureFor } from './signature.js';
import { choiceId, partialCost, sealChoice } from './stakes.js';
import {
    AUTO_NUDGE_AFTER,
    HINT_LEVELS,
    HINT_PRICES,
    POCKETS_MAX,
    PUZZLE_PATTERNS,
    PUZZLE_REWARDS,
    PUZZLE_STEPS,
    PUZZLES_PER_LENGTH,
    SCENE_OBJECTS_MAX,
    TRIGGER_TYPES,
} from './tables/adventure-v1.js';
import { BANDS, CONSUMABLES, RISKS, SKILLS, STAKES } from './tables/v1.js';
import { answerText, stockHints, stockReveal } from './puzzle-words.js';
import { PUZZLE_SCHEMA, PUZZLE_TEXT, stockPuzzles, worldPuzzleSeed } from '../worldgen/puzzles.js';

export { answerText };

const SLUG = /^[a-z0-9][a-z0-9_-]{0,47}$/;
const FLAG = /^[a-z][a-z0-9_]{0,47}$/;
const SETTLED_PHASES = new Set(['awaiting-choice', 'awaiting-advance']);
const STEP_EFFECTS = new Set(['item.add', 'item.lose', 'fact.reveal', 'npc.disposition', 'flag.set', 'scene.move']);
const REWARD_EFFECTS = new Set(['npc.disposition', 'flag.set', 'fact.reveal']);
const ROUTE_STAKES = new Set(STAKES.filter(stake => !['relationship', 'gear'].includes(stake)));
const WON = new Set(['CRITICAL SUCCESS', 'SUCCESS', 'PARTIAL SUCCESS']);
// What a solved step may do to a named encounter (plan 5.9).
export const ENCOUNTER_TIES = Object.freeze(['remove', 'soften']);
// Lead route cards ride beside the offered set; these card positions keep their ids apart.
export const LEAD_CARD_INDEX = Object.freeze({ skill: 8, costly: 9 });

const list = value => (Array.isArray(value) ? value : []);
const isText = (value, max, min = 1) => typeof value === 'string' && value.trim().length >= min && value.length <= max;

/**
 * Checks a bk.puzzle/1 definition against its world. Structure errors fail
 * it; a missing or overlong hint or done line is replaced with stock words.
 * @returns {{ok: boolean, errors: string[], repaired: string[], puzzle: object|null}}
 */
export function checkPuzzle(raw, world) {
    const errors = [];
    const repaired = [];
    const def = clone(raw ?? {});
    const sealed = world?.sealed ?? {};
    const castIds = new Set(list(sealed.cast).map(member => member?.id));
    const placeIds = new Set(list(sealed.locations).map(place => place?.id));
    const factIds = new Set(list(sealed.facts).map(fact => fact?.id));
    const flagIds = new Set(list(sealed.flags).map(flag => flag?.id));
    const encounterIds = new Set(list(sealed.encounters).map(entry => entry?.id));
    if (def.schema !== PUZZLE_SCHEMA) errors.push('schema');
    if (!SLUG.test(String(def.id ?? ''))) errors.push('id');
    if (!isText(def.title, PUZZLE_TEXT.title)) errors.push('title');
    if (!isText(def.goal, PUZZLE_TEXT.goal)) errors.push('goal');
    if (!PUZZLE_PATTERNS.includes(def.pattern)) errors.push('pattern');
    if (!Number.isInteger(def.act) || def.act < 1 || def.act > Math.max(3, list(sealed.acts).length)) errors.push('act');
    if (!placeIds.has(def.site)) errors.push('site');

    const objects = list(def.objects);
    const objectIds = new Set();
    for (const entry of objects) {
        if (!SLUG.test(String(entry?.id ?? '')) || objectIds.has(entry.id)) errors.push('objects:id');
        objectIds.add(entry?.id);
        if (!isText(entry?.name, PUZZLE_TEXT.name)) errors.push(`object.${entry?.id}:name`);
        if (!placeIds.has(entry?.site)) errors.push(`object.${entry?.id}:site`);
    }
    const itemKeys = new Set();
    for (const item of list(def.items)) {
        if (!SLUG.test(String(item?.key ?? '')) || itemKeys.has(item.key)) errors.push('items:key');
        itemKeys.add(item?.key);
        if (!isText(item?.name, PUZZLE_TEXT.name)) errors.push(`item.${item?.key}:name`);
    }
    const holder = def.holder ?? {};
    if (!(typeof holder.npc === 'string' ? castIds.has(holder.npc) : objectIds.has(holder.object))) errors.push('holder');

    const steps = list(def.steps);
    if (steps.length < PUZZLE_STEPS.min || steps.length > PUZZLE_STEPS.max) errors.push('steps:count');
    const stepIds = new Set();
    const held = new Set();
    const consumed = new Set();
    steps.forEach((step, index) => {
        const where = `step.${step?.id ?? index}`;
        if (!SLUG.test(String(step?.id ?? '')) || stepIds.has(step.id)) errors.push(`${where}:id`);
        stepIds.add(step?.id);
        const trigger = step?.trigger ?? {};
        if (!TRIGGER_TYPES.includes(trigger.type)) errors.push(`${where}:trigger`);
        const npcOk = castIds.has(trigger.npc);
        const itemOk = key => itemKeys.has(key);
        if (trigger.type === 'arrive' && !placeIds.has(trigger.site)) errors.push(`${where}:site`);
        if ((trigger.type === 'show' || trigger.type === 'give') && (!npcOk || !itemOk(trigger.item))) errors.push(`${where}:trigger`);
        if (trigger.type === 'use-on' && (!objectIds.has(trigger.object) || !itemOk(trigger.item))) errors.push(`${where}:trigger`);
        if (trigger.type === 'combine' && (!itemOk(trigger.item) || !itemOk(trigger.withItem) || trigger.item === trigger.withItem)) errors.push(`${where}:trigger`);
        if (trigger.type === 'line' && (!npcOk || !SLUG.test(String(trigger.topic ?? '')))) errors.push(`${where}:trigger`);
        if (step?.when !== undefined && (!step.when || typeof step.when !== 'object' || Array.isArray(step.when))) errors.push(`${where}:when`);
        const needed = [trigger.item, trigger.withItem].filter(key => typeof key === 'string');
        for (const key of needed) {
            if (consumed.has(key)) errors.push(`${where}:key_consumed`);
            else if (!held.has(key)) errors.push(`${where}:key_unobtainable`);
        }
        for (const effect of list(step?.effects)) {
            if (!STEP_EFFECTS.has(effect?.type)) {
                errors.push(`${where}:effect`);
                continue;
            }
            if (effect.type === 'item.add') {
                const item = effect.item ?? {};
                if (!itemOk(item.key) || item.kind !== 'key' || !list(item.tags).includes('key') || !isText(item.name, PUZZLE_TEXT.name)) errors.push(`${where}:item`);
                held.add(item.key);
                consumed.delete(item.key);
            } else if (effect.type === 'item.lose') {
                // A step may only use up the keys its own trigger names.
                if (effect.pocket !== true || !needed.includes(effect.key)) errors.push(`${where}:consumes_other`);
                held.delete(effect.key);
                consumed.add(effect.key);
            } else if (effect.type === 'fact.reveal' && !factIds.has(effect.id)) errors.push(`${where}:fact`);
            else if (effect.type === 'npc.disposition' && (!castIds.has(effect.npc) || !Number.isInteger(effect.value) || Math.abs(effect.value) > 2)) errors.push(`${where}:npc`);
            else if (effect.type === 'flag.set' && (!FLAG.test(String(effect.id ?? '')) || !flagIds.has(effect.id))) errors.push(`${where}:flag`);
            else if (effect.type === 'scene.move' && !placeIds.has(effect.location)) errors.push(`${where}:move`);
        }
        if (step?.encounter !== undefined) {
            const named = step.encounter;
            if (!named || !encounterIds.has(named.id) || !ENCOUNTER_TIES.includes(named.effect)) errors.push(`${where}:encounter`);
        }
        if (held.size > POCKETS_MAX) errors.push(`${where}:pockets`);
        if (!isText(step?.reveal, PUZZLE_TEXT.reveal)) {
            if (step && typeof step === 'object') step.reveal = stockReveal(def, step);
            repaired.push(`${where}:reveal`);
        }
    });
    const lock = steps[steps.length - 1];
    if (lock && lock.trigger?.type === 'arrive') errors.push('lock');

    const routes = def.routes ?? {};
    const skill = routes.skill;
    const costly = routes.costly;
    if (!skill || !costly) errors.push('routes');
    if (skill) {
        if (skill.step !== lock?.id || !placeIds.has(skill.site)) errors.push('routes.skill');
        if (!Object.hasOwn(SKILLS, skill.skill) || !Object.hasOwn(BANDS, skill.band) || !RISKS.includes(skill.risk)) errors.push('routes.skill');
        if (skill.skills !== undefined && (!Array.isArray(skill.skills) || !skill.skills.length || skill.skills.length > 3 || skill.skills.some(id => !Object.hasOwn(SKILLS, id)))) errors.push('routes.skill');
        const stakes = list(skill.stakes);
        if (stakes.length < 1 || stakes.length > 2 || stakes.some(stake => !ROUTE_STAKES.has(stake))) errors.push('routes.skill:stakes');
        if (!isText(skill.text, PUZZLE_TEXT.routeMax, PUZZLE_TEXT.routeMin)) errors.push('routes.skill:text');
    }
    if (costly) {
        if (costly.step !== lock?.id || !placeIds.has(costly.site)) errors.push('routes.costly');
        const costs = list(costly.effects);
        const fair = effect => (effect?.type === 'supplies' && Number.isInteger(effect.value) && effect.value < 0 && effect.value >= -3)
            || (effect?.type === 'doom' && Number.isInteger(effect.value) && effect.value > 0 && effect.value <= 2)
            || (effect?.type === 'resolve' && Number.isInteger(effect.value) && effect.value < 0 && effect.value >= -3);
        if (!costs.length || costs.some(effect => !fair(effect))) errors.push('routes.costly:effects');
        if (!isText(costly.text, PUZZLE_TEXT.routeMax, PUZZLE_TEXT.routeMin)) errors.push('routes.costly:text');
    }

    const hints = list(def.hints);
    def.hints = steps.map((step, index) => {
        const pair = list(hints[index]);
        const stock = stockHints(def, step);
        return [0, 1].map(level => {
            if (isText(pair[level], PUZZLE_TEXT.hint)) return pair[level];
            repaired.push(`hints.${index}.${level}`);
            return stock[level];
        });
    });
    for (const effect of list(def.rewards)) {
        if (!REWARD_EFFECTS.has(effect?.type)) errors.push('rewards');
        else if (effect.type === 'npc.disposition' && (!castIds.has(effect.npc) || !Number.isInteger(effect.value) || Math.abs(effect.value) > 2)) errors.push('rewards');
        else if (effect.type === 'flag.set' && !flagIds.has(effect.id)) errors.push('rewards');
        else if (effect.type === 'fact.reveal' && !factIds.has(effect.id)) errors.push('rewards');
    }
    const unique = [...new Set(errors)];
    return { ok: unique.length === 0, errors: unique, repaired: [...new Set(repaired)], puzzle: unique.length ? null : def };
}

const worldCache = new WeakMap();

/** A world's puzzle leads: its own, or stock leads drawn for an older world that has none. */
export function worldPuzzles(world, { genreId = null } = {}) {
    if (Array.isArray(world?.sealed?.puzzles)) return world.sealed.puzzles;
    if (!world?.sealed || genreId === OPEN_TABLE_ID) return [];
    if (!worldCache.has(world)) {
        const built = stockPuzzles(world.sealed, { seed: worldPuzzleSeed(world.sealed) })
            .map(def => checkPuzzle(def, world).puzzle)
            .filter(Boolean);
        worldCache.set(world, built);
    }
    return worldCache.get(world);
}

/** The leads one campaign plays with: the first few of the world's, by story length. */
export function campaignPuzzles(world, { lengthId = 'standard', genreId = null } = {}) {
    const count = world?.sealed?.noFights ? world.sealed.puzzles.length : PUZZLES_PER_LENGTH[lengthId] ?? PUZZLES_PER_LENGTH.standard;
    return worldPuzzles(world, { genreId })
        .slice(0, count)
        .map(def => checkPuzzle(def, world).puzzle)
        .filter(Boolean);
}

/**
 * puzzle.authored for every lead of this act or a later one that the state
 * does not hold yet. Safe to call again: a held id is never authored twice.
 */
export function puzzleAuthorEvents(state, game) {
    if (!state?.adventure) return [];
    const held = state.adventure.puzzles ?? {};
    return campaignPuzzles(game.world, game)
        .filter(def => def.act >= (state.act ?? 1) && !held[def.id])
        .map(def => ({ type: 'puzzle.authored', turn: state.turn, data: { puzzle: def, source: 'world' } }));
}

/** The first step of a lead that is not done yet, or null. */
export function currentStep(entry) {
    const steps = list(entry?.def?.steps);
    const index = steps.findIndex(step => !entry.steps?.[step.id]);
    return index < 0 ? null : { step: steps[index], index };
}

function triggerMatches(trigger, action) {
    if (!trigger || trigger.type !== action.type) return false;
    switch (trigger.type) {
        case 'arrive': return trigger.site === action.site;
        case 'show':
        case 'give': return trigger.item === action.item && trigger.npc === action.npc;
        case 'use-on': return trigger.item === action.item && trigger.object === action.object;
        case 'combine': return (trigger.item === action.item && trigger.withItem === action.withItem)
            || (trigger.item === action.withItem && trigger.withItem === action.item);
        case 'line': return trigger.npc === action.npc && trigger.topic === action.topic;
        default: return false;
    }
}

/**
 * The lead step an action moves on, taking every lead's steps in order.
 * @param {object} state
 * @param {{type: string, item?: string, withItem?: string, npc?: string, object?: string, topic?: string, site?: string}} action
 * @returns {{id: string, entry: object, step: object, index: number}|null}
 */
export function matchTrigger(state, action) {
    for (const [id, entry] of Object.entries(state?.adventure?.puzzles ?? {})) {
        if (!entry?.def || entry.status === 'solved') continue;
        const at = currentStep(entry);
        if (!at) continue;
        if (at.step.when && !evaluateCondition(at.step.when, state)) continue;
        if (triggerMatches(at.step.trigger, action)) return { id, entry, ...at };
    }
    return null;
}

/** How many leads the campaign has solved so far. */
export function solvedLeads(state) {
    return Object.values(state?.adventure?.puzzles ?? {}).filter(entry => entry?.status === 'solved').length;
}

/**
 * The tier's Objective for a step (none for an arrival), more when it solves
 * the lead, plus the lead's rewards. Once the tier's paidSolves leads are
 * solved, steps and solves give no Objective, only their rewards.
 * @param {{by?: string|null, tierId?: string|null, solvedBefore?: number}} [options]
 */
export function stepRewards(def, solved, { by = null, tierId = null, solvedBefore = 0 } = {}) {
    const rewards = PUZZLE_REWARDS[tierId] ?? PUZZLE_REWARDS['alley-cat'];
    const paid = rewards.paidSolves === null || solvedBefore < rewards.paidSolves;
    const objective = paid ? (by === 'arrive' ? rewards.arrive : rewards.step) + (solved ? rewards.solve : 0) : 0;
    return [...(objective > 0 ? [{ type: 'objective', value: objective }] : []), ...(solved ? clone(list(def.rewards)) : [])];
}

export function stepEffects(def, index, solved, options = {}) {
    return [...clone(list(def.steps[index]?.effects)), ...stepRewards(def, solved, options)];
}

function isLock(def, step) {
    const steps = list(def?.steps);
    return steps.length > 0 && steps[steps.length - 1].id === step.id;
}

function effectCtx(state, game) {
    return {
        seed: game.seed,
        campaignId: game.campaignId,
        turn: state.turn,
        world: game.world,
        tierId: game.tierId,
        noSecondWind: true,
        signature: signatureFor(game.signatureId ?? 'none'),
    };
}

/**
 * Events that move one lead step on, then every arrival step that follows at
 * once because the hero already stands at its place.
 * @param {object} state
 * @param {object} game
 * @param {{id: string, step: object, index: number}} match
 * @param {string} by 'item' | 'arrive' | 'skill' | 'costly' | 'line'
 * @param {{stage?: string}} [options]
 * @returns {{events: object[], after: object, effects: object[]}}
 */
export function progressEvents(state, game, match, by, { stage = 'puzzle' } = {}) {
    const events = [];
    const applied = [];
    let after = state;
    let next = match;
    let how = by;
    for (let guard = 0; next && guard < PUZZLE_STEPS.max; guard += 1) {
        const entry = after.adventure.puzzles[next.id];
        const def = entry.def;
        const solved = isLock(def, next.step);
        const resolved = resolveEffects(after, stepEffects(def, next.index, solved, { by: how, tierId: game.tierId, solvedBefore: solvedLeads(after) }), effectCtx(after, game));
        const batch = [];
        if (entry.status === 'hidden') batch.push({ type: 'puzzle.found', turn: after.turn, data: { id: next.id, turn: after.turn } });
        if (resolved.effects.length) batch.push({ type: 'effects.applied', turn: after.turn, data: { stage, effects: resolved.effects } });
        batch.push(...resolved.events.map(item => ({ type: item.type, turn: after.turn, data: item.data })));
        batch.push({ type: 'puzzle.advanced', turn: after.turn, data: { id: next.id, step: next.step.id, by: how, solved, turn: after.turn } });
        events.push(...batch);
        applied.push(...resolved.effects);
        after = applyPreview(after, batch, game.at);
        const following = currentStep(after.adventure.puzzles[next.id]);
        next = following && following.step.trigger?.type === 'arrive' && following.step.trigger.site === after.scene?.location
            ? { id: next.id, ...following }
            : null;
        how = 'arrive';
    }
    return { events, after, effects: applied };
}

/**
 * The puzzle.hinted for the free automatic Nudge: on Housecat and Alley Cat,
 * after AUTO_NUDGE_AFTER turns with no progress on any lead.
 */
export function autoNudgeEvent(state, tierId) {
    const wait = AUTO_NUDGE_AFTER[tierId];
    const adventure = state?.adventure;
    if (!Number.isInteger(wait) || !adventure) return null;
    const entries = Object.entries(adventure.puzzles ?? {}).filter(([, entry]) => entry?.def && entry.status !== 'hidden');
    let last = Number.isInteger(adventure.autoNudgeTurn) ? adventure.autoNudgeTurn : null;
    for (const [, entry] of entries) {
        for (const turn of [entry.foundTurn, entry.solvedTurn, ...Object.values(entry.steps ?? {}).map(step => step?.turn)]) {
            if (Number.isInteger(turn)) last = last === null ? turn : Math.max(last, turn);
        }
    }
    if (last === null || state.turn - last < wait) return null;
    for (const [id, entry] of entries) {
        if (entry.status !== 'open') continue;
        const at = currentStep(entry);
        if (at && !Number.isInteger(entry.hints?.[at.step.id])) {
            return { type: 'puzzle.hinted', turn: state.turn, data: { id, step: at.step.id, level: HINT_LEVELS[0], auto: true, turn: state.turn } };
        }
    }
    return null;
}

/**
 * Lead events for a settled scene: a lead is found when the hero meets its
 * holder or reaches its place, arrival steps move on where the hero stands,
 * and the automatic Nudge comes due.
 * @returns {{events: object[], after: object}}
 */
export function puzzleSceneEvents(state, game) {
    if (!state?.adventure || state.status !== 'active' || (state.mode && state.mode !== 'exploration')) return { events: [], after: state };
    const events = [];
    let after = state;
    const present = new Set(after.scene?.npcsPresent ?? []);
    const found = Object.entries(after.adventure.puzzles ?? {})
        .filter(([, entry]) => entry?.def && entry.status === 'hidden')
        .filter(([, entry]) => entry.def.site === after.scene?.location || (entry.def.holder?.npc && present.has(entry.def.holder.npc)))
        .map(([id]) => ({ type: 'puzzle.found', turn: after.turn, data: { id, turn: after.turn } }));
    if (found.length) {
        events.push(...found);
        after = applyPreview(after, found, game.at);
    }
    for (let guard = 0; guard < 8; guard += 1) {
        const match = matchTrigger(after, { type: 'arrive', site: after.scene?.location });
        if (!match) break;
        const moved = progressEvents(after, game, match, 'arrive');
        events.push(...moved.events);
        after = moved.after;
    }
    const nudge = autoNudgeEvent(after, game.tierId);
    if (nudge) {
        events.push(nudge);
        after = applyPreview(after, [nudge], game.at);
    }
    return { events, after };
}

/** Objects of unsolved leads at the hero's place, as targets for 'use on'. */
export function puzzleObjects(state) {
    const here = state?.scene?.location;
    if (!here) return [];
    const out = [];
    for (const entry of Object.values(state?.adventure?.puzzles ?? {})) {
        if (!entry?.def || entry.status === 'solved') continue;
        for (const object of list(entry.def.objects)) {
            if (object?.site === here && !out.some(seen => seen.id === object.id)) out.push({ id: object.id, name: object.name });
        }
    }
    return out.slice(0, SCENE_OBJECTS_MAX);
}

/** Every key item name the leads can hand out, for the narration checks. */
export function puzzleItemNames(state) {
    return Object.values(state?.adventure?.puzzles ?? {})
        .flatMap(entry => list(entry?.def?.items).map(item => ({ key: item.key, name: item.name, puzzle: entry.def.id })));
}

// ------------------------------------------------------------------ hints

/** The three hint texts of a step, up to the level bought: Nudge, Pointer, then the code-made Answer. */
export function hintTexts(def, index, level) {
    const step = list(def?.steps)[index];
    if (!step || !Number.isInteger(level) || level < 0) return [];
    const pair = list(def.hints?.[index]);
    const stock = stockHints(def, step);
    const texts = [pair[0] || stock[0], pair[1] || stock[1], answerText(def, step)];
    return texts.slice(0, Math.min(level, HINT_LEVELS.length - 1) + 1);
}

/**
 * What the next hint for a lead costs on this tier, or null when no more is
 * offered (all three bought, or the tier does not offer the next level).
 * @returns {{step: string, index: number, level: string, costs: {type: string, value: number}[], free: boolean}|null}
 */
export function nextHint(entry, tierId) {
    if (!entry?.def || entry.status !== 'open') return null;
    const at = currentStep(entry);
    if (!at) return null;
    const level = (Number.isInteger(entry.hints?.[at.step.id]) ? entry.hints[at.step.id] : -1) + 1;
    if (level >= HINT_LEVELS.length) return null;
    const price = HINT_PRICES[tierId]?.[level];
    if (!Array.isArray(price)) return null;
    return { step: at.step.id, index: at.index, level: HINT_LEVELS[level], costs: price.map(effect => ({ type: effect.type, value: effect.value })), free: price.length === 0 };
}

/**
 * Buys the next hint for a lead, as the events to commit. The caller has
 * already checked the campaign is live and the request is new.
 */
export function hintLead(state, game, input) {
    if (!state.adventure) throw new PlayError(409, 'adventure_off', 'This campaign plays without the adventure rules.');
    if (!SETTLED_PHASES.has(state.phase) || state.pending) throw new PlayError(409, 'not_settled', 'Wait for the table to settle first.');
    const entry = state.adventure.puzzles?.[input.puzzleId];
    if (!entry?.def || entry.status === 'hidden') throw new PlayError(409, 'no_lead', 'You have not found that lead yet.');
    if (entry.status === 'solved') throw new PlayError(409, 'lead_solved', 'That lead is already solved.');
    const at = currentStep(entry);
    if (!at) throw new PlayError(409, 'lead_solved', 'That lead is already solved.');
    const level = (Number.isInteger(entry.hints?.[at.step.id]) ? entry.hints[at.step.id] : -1) + 1;
    if (level >= HINT_LEVELS.length) throw new PlayError(409, 'no_more_hints', 'You already have every hint for this step.');
    const price = HINT_PRICES[game.tierId]?.[level];
    if (!Array.isArray(price)) throw new PlayError(409, 'hint_not_offered', 'This difficulty offers no further hint here.');
    const resolveCost = price.filter(effect => effect.type === 'resolve').reduce((sum, effect) => sum + effect.value, 0);
    if (resolveCost < 0 && state.sheet.resolve.now + resolveCost <= 0) {
        throw new PlayError(409, 'hint_unaffordable', 'You do not have the Resolve to spare for that hint.');
    }
    const resolved = resolveEffects(state, clone(price), effectCtx(state, game));
    const events = [{ type: 'puzzle.hinted', turn: state.turn, data: { id: input.puzzleId, step: at.step.id, level: HINT_LEVELS[level], requestId: input.requestId, turn: state.turn } }];
    if (resolved.effects.length) events.push({ type: 'effects.applied', turn: state.turn, data: { stage: 'hint', effects: resolved.effects } });
    events.push(...resolved.events.map(item => ({ type: item.type, turn: state.turn, data: item.data })));
    const texts = hintTexts(entry.def, at.index, level);
    return {
        events,
        outcome: { puzzleId: input.puzzleId, step: at.step.id, level: HINT_LEVELS[level], text: texts[texts.length - 1] ?? '', effects: resolved.effects },
    };
}

// ------------------------------------------------------------- route cards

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

function costsPayable(state, costs) {
    const supplies = costs.filter(effect => effect.type === 'supplies').reduce((sum, effect) => sum + effect.value, 0);
    const doom = costs.filter(effect => effect.type === 'doom').reduce((sum, effect) => sum + effect.value, 0);
    const resolve = costs.filter(effect => effect.type === 'resolve').reduce((sum, effect) => sum + effect.value, 0);
    return state.sheet.supplies + supplies >= 0
        && state.clocks.doom.now + doom < state.clocks.doom.max
        && state.sheet.resolve.now + resolve > 0;
}

/** The same open lock and requirements govern the table and a conversation. */
export function openLock(state) {
    for (const [id, entry] of Object.entries(state.adventure.puzzles ?? {})) {
        if (!entry?.def || entry.status !== 'open') continue;
        const { def } = entry;
        const routes = def.routes;
        const lockIndex = list(def.steps).findIndex(step => step.id === routes?.skill?.step);
        if (lockIndex < 0 || entry.steps?.[routes.skill.step]) continue;
        if (routes.skill.site !== state.scene?.location) continue;
        if (routes.skill.when && !evaluateCondition(routes.skill.when, state)) continue;
        return { id, def, lockIndex, routes };
    }
    return null;
}

/**
 * The two other routes past an open lead's lock, as sealed cards that ride
 * beside the offered set while the hero stands at the lock: a skill check
 * (a failure primes a Setback) and a costly way through that never rolls.
 * Each card carries `lead: { id, step, route }`.
 */
export function leadCards(state, game, set = 0) {
    if (!state?.adventure || state.status !== 'active' || (state.mode && state.mode !== 'exploration')) return [];
    return routeCards(state, game, openLock(state), set);
}

export function routeCards(state, game, lock, set = 0) {
    if (lock) {
        const { id, def, lockIndex, routes } = lock;
        const win = stepEffects(def, lockIndex, true, { by: 'route', tierId: game.tierId, solvedBefore: solvedLeads(state) });
        const options = Array.isArray(routes.skill.skills) && routes.skill.skills.length ? routes.skill.skills : [routes.skill.skill];
        const proposal = {
            text: routes.skill.text,
            skill: [...options].sort((a, b) => skillRating(state.sheet, b) - skillRating(state.sheet, a))[0],
            band: routes.skill.band,
            risk: routes.skill.risk,
            stakes: [...routes.skill.stakes],
            reward: ['progress'],
            kind: 'act',
        };
        const ctx = sealCtx(state, game, set, LEAD_CARD_INDEX.skill);
        const skill = sealChoice(proposal, ctx);
        skill.sealed.criticalSuccess = [...clone(win), { type: 'momentum' }];
        skill.sealed.success = clone(win);
        skill.sealed.partial = [...clone(win), ...partialCost(proposal, ctx)];
        skill.lead = { id, step: routes.skill.step, route: 'skill' };
        const cards = [skill];
        const costs = list(routes.costly?.effects);
        if (costs.length && costsPayable(state, costs)) {
            const rows = [...clone(costs), ...clone(win)];
            cards.push({
                id: choiceId(state.turn, set, LEAD_CARD_INDEX.costly),
                text: routes.costly.text,
                skill: null,
                band: null,
                risk: 'low',
                stakes: [],
                reward: [],
                kind: 'act',
                target: null,
                chance: 100,
                modifiers: [],
                sealed: { criticalSuccess: rows, success: rows, partial: rows, failure: rows, criticalFailure: rows },
                lead: { id, step: routes.costly.step, route: 'costly', costs: costs.map(effect => ({ type: effect.type, value: effect.value })) },
            });
        }
        return cards;
    }
    return [];
}

/** True when a lead card's lock is still open, so choosing it can still move the lead on. */
export function leadCardLive(state, card) {
    const entry = state?.adventure?.puzzles?.[card?.lead?.id];
    return Boolean(entry?.def && entry.status === 'open' && !entry.steps?.[card.lead.step]);
}

/** The puzzle event a resolved lead card adds: the step moves on, or a failed skill check primes a Setback. */
export function leadOutcomeEvent(state, card, outcome) {
    const lead = card.lead;
    const won = lead.route === 'costly' || WON.has(outcome);
    if (won) return { type: 'puzzle.advanced', turn: state.turn, data: { id: lead.id, step: lead.step, by: lead.route, solved: true, turn: state.turn } };
    return { type: 'puzzle.setback', turn: state.turn, data: { id: lead.id, step: lead.step, turn: state.turn } };
}

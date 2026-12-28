// Campaign arc: turn cap, act boundaries, the finale trigger and advancement.
// Every campaign is finite: the finale is forced once the turn cap is reached,
// and nothing is offered after turn cap + 1.

import { ACT_COUNT, TRAINING_CAP } from './constants.js';
import { skillRating } from './character.js';
import { sheetRestDelta } from './persona-sheet.js';
import { chapterDone, finaleOpen } from './kamige-conditions.js';
import { ADVANCE_AMOUNTS, BAND_ORDER, LENGTHS, REST, SKILLS, TIERS } from './tables/v1.js';

const SKILL_ORDER = Object.keys(SKILLS);

function lengthFor(lengthId) {
    const length = LENGTHS[lengthId];
    if (!length) throw new RangeError(`Unknown length: ${lengthId}`);
    return length;
}

export function turnCap(lengthId) {
    return lengthFor(lengthId).turnCap;
}

export function effectiveLengthId(state, campaign = null) {
    const candidate = state?.lengthOverride ?? state?.lengthId ?? campaign?.frozen?.length ?? 'standard';
    if (Object.prototype.hasOwnProperty.call(LENGTHS, candidate)) return candidate;
    const frozen = campaign?.frozen?.length;
    return Object.prototype.hasOwnProperty.call(LENGTHS, frozen) ? frozen : 'standard';
}

export function campaignRerollLimit(tierId, lengthId) {
    const budget = TIERS[tierId]?.rerollsPerCampaign;
    if (budget === null || budget === undefined) return null;
    if (typeof budget === 'number') return budget;
    return budget[lengthId] ?? 0;
}

export function effectiveLimits(state, campaign = null) {
    const frozen = campaign?.frozen ?? {};
    const base = frozen.limits ? { ...frozen.limits } : {};
    const lengthId = effectiveLengthId(state, campaign);
    const overridden = Boolean(state?.lengthOverride && (!frozen.length || state.lengthOverride !== frozen.length));
    const spec = LENGTHS[lengthId];
    const tierId = frozen.tier ?? state?.tierId ?? 'alley-cat';
    return {
        ...base,
        turnCap: overridden || base.turnCap === undefined ? spec.turnCap : base.turnCap,
        rerollsPerCampaign: overridden || !Object.prototype.hasOwnProperty.call(base, 'rerollsPerCampaign')
            ? campaignRerollLimit(tierId, lengthId)
            : base.rerollsPerCampaign,
    };
}

export function isPastTurnCap(state, campaign = null) {
    // A kamige ends with its scenes, so no number of turns is too many.
    if (!state || state.kamige || !Number.isInteger(state.turn)) return false;
    return state.turn > turnCap(effectiveLengthId(state, campaign));
}

const LENGTH_EDIT_PHASES = new Set(['awaiting-choice', 'awaiting-advance']);

export function canChangeCampaignLength(state, { busy = false } = {}) {
    if (!state) return { ok: false, reason: 'not_active' };
    if (state.status !== 'active') return { ok: false, reason: 'campaign_sealed' };
    if (state.kamige) return { ok: false, reason: 'kamige_length' };
    if (state.parked === true) return { ok: false, reason: 'parked' };
    if (state.ending) return { ok: false, reason: 'ending' };
    if (busy || state.pending) return { ok: false, reason: 'busy' };
    if (state.mode === 'battle') return { ok: false, reason: 'in_battle' };
    if (state.mode === 'dialogue' || state.adventure?.talk) return { ok: false, reason: 'in_dialogue' };
    if (!state.opening) return { ok: false, reason: 'before_opening' };
    if (!LENGTH_EDIT_PHASES.has(state.phase)) return { ok: false, reason: 'not_settled' };
    return { ok: true, reason: null };
}

export function actFor(world, act) {
    return world?.sealed?.acts?.find(entry => entry.n === act) ?? null;
}

/** The clue and act break earned together, whatever filled the Objective. */
export function actCompletionEvents(state, world, { settled = false } = {}) {
    const events = [];
    const clue = actFor(world, state.act)?.factOnComplete;
    if (clue && !state.revealedFacts.includes(clue)) {
        events.push({ type: 'effects.applied', turn: state.turn, data: { effects: [{ type: 'fact.reveal', id: clue }], stage: 'act' } });
    }
    events.push({
        type: 'act.completed',
        turn: state.turn,
        data: { act: state.act, offers: advanceOffers(state), ...(settled ? { settled: true } : {}) },
    });
    return events;
}

export function objectiveMaxFor(world, act, lengthId) {
    const entry = actFor(world, act);
    return Number.isInteger(entry?.objectiveSegments) ? entry.objectiveSegments : lengthFor(lengthId).objectiveSegments;
}

export function isObjectiveFull(state) {
    const objective = state.clocks?.objective;
    return Boolean(objective) && objective.now >= objective.max;
}

export function isDoomFull(state) {
    const doom = state.clocks?.doom;
    return Boolean(doom) && doom.now >= doom.max;
}

export function doomFill(state) {
    const doom = state.clocks?.doom;
    if (!doom || !doom.max) return 0;
    return doom.now / doom.max;
}

// An act (1 or 2) ends when its objective fills. Act 3 ends with the finale.
// A kamige's chapter ends with its last scene instead.
export function actCompletes(state) {
    if (state.kamige) return state.act < ACT_COUNT && chapterDone(state);
    return state.act < ACT_COUNT && isObjectiveFull(state);
}

// Whether the set offered on `turn` must be the finale, and whether the
// turn cap forced it.
export function finaleDue(state, lengthId, turn = state.turn) {
    if (state.kamige) return { due: finaleOpen(state), forced: false };
    const cap = turnCap(lengthId);
    if (turn > cap) return { due: true, forced: true };
    if (state.act >= ACT_COUNT && isObjectiveFull(state)) return { due: true, forced: false };
    return { due: false, forced: false };
}

export function finaleBand(state, forced = false) {
    const fill = doomFill(state);
    let band = fill < 0.5 ? 'standard' : fill < 0.75 ? 'hard' : 'severe';
    if (forced) {
        const index = Math.min(BAND_ORDER.indexOf(band) + 2, BAND_ORDER.length - 1);
        band = BAND_ORDER[index];
    }
    return band;
}

function trainingOf(sheet, skill) {
    return Number.isInteger(sheet.skills?.[skill]) ? sheet.skills[skill] : 0;
}

function fightFreeKamige(state) {
    return Boolean(state.kamige && state.kamige.systems?.fights !== true);
}

// A story without fights never offers training in Melee or Ranged.
function usableSkills(state) {
    return state.noFights || fightFreeKamige(state) ? SKILL_ORDER.filter(skill => !['melee', 'ranged'].includes(skill)) : SKILL_ORDER;
}

function mostUsedSkill(state) {
    const skills = usableSkills(state);
    const used = state.clocks?.extra?.skillsUsed ?? {};
    let best = null;
    for (const skill of skills) {
        const count = used[skill] ?? 0;
        if (count > 0 && (!best || count > best.count)) best = { skill, count };
    }
    if (best) return best.skill;
    let top = skills[0];
    for (const skill of skills) {
        if (skillRating(state.sheet, skill) > skillRating(state.sheet, top)) top = skill;
    }
    return top;
}

function lowestUnusedSkills(state, count) {
    const used = state.clocks?.extra?.skillsUsed ?? {};
    const skills = usableSkills(state);
    const unused = skills.filter(skill => !used[skill]);
    const pool = unused.length >= count ? unused : skills;
    return pool
        .map((skill, index) => ({ skill, index, rating: skillRating(state.sheet, skill) }))
        .sort((a, b) => a.rating - b.rating || a.index - b.index)
        .slice(0, count)
        .map(entry => entry.skill);
}

// Saved chapter breaks can predate the fight-free offers.
export function chapterOffers(state, offers = state.advance?.offers ?? []) {
    return fightFreeKamige(state) ? offers.filter(offer => offer.id !== 'hardy') : offers;
}

// Failed checks can cost Health even without fights. Recover at the chapter break
// instead of making the player choose Hardy to keep going.
export function chapterRecovery(state) {
    return fightFreeKamige(state) ? ADVANCE_AMOUNTS.hardyHeal : 0;
}

// The advancement offers shown at an act boundary, fixed by code.
export function advanceOffers(state) {
    const most = mostUsedSkill(state);
    const two = lowestUnusedSkills(state, 2);
    return chapterOffers(state, [
        {
            id: 'train-most',
            training: { [most]: Math.max(0, Math.min(ADVANCE_AMOUNTS.trainMost, TRAINING_CAP - trainingOf(state.sheet, most))) },
        },
        {
            id: 'train-two',
            training: Object.fromEntries(two.map(skill => [skill, Math.max(0, Math.min(ADVANCE_AMOUNTS.trainTwo, TRAINING_CAP - trainingOf(state.sheet, skill)))])),
        },
        {
            id: 'hardy',
            maxHealth: ADVANCE_AMOUNTS.hardyMaxHealth,
            heal: ADVANCE_AMOUNTS.hardyHeal,
        },
    ]);
}

export function restLimit(state, restExtraSupplies = 0) {
    const extra = Math.max(0, Number.isInteger(restExtraSupplies) ? restExtraSupplies : 0);
    return Math.max(0, Math.min(REST.maxSupplies, (state.sheet?.supplies ?? 0) - extra));
}

// Effects applied at an act boundary, in the fixed order: marked penalty,
// rest, then the healing part of the chosen advance. Training and max Health
// travel in advance.chosen because they are not in the closed effects list.
export function boundaryEffects(state, { tierId, offer, rest = 0, restExtraSupplies = 0 }) {
    const tier = TIERS[tierId];
    if (!tier) throw new RangeError(`Unknown tier: ${tierId}`);
    const effects = [];
    const statuses = state.sheet?.statuses ?? [];
    if (statuses.some(status => status.id === 'marked')) {
        effects.push({ type: 'doom', value: 1, source: 'marked' });
        effects.push({ type: 'status.remove', id: 'marked' });
    }
    const extra = Math.max(0, Number.isInteger(restExtraSupplies) ? restExtraSupplies : 0);
    const spend = Math.max(0, Math.min(Number.isInteger(rest) ? rest : 0, restLimit(state, extra)));
    if (spend > 0) {
        effects.push({ type: 'supplies', value: -spend, source: 'rest' });
        if (extra > 0) effects.push({ type: 'supplies', value: -extra, source: 'scarcity' });
        // A persona sheet's rest entry moves one rest's Health by a fixed amount.
        const restHealth = spend * tier.restHealthPerSupply + sheetRestDelta(state.sheet);
        effects.push({ type: 'health', value: Math.max(0, restHealth), source: 'rest' });
        effects.push({ type: 'resolve', value: spend * REST.resolvePerSupply, source: 'rest' });
        if (statuses.some(status => status.id === 'wounded')) effects.push({ type: 'status.remove', id: 'wounded' });
    }
    if (offer?.heal) effects.push({ type: 'health', value: offer.heal, source: 'advance' });
    return effects;
}

export function nextActStart(world, act) {
    const entry = actFor(world, act);
    return entry?.locations?.[0] ?? world?.sealed?.locations?.[0]?.id ?? null;
}

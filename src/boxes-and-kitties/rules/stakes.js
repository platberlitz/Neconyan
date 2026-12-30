// Stakes, rewards and the sealed outcome table (INV-04, 04 §4.5 and §4.6).
// Every effect a choice can cause is decided when the choice is offered and
// sealed with it; resolution only reads this table.

import {
    CHOICE_SET_MAX,
    CHOICE_SET_MIN,
    CHOICE_TEXT_MAX,
    CHOICE_TEXT_MIN,
    FREE_ACTION_MAX_CHARS,
} from './constants.js';
import { activeEdge, primedModifiers } from './adventure.js';
import { computeTarget } from './character.js';
import { acceptedSpeciality, explorationContext, hasSheetEntries, sheetHarmDelta, sheetModifiers, sheetNerveDelta } from './persona-sheet.js';
import { pickIndex, rollFor } from './dice.js';
import { successChance } from './outcome.js';
import {
    BANDS,
    CHOICE_KINDS,
    FATE_SKILL,
    HARM,
    NERVE,
    REWARD_AMOUNTS,
    REWARDS,
    RISKS,
    SKILLS,
    STAKES,
    TIERS,
} from './tables/v1.js';
import { ADVENTURE_LOOT, ADVENTURE_LOOT_CHANCE } from './tables/adventure-v1.js';
import { KAMIGE_TABLES } from './tables/kamige-v1.js';
import { shortText } from './short-text.js';

const RISK_INDEX = Object.fromEntries(RISKS.map((risk, index) => [risk, index]));
const BAND_INDEX = Object.fromEntries(Object.keys(BANDS).map((band, index) => [band, index]));

export function choiceId(turn, set, index) {
    return `t${turn}s${set}c${index}`;
}

export function freeActionChoiceId(turn) {
    return `free-t${turn}`;
}

/**
 * Drops bracketed check tags such as '[Stealth, hard]' and tidies spaces.
 */
export function stripCheckTags(text) {
    return String(text ?? '').replace(/\[[^\]]*\]/g, ' ').replace(/\s+/g, ' ').trim();
}

/**
 * Two choices with the same skill and the same rewards ask for the same
 * thing; a reroll may not offer one of those again.
 */
export function intentKey(choice) {
    return `${choice.skill}|${[...(choice.reward || [])].sort().join('+')}`;
}

function sameShapeKey(choice) {
    const assist = choice.kind === 'assist' ? '|assist' : '';
    return `${intentKey(choice)}|${[...(choice.stakes || [])].sort().join('+')}${assist}`;
}

/**
 * Health lost on a failed harm stake. A persona sheet's harm entries move the
 * table value before the tier multiplier, and harm never drops below 1 (plan 8.2).
 */
export function harmAmount(risk, critical, tierId, sheetDelta = 0) {
    const base = HARM[risk][critical ? 1 : 0];
    const value = sheetDelta ? Math.max(1, base + sheetDelta) : base;
    return Math.ceil(value * TIERS[tierId].harmMultiplier);
}

// A long kamige has more scenes between two rests and no levels to gain, so each failure there hurts less.
function harmOf(choice, critical, ctx) {
    const amount = harmAmount(choice.risk, critical, ctx.tierId, sheetDeltas(choice, ctx).harm);
    const scenes = ctx.state?.kamige ? KAMIGE_TABLES.harmSharedByScenes[ctx.lengthId] : null;
    return scenes ? Math.ceil(amount * KAMIGE_TABLES.harmSharedByScenes.standard / scenes) : amount;
}

// What the persona sheet changes on this choice's harm and Resolve costs; 0 for a sheet without entries.
function sheetDeltas(choice, ctx) {
    const sheet = ctx.state?.sheet;
    if (!hasSheetEntries(sheet)) return { harm: 0, nerve: 0 };
    const situation = explorationContext(ctx.state, choice);
    return { harm: sheetHarmDelta(sheet, situation), nerve: sheetNerveDelta(sheet, situation) };
}

function nerveCost(choice, critical, ctx) {
    const base = NERVE[choice.risk] * (critical ? 2 : 1);
    const delta = sheetDeltas(choice, ctx).nerve;
    return delta ? Math.max(1, base + delta) : base;
}

function findItem(state, key) {
    return (state.sheet.inventory || []).find(item => item.key === key) || null;
}

function locationById(world, id) {
    return (world?.sealed?.locations || []).find(location => location.id === id) || null;
}

/**
 * Failure (or critical failure) cost of one stake, as concrete effects.
 */
export function stakeCost(stake, choice, critical, ctx) {
    const { state, world } = ctx;
    switch (stake) {
        case 'harm':
            return [{ type: 'health', value: -harmOf(choice, critical, ctx), source: 'physical' }];
        case 'nerve':
            return [{ type: 'resolve', value: -nerveCost(choice, critical, ctx), source: 'nerve' }];
        case 'resource':
            return [{ type: 'supplies', value: critical ? -2 : -1 }];
        case 'time':
            return [{ type: 'doom', value: critical ? 2 : 1, source: 'time' }];
        case 'exposure':
            return critical
                ? [{ type: 'status.add', id: 'marked' }, { type: 'doom', value: 1, source: 'exposure' }]
                : [{ type: 'status.add', id: 'marked' }];
        case 'relationship':
            return [{ type: 'npc.disposition', npc: choice.npc, value: critical ? -2 : -1 }];
        case 'gear': {
            if (critical) return [{ type: 'item.lose', key: choice.item }];
            const item = findItem(state, choice.item);
            return [{ type: Number.isInteger(item?.uses) ? 'item.use' : 'item.damage', key: choice.item }];
        }
        case 'position': {
            const out = [{ type: 'status.add', id: 'cornered' }];
            if (critical) {
                const here = locationById(world, state.scene?.location);
                if (here?.worseExit) out.push({ type: 'scene.move', location: here.worseExit });
            }
            return out;
        }
        default:
            throw new RangeError(`Unknown stake: ${stake}`);
    }
}

function partialStakeCost(stake, choice, ctx) {
    switch (stake) {
        case 'harm':
            return [{ type: 'health', value: -Math.ceil(harmOf(choice, false, ctx) / 2), source: 'physical' }];
        case 'nerve': {
            const delta = sheetDeltas(choice, ctx).nerve;
            return [{ type: 'resolve', value: -(delta ? Math.max(1, 1 + delta) : 1), source: 'nerve' }];
        }
        case 'resource':
            return [{ type: 'supplies', value: -1 }];
        case 'time':
            return [{ type: 'doom', value: 1, source: 'time' }];
        case 'exposure':
            return [{ type: 'status.add', id: 'marked' }];
        case 'relationship':
            return [{ type: 'npc.disposition', npc: choice.npc, value: -1 }];
        case 'gear':
            return stakeCost('gear', choice, false, ctx);
        case 'position':
            return [{ type: 'status.add', id: 'cornered' }];
        default:
            throw new RangeError(`Unknown stake: ${stake}`);
    }
}

/**
 * A partial success pays half the failure cost of the first stake, rounded up.
 * When the choice already rewards disposition with the same NPC (`ally`) and
 * the leading stake is `relationship`, avoid emitting contradictory `+1` and
 * `-1` trust deltas for that NPC on the same roll: pick another stake from the
 * choice when available, or charge social strain (`resolve -1`).
 */
export function partialCost(choice, ctx) {
    const stakes = Array.isArray(choice.stakes) ? choice.stakes : [];
    const rewards = Array.isArray(choice.reward) ? choice.reward : [];
    let stake = stakes[0];
    if (stake === 'relationship' && rewards.includes('ally') && choice.npc) {
        const alternate = stakes.find(entry => entry !== 'relationship');
        if (alternate) {
            stake = alternate;
        } else {
            return [{ type: 'resolve', value: -1, source: 'nerve' }];
        }
    }
    return partialStakeCost(stake, choice, ctx);
}

/**
 * Nets multiple `npc.disposition` effects targeting the same NPC within one
 * outcome row so a single roll never produces contradictory trust deltas.
 */
export function reconcileOutcomeEffects(effects) {
    const list = Array.isArray(effects) ? effects : [];
    const totals = new Map();
    const firstIndex = new Map();
    const out = [];
    for (const effect of list) {
        if (effect?.type === 'npc.disposition' && effect.npc) {
            const npc = effect.npc;
            const nextVal = (totals.get(npc) ?? 0) + (Number(effect.value) || 0);
            totals.set(npc, nextVal);
            if (!firstIndex.has(npc)) {
                firstIndex.set(npc, out.length);
                out.push({ ...effect, value: nextVal });
            } else {
                out[firstIndex.get(npc)] = { ...out[firstIndex.get(npc)], value: nextVal };
            }
            continue;
        }
        out.push(effect);
    }
    return out.filter(effect => !(effect?.type === 'npc.disposition' && (Number(effect.value) || 0) === 0));
}

function itemRank(item) {
    if (Number.isFinite(item?.rank)) return item.rank;
    return (item?.bonus?.value || 0) + (item?.consumable ? 5 : 0);
}

/**
 * Draws loot from the act's loot table with the campaign dice. Luck 7 or
 * more draws twice and keeps the better item.
 */
export function drawLoot(ctx, draw) {
    const { state, world } = ctx;
    const act = state.act || 1;
    const table = world?.sealed?.acts?.find(entry => entry.n === act)?.lootTable || world?.sealed?.lootTable || [];
    if (!table.length) return null;
    const slotBase = `loot:s${ctx.set}c${ctx.index}-${draw}`;
    const first = table[pickIndex(rollFor(ctx.seed, ctx.campaignId, ctx.turn, slotBase), table.length)];
    let chosen = first;
    if ((state.sheet.attributes.luck || 0) >= 7) {
        const second = table[pickIndex(rollFor(ctx.seed, ctx.campaignId, ctx.turn, `${slotBase}-b`), table.length)];
        if (itemRank(second) > itemRank(first)) chosen = second;
    }
    if (ctx.signature?.lootConsumables && !chosen.consumable) {
        const extra = table[pickIndex(rollFor(ctx.seed, ctx.campaignId, ctx.turn, `${slotBase}-c`), table.length)];
        if (extra.consumable) chosen = extra;
    }
    if (state.adventure) {
        const roll = rollFor(ctx.seed, ctx.campaignId, ctx.turn, `${slotBase}-a`);
        if (roll <= ADVENTURE_LOOT_CHANCE) chosen = ADVENTURE_LOOT[(roll - 1) % ADVENTURE_LOOT.length];
    }
    const item = JSON.parse(JSON.stringify(chosen));
    item.key = `i${ctx.turn}s${ctx.set}c${ctx.index}-${draw}`;
    if (item.damaged === undefined) item.damaged = false;
    return item;
}

function nextHiddenFacts(ctx, count) {
    const revealed = new Set(ctx.state.revealedFacts || []);
    return (ctx.world?.sealed?.facts || [])
        .filter(fact => fact.hidden && !fact.ownDiscovery && !revealed.has(fact.id))
        .slice(0, count)
        .map(fact => fact.id);
}

/**
 * Reward effects for a success (or a critical success when critical).
 */
export function rewardEffects(reward, choice, critical, ctx) {
    const tierIndex = critical ? 1 : 0;
    switch (reward) {
        case 'progress':
            return [{ type: 'objective', value: REWARD_AMOUNTS.progress[tierIndex] }];
        case 'loot': {
            const out = [];
            for (let draw = 0; draw < REWARD_AMOUNTS.loot[tierIndex]; draw++) {
                const item = drawLoot(ctx, draw);
                if (item) out.push({ type: 'item.add', item });
            }
            return out;
        }
        case 'info':
            return nextHiddenFacts(ctx, REWARD_AMOUNTS.info[tierIndex]).map(id => ({ type: 'fact.reveal', id }));
        case 'ally':
            return [{ type: 'npc.disposition', npc: choice.npc, value: REWARD_AMOUNTS.ally[tierIndex] }];
        case 'recover': {
            const { health, resolve } = ctx.state.sheet;
            const healthShare = health.now / Math.max(1, health.max);
            const resolveShare = resolve.now / Math.max(1, resolve.max);
            const out = healthShare <= resolveShare
                ? [{ type: 'health', value: REWARD_AMOUNTS.recoverHealth[tierIndex] }]
                : [{ type: 'resolve', value: REWARD_AMOUNTS.recoverResolve[tierIndex] }];
            out.push({ type: 'status.remove', id: 'bleeding' });
            return out;
        }
        case 'position':
            return critical
                ? [{ type: 'status.add', id: 'advantage' }, { type: 'status.remove', id: 'cornered' }, { type: 'status.remove', id: 'marked' }]
                : [{ type: 'status.add', id: 'advantage' }];
        default:
            throw new RangeError(`Unknown reward: ${reward}`);
    }
}

function choiceModifiers(choice, ctx) {
    const extra = [];
    if (choice.kind === 'assist') extra.push({ source: 'assist', value: 10 });
    if (choice.kind === 'use-item') {
        const item = findItem(ctx.state, choice.item);
        if (item?.consumable === 'boost-15') extra.push({ source: `item:${item.key}`, value: 15 });
    }
    if (choice.origin === 'free-action') {
        const penalty = Number(ctx.calloutPenalty ?? ctx.state?.clocks?.extra?.calloutPenalty) || 0;
        if (penalty < 0) extra.push({ source: 'callout:penalty', value: penalty });
    }
    if (typeof ctx.signature?.modifiers === 'function') {
        for (const entry of ctx.signature.modifiers(choice, ctx) || []) {
            if (entry && Number.isFinite(entry.value) && entry.value !== 0) extra.push(entry);
        }
    }
    if (ctx.state?.adventure) extra.push(...primedModifiers(ctx.state, choice.skill));
    // Persona sheet entries (plan 8.5): named sources inside the same situational limit.
    if (hasSheetEntries(ctx.state?.sheet)) {
        const speciality = acceptedSpeciality(ctx.state.sheet, choice.skill, choice.speciality);
        extra.push(...sheetModifiers(ctx.state.sheet, { ...explorationContext(ctx.state, choice), speciality }));
    }
    return extra;
}

function useItemEffects(choice, ctx) {
    if (choice.kind !== 'use-item' || !choice.item) return [];
    return [{ type: 'item.use', key: choice.item }];
}

function consumableEffects(choice, ctx, consumables) {
    if (choice.kind !== 'use-item') return [];
    const item = findItem(ctx.state, choice.item);
    const definition = item?.consumable ? consumables[item.consumable] : null;
    return (definition?.effects || []).map(effect => ({ ...effect }));
}

/**
 * Seals one validated choice: target, modifiers, chance and the five-row
 * effects table, using the dice for any loot.
 * @param {object} choice validated proposal
 * @param {{state: object, world: object, tierId: string, turn: number, set: number, index: number, seed: string, campaignId: string, overBudget?: boolean, consumables?: object, signature?: {onSeal?: Function}}} ctx
 */
export function sealChoice(choice, ctx) {
    const { state, tierId } = ctx;
    const tier = TIERS[tierId];
    const { target, modifiers } = computeTarget({
        sheet: state.sheet,
        skill: choice.skill,
        band: choice.band,
        tierId,
        extra: choiceModifiers(choice, ctx),
    });
    const rewards = critical => choice.reward.flatMap(reward => rewardEffects(reward, choice, critical, ctx));
    const costs = critical => choice.stakes.flatMap(stake => stakeCost(stake, choice, critical, ctx));
    const always = useItemEffects(choice, ctx);
    const onSuccess = consumableEffects(choice, ctx, ctx.consumables || {});
    const successFlag = choice.flagOnSuccess ? [{ type: 'flag.set', id: choice.flagOnSuccess }] : [];
    if (choice.factOnSuccess && !state.revealedFacts?.includes(choice.factOnSuccess)) {
        successFlag.push({ type: 'fact.reveal', id: choice.factOnSuccess });
    }
    const failureFlag = choice.flagOnFailure ? [{ type: 'flag.set', id: choice.flagOnFailure }] : [];

    const criticalSuccess = reconcileOutcomeEffects([...always, ...onSuccess, ...rewards(true), ...successFlag, { type: 'momentum' }]);
    if (choice.stakes.includes('time')) criticalSuccess.push({ type: 'doom', value: -1, rule: 'time-crit' });
    const success = reconcileOutcomeEffects([...always, ...onSuccess, ...rewards(false), ...successFlag]);
    const partial = reconcileOutcomeEffects([...always, ...onSuccess, ...rewards(false), ...partialCost(choice, ctx), ...successFlag]);
    const failure = reconcileOutcomeEffects([...always, ...costs(false), ...failureFlag]);
    if (ctx.overBudget) failure.push({ type: 'doom', value: 1, source: 'overtime' });
    const criticalFailure = reconcileOutcomeEffects([...always, ...costs(true), ...failureFlag]);
    if (tier.critFailExtraDoom) criticalFailure.push({ type: 'doom', value: tier.critFailExtraDoom, source: 'critical' });
    for (let card = 0; card < tier.calamity.cards; card++) {
        criticalFailure.push({ type: 'calamity', slot: `calamity:${ctx.turn * 10 + card}`, stakes: [...choice.stakes] });
    }

    const sealed = { criticalSuccess, success, partial, failure, criticalFailure };
    if (typeof ctx.signature?.onSeal === 'function') ctx.signature.onSeal(choice, sealed, ctx);

    const out = {
        id: choiceId(ctx.turn, ctx.set, ctx.index),
        text: stripCheckTags(choice.text),
        skill: choice.skill,
        band: choice.band,
        risk: choice.risk,
        stakes: [...choice.stakes],
        reward: [...choice.reward],
        kind: choice.kind || 'act',
        target,
        chance: successChance(target, tier),
        modifiers,
        sealed,
    };
    for (const key of ['npc', 'item', 'flagOnSuccess', 'flagOnFailure', 'factOnSuccess', 'source', 'affordance']) {
        if (choice[key] !== undefined && choice[key] !== null) out[key] = choice[key];
    }
    // A speciality tag stays only when the character owns it and the skill is its parent.
    const speciality = hasSheetEntries(state.sheet) ? acceptedSpeciality(state.sheet, choice.skill, choice.speciality) : null;
    if (speciality) out.speciality = speciality;
    const edge = state.adventure ? activeEdge(state) : null;
    if (edge) out.edge = edge;
    return out;
}

function presentLivingNpc(state, npcId) {
    if (!npcId) return false;
    if (state.avatar && npcId === state.avatar.id) return Boolean(state.avatar.alive) && state.mode !== 'battle';
    const npc = state.npcs?.[npcId];
    return Boolean(npc?.alive) && (state.scene?.npcsPresent || []).includes(npcId);
}

/**
 * Checks one proposal against 04 §4.6.2. Returns a list of error codes.
 * @param {object} choice
 * @param {{state: object, world: object, tierId: string, fateAllowed?: boolean, assistAvailable?: boolean, extraSkills?: string[]}} ctx
 */
export function validateChoice(choice, ctx) {
    const errors = [];
    if (!choice || typeof choice !== 'object') return ['not_a_choice'];
    const text = stripCheckTags(choice.text);
    if (text.length < CHOICE_TEXT_MIN || text.length > CHOICE_TEXT_MAX) errors.push('text_length');
    const kind = choice.kind || 'act';
    if (!CHOICE_KINDS.includes(kind)) errors.push('kind');
    const skillKnown = SKILLS[choice.skill] || (ctx.extraSkills || []).includes(choice.skill);
    if (kind === 'fate') {
        if (choice.skill !== FATE_SKILL) errors.push('skill');
        if (!ctx.fateAllowed) errors.push('fate_unavailable');
    } else if (!skillKnown || (ctx.world?.sealed?.noFights && ['melee', 'ranged'].includes(choice.skill))) {
        errors.push('skill');
    }
    if (!(choice.band in BANDS)) errors.push('band');
    if (!RISKS.includes(choice.risk)) errors.push('risk');
    const stakes = Array.isArray(choice.stakes) ? choice.stakes : [];
    const reward = Array.isArray(choice.reward) ? choice.reward : [];
    if (stakes.length < 1 || stakes.length > 2 || new Set(stakes).size !== stakes.length || stakes.some(s => !STAKES.includes(s))) errors.push('stakes');
    if (reward.length < 1 || reward.length > 2 || new Set(reward).size !== reward.length || reward.some(r => !REWARDS.includes(r))) errors.push('reward');
    const needsNpc = stakes.includes('relationship') || reward.includes('ally') || kind === 'assist';
    if (needsNpc && !presentLivingNpc(ctx.state, choice.npc)) errors.push('npc');
    if (kind === 'assist' && !ctx.assistAvailable) errors.push('assist_unavailable');
    const needsItem = stakes.includes('gear') || kind === 'use-item';
    if (needsItem && !(ctx.state.sheet.inventory || []).some(item => item.key === choice.item)) errors.push('item');
    const flags = new Set((ctx.world?.sealed?.flags || []).map(flag => flag.id));
    for (const key of ['flagOnSuccess', 'flagOnFailure']) {
        if (choice[key] !== undefined && choice[key] !== null && !flags.has(choice[key])) errors.push('flag');
    }
    if (reward.includes('progress') && (ctx.state.act || 1) > 1 && RISK_INDEX[choice.risk] < RISK_INDEX.medium) errors.push('progress_risk');
    if (reward.includes('recover') && choice.risk === 'deadly') errors.push('recover_risk');
    return errors;
}

/**
 * Checks a whole set against 04 §4.6.3. Returns a list of error codes.
 * @param {object[]} choices
 * @param {{tierId: string, finale?: boolean, burned?: object[], fatePerSet?: number}} ctx
 */
export function validateChoiceSet(choices, ctx) {
    const errors = [];
    if (!Array.isArray(choices) || choices.length < CHOICE_SET_MIN || choices.length > CHOICE_SET_MAX) {
        return ['set_size'];
    }
    if (ctx.finale) {
        if (choices.length !== 3 || choices.some(choice => choice.kind !== 'finale')) errors.push('finale_shape');
    } else {
        if (!choices.some(choice => choice.reward.includes('progress'))) errors.push('no_progress');
        const skills = new Set(choices.map(choice => choice.skill));
        if (skills.size < (choices.length >= 4 ? 3 : 2)) errors.push('skill_variety');
        if (new Set(choices.map(choice => choice.band)).size < 2) errors.push('band_variety');
        if (ctx.tierId !== 'ironcat' && !choices.some(choice => RISK_INDEX[choice.risk] <= RISK_INDEX.medium)) errors.push('no_safe_choice');
        const special = choices.filter(choice => ['assist', 'use-item', 'fate'].includes(choice.kind || 'act'));
        const fates = special.filter(choice => choice.kind === 'fate').length;
        const fateAllowance = Math.max(1, Math.min(2, ctx.fatePerSet || 1));
        const overLimit = fates > 0 && fates === special.length ? fates > fateAllowance : special.length > 1;
        if (overLimit) errors.push('special_kinds');
    }
    const shapes = choices.map(sameShapeKey);
    if (new Set(shapes).size !== shapes.length) errors.push('duplicate_shape');
    if (Array.isArray(ctx.burned) && ctx.burned.length) {
        const burned = new Set(ctx.burned.map(intentKey));
        if (choices.some(choice => burned.has(intentKey(choice)))) errors.push('repeats_burned');
    }
    return errors;
}

/**
 * Seals an exploration free action (Plan §4.1) through the same server-authoritative
 * target/chance/effects tables as offered CYOA choices, plus tightened guardrails:
 *  - 'safe' beats grant zero progress/loot/ally/recover and never roll.
 *  - 'progress' in Act > 1 forces risk >= 'medium' and band >= 'standard'.
 *  - 'recover' never carries 'deadly' risk.
 *  - Unverified item or npc IDs are stripped before sealing.
 *  - calloutPenalty (if active) applies via choiceModifiers.
 *
 * @param {object} draft Normalized adjudication draft { kind, text, rawText, skill, band, risk, stakes, reward, npc, item }
 * @param {object} ctx Same sealing context as sealChoice, plus { state }
 */
export function sealFreeAction(draft, ctx) {
    const turn = ctx.turn ?? ctx.state?.turn ?? 1;
    const id = freeActionChoiceId(turn);
    const rawText = String(draft?.rawText ?? draft?.text ?? '').trim().slice(0, FREE_ACTION_MAX_CHARS);
    const cleanText = stripCheckTags(draft?.text || rawText || 'Take action') || shortText(rawText, CHOICE_TEXT_MAX) || 'Take action';

    if (draft?.classification === 'safe' || draft?.kind === 'safe') {
        return {
            id,
            origin: 'free-action',
            kind: 'safe',
            text: cleanText,
            rawText,
            skill: null,
            band: null,
            risk: 'low',
            stakes: [],
            reward: [],
            target: null,
            chance: 100,
            modifiers: [],
            sealed: {
                criticalSuccess: [],
                success: [],
                partial: [],
                failure: [],
                criticalFailure: [],
            },
        };
    }

    const state = ctx.state;
    const sheet = ctx.sheet || state?.sheet || {};
    const validNpc = draft?.npc && state && presentLivingNpc(state, draft.npc) ? draft.npc : null;
    const validItem = draft?.item && (sheet.inventory || []).some(entry => entry.key === draft.item) ? draft.item : null;

    const allowed = (Object.hasOwn(SKILLS, draft?.skill) || draft?.skill === FATE_SKILL)
        && !(ctx.world?.sealed?.noFights && ['melee', 'ranged'].includes(draft?.skill));
    const skill = allowed ? draft.skill : FATE_SKILL;
    let band = Object.hasOwn(BANDS, draft?.band) ? draft.band : 'standard';
    let risk = RISKS.includes(draft?.risk) ? draft.risk : 'medium';

    let stakes = Array.isArray(draft?.stakes) ? [...new Set(draft.stakes)].filter(s => STAKES.includes(s)) : [];
    if (!validNpc) stakes = stakes.filter(s => s !== 'relationship');
    if (!validItem) stakes = stakes.filter(s => s !== 'gear');
    stakes = stakes.slice(0, 2);
    if (!stakes.length) stakes = ['time'];

    let reward = Array.isArray(draft?.reward) ? [...new Set(draft.reward)].filter(r => REWARDS.includes(r)) : [];
    if (!validNpc) reward = reward.filter(r => r !== 'ally');
    reward = reward.slice(0, 2);
    if (!reward.length) reward = ['info'];

    const act = state?.act || ctx.act || 1;
    if (reward.includes('progress') && act > 1) {
        if (RISK_INDEX[risk] < RISK_INDEX.medium) risk = 'medium';
        if (BAND_INDEX[band] < BAND_INDEX.standard) band = 'standard';
    }
    if (reward.includes('recover') && risk === 'deadly') {
        risk = 'high';
    }

    const kind = validItem ? 'use-item' : (skill === FATE_SKILL ? 'fate' : 'act');
    const normalized = {
        origin: 'free-action',
        text: cleanText,
        skill,
        band,
        risk,
        stakes,
        reward,
        kind,
        ...(validNpc ? { npc: validNpc } : {}),
        ...(validItem ? { item: validItem } : {}),
        ...(typeof draft?.speciality === 'string' ? { speciality: draft.speciality } : {}),
    };

    const sealed = sealChoice(normalized, {
        ...ctx,
        sheet,
        turn,
        set: 0,
        index: 0,
        calloutPenalty: ctx.calloutPenalty ?? state?.clocks?.extra?.calloutPenalty ?? 0,
    });

    return {
        ...sealed,
        id,
        origin: 'free-action',
        rawText,
    };
}

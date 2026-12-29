import { activeEdge, primedModifiers } from './adventure.js';
import { skillRating } from './character.js';
import { pickIndex } from './dice.js';
import { powerPositionModifier, powerUsable, positionModifier } from './battle-ai.js';
import {
    FRAME_SKILLS,
    areaTargets,
    bandUp,
    battleRoll,
    battleSituation,
    defenceBand,
    hasBattleStatus,
    partyChance,
    pcTarget,
    ratio,
    standing,
    standingFoes,
    standingParty,
} from './battle-math.js';
import { BANDS, CONSUMABLES, SKILLS } from './tables/v1.js';
import {
    BATTLE_TIERS,
    COMBO_BONUS,
    COORDINATE_BONUS,
    COORDINATE_LOYAL_BONUS,
    FRAMES,
    MAX_COMBO_CARDS,
    MAX_SITUATIONAL_CARDS,
    POSITIONS,
    SETUPS,
} from './tables/battle-v1.js';
import { FREE_ACTION_MAX_CHARS } from './constants.js';
import { battleItemFits, IMPROVISE_STATUSES } from './free-action-adjudicator.js';
import { shortText } from './short-text.js';

// The battle deck (spec 14.4): every card is built by code from the
// player's sheet, powers, pack, party and the arena. Nothing here is
// written by a model, and the spoken line never reaches these numbers.

const FOE_KINDS = new Set(['attack', 'control', 'utility']);
const ALLY_KINDS = new Set(['guard', 'heal', 'support']);
const BATTLE_ITEMS = new Set(['heal-8', 'steady-3', 'cure:bleeding', 'cure:poisoned', 'cure:frightened']);

export function deckChoiceId(turn, round, set, index) {
    return `t${turn}r${round}s${set}c${index}`;
}

function skillLabel(skill) {
    return SKILLS[skill]?.label ?? skill;
}

/** The style a strike uses, best first: one entry, or two when close. */
export function strikeStyles(sheet, frame) {
    const options = FRAME_SKILLS[frame].strike
        .map(skill => ({ skill, rating: skillRating(sheet, skill) }))
        .sort((a, b) => b.rating - a.rating || (a.skill < b.skill ? -1 : 1));
    if (frame === 'fight' && options.length > 1 && options[0].rating - options[1].rating <= 10) return options.slice(0, 2).map(entry => entry.skill);
    return [options[0].skill];
}

export function bestSkill(sheet, skills) {
    return [...skills].sort((a, b) => skillRating(sheet, b) - skillRating(sheet, a) || (a < b ? -1 : 1))[0];
}

/** Auto-target: an Exposed foe first, then the weakest, then by id. */
export function autoFoe(battle, prefer = null) {
    const foes = standingFoes(battle).filter(foe => !hasBattleStatus(foe, 'hidden'));
    if (!foes.length) return null;
    if (prefer) {
        const marked = foes.find(foe => hasBattleStatus(foe, prefer));
        if (marked) return marked;
    }
    return [...foes].sort((a, b) => ratio(a) - ratio(b) || (a.id < b.id ? -1 : 1))[0];
}

function weakestAlly(battle) {
    return [...standingParty(battle)].sort((a, b) => ratio(a) - ratio(b) || (a.id < b.id ? -1 : 1))[0] ?? null;
}

function againstFoe(foe) {
    const out = [];
    if (!foe) return out;
    if (hasBattleStatus(foe, 'marked')) out.push({ source: 'against:marked', value: 10 });
    if (hasBattleStatus(foe, 'lost-tempo')) out.push({ source: 'against:lost-tempo', value: 10 });
    return out;
}

/**
 * Seals a card into a choice: target and chance from the same rule the
 * resolver uses, so the card never promises other numbers.
 */
/**
 * A card's odds as the round will roll them. With `adventure` (the
 * campaign's adventure branch), held primed bonuses join the modifiers and
 * an Edge or Setback rides on the card, as the player's check will take them.
 */
export function cardCheck({ battle, sheet, pc, tierId, card, adventure = null }) {
    const frame = battle.frame;
    if (card.noCheck) return { target: null, chance: 100, modifiers: [] };
    const foe = card.targetId ? battle.actors[card.targetId] : null;
    const band = card.band ?? (foe?.side === 'foe' ? defenceBand(foe, frame) : 'standard');
    const extra = [...(card.extra || [])];
    if (foe?.side === 'foe') extra.push(...againstFoe(foe));
    const position = card.style
        ? positionModifier(pc, card.style, frame)
        : (card.type === 'power' ? powerPositionModifier(pc, (pc.powers || []).find(entry => entry.id === card.powerId), frame) : null);
    if (position) extra.push(position);
    const primed = adventure ? { adventure } : null;
    if (primed) extra.push(...primedModifiers(primed, card.skill));
    const { target, modifiers } = pcTarget({ sheet, actor: pc, skill: card.skill, band, tierId, extra, situation: battleSituation(battle, pc, foe) });
    const edge = primed ? activeEdge(primed) : null;
    return { target, chance: partyChance(target, tierId), modifiers, band, ...(edge ? { edge } : {}) };
}

function situationalCards(battle, ctx) {
    const affordances = battle.arena?.affordances || [];
    const burned = new Set(battle.deck?.situationalBurned || []);
    let pool = affordances.filter(entry => !burned.has(entry.id));
    if (!pool.length) pool = [...affordances];
    const picked = [];
    for (let i = 0; i < MAX_SITUATIONAL_CARDS && pool.length; i++) {
        const roll = battleRoll(ctx, battle.round, 'tactic', `s${ctx.set}-${i}`);
        const entry = pool[pickIndex(roll, pool.length)];
        picked.push(entry);
        pool = pool.filter(item => item.id !== entry.id);
    }
    return picked;
}

/** An area power card names every foe it will reach, the chosen one first. */
function withArea(battle, power, foe, card) {
    if (power.target !== 'area') return card;
    const hit = areaTargets(battle, foe);
    return { ...card, areaIds: hit.map(entry => entry.id), ...(card.text ? { text: `${power.name} on ${hit.map(entry => entry.name).join(', ')}` } : {}) };
}

/** The retreat modifiers every route shares: the tier's escape adjustment and anyone left behind. */
function retreatExtra(battle, tierId) {
    const mod = BATTLE_TIERS[tierId]?.retreatMod;
    const extra = mod ? [{ source: 'tier:retreat', value: mod }] : [];
    if (battle.leftBehind?.length) extra.push({ source: 'left-behind', value: -10 });
    return extra;
}

function usableItem(sheet, frame) {
    for (const item of sheet.inventory || []) {
        if (battleItemFits(item.consumable, frame) && item.uses > 0) return item;
    }
    return null;
}

function bestCoordinator(battle) {
    return standingParty(battle)
        .filter(actor => actor.kind === 'member')
        .sort((a, b) => (b.loyalty - a.loyalty) || (b.rating - a.rating) || (a.id < b.id ? -1 : 1))[0] ?? null;
}

function legalFoeTargets(battle) {
    const foes = standingFoes(battle);
    const visible = foes.filter(actor => !hasBattleStatus(actor, 'hidden'));
    return visible.length ? visible : foes;
}

function legalAllyTargets(battle) {
    return standingParty(battle);
}

function repositionText(frame, verbs, to) {
    if (frame === 'showdown') return 'Change tack for an opening';
    if (frame === 'chase') return 'Take a shortcut for an edge';
    return `${verbs.reposition} to ${to}`;
}

function defendText(frame, verbs) {
    if (frame === 'showdown') return `${verbs.defend}: shore up your Alibi`;
    return `${verbs.defend}: raise your ${FRAMES[frame].guardLabel}`;
}

/** The raw cards for this round, before ids and chances. */
export function deckCards(battle, { sheet, tierId, ctx }) {
    const pc = battle.actors.pc;
    const frame = battle.frame;
    const verbs = FRAMES[frame].verbs;
    const skills = FRAME_SKILLS[frame];
    const cards = [];
    if (!standing(pc)) return cards;
    const foe = autoFoe(battle);
    if (foe) {
        for (const style of strikeStyles(sheet, frame).filter(entry => !(pc.locked?.[`strike:${entry}`] > 0))) {
            cards.push({
                type: 'strike', style: frame === 'fight' ? style : null, skill: style, targetId: foe.id, harmBand: 'solid',
                text: `${verbs.strike} at ${foe.name} with ${skillLabel(style).toLowerCase()}`,
            });
        }
    }
    for (const power of pc.powers || []) {
        if (!powerUsable(pc, power, frame)) continue;
        if (FOE_KINDS.has(power.kind)) {
            const target = autoFoe(battle);
            if (!target) continue;
            cards.push(withArea(battle, power, target, { type: 'power', powerId: power.id, skill: power.skill, targetId: target.id, harmBand: power.band, text: `${power.name} on ${target.name}` }));
        } else if (ALLY_KINDS.has(power.kind) && power.target !== 'self') {
            const ally = weakestAlly(battle);
            if (!ally) continue;
            cards.push({ type: 'power', powerId: power.id, skill: power.skill, targetId: ally.id, band: 'standard', text: `${power.name} on ${ally.id === 'pc' ? 'yourself' : ally.name}` });
        } else {
            cards.push({ type: 'power', powerId: power.id, skill: power.skill, targetId: 'pc', band: 'standard', text: power.name });
        }
    }
    cards.push({ type: 'defend', skill: skills.defend, band: 'standard', text: defendText(frame, verbs) });
    const item = usableItem(sheet, frame);
    if (item) cards.push({ type: 'item', itemKey: item.key, noCheck: true, text: `Use ${item.name}` });
    const partner = bestCoordinator(battle);
    if (partner) {
        cards.push({ type: 'coordinate', memberId: partner.id, skill: skills.coordinate, band: 'standard', text: `Coordinate with ${partner.name}` });
    }
    let combos = 0;
    for (const setup of battle.setups || []) {
        if (combos >= MAX_COMBO_CARDS) break;
        if (setup.round !== battle.round - 1) continue;
        const target = battle.actors[setup.on];
        if (!standing(target) || !hasBattleStatus(target, setup.status)) continue;
        const rule = SETUPS[setup.status];
        const style = strikeStyles(sheet, frame)[0];
        if (rule.combo === 'close' && frame === 'fight' && pc.position !== 'close') continue;
        if (rule.combo === 'ranged' && frame === 'fight' && style !== 'ranged') continue;
        const by = battle.actors[setup.by];
        const harmBand = rule.bandUp ? bandUp('solid', rule.bandUp) : 'solid';
        cards.push({
            type: 'combo', setup: setup.status, memberId: setup.by, style: frame === 'fight' ? style : null, skill: style, targetId: target.id, harmBand,
            extra: [{ source: 'combo', value: rule.bonus ?? COMBO_BONUS }],
            text: `Follow up ${by?.name ?? 'the setup'} on ${target.name}`,
        });
        combos++;
    }
    if (!hasBattleStatus(pc, 'pinned')) {
        const to = pc.position === 'close' ? 'mid' : 'close';
        cards.push({ type: 'reposition', to, skill: skills.reposition, band: 'standard', text: repositionText(frame, verbs, to) });
    }
    for (const ally of Object.values(battle.actors)) {
        if (ally.side === 'party' && ally.downed?.dying > 0 && !ally.out) {
            cards.push({ type: 'stabilise', targetId: ally.id, skill: skills.stabilise, band: 'standard', text: `Stabilise ${ally.name}` });
        }
    }
    for (const entry of situationalCards(battle, ctx)) {
        cards.push({ type: 'situational', situationalId: entry.id, skill: entry.skill, band: entry.band ?? 'standard', text: entry.text });
    }
    if (battle.objective && !battle.objective.done) {
        cards.push({ type: 'objective', skill: battle.objective.skill, band: battle.objective.band ?? 'standard', text: battle.objective.text });
    }
    if (battle.escape && !hasBattleStatus(pc, 'cornered') && !hasBattleStatus(pc, 'pinned')) {
        const skill = bestSkill(sheet, skills.retreat);
        cards.push({ type: 'retreat', skill, band: battle.escape, extra: retreatExtra(battle, tierId), text: verbs.retreat });
    }
    if (battle.yieldOffered) cards.push({ type: 'surrender', noCheck: true, text: 'Accept their surrender' });
    if (battle.captureBranch && BATTLE_TIERS[tierId].captureOffered && pc.hp <= Math.floor(pc.hpMax / 4)) {
        cards.push({ type: 'yield', noCheck: true, text: 'Yield and let them take you' });
    }
    return cards;
}

function variantCardsFor(battle, pc, primaryCard, groupId) {
    const frame = battle.frame;
    const verbs = FRAMES[frame].verbs;
    if (primaryCard.type === 'strike') {
        return legalFoeTargets(battle)
            .filter(foe => foe.id !== primaryCard.targetId)
            .map(foe => ({
                ...primaryCard,
                targetId: foe.id,
                groupId,
                default: false,
                text: `${verbs.strike} at ${foe.name} with ${skillLabel(primaryCard.skill).toLowerCase()}`,
            }));
    }
    if (primaryCard.type === 'power') {
        const power = (pc.powers || []).find(entry => entry.id === primaryCard.powerId);
        if (!power || power.target === 'self' || power.target === 'all' || power.target === 'area' || power.target === 'party') return [];
        if (FOE_KINDS.has(power.kind)) {
            return legalFoeTargets(battle)
                .filter(foe => foe.id !== primaryCard.targetId)
                .map(foe => ({ ...primaryCard, targetId: foe.id, groupId, default: false, text: `${power.name} on ${foe.name}` }));
        }
        if (ALLY_KINDS.has(power.kind)) {
            return legalAllyTargets(battle)
                .filter(ally => ally.id !== primaryCard.targetId)
                .map(ally => ({ ...primaryCard, targetId: ally.id, groupId, default: false, text: `${power.name} on ${ally.id === 'pc' ? 'yourself' : ally.name}` }));
        }
    }
    return [];
}

function sealCard(battle, { sheet, pc, tierId, ctx }, card, index) {
    const check = cardCheck({ battle, sheet, pc, tierId, card, adventure: ctx.adventure ?? null });
    const { text, extra, noCheck, ...rest } = card;
    return {
        id: deckChoiceId(ctx.turn, battle.round, ctx.set, index),
        text,
        kind: 'battle',
        card: { ...rest, noCheck: Boolean(noCheck), extra: extra || [] },
        skill: card.skill ?? null,
        band: check.band ?? card.band ?? null,
        risk: 'medium',
        stakes: [],
        reward: [],
        target: check.target,
        chance: check.chance,
        modifiers: check.modifiers,
        ...(check.edge ? { edge: check.edge } : {}),
    };
}

/** Sealed choices for one round's deck. */
export function buildDeck(battle, { sheet, tierId, ctx }) {
    const pc = battle.actors.pc;
    const primary = deckCards(battle, { sheet, tierId, ctx });
    const variants = [];
    const sealed = primary.map((card, index) => {
        const id = deckChoiceId(ctx.turn, battle.round, ctx.set, index);
        const alt = variantCardsFor(battle, pc, card, id);
        const enriched = alt.length ? { ...card, groupId: id, default: true } : card;
        for (const variant of alt) variants.push(variant);
        return sealCard(battle, { sheet, pc, tierId, ctx }, enriched, index);
    });
    for (let v = 0; v < variants.length; v++) {
        sealed.push(sealCard(battle, { sheet, pc, tierId, ctx }, variants[v], primary.length + v));
    }
    return sealed;
}

export function situationalIds(choices) {
    return (choices || []).filter(choice => choice.card?.type === 'situational').map(choice => choice.card.situationalId);
}

export function isBattleItem(consumable) {
    return BATTLE_ITEMS.has(consumable) && Boolean(CONSUMABLES[consumable]);
}

export const COORDINATE_BONUSES = Object.freeze({ base: COORDINATE_BONUS, loyal: COORDINATE_LOYAL_BONUS });

export function freeBattleChoiceId(round) {
    return `free-b${round}`;
}

const SELF_IMPROVISE_STATUSES = new Set(['hidden', 'advantage', 'braced']);

/**
 * Builds a bounded deterministic 'improvise' battle card (Plan §4.2).
 * Never deals 'devastating' harm and never bypasses boss defences (uses
 * defenceBand when targeting a foe).
 */
export function buildImproviseCard(battle, pc, spec = {}) {
    const frame = battle.frame;
    const foe = (spec.targetId && battle.actors[spec.targetId]?.side === 'foe' && standing(battle.actors[spec.targetId]))
        ? battle.actors[spec.targetId]
        : autoFoe(battle);
    const skill = Object.hasOwn(SKILLS, spec.skill) ? spec.skill : FRAME_SKILLS[frame].strike[0];
    const status = IMPROVISE_STATUSES.includes(spec.status) ? spec.status : null;
    const isSelf = status ? SELF_IMPROVISE_STATUSES.has(status) : false;
    const harmBand = isSelf
        ? null
        : (spec.harmBand === 'solid' && !status ? 'solid' : 'light');
    const baseBand = isSelf ? 'standard' : (foe ? defenceBand(foe, frame) : 'standard');
    const bandList = Object.keys(BANDS);
    const band = bandList.includes(spec.band) && bandList.indexOf(spec.band) >= bandList.indexOf(baseBand)
        ? spec.band
        : baseBand;
    return {
        type: 'improvise',
        skill,
        band,
        targetId: isSelf ? pc.id : (foe?.id ?? null),
        targetSide: isSelf ? 'self' : 'foe',
        harmBand,
        status,
        label: String(spec.label || spec.text || 'Improvise').trim().slice(0, 80) || 'Improvise',
    };
}

/**
 * Maps an adjudicated free action in battle into a server-sealed battle choice
 * (`id: 'free-b<round>'`, `origin: 'free-action'`). Verifies ownership, cooldown,
 * resource, range, and arena rules; downgrades invalid archetypes to 'improvise'.
 */
export function buildFreeBattleChoice({ battle, sheet, tierId, draft, rawText, callout = null, calloutPenalty = 0 }) {
    const pc = battle.actors.pc;
    const frame = battle.frame;
    const cleanRaw = String(rawText ?? draft?.rawText ?? draft?.text ?? '').trim().slice(0, FREE_ACTION_MAX_CHARS);
    const displayText = shortText(draft?.text || cleanRaw) || 'Act in battle';
    const id = freeBattleChoiceId(battle.round);

    if (callout || draft?.kind === 'callout') {
        const card = { type: 'callout', noCheck: true, callout: callout || draft?.callout || null };
        return {
            id,
            origin: 'free-action',
            rawText: cleanRaw,
            text: displayText,
            kind: 'battle',
            card,
            skill: null,
            band: null,
            risk: 'high',
            stakes: [],
            reward: [],
            target: null,
            chance: 100,
            modifiers: [],
        };
    }

    const archetype = draft?.archetype || 'improvise';
    const targetActor = draft?.targetId ? battle.actors[draft.targetId] : null;
    let card = null;

    if (archetype === 'strike') {
        const foe = (targetActor?.side === 'foe' && standing(targetActor) && !hasBattleStatus(targetActor, 'hidden'))
            ? targetActor
            : autoFoe(battle);
        const requestedStyle = frame === 'fight'
            ? (draft?.skill === 'ranged' ? 'ranged' : 'melee')
            : null;
        const skill = frame === 'fight'
            ? requestedStyle
            : (FRAME_SKILLS[frame].strike.includes(draft?.skill) ? draft.skill : bestSkill(sheet, FRAME_SKILLS[frame].strike));
        const locked = requestedStyle && (pc.locked?.[`strike:${requestedStyle}`] > 0);
        if (foe && !locked) {
            card = {
                type: 'strike',
                style: requestedStyle,
                skill,
                targetId: foe.id,
                harmBand: 'solid',
            };
        }
    } else if (archetype === 'power') {
        const power = (pc.powers || []).find(entry => entry.id === draft?.powerId);
        if (power && powerUsable(pc, power, frame)) {
            if (FOE_KINDS.has(power.kind)) {
                const foe = (targetActor?.side === 'foe' && standing(targetActor)) ? targetActor : autoFoe(battle);
                if (foe) card = withArea(battle, power, foe, { type: 'power', powerId: power.id, skill: power.skill, targetId: foe.id, harmBand: power.band });
            } else if (ALLY_KINDS.has(power.kind)) {
                const ally = power.target === 'self'
                    ? pc
                    : ((targetActor?.side === 'party' && standing(targetActor)) ? targetActor : weakestAlly(battle));
                if (ally) card = { type: 'power', powerId: power.id, skill: power.skill, targetId: ally.id, harmBand: power.band };
            }
        }
    } else if (archetype === 'defend') {
        card = { type: 'defend', skill: FRAME_SKILLS[frame].defend };
    } else if (archetype === 'reposition') {
        if (!hasBattleStatus(pc, 'pinned')) {
            const requested = POSITIONS.includes(draft?.repositionTo) ? draft.repositionTo : null;
            const other = POSITIONS.filter(pos => pos !== pc.position);
            const to = frame === 'fight' ? (requested && requested !== pc.position ? requested : other[0]) : pc.position;
            card = { type: 'reposition', skill: FRAME_SKILLS[frame].reposition, to };
        }
    } else if (archetype === 'coordinate') {
        const member = (targetActor?.kind === 'member' && standing(targetActor)) ? targetActor : bestCoordinator(battle);
        if (member) card = { type: 'coordinate', skill: FRAME_SKILLS[frame].coordinate, memberId: member.id };
    } else if (archetype === 'item') {
        const item = (sheet?.inventory || []).find(entry => entry.key === draft?.itemKey && entry.uses > 0 && BATTLE_ITEMS.has(entry.consumable));
        if (item && battleItemFits(item.consumable, frame)) card = { type: 'item', itemKey: item.key, noCheck: true };
    } else if (archetype === 'stabilise') {
        const downed = (targetActor?.kind === 'member' && targetActor.downed?.dying > 0 && !targetActor.out)
            ? targetActor
            : Object.values(battle.actors).find(actor => actor.kind === 'member' && actor.downed?.dying > 0 && !actor.out);
        if (downed) card = { type: 'stabilise', skill: FRAME_SKILLS[frame].stabilise, targetId: downed.id };
    } else if (archetype === 'objective') {
        if (battle.objective && !battle.objective.done) {
            card = { type: 'objective', skill: battle.objective.skill || bestSkill(sheet, FRAME_SKILLS[frame].strike), band: battle.objective.band || 'standard' };
        }
    } else if (archetype === 'retreat') {
        if (battle.escape && !hasBattleStatus(pc, 'cornered') && !hasBattleStatus(pc, 'pinned')) {
            const extra = retreatExtra(battle, tierId);
            const retreatSkill = FRAME_SKILLS[frame].retreat.includes(draft?.skill)
                ? draft.skill
                : bestSkill(sheet, FRAME_SKILLS[frame].retreat);
            card = { type: 'retreat', skill: retreatSkill, band: battle.escape, extra };
        }
    }

    if (!card) {
        card = buildImproviseCard(battle, pc, {
            skill: draft?.skill,
            band: draft?.band,
            targetId: draft?.targetId,
            harmBand: draft?.harmBand,
            status: draft?.status,
            text: displayText,
        });
    }

    const extra = [...(card.extra || [])];
    if (calloutPenalty < 0 && !card.noCheck) {
        extra.push({ source: 'callout-penalty', value: calloutPenalty });
    }
    const finalCard = { ...card, ...(extra.length ? { extra } : {}) };
    const sealed = cardCheck({ battle, sheet, pc, tierId, card: finalCard });

    return {
        id,
        origin: 'free-action',
        rawText: cleanRaw,
        text: displayText,
        kind: 'battle',
        card: { ...finalCard, noCheck: Boolean(finalCard.noCheck) },
        skill: finalCard.noCheck ? null : finalCard.skill,
        band: finalCard.noCheck ? null : sealed.band,
        risk: 'medium',
        stakes: [],
        reward: [],
        target: sealed.target,
        chance: sealed.chance,
        modifiers: sealed.modifiers,
    };
}

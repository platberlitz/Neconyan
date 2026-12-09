import { skillRating } from './character.js';
import { pickIndex } from './dice.js';
import { powerUsable, positionModifier } from './battle-ai.js';
import {
    FRAME_SKILLS,
    bandUp,
    battleRoll,
    defenceBand,
    hasBattleStatus,
    partyChance,
    pcTarget,
    ratio,
    standing,
    standingFoes,
    standingParty,
} from './battle-math.js';
import { CONSUMABLES, SKILLS } from './tables/v1.js';
import {
    BATTLE_TIERS,
    COMBO_BONUS,
    COORDINATE_BONUS,
    COORDINATE_LOYAL_BONUS,
    FRAMES,
    MAX_COMBO_CARDS,
    MAX_SITUATIONAL_CARDS,
    SETUPS,
} from './tables/battle-v1.js';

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
export function cardCheck({ battle, sheet, pc, tierId, card }) {
    const frame = battle.frame;
    if (card.noCheck) return { target: null, chance: 100, modifiers: [] };
    const foe = card.targetId ? battle.actors[card.targetId] : null;
    const band = card.band ?? (foe?.side === 'foe' ? defenceBand(foe, frame) : 'standard');
    const extra = [...(card.extra || [])];
    if (foe?.side === 'foe') extra.push(...againstFoe(foe));
    if (card.style) {
        const position = positionModifier(pc, card.style, frame);
        if (position) extra.push(position);
    }
    const { target, modifiers } = pcTarget({ sheet, actor: pc, skill: card.skill, band, tierId, extra });
    return { target, chance: partyChance(target, tierId), modifiers, band };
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

function usableItem(sheet, frame) {
    for (const item of sheet.inventory || []) {
        if (!BATTLE_ITEMS.has(item.consumable) || !(item.uses > 0)) continue;
        if (item.consumable === 'heal-8' && frame === 'showdown') continue;
        if (item.consumable === 'steady-3' && frame !== 'showdown') continue;
        return item;
    }
    return null;
}

function bestCoordinator(battle) {
    return standingParty(battle)
        .filter(actor => actor.kind === 'member')
        .sort((a, b) => (b.loyalty - a.loyalty) || (b.rating - a.rating) || (a.id < b.id ? -1 : 1))[0] ?? null;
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
            cards.push({ type: 'power', powerId: power.id, skill: power.skill, targetId: target.id, harmBand: power.band, text: `${power.name} on ${target.name}` });
        } else if (ALLY_KINDS.has(power.kind) && power.target !== 'self') {
            const ally = weakestAlly(battle);
            if (!ally) continue;
            cards.push({ type: 'power', powerId: power.id, skill: power.skill, targetId: ally.id, band: 'standard', text: `${power.name} on ${ally.id === 'pc' ? 'yourself' : ally.name}` });
        } else {
            cards.push({ type: 'power', powerId: power.id, skill: power.skill, targetId: 'pc', band: 'standard', text: power.name });
        }
    }
    cards.push({ type: 'defend', skill: skills.defend, band: 'standard', text: `${verbs.defend}: raise your ${FRAMES[frame].guardLabel}` });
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
        cards.push({ type: 'reposition', to, skill: skills.reposition, band: 'standard', text: `${verbs.reposition} to ${to}` });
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
        const mod = BATTLE_TIERS[tierId].retreatMod;
        cards.push({ type: 'retreat', skill, band: battle.escape, extra: mod ? [{ source: 'tier:retreat', value: mod }] : [], text: verbs.retreat });
    }
    if (battle.yieldOffered) cards.push({ type: 'surrender', noCheck: true, text: 'Accept their surrender' });
    if (battle.captureBranch && BATTLE_TIERS[tierId].captureOffered && pc.hp <= Math.floor(pc.hpMax / 4)) {
        cards.push({ type: 'yield', noCheck: true, text: 'Yield and let them take you' });
    }
    return cards;
}

/** Sealed choices for one round's deck. */
export function buildDeck(battle, { sheet, tierId, ctx }) {
    const pc = battle.actors.pc;
    const cards = deckCards(battle, { sheet, tierId, ctx });
    return cards.map((card, index) => {
        const check = cardCheck({ battle, sheet, pc, tierId, card });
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
        };
    });
}

export function situationalIds(choices) {
    return (choices || []).filter(choice => choice.card?.type === 'situational').map(choice => choice.card.situationalId);
}

export function isBattleItem(consumable) {
    return BATTLE_ITEMS.has(consumable) && Boolean(CONSUMABLES[consumable]);
}

export const COORDINATE_BONUSES = Object.freeze({ base: COORDINATE_BONUS, loyal: COORDINATE_LOYAL_BONUS });

// Power upgrades at levels 3, 6 and 9 (plan 9.5). Code works out the options
// for each card the character owns: the band one step up, the cost one lower,
// the cooldown one shorter, or a rider. Every option is checked with the
// existing powers checker against a budget raised for the level, and the pick
// is recorded as the existing power.upgraded event carrying the whole card.

import { clone } from './canonical.js';
import { budgetFor, minCostFor, powerLine, powerPoints, sheetFits } from './powers.js';
import { BATTLE_STATUSES, POWER_BANDS, POWER_POINTS, POWER_RIDER_STATUSES } from './tables/battle-v1.js';
import { POWER_UPGRADE } from './tables/levels-v1.js';

const DEVASTATING = POWER_UPGRADE.devastating;
const BAND_LABELS = { solid: 'Solid', heavy: 'Heavy', devastating: 'Devastating' };

function minCost(band) {
    return band === 'devastating' ? DEVASTATING.minCost : minCostFor(band);
}

function minCooldown(band) {
    if (band === 'devastating') return DEVASTATING.minCooldown;
    return band === 'heavy' ? 2 : 0;
}

/** Points for one card, a Devastating one priced above heavy. */
export function upgradePoints(card) {
    if (card.band !== 'devastating') return powerPoints(card);
    return powerPoints({ ...card, band: 'heavy' }) + DEVASTATING.points - POWER_POINTS.heavy;
}

/** The card budget at this many upgrades taken and this level. */
export function upgradeBudget(tierId, { taken = 0, level = 1 } = {}) {
    const base = budgetFor(tierId);
    return {
        ...base,
        points: base.points + POWER_UPGRADE.pointsPerUpgrade * taken,
        heavyMax: base.heavyMax + (level >= POWER_UPGRADE.heavyFromLevel ? 1 : 0),
    };
}

/**
 * Whether cards fit a raised budget: the existing checker reads a Devastating
 * card as heavy for its count, cost and cooldown limits, and the card's extra
 * price, its own minimums and the one-per-character limit are checked here.
 */
export function upgradeFits(cards, budget) {
    const devastating = cards.filter(card => card.band === 'devastating');
    if (devastating.length > DEVASTATING.limit) return false;
    if (devastating.some(card => card.cost < DEVASTATING.minCost || card.cooldown < DEVASTATING.minCooldown || card.kind === 'heal')) return false;
    const extra = devastating.length * (DEVASTATING.points - POWER_POINTS.heavy);
    const read = cards.map(card => (card.band === 'devastating' ? { ...card, band: 'heavy' } : card));
    return sheetFits(read, { ...budget, points: budget.points - extra });
}

function nextBand(card, level) {
    if (card.band === 'heavy') return level >= DEVASTATING.fromLevel ? 'devastating' : null;
    const next = POWER_BANDS[POWER_BANDS.indexOf(card.band) + 1] ?? null;
    if (card.kind === 'heal' && POWER_BANDS.indexOf(next) > POWER_BANDS.indexOf(POWER_UPGRADE.healBandMax)) return null;
    return next;
}

function statusLabel(id) {
    return BATTLE_STATUSES[id]?.label ?? id;
}

function rounds(n) {
    return `${n} round${n === 1 ? '' : 's'}`;
}

function candidates(card, level) {
    const out = [];
    const band = nextBand(card, level);
    if (band) {
        out.push({
            id: 'band',
            label: `Stronger: ${BAND_LABELS[band]}`,
            card: { ...card, band, cost: Math.max(card.cost, minCost(band)), cooldown: Math.max(card.cooldown, minCooldown(band)) },
        });
    }
    if (card.cost - 1 >= minCost(card.band)) out.push({ id: 'cost', label: 'Cheaper: costs one less', card: { ...card, cost: card.cost - 1 } });
    if (card.cooldown - 1 >= minCooldown(card.band)) {
        out.push({ id: 'cooldown', label: card.cooldown === 1 ? 'Quicker: ready every round' : `Quicker: ready again after ${rounds(card.cooldown - 1)}`, card: { ...card, cooldown: card.cooldown - 1 } });
    }
    const status = POWER_UPGRADE.riders[card.kind];
    if (!card.rider && POWER_RIDER_STATUSES.includes(status)) {
        out.push({ id: 'rider', label: `Adds ${statusLabel(status)} for ${rounds(1)}`, card: { ...card, rider: { status, rounds: 1 } } });
    } else if (card.rider && card.rider.rounds < POWER_UPGRADE.riderRounds) {
        out.push({ id: 'rider', label: `${statusLabel(card.rider.status)} lasts ${rounds(card.rider.rounds + 1)}`, card: { ...card, rider: { ...card.rider, rounds: card.rider.rounds + 1 } } });
    }
    return out;
}

/**
 * The upgrade options for every card a character owns, each one already
 * checked against the raised budget. Empty when no upgrade is waiting, during
 * a battle, or for a character with no powers.
 */
export function powerUpgradeOptions(state, { tierId = state?.tierId } = {}) {
    const levels = state?.levels;
    const cards = state?.powers?.cards ?? [];
    if (!levels || levels.pendingPowerUpgrades < 1 || !cards.length || state.mode === 'battle') return [];
    const budget = upgradeBudget(tierId, { taken: (levels.powerUpgrades ?? 0) + 1, level: levels.level });
    return cards.map(card => ({
        cardId: card.id,
        name: card.name,
        options: candidates(card, levels.level)
            .map(option => ({ ...option, card: { ...clone(option.card), points: upgradePoints(option.card) } }))
            .filter(option => upgradeFits(cards.map(other => (other.id === card.id ? option.card : other)), budget))
            .map(option => ({ ...option, line: powerLine(option.card) })),
    })).filter(entry => entry.options.length);
}

/** The power.upgraded data for one pick, or null when the pick is not on offer. */
export function powerUpgradeEvent(state, cardId, optionId, { tierId = state?.tierId } = {}) {
    const option = powerUpgradeOptions(state, { tierId }).find(entry => entry.cardId === cardId)?.options.find(entry => entry.id === optionId);
    if (!option) return null;
    return { card: option.card, source: 'level', option: optionId, level: state.levels.level };
}

/** Counts a levelling upgrade once the card is replaced (the reducer's power.upgraded handler). */
export function notePowerUpgrade(state, data) {
    const levels = state.levels;
    if (!levels || data.source !== 'level' || levels.pendingPowerUpgrades < 1) return state;
    levels.pendingPowerUpgrades -= 1;
    levels.powerUpgrades = (levels.powerUpgrades ?? 0) + 1;
    return state;
}

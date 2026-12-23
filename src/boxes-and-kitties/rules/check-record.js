import { TARGET_MAX, TARGET_MIN } from './constants.js';
import { skillRating } from './character.js';
import { successChance } from './outcome.js';

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

// Persona sheet entries carry their own name, so the ruling card can say which one applied.
const NAMED_SOURCE = /^(speciality|perk|weakness|trait):/;

function cleanModifiers(modifiers) {
    return (Array.isArray(modifiers) ? modifiers : [])
        .filter(entry => entry && typeof entry.source === 'string' && Number.isFinite(entry.value) && entry.value !== 0)
        .map(entry => (NAMED_SOURCE.test(entry.source) && typeof entry.label === 'string' && entry.label
            ? { source: entry.source, value: Math.trunc(entry.value), label: entry.label.slice(0, 40) }
            : { source: entry.source, value: Math.trunc(entry.value) }));
}

/**
 * How a sealed d100 roll-under check was made, for the dice on screen.
 * Every number comes from the server: rating plus modifiers gives the target
 * (unless the 5-95 clamp bit, then clamped is true), and margin is target
 * minus the roll, so a positive margin is a roll under the target.
 * @param {{ sheet?: object, rating?: number, skill: string, target: number, modifiers?: {source: string, value: number}[], roll: number, tier: { critSuccessTo: number, critFailFrom: number } }} input
 */
export function buildCheckRecord({ sheet = null, rating: knownRating = null, skill, target, modifiers = [], roll, tier, dice = null, edge = null }) {
    if (!Number.isInteger(roll) || !Number.isInteger(target) || !tier) return null;
    const paired = Array.isArray(dice) && dice.length === 2 && dice.every(Number.isInteger) && dice.includes(roll)
        && (edge === 'edge' || edge === 'setback');
    const mods = cleanModifiers(modifiers);
    const sum = mods.reduce((total, entry) => total + entry.value, 0);
    let rating = Number.isInteger(knownRating) ? knownRating : null;
    if (rating === null && sheet && skill) {
        try {
            rating = skillRating(sheet, skill);
        } catch {
            rating = null;
        }
    }
    if (!Number.isInteger(rating) || clamp(rating + sum, TARGET_MIN, TARGET_MAX) !== target) {
        rating = target - sum;
    }
    return {
        die: 'd100',
        rating,
        modifiers: mods,
        target,
        chance: successChance(target, tier),
        clamped: rating + sum !== target,
        critTo: tier.critSuccessTo,
        failFrom: tier.critFailFrom,
        margin: target - roll,
        dice: paired ? [...dice] : [roll],
        kept: paired ? dice.indexOf(roll) : 0,
        edge: paired ? edge : null,
    };
}

const CHECK_KEYS = ['die', 'rating', 'modifiers', 'target', 'chance', 'clamped', 'critTo', 'failFrom', 'margin', 'dice', 'kept', 'edge'];

/** A copy of a check record holding only the fields the table may show. */
export function publicCheck(check) {
    if (!check || typeof check !== 'object' || !Number.isInteger(check.target)) return null;
    const out = {};
    for (const key of CHECK_KEYS) {
        const value = check[key];
        if (key === 'modifiers') out.modifiers = cleanModifiers(value);
        else if (key === 'dice') out.dice = Array.isArray(value) ? value.filter(Number.isInteger) : [];
        else out[key] = value ?? null;
    }
    return out;
}

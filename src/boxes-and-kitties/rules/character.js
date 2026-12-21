// Character sheets, skill ratings and check targets (04 §4.3 and §4.4).

import {
    ATTRIBUTE_MAX,
    ATTRIBUTE_MIN,
    LOOK_MAX_CHARS,
    NAME_MAX_CHARS,
    POINT_BUY_ATTRIBUTE_CAP,
    POINT_BUY_ATTRIBUTE_POINTS,
    POINT_BUY_ATTRIBUTE_START,
    POINT_BUY_TRAINING_CAP,
    POINT_BUY_TRAINING_POINTS,
    RATING_CAP,
    SCAR_SKILL_PENALTY,
    SITUATIONAL_MAX,
    SITUATIONAL_MIN,
    TARGET_MAX,
    TARGET_MIN,
    TRAINING_CAP,
} from './constants.js';
import { ARCHETYPES, ATTRIBUTES, BANDS, FATE_SKILL, SKILLS, STATUSES, TIERS } from './tables/v1.js';

export class CharacterError extends Error {
    constructor(code, message) {
        super(message);
        this.name = 'CharacterError';
        this.code = code;
    }
}

function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
}

function cleanText(value, max, field, { required = false } = {}) {
    const text = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
    if (required && !text) throw new CharacterError('bad_character', `The character needs a ${field}.`);
    if (text.length > max) throw new CharacterError('bad_character', `The ${field} is longer than ${max} characters.`);
    return text;
}

export function maxHealthFor(endurance) {
    return 20 + endurance * 4;
}

export function maxResolveFor(presence) {
    return 10 + presence;
}

function attributesFromArray(values) {
    return Object.fromEntries(ATTRIBUTES.map((name, index) => [name, values[index]]));
}

/**
 * Checks a point-buy: attributes start at 3, 14 points to spend, none above 8;
 * 60 training points, none above 25 per skill. A persona sheet's specialities
 * spend some of the 60 (plan 8.2), so its checker passes what is left.
 */
export function validatePointBuy(attributes, training, trainingPoints = POINT_BUY_TRAINING_POINTS) {
    if (!attributes || typeof attributes !== 'object') throw new CharacterError('bad_character', 'Attributes are missing.');
    let spent = 0;
    for (const name of ATTRIBUTES) {
        const value = attributes[name];
        if (!Number.isInteger(value) || value < POINT_BUY_ATTRIBUTE_START || value > POINT_BUY_ATTRIBUTE_CAP) {
            throw new CharacterError('bad_character', `${name} must be a whole number from ${POINT_BUY_ATTRIBUTE_START} to ${POINT_BUY_ATTRIBUTE_CAP}.`);
        }
        spent += value - POINT_BUY_ATTRIBUTE_START;
    }
    if (Object.keys(attributes).some(name => !ATTRIBUTES.includes(name))) {
        throw new CharacterError('bad_character', 'Unknown attribute.');
    }
    if (spent !== POINT_BUY_ATTRIBUTE_POINTS) {
        throw new CharacterError('bad_character', `Spend exactly ${POINT_BUY_ATTRIBUTE_POINTS} attribute points.`);
    }
    let trainingSpent = 0;
    for (const [skill, value] of Object.entries(training || {})) {
        if (!SKILLS[skill]) throw new CharacterError('bad_character', `Unknown skill: ${skill}.`);
        if (!Number.isInteger(value) || value < 0 || value > POINT_BUY_TRAINING_CAP) {
            throw new CharacterError('bad_character', `Training must be a whole number from 0 to ${POINT_BUY_TRAINING_CAP}.`);
        }
        trainingSpent += value;
    }
    if (trainingSpent !== trainingPoints) {
        throw new CharacterError('bad_character', `Spend exactly ${trainingPoints} training points.`);
    }
}

/**
 * Builds a fresh sheet. Never random: an archetype or a checked point-buy.
 * @param {{name: string, look?: string, archetype?: string, attributes?: object, training?: object}} input
 * @param {string} tierId
 * @param {{trainingPoints?: number}} [options] what a checked persona sheet leaves after its specialities
 */
export function buildCharacter(input, tierId, { trainingPoints = POINT_BUY_TRAINING_POINTS } = {}) {
    const tier = TIERS[tierId];
    if (!tier) throw new CharacterError('bad_character', 'Unknown difficulty.');
    const name = cleanText(input?.name, NAME_MAX_CHARS, 'name', { required: true });
    const look = cleanText(input?.look, LOOK_MAX_CHARS, 'look');
    let attributes;
    let training;
    let archetype = null;
    if (input?.archetype) {
        const preset = ARCHETYPES[input.archetype];
        if (!preset) throw new CharacterError('bad_character', 'Unknown archetype.');
        archetype = input.archetype;
        attributes = attributesFromArray(preset.attributes);
        training = { ...preset.training };
    } else {
        validatePointBuy(input?.attributes, input?.training, trainingPoints);
        attributes = { ...input.attributes };
        training = { ...input.training };
    }
    const skills = Object.fromEntries(Object.keys(SKILLS).map(skill => [skill, training[skill] || 0]));
    const health = maxHealthFor(attributes.endurance);
    const resolve = maxResolveFor(attributes.presence);
    return {
        name,
        look,
        archetype,
        attributes,
        skills,
        health: { now: health, max: health },
        resolve: { now: resolve, max: resolve },
        supplies: tier.startSupplies,
        statuses: [],
        scars: [],
        inventory: [],
        secondWinds: tier.secondWinds,
    };
}

export function attributeValue(sheet, skill) {
    if (skill === FATE_SKILL) return sheet.attributes.luck;
    const definition = SKILLS[skill];
    if (!definition) throw new RangeError(`Unknown skill: ${skill}`);
    if (Array.isArray(definition.attribute)) {
        return Math.max(...definition.attribute.map(name => sheet.attributes[name]));
    }
    return sheet.attributes[definition.attribute];
}

export function skillGroup(skill) {
    if (skill === FATE_SKILL) return null;
    return SKILLS[skill]?.group ?? null;
}

/**
 * Attribute x4 plus training, capped at 80, less 5 for every Scar in the
 * skill's group. Fate is Luck x8.
 */
export function skillRating(sheet, skill) {
    if (skill === FATE_SKILL) return clamp(sheet.attributes.luck * 8, 0, RATING_CAP);
    const attribute = clamp(attributeValue(sheet, skill), ATTRIBUTE_MIN, ATTRIBUTE_MAX);
    const training = clamp(sheet.skills?.[skill] || 0, 0, TRAINING_CAP);
    const base = Math.min(RATING_CAP, attribute * 4 + training);
    const group = skillGroup(skill);
    const scars = (sheet.scars || []).filter(scar => scar.group === group).length;
    return Math.max(0, base - scars * SCAR_SKILL_PENALTY);
}

function modifierApplies(modifier, skill) {
    if (modifier.all) return true;
    if (modifier.skills?.includes(skill)) return true;
    const group = skillGroup(skill);
    return Boolean(group && modifier.groups?.includes(group));
}

/**
 * Status modifiers on a skill, as {source, value} entries for the card.
 */
export function statusModifiers(sheet, skill) {
    const out = [];
    for (const status of sheet.statuses || []) {
        const definition = STATUSES[status.id];
        for (const modifier of definition?.modifiers || []) {
            if (!modifierApplies(modifier, skill)) continue;
            const stacks = Number.isInteger(status.stacks) && status.stacks > 1 ? Math.min(2, status.stacks) : 1;
            out.push({ source: `status:${status.id}`, value: modifier.value * stacks });
        }
    }
    return out;
}

export function itemBonusValue(item) {
    if (!item?.bonus || !Number.isFinite(item.bonus.value)) return 0;
    return item.damaged ? Math.floor(item.bonus.value / 2) : item.bonus.value;
}

/**
 * Only the single best item bonus for the skill counts.
 */
export function bestItemModifier(sheet, skill) {
    let best = null;
    for (const item of sheet.inventory || []) {
        if (item.bonus?.skill !== skill) continue;
        const value = itemBonusValue(item);
        if (value > 0 && (!best || value > best.value)) best = { source: `item:${item.key}`, value };
    }
    return best;
}

/**
 * Target = clamp(rating + band + tier + situational, 5, 95), situational
 * (statuses, item, assist, boosts) clamped to -20..+20.
 * @param {{sheet: object, skill: string, band: string, tierId: string, extra?: {source: string, value: number}[]}} input
 */
export function computeTarget({ sheet, skill, band, tierId, extra = [] }) {
    const tier = TIERS[tierId];
    if (!tier) throw new RangeError(`Unknown tier: ${tierId}`);
    if (!(band in BANDS)) throw new RangeError(`Unknown band: ${band}`);
    const rating = skillRating(sheet, skill);
    const situational = [...statusModifiers(sheet, skill)];
    const item = bestItemModifier(sheet, skill);
    if (item) situational.push(item);
    situational.push(...extra.filter(entry => entry && Number.isFinite(entry.value) && entry.value !== 0));
    const situationalRaw = situational.reduce((sum, entry) => sum + entry.value, 0);
    const situationalTotal = clamp(situationalRaw, SITUATIONAL_MIN, SITUATIONAL_MAX);
    const modifiers = [];
    if (BANDS[band]) modifiers.push({ source: `band:${band}`, value: BANDS[band] });
    if (tier.targetMod) modifiers.push({ source: `tier:${tierId}`, value: tier.targetMod });
    modifiers.push(...situational);
    if (situationalTotal !== situationalRaw) {
        modifiers.push({ source: 'cap:situational', value: situationalTotal - situationalRaw });
    }
    const target = clamp(rating + BANDS[band] + tier.targetMod + situationalTotal, TARGET_MIN, TARGET_MAX);
    return { target, rating, modifiers };
}

export function hasStatus(sheet, id) {
    return (sheet.statuses || []).some(status => status.id === id);
}

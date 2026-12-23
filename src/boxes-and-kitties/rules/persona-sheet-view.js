// What the table shows of a persona sheet (plan 8.7): the rating each roll is
// made against with the Agent's scale word, specialities under their skill,
// and every trait, perk and weakness with its rule in plain words. A sheet
// without entries adds nothing, so older campaigns keep today's panel.

import { skillRating } from './character.js';
import { hasSheetEntries, memberTrait, ruleText, scaleWord } from './persona-sheet.js';
import { SKILLS } from './tables/v1.js';
import { SPECIALITY_BATTLE_CONDITIONS, SPECIALITY_RULES } from './tables/sheet-v1.js';

const text = value => String(value ?? '');

function specialityRule(entry, labels) {
    const skill = labels[entry.parent] || SKILLS[entry.parent]?.label || entry.parent;
    const bonus = SPECIALITY_RULES.bonus[entry.rank] ?? 0;
    const battle = entry.battleCondition ? `; in battle ${SPECIALITY_BATTLE_CONDITIONS[entry.battleCondition]?.label ?? ''}` : '';
    return `+${bonus} to ${skill} when a move uses it${battle}`;
}

export function publicSheetEntries(sheet) {
    if (!hasSheetEntries(sheet)) return {};
    const labels = sheet.skillLabels ?? {};
    const ratings = Object.fromEntries(Object.keys(SKILLS).map(skill => [skill, skillRating(sheet, skill)]));
    return {
        sheetKind: sheet.kind === 'persona' ? 'persona' : 'archetype',
        level: Number.isInteger(sheet.level) ? sheet.level : 1,
        skillLabels: Object.fromEntries(Object.entries(labels).map(([key, value]) => [key, text(value)])),
        ratings,
        scale: Object.fromEntries(Object.entries(ratings).map(([skill, rating]) => [skill, scaleWord(rating)])),
        specialities: (sheet.specialities ?? []).map(entry => ({ id: entry.id, name: text(entry.name), parent: entry.parent, rank: entry.rank, rule: specialityRule(entry, labels) })),
        traits: (sheet.traits ?? []).map(entry => ({
            id: entry.id,
            name: text(entry.name),
            sentence: text(entry.sentence),
            rule: `${ruleText(entry.edgeId, entry.edgeParam, 1, labels)}; ${ruleText(entry.flawId, entry.flawParam, -1, labels)}`,
        })),
        perks: (sheet.perks ?? []).map(entry => ({ id: entry.id, name: text(entry.name), sentence: text(entry.sentence), rule: ruleText(entry.effectId, entry.param, 1, labels), ...(Number.isInteger(entry.earnedAt) ? { earnedAt: entry.earnedAt } : {}) })),
        weaknesses: (sheet.weaknesses ?? []).map(entry => ({ id: entry.id, name: text(entry.name), sentence: text(entry.sentence), rule: ruleText(entry.effectId, entry.param, -1, labels) })),
    };
}

/** A party member's light sheet (plan 8.6) for their card, or null. */
export function publicMemberTrait(role) {
    const trait = memberTrait(role);
    if (!trait) return null;
    return { name: trait.name, sentence: trait.sentence, rule: `${ruleText(trait.edgeId, trait.edgeParam, 1)}; ${ruleText(trait.flawId, trait.flawParam, -1)}` };
}

// The <character_sheet> data block (plan 8.8): the player character's level,
// skill display names, specialities, traits, perks and weaknesses, in words
// only. Numbers belong to the system, so none are written here. A campaign
// without a persona sheet gets no block, so its prompts stay as they were.

import { hasSheetEntries } from '../rules/persona-sheet.js';
import { SKILLS } from '../rules/tables/v1.js';
import { sanitiseText } from './sanitise.js';

const NAMED_SOURCE = /^(speciality|perk|weakness|trait):/;
const LEVEL_WORDS = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];

function words(value, max) {
    return sanitiseText(String(value ?? ''), { max }).replace(/\s+/g, ' ').trim();
}

function entryLine(entry) {
    const name = words(entry?.name, 32);
    const sentence = words(entry?.sentence, 160);
    return name ? (sentence ? `${name}: ${sentence}` : name) : '';
}

/** The block for one state, or '' when the sheet carries no persona sheet entries. */
export function characterSheetText(state) {
    const sheet = state?.sheet;
    if (!state?.sheetPack || !hasSheetEntries(sheet)) return '';
    const labels = sheet.skillLabels ?? {};
    const level = Number.isInteger(sheet.level) && sheet.level > 0 ? sheet.level : 1;
    // A campaign without levelling names no level (plan 9.9).
    const lines = state.levels ? [`Level ${LEVEL_WORDS[level - 1] ?? 'ten'}`] : [];
    const named = Object.keys(SKILLS).filter(skill => labels[skill]).map(skill => `${skill} (${words(labels[skill], 24)})`);
    if (named.length) lines.push(`Skill names: ${named.join(', ')}`);
    const specialities = (sheet.specialities ?? []).map(entry => `${words(entry.name, 32)} (${labels[entry.parent] ? `${entry.parent} (${words(labels[entry.parent], 24)})` : entry.parent})`).filter(Boolean);
    if (specialities.length) lines.push(`Specialities: ${specialities.join(', ')}`);
    for (const [title, list] of [['Traits', sheet.traits], ['Perks', sheet.perks], ['Weaknesses', sheet.weaknesses]]) {
        const items = (list ?? []).map(entryLine).filter(Boolean);
        if (items.length) lines.push(`${title}: ${items.join('; ')}`);
    }
    return [
        '# The character sheet',
        '<character_sheet>',
        ...lines,
        '</character_sheet>',
        'Describe a trait, perk, weakness or speciality at work only when the RULING names it.',
    ].join('\n');
}

/**
 * The growth the Game Master must show this turn (plan 9.7), with names and
 * no numbers: 'Level four. Stealth grew. New perk: Quiet Feet.' Empty when
 * no level was gained on this turn.
 */
export function levelGrowthLine(state) {
    const gained = (state?.levels?.history ?? []).filter(entry => entry.turn === state.turn);
    if (!gained.length) return '';
    const sheet = state.sheet ?? {};
    const labels = sheet.skillLabels ?? {};
    const top = gained.at(-1);
    const grew = [...new Set(gained.flatMap(entry => [
        ...(entry.training ?? []).map(({ skill }) => words(labels[skill] || SKILLS[skill]?.label || skill, 24)),
        entry.attribute ? `${entry.attribute[0].toUpperCase()}${entry.attribute.slice(1)}` : '',
        entry.speciality ? words((sheet.specialities ?? []).find(item => item.id === entry.speciality)?.name, 32) : '',
    ]).filter(Boolean))];
    const levels = new Set(gained.map(entry => entry.level));
    const perks = (sheet.perks ?? []).filter(perk => levels.has(perk.earnedAt)).map(perk => words(perk.name, 32)).filter(Boolean);
    return [
        `Level ${LEVEL_WORDS[top.level - 1] ?? 'ten'}.`,
        ...grew.map(name => `${name} grew.`),
        ...perks.map(name => `New perk: ${name}.`),
    ].join(' ');
}

/**
 * The RULING's line naming the sheet entries that moved this check, by name
 * and without numbers, or '' when none did.
 */
export function sheetAtWorkLine(modifiers) {
    const names = [...new Set((Array.isArray(modifiers) ? modifiers : [])
        .filter(entry => NAMED_SOURCE.test(String(entry?.source ?? '')) && typeof entry.label === 'string' && entry.label)
        .map(entry => `${words(entry.label, 32)} (${String(entry.source).split(':')[0]})`))];
    return names.length ? `The sheet at work: ${names.join(', ')}.` : '';
}

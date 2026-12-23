// The browser-facing view of levelling (plan 9.6): the level, the marks
// towards the next one, a held perk slot or power upgrade, and the latest
// level-up as the card shows it. Every field is copied by name; a campaign
// without levelling has no view at all.

import { skillRating } from '../rules/character.js';
import { marksNeeded } from '../rules/levels.js';
import { powerUpgradeOptions } from '../rules/power-upgrades.js';
import { SKILLS } from '../rules/tables/v1.js';
import { LEVEL_CAPS, POWER_UPGRADE_LEVELS } from '../rules/tables/levels-v1.js';

export const LEVEL_UP_CUE = 'stinger-level-up';
const HISTORY_KEPT = 9;
const ACT_WORDS = ['one', 'two', 'three'];

function text(value, fallback = '') {
    return typeof value === 'string' && value ? value : fallback;
}

function title(word) {
    return word ? `${word[0].toUpperCase()}${word.slice(1)}` : '';
}

function skillLabel(sheet, skill) {
    return text(sheet?.skillLabels?.[skill], SKILLS[skill]?.label ?? skill);
}

// The reason in plain words, from what the log holds ('You brought down the Warden').
function reasonWords(reason, state, world) {
    const ref = reason?.ref;
    switch (reason?.kind) {
        case 'act-complete': return `You finished act ${ACT_WORDS[ref - 1] ?? ref}`;
        case 'foe-defeated': {
            const name = (state.battles ?? []).find(entry => entry.encounterId === ref)?.name;
            return name ? `You brought down ${name}` : 'You brought down a dangerous foe';
        }
        case 'mystery-solved': {
            const name = state.adventure?.puzzles?.[ref]?.def?.title;
            return name ? `You solved ${name}` : 'You solved a mystery';
        }
        case 'deadly-survived': return 'You came through a deadly moment';
        case 'someone-saved': {
            const npc = (world?.sealed?.cast ?? []).find(member => member.id === ref);
            return npc?.name ? `${npc.name} is devoted to you now` : 'Someone is devoted to you now';
        }
        case 'way-of-playing': return `You made ${skillLabel(state.sheet, ref)} your own`;
        case 'start': return 'Your starting level';
        default: return '';
    }
}

function levelUpView(entry, state, world) {
    const sheet = state.sheet ?? {};
    const speciality = entry.speciality ? (sheet.specialities ?? []).find(item => item.id === entry.speciality) : null;
    return {
        key: `level-${entry.level}`,
        level: entry.level,
        turn: entry.turn ?? null,
        act: entry.act ?? null,
        atActEnd: Boolean(entry.atActEnd),
        reasons: [...new Set((entry.reasons ?? []).map(reason => reasonWords(reason, state, world)).filter(Boolean))],
        growth: (entry.training ?? []).filter(item => SKILLS[item.skill]).map(item => ({
            skill: item.skill,
            label: skillLabel(sheet, item.skill),
            amount: Number(item.amount) || 0,
            rating: skillRating(sheet, item.skill),
        })),
        attribute: entry.attribute ? { name: entry.attribute, label: title(entry.attribute), now: Number(sheet.attributes?.[entry.attribute]) || 0 } : null,
        speciality: speciality ? { id: speciality.id, name: text(speciality.name), rank: speciality.rank } : null,
        perks: (sheet.perks ?? []).filter(perk => perk.earnedAt === entry.level).map(perk => ({ name: text(perk.name), sentence: text(perk.sentence), earnedBy: text(perk.earnedBy) })),
        powerUpgrade: POWER_UPGRADE_LEVELS.includes(entry.level) && (state.levels.pendingPowerUpgrades ?? 0) > 0,
        cue: LEVEL_UP_CUE,
    };
}

/** The levelling view for one state, or null when the campaign has no levelling. */
export function publicLevels(state, world = null) {
    const levels = state?.levels;
    if (!levels) return null;
    const history = levels.history ?? [];
    const latest = history.at(-1);
    return {
        level: levels.level,
        cap: levels.cap ?? LEVEL_CAPS.standard,
        atCap: levels.level >= (levels.cap ?? 0),
        marks: levels.marks,
        needed: marksNeeded(levels.pace),
        pace: levels.pace,
        source: levels.source,
        heldPerkSlots: levels.heldPerkSlots ?? 0,
        pendingPowerUpgrades: levels.pendingPowerUpgrades ?? 0,
        latest: latest ? levelUpView(latest, state, world) : null,
        // The upgrades on offer while one waits (plan 9.5), each already checked; none during a battle.
        upgrades: powerUpgradeOptions(state).map(entry => ({
            cardId: entry.cardId,
            name: entry.name,
            options: entry.options.map(option => ({ id: option.id, label: option.label, line: option.line })),
        })),
        history: history.slice(-HISTORY_KEPT).map(entry => ({ level: entry.level, turn: entry.turn ?? null, act: entry.act ?? null, atActEnd: Boolean(entry.atActEnd) })),
    };
}

/** The level an act end gave, for the act break screen's header (plan 9.6), or null. */
export function actBreakLevel(state, world = null) {
    const latest = state?.levels?.history?.at(-1);
    if (!latest?.atActEnd || !state.advance || latest.act !== state.advance.act) return null;
    return levelUpView(latest, state, world);
}

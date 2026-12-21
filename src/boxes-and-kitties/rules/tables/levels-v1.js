import { deepFreeze } from '../canonical.js';

// Levelling tables for bk-levels/1 (plan 9.2 to 9.5). Kept apart from v1.js so
// RULES_HASH and every campaign begun before levelling stay as they were. A
// shipped change here is a new version file, never an edit.

export const LEVELS_RULES_VERSION = 'bk-levels/1';

// Marks to a level by pace; finishing act 1 or act 2 is a level outright.
export const PACES = { slow: 4, standard: 3, fast: 2 };
export const PACE_ORDER = ['slow', 'standard', 'fast'];
export const DEFAULT_PACE = 'standard';

// The level cap by campaign length, read through effectiveLengthId.
export const LEVEL_CAPS = { short: 4, standard: 5, long: 7, epic: 9 };

// Highest starting level a Campaign Builder build may pick (plan 9.8): at most
// 3, and at most the length's cap less 2 so both act ends still give a level.
export const START_LEVEL_MAX = 3;
export const START_LEVEL_HEADROOM = 2;

// Acts whose end is a level outright.
export const LEVEL_ACTS = [1, 2];

// Milestones (plan 9.3): what each is worth and how often it counts.
// 'act' limits count once per act, the others once per encounter, puzzle or character.
export const MILESTONES = {
    'foe-defeated': { marks: 2, limit: 'encounter' },
    'mystery-solved': { marks: 2, limit: 'puzzle' },
    'deadly-survived': { marks: 1, limit: 'act' },
    'someone-saved': { marks: 1, limit: 'character' },
    'way-of-playing': { marks: 1, limit: 'act' },
};
export const MILESTONE_ORDER = ['foe-defeated', 'mystery-solved', 'deadly-survived', 'someone-saved', 'way-of-playing'];

// Six uses of one skill within an act is a way of playing.
export const WAY_OF_PLAYING_USES = 6;
// A battle counts as deadly when the character was downed or ended at a quarter of their Health or less.
export const DEADLY_BATTLE_SHARE = 0.25;

// A level gained mid-act: training in the two skills used most since the last
// level, and Health restored. Ironcat restores none.
export const MID_ACT_GRANTS = {
    housecat: { most: 4, second: 2, heal: 8 },
    'alley-cat': { most: 3, second: 2, heal: 4 },
    feral: { most: 2, second: 2, heal: 2 },
    ironcat: { most: 2, second: 1, heal: 0 },
};

// Levels that raise the attribute behind the campaign's most used skill (at
// most 10). The plan's starting values were levels 4 and 8; with them the
// gate of plan 9.4 failed on Alley Cat epic (+6.07) and Ironcat epic (5.3
// points less failure), so the attribute moved to 5 and 9 and the speciality to 4 and 8.
export const ATTRIBUTE_LEVELS = [5, 9];
export const ATTRIBUTE_LIMIT = 10;

// Levels that lift the most used rank 1 speciality to rank 2.
export const SPECIALITY_LEVELS = [4, 8];
export const SPECIALITY_RANK = 2;

// Levels that open a perk slot, filled only when an earn condition is in the
// log since the last perk; a character holds at most PERK_LIMIT perks. A skill
// group earns a perk after 12 uses (the plan's starting value of 8 left too
// little margin under the gate).
export const PERK_SLOT_LEVELS = [3, 5, 7, 9];
export const PERK_LIMIT = 8;
export const PERK_GROUP_USES = 12;
export const PERK_EARN_ORDER = ['group-uses', 'showdown-won', 'mystery-solved', 'devoted'];

// The catalogue strengths each earn condition may grant (plan 9.5), in draw
// order. A skill parameter is the most used skill of `group` (any group when null).
export const PERK_EARN_EFFECTS = {
    'group-uses': { effects: ['group-alone', 'group-party', 'group-risky', 'group-hurt'], group: null },
    'showdown-won': { effects: ['all-showdown', 'all-fight', 'skill-battle'], group: 'combat' },
    'mystery-solved': { effects: ['skill-alone', 'skill-risky', 'skill-hurt'], group: null },
    devoted: { effects: ['skill-party', 'skill-assisting', 'nerve-party'], group: 'social' },
};

// Stock words for an earned perk when no model names it.
export const PERK_STOCK_TEXT = {
    'group-uses': { name: 'Hard-Won Habit', sentence: 'Long practice has made this second nature.' },
    'showdown-won': { name: 'Steel in the Spine', sentence: 'Having stood firm once, it comes easier.' },
    'mystery-solved': { name: 'Sharp Instinct', sentence: 'A solved riddle left its lesson behind.' },
    devoted: { name: 'Friend in Need', sentence: 'Loyalty earned is loyalty returned.' },
};

// Levels that let the player upgrade one power they own (plan 9.5).
export const POWER_UPGRADE_LEVELS = [3, 6, 9];

// A power upgrade (plan 9.5): each one taken raises the card budget by a point,
// and from level 6 one more heavy card fits. Devastating is earned only: from
// level 6, once per character, priced above heavy. A card without a rider takes
// its kind's; a one-round rider lasts a round longer.
export const POWER_UPGRADE = {
    pointsPerUpgrade: 1,
    heavyFromLevel: 6,
    devastating: { fromLevel: 6, limit: 1, points: 4, minCost: 3, minCooldown: 3 },
    riders: { attack: 'exposed', guard: 'shielded', heal: 'inspired' },
    riderRounds: 2,
    healBandMax: 'solid',
};

export const LEVELS_TABLES = deepFreeze({
    LEVELS_RULES_VERSION,
    PACES,
    PACE_ORDER,
    DEFAULT_PACE,
    LEVEL_CAPS,
    START_LEVEL_MAX,
    START_LEVEL_HEADROOM,
    LEVEL_ACTS,
    MILESTONES,
    MILESTONE_ORDER,
    WAY_OF_PLAYING_USES,
    DEADLY_BATTLE_SHARE,
    MID_ACT_GRANTS,
    ATTRIBUTE_LEVELS,
    ATTRIBUTE_LIMIT,
    SPECIALITY_LEVELS,
    SPECIALITY_RANK,
    PERK_SLOT_LEVELS,
    PERK_LIMIT,
    PERK_GROUP_USES,
    PERK_EARN_ORDER,
    PERK_EARN_EFFECTS,
    PERK_STOCK_TEXT,
    POWER_UPGRADE_LEVELS,
    POWER_UPGRADE,
});

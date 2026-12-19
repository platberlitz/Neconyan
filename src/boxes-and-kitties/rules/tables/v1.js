// Rules tables for bk-rules/1. Frozen: a change here changes the rules hash,
// which the golden test pins, so a shipped campaign never plays under
// different numbers than the ones it was started with.

import { deepFreeze } from '../canonical.js';

export const ATTRIBUTES = ['strength', 'perception', 'endurance', 'presence', 'intelligence', 'agility', 'luck'];

export const SKILL_GROUPS = ['combat', 'utility', 'social', 'special'];

export const SKILLS = {
    melee: { attribute: 'strength', group: 'combat', label: 'Melee' },
    ranged: { attribute: 'perception', group: 'combat', label: 'Ranged' },
    defence: { attribute: 'endurance', group: 'combat', label: 'Defence' },
    athletics: { attribute: 'agility', group: 'utility', label: 'Athletics' },
    stealth: { attribute: 'agility', group: 'utility', label: 'Stealth' },
    survival: { attribute: 'endurance', group: 'utility', label: 'Survival' },
    tinker: { attribute: 'intelligence', group: 'utility', label: 'Tinker' },
    lore: { attribute: 'intelligence', group: 'utility', label: 'Lore' },
    notice: { attribute: 'perception', group: 'utility', label: 'Notice' },
    persuade: { attribute: 'presence', group: 'social', label: 'Persuade' },
    deceive: { attribute: 'presence', group: 'social', label: 'Deceive' },
    intimidate: { attribute: ['strength', 'presence'], group: 'social', label: 'Intimidate' },
};

export const FATE_SKILL = 'fate';

export const BANDS = {
    trivial: 30,
    easy: 15,
    standard: 0,
    hard: -15,
    severe: -30,
    desperate: -45,
};

export const BAND_ORDER = ['trivial', 'easy', 'standard', 'hard', 'severe', 'desperate'];

export const RISKS = ['low', 'medium', 'high', 'deadly'];

// Health lost on failure and on critical failure, before the tier multiplier.
export const HARM = {
    low: [2, 5],
    medium: [5, 11],
    high: [9, 18],
    deadly: [14, 28],
};

// Resolve lost on failure; doubled on critical failure.
export const NERVE = { low: 1, medium: 2, high: 3, deadly: 4 };

export const STAKES = ['harm', 'nerve', 'resource', 'time', 'exposure', 'relationship', 'gear', 'position'];

export const REWARDS = ['progress', 'loot', 'info', 'ally', 'recover', 'position'];

export const CHOICE_KINDS = ['act', 'assist', 'use-item', 'fate', 'finale'];

export const REWARD_AMOUNTS = {
    progress: [1, 2],
    loot: [1, 2],
    info: [1, 2],
    ally: [1, 2],
    recoverHealth: [6, 10],
    recoverResolve: [2, 3],
};

export const DISPOSITIONS = ['hostile', 'wary', 'neutral', 'friendly', 'devoted'];
export const DISPOSITION_MIN = -2;
export const DISPOSITION_MAX = 2;

export const STATUSES = {
    wounded: { label: 'Wounded', until: 'rest', modifiers: [{ groups: ['combat'], skills: ['athletics', 'stealth'], value: -10 }] },
    bleeding: { label: 'Bleeding', turns: 3, tick: { health: -2 } },
    poisoned: { label: 'Poisoned', turns: 4, tick: { health: -1 }, modifiers: [{ all: true, value: -5 }] },
    frightened: { label: 'Frightened', turns: 2, modifiers: [{ groups: ['social'], skills: ['lore'], value: -10 }] },
    exhausted: { label: 'Exhausted', until: 'supplies', modifiers: [{ all: true, value: -5 }] },
    marked: { label: 'Marked', until: 'act' },
    cornered: { label: 'Cornered', nextCheck: true, modifiers: [{ all: true, value: -10 }] },
    advantage: { label: 'Advantage', nextCheck: true, modifiers: [{ all: true, value: 10 }] },
    inspired: { label: 'Inspired', nextCheck: true, modifiers: [{ all: true, value: 10 }] },
    hidden: { label: 'Hidden', nextCheck: true, modifiers: [{ skills: ['stealth', 'deceive'], value: 10 }] },
};

export const CONSUMABLES = {
    'heal-8': { effects: [{ type: 'health', value: 8 }] },
    'steady-3': { effects: [{ type: 'resolve', value: 3 }] },
    'supplies-2': { effects: [{ type: 'supplies', value: 2 }] },
    'boost-15': { modifier: 15 },
    'cure:bleeding': { effects: [{ type: 'status.remove', id: 'bleeding' }] },
    'cure:poisoned': { effects: [{ type: 'status.remove', id: 'poisoned' }] },
    'cure:frightened': { effects: [{ type: 'status.remove', id: 'frightened' }] },
};

export const TIERS = {
    housecat: {
        label: 'Housecat',
        targetMod: 18,
        critFailFrom: 100,
        critSuccessTo: 3,
        harmMultiplier: 0.75,
        secondWinds: 2,
        rerollsPerTurn: 1,
        rerollsPerCampaign: null,
        startDoom: 0,
        critFailExtraDoom: 0,
        calamity: { minorOnly: true, cards: 1 },
        startSupplies: 6,
        restHealthPerSupply: 10,
        assistTokens: 3,
        overtimeDoomEvery: 2,
    },
    'alley-cat': {
        label: 'Alley Cat',
        targetMod: 2,
        critFailFrom: 100,
        critSuccessTo: 1,
        harmMultiplier: 1,
        secondWinds: 1,
        rerollsPerTurn: 1,
        rerollsPerCampaign: null,
        startDoom: 0,
        critFailExtraDoom: 1,
        calamity: { minorOnly: false, cards: 1 },
        startSupplies: 5,
        restHealthPerSupply: 8,
        assistTokens: 2,
        overtimeDoomEvery: 2,
    },
    feral: {
        label: 'Feral',
        targetMod: -2,
        critFailFrom: 98,
        critSuccessTo: 1,
        harmMultiplier: 1.1,
        secondWinds: 0,
        rerollsPerTurn: 1,
        rerollsPerCampaign: { short: 3, standard: 6, long: 10, epic: 15 },
        startDoom: 1,
        critFailExtraDoom: 1,
        calamity: { minorOnly: false, cards: 1 },
        startSupplies: 5,
        restHealthPerSupply: 6,
        assistTokens: 1,
        overtimeDoomEvery: 2,
    },
    ironcat: {
        label: 'Ironcat',
        targetMod: -6,
        critFailFrom: 96,
        critSuccessTo: 1,
        harmMultiplier: 1.15,
        secondWinds: 0,
        rerollsPerTurn: 0,
        rerollsPerCampaign: 0,
        startDoom: 2,
        critFailExtraDoom: 1,
        calamity: { minorOnly: false, cards: 1 },
        startSupplies: 4,
        restHealthPerSupply: 6,
        assistTokens: 0,
        overtimeDoomEvery: 2,
    },
};

export const TIER_ORDER = ['housecat', 'alley-cat', 'feral', 'ironcat'];

export const LENGTHS = {
    short: { label: 'Short', targetTurns: 12, turnCap: 16, actBudget: 4, objectiveSegments: 3, doomMax: 6 },
    standard: { label: 'Standard', targetTurns: 24, turnCap: 30, actBudget: 8, objectiveSegments: 5, doomMax: 8 },
    long: { label: 'Long', targetTurns: 40, turnCap: 48, actBudget: 13, objectiveSegments: 8, doomMax: 10 },
    epic: { label: 'Epic', targetTurns: 60, turnCap: 72, actBudget: 20, objectiveSegments: 12, doomMax: 12 },
};

export const LENGTH_ORDER = ['short', 'standard', 'long', 'epic'];

// Attribute order: strength, perception, endurance, presence, intelligence,
// agility, luck. Each array spends the same 14 points as the point-buy and
// each training spread spends the same 60 points.
export const ARCHETYPES = {
    bruiser: { label: 'Bruiser', attributes: [8, 4, 7, 4, 3, 5, 4], training: { melee: 20, intimidate: 15, athletics: 10, defence: 15 } },
    scout: { label: 'Scout', attributes: [4, 8, 5, 3, 4, 7, 4], training: { ranged: 20, stealth: 15, notice: 15, survival: 10 } },
    scholar: { label: 'Scholar', attributes: [3, 6, 4, 5, 8, 4, 5], training: { lore: 25, notice: 15, persuade: 10, tinker: 10 } },
    face: { label: 'Face', attributes: [3, 5, 4, 8, 6, 4, 5], training: { persuade: 25, deceive: 20, notice: 15 } },
    tinkerer: { label: 'Tinkerer', attributes: [4, 6, 5, 3, 8, 5, 4], training: { tinker: 25, lore: 15, ranged: 10, notice: 10 } },
    survivor: { label: 'Survivor', attributes: [5, 6, 8, 3, 4, 5, 4], training: { survival: 25, defence: 15, athletics: 10, notice: 10 } },
    trickster: { label: 'Trickster', attributes: [3, 5, 4, 6, 5, 7, 5], training: { deceive: 20, stealth: 20, athletics: 10, persuade: 10 } },
    guardian: { label: 'Guardian', attributes: [6, 5, 7, 6, 3, 4, 4], training: { defence: 25, melee: 15, persuade: 10, notice: 10 } },
};

export const ADVANCES = {
    'train-most': { label: 'Sharpen what you leaned on', detail: '+8 training in the skill you used most this act' },
    'train-two': { label: 'Learn something new', detail: '+5 training in two skills you did not use this act' },
    hardy: { label: 'Toughen up', detail: '+4 maximum Health and heal 8' },
};

export const ADVANCE_AMOUNTS = { trainMost: 8, trainTwo: 5, hardyMaxHealth: 4, hardyHeal: 8 };

export const REST = { maxSupplies: 2, resolvePerSupply: 2 };

// One plain line per skill, used when a location runs out of affordances.
export const GENERIC_SKILL_LINES = {
    melee: { band: 'standard', risk: 'medium', stakes: ['harm'], reward: ['position'], text: 'Meet the trouble head on, fists first' },
    ranged: { band: 'standard', risk: 'medium', stakes: ['resource'], reward: ['position'], text: 'Keep your distance and take careful aim' },
    defence: { band: 'easy', risk: 'medium', stakes: ['harm'], reward: ['position'], text: 'Dig in and weather whatever comes next' },
    athletics: { band: 'standard', risk: 'medium', stakes: ['harm'], reward: ['progress'], text: 'Climb, vault and scramble towards the goal' },
    stealth: { band: 'standard', risk: 'medium', stakes: ['exposure'], reward: ['position'], text: 'Slip through the shadows without a sound' },
    survival: { band: 'easy', risk: 'low', stakes: ['resource'], reward: ['recover'], text: 'Find shelter and patch yourself up a little' },
    tinker: { band: 'standard', risk: 'medium', stakes: ['time'], reward: ['loot'], text: 'Pick apart whatever mechanism is nearest' },
    lore: { band: 'standard', risk: 'low', stakes: ['nerve'], reward: ['info'], text: 'Recall what the old stories say about this place' },
    notice: { band: 'easy', risk: 'low', stakes: ['time'], reward: ['info'], text: 'Stop and study the room before moving' },
    persuade: { band: 'standard', risk: 'low', stakes: ['relationship'], reward: ['ally'], text: 'Talk someone round with honest words' },
    deceive: { band: 'standard', risk: 'medium', stakes: ['exposure'], reward: ['position'], text: 'Spin a convenient story and hope it holds' },
    intimidate: { band: 'standard', risk: 'medium', stakes: ['relationship'], reward: ['position'], text: 'Make it very clear you are not leaving' },
};

export const EFFECT_TYPES = [
    'health',
    'resolve',
    'supplies',
    'doom',
    'objective',
    'status.add',
    'status.remove',
    'item.add',
    'item.use',
    'item.damage',
    'item.lose',
    'npc.disposition',
    'npc.kill',
    'fact.reveal',
    'flag.set',
    'scene.move',
    'scar.add',
    'secondWind.spend',
    'momentum',
    'mark',
];

export const ENDING_CLASSES = ['triumph', 'victory', 'pyrrhic', 'defeat', 'broken', 'death', 'forfeit'];

export const RULES_TABLES = deepFreeze({
    ATTRIBUTES,
    SKILL_GROUPS,
    SKILLS,
    BANDS,
    BAND_ORDER,
    RISKS,
    HARM,
    NERVE,
    STAKES,
    REWARDS,
    CHOICE_KINDS,
    REWARD_AMOUNTS,
    DISPOSITIONS,
    DISPOSITION_MIN,
    DISPOSITION_MAX,
    STATUSES,
    CONSUMABLES,
    TIERS,
    TIER_ORDER,
    LENGTHS,
    LENGTH_ORDER,
    ARCHETYPES,
    ADVANCES,
    ADVANCE_AMOUNTS,
    REST,
    GENERIC_SKILL_LINES,
    EFFECT_TYPES,
    ENDING_CLASSES,
});

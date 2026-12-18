import { deepFreeze } from '../canonical.js';

// Adventure tables for bk-adventure/1: items used any time, Edge and Setback,
// puzzles, hints and conversations. Kept apart from the exploration and
// battle tables, so turning adventure rules on never changes either rules
// hash. Every effect here is one of the existing effect types in v1.js.

export const ADVENTURE_RULES_VERSION = 'bk-adventure/1';

export const POCKETS_MAX = 12;
export const SCENE_OBJECTS_MAX = 4;

// Quick item uses per exploration turn or Battle round, and the wrong
// Combine, Show or Give tries allowed per turn before fiddling wastes time.
export const QUICK_USES = { housecat: 2, 'alley-cat': 1, feral: 1, ironcat: 1 };
export const WRONG_TRIES_PER_TURN = 3;

export const ITEM_VERBS = ['use', 'combine', 'show', 'give', 'use-on'];

export const ITEM_KINDS = ['remedy', 'primer', 'luck', 'ward', 'insight', 'gift', 'shortcut', 'tool', 'key'];

// Primers add to the next checks; Edge and Setback roll twice and keep the
// lower (Edge) or the higher (Setback) of the two; low is good.
export const EDGE_KEEP = { edge: 'lower', setback: 'higher' };

export const ADVENTURE_CONSUMABLES = {
    'focus-10:combat': { kind: 'primer', primer: { value: 10, checks: 2, group: 'combat' } },
    'focus-10:utility': { kind: 'primer', primer: { value: 10, checks: 2, group: 'utility' } },
    'focus-10:social': { kind: 'primer', primer: { value: 10, checks: 2, group: 'social' } },
    'luck-die': { kind: 'luck', edge: 'edge' },
    'ward-1': { kind: 'ward', ward: 1 },
    'insight-1': { kind: 'insight', effects: [{ type: 'fact.reveal' }] },
    gift: { kind: 'gift', disposition: 1 },
    'shortcut-1': { kind: 'shortcut', effects: [{ type: 'objective', value: 1 }] },
};

// The v1 consumables, sorted into adventure kinds. boost-15 is a primer for
// one check when it is used outside a card.
export const V1_CONSUMABLE_KINDS = {
    'heal-8': 'remedy',
    'steady-3': 'remedy',
    'supplies-2': 'remedy',
    'boost-15': 'primer',
    'cure:bleeding': 'remedy',
    'cure:poisoned': 'remedy',
    'cure:frightened': 'remedy',
};
export const BOOST_PRIMER = { value: 15, checks: 1 };

export const GIFTS_PER_PERSON_PER_ACT = 1;
export const SHORTCUTS_PER_ACT = 1;
export const WARDS_HELD_MAX = 1;

// Items the adventure loot adds for campaigns that play by these rules.
export const ADVENTURE_LOOT = [
    { name: 'Lucky bone die', tags: ['consumable', 'luck'], uses: 1, consumable: 'luck-die' },
    { name: 'Strong coffee', tags: ['consumable', 'primer'], uses: 1, consumable: 'focus-10:utility' },
    { name: 'Rehearsed speech', tags: ['consumable', 'primer'], uses: 1, consumable: 'focus-10:social' },
    { name: 'Whetstone', tags: ['consumable', 'primer'], uses: 1, consumable: 'focus-10:combat' },
    { name: 'Charm against delay', tags: ['consumable', 'ward'], uses: 1, consumable: 'ward-1' },
    { name: 'Folded map scrap', tags: ['consumable', 'insight'], uses: 1, consumable: 'insight-1' },
    { name: 'Tin of good biscuits', tags: ['consumable', 'gift'], uses: 1, consumable: 'gift' },
];
// A loot draw rolls once more; this or under swaps in an adventure item.
export const ADVENTURE_LOOT_CHANCE = 30;

// Stock recipes by tag: two carried items with these tags make the third.
export const STOCK_RECIPES = [
    { a: 'cloth', b: 'oil', makes: { name: 'Makeshift torch', tags: ['tool', 'light'], bonus: { skill: 'notice', value: 5 } } },
    { a: 'rope', b: 'hook', makes: { name: 'Grappling line', tags: ['tool', 'climb'], bonus: { skill: 'athletics', value: 5 } } },
    { a: 'wire', b: 'tool', makes: { name: 'Bent pick', tags: ['tool', 'lock'], bonus: { skill: 'tinker', value: 5 } } },
    { a: 'herb', b: 'water', makes: { name: 'Herbal draught', tags: ['consumable'], uses: 1, consumable: 'heal-8' } },
    { a: 'salt', b: 'herb', makes: { name: 'Bitter poultice', tags: ['consumable'], uses: 1, consumable: 'cure:poisoned' } },
    { a: 'paper', b: 'ink', makes: { name: 'Forged pass', tags: ['tool', 'forgery'], bonus: { skill: 'deceive', value: 5 } } },
];

// Dry refusals in the GM's voice for a try that matches nothing.
export const REFUSALS = [
    'Nothing happens, except that you feel slightly silly.',
    'That does not fit, however hard you push.',
    'You try it. The world declines to cooperate.',
    'A fine idea, somewhere else. Not here.',
    'You fiddle with it for a while. Nothing comes of it.',
    'Nobody here is impressed by that.',
];
export const FIDDLING_LINE = 'Fiddling wastes time';

// Puzzles: the closed list of shapes, steps per puzzle, how many are built
// with the world per length, and the Objective a lead gives on each tier. An
// arrival step only finds things, so it gives none: a hero who leaves the
// leads alone plays the game the core tables set. paidSolves (null for no
// limit) is how many solved leads move the Objective at all; later solves
// give their own rewards only.
export const PUZZLE_PATTERNS = [
    'fetch-and-show',
    'trade-chain',
    'learn-and-tell',
    'combine-and-use',
    'distract-and-take',
    'password',
    'proof-of-deed',
    'three-part-key',
];
export const PUZZLE_STEPS = { min: 2, max: 5 };
export const PUZZLES_PER_LENGTH = { short: 1, standard: 2, long: 3, epic: 4 };
export const PUZZLES_ADDED_PER_ACT = 1;
export const PUZZLE_REWARDS = {
    housecat: { arrive: 0, step: 1, solve: 2, paidSolves: null },
    'alley-cat': { arrive: 0, step: 1, solve: 2, paidSolves: null },
    feral: { arrive: 0, step: 0, solve: 1, paidSolves: 1 },
    ironcat: { arrive: 0, step: 0, solve: 1, paidSolves: 1 },
};
export const TRIGGER_TYPES = ['line', 'show', 'give', 'use-on', 'combine', 'arrive'];

// Hint prices per tier for the Nudge, the Pointer and the Answer. null means
// the hint is not offered; an empty list means it is free.
export const HINT_LEVELS = ['nudge', 'pointer', 'answer'];
export const HINT_PRICES = {
    housecat: [[], [], []],
    'alley-cat': [[], [{ type: 'resolve', value: -1 }], [{ type: 'resolve', value: -2 }]],
    feral: [[{ type: 'resolve', value: -1 }], [{ type: 'resolve', value: -2 }], [{ type: 'doom', value: 1 }]],
    ironcat: [[{ type: 'resolve', value: -2 }], null, null],
};
export const AUTO_NUDGE_AFTER = { housecat: 4, 'alley-cat': 4, feral: null, ironcat: null };

// Conversations: patience is 3 plus the person's disposition, kept to 2..5.
export const TALK_KINDS = ['ask', 'tell', 'banter', 'leave'];
export const PATIENCE = { base: 3, min: 2, max: 5 };
export const TALK_COSTS = { ask: 1, tell: 1, banter: 0, leave: 0, 'show-right': 0, 'show-wrong': 1 };
export const TOPICS_OFFERED_MAX = 4;

export const ADVENTURE_TABLES = deepFreeze({
    ADVENTURE_RULES_VERSION,
    POCKETS_MAX,
    SCENE_OBJECTS_MAX,
    QUICK_USES,
    WRONG_TRIES_PER_TURN,
    ITEM_VERBS,
    ITEM_KINDS,
    EDGE_KEEP,
    ADVENTURE_CONSUMABLES,
    V1_CONSUMABLE_KINDS,
    BOOST_PRIMER,
    GIFTS_PER_PERSON_PER_ACT,
    SHORTCUTS_PER_ACT,
    WARDS_HELD_MAX,
    ADVENTURE_LOOT,
    ADVENTURE_LOOT_CHANCE,
    STOCK_RECIPES,
    REFUSALS,
    FIDDLING_LINE,
    PUZZLE_PATTERNS,
    PUZZLE_STEPS,
    PUZZLES_PER_LENGTH,
    PUZZLES_ADDED_PER_ACT,
    PUZZLE_REWARDS,
    TRIGGER_TYPES,
    HINT_LEVELS,
    HINT_PRICES,
    AUTO_NUDGE_AFTER,
    TALK_KINDS,
    PATIENCE,
    TALK_COSTS,
    TOPICS_OFFERED_MAX,
});

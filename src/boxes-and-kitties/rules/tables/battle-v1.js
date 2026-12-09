import { deepFreeze } from '../canonical.js';

// Battle tables for bk-battle/1. Kept apart from the exploration tables so a
// battle number can be tuned without changing the exploration rules hash; the
// structure is fixed, the numbers are starting values for the battle sim.

export const BATTLE_RULES_VERSION = 'bk-battle/1';

export const MAX_ROUNDS = 10;
export const ESCALATION_STEP = 5;
export const MAX_ACTIVE_MEMBERS = 3;
export const MAX_RESERVE_MEMBERS = 3;
export const MAX_POWERS = 5;
export const MAX_COMBO_CARDS = 2;
export const MAX_SITUATIONAL_CARDS = 2;
export const MAX_INJURIES = 3;
export const LOYALTY_MAX = 10;
export const MORALE_MAX = 10;
export const BATTLE_SAY_MAX_CHARS = 280;

export const BATTLE_OUTCOMES = ['victory', 'yielded', 'escaped', 'captured', 'broken-off', 'defeat'];

export const FRAMES = {
    fight: {
        pool: 'health',
        guardLabel: 'Guard',
        verbs: { strike: 'Strike', defend: 'Brace', reposition: 'Reposition', retreat: 'Attempt retreat' },
        loss: 'death',
    },
    showdown: {
        pool: 'resolve',
        guardLabel: 'Poise',
        verbs: { strike: 'Press', defend: 'Deflect', reposition: 'Change tack', retreat: 'Walk away' },
        loss: 'broken',
    },
    chase: {
        pool: 'stamina',
        guardLabel: 'Footing',
        verbs: { strike: 'Sprint', defend: 'Shake off', reposition: 'Shortcut', retreat: 'Break away' },
        loss: 'cost',
    },
};

export const FRAME_ORDER = ['fight', 'showdown', 'chase'];

export const POSITIONS = ['close', 'mid', 'far'];

export const BATTLE_TIERS = {
    housecat: {
        enemyHp: 0.8,
        enemyAccuracy: -10,
        enemyHarm: 0.75,
        critFailFrom: 100,
        escalationFrom: 7,
        retreatMod: 20,
        captureOffered: true,
        threatMod: -1,
        collateral: false,
        intentDetail: ['kind', 'band', 'target', 'harm'],
        deadlyIntents: 'boss',
        memberAtZero: 'injure',
        desertLoyalty: -1,
        powers: { count: 3, points: 8, heavyMax: 1 },
    },
    'alley-cat': {
        enemyHp: 1,
        enemyAccuracy: 0,
        enemyHarm: 1,
        critFailFrom: 100,
        escalationFrom: 7,
        retreatMod: 10,
        captureOffered: true,
        threatMod: 0,
        collateral: false,
        intentDetail: ['kind', 'band', 'target'],
        deadlyIntents: 'elite',
        memberAtZero: 'downed',
        desertLoyalty: 0,
        powers: { count: 3, points: 7, heavyMax: 1 },
    },
    feral: {
        enemyHp: 1.15,
        enemyAccuracy: 5,
        enemyHarm: 1.25,
        critFailFrom: 98,
        escalationFrom: 7,
        retreatMod: 0,
        captureOffered: true,
        threatMod: 1,
        collateral: true,
        intentDetail: ['kind', 'band', 'single-target'],
        deadlyIntents: 'once',
        memberAtZero: 'stabilise-2',
        desertLoyalty: 2,
        powers: { count: 3, points: 6, heavyMax: 1 },
    },
    ironcat: {
        enemyHp: 1.3,
        enemyAccuracy: 10,
        enemyHarm: 1.5,
        critFailFrom: 96,
        escalationFrom: 6,
        retreatMod: -10,
        captureOffered: false,
        threatMod: 2,
        collateral: true,
        intentDetail: ['kind', 'band'],
        deadlyIntents: 'any',
        memberAtZero: 'stabilise-1',
        desertLoyalty: 3,
        powers: { count: 2, points: 5, heavyMax: 0 },
    },
};

export const MEMBER_POWER_BUDGET = { count: 2, points: 4, heavyMax: 1 };

// Harm dealt by the party, by band.
export const PARTY_HARM = { light: 4, solid: 7, heavy: 11, devastating: 16 };
export const PARTY_BAND_ORDER = ['light', 'solid', 'heavy', 'devastating'];

// Harm dealt by enemies, by intent band and the enemy roll's outcome.
export const ENEMY_HARM = {
    light: { criticalSuccess: 5, success: 2, partial: 1, failure: 0, criticalFailure: 0, fumble: ['exposed'] },
    solid: { criticalSuccess: 11, success: 5, partial: 3, failure: 0, criticalFailure: 0, fumble: ['exposed'] },
    heavy: { criticalSuccess: 18, success: 9, partial: 5, failure: 0, criticalFailure: 0, fumble: ['exposed', 'staggered'] },
    deadly: { criticalSuccess: 28, success: 14, partial: 7, failure: 0, criticalFailure: 0, fumble: ['exposed', 'staggered'] },
};

export const ENEMY_CRIT_SUCCESS_TO = 3;
export const ENEMY_CRIT_FAIL_FROM = 96;

// The check band a party member rolls against, by the foe's defence class.
export const DEFENCE_BANDS = { minion: 'easy', standard: 'standard', elite: 'hard', boss: 'severe' };

export const BATTLE_STATUSES = {
    exposed: { rounds: 2, label: 'Exposed' },
    staggered: { rounds: 1, label: 'Staggered' },
    marked: { rounds: 2, label: 'Marked', against: 10 },
    pinned: { rounds: 2, label: 'Pinned' },
    shielded: { rounds: 3, label: 'Shielded', absorb: 8 },
    weakened: { rounds: 2, label: 'Weakened', modifier: -10 },
    burning: { rounds: 3, label: 'Burning', tick: 2 },
    bleeding: { rounds: 3, label: 'Bleeding', tick: 2 },
    poisoned: { rounds: 3, label: 'Poisoned', tick: 2 },
    frightened: { rounds: 2, label: 'Frightened', modifier: -10, morale: -1 },
    inspired: { rounds: 2, label: 'Inspired', modifier: 10 },
    hidden: { rounds: 2, label: 'Hidden', against: -10 },
    cornered: { rounds: 3, label: 'Cornered' },
    advantage: { rounds: 1, label: 'Advantage', modifier: 10 },
    braced: { rounds: 1, label: 'Braced' },
    'lost-tempo': { rounds: 1, label: 'Lost tempo', against: 10 },
};

export const BATTLE_STATUS_IDS = Object.keys(BATTLE_STATUSES);

export const FUMBLES = ['recoil', 'exposed-guard', 'jam', 'lost-tempo', 'collateral'];

export const ENEMY_TEMPLATES = {
    minion: {
        hp: 6, guard: 0, accuracy: 45, speed: 10, defence: 'minion', morale: 3, threat: 1, position: 'close',
        pattern: [
            { kind: 'attack', band: 'light', weight: 4, target: 'front' },
            { kind: 'attack', band: 'solid', weight: 1, target: 'weakest' },
        ],
    },
    skirmisher: {
        hp: 14, guard: 4, accuracy: 55, speed: 16, defence: 'standard', morale: 4, threat: 2, position: 'mid',
        pattern: [
            { kind: 'attack', band: 'solid', weight: 3, target: 'weakest' },
            { kind: 'debuff', band: 'light', status: 'marked', weight: 1, target: 'caster' },
        ],
    },
    caster: {
        hp: 12, guard: 2, accuracy: 60, speed: 12, defence: 'standard', morale: 4, threat: 2, position: 'far',
        pattern: [
            { kind: 'attack', band: 'solid', weight: 2, target: 'random' },
            { kind: 'debuff', band: 'light', status: 'weakened', weight: 2, target: 'front' },
            { kind: 'area', band: 'light', weight: 1, target: 'all' },
        ],
    },
    brute: {
        hp: 22, guard: 8, accuracy: 50, speed: 8, defence: 'standard', morale: 5, threat: 3, position: 'close',
        pattern: [
            { kind: 'attack', band: 'solid', weight: 2, target: 'front' },
            { kind: 'heavy', band: 'heavy', weight: 2, target: 'front', windup: 1 },
            { kind: 'guard', band: 'light', weight: 1, target: 'self', when: 'afterHeavy' },
        ],
    },
    elite: {
        hp: 26, guard: 6, accuracy: 60, speed: 13, defence: 'elite', morale: 6, threat: 5, position: 'close',
        pattern: [
            { kind: 'attack', band: 'solid', weight: 3, target: 'front' },
            { kind: 'heavy', band: 'heavy', weight: 2, target: 'marked', windup: 1 },
            { kind: 'debuff', band: 'light', status: 'exposed', weight: 1, target: 'weakest' },
            { kind: 'buff', band: 'light', status: 'inspired', weight: 1, target: 'self', when: 'whenBelowHalf' },
        ],
    },
    boss: {
        hp: 60, guard: 16, accuracy: 65, speed: 12, defence: 'boss', morale: 8, threat: 8, position: 'close',
        pattern: [
            { kind: 'attack', band: 'solid', weight: 2, target: 'front' },
            { kind: 'heavy', band: 'heavy', weight: 2, target: 'marked', windup: 1 },
            { kind: 'area', band: 'solid', weight: 2, target: 'all' },
            { kind: 'summon', band: 'light', weight: 1, target: 'self' },
            { kind: 'special', band: 'solid', status: 'frightened', weight: 1, target: 'weakest' },
        ],
    },
};

export const ENEMY_TEMPLATE_ORDER = ['minion', 'skirmisher', 'caster', 'brute', 'elite', 'boss'];

// Enemy Health grows with the act.
export const ACT_HP_FACTOR = { 1: 1, 2: 1.25, 3: 1.5 };

export const THREAT_BUDGET = { base: 4, perAct: 2, perMember: 2 };

export const INTENT_KINDS = ['attack', 'heavy', 'area', 'guard', 'buff', 'debuff', 'summon', 'special', 'flee', 'yield'];

export const ROLES = {
    vanguard: { hp: 22, guard: 8, resource: 4, speed: 14, rating: 50, skill: 'melee', position: 'close' },
    striker: { hp: 16, guard: 4, resource: 5, speed: 22, rating: 60, skill: 'melee', position: 'close' },
    support: { hp: 14, guard: 4, resource: 6, speed: 16, rating: 55, skill: 'ranged', position: 'mid' },
    controller: { hp: 14, guard: 5, resource: 6, speed: 18, rating: 55, skill: 'ranged', position: 'mid' },
};

export const ROLE_ORDER = ['vanguard', 'striker', 'support', 'controller'];

export const STANCES = ['balanced', 'aggressive', 'protective', 'supportive'];

// AI move weights (balanced stance) and the stance adjustments.
export const AI_WEIGHTS = {
    harmPerPoint: 1,
    finish: 8,
    overkillPerPoint: -0.5,
    interruptWindup: 7,
    protectBelow35: 7,
    healBelow50: 6,
    setupCombo: 5,
    revealWeakness: 3,
    emptyResource: -3,
    lowLoyaltyIntercept: -6,
    keepTop: 3,
};

export const STANCE_WEIGHTS = {
    balanced: { harm: 1, guard: 1, protect: 0, support: 0, harmTaken: 0 },
    aggressive: { harm: 1.3, guard: 0, protect: -3, support: -2, harmTaken: 0.1 },
    protective: { harm: 0.9, guard: 1.3, protect: 5, support: 1, harmTaken: 0 },
    supportive: { harm: 0.7, guard: 1, protect: 2, support: 4, harmTaken: 0 },
};

export const SETUPS = {
    pinned: { combo: 'close', bonus: 15, bandUp: 1 },
    exposed: { combo: 'any', bonus: 15, ignoreGuard: true },
    marked: { combo: 'ranged', bonus: 15 },
    staggered: { combo: 'heavy', bonus: 15, bandUp: 1, cancelWindup: true },
};

export const COORDINATE_BONUS = 15;
export const COORDINATE_LOYAL_BONUS = 20;
export const COMBO_BONUS = 15;
export const WRONG_POSITION = -15;
export const DEFEND_GUARD = 6;
export const DEFEND_GUARD_CRIT = 10;

export const BATTLE_EFFECT_TYPES = [
    'power.add',
    'power.upgrade',
    'power.lock',
    'guard',
    'resource',
    'position',
    'ally.join',
    'ally.injure',
    'ally.kill',
    'ally.desert',
];

export const POWER_KINDS = ['attack', 'guard', 'heal', 'control', 'support', 'mobility', 'utility'];
export const POWER_BANDS = ['light', 'solid', 'heavy'];
export const POWER_TARGETS = ['single', 'area', 'self', 'ally'];
export const POWER_RANGES = ['close', 'mid', 'far', 'any'];
export const POWER_DRAWBACKS = ['recoil', 'drain', 'exposed', 'overheat', 'backlash', 'attention', 'misfire'];
export const POWER_RIDER_STATUSES = ['exposed', 'staggered', 'marked', 'pinned', 'shielded', 'weakened', 'burning', 'bleeding', 'poisoned', 'frightened', 'inspired', 'hidden'];
export const POWER_POINTS = { light: 1, solid: 2, heavy: 3, area: 1, rider: 1, anyRange: 1, longCooldown: -1, dearCost: -1 };
export const POWER_MIN_COST = { light: 1, solid: 2, heavy: 3 };
export const POWER_TEXT = { name: 32, description: 160 };

export const BATTLE_TABLES = deepFreeze({
    BATTLE_RULES_VERSION,
    MAX_ROUNDS,
    ESCALATION_STEP,
    BATTLE_OUTCOMES,
    FRAMES,
    BATTLE_TIERS,
    MEMBER_POWER_BUDGET,
    PARTY_HARM,
    ENEMY_HARM,
    DEFENCE_BANDS,
    BATTLE_STATUSES,
    FUMBLES,
    ENEMY_TEMPLATES,
    ACT_HP_FACTOR,
    THREAT_BUDGET,
    ROLES,
    STANCES,
    AI_WEIGHTS,
    STANCE_WEIGHTS,
    SETUPS,
    BATTLE_EFFECT_TYPES,
    POWER_KINDS,
    POWER_BANDS,
    POWER_TARGETS,
    POWER_RANGES,
    POWER_DRAWBACKS,
    POWER_RIDER_STATUSES,
    POWER_POINTS,
    POWER_MIN_COST,
});

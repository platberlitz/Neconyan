// Boxes & Kitties rules constants. Everything here is fixed by code; no
// tier table, scenario or request can raise these limits.

export const RULES_VERSION = 'bk-rules/1';

// INV-02: at most one reroll of the offered choice set per turn, on any tier.
export const MAX_REROLLS_PER_TURN = 1;

// INV-19: spoken dialogue is speech only, capped in characters.
export const SPEECH_MAX_CHARS = 280;

export const ROLL_DOMAIN = 'bk-roll/1';
export const CHAIN_DOMAIN = 'bk-chain/1';

// Largest multiple of 100 that fits in an unsigned 32-bit integer. Values at
// or above it are skipped so every roll from 1 to 100 is exactly as likely.
export const ROLL_LIMIT = 4294967200;

export const TARGET_MIN = 5;
export const TARGET_MAX = 95;
export const SITUATIONAL_MIN = -20;
export const SITUATIONAL_MAX = 20;
export const RATING_CAP = 80;
export const TRAINING_CAP = 40;

export const ATTRIBUTE_MIN = 1;
export const ATTRIBUTE_MAX = 10;
export const POINT_BUY_ATTRIBUTE_START = 3;
export const POINT_BUY_ATTRIBUTE_POINTS = 14;
export const POINT_BUY_ATTRIBUTE_CAP = 8;
export const POINT_BUY_TRAINING_POINTS = 60;
export const POINT_BUY_TRAINING_CAP = 25;

export const NAME_MAX_CHARS = 40;
export const LOOK_MAX_CHARS = 300;

export const MAX_STATUSES = 6;
export const INVENTORY_SLOTS = 8;
export const SUPPLIES_MAX = 10;
export const SCAR_MAX_HEALTH_COST = 4;
export const SCAR_SKILL_PENALTY = 5;

export const CHOICE_TEXT_MIN = 12;
export const CHOICE_TEXT_MAX = 140;
export const CHOICE_SET_MIN = 3;
export const CHOICE_SET_MAX = 5;
export const WORLD_FLAGS_MAX = 24;
export const RECENT_TURNS_KEPT = 30;

export const MAX_ACTIVE_CAMPAIGNS = 3;
export const MAX_DRAFTS = 5;
export const ACT_COUNT = 3;
export const JOB_ATTEMPTS = 3;

// The tracker views a player may keep or drop at setup (plan 5.8). They change what is drawn, never the rules.
export const TRACKER_VIEWS = Object.freeze(['map', 'cast', 'clues', 'journal', 'clock']);

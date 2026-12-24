// Boxes & Kitties rules constants. Everything here is fixed by code; no
// tier table, scenario or request can raise these limits.

export const RULES_VERSION = 'bk-rules/1';

// INV-02: at most one reroll of the offered choice set per turn, on any tier.
export const MAX_REROLLS_PER_TURN = 1;

// INV-19: spoken dialogue is speech only, capped in characters.
export const SPEECH_MAX_CHARS = 280;

// Free-action text cap on POST /choose (was 400). The composer shows the count
// and refuses a longer move in words instead of cutting it.
export const FREE_ACTION_MAX_CHARS = 2000;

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

// Campaigns open in the Hall at once (was 3). Loading or resuming beyond this asks which one waits.
export const MAX_ACTIVE_CAMPAIGNS = 12;
export const ACT_COUNT = 3;
export const JOB_ATTEMPTS = 3;

// The tracker views a player may keep or drop at setup (plan 5.8). They change what is drawn, never the rules.
export const TRACKER_VIEWS = Object.freeze(['map', 'cast', 'clues', 'journal', 'clock']);

// Custom narrator notes cap: tone and pacing guidance only, always lower priority than hard rules.
export const CUSTOM_PROMPT_MAX_CHARS = 1200;

// Global Quick Image Gen custom instructions cap (matches per-generation styleNote cap).
export const ART_INSTRUCTIONS_MAX_CHARS = 240;

// Account-wide Workshop global extra art cues cap (sprites only, separate from per-character cues and artInstructions).
export const WORKSHOP_GLOBAL_ART_CUES_MAX_CHARS = 400;

// Read-only summary of immutable hard rules enforced by the server.
export const HARD_RULES_SUMMARY = Object.freeze([
    Object.freeze({
        id: 'fair-free-actions',
        title: 'Fair free actions under server dice',
        detail: 'You may pick an offered choice or act freely in your own words. The server adjudicates every free action and rolls every outcome; impossible or rule-breaking stunts trigger an in-character GM call-out with real consequences.',
    }),
    Object.freeze({
        id: 'reroll-cap',
        title: 'Tier-scaled reroll cap',
        detail: 'Each turn allows at most one reroll, within the campaign pool set by the chosen difficulty tier. No prompt can grant extra rerolls.',
    }),
    Object.freeze({
        id: 'permanent-fumbles',
        title: 'Permanent critical failures',
        kamigeTitle: 'Rolls keep their result',
        detail: 'Critical failures and their scars are recorded on the server and cannot be undone, erased or rerolled.',
        kamige: 'A roll keeps its result, even after you load a save. Loading only lets you make a different choice.',
    }),
    Object.freeze({
        id: 'permadeath-and-archive',
        title: 'Permadeath and broken archive lock',
        kamigeTitle: 'When your story ends',
        detail: 'When a character falls (or fails a Cosy Mystery), the campaign seals permanently into the chronicle archive with no revival.',
        kamige: 'When your story ends, that telling is closed. You can still load a save from before it.',
    }),
    Object.freeze({
        id: 'speech-never-overrides-dice',
        title: 'Spoken dialogue never changes dice or effects',
        detail: 'Player dialogue is speech only; it never alters dice odds, roll outcomes, damage, inventory or world state.',
    }),
]);

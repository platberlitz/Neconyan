import { FRAME_ORDER, FRAMES } from './tables/battle-v1.js';

// Which battle frames a genre allows, and what each frame spends.

const GENRE_FRAMES = {
    'cosy-mystery': ['showdown', 'chase'],
    romance: ['showdown', 'chase'],
};

const GENRE_RESOURCE = {
    'cosy-mystery': { attribute: 'perception', label: 'Wits' },
    romance: { attribute: 'perception', label: 'Wits' },
};

const DEFAULT_RESOURCE = { attribute: 'presence', label: 'Nerve' };

export function framesFor(genreId) {
    return GENRE_FRAMES[genreId] ?? FRAME_ORDER;
}

// An encounter sealed as a fight becomes a showdown where the genre never
// lets anyone come to blows.
export function frameFor(frame, genreId) {
    const allowed = framesFor(genreId);
    if (allowed.includes(frame)) {
        return frame;
    }
    return allowed[0];
}

export function frameRules(frame) {
    const rules = FRAMES[frame];
    if (!rules) {
        throw new TypeError(`unknown battle frame ${frame}`);
    }
    return rules;
}

export function resourceFor(genreId) {
    return GENRE_RESOURCE[genreId] ?? DEFAULT_RESOURCE;
}

export function staminaMaxFor(sheet) {
    return 10 + Number(sheet.attributes?.endurance ?? 0);
}

// The player's pool for a frame: Health in a fight, Resolve in a showdown,
// Stamina (a battle-only pool) in a chase.
export function playerPool(sheet, frame) {
    const pool = frameRules(frame).pool;
    if (pool === 'health') {
        return { now: sheet.health.now, max: sheet.health.max };
    }
    if (pool === 'resolve') {
        return { now: sheet.resolve.now, max: sheet.resolve.max };
    }
    const max = staminaMaxFor(sheet);
    return { now: max, max };
}

export function verbFor(frame, verb) {
    return frameRules(frame).verbs[verb] ?? verb;
}

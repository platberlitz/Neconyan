import { POCKETS_MAX, QUICK_USES, WRONG_TRIES_PER_TURN } from './tables/adventure-v1.js';
import { SKILLS } from './tables/v1.js';

/**
 * Adventure rules state (bk-adventure/1). A campaign without the rules keeps
 * `state.adventure` null (or missing, in a cached state written before it
 * existed), and every reader here treats both the same.
 */
export function emptyAdventure({ version, hash }) {
    return {
        v: 1,
        version,
        hash,
        pockets: [],
        primed: [],
        quick: { turn: null, round: null, used: 0, wrong: 0 },
        leftBehind: [],
        acts: [],
        puzzles: {},
        talk: null,
        lastTalk: null,
        topics: {},
        counters: { item: 0, puzzle: 0, talk: 0 },
    };
}

export function adventureOn(state) {
    return Boolean(state?.adventure && typeof state.adventure === 'object');
}

export function isKeyItem(item) {
    return item?.kind === 'key' || (Array.isArray(item?.tags) && item.tags.includes('key'));
}

export function pocketsFull(state) {
    return (state?.adventure?.pockets?.length ?? 0) >= POCKETS_MAX;
}

const live = entry => entry && typeof entry === 'object' && Number.isInteger(entry.left) && entry.left > 0;

/** Primed bonuses that apply to a check with this skill, as target modifiers. */
export function primedModifiers(state, skill) {
    const group = SKILLS[skill]?.group ?? null;
    return (state?.adventure?.primed || [])
        .filter(entry => live(entry) && !entry.edge && !entry.ward && Number.isInteger(entry.value) && entry.value !== 0)
        .filter(entry => !entry.group || entry.group === group)
        .map(entry => ({ source: `primed:${entry.source}`, value: entry.value }));
}

/** Whether a live primed entry of this kind ('edge' or 'setback') is held. */
export function holdsEdge(state, kind) {
    return (state?.adventure?.primed || []).some(entry => live(entry) && entry.edge === kind);
}

/**
 * 'edge' or 'setback' when the next check rolls two dice, else null. An Edge
 * and a Setback held together cancel: the check rolls one die, and one of
 * each is spent by it.
 */
export function activeEdge(state) {
    const edge = holdsEdge(state, 'edge');
    const setback = holdsEdge(state, 'setback');
    if (edge && setback) return null;
    return edge ? 'edge' : setback ? 'setback' : null;
}

/** True when an Edge and a Setback are both held, so the next check cancels them. */
export function edgesCancel(state) {
    return holdsEdge(state, 'edge') && holdsEdge(state, 'setback');
}

/** The source of a held ward, if any. */
export function activeWard(state) {
    return (state?.adventure?.primed || []).find(entry => live(entry) && entry.ward)?.source ?? null;
}

/** Quick uses are counted per exploration turn, and per round in a Battle. */
export function quickKey(state) {
    const round = state?.mode === 'battle' && Number.isInteger(state?.battle?.round) ? state.battle.round : null;
    return { turn: state?.turn ?? null, round };
}

function sameKey(quick, key) {
    return quick?.turn === key.turn && (quick?.round ?? null) === key.round;
}

/** What is left of this turn's (or round's) quick uses and wrong tries. */
export function quickState(state, tierId) {
    const max = QUICK_USES[tierId] ?? 1;
    const quick = state?.adventure?.quick;
    const fresh = !sameKey(quick, quickKey(state));
    const used = fresh ? 0 : quick.used ?? 0;
    const wrong = !quick || quick.turn !== state?.turn ? 0 : quick.wrong ?? 0;
    return { max, used, left: Math.max(0, max - used), wrong, wrongLeft: Math.max(0, WRONG_TRIES_PER_TURN - wrong) };
}

/**
 * Moves the quick counters on to this turn or round. Wrong tries last the
 * whole turn, even across Battle rounds.
 */
export function touchQuick(state) {
    const adventure = state.adventure;
    const key = quickKey(state);
    const quick = (adventure.quick ??= { turn: null, round: null, used: 0, wrong: 0 });
    if (quick.turn !== key.turn) quick.wrong = 0;
    if (!sameKey(quick, key)) quick.used = 0;
    quick.turn = key.turn;
    quick.round = key.round;
    return quick;
}

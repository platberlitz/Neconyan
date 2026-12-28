import { kamigeLeaf } from './kamige-conditions.js';
import { OUTCOMES } from './outcome.js';
import { guestLine } from './script-guest.js';
import { SKILLS } from './tables/v1.js';
import { signatureFor } from './signature.js';

export const GENERIC_ENDINGS = Object.freeze({
    triumph: 'A Clean Victory',
    victory: 'The Job Is Done',
    pyrrhic: 'It Cost Too Much',
    defeat: 'The Dark Wins',
    broken: 'Nothing Left to Give',
    death: 'The Last Page',
    forfeit: 'Walked Away',
});

export const WIN_CLASSES = Object.freeze(['triumph', 'victory', 'pyrrhic']);

const HARM_WORDS = Object.freeze({
    physical: 'a hard blow',
    calamity: 'a calamity',
    critical: 'a terrible mistake',
    bleeding: 'blood loss',
    poisoned: 'poison',
    nerve: 'terror',
    resolve: 'despair',
    battle: 'the battle',
    'gentle-stakes': 'exhaustion',
    'forbidden-knowledge': 'what they learned',
});

function scarCount(state) {
    return Array.isArray(state?.sheet?.scars) ? state.sheet.scars.length : 0;
}

function statValue(state, stat) {
    switch (stat) {
        case 'doom': return state.clocks?.doom?.now ?? 0;
        case 'health': return state.sheet?.health?.now ?? 0;
        case 'resolve': return state.sheet?.resolve?.now ?? 0;
        case 'supplies': return state.sheet?.supplies ?? 0;
        case 'scars': return scarCount(state);
        case 'turn': return state.turn ?? 0;
        case 'act': return state.act ?? 0;
        default: return null;
    }
}

function compare(left, op, right) {
    if (!Number.isFinite(left) || !Number.isFinite(right)) {
        return false;
    }
    switch (op) {
        case '>=': return left >= right;
        case '<=': return left <= right;
        case '==': return left === right;
        default: return false;
    }
}

/**
 * Evaluates a sealed ending condition. Unknown shapes never match.
 */
export function evaluateCondition(condition, state) {
    if (!condition || typeof condition !== 'object') {
        return false;
    }
    if (Array.isArray(condition.all)) {
        return condition.all.every(part => evaluateCondition(part, state));
    }
    if (Array.isArray(condition.any)) {
        return condition.any.some(part => evaluateCondition(part, state));
    }
    if (condition.not) {
        return !evaluateCondition(condition.not, state);
    }
    if (typeof condition.flag === 'string') {
        return state.flags?.[condition.flag] === true;
    }
    if (state.kamige) {
        const asked = kamigeLeaf(condition, state, compare);
        if (asked !== undefined) return asked;
    }
    if (typeof condition.npc === 'string') {
        const npc = state.npcs?.[condition.npc];
        if (!npc) {
            return false;
        }
        if (condition.alive !== undefined) {
            return npc.alive === condition.alive;
        }
        return compare(npc.disposition, condition.op, condition.value);
    }
    if (typeof condition.stat === 'string') {
        return compare(statValue(state, condition.stat), condition.op, condition.value);
    }
    if (typeof condition.item === 'string') {
        return carries(state, condition.item);
    }
    if (typeof condition.fact === 'string') {
        return (state.revealedFacts || []).includes(condition.fact);
    }
    if (typeof condition.step === 'string') {
        return stepDone(state, condition.step);
    }
    if (typeof condition.puzzle === 'string') {
        const solved = state.adventure?.puzzles?.[condition.puzzle]?.status === 'solved';
        return solved === (condition.solved !== false);
    }
    return false;
}

function carries(state, key) {
    const held = item => item?.key === key;
    return (state.sheet?.inventory || []).some(held) || (state.adventure?.pockets || []).some(held);
}

// A step leaf is 'puzzleId:stepId', or a bare step id searched in every puzzle.
function stepDone(state, ref) {
    const puzzles = state.adventure?.puzzles || {};
    const cut = ref.indexOf(':');
    if (cut > 0) {
        return Boolean(puzzles[ref.slice(0, cut)]?.steps?.[ref.slice(cut + 1)]);
    }
    return Object.values(puzzles).some(puzzle => Boolean(puzzle?.steps?.[ref]));
}

/**
 * Picks the branching ending for a class: highest priority eligible, ties by lowest id,
 * falling back to the generic ending for that class.
 */
export function pickEnding(world, endingClass, state) {
    if (!GENERIC_ENDINGS[endingClass]) {
        throw new RangeError(`Unknown ending class: ${endingClass}`);
    }
    const eligible = (world?.sealed?.endings ?? [])
        .filter(ending => ending?.class === endingClass && (!ending.when || evaluateCondition(ending.when, state)))
        .sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0) || String(a.id).localeCompare(String(b.id)));
    const chosen = eligible[0];
    if (chosen) {
        return { class: endingClass, id: chosen.id, title: chosen.title };
    }
    return { class: endingClass, id: endingClass, title: GENERIC_ENDINGS[endingClass] };
}

/** The route an ending belongs to: a route condition that must hold for it, not buried any deeper. */
export function endingRoute(ending) {
    const when = ending.when ?? {};
    return [when, ...(Array.isArray(when.all) ? when.all : [])].find(part => typeof part?.route === 'string')?.route ?? null;
}

/** The ending a kamige's chart gives: the first of the route by priority whose conditions hold, whatever its class. */
export function chartEnding(sealed, state) {
    return (sealed?.endings ?? [])
        .filter(ending => endingRoute(ending) === (state.kamige.route ?? null) && (!ending.when || evaluateCondition(ending.when, state)))
        .sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0) || (a.id < b.id ? -1 : 1))[0] ?? null;
}

/** The ending of a story written ahead, one paragraph to a line, or null when it has no words of its own. */
export function writtenEnding(state, world) {
    return state?.kamige?.script === 'ahead' ? authoredEnding(state, world) : null;
}

/** The words a kamige's author gave its ending. In a story written as you play a model may write over them. */
export function authoredEnding(state, world) {
    if (!state?.kamige && !world?.sealed?.noFights) return null;
    const { id = '' } = state.ending ?? {};
    const lines = String(id).startsWith('early-')
        ? world?.sealed?.kamige?.earlyEndings?.[id.slice(6)]?.lines
        : (world?.sealed?.endings ?? []).find(ending => ending.id === id)?.epilogueFacts;
    if (!lines?.length) return null;
    const guest = guestLine(world, state, 'endings', id);
    return (guest ? [...lines, guest] : lines).join('\n\n');
}

/**
 * How a game that stops before its finale is titled. A kamige's written endings belong
 * to its routes and are reached through the finale, so an early stop never takes one.
 * A story can word the cause of an early stop itself.
 * @param {'health'|'resolve'|'doom'|'forfeit'} how
 */
export function earlyEnding(world, endingClass, how, state) {
    if (world?.sealed?.noFights && how !== 'forfeit') return pickEnding(world, 'defeat', state);
    if (!state.kamige) return pickEnding(world, endingClass, state);
    const own = world?.sealed?.kamige?.earlyEndings?.[how];
    return { class: endingClass, id: own ? `early-${how}` : endingClass, title: own?.title ?? GENERIC_ENDINGS[endingClass], ...(own?.cause && { cause: own.cause }) };
}

function keyAllyDead(state, world) {
    return (world?.sealed?.cast ?? []).some(member => member?.key && state.npcs?.[member.id]?.alive === false)
        || (state.party?.fallen?.length ?? 0) > 0;
}

/**
 * Pyrrhic test for a successful finale.
 */
export function isPyrrhic(state, world) {
    const doom = state.clocks?.doom ?? { now: 0, max: 1 };
    return scarCount(state) >= 2
        || keyAllyDead(state, world)
        || (doom.max > 0 && doom.now / doom.max >= 0.75)
        || state.flags?.pyrrhic === true;
}

export function finaleClass(outcome, state, world) {
    if (world?.sealed?.noFights && (outcome === OUTCOMES.CRITICAL_SUCCESS || outcome === OUTCOMES.SUCCESS)) {
        const best = world.sealed.endings.find(ending => ending.class === 'triumph');
        return best && evaluateCondition(best.when, state) ? 'triumph' : 'victory';
    }
    switch (outcome) {
        case OUTCOMES.CRITICAL_SUCCESS: return 'triumph';
        case OUTCOMES.SUCCESS: return isPyrrhic(state, world) ? 'pyrrhic' : 'victory';
        case OUTCOMES.PARTIAL_SUCCESS: return 'pyrrhic';
        default: return 'defeat';
    }
}

function locationName(world, id) {
    return (world?.sealed?.locations ?? []).find(location => location.id === id)?.name ?? 'the dark';
}

function checkPhrase(check) {
    if (!check) {
        return '';
    }
    const label = SKILLS[check.skill]?.label ?? (check.skill === 'fate' ? 'Fate' : 'a check');
    const outcome = check.outcome === OUTCOMES.CRITICAL_FAILURE ? 'a critical failure' : 'a failure';
    return `, on ${outcome} at ${label} ${check.target}`;
}

/**
 * Builds the ending cause line from code, never from narration.
 */
export function causeText(endingClass, { state, world, source, check }) {
    const turn = state.turn;
    const place = locationName(world, state.scene?.location);
    switch (endingClass) {
        case 'death':
            return `Killed by ${HARM_WORDS[source] ?? 'their wounds'} in ${place}, turn ${turn}${checkPhrase(check)}`;
        case 'broken':
            return `Broken by ${HARM_WORDS[source] ?? 'despair'} in ${place}, turn ${turn}${checkPhrase(check)}`;
        case 'defeat':
            return check?.finale
                ? `Lost the final stand in ${place}, turn ${turn}${checkPhrase(check)}`
                : `The doom clock filled in ${place}, turn ${turn}`;
        case 'forfeit':
            return `Walked away on turn ${turn}`;
        default:
            return `Ended the story in ${place}, turn ${turn}`;
    }
}

const WORKROOM_CAUSE = {
    health: 'You were worn out, and they put you in the best chair with a blanket',
    resolve: 'You had enough for one week, and they noticed before you did',
    doom: 'The week ran out of days',
    finale: 'Something small did not hold',
};

/**
 * Applies the trigger order to a state after effects: Health 0, Resolve 0, doom full,
 * forfeit, then a resolved finale. Returns null when the campaign carries on.
 */
export function evaluateEnding(state, world, { signatureId = 'none', killedBy = null, forfeit = false, finale = null, check = null } = {}) {
    const signature = signatureFor(signatureId);
    let endingClass = null;
    let how = null;
    let source = killedBy;
    if ((state.sheet?.health?.now ?? 1) <= 0) {
        endingClass = signature.healthZeroEnding;
        how = 'health';
        source = killedBy ?? 'physical';
    } else if ((state.sheet?.resolve?.now ?? 1) <= 0) {
        endingClass = 'broken';
        how = 'resolve';
        source = 'resolve';
    } else if ((state.clocks?.doom?.now ?? 0) >= (state.clocks?.doom?.max ?? Infinity)) {
        endingClass = 'defeat';
        how = 'doom';
    } else if (forfeit) {
        endingClass = 'forfeit';
        how = 'forfeit';
    } else if (finale) {
        // In a kamige the route's own conditions decide; the dice of the finale never overrule them.
        const own = state.kamige ? chartEnding(world?.sealed, state) : null;
        if (own) {
            return { class: own.class, id: own.id, title: own.title, cause: causeText('victory', { state, world }), turn: state.turn };
        }
        endingClass = finaleClass(finale.outcome, state, world);
    }
    if (!endingClass) {
        return null;
    }
    const picked = how ? earlyEnding(world, endingClass, how, state) : pickEnding(world, endingClass, state);
    const ownCause = world?.sealed?.noFights && picked.class === 'defeat' ? WORKROOM_CAUSE[how ?? 'finale'] : null;
    return {
        ...picked,
        cause: ownCause || picked.cause || causeText(endingClass, { state, world, source, check: check ? { ...check, finale: Boolean(finale) } : null }),
        turn: state.turn,
    };
}

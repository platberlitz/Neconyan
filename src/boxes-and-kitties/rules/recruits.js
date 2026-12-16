import { evaluateCondition } from './endings.js';
import { isSuccessOutcome } from './outcome.js';
import { allyMember, MAX_STARTERS } from './party.js';
import { event } from './preview.js';
import { ROLES } from './tables/battle-v1.js';

// Who joins the party and when (spec 14.11.1). The sealed world decides:
// starters stand beside the player from the first turn, recruits join when
// a choice that wins them over succeeds and their sealed predicate holds,
// late allies walk in at the start of their act and an encounter can leave
// an ally behind. The model never decides who joins.

function known(party, id) {
    return Boolean(party?.members?.[id])
        || (party?.fallen ?? []).some(entry => entry.id === id)
        || (party?.parted ?? []).some(entry => entry.id === id);
}

function roleOf(value, fallback = 'support') {
    return Object.hasOwn(ROLES, value) ? value : fallback;
}

/** A member sheet for a cast entry who fights beside the player. */
export function castMember(entry, { tierId, genreId } = {}) {
    const terms = entry.recruitable ?? {};
    return allyMember({
        id: entry.id,
        npcId: entry.id,
        name: entry.name,
        role: roleOf(terms.role),
        powers: terms.powers ?? entry.powers ?? null,
        loyalty: terms.loyalty ?? 5,
    }, { tierId, genreId });
}

function joined(state, member, from) {
    return event('ally.joined', state.turn, { member, from });
}

/** Cast entries marked `starter: true` (at most two) and act-one allies. */
export function starterMembers(world, { tierId, genreId } = {}) {
    const sealed = world?.sealed ?? {};
    const starters = (sealed.cast ?? [])
        .filter(entry => entry.starter === true)
        .slice(0, MAX_STARTERS)
        .map(entry => castMember(entry, { tierId, genreId }));
    const allies = (sealed.allies ?? [])
        .filter(entry => (entry.joinsAct ?? 1) === 1)
        .map(entry => allyMember(entry, { tierId, genreId }));
    return [...starters, ...allies];
}

/**
 * A recruit joins after a successful choice with the `ally` reward aimed at
 * them, while they live and their sealed `when` holds.
 */
export function recruitEvents(state, game, { choice, outcome }) {
    if (!choice?.npc || !(choice.reward ?? []).includes('ally') || !isSuccessOutcome(outcome)) return [];
    const entry = (game.world?.sealed?.cast ?? []).find(person => person.id === choice.npc);
    if (!entry?.recruitable || entry.starter === true) return [];
    if (state.npcs?.[entry.id]?.alive === false) return [];
    const when = entry.recruitable.when;
    if (when && !evaluateCondition(when, state)) return [];
    const member = castMember(entry, { tierId: game.tierId, genreId: game.genreId });
    if (known(state.party, member.id)) return [];
    return [joined(state, member, 'recruit')];
}

/** Sealed allies whose act has come walk in as the act starts. */
export function actJoinEvents(state, game, act) {
    const events = [];
    for (const entry of game.world?.sealed?.allies ?? []) {
        if ((entry.joinsAct ?? 1) !== act || act === 1) continue;
        const member = allyMember(entry, { tierId: game.tierId, genreId: game.genreId });
        if (!known(state.party, member.id)) events.push(joined(state, member, 'act'));
    }
    return events;
}

/** The ally an encounter leaves behind when it is won. */
export function rewardAllyEvents(state, game, { rewards, result }) {
    const id = rewards?.ally;
    if (result !== 'victory' || typeof id !== 'string') return [];
    const sealed = game.world?.sealed ?? {};
    const ally = (sealed.allies ?? []).find(entry => entry.id === id);
    const person = ally ? null : (sealed.cast ?? []).find(entry => entry.id === id);
    if (!ally && !person) return [];
    if (person && state.npcs?.[person.id]?.alive === false) return [];
    const member = ally
        ? allyMember(ally, { tierId: game.tierId, genreId: game.genreId })
        : castMember(person, { tierId: game.tierId, genreId: game.genreId });
    return known(state.party, member.id) ? [] : [joined(state, member, 'encounter')];
}

// What a finished telling of a kamige leaves behind, and what the next one starts with.
import { endingRoute, evaluateCondition } from './endings.js';
import { isUnlocked, routeStory } from './routes.js';

const unique = values => [...new Set(values)];

/** What an ended run leaves. Only one of the story's own endings finishes a route; what was learned is kept however it ended. */
export function leavings(state, world) {
    const { id, title = null } = state.ending;
    const own = world.sealed.endings.find(ending => ending.id === id);
    return {
        ending: id,
        title: own?.title ?? title,
        own: Boolean(own),
        route: own ? endingRoute(own) : null,
        story: own ? routeStory(state, world) : null,
        facts: unique([...state.revealedFacts ?? [], ...own?.learned ?? []]),
    };
}

/**
 * The set the next telling starts with, or null when none has ended. Runs of one family are one telling.
 * `counts(run)` is false for a deleted game: it no longer counts as a telling, but what it left stays.
 */
export function joinTellings(runs, counts = () => true) {
    if (!runs.length) return null;
    const own = runs.filter(run => run.own);
    return {
        telling: new Set(runs.filter(counts).map(run => run.family)).size + 1,
        endings: unique(own.map(run => run.ending)),
        routes: unique(own.map(run => run.route).filter(Boolean)),
        scenes: [],
        facts: unique(runs.flatMap(run => run.facts)),
    };
}

/** The parts of a condition that ask about earlier tellings. */
export function asksEarlier(when) {
    if (!when || typeof when !== 'object') return [];
    if (['carried', 'seen', 'telling'].some(name => name in when)) return [when];
    return [when.all, when.any, when.not].flat().flatMap(asksEarlier);
}

function openTo(world, carried) {
    const state = { kamige: { carried } };
    return [
        ...(world.sealed.kamige.routes?.routes ?? []).filter(route => route.opensAfter && isUnlocked(route, state.kamige)).map(route => `route:${route.id}`),
        ...world.sealed.endings.filter(ending => {
            const asked = asksEarlier(ending.when);
            return asked.length && asked.every(leaf => evaluateCondition(leaf, state));
        }).map(ending => `ending:${ending.id}`),
    ];
}

/** Whether the later of two sets opens a route or an ending that the earlier one leaves closed. */
export function opensMore(world, before, after) {
    const open = new Set(before ? openTo(world, before) : []);
    return openTo(world, after).some(name => !open.has(name));
}

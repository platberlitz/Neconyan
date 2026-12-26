// Whose story a kamige follows. One scene settles it: an earned lock reads the
// bonds, a chosen lock asks the player. The chart checker plays with these same
// rules, and nothing a model wrote takes part in them.

import { evaluateCondition } from './endings.js';
import { isSevered } from './meters.js';
import { KAMIGE_TABLES } from './tables/kamige-v1.js';

export const SOLO = 'solo';
export const ROUTE_WARNING = 'This choice decides whose story you follow';
/** The name a chosen lock's question goes by. No written decision may use it. */
export const ROUTE_DECISION = 'route';

const list = value => (Array.isArray(value) ? value : []);

/** Whether earlier tellings have opened a route that waits for them. */
export function isUnlocked(route, kamige) {
    return !route.opensAfter || list(route.opensAfter.routes).some(id => list(kamige?.carried?.routes).includes(id));
}

export function routeOpen(route, state) {
    return isUnlocked(route, state.kamige) && !isSevered(state.kamige, route.npc) && (!route.when || evaluateCondition(route.when, state));
}

export const reaches = (npc, stage, state) => evaluateCondition({ stage: true, npc, op: '>=', value: stage }, state);

const soloRoute = (kamige, state) => list(kamige.routes.routes).find(route => route.npc === SOLO && routeOpen(route, state)) ?? null;

/** The route an earned lock follows: the closest of those who qualify, else the player's own. */
export function earnedRoute(kamige, state) {
    const { lock, routes } = kamige.routes;
    const stage = lock.stage ?? KAMIGE_TABLES.routeLock.stage;
    const value = (npc, role) => {
        const meter = kamige.meters.find(entry => entry.role === role);
        return meter ? state.kamige.bonds[npc]?.values[meter.id] ?? 0 : 0;
    };
    const ranked = routes.filter(route => route.npc !== SOLO && routeOpen(route, state) && reaches(route.npc, stage, state))
        .sort((a, b) => value(b.npc, 'closeness') - value(a.npc, 'closeness') || value(b.npc, 'safety') - value(a.npc, 'safety'));
    return ranked[0] ?? soloRoute(kamige, state);
}

/** The route the lock scene settles on, once everything it asked is answered. */
export function settledRoute(kamige, state) {
    if (kamige.routes.lock.mode === 'earned') return earnedRoute(kamige, state);
    const asked = kamige.routes.routes.find(route => route.id === state.kamige.chose[ROUTE_DECISION]);
    return asked && routeOpen(asked, state) ? asked : soloRoute(kamige, state);
}

/** What a scene asks: whose story to follow, where the player picks the route, then its own decisions. */
export function decisionsOf(kamige, scene) {
    const { lock, routes } = kamige?.routes ?? {};
    if (lock?.mode !== 'chosen' || lock.scene !== scene.id) return list(scene.decisions);
    const options = list(lock.ask?.options).map(option => ({ id: option.route, label: option.label, route: list(routes).find(route => route.id === option.route) }));
    return [{ id: ROUTE_DECISION, prompt: lock.ask?.prompt, options }, ...list(scene.decisions)];
}

/** Whose story a finished kamige turned out to be, or null before the lock and in a campaign. */
export function routeStory(state, world) {
    const route = world?.sealed?.kamige?.routes?.routes?.find(entry => entry.id === state.kamige?.route);
    if (!route) return null;
    const person = world.sealed.cast.find(member => member.id === route.npc);
    return { name: person?.name ?? null, title: route.title ?? null };
}

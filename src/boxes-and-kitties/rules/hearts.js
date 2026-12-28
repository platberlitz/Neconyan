// Heart events: what somebody shares in free time once the bond has got that
// far. Each plays once, in its written order, after the answer that chose them.

import { isSevered } from './meters.js';
import { reaches } from './routes.js';

/** Heart events one person may have. */
export const HEARTS_PER_PERSON = 4;

const list = value => (Array.isArray(value) ? value : []);

/** The heart event this free-time answer opens, or null for an ordinary hour. */
export function heartFor(state, world, scene, option) {
    const npc = option?.npc;
    const kamige = state.kamige;
    if (scene?.kind !== 'free-time' || !npc || !list(kamige.bonded).includes(npc) || isSevered(kamige, npc)) return null;
    const played = list(kamige.bonds?.[npc]?.events).map(entry => entry.id);
    const next = list(world.sealed.kamige.people?.[npc]?.events).find(entry => !played.includes(entry.id));
    return next && reaches(npc, next.atStage, state) ? { ...next, npc } : null;
}

/** The heart event that played at a decision, or null. */
export function heartAt(state, world, decision) {
    for (const [npc, bond] of Object.entries(state.kamige?.bonds ?? {})) {
        const entry = list(bond.events).find(played => played.scene === decision?.scene && played.decision === decision.decision);
        const heart = entry && list(world.sealed?.kamige?.people?.[npc]?.events).find(written => written.id === entry.id);
        if (heart) return { ...heart, npc };
    }
    return null;
}

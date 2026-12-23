// What the browser may know about a kamige: the open scene, the question it
// asks, and the player's own meters and bonds as rough fifths. Nothing ahead of
// the open scene leaves the server: no chart, conditions, thresholds, other
// routes, or what an answer is worth.

import { bondStage } from '../rules/kamige-conditions.js';
import { currentScene } from '../rules/kamige.js';
import { KAMIGE_TABLES } from '../rules/tables/kamige-v1.js';

const FIFTHS = 5;
const isBondMeter = meter => meter.role === 'closeness' || meter.role === 'safety';

function publicMeter(meter, values, exact) {
    const value = Number(values?.[meter.id]) || 0;
    const [, max] = meter.role === 'safety' ? KAMIGE_TABLES.meters.safetyRange : KAMIGE_TABLES.meters.range;
    return {
        id: meter.id,
        name: meter.name,
        icon: meter.icon,
        fifths: Math.max(0, Math.min(FIFTHS, Math.ceil(value * FIFTHS / max))),
        ...(exact ? { value } : {}),
    };
}

/**
 * @param {object} state
 * @param {object} world the full world, read here and never passed on
 * @param {{exact?: boolean}} [options] `exact` shows the figures themselves
 */
export function publicKamige(state, world, { exact = false } = {}) {
    const kamige = state.kamige;
    if (!kamige) return null;
    const scene = currentScene(state, world);
    const asked = state.phase === 'awaiting-choice' ? state.choices?.decision : null;
    const bondMeters = kamige.meters.filter(isBondMeter);
    return {
        focus: kamige.focus,
        fights: kamige.systems?.fights === true,
        scene: scene ? {
            title: scene.title,
            kind: scene.kind,
            place: scene.place,
            present: (scene.present ?? []).filter(npc => state.npcs?.[npc] && state.npcs[npc].alive !== false),
        } : null,
        decision: asked ? { prompt: asked.prompt } : null,
        meters: kamige.meters.filter(meter => !isBondMeter(meter)).map(meter => publicMeter(meter, kamige.story, exact)),
        bonds: Object.entries(kamige.bonds).map(([npc, bond]) => ({
            npc,
            stage: bondStage(bond.values, kamige.meters),
            condition: bond.condition,
            meters: bondMeters.map(meter => publicMeter(meter, bond.values, exact)),
            likes: [...bond.known.likes],
            dislikes: [...bond.known.dislikes],
        })),
        route: kamige.route,
    };
}

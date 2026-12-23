// How far a kamige's meters may move. A meter has a range, and one scene can
// only do so much to it, whoever or whatever moved it. Pure, no dice.

import { KAMIGE_TABLES } from './tables/kamige-v1.js';

const { meters: LIMITS } = KAMIGE_TABLES;

export const meterRange = meter => (meter?.role === 'safety' ? LIMITS.safetyRange : LIMITS.range);

/** Whether a bond is over for good: Safety went as low as it goes, and nothing moves that bond again. */
export function isSevered(kamige, npc) {
    const meter = (kamige?.meters ?? []).find(entry => entry.role === 'safety');
    const value = kamige?.bonds?.[npc]?.values?.[meter?.id];
    return Number.isFinite(value) && value <= LIMITS.safetyRange[0];
}

const keyOf = effect => `${typeof effect.npc === 'string' ? effect.npc : ''}:${effect.meter}`;

/** What one meter has gained and lost since the scene opened. */
export function movedInScene(kamige, effect) {
    const [up, down] = kamige.moved?.[keyOf(effect)] ?? [0, 0];
    return { up, down };
}

/** Remembers a move for the rest of the scene. */
export function noteMove(kamige, effect, amount) {
    const { up, down } = movedInScene(kamige, effect);
    kamige.moved = { ...kamige.moved, [keyOf(effect)]: amount > 0 ? [up + amount, down] : [up, down - amount] };
}

/**
 * The move a meter can still make: inside its range, and inside what one scene
 * allows in that direction.
 * @returns {number} 0 when nothing is left to move
 */
export function allowedMove(kamige, effect) {
    const meter = (kamige.meters ?? []).find(entry => entry.id === effect.meter);
    const amount = Number(effect.amount);
    if (!meter || !Number.isInteger(amount) || amount === 0) return 0;
    const personal = typeof effect.npc === 'string';
    if (personal && isSevered(kamige, effect.npc)) return 0;
    const values = personal ? kamige.bonds?.[effect.npc]?.values : kamige.story;
    const now = Number(values?.[meter.id]) || 0;
    const [min, max] = meterRange(meter);
    const { up, down } = movedInScene(kamige, effect);
    const most = personal ? LIMITS.perPersonPerScene : LIMITS.storyPerScene;
    return amount > 0
        ? Math.max(0, Math.min(amount, most - up, max - now))
        : -Math.max(0, Math.min(-amount, most - down, now - min));
}

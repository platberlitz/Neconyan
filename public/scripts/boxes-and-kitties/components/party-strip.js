import { h } from '../ui.js';
import { actorToken } from './actor.js';

// Section 8.20.2: you and up to three allies in one row of chips; it scrolls sideways only when long.
export function partyStrip(battle, { names = {}, kittyless = false, onInspect = null, spriteForActor = null } = {}) {
    const party = (battle?.actors || []).filter(actor => actor.side === 'party');
    return h('ul', { class: 'bk-party-strip bk-rail', 'aria-label': 'Your side' }, party.map((actor, index) => actorToken(actor, {
        battle,
        names,
        kittyless,
        onInspect,
        chip: true,
        spriteUrl: typeof spriteForActor === 'function' ? spriteForActor(actor, index) : null,
    })));
}

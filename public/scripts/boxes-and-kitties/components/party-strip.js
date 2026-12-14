import { h } from '../ui.js';
import { actorToken } from './actor.js';

// Section 8.20.2: face-first party busts in one horizontal rail; scrolls sideways only when long.
export function partyStrip(battle, {
    names = {},
    kittyless = false,
    onInspect = null,
    onTarget = null,
    artForActor = null,
    spriteForActor = null,
    targetableIds = null,
    targetedId = '',
    speakingId = '',
} = {}) {
    const party = (battle?.actors || []).filter(actor => actor.side === 'party');
    return h('ul', { class: 'bk-party-strip bk-rail', 'aria-label': 'Your side' }, party.map((actor, index) => actorToken(actor, {
        battle,
        names,
        kittyless,
        onInspect,
        onTarget,
        chip: true,
        art: typeof artForActor === 'function' ? artForActor(actor, index) : null,
        spriteUrl: typeof spriteForActor === 'function' ? spriteForActor(actor, index) : null,
        targetable: Boolean(targetableIds?.has?.(actor.id)),
        targeted: Boolean(targetedId && targetedId === actor.id),
        speaking: Boolean(speakingId && speakingId === actor.id),
    })));
}

export const EVENT_SCHEMA = 'bk.event/1';

export const EVENT_TYPES = Object.freeze([
    'campaign.begun',
    'opening.narrated',
    'choices.offered',
    'choices.reroll-spent',
    'choice.locked',
    'roll.resolved',
    'effects.applied',
    'calamity.drawn',
    'secondwind.spent',
    'turn.narrated',
    'scene.updated',
    'summary.updated',
    'act.completed',
    'advance.chosen',
    'asset.assigned',
    'table.changed',
    'job.failed',
    'paused',
    'resumed',
    'ending.triggered',
    'epilogue.narrated',
    'campaign.sealed',
    'batch.end',
    'powers.frozen',
    'power.added',
    'power.upgraded',
    'ally.joined',
    'ally.injured',
    'ally.died',
    'ally.deserted',
    'party.changed',
    'battle.started',
    'battle.round-resolved',
    'battle.actor-downed',
    'battle.narrated',
    'battle.ended',
    'avatar.joined',
    'avatar.assisted',
    'avatar.harmed',
    'gm.callout',
    'campaign.continued',
    'campaign.parked',
    'campaign.activated',
    'cast.priority-changed',
]);

const KNOWN = new Set(EVENT_TYPES);

export function isEventType(type) {
    return KNOWN.has(type);
}

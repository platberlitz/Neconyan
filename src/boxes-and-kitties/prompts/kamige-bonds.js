// What a storyteller is told about the people a kamige's player grows close to:
// the stage by its word, never a figure, and only what this turn has moved.

import { currentStage, driftOf, isComplicated } from '../rules/bonds.js';
import { heartAt } from '../rules/hearts.js';
import { KAMIGE_TABLES } from '../rules/tables/kamige-v1.js';

const list = value => (Array.isArray(value) ? value : []);
const LABELS = new Map([...KAMIGE_TABLES.stages, ...KAMIGE_TABLES.coldStages].map(stage => [stage.id, stage.label]));

const ALLOWS = Object.freeze({
    nemesis: 'open enmity; no warmth',
    hostile: 'open dislike; no warmth',
    resentful: 'old hurt shows; no warmth beyond manners',
    guarded: 'short answers and distance',
    wary: 'politeness with a careful distance',
    stranger: 'ordinary manners between people who have just met',
    noticed: 'curiosity and a second look',
    acquaintance: 'easy small talk; nothing private',
    familiar: 'jokes and small favours; nothing tender',
    friendly: 'warmth and teasing; no confession and no kiss',
    close: 'private worries, a held hand; feelings may be hinted at',
    confidant: 'secrets and open affection',
    intimate: 'tenderness and love said aloud',
    devoted: 'love that both of them count on',
});
const DRIFTS = Object.freeze({
    'falling-out': 'falling out',
    churning: 'back and forth',
    settled: 'settled',
    holding: 'holding steady',
    warming: 'warming',
    cooling: 'cooling',
});

const openScene = (state, world) => list(world?.sealed?.kamige?.chart?.scenes).find(scene => scene.id === state.kamige?.scene?.id) ?? null;

/**
 * One bonded person as a storyteller may know them, or null.
 * `moved` lists what this turn did: { meter, up } or { to: stage label }.
 */
export function bondBrief(state, world, npc, name = '') {
    const { kamige } = state;
    const bond = kamige?.bonds?.[npc];
    if (!bond || !list(kamige.bonded).includes(npc)) return null;
    const stage = currentStage(kamige, npc);
    const words = world?.sealed?.kamige?.people?.[npc]?.words ?? {};
    const changes = kamige.changes?.turn === state.turn ? kamige.changes.list : [];
    return {
        npc,
        name: name || list(world?.sealed?.cast).find(person => person.id === npc)?.name || npc,
        stage,
        label: LABELS.get(stage) ?? null,
        allows: ALLOWS[stage] ?? '',
        drift: DRIFTS[driftOf(bond.history)],
        complicated: isComplicated(kamige, npc),
        condition: bond.condition ?? null,
        want: words.want ?? '',
        guard: words.guard ?? '',
        sounds: world?.sealed?.kamige?.people?.[npc]?.lines?.[stage] ?? '',
        moved: changes.filter(change => change.npc === npc && (change.meter || change.to)).map(change => (change.to
            ? { to: LABELS.get(change.to) }
            : { meter: list(kamige.meters).find(meter => meter.id === change.meter)?.name ?? '', up: change.amount > 0 })),
    };
}

/** The heart event this turn's answer opened, or null. */
function openedHeart(state, world) {
    const answer = list(state.choices?.offered).find(card => card.id === state.current?.choiceId)?.decision;
    const heart = answer ? heartAt(state, world, answer) : null;
    return heart && {
        name: list(world?.sealed?.cast).find(person => person.id === heart.npc)?.name ?? heart.npc,
        title: heart.title,
        goal: heart.goal,
    };
}

/**
 * Everybody bonded who is in the open scene, and a bonded Game Master in every scene.
 * @returns {{meters: string[], story: {meter: string, up: boolean}[], goal: string, heart: object|null, people: object[]}|null}
 */
export function bondContext(state, world, gm = null) {
    const { kamige } = state ?? {};
    if (!kamige) return null;
    const scene = openScene(state, world);
    const here = new Set([...list(scene?.present), ...list(state.scene?.npcsPresent), ...(gm?.id ? [gm.id] : [])]);
    const changes = kamige.changes?.turn === state.turn ? kamige.changes.list : [];
    const nameOf = id => list(kamige.meters).find(meter => meter.id === id)?.name ?? '';
    return {
        meters: list(kamige.meters).map(meter => meter.name).filter(Boolean),
        story: changes.filter(change => change.meter && !change.npc).map(change => ({ meter: nameOf(change.meter), up: change.amount > 0 })),
        goal: scene?.goal ?? '',
        heart: openedHeart(state, world),
        people: list(kamige.bonded).filter(npc => here.has(npc))
            .map(npc => bondBrief(state, world, npc, npc === gm?.id ? gm.name : '')).filter(person => person?.label),
    };
}

/** One person in a line of the prompt. */
export function bondLine(person) {
    const moved = person.moved.map(change => (change.to ? `now ${change.to}` : `${change.up ? 'warmer' : 'cooler'} after this turn`));
    return [
        `${person.name} and the player character: ${person.label} (${person.allows}).`,
        `Lately: ${person.drift}${person.complicated ? ', and complicated' : ''}${person.condition ? `, ${person.condition}` : ''}.`,
        person.want ? `Wants: ${person.want}` : '',
        person.guard ? `Guards: ${person.guard}` : '',
        person.sounds ? `Sounds like this now, in fresh words each time: '${person.sounds}'` : '',
        moved.length ? `Just settled: ${[...new Set(moved)].join(', ')}.` : '',
    ].filter(Boolean).join(' ');
}

/** The lines the scene block gains in a kamige. */
export function bondLines(bonds) {
    if (!bonds) return [];
    return [
        bonds.goal ? `Aim of this scene, for you alone: ${bonds.goal}` : '',
        bonds.heart ? `This hour matters to ${bonds.heart.name} ('${bonds.heart.title}'). Play it out: ${bonds.heart.goal}` : '',
        ...bonds.people.map(bondLine),
        bonds.people.length ? 'Show each bond through behaviour that fits its word, and no closer. The game alone moves a bond: never announce a change, name a meter or give a figure.' : '',
    ].filter(Boolean);
}

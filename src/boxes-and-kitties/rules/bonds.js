// The people a kamige's player grows close to: the stage word, how the bond is
// drifting, and what each kind of moment does to it. The meters hold the
// figures; the word follows them one rung a scene. No model has a say here.

import { bondStage, storedStage } from './kamige-conditions.js';
import { isSevered, movedInScene } from './meters.js';
import { KAMIGE_TABLES } from './tables/kamige-v1.js';

const LADDER = [...[...KAMIGE_TABLES.coldStages].reverse(), ...KAMIGE_TABLES.stages].map(stage => stage.id);
const NEUTRAL = LADDER.indexOf('stranger');
const rankOf = stage => LADDER.indexOf(stage) - NEUTRAL;
/** Scenes the drift looks back on. */
export const DRIFT_SCENES = 3;

const list = value => (Array.isArray(value) ? value : []);
const roleOf = (kamige, role) => list(kamige.meters).find(meter => meter.role === role) ?? null;

export const isBonded = (state, npc) => list(state.kamige?.bonded).includes(npc);

/** The stage the story goes by: the one last reached, not yet the one the figures point to. */
export function currentStage(kamige, npc) {
    return storedStage(kamige, npc);
}

/**
 * One rung towards where the figures stand, or null when the word already fits.
 * With a length, the top stage also waits until the closing scene ends the first half of the story.
 */
export function stageStep(kamige, npc, lengthId = null) {
    const from = currentStage(kamige, npc);
    const target = bondStage(kamige.bonds?.[npc]?.values, kamige.meters);
    if (from === null || target === null || from === target) return null;
    const step = Math.sign(rankOf(target) - rankOf(from)) * KAMIGE_TABLES.stageRungsPerScene;
    const to = LADDER[LADDER.indexOf(from) + step];
    if (step > 0 && to === LADDER.at(-1) && lengthId && list(kamige.past).length + 1 < KAMIGE_TABLES.topStageAfterScenes[lengthId]) return null;
    return { npc, from, to };
}

/** A severed bond is shown until the scene after the break is over, and then no more. */
export function hasLeft(kamige, npc) {
    if (!isSevered(kamige, npc) || list(kamige.bonds[npc].history).at(-1)) return false;
    return !list(kamige.meters).some(meter => {
        const { up, down } = movedInScene(kamige, { npc, meter: meter.id });
        return up || down;
    });
}

/** Closeness and Safety far apart: close but afraid, or safe but distant. */
export function isComplicated(kamige, npc) {
    const [close, safe] = ['closeness', 'safety'].map(role => roleOf(kamige, role));
    const values = kamige.bonds?.[npc]?.values ?? {};
    return Boolean(close && safe)
        && Math.abs((values[close.id] ?? 0) - (values[safe.id] ?? 0)) >= KAMIGE_TABLES.complicatedApart;
}

/**
 * Which way a bond is going, from what the last scenes did to it.
 * @param {number[]} history the net change of each finished scene, oldest first
 */
export function driftOf(history) {
    const recent = list(history).slice(-DRIFT_SCENES);
    const last = recent.at(-1) ?? 0;
    if (last <= -2) return 'falling-out';
    if (recent.some(change => change > 0) && recent.some(change => change < 0)) return 'churning';
    if (recent.every(change => change === 0)) return recent.length < DRIFT_SCENES ? 'holding' : 'settled';
    if (last === 0) return 'holding';
    return last > 0 ? 'warming' : 'cooling';
}

/** The five-step attitude talk and endings read, as a bonded person's stage gives it. */
export function attitudeOf(stage) {
    if (stage === null) return null;
    const rank = rankOf(stage);
    if (rank <= rankOf('hostile')) return -2;
    if (rank < 0) return -1;
    if (rank < rankOf('friendly')) return 0;
    return rank < rankOf('confidant') ? 1 : 2;
}

/** A move of the meter with this role, or of the other one when the story has no such meter. */
function move(kamige, npc, role, amount) {
    const meter = roleOf(kamige, role) ?? roleOf(kamige, role === 'safety' ? 'closeness' : 'safety');
    return meter ? [{ type: 'meter.add', meter: meter.id, npc, amount }] : [];
}

/**
 * What an answer's or a line's approach does to the people who see it. A liked
 * approach and a disliked one each count once per person, and show which it was.
 * @param {string[]} tags approaches from the closed list
 * @param {string[]} seenBy the people it is said or done to
 */
export function approachEffects(state, world, tags, seenBy) {
    const { kamige } = state;
    return list(seenBy).filter(npc => isBonded(state, npc)).flatMap(npc => {
        const person = world.sealed?.kamige?.people?.[npc] ?? {};
        const liked = list(tags).find(tag => list(person.likes).includes(tag));
        const disliked = list(tags).find(tag => list(person.dislikes).includes(tag));
        return [
            ...(liked ? [...move(kamige, npc, 'closeness', 1), { type: 'bond.reveal', npc, like: liked }] : []),
            ...(disliked ? [...move(kamige, npc, 'closeness', -1), { type: 'bond.reveal', npc, dislike: disliked }] : []),
        ];
    });
}

/**
 * What anything that would touch a person's attitude does to somebody bonded:
 * a gift brings them closer, help makes them feel safer, a failure less safe.
 */
export function regardEffects(state, { npc, value, source }) {
    if (!value) return [];
    if (source === 'gift') return move(state.kamige, npc, 'closeness', KAMIGE_TABLES.offers.gift.closeness);
    return move(state.kamige, npc, 'safety', value > 0 ? 1 : Math.max(-2, value));
}

/** Who was left alone for a whole chapter, from Familiar upwards. Only the two harder difficulties mind. */
export function neglectEffects(state, world, tierId) {
    if (!state.kamige || !['feral', 'ironcat'].includes(tierId)) return [];
    const met = new Set(list(world.sealed?.kamige?.chart?.scenes)
        .filter(scene => scene.act === state.act && list(state.kamige.past).includes(scene.id)).flatMap(scene => scene.present));
    return list(state.kamige?.bonded)
        .filter(npc => met.has(npc) && rankOf(currentStage(state.kamige, npc) ?? 'stranger') >= rankOf('familiar'))
        .filter(npc => state.kamige.bonds[npc].spoken !== state.act)
        .flatMap(npc => move(state.kamige, npc, 'closeness', -1));
}

/** The stage one rung further up, which a clue is about. Null at the top. */
export function nextStage(stage) {
    return stage === null ? null : LADDER[LADDER.indexOf(stage) + 1] ?? null;
}

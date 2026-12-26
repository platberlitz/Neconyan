// What a kamige's conditions can ask about, how its bonds read as stages, and
// its own small list of effects. Pure, and free of rules/endings.js, which
// reads the conditions here.

import { ACT_COUNT } from './constants.js';
import { meterRange, noteMove } from './meters.js';
import { KAMIGE_TABLES } from './tables/kamige-v1.js';

const EFFECTS = new Set(KAMIGE_TABLES.effects);
const STAGE_RANK = new Map([
    ...KAMIGE_TABLES.stages.map((stage, index) => [stage.id, index]),
    ...KAMIGE_TABLES.coldStages.map((stage, index) => [stage.id, -1 - index]),
]);

const own = (record, key) => (record && Object.hasOwn(record, key) ? record[key] : undefined);

/**
 * The stage of one bond from its figures. With only one of the two meters its
 * figure counts double and nothing else is asked; Trust alone counts as
 * Closeness would.
 * @param {Record<string, number>} values
 * @param {{id: string, role?: string}[]} meters
 * @returns {string|null} a stage id, or null when no meter measures a bond
 */
/** The word a bond goes by: the stage last reached, or what its figures say when none is kept. */
export function storedStage(kamige, npc) {
    const bond = own(kamige.bonds, npc);
    return bond?.stage ?? bondStage(bond?.values, kamige.meters);
}

export function bondStage(values, meters) {
    const figure = role => {
        const meter = (meters ?? []).find(entry => entry.role === role);
        return meter ? Number(own(values, meter.id)) || 0 : null;
    };
    const closeness = figure('closeness');
    const safety = figure('safety');
    if (closeness === null && safety === null) return null;
    if (safety !== null && safety < 0) {
        return KAMIGE_TABLES.coldStages[Math.min(KAMIGE_TABLES.coldStages.length, -safety) - 1].id;
    }
    const both = closeness !== null && safety !== null;
    const points = both ? closeness + safety : (closeness ?? safety) * 2;
    const reached = KAMIGE_TABLES.stages.filter(stage => points >= stage.from
        && (!both || (closeness >= (stage.closeness ?? 0) && safety >= (stage.safety ?? 0))));
    return reached[reached.length - 1].id;
}

/**
 * Reads one kamige condition. Returns undefined when the condition is not one
 * of the pack's, so the campaign conditions can have their turn.
 * @param {object} condition
 * @param {object} state a state with `kamige`
 * @param {(left: number, op: string, right: number) => boolean} compare
 */
export function kamigeLeaf(condition, state, compare) {
    const kamige = state.kamige;
    const carried = kamige.carried ?? {};
    if (typeof condition.chose === 'string') {
        const at = condition.chose.indexOf(':');
        return at > 0 && own(kamige.chose, condition.chose.slice(0, at)) === condition.chose.slice(at + 1);
    }
    if (typeof condition.meter === 'string') {
        const values = typeof condition.npc === 'string' ? own(kamige.bonds, condition.npc)?.values : kamige.story;
        const known = (kamige.meters ?? []).some(meter => meter.id === condition.meter);
        return known && compare(own(values, condition.meter) ?? 0, condition.op, condition.value);
    }
    if (condition.stage === true) {
        const stage = typeof condition.npc === 'string' ? storedStage(kamige, condition.npc) : null;
        return stage !== null && STAGE_RANK.has(condition.value)
            && compare(STAGE_RANK.get(stage), condition.op, STAGE_RANK.get(condition.value));
    }
    if (typeof condition.route === 'string') return kamige.route === condition.route;
    if (typeof condition.scene === 'string') return (kamige.past ?? []).includes(condition.scene) === (condition.done !== false);
    if (condition.seen && typeof condition.seen === 'object') {
        const { ending, route, scene } = condition.seen;
        if (typeof ending === 'string') return (carried.endings ?? []).includes(ending);
        if (typeof route === 'string') return (carried.routes ?? []).includes(route);
        return typeof scene === 'string' && (carried.scenes ?? []).includes(scene);
    }
    if (condition.telling === true) return compare(carried.telling ?? 1, condition.op, condition.value);
    if (typeof condition.carried === 'string') return (carried.facts ?? []).includes(condition.carried);
    // A hearing counts as solved whichever way it was won; a question only when it was answered right.
    if (typeof condition.testimony === 'string' || typeof condition.deduction === 'string') {
        // Until it is over it is neither solved nor lost, so it never matches.
        const how = own(kamige.solved, condition.testimony ?? condition.deduction);
        return how !== undefined && (how === 'solved' || how === 'forced') === (condition.solved !== false);
    }
    return undefined;
}

export function isKamigeEffect(type) {
    return EFFECTS.has(type);
}

function bondOf(kamige, npc) {
    if (!Object.hasOwn(kamige.bonds, npc)) kamige.bonds[npc] = { values: {}, condition: null, known: { likes: [], dislikes: [] } };
    return kamige.bonds[npc];
}

/** Applies one of the pack's effects to a state with `kamige`. No dice. */
/** Keeps what moved in this turn, for the player to see beside the words. A later turn starts a new list. */
export function noteChange(state, change) {
    const { kamige, turn } = state;
    const list = kamige.changes && kamige.changes.turn === turn ? kamige.changes.list : [];
    kamige.changes = { turn, list: [...list, change] };
}

export function applyKamigeEffect(state, effect) {
    const kamige = state.kamige;
    if (effect.type === 'meter.add') {
        const meter = kamige.meters.find(entry => entry.id === effect.meter);
        const amount = Number(effect.amount);
        if (!meter || !Number.isInteger(amount)) return;
        const values = typeof effect.npc === 'string' ? bondOf(kamige, effect.npc).values : kamige.story;
        const [min, max] = meterRange(meter);
        const before = own(values, meter.id) ?? 0;
        values[meter.id] = Math.min(max, Math.max(min, before + amount));
        if (values[meter.id] !== before) noteChange(state, { ...(typeof effect.npc === 'string' ? { npc: effect.npc } : {}), meter: meter.id, amount: values[meter.id] - before });
        noteMove(kamige, effect, amount);
        if (typeof effect.npc === 'string') bondOf(kamige, effect.npc).spoken = state.act;
        return;
    }
    if (typeof effect.npc !== 'string') return;
    const bond = bondOf(kamige, effect.npc);
    if (effect.type === 'bond.condition') {
        bond.condition = typeof effect.word === 'string' ? effect.word : null;
        return;
    }
    for (const [key, list] of [['like', bond.known.likes], ['dislike', bond.known.dislikes]]) {
        if (typeof effect[key] !== 'string') continue;
        if (!list.includes(effect[key])) list.push(effect[key]);
        noteChange(state, { npc: effect.npc, [key]: effect[key] });
    }
}

/** Whether the open chapter has shown its last scene. */
export function chapterDone(state) {
    const scene = state.kamige?.scene;
    return !scene || (scene.closed === true && !scene.next);
}

/** Whether the finale is on: its scene is open, or the last chapter has nothing left. */
export function finaleOpen(state) {
    const scene = state.kamige.scene;
    return (scene?.kind === 'finale' && !scene.closed) || (state.act >= ACT_COUNT && chapterDone(state));
}

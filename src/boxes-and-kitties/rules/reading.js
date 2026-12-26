// What a player has read of a kamige. Written-ahead lines are known by their own
// words within a scene, scenes written as you play as a whole, by what their
// conditions read when they opened.

import { canonicalJson, sha256Hex } from './canonical.js';
import { evaluateCondition } from './endings.js';

const short = value => sha256Hex(typeof value === 'string' ? value : canonicalJson(value)).slice(0, 16);
const scriptOf = (world, id) => world?.sealed?.kamige?.scripts?.scenes?.[id] ?? null;
const chartOf = (world, id) => world?.sealed?.kamige?.chart?.scenes?.find(scene => scene.id === id) ?? null;

/** What a player did that shows they had read the pages before it. */
const WENT_ON = new Set(['choice.locked', 'advance.chosen', 'testimony.started', 'testimony.pressed', 'testimony.presented', 'deduction.answered']);

/** The mark of a scene's wording; when it changes, the scene counts as unread. */
export const sceneVersion = (world, id) => short({ script: scriptOf(world, id), scene: chartOf(world, id), talks: world?.sealed?.kamige?.talks?.[id] ?? null });

export const lineId = line => short(`${line.tag ?? 'narrate'}|${line.speaker ?? ''}|${line.text}`);

/** The conditions a scene can read, each on its own. */
function leaves(value, out = []) {
    if (Array.isArray(value)) value.forEach(entry => leaves(entry, out));
    else if (value && typeof value === 'object') {
        for (const [key, entry] of Object.entries(value)) {
            if (key === 'when' && entry) split(entry, out);
            else leaves(entry, out);
        }
    }
    return out;
}

function split(condition, out) {
    const parts = condition.all ?? condition.any ?? (condition.not ? [condition.not] : null);
    if (parts) parts.forEach(part => split(part, out));
    else out.push(condition);
}

/** A scene as the state stands when it opens: the same key means its conditions read the same things. */
export function sceneKey(state, world, id) {
    const { talks, testimonies = [], deductions = [] } = world.sealed.kamige;
    const read = leaves([
        chartOf(world, id), talks?.[id] ?? [],
        testimonies.filter(entry => entry.scene === id), deductions.filter(entry => entry.scene === id),
    ]);
    return short(read.map(leaf => {
        const values = typeof leaf.meter === 'string'
            ? (typeof leaf.npc === 'string' ? state.kamige.bonds?.[leaf.npc]?.values : state.kamige.story)?.[leaf.meter] ?? 0
            : null;
        return [leaf, evaluateCondition(leaf, state), values];
    }));
}

/** Whose words these are: of the scenes passed since the last choice, one that opens with them, else the one that was open. */
function ownerOf(world, line, passed) {
    return passed.slice(1).find(id => scriptOf(world, id)?.lines?.some(entry => entry.text === line.text)) ?? passed[0];
}

/**
 * What a run has read, from its own events only.
 * @param {object[]} events
 * @param {object} world
 * @param {(state: object|null, event: object) => object} reduce
 * @returns {Record<string, {v: string, lines: string[], states: string[]}>}
 */
export function readingOf(events, world, reduce) {
    const scenes = {};
    const add = (id, kind, value) => {
        scenes[id] ??= { v: sceneVersion(world, id), lines: new Set(), states: new Set() };
        scenes[id][kind].add(value);
    };
    let state = null;
    let shown = [];
    let passed = [];
    const keys = {};
    const keep = wanted => {
        for (const line of shown) {
            const owner = passed.length ? ownerOf(world, line, passed) : null;
            if (owner && wanted(owner)) add(owner, 'lines', lineId(line));
        }
    };
    for (const record of events) {
        if (state?.kamige && WENT_ON.has(record.type)) {
            keep(() => true);
            shown = [];
            passed = passed.slice(-1);
        }
        const before = state?.kamige?.scene?.id ?? null;
        state = reduce(state, record);
        const open = state?.kamige?.scene?.id ?? null;
        if (!state?.kamige) continue;
        if (open && passed.at(-1) !== open) passed.push(open);
        if (record.type === 'campaign.begun') {
            // A loaded run opens on pages its own events do not hold.
            const last = state.turns?.at(-1) ?? state.opening;
            const source = last?.narrationSource ?? last?.source;
            if (source === 'script') shown.push(...(last.lines ?? []));
            if (open && state.kamige.past?.length) passed.unshift(state.kamige.past.at(-1));
        }
        const untouched = record.type === 'campaign.begun' && !state.kamige.scene?.done?.length;
        if (open && (record.type === 'scene.opened' || untouched)) keys[open] = sceneKey(state, world, open);
        if (record.type === 'scene.closed' && before && keys[before] && !scriptOf(world, before)) add(before, 'states', keys[before]);
        const { lines, source } = record.data ?? {};
        if (source === 'script' && Array.isArray(lines)) shown.push(...lines);
    }
    const past = new Set(state?.kamige?.past ?? []);
    const over = Boolean(state?.ending) || state?.status !== 'active';
    keep(scene => over || past.has(scene));
    return Object.fromEntries(Object.entries(scenes).map(([id, entry]) => [id, { v: entry.v, lines: [...entry.lines].sort(), states: [...entry.states].sort() }]));
}

/** Two records as one. Nothing read is ever taken away, but words that have changed since start again. */
export function joinReading(older = {}, newer = {}) {
    const scenes = { ...older };
    for (const [id, entry] of Object.entries(newer)) {
        const known = older[id]?.v === entry.v ? older[id] : { lines: [], states: [] };
        scenes[id] = {
            v: entry.v,
            lines: [...new Set([...known.lines, ...entry.lines])].sort(),
            states: [...new Set([...known.states, ...entry.states])].sort(),
        };
    }
    return scenes;
}

/** For each shown line, whether it was read before in one of the scenes `ids`. */
export function readMarks(scenes, world, ids, lines) {
    const known = new Set(ids.filter(id => scenes[id]?.v === sceneVersion(world, id)).flatMap(id => scenes[id].lines));
    return lines.map(line => known.has(lineId(line)));
}

/** Whether a scene written as you play was read when its conditions read what they read now. */
export function sceneRead(scenes, state, world, id) {
    return scenes[id]?.v === sceneVersion(world, id) && scenes[id].states.includes(sceneKey(state, world, id));
}

// Events only a kamige writes: the pack switched on, scenes opening and
// closing, and decisions. A campaign's state has no `kamige` at all.

import { clone } from '../rules/canonical.js';

const list = value => (Array.isArray(value) ? value : []);

export const KAMIGE_HANDLERS = Object.freeze({
    'kamige.enabled'(state, data) {
        const bonds = {};
        for (const npc of list(data.bonded)) bonds[npc] = { values: {}, condition: null, known: { likes: [], dislikes: [] } };
        state.kamige = {
            v: 1,
            version: data.version,
            hash: data.hash,
            focus: data.focus ?? null,
            script: data.script === 'ahead' ? 'ahead' : 'live',
            meters: clone(list(data.meters)),
            systems: { ...data.systems },
            story: {},
            scene: null,
            past: [],
            chose: {},
            testimony: null,
            bonds,
            route: null,
            freeTime: 0,
            carried: data.carried ? clone(data.carried) : null,
        };
        return state;
    },
    'scene.opened'(state, data) {
        state.kamige.scene = { id: data.scene, index: data.index, kind: data.kind, done: [] };
        return state;
    },
    'scene.closed'(state, data) {
        const { scene, past } = state.kamige;
        scene.closed = true;
        scene.next = data.next ?? null;
        if (!past.includes(data.scene)) past.push(data.scene);
        return state;
    },
    'decision.made'(state, data) {
        state.kamige.chose[data.decision] = data.option;
        return state;
    },
});

/** Notes what a card or a cut conversation dealt with in the open scene. */
export function noteSceneDone(state, ids, cut) {
    const scene = state.kamige?.scene;
    if (!scene) return;
    for (const id of list(ids)) if (!scene.done.includes(id)) scene.done.push(id);
    if (cut) scene.cut = true;
}

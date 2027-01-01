// Events only a kamige writes: the pack switched on, scenes opening and
// closing, and decisions. A campaign's state has no `kamige` at all.

import { clone } from '../rules/canonical.js';
import { attitudeOf, DRIFT_SCENES } from '../rules/bonds.js';
import { noteChange } from '../rules/kamige-conditions.js';
import { KAMIGE_TABLES } from '../rules/tables/kamige-v1.js';

const list = value => (Array.isArray(value) ? value : []);

/** Remembers a request, so the same press twice counts once. */
function noteRequest(state, id) {
    if (typeof id === 'string' && state.adventure) state.adventure.requests = [...list(state.adventure.requests), id].slice(-16);
}

const settle = (kamige, id, how) => { kamige.solved = { ...kamige.solved, [id]: how }; };

export const KAMIGE_HANDLERS = Object.freeze({
    'testimony.started'(state, data) {
        if (!state.kamige) return state;
        delete state.kamige.verdict;
        // A hearing opened again after a pause goes on from what was already said and broken.
        const kept = state.kamige.paused?.[data.id];
        state.kamige.testimony = {
            id: data.id,
            decisive: data.decisive === true,
            shown: [...new Set([...list(kept?.shown), ...list(data.shown)])],
            pressed: [...list(kept?.pressed)],
            presented: [],
            broken: [...list(kept?.broken)],
            marked: [...list(kept?.marked)],
            patience: data.patience,
        };
        return state;
    },
    'testimony.pressed'(state, data) {
        const live = state.kamige?.testimony;
        if (live?.id !== data.id) return state;
        if (!live.pressed.includes(data.statement)) live.pressed.push(data.statement);
        if (data.shows && !live.shown.includes(data.shows)) live.shown.push(data.shows);
        live.said = { statement: data.statement, how: 'press', n: live.pressed.length + live.presented.length };
        return state;
    },
    'testimony.presented'(state, data) {
        const live = state.kamige?.testimony;
        if (live?.id !== data.id) return state;
        const { statement, result } = data;
        live.presented.push({ statement, result, ...(data.evidence ? { evidence: { ...data.evidence } } : {}) });
        if (result === 'contradiction') {
            if (!live.broken.includes(data.breaks)) live.broken.push(data.breaks);
        } else {
            live.patience = Math.max(0, live.patience - KAMIGE_TABLES.testimonies.wrongPresent);
        }
        if (data.shows && !live.shown.includes(data.shows)) live.shown.push(data.shows);
        live.said = { statement, how: result, n: live.pressed.length + live.presented.length };
        noteRequest(state, data.requestId);
        return state;
    },
    'testimony.marked'(state, data) {
        const live = state.kamige?.testimony;
        if (live?.id === data.id && !list(live.marked).includes(data.statement)) live.marked = [...list(live.marked), data.statement];
        return state;
    },
    'testimony.ended'(state, data) {
        const live = state.kamige?.testimony;
        if (live?.id !== data.id) return state;
        // How it ended stays on the table until the next scene, so a reload still shows the last answer.
        const broke = data.reason === 'solved' && live.said?.how === 'contradiction';
        state.kamige.verdict = {
            id: data.id,
            kind: 'testimony',
            reason: data.reason,
            ...(broke ? { breaks: live.broken.at(-1), statement: live.said.statement, n: live.said.n, evidence: clone(live.presented.at(-1).evidence ?? null) } : {}),
        };
        state.kamige.testimony = null;
        if (data.reason === 'paused') {
            const { shown, pressed, broken, marked } = live;
            state.kamige.paused = { ...state.kamige.paused, [data.id]: { shown, pressed, broken, marked: list(marked) } };
        } else {
            if (state.kamige.paused) delete state.kamige.paused[data.id];
            settle(state.kamige, data.id, data.reason);
        }
        return state;
    },
    // Words only: the reaction of the person heard, for the answer it was asked for.
    'testimony.replied'(state, data) {
        const { testimony, verdict } = state.kamige ?? {};
        const said = testimony ? testimony.id === data.id && testimony.said : verdict?.id === data.id && verdict;
        if (!said || said.statement !== data.statement || said.n !== data.n) return state;
        said.text = data.text;
        if (data.expression) said.expression = data.expression;
        return state;
    },
    'testimony.hinted'(state, data) {
        if (!state.kamige) return state;
        state.kamige.hints = { ...state.kamige.hints, [data.key]: (state.kamige.hints?.[data.key] ?? 0) + 1 };
        noteRequest(state, data.requestId);
        return state;
    },
    'deduction.answered'(state, data) {
        if (!state.kamige) return state;
        state.kamige.tries = { ...state.kamige.tries, [data.id]: data.left };
        if (data.result === 'right') settle(state.kamige, data.id, 'solved');
        else if (data.result === 'failed') settle(state.kamige, data.id, 'failed');
        if (data.result !== 'wrong') state.kamige.verdict = { id: data.id, kind: 'deduction', reason: data.result === 'right' ? 'solved' : 'failed' };
        noteRequest(state, data.requestId);
        return state;
    },
    'kamige.enabled'(state, data) {
        const bonds = {};
        for (const npc of list(data.bonded)) {
            const { values = {}, stage = null } = data.bonds?.[npc] ?? {};
            bonds[npc] = { values: { ...values }, stage, condition: null, known: { likes: [], dislikes: [] }, history: [] };
        }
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
            bonded: [...list(data.bonded)],
            bonds,
            moved: {},
            route: null,
            freeTime: 0,
            carried: data.carried ? clone(data.carried) : null,
            ...(data.guest ? { guest: data.guest } : {}),
        };
        return state;
    },
    'scene.opened'(state, data) {
        delete state.kamige.verdict;
        state.kamige.moved = {};
        state.kamige.scene = { id: data.scene, index: data.index, kind: data.kind, done: [] };
        return state;
    },
    'scene.skipped'(state, data) {
        noteSceneDone(state, data.lines, data.cut === true);
        return state;
    },
    'scene.closed'(state, data) {
        const { scene, past } = state.kamige;
        scene.closed = true;
        scene.next = data.next ?? null;
        if (!past.includes(data.scene)) past.push(data.scene);
        for (const [npc, bond] of Object.entries(state.kamige.bonds)) {
            const moves = Object.entries(state.kamige.moved ?? {}).filter(([key]) => key.startsWith(`${npc}:`));
            if (moves.length) bond.moment = data.scene;
            const net = moves.reduce((sum, [, [up, down]]) => sum + up - down, 0);
            bond.history = [...list(bond.history), net].slice(-DRIFT_SCENES);
        }
        return state;
    },
    'bond.stage'(state, data) {
        const bond = state.kamige.bonds[data.npc];
        bond.stage = data.to;
        bond.last = { scene: data.scene, from: data.from, to: data.to };
        noteChange(state, { npc: data.npc, from: data.from, to: data.to });
        // Talk and endings read the five-step attitude, which follows the stage.
        const npc = state.npcs?.[data.npc];
        if (npc) npc.disposition = attitudeOf(data.to);
        return state;
    },
    'route.locked'(state, data) {
        state.kamige.route = data.route ?? null;
        return state;
    },
    'heart.opened'(state, data) {
        const bond = state.kamige.bonds[data.npc];
        bond.events = [...list(bond.events), { id: data.event, scene: data.scene, decision: data.decision }];
        return state;
    },
    'decision.made'(state, data) {
        state.kamige.chose[data.decision] = data.option;
        return state;
    },
    'party-chat.sent'(state, data) {
        if (!state.kamige) return state;
        (state.kamige.partyChat ??= []).push(clone(data));
        return state;
    },
    'party-chat.updated'(state, { telling, visit, person, number, patch }) {
        const entry = state.kamige?.partyChat?.find(line =>
            line.telling === telling && line.visit === visit && line.person === person && line.number === number);
        if (entry) Object.assign(entry, clone(patch));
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

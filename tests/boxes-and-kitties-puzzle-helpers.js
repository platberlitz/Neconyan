// Shared by the puzzle suites: a campaign with the adventure rules on, scene
// moves, and a scripted solver that plays one lead through the real rules.
import assert from 'node:assert/strict';

import { actOnItem } from '../src/boxes-and-kitties/rules/items.js';
import { currentStep, puzzleSceneEvents } from '../src/boxes-and-kitties/rules/puzzles.js';
import { adventureTerms } from '../src/boxes-and-kitties/rules/version.js';
import { commit, newGame } from './boxes-and-kitties-play-harness.js';

export function adventureGame(options = {}) {
    const { game, state } = newGame(options);
    const enabled = commit(state, [{ type: 'adventure.enabled', turn: state.turn, data: { ...adventureTerms(), source: 'opt-in', requestId: 'on' } }], game);
    return { game, state: enabled };
}

export function author(state, game, defs) {
    return commit(state, defs.map(puzzle => ({ type: 'puzzle.authored', turn: state.turn, data: { puzzle, source: 'world' } })), game);
}

/** Moves the hero, with the people named standing there. */
export function goTo(state, game, location, npcsPresent = []) {
    return commit(state, [{ type: 'scene.updated', turn: state.turn, data: { scene: { ...state.scene, location, npcsPresent } } }], game);
}

/** Runs the settled-scene lead check, as a new turn or act does. */
export function settle(state, game) {
    const out = puzzleSceneEvents(state, game);
    return out.events.length ? commit(state, out.events, game) : state;
}

export const carried = (state, key) => [...state.sheet.inventory, ...(state.adventure?.pockets ?? [])].some(item => item.key === key);

function npcHome(world, id) {
    return world.sealed.cast.find(member => member.id === id)?.location;
}

/**
 * Plays one authored lead to the end by its item route alone: goes where each
 * step needs, then shows, gives, uses or combines exactly what the step names.
 * Fails if a step needs a key the hero does not carry (never found, or used up
 * earlier), if an action does not match, or if a step loses a key it does not name.
 * @returns {object} the state with the lead solved
 */
export function solveByItems(start, game, id) {
    let state = start;
    let seq = 0;
    for (let guard = 0; guard < 8; guard += 1) {
        const entry = state.adventure.puzzles[id];
        if (entry.status === 'solved') return state;
        const at = currentStep(entry);
        assert.ok(at, `${id} has a step left`);
        const trigger = at.step.trigger;
        const before = new Set(state.adventure.pockets.map(item => item.key));
        if (trigger.type === 'arrive') {
            state = settle(goTo(state, game, trigger.site), game);
        } else {
            if (trigger.type === 'show' || trigger.type === 'give') state = goTo(state, game, npcHome(game.world, trigger.npc), [trigger.npc]);
            if (trigger.type === 'use-on') state = goTo(state, game, entry.def.objects.find(object => object.id === trigger.object).site);
            for (const key of [trigger.item, trigger.withItem].filter(Boolean)) {
                assert.ok(carried(state, key), `${id} step ${at.step.id} needs ${key}, which the hero does not carry`);
            }
            const acted = actOnItem(state, game, {
                requestId: `solve-${id}-${seq += 1}`,
                verb: trigger.type,
                itemKey: trigger.item,
                ...(trigger.withItem ? { withKey: trigger.withItem } : {}),
                ...(trigger.npc ? { npc: trigger.npc } : {}),
                ...(trigger.object ? { object: trigger.object } : {}),
            });
            assert.equal(acted.outcome.result, 'matched', `${id} step ${at.step.id} matches`);
            state = commit(state, acted.events, game);
        }
        assert.ok(state.adventure.puzzles[id].steps[at.step.id], `${id} step ${at.step.id} is done`);
        const named = new Set((at.step.effects ?? []).filter(effect => effect.type === 'item.lose').map(effect => effect.key));
        for (const key of before) {
            if (!carried(state, key)) assert.ok(named.has(key), `${id} step ${at.step.id} lost ${key} without naming it`);
        }
    }
    assert.equal(state.adventure.puzzles[id].status, 'solved', `${id} is solved`);
    return state;
}

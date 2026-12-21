// Playing a campaign build (plan 1.9, 2.3, 3.11). 'Play' turns the build into
// an ordinary setup: a complete build compiles to its world at once, with no
// model call; a partial one hands its parts to the worldgen run pinned, so
// only the missing parts are written. Begin then follows the usual setup path
// and the build is never used up: each campaign only adds a line to `plays`.
// The setup holds its own copy of the words, so a later edit to the build
// changes no campaign that has already started.

import { missingOpeningCast } from '../narration-verify.js';
import { clone } from '../rules/canonical.js';
import { worldgenInput } from '../worldgen/run.js';
import { stockContext } from '../worldgen/stock.js';
import * as store from '../store/builds.js';
import { createCastSelection, getCastSelection } from '../store/cast.js';
import { StoreError } from '../store/paths.js';
import { compileBuild } from './compile.js';
import { BUILD_COUNTS } from './model.js';

export const PREMISE_FIRST_MESSAGE = 'This build needs its premise before it can be played. Open it and write the premise first.';
const PART_LABELS = Object.freeze({
    premise: 'the premise', core: 'the chapters', cast: 'the cast', places: 'the places', loot: 'the loot',
    calamities: 'the complications', finale: 'the finale', endings: 'the endings', facts: 'the facts',
    ally: 'the starting ally', encounters: 'the encounters', bestiary: 'the creatures', puzzles: 'the leads', world: 'the world',
});

function listed(names) {
    return names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0];
}

/**
 * The worldgen input a partial build is written over: the compiled input,
 * with the build's own place and people names as seeds, as a complete build
 * compiles them. A starting ally written without its cast keeps its place
 * after six stand-in names the model then replaces.
 */
function pinnedInput(input, words) {
    const fields = { ...input };
    delete fields.hash;
    const people = Array.isArray(words.cast?.people) ? words.cast.people.map(person => person.name) : null;
    const cast = words.ally?.name
        ? [...(people ?? stockContext(fields).people.slice(0, 6)), words.ally.name]
        : people ?? [];
    return worldgenInput({ ...fields, seeds: { locations: words.core?.places ?? [], cast: cast.filter(name => typeof name === 'string') } });
}

/**
 * What a setup started from this build holds. Pure.
 * @returns {{scenario: object, world: object|null, input: object, play: {id: string, version: number,
 *   input: object, pinned: object, missing: string[], opening: string|null}}}
 */
export function playPlan(build) {
    const compiled = compileBuild(build);
    if (compiled.missing.includes('premise')) throw new StoreError(409, 'needs_premise', PREMISE_FIRST_MESSAGE);
    if (!compiled.scenario || compiled.errors.length) {
        const parts = [...new Set(compiled.errors.map(error => PART_LABELS[error.part] ?? error.part))];
        throw new StoreError(409, 'build_invalid', `Some of this build needs another look before it can be played: ${listed(parts)}. Open it, fix those parts, then press Play again.`, {
            errors: compiled.errors.map(error => `${error.part}:${error.code}`).slice(0, 40),
        });
    }
    const input = compiled.ok ? compiled.input : pinnedInput(compiled.input, compiled.words);
    const opening = build.parts.opening.value.pinned?.text || null;
    return {
        scenario: { ...compiled.scenario, spoilerSealed: build.sealed === true },
        world: compiled.ok ? compiled.world : null,
        input,
        play: {
            id: build.id,
            version: build.revision,
            input,
            pinned: compiled.ok ? {} : clone(compiled.words),
            missing: compiled.missing,
            opening,
        },
    };
}

/**
 * The setup's own copy of the build's invited characters: Begin uses up the
 * selection it is given, and the build keeps its own. A selection that is gone
 * is played without.
 */
function copiedCast(root, ref) {
    if (!ref) return null;
    let selection;
    try {
        selection = getCastSelection(root, ref.id);
    } catch {
        return null;
    }
    if (!selection.items.length) return null;
    const copy = createCastSelection(root, { items: selection.items });
    const starters = selection.items.filter(item => item.role === 'starter').length;
    return { id: copy.id, revision: copy.revision, manifestHash: copy.manifestHash, count: selection.items.length, starters, guests: selection.items.length - starters };
}

/** Reads a build for 'Play'. A build made by a newer version is refused. */
export function playPlanFor(root, id) {
    const found = store.requireBuild(root, id);
    if (found.readOnly) throw new StoreError(409, 'build_newer', `${found.notice}. Update Neconyan to play it.`);
    const plan = playPlan(found.build);
    plan.play.cast = copiedCast(root, found.build.setup.castSelection);
    return plan;
}

/**
 * Notes a campaign begun from a build in its `plays` list, without a new
 * revision: the player's words are left as they were. A build deleted since
 * 'Play' was pressed has nothing to note.
 */
export async function recordPlay(root, play, campaignId, { at = new Date().toISOString() } = {}) {
    if (!play?.id || !campaignId) return null;
    try {
        return await store.notePlay(root, play.id, { campaignId, version: play.version, startedAt: at }, BUILD_COUNTS.plays);
    } catch (error) {
        if (error?.status === 404 || error?.code === 'build_newer') return null;
        throw error;
    }
}

/**
 * A kept opening is used word for word only when every main character the
 * opening must show is in it, the check a written opening passes too.
 * @param {string} text
 * @param {{id: string, name: string}[]} openingCast
 * @returns {string[]} the names it leaves out
 */
export function openingLeavesOut(text, openingCast = []) {
    return missingOpeningCast(null, text, { openingCast }).map(member => member.name);
}

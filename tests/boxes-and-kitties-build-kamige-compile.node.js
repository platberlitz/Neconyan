// Kamige builds (milestone V9): the bundled stories as builds, compiled and played without a model.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { compileBuild } from '../src/boxes-and-kitties/builder/compile.js';
import { buildFromKamige } from '../src/boxes-and-kitties/builder/kamige-compile.js';
import { newBuild, sanitiseBuild } from '../src/boxes-and-kitties/builder/model.js';
import { canonicalJson } from '../src/boxes-and-kitties/rules/canonical.js';
import { bundledKamige } from '../src/boxes-and-kitties/scenarios.js';
import { newKamige, playKamige } from './boxes-and-kitties-kamige-fixture.js';
import { ENDINGS, othersThan, player } from './boxes-and-kitties-kamige-reader.js';
import { AT, ID } from './boxes-and-kitties-build-fixture.js';

const fileOf = id => JSON.parse(fs.readFileSync(new URL(`../default/content/boxes-and-kitties/kamige/${id}.json`, import.meta.url), 'utf8'));
const buildOf = id => newBuild({ id: ID, seed: 'seed', at: AT, ...buildFromKamige(fileOf(id)) });

/** The world without the two labels that say who made it, which must differ. */
function story(world) {
    const rest = structuredClone(world);
    delete rest.madeBy.kind;
    delete rest.checks.source;
    return JSON.parse(canonicalJson(rest));
}

describe('A bundled kamige as a build', () => {
    for (const id of Object.keys(ENDINGS)) {
        it(`compiles ${id} to the same story, with no model call`, () => {
            const { build, errors } = buildOf(id);
            assert.deepEqual(errors, []);
            const result = compileBuild(build);
            assert.deepEqual([result.ok, result.missing, result.errors], [true, [], []]);
            const bundled = bundledKamige().entries[id].world;
            for (const [world, maker] of [[result.world, 'build'], [bundled, 'bundled']]) assert.deepEqual([world.madeBy.kind, world.checks.source], [maker, maker]);
            assert.deepEqual(story(result.world), story(bundled));
            const again = sanitiseBuild(JSON.parse(JSON.stringify(build)));
            assert.deepEqual([again.errors, again.advisories], [[], []]);
            assert.equal(canonicalJson(again.build), canonicalJson(build), 'stored and read back whole');
        });

        for (const [ending, { npc, prefer = [], avoid, carried }] of Object.entries(ENDINGS[id])) {
            it(`plays ${id} to '${ending}' card by card like the bundled one`, () => {
                const [built, bundled] = [compileBuild(buildOf(id).build).world, bundledKamige().entries[id].world].map(world => {
                    const play = newKamige({ world, lengthId: id === 'kneading-you' ? 'standard' : 'short', tierId: 'housecat' });
                    if (carried) play.state.kamige.carried = carried;
                    return playKamige(play, player(world, { npc, prefer: avoid ? othersThan(world, avoid) : prefer }), { solve: true });
                });
                assert.equal(built.state.ending.id, ending);
                assert.equal(canonicalJson(built.log), canonicalJson(bundled.log));
            });
        }
    }
});

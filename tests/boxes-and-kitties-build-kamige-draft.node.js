// The story a kamige is laid out with before a model writes its words (milestone V11).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { compileBuild } from '../src/boxes-and-kitties/builder/compile.js';
import { buildFromKamige } from '../src/boxes-and-kitties/builder/kamige-compile.js';
import { draftFrame } from '../src/boxes-and-kitties/builder/kamige-draft.js';
import { withMeters } from '../src/boxes-and-kitties/builder/kamige-meters.js';
import { emptyPartValue, newBuild } from '../src/boxes-and-kitties/builder/model.js';
import { AT, ID } from './boxes-and-kitties-build-fixture.js';

const LIKES = { likes: ['honest', 'gentle', 'playful', 'curious'], dislikes: ['pushy', 'blunt', 'secretive', 'reckless'] };
const fileOf = id => JSON.parse(fs.readFileSync(new URL(`../default/content/boxes-and-kitties/kamige/${id}.json`, import.meta.url), 'utf8'));

/** A kamige with its world and nothing of its story, as it stands when the chapters are laid out. */
function worldOnly(from, length, kamige) {
    const { parts, brief, ...rest } = buildFromKamige(fileOf(from));
    const { build, errors } = newBuild({ id: ID, seed: 'seed', at: AT, ...rest, parts, brief: { ...brief, kamige } });
    assert.deepEqual(errors, []);
    build.parts.premise.value.length = length;
    build.parts.facts.value = build.parts.facts.value.map(fact => fact.text ?? fact);
    for (const part of ['scenes', 'talks', 'script', 'testimonies', 'bonds', 'routes', 'endings', 'loops']) build.parts[part] = { ...build.parts[part], value: emptyPartValue(part, 'kamige'), status: 'empty' };
    return build;
}

/** Plain words in every blank, wherever it stands. */
function worded(value, key = '') {
    if (Array.isArray(value)) return value.map(entry => worded(entry, key));
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([name, entry]) => [name, worded(entry, name)]));
    if (value !== '') return value;
    return key === 'title' ? 'A plain title' : 'Say what has to be said';
}

function finished(build) {
    const { parts, brief } = draftFrame(build);
    const next = structuredClone(build);
    Object.assign(next.brief.kamige, brief);
    for (const [part, value] of Object.entries(parts)) next.parts[part] = { ...next.parts[part], value: worded(value), status: 'drafted' };
    if (brief.bonded) next.parts.bonds = { ...next.parts.bonds, value: { people: Object.fromEntries(brief.bonded.map(id => [id, LIKES])) }, status: 'drafted' };
    return next;
}

const KINDS = {
    romance: { focus: 'romance' },
    'a mystery without bonds': { focus: 'mystery' },
    'a mystery with bonds': { focus: 'mystery', bonds: true },
    'a mystery and romance': { focus: 'both' },
    'a romance with a meter of the whole story': { focus: 'romance', meters: [{ id: 'heart', name: 'Heart', icon: 'heart', role: 'closeness' }, { id: 'rumour', name: 'Rumour', icon: 'bell' }] },
};

describe('A kamige laid out for a model', () => {
    for (const [name, kamige] of Object.entries(KINDS)) {
        for (const length of ['short', 'standard', 'long', 'epic']) {
            it(`holds together before a word is judged: ${name}, ${length}`, () => {
                const build = worldOnly('twelve-for-supper', length, kamige);
                const done = finished(build);
                const compiled = compileBuild(done);
                assert.deepEqual([compiled.missing ?? [], (compiled.errors ?? []).map(error => error.code)], [[], []]);
                assert.ok(compiled.world);
                const { testimonies, deductions } = done.parts.testimonies.value;
                const count = kamige.focus === 'romance' ? 0 : { short: 1, standard: 2, long: 3, epic: 4 }[length];
                assert.deepEqual([testimonies.length, deductions.length], [count, count ? 1 : 0]);
                assert.deepEqual(draftFrame(build), draftFrame(structuredClone(build)), 'a run that starts again lays out the same story');
            });
        }
    }
});

const HEART = { id: 'heart', name: 'Heart', icon: 'heart', role: 'closeness' };
const TRUST = { id: 'trust', name: 'Trust', icon: 'shield', role: 'safety' };

describe('Chapters whose meters change after they are laid out', () => {
    for (const length of ['short', 'standard', 'long', 'epic']) {
        it(`still hold together with one meter, and with two again: ${length}`, () => {
            const build = finished(worldOnly('twelve-for-supper', length, { focus: 'romance', meters: [HEART, TRUST] }));
            const on = (before, meters) => withMeters({ ...before, brief: { ...before.brief, kamige: { ...before.brief.kamige, meters } } }, before);
            const codes = next => (compileBuild(next).errors ?? []).map(error => error.code);
            const single = on(build, [HEART]);
            assert.deepEqual(codes(single), []);
            const both = on(single, [HEART, TRUST]);
            assert.deepEqual(codes(both), []);
            assert.deepEqual(both.parts.scenes.value, build.parts.scenes.value);
        });
    }
});

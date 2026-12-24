// Drafting a whole kamige as one build job (milestone V11), against a scripted connection.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { buildSkeleton } from '../src/boxes-and-kitties/builder/compile.js';
import { buildFromKamige } from '../src/boxes-and-kitties/builder/kamige-compile.js';
import { KAMIGE_WORD_PARTS, slotsFor } from '../src/boxes-and-kitties/modules/build-kamige.js';
import { PART_VALUES, call, moduleOf, readBuild, run, settled, startServer } from './boxes-and-kitties-build-run-fixture.js';

const TOLD = buildFromKamige(JSON.parse(fs.readFileSync(new URL('../default/content/boxes-and-kitties/kamige/twelve-for-supper.json', import.meta.url), 'utf8'))).parts;
const valueOf = part => {
    if (part === 'puzzles') {
        return ['The Shut Pantry', 'The Stopped Clock'].map(title => ({
            title, goal: 'Find out why it was shut before supper.', holder: null, skill: 'Read the marks on the door with care.', costly: 'Force the lock and spoil what is inside.',
        }));
    }
    const told = TOLD[part]?.value ?? TOLD[part];
    return part === 'premise' ? { ...told, length: 'short' } : told ?? PART_VALUES[part];
};

const contextOf = build => ({ build, skeleton: buildSkeleton(build), material: null, cards: [], people: [], genres: null, secondaryGenres: null });
const partOf = request => moduleOf(request).slice('build-'.length);
function stepOf(request) {
    const label = String(request.stepNamespace).split(':').at(String(request.stepNamespace).split(':').findIndex(piece => piece.startsWith('build-')) - 1);
    if (partOf(request) === 'talks') return Number(label);
    if (partOf(request) === 'script') return label === 'early' ? label : label.split('-');
    return undefined;
}
/** A plain reply to every blank a step asks for. */
function replyTo(slots) {
    return Object.fromEntries(slots.map((slot, n) => [slot.key,
        slot.speakers ? [{ tag: 'narrate', text: 'The rain has not stopped.' }, ...slot.speakers.slice(0, 1).map(speaker => ({ tag: 'say', speaker, expression: 'thinking', text: 'You came back.' }))]
            : slot.from ? (slot.key.endsWith('dislikes') ? slot.from.slice(4, 7) : slot.from.slice(0, slot.least))
                : `Plain words for blank ${n + 1}`.slice(0, slot.max)]));
}

/** A server whose connection can write every part of the build it is shown. */
async function begun(t, kamige) {
    const server = await startServer(t);
    const made = await call(server, 'POST', '/builds', {
        kind: 'kamige', title: 'Supper', brief: { text: 'A supper for twelve in a house nobody leaves.', genres: ['gothic-horror'], mode: 'auto', kamige },
    });
    assert.equal(made.status, 201, JSON.stringify(made.data));
    const { id } = made.data.build;
    const answer = async request => {
        const part = partOf(request);
        const value = KAMIGE_WORD_PARTS.includes(part) ? replyTo(slotsFor(part, contextOf(await readBuild(server, id)), stepOf(request))) : valueOf(part);
        return { text: JSON.stringify({ value, coverage: `Wrote the ${part}.`, questions: [], characterChecks: [] }), model: 'mock' };
    };
    for (const part of new Set([...KAMIGE_WORD_PARTS, ...Object.keys(PART_VALUES)])) server.model.answers.set(`build-${part}`, answer);
    return { server, id, answer };
}
async function write(server, id) {
    const started = await run(server, await readBuild(server, id), { action: 'write' });
    assert.equal(started.status, 202, JSON.stringify(started.data));
    return settled(server, started.data.generation.operationId);
}

describe('Writing a kamige', () => {
    for (const [name, kamige] of Object.entries({ romance: { focus: 'romance' }, 'a mystery without bonds': { focus: 'mystery' }, 'a mystery and romance': { focus: 'both' } })) {
        for (const script of ['live', 'ahead']) {
            it(`drafts ${name}, ${script}, from an idea to a game that can begin`, async t => {
                const { server, id } = await begun(t, { ...kamige, script });
                const done = await write(server, id);
                assert.equal(done.status, 'completed', JSON.stringify(done).slice(0, 1500));
                const names = server.model.requests.map(request => request.stepNamespace);
                assert.deepEqual(names.filter((entry, at) => names.indexOf(entry) !== at), [], 'every step has a name of its own');
                t.diagnostic(`${names.length} steps`);
                const begins = await call(server, 'POST', '/drafts', { buildId: id });
                assert.equal(begins.status, 201, JSON.stringify(begins.data).slice(0, 1500));
            });
        }
    }
});
